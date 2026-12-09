'use client';

import { useFrame, useThree } from '@react-three/fiber';
import type { SimEnvironment, World } from '@vyuh/sim-core';
import { useEffect, useState } from 'react';
import type { Camera, PerspectiveCamera, WebGLRenderer } from 'three';
import { Vector2 } from 'three';
import { treeDebug, treeLodPin, treesEnabled } from '@/lib/sim/atmosphere-switch';
import { useHudStore } from '@/lib/sim/store';
import {
  decodeTrees,
  treeLodDistances,
  type TreeClearing,
  type TreeInstances,
} from '@/lib/trees/tree-field';
import { farLevelGeometry, treeGeometrySet, type TreeGeometrySet } from '@/lib/trees/tree-geometry';
import {
  loadTreeModel,
  treeIndex,
  treeSceneMaterials,
  type TreeIndex,
  type TreeSceneMaterials,
} from '@/lib/trees/tree-models';
import { InstancedMesh2 } from '@/lib/trees/instanced-mesh';
import { setTreeTime, setTreeWind } from '@/lib/trees/tree-shader';

// Trees (realism plan R4b). Nine generated species, three seeded variants each,
// placed by scripts/terrain/place_trees.py and shipped as vegetation.bin.
//
// One InstancedMesh2 per species and variant, each with three detail levels
// chosen **per instance** by distance: the full mesh, the reduced mesh, and a
// few-dozen-triangle proxy. The thresholds come from how tall the tree is on
// screen in the camera that is drawing, so the narrow EO camera keeps detail
// much further out than the map view does, and the library's BVH culls the rest
// before any of it reaches the GPU.
//
// Display only: the sim's line of sight reads the heightmap and the building
// footprints and never a tree (packages/sim-core/src/world.ts), so neither the
// species, the density nor the detail level can change a detection or a score.

/** Species whose leaves are needles: their far proxy is a pair of cones. */
function isConifer(leafSet: string): boolean {
  return leafSet === 'pine';
}

interface SpeciesBuild {
  readonly speciesIndex: number;
  readonly geometry: TreeGeometrySet;
  readonly materials: TreeSceneMaterials;
}

interface TreeField {
  readonly groups: TreeInstances[];
  /** Keyed by `${speciesIndex}:${variant}`. */
  readonly builds: Map<string, SpeciesBuild>;
  /** Mid-range height a species, for the detail thresholds. */
  readonly heightM: number[];
}

const fields = new WeakMap<World, Map<string, Promise<TreeField | null>>>();

async function buildField(
  world: World,
  clearings: readonly TreeClearing[],
): Promise<TreeField | null> {
  const meta = world.meta;
  const file = meta?.files.vegetation;
  if (!meta || !file) return null;
  const index: TreeIndex | null = await treeIndex();
  if (!index) return null;
  const ids = Object.keys(index.species);
  const heightRanges = ids.map((id) => index.species[id]!.heightM);
  const v = meta.displayHash ? `?v=${meta.displayHash}` : '';
  const buffer = await fetch(`/terrain/${meta.name}/${file}${v}`)
    .then((r) => (r.ok ? r.arrayBuffer() : new ArrayBuffer(0)))
    .catch(() => new ArrayBuffer(0));
  if (!buffer.byteLength) return null;
  const groups = decodeTrees(buffer, world.heightmap, heightRanges, clearings);
  if (!groups.length) return null;

  const builds = new Map<string, SpeciesBuild>();
  await Promise.all(
    groups.map(async (group) => {
      const id = ids[group.speciesIndex];
      const species = id ? index.species[id] : undefined;
      if (!id || !species) return;
      const fileName = species.files[group.variant % species.files.length];
      if (!fileName) return;
      const scene = await loadTreeModel(fileName);
      if (!scene) return;
      const geometry = treeGeometrySet(scene, isConifer(species.look.leaf));
      if (!geometry) return;
      builds.set(`${group.speciesIndex}:${group.variant}`, {
        speciesIndex: group.speciesIndex,
        geometry,
        materials: treeSceneMaterials(id, species.look),
      });
    }),
  );
  if (!builds.size) return null;
  return {
    groups,
    builds,
    heightM: heightRanges.map(([lo, hi]) => (lo + hi) / 2),
  };
}

function field(world: World, clearings: readonly TreeClearing[]): Promise<TreeField | null> {
  let byClearing = fields.get(world);
  if (!byClearing) {
    byClearing = new Map();
    fields.set(world, byClearing);
  }
  // One preset serves several scenarios, and each clears its own ground.
  const key = clearings.map((c) => `${c.x},${c.z}`).join(';');
  let job = byClearing.get(key);
  if (!job) {
    job = buildField(world, clearings).catch(() => null);
    byClearing.set(key, job);
  }
  return job;
}

/** What one species-variant draws, with the thresholds it was last set to. */
interface TreeObject {
  readonly mesh: InstancedMesh2;
  readonly heightM: number;
  /** fov, viewport height and viewM the thresholds were computed for. */
  readonly last: { fov: number; px: number; viewM: number };
}

const size = new Vector2();

/** Pixel height of whatever is being drawn into: a view's render target, else the canvas. */
function targetHeightPx(renderer: WebGLRenderer): number {
  const target = renderer.getRenderTarget();
  if (target) return target.height;
  renderer.getDrawingBufferSize(size);
  return size.y;
}

function buildObjects(
  f: TreeField,
  renderer: WebGLRenderer,
  viewM: number,
): { objects: TreeObject[]; dispose: () => void } {
  const objects: TreeObject[] = [];
  for (const group of f.groups) {
    const build = f.builds.get(`${group.speciesIndex}:${group.variant}`);
    if (!build) continue;
    const { geometry, materials } = build;
    const mesh = new InstancedMesh2(geometry.lod0, [materials.bark, materials.leaf], {
      capacity: group.count,
      renderer,
    });
    mesh.name = `trees:${group.speciesIndex}:${group.variant}`;
    mesh.addLOD(geometry.lod1, [materials.bark, materials.leaf], 1);
    mesh.addLOD(geometry.proxy, materials.proxy, 2);
    // There is no "draw nothing beyond here", so the farthest level is one
    // zero-area triangle: the instances assigned to it cost a vertex each.
    mesh.addLOD(farLevelGeometry(), materials.proxy, 3);
    mesh.addInstances(group.count, (tree, i) => {
      tree.position.set(
        group.position[i * 3]!,
        group.position[i * 3 + 1]!,
        group.position[i * 3 + 2]!,
      );
      const half = group.rotY[i]! / 2;
      tree.quaternion.set(0, Math.sin(half), 0, Math.cos(half));
      tree.scale.setScalar(group.heightM[i]!);
    });
    // Static trees, so the BVH is built once with no margin: it is what makes a
    // hundred thousand instances cullable at all, and the EO camera's narrow
    // frustum cheap.
    mesh.computeBVH({ margin: 0 });
    mesh.perObjectFrustumCulled = true;
    // The whole-object test would hide the field as soon as its centre left the
    // view; per-instance culling is doing the work.
    mesh.frustumCulled = false;
    // LODinfo.objects[0] is the mesh itself; the rest are its level children.
    for (const level of mesh.LODinfo.objects) level.userData.irMaterial = materials.ir;
    objects.push({
      mesh,
      heightM: f.heightM[group.speciesIndex] ?? 20,
      last: { fov: 0, px: 0, viewM: 0 },
    });
  }

  // The thresholds depend on the camera that is drawing and on how big the
  // target is, which only three knows. Whichever level renders first in a frame
  // is the one that assigns instances to levels, so every level gets the hook.
  for (const o of objects) {
    for (const level of o.mesh.LODinfo.objects) {
      const base = level.onBeforeRender.bind(level);
      level.onBeforeRender = (renderTo, scene, camera, geo, mat, group) => {
        applyLod(o, camera, renderTo, viewM);
        base(renderTo, scene, camera, geo, mat, group);
      };
    }
  }

  if (treeDebug()) {
    // `?trees=dbg` also hands the objects to the window, so a probe can read
    // per-level counts and thresholds without the component logging each frame.
    (window as unknown as { __trees?: unknown }).__trees = objects;
    const by = objects.map((o) => `${o.mesh.name} ${o.mesh.instancesCount}`);
    console.info(
      `trees: ${objects.length} meshes, ${objects.reduce((n, o) => n + o.mesh.instancesCount, 0)} instances — ${by.join(', ')}`,
    );
  }

  return {
    objects,
    dispose: () => {
      for (const o of objects) {
        o.mesh.removeFromParent();
        o.mesh.dispose();
      }
    },
  };
}

function applyLod(o: TreeObject, camera: Camera, renderer: WebGLRenderer, viewM: number): void {
  const perspective = camera as PerspectiveCamera;
  // The EO camera zooms with `camera.zoom` and leaves `fov` at the sensor's
  // widest, so the field of view actually being drawn is the quotient.
  const fov = perspective.isPerspectiveCamera ? perspective.fov / (perspective.zoom || 1) : 50;
  const px = targetHeightPx(renderer);
  if (o.last.fov === fov && o.last.px === px && o.last.viewM === viewM) return;
  o.last.fov = fov;
  o.last.px = px;
  o.last.viewM = viewM;
  const pin = treeLodPin();
  if (pin !== null) {
    // Every level above the pinned one starts beyond anything on the map.
    const far = 1e7;
    o.mesh.updateAllLOD(
      [0, 1, 2, 3].map((i) => (i === 0 ? 0 : i <= pin ? i * 0.001 : far + i)),
      0,
    );
    return;
  }
  const d = treeLodDistances(o.heightM, fov, px, viewM);
  // Level 0 always starts at 0. A tenth of the step as hysteresis stops a tree
  // flickering between levels while the camera sits on the threshold.
  o.mesh.updateAllLOD([0, d.lod1M, d.proxyM, d.cullM], 0.1);
}

/** The clearing list back out of its cache key, so the effect has one dependency. */
function parseClearings(key: string): TreeClearing[] {
  if (!key) return [];
  return key.split(';').map((pair) => {
    const [x, z] = pair.split(',');
    return { x: Number(x), z: Number(z) };
  });
}

/**
 * Trees for one view.
 *
 * `viewM` is the quality setting's draw distance at a 50 degree field of view;
 * 0 draws nothing (the Low setting). `env` points the sway at the scenario's
 * wind; without it the trees stand still. `clearings` is the ground the post
 * stands on, from `postClearings(scenario)`.
 */
export function VegetationMesh({
  world,
  viewM,
  env,
  clearings,
}: {
  world: World;
  viewM: number;
  env?: SimEnvironment;
  clearings?: readonly TreeClearing[];
}) {
  const renderer = useThree((s) => s.gl);
  const [f, setField] = useState<TreeField | null>(null);
  const key = (clearings ?? []).map((c) => `${c.x},${c.z}`).join(';');
  useEffect(() => {
    let live = true;
    void field(world, parseClearings(key)).then((value) => {
      if (live) setField(value);
    });
    return () => {
      live = false;
    };
  }, [world, key]);

  // Added to the scene by hand, not as <primitive>: the objects own GPU
  // resources whose life has to match the effect's, and a memo that survives an
  // effect's cleanup (React's development double-mount does exactly that) would
  // leave the scene holding disposed, detached meshes. Inside the EO view's
  // portal `scene` is that portal's scene, so each view gets its own copy.
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    if (!f || viewM <= 0 || !treesEnabled()) return;
    const built = buildObjects(f, renderer, viewM);
    for (const o of built.objects) scene.add(o.mesh);
    return built.dispose;
  }, [f, renderer, scene, viewM]);

  useEffect(() => {
    if (env) setTreeWind(env.weather.windMps, env.weather.windDirDeg);
  }, [env]);

  useFrame(() => {
    setTreeTime(useHudStore.getState().hud?.tMs ?? 0);
  });

  return null;
}
