// Realism plan R1 (throwaway with /dev/takram): screenshot, question-3 probe
// contrast and frame time on the dev route, on the NVIDIA (scripts/gpu.ts; GPU=amd
// for the AMD).
//
//   node apps/web/scripts/takram-check.ts "<query>" <out.jpg> [--measure] [--frames]
//
// --frames: 5 s warm-up, then three 10 s windows; the median window (by mean
// frame time) is reported with all three, as e2e/fps.spec.ts does.

import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { GPU_ARGS } from './gpu.ts';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const [query, out] = process.argv.slice(2);
const measure = process.argv.includes('--measure');
const frames = process.argv.includes('--frames');
if (!query || !out) {
  console.error('usage: takram-check.ts "<query>" <out.jpg> [--measure] [--frames]');
  process.exit(2);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: GPU_ARGS });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`);
});
await page.goto(`${BASE}/dev/takram?${query}`);
await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
await page.waitForFunction(() => window.__takram?.ready === true, null, { timeout: 180_000 });
await page.waitForTimeout(4000); // cloud history and shadow maps settle
if (!query.includes('takram=0') && !process.argv.includes('--no-calibrate')) {
  // Twice: the sky beside the boards depends a little on the haze it is compared with.
  for (let i = 0; i < 2; i++) {
    const c = await page.evaluate(() => window.__takram!.calibrateAir());
    console.log('air calibration:', JSON.stringify(c));
    await page.waitForTimeout(1500);
  }
}
if (!query.includes('takram=0') && !process.argv.includes('--no-sky-haze')) {
  await page.evaluate(() => window.__takram!.setSkyHaze(true));
  await page.waitForTimeout(1500);
  console.log('sky haze: on');
}
const info = await page.evaluate(() => ({
  gpu: window.__takram!.gpu,
  info: window.__takram!.info,
}));
console.log('GPU:', info.gpu);
console.log('info:', JSON.stringify(info.info));
if (process.argv.includes('--debug')) {
  console.log(
    'debug:',
    JSON.stringify(await page.evaluate(() => window.__takram!.debug()), null, 1),
  );
}
await page.screenshot({ path: resolve(out), type: 'jpeg', quality: 90 });
console.log('screenshot', out);

if (measure) {
  const rows = await page.evaluate(() => window.__takram!.measure());
  console.table(
    rows.map((r) => ({
      probe: r.id,
      range: r.rangeM,
      kind: r.kind,
      board: r.board.toExponential(3),
      background: r.background.toExponential(3),
      'contrast %': r.contrastPct.toFixed(2),
      'Koschmieder %': r.koschmiederPct.toFixed(2),
    })),
  );
}

if (frames) {
  const window_ = async (ms: number) => {
    await page.evaluate(() => (window.__takram!.frames = []));
    await page.waitForTimeout(ms);
    return page.evaluate(() => {
      const f = window.__takram!.frames.slice(1);
      const sorted = [...f].sort((a, b) => a - b);
      const mean = f.reduce((a, b) => a + b, 0) / f.length;
      return {
        meanMs: Math.round(mean * 100) / 100,
        p95Ms: Math.round(sorted[Math.floor(sorted.length * 0.95)]! * 100) / 100,
        fps: Math.round(1000 / mean),
      };
    });
  };
  await window_(5000);
  const ws = [await window_(10_000), await window_(10_000), await window_(10_000)];
  const median = [...ws].sort((a, b) => a.meanMs - b.meanMs)[1]!;
  console.log('frames median:', JSON.stringify(median), 'windows:', JSON.stringify(ws));
}
if (errors.length) console.log('page messages:', errors.slice(0, 12));
await browser.close();
