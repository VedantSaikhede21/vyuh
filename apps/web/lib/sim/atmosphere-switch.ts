// The atmosphere phase's old-look switch (docs/plans/atmosphere-plan.md §4): add
// `?atmos=0` to the URL to draw today's linear fog and sky instead of the
// physical fog, so before / after stills come from the same build. Without the
// parameter, localStorage `vyuh.atmos` = `0` does the same (the FPS spec sets it,
// because its sessions open through client-side navigation). Read once per page
// load: materials are wrapped when their modules load. Remove when the user
// approves the new look for good.

export const ATMOS_STORAGE_KEY = 'vyuh.atmos';

let enabled: boolean | null = null;

function readSwitch(): string | null {
  const param = new URLSearchParams(window.location.search).get('atmos');
  if (param !== null) return param;
  try {
    return window.localStorage.getItem(ATMOS_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** True unless the page was opened with `?atmos=0` (or the storage key says 0). */
export function atmosEnabled(): boolean {
  if (enabled !== null) return enabled;
  try {
    enabled = readSwitch() !== '0';
  } catch {
    // No window (server render): the default look.
    enabled = true;
  }
  return enabled;
}

/** Tone curves the step-3 comparison renders (atmosphere plan step 3). */
export type ToneChoice = 'AGX' | 'NEUTRAL' | 'NONE';
/** Until the user picks from the step-3 stills. */
export const DEFAULT_TONE: ToneChoice = 'NEUTRAL';

/** Dev comparison parameter `?tm=agx|neutral|none`; otherwise the default. */
export function toneChoice(): ToneChoice {
  try {
    const tm = new URLSearchParams(window.location.search).get('tm')?.toUpperCase();
    return tm === 'AGX' || tm === 'NEUTRAL' || tm === 'NONE' ? tm : DEFAULT_TONE;
  } catch {
    return DEFAULT_TONE;
  }
}

/** Dev comparison parameter `?skydim=` (decision 167's tactical sky dim), or undefined. */
export function devSkyDim(): number | undefined {
  try {
    const v = Number(new URLSearchParams(window.location.search).get('skydim'));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Dev comparison parameter `?clouds=0`: no cloud layer and no cloud shadows, so
 * the layer's cost and its look can both be judged against the same build
 * (realism plan R2). The FPS spec also sets localStorage `vyuh.clouds` = `0`.
 */
export const CLOUDS_STORAGE_KEY = 'vyuh.clouds';

export function cloudsEnabled(): boolean {
  try {
    const param = new URLSearchParams(window.location.search).get('clouds');
    if (param !== null) return param !== '0';
    return window.localStorage.getItem(CLOUDS_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

/**
 * Track symbols, zones and site rings keep their exact token colours under the
 * new tone curve (step 3); the old look leaves them tone-mapped as it always did.
 */
export function overlayToneMapped(): boolean {
  return !atmosEnabled();
}
