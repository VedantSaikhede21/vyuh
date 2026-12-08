// Generate the tree models (realism plan R4).
//
//   node scripts/trees/build.mjs [speciesId…] [--raw-only] [--texture-size N]
//
// EZ-Tree (MIT, @dgreenheck/ez-tree) builds each species from a preset tuned in
// species.mjs, three variants a species, two detail levels a variant. Each
// variant is written as one GLB holding both levels as named meshes, then put
// through scripts/assets/optimize.mjs (meshopt + KTX2) into
// apps/web/public/models/trees/.
//
// Geometry only: the GLB carries positions, normals and UVs, and names each
// material `bark` or `leaf`. The bark and leaf textures are shipped separately
// and bound at runtime, so their resolution can change without regenerating a
// single tree, and one texture set serves every variant that uses it.
//
// Every tree is normalised to exactly 1.0 unit tall with its trunk at the
// origin. Real heights live in index.json and are applied per instance, so the
// renderer has one scale path and placement owns the size.
//
// EZ-Tree is a browser library: three's ImageLoader wants a DOM, and
// GLTFExporter reads its finished Blob through a FileReader. Both are shimmed
// below — nothing here touches a GPU, so the script runs anywhere Node does.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const RAW = path.join(HERE, 'raw');
const OUT = path.join(REPO, 'apps/web/public/models/trees');

// ---------------------------------------------------------------- DOM shims

globalThis.self = globalThis;
globalThis.document = {
  // three's ImageLoader makes an <img> and sets .src. Nothing loads it: the
  // exported GLB carries no textures, so the element only has to exist.
  createElementNS: () => ({
    addEventListener() {},
    removeEventListener() {},
    set src(_v) {},
    get src() {
      return '';
    },
    width: 1,
    height: 1,
    style: {},
  }),
  createElement: () => ({ getContext: () => null, style: {} }),
};
class NodeFileReader {
  constructor() {
    this.result = null;
    this.onloadend = null;
    this.onerror = null;
  }
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then(
      (b) => {
        this.result = b;
        this.onloadend?.();
      },
      (e) => this.onerror?.(e),
    );
  }
  readAsDataURL(blob) {
    blob.arrayBuffer().then(
      (b) => {
        this.result =
          `data:${blob.type || 'application/octet-stream'};base64,` +
          Buffer.from(b).toString('base64');
        this.onloadend?.();
      },
      (e) => this.onerror?.(e),
    );
  }
}
globalThis.FileReader = NodeFileReader;

// -------------------------------------------------------------------- setup

const { SPECIES, VARIANTS, NICHES, reduceForLod1, variantSeed } = await import('./species.mjs');
const { Tree } = await import('@dgreenheck/ez-tree');
const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
const { Box3, Group, MeshStandardMaterial, Vector3 } = await import('three');

const args = process.argv.slice(2);
const rawOnly = args.includes('--raw-only');
const sizeAt = args.indexOf('--texture-size');
const textureSize = sizeAt >= 0 ? args[sizeAt + 1] : '2048';
const wanted = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--texture-size');
const todo = wanted.length ? SPECIES.filter((s) => wanted.includes(s.id)) : SPECIES;
if (!todo.length) {
  console.error(`no such species: ${wanted.join(', ')}`);
  console.error(`known: ${SPECIES.map((s) => s.id).join(', ')}`);
  process.exit(2);
}

fs.mkdirSync(RAW, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

// ----------------------------------------------------------------- building

/** Build one tree and return its Group, already normalised to 1.0 tall. */
function buildTree(species, variant, lod) {
  const tree = new Tree();
  tree.loadPreset(species.preset);
  species.tune(tree.options);
  if (lod === 1) reduceForLod1(tree.options);
  tree.options.seed = variantSeed(species.id, variant);
  tree.generate();

  // EZ-Tree hands back Phong materials pointing at its own bundled textures.
  // Replace them with plain Standard materials named for what they are: the app
  // binds the real maps, and the exporter has no image to serialise.
  tree.traverse((o) => {
    if (!o.isMesh) return;
    // EZ-Tree names them `branches` and `leaves`.
    const isLeaf = /^leaf|^leav/.test((o.material?.name ?? '').toLowerCase());
    o.material = new MeshStandardMaterial({
      name: isLeaf ? 'leaf' : 'bark',
      roughness: isLeaf ? 0.75 : 0.92,
      metalness: 0,
      transparent: false,
      alphaTest: isLeaf ? 0.4 : 0,
      side: isLeaf ? 2 : 0,
    });
    o.name = isLeaf ? `leaf_lod${lod}` : `bark_lod${lod}`;
  });

  // Normalise: trunk base at the origin, exactly one unit tall.
  const box = new Box3().setFromObject(tree);
  const height = box.max.y - box.min.y;
  if (!(height > 0)) throw new Error(`${species.id} v${variant} lod${lod}: zero height`);
  const centre = new Vector3((box.min.x + box.max.x) / 2, 0, (box.min.z + box.max.z) / 2);
  const group = new Group();
  group.name = `${species.id}_v${variant}_lod${lod}`;
  group.add(tree);
  tree.position.set(-centre.x, -box.min.y, -centre.z);
  group.scale.setScalar(1 / height);
  group.updateMatrixWorld(true);
  return {
    group,
    heightUnits: height,
    box,
    look: {
      bark: tree.options.bark.type,
      leaf: tree.options.leaves.type,
      barkTint: tree.options.bark.tint,
      leafTint: tree.options.leaves.tint,
      alphaTest: tree.options.leaves.alphaTest,
    },
  };
}

/**
 * Copy EZ-Tree's bark and leaf maps next to the models. They are part of the
 * MIT-licensed package; its own README credits Poly Haven (CC0) for the oak and
 * willow bark and texturecan for birch and pine. Recorded in
 * docs/realism-sources.md. Copied rather than bundled so a sharper set can
 * replace one file without regenerating a single tree.
 */
function copyTextures() {
  const from = path.join(REPO, 'node_modules/@dgreenheck/ez-tree/src/lib/assets');
  if (!fs.existsSync(from)) {
    // pnpm keeps the real files under .pnpm; resolve through the package itself.
    throw new Error(`EZ-Tree assets not found at ${from} — run pnpm install`);
  }
  const to = path.join(OUT, 'tex');
  fs.mkdirSync(to, { recursive: true });
  let n = 0;
  let bytes = 0;
  for (const kind of ['bark', 'leaves']) {
    for (const f of fs.readdirSync(path.join(from, kind))) {
      if (!/\.(jpg|png)$/i.test(f)) continue;
      const dst = path.join(to, f);
      fs.copyFileSync(path.join(from, kind, f), dst);
      bytes += fs.statSync(dst).size;
      n++;
    }
  }
  console.log(
    `textures: ${n} files, ${(bytes / 1048576).toFixed(1)} MB -> ${path.relative(REPO, to)}`,
  );
}

/**
 * Bark and leaf triangles. A species whose last branch level has no children
 * spawns no leaves at all (EZ-Tree hangs them off the last level), and the tree
 * still exports cleanly as a bare frame — so this is checked, never assumed.
 */
function triSplit(root) {
  let bark = 0;
  let leaf = 0;
  root.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry;
    const n = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
    if ((o.material?.name ?? '') === 'leaf') leaf += n;
    else bark += n;
  });
  return { bark: Math.round(bark), leaf: Math.round(leaf) };
}

function countTris(root) {
  let tris = 0;
  root.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry;
    tris += g.index ? g.index.count / 3 : g.attributes.position.count / 3;
  });
  return Math.round(tris);
}

const exporter = new GLTFExporter();
const index = { version: 1, species: {}, niches: NICHES };
let rawBytes = 0;
let outBytes = 0;

for (const species of todo) {
  const files = [];
  let lastLook = null;
  for (let v = 0; v < VARIANTS; v++) {
    const scene = new Group();
    scene.name = `${species.id}_v${v}`;
    const tris = [];
    let crownW = 0;
    let appearance = null;
    for (const lod of [0, 1]) {
      const { group, box, heightUnits, look } = buildTree(species, v, lod);
      if (lod === 0) appearance = look;
      const split = triSplit(group);
      if (split.bark === 0 || split.leaf === 0) {
        throw new Error(
          `${species.id} v${v} lod${lod}: ${split.bark} bark and ${split.leaf} leaf triangles — ` +
            'check branch.levels against the preset children[] (a level with no children ' +
            'spawns no leaves)',
        );
      }
      scene.add(group);
      tris.push(countTris(group));
      if (lod === 0) {
        crownW = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / heightUnits;
      }
    }
    const glb = await exporter.parseAsync(scene, { binary: true });
    const stem = `${species.id}_v${v}`;
    const rawPath = path.join(RAW, `${stem}.glb`);
    fs.writeFileSync(rawPath, Buffer.from(glb));
    rawBytes += glb.byteLength;

    let outPath = rawPath;
    if (!rawOnly) {
      outPath = path.join(OUT, `${stem}.glb`);
      execFileSync(
        process.execPath,
        [
          path.join(REPO, 'scripts/assets/optimize.mjs'),
          rawPath,
          outPath,
          '--texture-size',
          textureSize,
          // Leaves are alpha-test cards; a simplifier welds and shreds them.
          '--no-simplify',
          // The bark and leaf maps are bound at runtime, so nothing in the GLB
          // reads the UVs and they would otherwise be pruned away.
          '--keep-attributes',
          // Both detail levels share the bark and leaf materials, and join
          // welds every primitive of one material together: without this the
          // file holds one mesh with lod0 and lod1 on top of each other.
          '--no-join',
        ],
        { stdio: ['ignore', 'ignore', 'inherit'] },
      );
      outBytes += fs.statSync(outPath).size;
    }
    lastLook = appearance;
    files.push(path.basename(outPath));
    console.log(
      `${stem.padEnd(18)} lod0 ${String(tris[0]).padStart(6)} tris · lod1 ${String(tris[1]).padStart(5)} tris` +
        ` · crown ${crownW.toFixed(2)}×h · ${(fs.statSync(outPath).size / 1024).toFixed(0)} KB`,
    );
  }
  index.species[species.id] = {
    label: species.label,
    heightM: species.heightM,
    where: species.where,
    look: lastLook,
    files,
  };
}

if (!rawOnly) {
  copyTextures();
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  // The placement pass reads the same list, so models and positions cannot drift.
  const forPython = {
    version: index.version,
    niches: NICHES,
    species: SPECIES.map((s) => ({ id: s.id, heightM: s.heightM, where: s.where })),
  };
  fs.writeFileSync(
    path.join(REPO, 'scripts/terrain/species.json'),
    `${JSON.stringify(forPython, null, 2)}\n`,
  );
}

console.log(
  `\n${todo.length} species × ${VARIANTS} variants · raw ${(rawBytes / 1048576).toFixed(1)} MB` +
    (rawOnly ? '' : ` → shipped ${(outBytes / 1048576).toFixed(1)} MB`),
);
