// Tree species for the three terrain presets (realism plan R4).
//
// Each entry is one representative species, tuned from an EZ-Tree preset to the
// shape and height in the plan's table. Heights are typical adult ranges from
// public forestry descriptions; they are representative, not a survey. Sources
// are listed in docs/realism-sources.md.
//
// `where` is read by scripts/terrain/build_display.py through species.json, so
// the placement pass and the models always agree on the species list and order.
// The index in SPECIES is the `kind` byte in vegetation.bin — append only.

/** @typedef {'JK_MOUNTAIN' | 'PUNJAB_PLAINS' | 'URBAN_GENERIC'} PresetName */

/**
 * Niches a species can be placed in. The Python placement pass owns the rules;
 * these names are the contract between it and this file.
 *
 * - `forest`    closed canopy on a slope, from the land cover
 * - `treeline`  the thinning band at the top of the forest
 * - `valley`    flat ground near houses and water in the mountains
 * - `fieldEdge` a row along the boundary between two worked fields
 * - `waterway`  a row along a canal or stream
 * - `roadside`  a row along a road or track
 * - `village`   scattered around houses and yards
 * - `street`    town streets and compounds
 */
export const NICHES = /** @type {const} */ ([
  'forest',
  'treeline',
  'valley',
  'fieldEdge',
  'waterway',
  'roadside',
  'village',
  'street',
]);

/** Variants per species: three seeds, so a row of trees is not one shape repeated. */
export const VARIANTS = 3;

/**
 * @typedef {object} Species
 * @property {string} id          file name stem and the key in index.json
 * @property {string} label       shown in docs, not in the UI
 * @property {string} preset      EZ-Tree preset to start from
 * @property {[number, number]} heightM  typical adult height range
 * @property {Partial<Record<PresetName, Partial<Record<typeof NICHES[number], number>>>>} where
 *   relative weight of this species in that preset's niche; 0 or missing = absent
 * @property {(o: any) => void} tune  mutates the EZ-Tree options in place
 */

// `leaves.size` is relative to the preset, not absolute: Oak Large ships 4.5,
// Pine Medium 1.435. Always scale it (`*=`), never assign a number, or a species
// silently ends up with leaves a third of the right size.

/** Pull a branch level's value whatever its shape (EZ-Tree keys them "0".."3"). */
function scaleLevels(obj, factor) {
  for (const k of Object.keys(obj)) obj[k] = obj[k] * factor;
}

/** @type {Species[]} */
export const SPECIES = [
  {
    id: 'deodar',
    label: 'Deodar cedar (Cedrus deodara)',
    preset: 'Pine Large',
    heightM: [25, 45],
    where: { JK_MOUNTAIN: { forest: 3, valley: 1 } },
    tune(o) {
      o.type = 'evergreen';
      o.bark.type = 'pine';
      o.leaves.type = 'pine';
      // Wide, drooping tiers: branches start low, reach out, and hang.
      // Pine Large has children[2] = 0, so level 3 would spawn nothing and the
      // leaves, which hang off the last level, would vanish. Two levels only.
      o.branch.levels = 2;
      o.branch.angle[1] = 78;
      o.branch.angle[2] = 88;
      o.branch.start[1] = 0.1;
      scaleLevels(o.branch.length, 1.25);
      // Half the twigs: each one carries 36 double-sided leaf cards, so the twig
      // count, not the trunk, sets the triangle bill for a conifer.
      o.branch.children[0] = Math.round(o.branch.children[0] * 0.48);
      o.leaves.count = 40;
      o.leaves.size *= 0.9; // dense sprays of short needles
      o.leaves.tint = 0xb9c9ad; // grey-blue green
    },
  },
  {
    id: 'bluepine',
    label: 'Blue pine (Pinus wallichiana)',
    preset: 'Pine Medium',
    heightM: [25, 40],
    where: { JK_MOUNTAIN: { forest: 3, treeline: 1 } },
    tune(o) {
      o.type = 'evergreen';
      o.bark.type = 'pine';
      o.leaves.type = 'pine';
      // Open crown, long needles, bare lower trunk.
      o.branch.start[1] = 0.38;
      o.branch.children[0] = Math.round(o.branch.children[0] * 0.8);
      o.leaves.count = 30;
      o.leaves.size *= 1.35; // long needles, open crown
      o.leaves.tint = 0xa9c4a2;
    },
  },
  {
    id: 'fir',
    label: 'Himalayan fir and spruce (Abies pindrow, Picea smithiana)',
    preset: 'Pine Large',
    heightM: [35, 55],
    where: { JK_MOUNTAIN: { forest: 2, treeline: 3 } },
    tune(o) {
      o.type = 'evergreen';
      o.bark.type = 'pine';
      o.leaves.type = 'pine';
      // A narrow dark spire: short branches, held close, all the way down.
      o.branch.levels = 2;
      o.branch.start[1] = 0.08;
      scaleLevels(o.branch.length, 0.7);
      scaleLevels(o.branch.radius, 0.85);
      o.branch.angle[1] = 54; // held close to the trunk, so the spire stays narrow
      o.branch.children[0] = Math.round(o.branch.children[0] * 0.5);
      o.leaves.count = 46;
      o.leaves.size *= 0.62; // short needles packed tight
      o.leaves.tint = 0x6f8a6a; // dark
    },
  },
  {
    id: 'birch',
    label: 'Himalayan birch (Betula utilis)',
    preset: 'Aspen Small',
    heightM: [6, 12],
    where: { JK_MOUNTAIN: { treeline: 4 } },
    tune(o) {
      o.type = 'deciduous';
      o.bark.type = 'birch';
      o.leaves.type = 'ash';
      // Short, crooked and sparse: this is the last tree before bare rock.
      o.branch.gnarliness[0] = (o.branch.gnarliness[0] ?? 0.1) + 0.12;
      o.leaves.count = Math.round(o.leaves.count * 0.8);
      o.leaves.size *= 0.8;
      o.leaves.tint = 0x9fb274;
      o.bark.tint = 0xe8e4dc; // pale trunk
    },
  },
  {
    id: 'poplar',
    label: 'Poplar (Populus nigra, planted in rows)',
    preset: 'Aspen Medium',
    heightM: [20, 35],
    where: {
      JK_MOUNTAIN: { valley: 3 },
      PUNJAB_PLAINS: { fieldEdge: 3, waterway: 3, roadside: 2 },
    },
    tune(o) {
      o.type = 'deciduous';
      o.bark.type = 'birch';
      o.leaves.type = 'aspen';
      // The column: branches held almost vertical, crown no wider than a few metres.
      o.branch.levels = 2;
      o.branch.angle[1] = 24;
      o.branch.angle[2] = 20;
      scaleLevels(o.branch.length, 0.55);
      o.branch.children[0] = Math.round(o.branch.children[0] * 1.5);
      o.leaves.count = 38;
      o.leaves.size *= 0.8; // small leaves, densely held
      o.leaves.tint = 0xa8c060;
    },
  },
  {
    id: 'chinar',
    label: 'Chinar and willow (Platanus orientalis, Salix)',
    preset: 'Oak Large',
    heightM: [15, 30],
    where: { JK_MOUNTAIN: { valley: 4 } },
    tune(o) {
      o.type = 'deciduous';
      o.bark.type = 'willow';
      o.leaves.type = 'oak';
      // One heavy trunk that forks low into a broad round head.
      o.branch.angle[1] = 58;
      scaleLevels(o.branch.radius, 1.15);
      o.leaves.count = 26;
      o.leaves.size *= 0.95; // broad palmate leaves
      o.leaves.tint = 0x8fb067;
    },
  },
  {
    id: 'eucalyptus',
    label: 'Eucalyptus (planted on field edges and roads)',
    preset: 'Ash Large',
    heightM: [20, 35],
    where: { PUNJAB_PLAINS: { fieldEdge: 2, roadside: 3, waterway: 1 } },
    tune(o) {
      o.type = 'deciduous';
      o.bark.type = 'birch';
      o.leaves.type = 'ash';
      // Tall and thin with a small head: a bare pole for most of its height.
      o.branch.levels = 2;
      o.branch.start[1] = 0.55;
      o.branch.angle[1] = 38;
      scaleLevels(o.branch.length, 0.7);
      scaleLevels(o.branch.radius, 0.72);
      o.leaves.count = 30;
      o.leaves.size *= 0.6; // narrow leaves that hang
      o.leaves.tint = 0x97ab84; // grey-green
    },
  },
  {
    id: 'shisham',
    label: 'Shisham, dek and kikar (Dalbergia sissoo, Melia, Acacia)',
    preset: 'Oak Medium',
    heightM: [8, 20],
    where: {
      PUNJAB_PLAINS: { village: 4, roadside: 1, fieldEdge: 1 },
      URBAN_GENERIC: { street: 1 },
    },
    tune(o) {
      o.type = 'deciduous';
      o.bark.type = 'oak';
      o.leaves.type = 'oak';
      // Round and spreading, wider than it is tall once it is old.
      o.branch.angle[1] = 68;
      scaleLevels(o.branch.length, 1.1);
      o.leaves.count = 34;
      o.leaves.size *= 0.9;
      o.leaves.tint = 0x86a259;
    },
  },
  {
    id: 'neem',
    label: 'Neem and other round street trees (Azadirachta indica)',
    preset: 'Oak Small',
    heightM: [8, 18],
    where: { URBAN_GENERIC: { street: 4, village: 2 }, PUNJAB_PLAINS: { village: 2 } },
    tune(o) {
      o.type = 'deciduous';
      o.bark.type = 'oak';
      o.leaves.type = 'oak';
      // A dense round crown on a short clear trunk: the shape a street tree is cut to.
      o.branch.start[1] = 0.42;
      o.branch.angle[1] = 72;
      o.leaves.count = 42;
      o.leaves.size *= 1.5; // Oak Small's leaf is small for a neem
      o.leaves.tint = 0x7f9c58;
    },
  },
];

/**
 * The cheaper detail level: one branch level fewer, coarser rings, about half the
 * leaves at a larger size so the crown keeps its silhouette. Leaves are alpha-test
 * cards, so a mesh simplifier would shred them; dropping whole cards is the only
 * reduction that still looks like a tree.
 */
export function reduceForLod1(o) {
  o.branch.levels = Math.max(1, o.branch.levels - 1);
  for (const k of Object.keys(o.branch.sections)) {
    o.branch.sections[k] = Math.max(3, Math.round(o.branch.sections[k] * 0.6));
  }
  for (const k of Object.keys(o.branch.segments)) {
    o.branch.segments[k] = Math.max(3, Math.round(o.branch.segments[k] * 0.6));
  }
  o.leaves.count = Math.max(6, Math.round(o.leaves.count * 0.5));
  o.leaves.size = o.leaves.size * 1.3;
  o.leaves.billboard = 'single';
}

/** Stable per-variant seed, so a rebuild gives byte-identical trees. */
export function variantSeed(speciesId, variant) {
  let h = 2166136261;
  for (const ch of `${speciesId}#${variant}`) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % 100000;
}
