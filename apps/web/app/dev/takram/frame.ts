import { Ellipsoid, Geodetic, radians } from '@takram/three-geospatial';
import { Matrix4, Vector3 } from 'three';

// Realism plan R1 (throwaway): places a terrain preset in Takram's earth-centred
// (ECEF) frame. Our three.js world is x = east, y = up, z = −north (sim-core
// coords.ts) with y = 0 at the preset's origin elevation.

export interface PresetOrigin {
  lat: number;
  lon: number;
  /** Height of world y = 0 above the ellipsoid, metres (meta.originElevM). */
  heightM: number;
}

/** ECEF position of the world origin. */
export function originEcef(o: PresetOrigin, out = new Vector3()): Vector3 {
  return new Geodetic(radians(o.lon), radians(o.lat), o.heightM).toECEF(out);
}

/** world → ECEF: columns east, up, −north, translated to the origin. */
export function worldToEcef(o: PresetOrigin, out = new Matrix4()): Matrix4 {
  const pos = originEcef(o);
  const east = new Vector3();
  const north = new Vector3();
  const up = new Vector3();
  Ellipsoid.WGS84.getEastNorthUpVectors(pos, east, north, up);
  return out.makeBasis(east, up, north.negate()).setPosition(pos);
}

/** A direction in ECEF as compass azimuth and elevation (deg) at the origin. */
export function ecefDirToAzEl(o: PresetOrigin, dir: Vector3): { azDeg: number; elDeg: number } {
  const pos = originEcef(o);
  const east = new Vector3();
  const north = new Vector3();
  const up = new Vector3();
  Ellipsoid.WGS84.getEastNorthUpVectors(pos, east, north, up);
  const e = dir.dot(east);
  const n = dir.dot(north);
  const u = dir.dot(up);
  const az = (Math.atan2(e, n) * 180) / Math.PI;
  return { azDeg: (az + 360) % 360, elDeg: (Math.asin(u / dir.length()) * 180) / Math.PI };
}
