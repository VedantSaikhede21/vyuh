import { createHeightmap, type Heightmap } from '@vyuh/sim-core';
import { describe, expect, it } from 'vitest';
import {
  CLEAR_FADE_M,
  CLEAR_FULL_M,
  decodeTrees,
  postClearings,
  TREE_LOD1_RANGE_M,
  TREE_PROXY_RANGE_M,
  treeLodDistances,
  TREE_RECORD_BYTES,
  TREE_VARIANTS,
} from '@/lib/trees/tree-field';

// Trees (realism plan R4b). The geometry and the shader need a GPU, so what is
// tested here is the record decode and the detail thresholds.

const SIZE_M = 2_000;

function flatMap(elevation = 0): Heightmap {
  return createHeightmap(SIZE_M, 4, new Float32Array(16).fill(elevation));
}

/** One vegetation.bin, from fractions of the preset. */
function bin(records: { u: number; v: number; kind: number; scale: number }[]): ArrayBuffer {
  const buffer = new ArrayBuffer(records.length * TREE_RECORD_BYTES);
  const view = new DataView(buffer);
  records.forEach((r, i) => {
    const at = i * TREE_RECORD_BYTES;
    view.setUint16(at, Math.round(r.u * 65535), true);
    view.setUint16(at + 2, Math.round(r.v * 65535), true);
    view.setUint8(at + 4, r.kind);
    view.setUint8(at + 5, r.scale);
  });
  return buffer;
}

const RANGES = [
  [10, 20],
  [30, 50],
] as const;

describe('decodeTrees', () => {
  it('puts a tree where the record says, in three coordinates', () => {
    // East of centre and north of centre: +x, and -z, because north is -z.
    const trees = decodeTrees(bin([{ u: 0.75, v: 0.75, kind: 0, scale: 0 }]), flatMap(), RANGES);
    expect(trees).toHaveLength(1);
    const g = trees[0]!;
    expect(g.count).toBe(1);
    expect(g.position[0]).toBeCloseTo(SIZE_M * 0.25, 1);
    expect(g.position[2]).toBeCloseTo(-SIZE_M * 0.25, 1);
  });

  it('puts the tree on the ground', () => {
    const trees = decodeTrees(bin([{ u: 0.5, v: 0.5, kind: 0, scale: 0 }]), flatMap(137), RANGES);
    expect(trees[0]!.position[1]).toBeCloseTo(137, 3);
  });

  it('reads the scale byte across the species height range', () => {
    const records = [
      { u: 0.2, v: 0.2, kind: 1, scale: 0 },
      { u: 0.3, v: 0.3, kind: 1, scale: 255 },
    ];
    const heights = decodeTrees(bin(records), flatMap(), RANGES).flatMap((g) =>
      Array.from(g.heightM),
    );
    expect(Math.min(...heights)).toBeCloseTo(30, 5);
    expect(Math.max(...heights)).toBeCloseTo(50, 5);
  });

  it('groups by species and variant, and never invents a variant', () => {
    const records = Array.from({ length: 300 }, (_, i) => ({
      u: (i % 17) / 17,
      v: (i % 13) / 13,
      kind: i % 2,
      scale: i & 255,
    }));
    const trees = decodeTrees(bin(records), flatMap(), RANGES);
    expect(trees.length).toBeGreaterThan(2);
    for (const g of trees) {
      expect(g.variant).toBeGreaterThanOrEqual(0);
      expect(g.variant).toBeLessThan(TREE_VARIANTS);
      expect(g.speciesIndex).toBeLessThan(RANGES.length);
      expect(g.position).toHaveLength(g.count * 3);
    }
    const total = trees.reduce((n, g) => n + g.count, 0);
    expect(total).toBe(records.length);
    // Every species is used, and more than one variant of it.
    for (const s of [0, 1]) {
      const variants = trees.filter((g) => g.speciesIndex === s);
      expect(variants.length).toBeGreaterThan(1);
    }
  });

  it('gives the same trees for the same file', () => {
    const buffer = bin(
      Array.from({ length: 50 }, (_, i) => ({ u: i / 50, v: 1 - i / 50, kind: i % 2, scale: i })),
    );
    const a = decodeTrees(buffer, flatMap(), RANGES);
    const b = decodeTrees(buffer, flatMap(), RANGES);
    expect(a.map((g) => [g.speciesIndex, g.variant, g.count])).toEqual(
      b.map((g) => [g.speciesIndex, g.variant, g.count]),
    );
    expect(Array.from(a[0]!.rotY)).toEqual(Array.from(b[0]!.rotY));
  });

  it('spreads the facings rather than lining every tree up', () => {
    const records = Array.from({ length: 400 }, (_, i) => ({
      u: ((i * 7919) % 65535) / 65535,
      v: ((i * 104729) % 65535) / 65535,
      kind: 0,
      scale: 0,
    }));
    const rot = decodeTrees(bin(records), flatMap(), RANGES).flatMap((g) => Array.from(g.rotY));
    expect(Math.min(...rot)).toBeLessThan(0.6);
    expect(Math.max(...rot)).toBeGreaterThan(5.7);
  });

  it('drops a record naming a species this build does not have', () => {
    const trees = decodeTrees(
      bin([
        { u: 0.5, v: 0.5, kind: 0, scale: 0 },
        { u: 0.6, v: 0.6, kind: 9, scale: 0 },
      ]),
      flatMap(),
      RANGES,
    );
    expect(trees.reduce((n, g) => n + g.count, 0)).toBe(1);
  });

  it('returns nothing for an empty file or an empty species list', () => {
    expect(decodeTrees(new ArrayBuffer(0), flatMap(), RANGES)).toEqual([]);
    expect(decodeTrees(bin([{ u: 0.5, v: 0.5, kind: 0, scale: 0 }]), flatMap(), [])).toEqual([]);
  });
});

describe('treeLodDistances', () => {
  const MAP_FOV = 50;
  const EO_FOV = 3;

  it('keeps the levels strictly apart, so each one can be chosen', () => {
    for (const fov of [0.5, 3, 20, 50, 90]) {
      for (const px of [360, 720, 1080]) {
        for (const viewM of [50, 2_000, 4_200]) {
          const d = treeLodDistances(30, fov, px, viewM);
          expect(d.lod1M).toBeGreaterThan(0);
          expect(d.proxyM).toBeGreaterThan(d.lod1M);
          expect(d.cullM).toBeGreaterThan(d.proxyM);
        }
      }
    }
  });

  it('holds full detail further out for a narrow camera', () => {
    const map = treeLodDistances(30, MAP_FOV, 1080, 4_200);
    const eo = treeLodDistances(30, EO_FOV, 720, 4_200);
    expect(eo.lod1M).toBeGreaterThan(map.lod1M);
    expect(eo.cullM).toBeGreaterThan(map.cullM);
  });

  it('does not let a zoomed camera draw trees without limit', () => {
    const eo = treeLodDistances(55, 0.5, 1080, 4_200);
    expect(eo.cullM).toBeLessThanOrEqual(4_200 * 2);
    expect(eo.lod1M).toBeLessThanOrEqual(TREE_LOD1_RANGE_M[1]);
    expect(eo.proxyM).toBeLessThanOrEqual(TREE_PROXY_RANGE_M[1]);
  });

  it('gives the map view about the draw distance its quality setting asks for', () => {
    expect(treeLodDistances(30, MAP_FOV, 1080, 4_200).cullM).toBeCloseTo(4_200, 0);
    expect(treeLodDistances(30, MAP_FOV, 1080, 2_000).cullM).toBeCloseTo(2_000, 0);
  });

  it('switches a tall tree later than a short one', () => {
    const fir = treeLodDistances(45, MAP_FOV, 1080, 4_200);
    const birch = treeLodDistances(9, MAP_FOV, 1080, 4_200);
    expect(fir.lod1M).toBeGreaterThan(birch.lod1M);
    expect(fir.proxyM).toBeGreaterThan(birch.proxyM);
  });

  it('holds detail further out on a taller window', () => {
    const tall = treeLodDistances(30, MAP_FOV, 2_160, 4_200);
    const short = treeLodDistances(30, MAP_FOV, 768, 4_200);
    expect(tall.lod1M).toBeGreaterThanOrEqual(short.lod1M);
    expect(tall.proxyM).toBeGreaterThan(short.proxyM);
  });
});

describe('the cleared ground a post stands on', () => {
  // A grid of trees over the whole preset, so a clearing can be counted against it.
  const grid = (() => {
    const records: { u: number; v: number; kind: number; scale: number }[] = [];
    for (let i = 0; i < 60; i++) {
      for (let j = 0; j < 60; j++) {
        records.push({ u: (i + 0.5) / 60, v: (j + 0.5) / 60, kind: 0, scale: 128 });
      }
    }
    return bin(records);
  })();
  const total = (buffer: ArrayBuffer, clearings: { x: number; z: number }[]) =>
    decodeTrees(buffer, flatMap(), RANGES, clearings).reduce((n, g) => n + g.count, 0);

  /** Distance from the clearing's centre to the nearest tree left standing. */
  function nearestKept(clearings: { x: number; z: number }[]): number {
    const groups = decodeTrees(grid, flatMap(), RANGES, clearings);
    let best = Infinity;
    for (const g of groups) {
      for (let i = 0; i < g.count; i++) {
        // Positions are three coordinates: z is -north, and the clearing is in sim x/z.
        const d = Math.hypot(
          g.position[i * 3]! - clearings[0]!.x,
          -g.position[i * 3 + 2]! - clearings[0]!.z,
        );
        if (d < best) best = d;
      }
    }
    return best;
  }

  it('leaves the full field standing when there is no post', () => {
    expect(total(grid, [])).toBe(3600);
  });

  it('takes every tree inside the cleared core', () => {
    expect(nearestKept([{ x: 0, z: 0 }])).toBeGreaterThan(CLEAR_FULL_M);
  });

  it('thins rather than cuts between the core and full density', () => {
    const kept = total(grid, [{ x: 0, z: 0 }]);
    // The ring between the two radii must keep some trees and lose some.
    const insideFade = 3600 - kept;
    expect(insideFade).toBeGreaterThan(0);
    const area = Math.PI * CLEAR_FADE_M ** 2;
    const allInFade = (area / SIZE_M ** 2) * 3600;
    expect(insideFade).toBeLessThan(allInFade);
  });

  it('is the same clearing every time', () => {
    const a = total(grid, [{ x: 120, z: -300 }]);
    const b = total(grid, [{ x: 120, z: -300 }]);
    expect(a).toBe(b);
    expect(a).not.toBe(total(grid, [{ x: -500, z: 200 }]));
  });

  it('clears around each post', () => {
    const one = total(grid, [{ x: -400, z: -400 }]);
    const two = total(grid, [
      { x: -400, z: -400 },
      { x: 400, z: 400 },
    ]);
    expect(two).toBeLessThan(one);
  });

  it('takes the sensor sites, once each, and not the assets', () => {
    const clearings = postClearings({
      sensors: [
        { x: 150, z: -950 },
        { x: 150, z: -950 },
        { x: 10, z: 20 },
      ],
    });
    expect(clearings).toEqual([
      { x: 150, z: -950 },
      { x: 10, z: 20 },
    ]);
  });
});
