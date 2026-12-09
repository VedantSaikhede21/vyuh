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
 * Dev comparison parameter `?mats=0`: no photographed per-class ground materials
 * and no per-class roughness, so the step's look and its cost can both be judged
 * against the same build (realism plan R3 redo). The FPS spec also sets
 * localStorage `vyuh.mats` = `0`.
 */
export const MATERIALS_STORAGE_KEY = 'vyuh.mats';

export function groundMaterialsEnabled(): boolean {
  try {
    const param = new URLSearchParams(window.location.search).get('mats');
    if (param !== null) return param !== '0';
    return window.localStorage.getItem(MATERIALS_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

/**
 * Dev comparison parameter `?trees=0`: no trees at all, so the step's look and
 * its cost can both be judged against the same build (realism plan R4). The FPS
 * spec also sets localStorage `vyuh.trees` = `0`. `?trees=dbg` draws them and
 * logs what was built, species by species.
 */
export const TREES_STORAGE_KEY = 'vyuh.trees';

function treesParam(): string | null {
  try {
    const param = new URLSearchParams(window.location.search).get('trees');
    return param ?? window.localStorage.getItem(TREES_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function treesEnabled(): boolean {
  return treesParam() !== '0';
}

export function treeDebug(): boolean {
  return treesParam() === 'dbg';
}

/**
 * Dev parameter `?treelod=0|1|2`: draw every tree at that detail level whatever
 * its distance, so one level's look and cost can be judged on its own. Null is
 * the ordinary by-distance choice.
 */
export function treeLodPin(): number | null {
  try {
    const v = new URLSearchParams(window.location.search).get('treelod');
    const n = Number(v);
    return v !== null && Number.isInteger(n) && n >= 0 && n <= 2 ? n : null;
  } catch {
    return null;
  }
}

/**
 * Dev parameter `?gdbg=N`: draw one of the terrain shader's own fields instead
 * of the ground, so a land-cover weight or a material sample can be measured in
 * the real scene rather than argued about. It is a uniform, not a `#define`, so
 * every view is the same compiled program and switching between them is a page
 * load rather than a rebuild. 0 is the ordinary terrain.
 *
 *   1 class weights, R crop G grass B rock and bare
 *   2 material layers, R first/6 G second/6 B blend
 *   3 material colour sample      4 that layer's mean colour
 *   5 colour ratio (1 = no change, scaled by a third)
 *   6 roughness                   7 R detail fade G material fade B water
 *   8 generated structure, as height
 */
export function terrainDebug(): number {
  try {
    const v = Number(new URLSearchParams(window.location.search).get('gdbg'));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

/**
 * Track symbols, zones and site rings keep their exact token colours under the
 * new tone curve (step 3); the old look leaves them tone-mapped as it always did.
 */
export function overlayToneMapped(): boolean {
  return !atmosEnabled();
}
