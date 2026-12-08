// Ground close-ups: the shots that show what a step did to the surface itself,
// at the ranges where a trainee actually looks at it. The eight reference shots
// (render-reference.ts) judge the whole picture; these judge the ground, so the
// EO camera is aimed down at near terrain with a narrow field of view.
//
//   pnpm dev                                        # web :3000 (no API needed)
//   pnpm --filter @vyuh/web render:ground <step>     [g1 g3 ...]
//   REF_EXTRA=mats=0 pnpm --filter @vyuh/web render:ground r3-nomats
//
// Writes apps/web/e2e/reference/<step>/<id>-name.jpg, and cmp-<id>.jpg strips
// against <step>/../<REF_AGAINST> when that folder is given.

import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { GPU_ARGS, rendererString } from './gpu.ts';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const EXTRA = process.env.REF_EXTRA ? `&${process.env.REF_EXTRA}` : '';
/** Folder under e2e/reference to build side-by-side strips against. */
const AGAINST = process.env.REF_AGAINST;
const HERE = import.meta.dirname;
// The terrain cross-fades in only once every display texture is on the GPU, and
// the material set alone takes about three seconds to decode. Six seconds caught
// the fade half done and made the materials look like they flattened the ground.
const SETTLE_MS = 15000;
const HIDE_DEV = 'nextjs-portal { display: none !important; }';

interface Shot {
  id: string;
  name: string;
  query: string;
}

// Punjab for worked fields (the cropland class and the season tint), J&K for
// rock, scree and forest floor on real slopes, URBAN for hard standing. Each
// class is shot twice: once at the range where the material is fully faded in,
// and once where it is fading out, because a fade that pops is worse than no
// material at all.
const SHOTS: Shot[] = [
  { id: 'g1', name: 'punjab-crop-600m', query: 's=S15&t=70&defend=0&aim=165,-6&fov=12' },
  { id: 'g2', name: 'punjab-crop-near', query: 's=S15&t=70&defend=0&aim=165,-24&fov=20' },
  { id: 'g3', name: 'jk-slope-1500m', query: 's=S05&t=70&aim=95,-2&fov=12' },
  { id: 'g4', name: 'jk-ground-near', query: 's=S05&t=70&aim=95,-22&fov=20' },
  { id: 'g5', name: 'jk-rock-face', query: 's=S05&t=70&aim=20,8&fov=14' },
  { id: 'g6', name: 'punjab-low-sun', query: 's=S15&t=70&defend=0&hour=17:05&aim=250,-8&fov=16' },
];

const step = process.argv[2];
if (!step) {
  console.error('usage: render:ground <step> [shot ids…]');
  process.exit(2);
}
const only = new Set(process.argv.slice(3));
const root = resolve(HERE, '../e2e/reference');
const out = resolve(root, step);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: GPU_ARGS });
const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
await context.addInitScript(() => {
  try {
    localStorage.setItem('vyuh.settings.v1', JSON.stringify({ graphics: 'HIGH' }));
  } catch {
    // Storage blocked: Auto is used, and the GPU line below records it.
  }
});
const page = await context.newPage();
const gpu = await rendererString(page);
console.log('GPU:', gpu);

const files: string[] = [];
for (const shot of SHOTS) {
  if (only.size > 0 && !only.has(shot.id)) continue;
  const url = `${BASE}/dev/hero?${shot.query}&main=camera&pause=1${EXTRA}`;
  await page.goto(url);
  await page.addStyleTag({ content: HIDE_DEV });
  await page.waitForFunction(() => window.__vyuhHero?.ready === true, null, { timeout: 180_000 });
  await page.waitForTimeout(SETTLE_MS);
  const file = `${shot.id}-${shot.name}.jpg`;
  await page.screenshot({ path: resolve(out, file), type: 'jpeg', quality: 92 });
  files.push(file);
  console.log(`${file}  ${url}`);
}
await browser.close();

writeFileSync(
  resolve(out, 'ground-shots.json'),
  `${JSON.stringify(
    {
      step,
      takenAt: new Date().toISOString(),
      gpu,
      extra: process.env.REF_EXTRA ?? null,
      shots: SHOTS.filter((s) => only.size === 0 || only.has(s.id)),
    },
    null,
    2,
  )}\n`,
);

if (AGAINST) {
  // ImageMagick is how the earlier steps' cmp strips were made; without it the
  // stills are still there to open side by side.
  for (const file of files) {
    const before = resolve(root, AGAINST, file);
    if (!existsSync(before)) continue;
    const cmp = resolve(out, `cmp-${file}`);
    try {
      execSync(
        `magick montage "${before}" "${resolve(out, file)}" -tile 2x1 -geometry +4+4 "${cmp}"`,
      );
      console.log(`cmp-${file}`);
    } catch {
      console.warn(`no strip for ${file} (ImageMagick not on PATH)`);
    }
  }
}
