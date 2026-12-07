'use client';

import { useCallback, useMemo, useRef } from 'react';
import {
  BackSide,
  ShaderMaterial,
  Vector3,
  type Camera,
  type Color,
  type Mesh,
  type Scene,
  type WebGLRenderer,
} from 'three';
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
  // The cloud layer (realism R2): a flat sheet of the same noise the ground is
  // shadowed by, met where this ray crosses it, so a shadow on the field lines up
  // with the cloud that casts it. Towards the horizon the ray runs along the sheet
  // and the cells compress, so the layer fades into the air instead of banding.
  if (uCloudCover > 0.001 && dir.y > 0.012) {
    // three gives each rendering camera its own cameraPosition, so the EO camera
    // and the map camera each meet the layer from where they really are.
    float h = uCloudY - cameraPosition.y;
    float t = h / dir.y;
    if (h > 1.0 && t < 140000.0) {
      vec2 at = cameraPosition.xz + dir.xz * t;
      float c = atmosCloudAt(at);
      if (c > 0.002) {
        // Lit everywhere except where the cloud shades itself, which is what gives
        // a flat field its shape; the rim towards the sun keeps a thin bright edge.
        float shade = atmosCloudShade(at) * c;
        vec3 body = mix(uCloudLit, uCloudDark, shade * 0.8);
        body += uCloudLit * pow(max(toSun, 0.0), 14.0) * (1.0 - shade) * 0.4;
        // The same air that hazes the terrain lies between us and the cloud, so a
        // deck near the horizon fades into the sky instead of standing out of it.
        float mean = atmosMeanDensity(
          cameraPosition.y - uAtmosTopY, uCloudY - uAtmosTopY, uAtmosFalloff);
        body = mix(sky, body, exp(-uAtmosBeta * mean * t));
        sky = mix(sky, body, c * smoothstep(0.0, 0.05, dir.y));
      }
    }
  }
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
  /**
   * Centre the dome on the camera that is drawing it. three passes the rendering
   * camera here, which `useFrame` cannot give: it only knows the default one, and
   * in the EO view that is the map's camera, kilometres away. The old gradient sky
   * barely showed the error; the cloud layer, whose rays are met at a height, turned
   * it into a flat sky.
   */
  const follow = useCallback((_r: WebGLRenderer, _s: Scene, camera: Camera) => {
    const m = mesh.current;
    if (!m) return;
    m.position.copy(camera.position);
    m.updateMatrixWorld(true);
  }, []);
  return (
    <mesh
      ref={mesh}
      material={material}
      renderOrder={-1000}
      frustumCulled={false}
      raycast={() => null}
      onBeforeRender={follow}
    >
      <sphereGeometry args={[1000, 24, 16]} />
    </mesh>
  );
}
