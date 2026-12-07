'use client';

import { Stars } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import type { SimEnvironment } from '@vyuh/sim-core';
import { useLayoutEffect, useMemo } from 'react';
import { bindAtmosphere } from '@/lib/sim/atmosphere-fog';
import { atmosphereLook, type AtmosphereSite } from '@/lib/sim/atmosphere-look';
import { atmosEnabled, cloudsEnabled, devSkyDim } from '@/lib/sim/atmosphere-switch';
import { environmentLook, type EnvironmentVariant } from '@/lib/sim/environment-look';
import { useHudStore } from '@/lib/sim/store';
import { IR, SKY } from '@/lib/theme/scene-colours';
import { SkyDome } from './sky-dome';
import { EDGE_FADE_END, EDGE_FADE_START } from './terrain-mesh';

const SUN_DISTANCE = 20_000;

/**
 * Display exposure (realism plan R3, user 2026-12-07: a fixed one).
 *
 * three's lights carry irradiance, and a Lambertian surface turns irradiance
 * into radiance by albedo / pi. The sky and air colours, meanwhile, are radiance
 * already. The two were never put on the same scale, so a mid-grey field in full
 * midday sun rendered at a fifth of the brightness it should, which is why
 * ground detail could not be seen at all. This gain puts a sunlit surface where
 * a camera exposed for the scene would put it; it is measured, not guessed --
 * see the calibration note in docs/decisions.md. Applied to the lights rather
 * than to `toneMappingExposure` so the sky, which the user has already approved,
 * is left exactly as it is.
 */
const EXPOSURE = 4.6;

const IR_SKY = SKY.ir;
/** Heat does not fade with the sun: the thermal pass never lights surfaces below this. */
const IR_MIN_AMBIENT = 0.9;
const EDGE_FADE = [EDGE_FADE_START, EDGE_FADE_END] as const;

/**
 * Lights, sky and fog for a view. The EO day sky is the haze colour the fog fades
 * into (stars at night): through a narrow camera at the horizon a real sky is a
 * near-uniform grey-blue, and drei's HDR <Sky> blew out to white (audit P1-3).
 * Both views have a dome (terrain plan §7.1); the tactical one is dimmed so it
 * stays a map (decision 167). In IR mode the sky is cold (black).
 *
 * With `site` (atmosphere step 2) the air is physical: the fog colour and the sky
 * come from the region and weather, and this view's fog values are written into
 * the shared fog uniforms right before its scene draws. `?atmos=0` keeps the old
 * linear fog. The three `Fog` stays on the scene either way, so `USE_FOG` and
 * `fogColor` are set; the physical chunk ignores its near / far.
 */
export function Environment({
  env,
  variant,
  ir = false,
  site,
}: {
  env: SimEnvironment;
  variant: EnvironmentVariant;
  ir?: boolean;
  site?: AtmosphereSite;
}) {
  const look = useMemo(() => environmentLook(env, variant), [env, variant]);
  const atmos = useMemo(
    () =>
      site && atmosEnabled()
        ? atmosphereLook(env, variant, site, {
            edgeFade: EDGE_FADE,
            tacticalDim: devSkyDim(),
            clouds: cloudsEnabled(),
          })
        : null,
    [env, variant, site],
  );
  // Sunlight through the air (step 3), unless the map's display light stands in.
  const physicalSun = atmos !== null && !look.mapLight;
  const sunColor = physicalSun ? atmos.sunColor : look.sunColor;
  // The exposure applies to real sunlight only. The tactical map's stand-in
  // light (decision 167) and the thermal pass are display conventions already at
  // their own levels, and the thermal one must not move: it is read as heat.
  const exposed = physicalSun && !ir;
  const sunIntensity = physicalSun
    ? atmos.sunIntensity * (exposed ? EXPOSURE : 1)
    : look.sunIntensity;
  const hemiIntensity = look.hemiIntensity * (exposed ? EXPOSURE : 1);
  const scene = useThree((s) => s.scene);
  useLayoutEffect(() => {
    if (!atmos || ir) return;
    // Sim time, read without subscribing: the clouds drift with the run, hold when
    // it is paused, and repeat exactly in a replay.
    return bindAtmosphere(scene, atmos, () => useHudStore.getState().hud?.tMs ?? 0);
  }, [scene, atmos, ir]);
  const [x, y, z] = look.sunDir;
  const background = ir ? IR_SKY : (atmos?.horizon ?? look.background);
  return (
    <>
      <color attach="background" args={[background]} />
      <fog attach="fog" args={[background, look.fogNear, look.fogFar]} />
      {!ir && <SkyDome look={look} atmos={atmos} encoded={variant === 'tactical'} />}
      {!ir && look.showStars && (
        <Stars radius={30_000} depth={5_000} count={2500} factor={400} fade />
      )}
      <hemisphereLight
        args={
          ir
            ? [IR.ambient, IR.ambient, Math.max(look.hemiIntensity, IR_MIN_AMBIENT)]
            : [look.hemiSky, look.hemiGround, hemiIntensity]
        }
      />
      <directionalLight
        position={[x * SUN_DISTANCE, y * SUN_DISTANCE, z * SUN_DISTANCE]}
        color={sunColor}
        intensity={sunIntensity}
      />
    </>
  );
}
