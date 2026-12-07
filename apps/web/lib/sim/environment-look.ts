import type { SimEnvironment } from '@vyuh/sim-core';
import { toThree } from '@vyuh/sim-core';
import { Color } from 'three';
import { SKY } from '@/lib/theme/scene-colours';

// One environment for every view (SPEC §14): sun direction / colour / intensity
// from the sim's computed sun, sky by day and stars by night, fog from
// weather.visibilityM. The EO view gets the true visibility and darkness; the
// tactical view (a C2 map display) keeps a light floor and a softer fog so it
// stays usable as a map. Pure mapping, unit-tested.

export type EnvironmentVariant = 'tactical' | 'eo';

const SKY_DAY = new Color(SKY.day);
const SKY_NIGHT = new Color(SKY.night);
const SKY_DUSK = new Color(SKY.dusk);
const HAZE = new Color(SKY.haze);
const HEMI_SKY_DAY = new Color(SKY.hemiSkyDay);
const HEMI_SKY_NIGHT = new Color(SKY.hemiSkyNight);
const HEMI_GROUND_DAY = new Color(SKY.hemiGroundDay);
const HEMI_GROUND_NIGHT = new Color(SKY.hemiGroundNight);
const SUN_LOW = new Color(SKY.sunLow);
const SUN_HIGH = new Color(SKY.sunHigh);
const ZENITH_DAY = new Color(SKY.zenithDay);
const ZENITH_NIGHT = new Color(SKY.zenithNight);
const ZENITH_DUSK = new Color(SKY.zenithDusk);
/** The tactical map keeps its sky dim, so it stays a map with bright symbols on it. */
export const TACTICAL_SKY_DIM = 0.42;

/**
 * What worked flat farmland looks like each month, as a multiplier on the
 * satellite colour (realism plan R3, "field season tint").
 *
 * The Punjab imagery is a February–March median composite, so those months are
 * the reference and come out at 1. The rest follow the Indo-Gangetic double
 * crop: standing wheat green through the winter, ripening gold in April,
 * harvested and bare through the dry run-up to the monsoon, rice green in
 * August and September, gold again in October, ploughed stubble in November.
 * Representative, small, and display only — nothing in the sim reads it, and it
 * is applied to flat vegetated ground only, so forest and rock never shift.
 */
const CROP_TINT: readonly (readonly [number, number, number])[] = [
  [0.97, 1.02, 0.97], // Jan  young wheat
  [1.0, 1.0, 1.0], //    Feb  the imagery's own month
  [1.0, 1.0, 1.0], //    Mar
  [1.14, 1.04, 0.78], // Apr  ripening
  [1.18, 1.02, 0.8], //  May  harvested, bare
  [1.2, 1.04, 0.84], //  Jun  dry before the monsoon
  [0.95, 1.0, 1.0], //   Jul  rice transplanted, fields under water
  [0.86, 1.06, 0.88], // Aug  rice green
  [0.86, 1.05, 0.88], // Sep
  [1.1, 1.02, 0.82], //  Oct  rice ripening
  [1.08, 0.98, 0.86], // Nov  stubble and ploughing
  [0.94, 1.02, 0.95], // Dec  wheat up
];

/** The month's tint, slid into the next one so a date never steps the colour. */
export function cropTint(date: string): Color {
  const [, mm, dd] = date.split('-').map(Number);
  const month = Math.min(Math.max((mm ?? 1) - 1, 0), 11);
  // Each row is the colour at mid-month; days before and after cross-fade.
  const f = ((dd ?? 15) - 15) / 30;
  const from = CROP_TINT[(month + (f < 0 ? 11 : 0)) % 12]!;
  const to = CROP_TINT[(month + (f < 0 ? 0 : 1)) % 12]!;
  const k = f < 0 ? f + 1 : f;
  return new Color(
    from[0] + (to[0] - from[0]) * k,
    from[1] + (to[1] - from[1]) * k,
    from[2] + (to[2] - from[2]) * k,
  );
}
/** Intensity of the tactical map's overhead display light when the real sun is weaker. */
const TACTICAL_MAP_LIGHT = 1.2;
const MAP_LIGHT_DIR: [number, number, number] = [0.3, 0.9, 0.3];
/** Lowest daylight factor the tactical map's ambient light uses (keeps it readable at night). */
const TACTICAL_MIN_DAYLIGHT = 0.85;
/** Visibility at or beyond which the air counts as clear, metres. */
const CLEAR_VIS_M = 20_000;

export const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/** How much day (0 night → 1 day) and dusk colour the sun's elevation gives. */
export function daylight(elDeg: number): { day: number; dusk: number } {
  return {
    day: smoothstep(-6, 10, elDeg),
    dusk: smoothstep(-6, 0, elDeg) * (1 - smoothstep(2, 12, elDeg)),
  };
}

export interface EnvironmentLook {
  sunDir: [number, number, number];
  sunColor: Color;
  sunIntensity: number;
  hemiSky: Color;
  hemiGround: Color;
  hemiIntensity: number;
  /** Season colour for worked farmland, as a multiplier on the imagery. */
  cropTint: Color;
  background: Color;
  skyZenith: Color;
  skyHorizon: Color;
  /** Unit vector to the real sun, whatever light the map uses. */
  trueSunDir: [number, number, number];
  sunVisible: boolean;
  /** How strong baked terrain shadows are: 0 when the real sun is not lighting the view. */
  shadowStrength: number;
  fogNear: number;
  fogFar: number;
  showStars: boolean;
  /** The tactical map's fixed overhead display light stands in for a weak real sun. */
  mapLight: boolean;
}

/** Pure mapping from the sim environment to render parameters (unit-testable). */
export function environmentLook(env: SimEnvironment, variant: EnvironmentVariant): EnvironmentLook {
  const { azDeg, elDeg } = env.sun;
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  const d = toThree({
    x: Math.sin(az) * Math.cos(el),
    y: Math.sin(el),
    z: Math.cos(az) * Math.cos(el),
  });
  const { day, dusk } = daylight(elDeg);
  const vis = env.weather.visibilityM;
  const haze = 1 - Math.min(vis / CLEAR_VIS_M, 1);
  const cloud = env.weather.cloudPct / 100;

  const background = SKY_NIGHT.clone()
    .lerp(SKY_DAY, day)
    .lerp(SKY_DUSK, dusk * 0.5);
  background.lerp(HAZE, haze * day * 0.7);
  const dim = variant === 'tactical' ? TACTICAL_SKY_DIM : 1;
  const skyHorizon = background.clone().multiplyScalar(dim);
  const skyZenith = ZENITH_NIGHT.clone()
    .lerp(ZENITH_DAY, day)
    .lerp(ZENITH_DUSK, dusk * 0.4)
    .lerp(HAZE, haze * day * 0.8)
    .multiplyScalar(dim);
  // The tactical map is a C2 display: its ambient light never drops below a dusk-like level.
  const ambient = variant === 'tactical' ? Math.max(day, TACTICAL_MIN_DAYLIGHT) : day;
  const sunIntensity = 1.8 * smoothstep(-2, 15, elDeg) * (1 - 0.6 * cloud);
  // When the sun is low or down, the tactical map gets a fixed overhead display light instead.
  const mapLight = variant === 'tactical' && sunIntensity < TACTICAL_MAP_LIGHT;
  return {
    sunDir: mapLight ? MAP_LIGHT_DIR : [d.x, d.y, d.z],
    sunColor: mapLight
      ? SUN_HIGH.clone()
      : SUN_LOW.clone().lerp(SUN_HIGH, smoothstep(0, 30, elDeg)),
    sunIntensity: mapLight ? TACTICAL_MAP_LIGHT : sunIntensity,
    hemiSky: HEMI_SKY_NIGHT.clone().lerp(HEMI_SKY_DAY, ambient),
    hemiGround: HEMI_GROUND_NIGHT.clone().lerp(HEMI_GROUND_DAY, ambient),
    hemiIntensity: Math.max(0.04, (variant === 'tactical' ? 1.25 : 0.9) * ambient),
    cropTint: cropTint(env.date),
    background: skyHorizon.clone(),
    skyZenith,
    skyHorizon,
    trueSunDir: [d.x, d.y, d.z],
    sunVisible: elDeg > -1 && cloud < 0.85 && vis > 3000,
    shadowStrength: mapLight ? 0 : smoothstep(0, 8, elDeg) * (1 - 0.75 * cloud),
    fogNear: variant === 'eo' ? vis * 0.05 : Math.max(vis, 4000) * 0.6,
    fogFar: variant === 'eo' ? Math.max(vis, 50) : Math.max(vis * 2.5, 9000),
    showStars: elDeg <= -6,
    mapLight,
  };
}
