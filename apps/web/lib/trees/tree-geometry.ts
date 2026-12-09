'use client';

import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  IcosahedronGeometry,
  Matrix3,
  Matrix4,
  Mesh,
  type BufferGeometry as Geo,
  type Material,
  type Object3D,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Turning a tree GLB into instancing geometry (realism plan R4).
//
// scripts/trees/build.mjs writes four nodes a file -- bark_lod0, leaf_lod0,
// bark_lod1, leaf_lod1 -- each a mesh whose material is named `bark` or `leaf`.
// The asset pipeline quantises positions and normals and restores the scale on
// the node, so the node transform has to be baked in before anything is merged;
// the attributes are dequantised to float first, because applying a matrix to a
// normalised integer attribute writes the result back into the integers.
//
// Each level comes out as one geometry with two draw groups, bark then leaf, so
// one InstancedMesh2 with two materials draws a whole tree. Both levels are
// normalised by the *level 0* height, so a tree does not change size when it
// switches level.

/** Draw-group order inside a merged tree geometry. */
export const TREE_GROUP = { bark: 0, leaf: 1 } as const;

export interface TreeGeometrySet {
  /** Full mesh, 1 unit tall, base at y = 0. Groups: bark, leaf. */
  readonly lod0: BufferGeometry;
  /** Reduced mesh on the same scale. */
  readonly lod1: BufferGeometry;
  /** Far proxy: a few dozen triangles, one group. */
  readonly proxy: BufferGeometry;
  /** Crown radius as a fraction of height, used for the proxy and the bounds. */
  readonly crown: number;
}

/** Dequantise to float and keep only what a tree material reads. */
function toFloat(geo: Geo): BufferGeometry {
  const out = new BufferGeometry();
  for (const name of ['position', 'normal', 'uv'] as const) {
    const attr = geo.getAttribute(name);
    if (!attr) continue;
    const items = attr.itemSize;
    const data = new Float32Array(attr.count * items);
    for (let i = 0; i < attr.count; i++) {
      for (let c = 0; c < items; c++) data[i * items + c] = attr.getComponent(i, c);
    }
    out.setAttribute(name, new BufferAttribute(data, items));
  }
  const index = geo.getIndex();
  if (index) out.setIndex(Array.from(index.array));
  return out;
}

/** Apply a node's world transform to a float geometry (normals by the normal matrix). */
function bake(geo: BufferGeometry, matrix: Matrix4): BufferGeometry {
  geo.applyMatrix4(matrix);
  const normal = geo.getAttribute('normal');
  if (normal) {
    const nm = new Matrix3().getNormalMatrix(matrix);
    geo.setAttribute('normal', normal.clone().applyNormalMatrix(nm));
    geo.normalizeNormals();
  }
  return geo;
}

function materialName(mesh: Mesh): string {
  const m = mesh.material as Material | Material[];
  const one = Array.isArray(m) ? m[0] : m;
  return (one?.name ?? '').toLowerCase();
}

/**
 * The two detail levels of a loaded tree GLB, plus a far proxy.
 *
 * Returns null when the file holds neither level, which is how a missing or
 * stale model file is survived: the caller simply draws no trees of it.
 */
export function treeGeometrySet(scene: Object3D, conifer: boolean): TreeGeometrySet | null {
  scene.updateMatrixWorld(true);
  const parts: Record<string, BufferGeometry[]> = { lod0: [], lod1: [] };
  scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const level = o.name.endsWith('_lod1') ? 'lod1' : o.name.endsWith('_lod0') ? 'lod0' : null;
    if (!level) return;
    const leaf = materialName(o).startsWith('leaf') || o.name.startsWith('leaf');
    const geo = bake(toFloat(o.geometry), o.matrixWorld);
    // Bark first, leaf second, so the draw groups match TREE_GROUP.
    parts[level]![leaf ? 1 : 0] = geo;
  });
  const merge = (level: 'lod0' | 'lod1'): BufferGeometry | null => {
    const list = parts[level]!.filter(Boolean);
    if (list.length === 0) return null;
    return list.length === 1 ? list[0]! : mergeGeometries(list, true);
  };
  const lod0 = merge('lod0');
  if (!lod0) return null;
  const lod1 = merge('lod1') ?? lod0;

  // One scale for both levels: the tree must not jump in size when it switches.
  const box = new Box3().setFromBufferAttribute(lod0.getAttribute('position') as BufferAttribute);
  const height = box.max.y - box.min.y || 1;
  const s = 1 / height;
  const place = new Matrix4()
    .makeScale(s, s, s)
    .multiply(new Matrix4().makeTranslation(0, -box.min.y, 0));
  lod0.applyMatrix4(place);
  if (lod1 !== lod0) lod1.applyMatrix4(place);
  lod0.computeBoundingSphere();
  lod1.computeBoundingSphere();

  const crown = (Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2) * s;
  return { lod0, lod1, proxy: proxyGeometry(crown, conifer), crown };
}

/**
 * The far proxy: what a tree is worth at a few dozen pixels.
 *
 * Trees are drawn in tens of thousands, so beyond the range where a reduced mesh
 * still reads as a tree the shape is all that is left. A conifer keeps the two
 * stacked cones the old renderer used; a broadleaf gets a crown on a short
 * trunk. One unit tall, base at y = 0, flat-shaded, one draw group.
 */
export function proxyGeometry(crown: number, conifer: boolean): BufferGeometry {
  const r = Math.max(crown, 0.12);
  const parts = conifer
    ? [
        new ConeGeometry(r * 0.92, 0.72, 6, 1, true).translate(0, 0.42, 0),
        new ConeGeometry(r * 0.64, 0.58, 6, 1, true).translate(0, 0.71, 0),
      ]
    : [
        new IcosahedronGeometry(1, 0).scale(r, 0.34, r).translate(0, 0.66, 0),
        new CylinderGeometry(r * 0.1, r * 0.14, 0.44, 5, 1, true).translate(0, 0.22, 0),
      ];
  // Position only, and flat-shaded: a proxy is read as a silhouette, so UVs and
  // the smooth normals the primitives ship with are weight for nothing. Nothing
  // here is disposed -- the attributes are handed straight to the merge.
  const flat = parts.map((g) => {
    const nonIndexed = g.index ? g.toNonIndexed() : g;
    const out = new BufferGeometry();
    out.setAttribute('position', nonIndexed.getAttribute('position'));
    return out;
  });
  const merged = mergeGeometries(flat) ?? flat[0]!;
  merged.computeVertexNormals();
  merged.computeBoundingSphere();
  return merged;
}

/** Triangles in a geometry, for the asset register and the FPS notes. */
export function triangleCount(geo: BufferGeometry): number {
  const index = geo.getIndex();
  return Math.floor((index ? index.count : (geo.getAttribute('position')?.count ?? 0)) / 3);
}

/**
 * The farthest detail level: one zero-area triangle.
 *
 * The instancing library has no "stop drawing beyond here", only levels, so the
 * last level is a degenerate mesh. Instances past the draw distance land on it
 * and cost three vertices between them all.
 */
export function farLevelGeometry(): BufferGeometry {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
  geo.boundingSphere = null;
  geo.computeBoundingSphere();
  return geo;
}
