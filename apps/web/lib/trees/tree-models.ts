'use client';

import {
  Color,
  type Material,
  Mesh,
  MeshLambertMaterial,
  MeshStandardMaterial,
  type Object3D,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
} from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { withAtmosphereFog } from '@/lib/sim/atmosphere-fog';
import { IR } from '@/lib/theme/scene-colours';
import { withTreeShader } from './tree-shader';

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

// --- the sim's own copies (realism plan R4b) -------------------------------
//
// The materials above are the plain ones, used by the /dev/trees gallery. The
// scene needs its own: the atmosphere's fog chunk and the wind patch are added
// by mutating `onBeforeCompile`, and the instancing library does the same when a
// material is bound to an InstancedMesh2, so sharing one material object between
// an instanced tree and a plain one would have them fighting over the program.
// Cloning keeps the textures shared, which is where the memory is.

export interface TreeSceneMaterials {
  readonly bark: MeshStandardMaterial;
  readonly leaf: MeshStandardMaterial;
  /** Flat material for the far proxy: no maps, the species' leaf tint. */
  readonly proxy: MeshLambertMaterial;
  /** Thermal stand-in, swapped in by the IR pass (lib/sim/ir-materials.ts). */
  readonly ir: MeshLambertMaterial;
}

const sceneMaterials = new Map<string, TreeSceneMaterials>();

export function treeSceneMaterials(speciesId: string, look: TreeLook): TreeSceneMaterials {
  let set = sceneMaterials.get(speciesId);
  if (set) return set;
  const plain = treeMaterials(speciesId, look);
  const bark = withTreeShader(
    withAtmosphereFog(plain.bark.clone(), 'ground'),
    false,
  ) as MeshStandardMaterial;
  const leaf = withTreeShader(
    withAtmosphereFog(plain.leaf.clone(), 'ground'),
    true,
  ) as MeshStandardMaterial;
  // The proxy stands in for a whole tree at a few dozen pixels, so it carries
  // the crown's colour rather than the trunk's and is lit flat. `leafTint` is a
  // multiplier over the leaf atlas, near white for most species, so the atlas
  // itself has to be averaged: the tint alone would paint a pale grey forest.
  const proxy = withAtmosphereFog(
    new MeshLambertMaterial({
      name: `${speciesId}-proxy`,
      color: new Color(look.leafTint),
      flatShading: true,
    }),
    'ground',
  );
  void crownColour(look).then((c) => {
    if (c) proxy.color.copy(c);
  });
  const ir = withTreeShader(
    new MeshLambertMaterial({ name: `${speciesId}-ir`, color: IR.trees }),
    false,
  );
  set = { bark, leaf, proxy, ir };
  sceneMaterials.set(speciesId, set);
  return set;
}

// --- loading --------------------------------------------------------------

const models = new Map<string, Promise<Object3D | null>>();
let gltfLoader: GLTFLoader | null = null;

/**
 * Load a tree GLB once, outside React's suspense.
 *
 * The models arrive while a run is already on screen, so suspending the view on
 * them would blank the terrain; the caller draws nothing until they are here.
 * The pipeline's meshopt decoder is needed, but not the KTX2 one: a tree GLB
 * carries no textures (decision 202).
 */
export function loadTreeModel(file: string): Promise<Object3D | null> {
  let job = models.get(file);
  if (!job) {
    gltfLoader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    job = gltfLoader
      .loadAsync(`${TREES_DIR}/${file}`)
      .then((gltf) => gltf.scene as Object3D)
      .catch(() => null);
    models.set(file, job);
  }
  return job;
}

const crowns = new Map<string, Promise<Color | null>>();

/**
 * The colour a species' crown averages to, for the far proxy.
 *
 * Taken from the leaf atlas itself, weighted by alpha so the empty half of a
 * card counts for nothing, and multiplied by the species' tint. Doing it here
 * rather than in the build script keeps the proxy honest if a leaf set is ever
 * swapped, and costs one canvas read a species.
 */
export function crownColour(look: TreeLook): Promise<Color | null> {
  const key = `${look.leaf}#${look.leafTint}`;
  let job = crowns.get(key);
  if (!job) {
    job = averageOf(`${TREES_DIR}/tex/${look.leaf}_color.png`)
      .then((c) => (c ? c.multiply(new Color(look.leafTint)) : null))
      .catch(() => null);
    crowns.set(key, job);
  }
  return job;
}

function averageOf(url: string): Promise<Color | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onerror = () => resolve(null);
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return resolve(null);
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let i = 0; i < data.length; i += 4) {
        const w = data[i + 3]! / 255;
        r += data[i]! * w;
        g += data[i + 1]! * w;
        b += data[i + 2]! * w;
        a += w;
      }
      if (a <= 0) return resolve(null);
      // The atlas is sRGB; the renderer works in linear light.
      resolve(new Color().setRGB(r / a / 255, g / a / 255, b / a / 255, SRGBColorSpace));
    };
    img.src = url;
  });
}
