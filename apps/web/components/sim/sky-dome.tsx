'use client';

import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import { BackSide, ShaderMaterial, Vector3, type Color, type Mesh } from 'three';
import { ATMOS_PARS_GLSL, ATMOS_UNIFORMS } from '@/lib/sim/atmosphere-fog';
import type { AtmosphereLook } from '@/lib/sim/atmosphere-look';
import type { EnvironmentLook } from '@/lib/sim/environment-look';

const VERTEX = `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// Old look (`?atmos=0`): no HDR and no tone mapping, colours written as given,
// so the dome matched the terrain's edge fade exactly (audit P1-3).
const FRAGMENT_OLD = `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSun;
uniform vec3 uSunColor;
uniform float uSunAmount;
varying vec3 vDir;
void main() {
  vec3 dir = normalize(vDir);
  float up = clamp(dir.y, 0.0, 1.0);
  vec3 sky = mix(uHorizon, uZenith, pow(up, 0.55));
  float toSun = max(dot(dir, uSun), 0.0);
  sky += uSunColor * uSunAmount * (pow(toSun, 64.0) * 0.18 + smoothstep(0.9996, 0.9999, toSun));
  gl_FragColor = vec4(sky, 1.0);
}`;

// Atmosphere step 3 (decision 183): linear light through the same tone curve as
// the fogged ground. Horizon = the fog's air (with the same glow and Mie lobe),
// so ground and sky meet without a seam; a horizon-to-zenith gradient whose
// band widens with turbidity; an HDR sun disc in the sunlight's colour.
const FRAGMENT_ATMOS = `
${ATMOS_PARS_GLSL}
uniform vec3 uZenith;
uniform float uCurve;
uniform vec3 uSunDisc;
varying vec3 vDir;
void main() {
  vec3 dir = normalize(vDir);
  float up = clamp(dir.y, 0.0, 1.0);
  vec3 sky = atmosAir(dir) + (uZenith - uAtmosAir) * pow(up, uCurve);
  float toSun = dot(dir, uAtmosSunDir);
  sky += uSunDisc * smoothstep(0.99985, 0.99995, toSun);
  gl_FragColor = vec4(sky, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** HDR brightness of the sun disc over the sky (the tone curve rolls it off). */
const SUN_DISC_HDR = 12;

/**
 * Sky for a view (terrain plan §7.1): zenith to horizon from the sun's elevation,
 * with a sun. Follows the camera so it never clips. `encoded` (old look only) is
 * true where the output goes straight to the screen (tactical view), false for
 * the linear EO render target. With `atmos` the sky is linear and tone-mapped
 * like everything else, so `encoded` is not needed.
 */
export function SkyDome({
  look,
  encoded,
  atmos = null,
}: {
  look: EnvironmentLook;
  encoded: boolean;
  atmos?: AtmosphereLook | null;
}) {
  const mesh = useRef<Mesh>(null);
  const material = useMemo(() => {
    if (atmos) {
      return new ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT_ATMOS,
        side: BackSide,
        depthWrite: false,
        depthTest: false,
        fog: false,
        uniforms: {
          ...ATMOS_UNIFORMS,
          uZenith: { value: atmos.zenith.clone() },
          uCurve: { value: atmos.skyCurve },
          uSunDisc: {
            value: atmos.sunColor
              .clone()
              .multiplyScalar(
                atmos.sunVisible ? SUN_DISC_HDR * Math.min(atmos.sunIntensity, 1) : 0,
              ),
          },
        },
      });
    }
    const prep = (c: Color) => (encoded ? c.clone().convertLinearToSRGB() : c.clone());
    return new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT_OLD,
      side: BackSide,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
      fog: false,
      uniforms: {
        uSun: { value: new Vector3(...look.trueSunDir) },
        uSunColor: { value: prep(look.sunColor) },
        uSunAmount: { value: look.sunVisible ? 1 : 0 },
        uZenith: { value: prep(look.skyZenith) },
        uHorizon: { value: prep(look.skyHorizon) },
      },
    });
  }, [look, encoded, atmos]);
  useFrame(({ camera }) => {
    mesh.current?.position.copy(camera.position);
  });
  return (
    <mesh
      ref={mesh}
      material={material}
      renderOrder={-1000}
      frustumCulled={false}
      raycast={() => null}
    >
      <sphereGeometry args={[1000, 24, 16]} />
    </mesh>
  );
}
