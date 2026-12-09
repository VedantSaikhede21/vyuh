import type { Heightmap } from '@vyuh/sim-core';
import { sampleHeight, toThree } from '@vyuh/sim-core';

// Reading vegetation.bin into instance data, and choosing detail levels by how
// big a tree is on screen (realism plan R4).
//
// Record layout 2 (scripts/terrain/place_trees.py), 6 bytes a tree:
//
//   x, z   uint16   position over the preset, 0 = west / south edge
//   kind   uint8    index into the species list of index.json
//   scale  uint8    0..255 across that species' height range
//
// Layout 1 used the same six bytes with byte 4 unused, so a version 1 preset
// decodes as every tree being species 0. `meta.vegetationVersion` says which.
//
// Display only: the sim's line of sight reads the heightmap and the building
// footprints and never a tree (packages/sim-core/src/world.ts), so nothing here
// can change a detection, a track or a score.

export const TREE_RECORD_BYTES = 6;

/** Seeded variants a species ships; must match VARIANTS in scripts/trees/species.mjs. */
export const TREE_VARIANTS = 3;

/** One (species, variant) pair's trees, ready to become instances. */
export interface TreeInstances {
  readonly speciesIndex: number;
  readonly variant: number;
  readonly count: number;
  /** x, y, z in three coordinates (y on the ground), three floats a tree. */
  readonly position: Float32Array;
  /** Height in metres, one a tree. */
  readonly heightM: Float32Array;
  /** Rotation about up in radians, one a tree. */
  readonly rotY: Float32Array;
}

/** 32-bit mix, so a tree's variant and facing follow from where it stands. */
function hash(x: number, z: number, salt: number): number {
  let h = (Math.imul(x, 73856093) ^ Math.imul(z, 19349663) ^ Math.imul(salt, 83492791)) | 0;
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Split a preset's `vegetation.bin` into one group a (species, variant).
 *
 * `heightRanges` comes from the species index, in `kind` order. A record naming
 * a species the index does not have is dropped rather than guessed at: that only
 * happens when a preset was built against a newer species list.
 */
export function decodeTrees(
  buffer: ArrayBuffer,
  map: Heightmap,
  heightRanges: readonly (readonly [number, number])[],
): TreeInstances[] {
  const view = new DataView(buffer);
  const total = Math.floor(buffer.byteLength / TREE_RECORD_BYTES);
  const species = heightRanges.length;
  if (!species || !total) return [];
  const groups = species * TREE_VARIANTS;

  // Pass one counts, so each group gets exactly the arrays it needs.
  const counts = new Int32Array(groups);
  const slot = new Int32Array(total);
  for (let i = 0; i < total; i++) {
    const at = i * TREE_RECORD_BYTES;
    const kind = view.getUint8(at + 4);
    if (kind >= species) {
      slot[i] = -1;
      continue;
    }
    const x = view.getUint16(at, true);
    const z = view.getUint16(at + 2, true);
    const g = kind * TREE_VARIANTS + (hash(x, z, 1) % TREE_VARIANTS);
    slot[i] = g;
    counts[g]!++;
  }

  const out: TreeInstances[] = [];
  const index = new Int32Array(groups).fill(-1);
  for (let g = 0; g < groups; g++) {
    const n = counts[g]!;
    if (!n) continue;
    index[g] = out.length;
    out.push({
      speciesIndex: Math.floor(g / TREE_VARIANTS),
      variant: g % TREE_VARIANTS,
      count: n,
      position: new Float32Array(n * 3),
      heightM: new Float32Array(n),
      rotY: new Float32Array(n),
    });
  }

  const filled = new Int32Array(groups);
  const half = map.sizeM / 2;
  for (let i = 0; i < total; i++) {
    const g = slot[i]!;
    if (g < 0) continue;
    const group = out[index[g]!]!;
    const k = filled[g]!++;
    const at = i * TREE_RECORD_BYTES;
    const xi = view.getUint16(at, true);
    const zi = view.getUint16(at + 2, true);
    const x = (xi / 65535) * map.sizeM - half;
    const z = (zi / 65535) * map.sizeM - half;
    const p = toThree({ x, y: sampleHeight(map, x, z), z });
    group.position[k * 3] = p.x;
    group.position[k * 3 + 1] = p.y;
    group.position[k * 3 + 2] = p.z;
    const [lo, hi] = heightRanges[group.speciesIndex]!;
    group.heightM[k] = lo + (view.getUint8(at + 5) / 255) * (hi - lo);
    group.rotY[k] = (hash(xi, zi, 2) / 4294967296) * Math.PI * 2;
  }
  return out;
}

// --- detail levels ---------------------------------------------------------

/**
 * On-screen height in pixels below which a tree drops to the next level.
 *
 * Level 0 is 11k to 43k triangles and level 1 about a tenth of that, so level 0
 * only pays while the tree covers more pixels than it has triangles. The
 * thresholds are clamped in metres as well, because a narrow camera (the EO
 * view zoomed in) would otherwise ask for full detail across a whole valley.
 */
export const TREE_LOD1_PX = 150;
export const TREE_PROXY_PX = 34;
export const TREE_LOD1_RANGE_M = [120, 900] as const;
export const TREE_PROXY_RANGE_M = [500, 3_000] as const;

/** Vertical field of view the quality setting's tree distance was chosen at. */
export const TREE_REF_FOV_DEG = 50;
/** How much further a zoomed-in camera may see trees than the reference one. */
export const TREE_FOV_BOOST_MAX = 2;

export interface TreeLodDistances {
  /** Metres at which level 1 (reduced mesh) takes over from level 0. */
  readonly lod1M: number;
  /** Metres at which the far proxy takes over from level 1. */
  readonly proxyM: number;
  /** Metres beyond which no tree is drawn. */
  readonly cullM: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Where each level starts, for a species of this height in this view.
 *
 * `viewM` is the quality setting's draw distance (gpu-tier.ts), measured at the
 * reference field of view; a narrower camera keeps roughly the same angular
 * coverage, up to `TREE_FOV_BOOST_MAX`, so zooming the EO camera onto a far
 * hillside still shows trees on it.
 */
export function treeLodDistances(
  heightM: number,
  fovDeg: number,
  viewportPx: number,
  viewM: number,
): TreeLodDistances {
  const twoTan = 2 * Math.tan((Math.max(fovDeg, 0.05) * Math.PI) / 360);
  const atPx = (px: number) => (heightM * viewportPx) / (twoTan * px);
  const boost = clamp(TREE_REF_FOV_DEG / Math.max(fovDeg, 0.05), 1, TREE_FOV_BOOST_MAX);
  // The three thresholds must stay strictly apart: a level with the same start
  // as the next one can never be chosen, and the instancing library rejects it.
  const cullM = Math.max(Math.min(atPx(1), viewM * boost), 40);
  const proxyM = Math.min(clamp(atPx(TREE_PROXY_PX), ...TREE_PROXY_RANGE_M), cullM * 0.85);
  const lod1M = Math.min(clamp(atPx(TREE_LOD1_PX), ...TREE_LOD1_RANGE_M), proxyM * 0.85);
  return { lod1M, proxyM, cullM };
}
