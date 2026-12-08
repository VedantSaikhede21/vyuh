'use client';

import {
  Color,
  type Material,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
} from 'three';

// Tree models and their materials (realism plan R4).
//
// scripts/trees/build.mjs writes geometry-only GLBs: each one holds two detail
// levels as groups named `<id>_v<n>_lod<0|1>`, and names every material `bark`
// or `leaf`. The maps live beside them in tex/ and are bound here, so the bark
// and leaf sets can be sharpened or swapped without regenerating a tree.
//
// Display only: the sim's line of sight reads the heightmap and buildings, never
// a tree (packages/sim-core/src/world.ts).

export const TREES_DIR = '/models/trees';

/** How a species looks: which map sets it uses, and the tints baked into its index entry. */
export interface TreeLook {
  bark: string;
  leaf: string;
  barkTint: number;
  leafTint: number;
  alphaTest: number;
}

export interface TreeSpecies {
  label: string;
  /** Typical adult height range in metres. */
  heightM: [number, number];
  /** Relative weight per preset and niche; the placement pass owns the rules. */
  where: Record<string, Record<string, number>>;
  look: TreeLook;
  files: string[];
}

export interface TreeIndex {
  version: number;
  niches: string[];
  species: Record<string, TreeSpecies>;
}

let indexPromise: Promise<TreeIndex | null> | null = null;

/** Fetch and cache the species index. Null if it is missing: trees are optional. */
export function treeIndex(): Promise<TreeIndex | null> {
  indexPromise ??= fetch(`${TREES_DIR}/index.json`)
    .then((r) => (r.ok ? (r.json() as Promise<TreeIndex>) : null))
    .catch(() => null);
  return indexPromise;
}

const loader = new TextureLoader();
const textures = new Map<string, Texture>();

function texture(file: string, srgb: boolean): Texture {
  const key = `${file}#${srgb ? 's' : 'l'}`;
  let tex = textures.get(key);
  if (!tex) {
    tex = loader.load(`${TREES_DIR}/tex/${file}`);
    if (srgb) tex.colorSpace = SRGBColorSpace;
    tex.wrapS = RepeatWrapping;
    tex.wrapT = RepeatWrapping;
    tex.anisotropy = 8;
    // The UVs came out of a glTF, whose origin is top-left; TextureLoader
    // defaults to the WebGL bottom-left. Without this the leaf cards sample the
    // mirrored half of the atlas, which is empty, and every needle is
    // alpha-tested away while the tiling bark looks unchanged.
    tex.flipY = false;
    textures.set(key, tex);
  }
  return tex;
}

const materials = new Map<string, { bark: MeshStandardMaterial; leaf: MeshStandardMaterial }>();

/**
 * The two materials a species uses, built once and shared by every variant and
 * every instance of it. Leaves are alpha-tested cards drawn from both sides;
 * `alphaTest` comes from the species, because a needle card and a broad leaf
 * card need different cut-offs.
 */
export function treeMaterials(speciesId: string, look: TreeLook) {
  let pair = materials.get(speciesId);
  if (pair) return pair;
  const bark = new MeshStandardMaterial({
    name: `${speciesId}-bark`,
    map: texture(`${look.bark}_color_1k.jpg`, true),
    normalMap: texture(`${look.bark}_normal_1k.jpg`, false),
    roughnessMap: texture(`${look.bark}_roughness_1k.jpg`, false),
    color: new Color(look.barkTint),
    roughness: 1,
    metalness: 0,
  });
  const leaf = new MeshStandardMaterial({
    name: `${speciesId}-leaf`,
    map: texture(`${look.leaf}_color.png`, true),
    color: new Color(look.leafTint),
    roughness: 0.72,
    metalness: 0,
    alphaTest: look.alphaTest,
    transparent: false,
    side: 2, // DoubleSide: a leaf card is seen from behind as often as in front
  });
  pair = { bark, leaf };
  materials.set(speciesId, pair);
  return pair;
}

/** Bind a species' materials onto a loaded tree, by the names the GLB carries. */
export function applyTreeMaterials(root: Object3D, speciesId: string, look: TreeLook): void {
  const { bark, leaf } = treeMaterials(speciesId, look);
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const name = ((o.material as Material | undefined)?.name ?? '').toLowerCase();
    o.material = name.startsWith('leaf') ? leaf : bark;
  });
}

/** Keep only one detail level of a loaded GLB; returns the number of groups kept. */
export function keepLod(root: Object3D, lod: 0 | 1): number {
  const want = `_lod${lod}`;
  const keep = root.children.filter((c) => c.name.endsWith(want));
  if (!keep.length) return 0;
  root.children = [...keep];
  return keep.length;
}
