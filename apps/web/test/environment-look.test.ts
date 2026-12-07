import type { SimEnvironment } from '@vyuh/sim-core';
import { describe, expect, it } from 'vitest';
import { cropTint, environmentLook } from '../lib/sim/environment-look';

const env = (elDeg: number, visibilityM = 20_000, azDeg = 180): SimEnvironment => ({
  date: '2026-12-21',
  time: '12:00',
  sun: { azDeg, elDeg },
  isNight: elDeg < -6,
  weather: { visibilityM, rainMmph: 0, windMps: 0, windDirDeg: 0, cloudPct: 0 },
});

describe('environmentLook', () => {
  it('lights the day from the sun direction (south sun → +z in Three.js)', () => {
    const look = environmentLook(env(36), 'tactical');
    expect(look.sunIntensity).toBeGreaterThan(1.5);
    expect(look.sunDir[1]).toBeCloseTo(Math.sin((36 * Math.PI) / 180));
    expect(look.sunDir[2]).toBeGreaterThan(0); // south = −north = +z
  });

  it('goes dark at night, keeping a light floor only for the tactical map', () => {
    const eo = environmentLook(env(-30), 'eo');
    const tac = environmentLook(env(-30), 'tactical');
    expect(eo.showStars).toBe(true);
    expect(eo.sunIntensity).toBe(0);
    expect(eo.hemiIntensity).toBeLessThan(0.1);
    expect(tac.hemiIntensity).toBeGreaterThanOrEqual(0.7);
    expect(tac.sunIntensity).toBeGreaterThanOrEqual(1.2); // overhead map light, not a moon
  });

  it('gives the tactical map a dimmed sky, and stars only at night (decision 167)', () => {
    const tac = environmentLook(env(36), 'tactical');
    const eo = environmentLook(env(36), 'eo');
    expect(tac.showStars).toBe(false);
    expect(environmentLook(env(-30), 'tactical').showStars).toBe(true);
    expect(tac.skyHorizon.r).toBeLessThan(eo.skyHorizon.r);
  });

  it('bakes shadows only while the real sun lights the view', () => {
    expect(environmentLook(env(36), 'tactical').shadowStrength).toBeGreaterThan(0);
    expect(environmentLook(env(-30), 'tactical').shadowStrength).toBe(0);
    expect(environmentLook(env(-30), 'eo').shadowStrength).toBe(0);
  });

  it('fogs the EO view at the true visibility and the tactical map more gently', () => {
    const eo = environmentLook(env(30, 2000), 'eo');
    const tac = environmentLook(env(30, 2000), 'tactical');
    expect(eo.fogFar).toBe(2000);
    expect(tac.fogFar).toBeGreaterThanOrEqual(9000);
  });

  it('gives the EO day view a grey-blue sky, not white (audit P1-3)', () => {
    const { r, g, b } = environmentLook(env(36), 'eo').background;
    expect(b).toBeGreaterThan(r);
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeLessThan(0.6);
  });
});

describe('field season tint (realism plan R3)', () => {
  // The Punjab imagery is a February–March median composite, so those months
  // are the reference and everything else is a shift away from them.
  it('leaves the imagery alone in the month it was shot', () => {
    const t = cropTint('2026-03-01');
    expect(t.r).toBeCloseTo(1, 2);
    expect(t.g).toBeCloseTo(1, 2);
    expect(t.b).toBeCloseTo(1, 2);
  });

  it('turns the fields gold as the wheat ripens and back to green under rice', () => {
    const april = cropTint('2026-04-15');
    const september = cropTint('2026-09-15');
    expect(april.r).toBeGreaterThan(april.b);
    expect(september.g).toBeGreaterThan(september.r);
    expect(april.r - april.b).toBeGreaterThan(september.g - september.r);
  });

  it('is a tint, never a repaint', () => {
    for (let m = 1; m <= 12; m++) {
      const t = cropTint(`2026-${String(m).padStart(2, '0')}-15`);
      for (const c of [t.r, t.g, t.b]) {
        expect(c).toBeGreaterThan(0.75);
        expect(c).toBeLessThan(1.25);
      }
    }
  });

  it('slides between months instead of stepping on the first', () => {
    const last = cropTint('2026-03-31');
    const first = cropTint('2026-04-01');
    expect(Math.abs(first.r - last.r)).toBeLessThan(0.02);
    // ...but a whole month apart is a real change.
    expect(cropTint('2026-04-15').r - cropTint('2026-03-15').r).toBeGreaterThan(0.1);
  });
});
