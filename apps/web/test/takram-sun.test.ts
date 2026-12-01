import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSunDirectionECEF } from '@takram/three-atmosphere';
import { sunPosition } from '@vyuh/sim-core';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ecefDirToAzEl, originEcef, type PresetOrigin } from '../app/dev/takram/frame';

// Realism plan R1, question 5 (throwaway with /dev/takram): Takram places the sun
// with astronomy-engine, the sim with suncalc. Over a year of dates and the
// daylight hours, on both real presets, the two directions must agree within 0.5°.

function presetOrigin(name: string): PresetOrigin {
  const file = resolve(import.meta.dirname, `../public/terrain/${name}/meta.json`);
  const meta = JSON.parse(readFileSync(file, 'utf8')) as {
    origin: { lat: number; lon: number };
    originElevM: number;
  };
  return { ...meta.origin, heightM: meta.originElevM };
}

const PRESETS: Record<string, PresetOrigin> = {
  PUNJAB_PLAINS: presetOrigin('PUNJAB_PLAINS'),
  JK_MOUNTAIN: presetOrigin('JK_MOUNTAIN'),
};

function angleDeg(a: { azDeg: number; elDeg: number }, b: { azDeg: number; elDeg: number }) {
  const v = (p: { azDeg: number; elDeg: number }) => {
    const az = (p.azDeg * Math.PI) / 180;
    const el = (p.elDeg * Math.PI) / 180;
    return new Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
  };
  return (v(a).angleTo(v(b)) * 180) / Math.PI;
}

describe('Takram sun vs sim-core suncalc (R1 Q5)', () => {
  for (const [name, o] of Object.entries(PRESETS)) {
    it(`${name}: within 0.5° above the horizon all year`, () => {
      const observer = originEcef(o);
      let worst = { deg: 0, at: '', sim: { azDeg: 0, elDeg: 0 }, takram: { azDeg: 0, elDeg: 0 } };
      let n = 0;
      // Every 9th day of 2026, every 20 minutes (UTC).
      for (let day = 0; day < 365; day += 9) {
        for (let min = 0; min < 1440; min += 20) {
          const t = Date.UTC(2026, 0, 1 + day, 0, min);
          const sim = sunPosition(o.lat, o.lon, t);
          if (sim.elDeg < -2) continue;
          const takram = ecefDirToAzEl(o, getSunDirectionECEF(t, new Vector3(), observer));
          const deg = angleDeg(sim, takram);
          n++;
          if (deg > worst.deg) worst = { deg, at: new Date(t).toISOString(), sim, takram };
        }
      }
      console.log(
        `${name}: ${n} samples, worst ${worst.deg.toFixed(3)}° at ${worst.at}`,
        `sim az ${worst.sim.azDeg.toFixed(2)} el ${worst.sim.elDeg.toFixed(2)}`,
        `takram az ${worst.takram.azDeg.toFixed(2)} el ${worst.takram.elDeg.toFixed(2)}`,
      );
      expect(n).toBeGreaterThan(1000);
      expect(worst.deg).toBeLessThan(0.5);
    });
  }
});
