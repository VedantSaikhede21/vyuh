import {
  Color,
  Vector2,
  Vector3,
  type Camera,
  type Material,
  type Scene,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import type { AtmosphereLook } from './atmosphere-look';
import { atmosEnabled } from './atmosphere-switch';

// The physical fog chunk (atmosphere steps 2–3, direction §3.2–3.3). In every
// wrapped material it blends towards the air in linear light, right before tone
// mapping (step 3, decision 184): Beer–Lambert with β = 3.912 / visibility, haze
// even up to a layer top and thinning above it, the true distance to the camera
// (not view depth), and air brightened towards the sun by a broad glow (Quilez)
// and a forward Mie lobe (Henyey–Greenstein). The sky dome adds the same air at
// its horizon, so ground and sky meet without a seam and pass through the same
// tone curve. One uniforms object is shared by every wrapped material; each
// view's scene writes its own values in `onBeforeRender`, which three calls
// right before that view draws (drei <View> renders each view's scene on its
// own). All colours here are linear. Maths mirrored in atmosphere-look.ts
// (`transmittance`, `contactTransmittance`) for tests.

/** What a material is: ground (terrain, buildings, trees) or a contact (contrast floor). */
export type AtmosKind = 'ground' | 'contact';

/** Henyey–Greenstein asymmetry of haze (forward scattering), representative. */
export const MIE_G = 0.76;

export const ATMOS_UNIFORMS = {
  uAtmosBeta: { value: 0 },
  uAtmosTopY: { value: 0 },
  uAtmosFalloff: { value: 1000 },
  uAtmosSunDir: { value: new Vector3(0, 1, 0) },
  /** Air colour away from the sun (linear): the fog colour and the sky's horizon. */
  uAtmosAir: { value: new Color() },
  uAtmosSunTint: { value: new Color() },
  uAtmosGlow: { value: 0 },
  uAtmosMie: { value: 0 },
  uAtmosFloor: { value: 0 },
  uAtmosEdge: { value: new Vector2() },
};

/** Uniforms and helpers shared by the fog chunk and the sky dome. */
export const ATMOS_PARS_GLSL = /* glsl */ `
uniform float uAtmosBeta;
uniform float uAtmosTopY;
uniform float uAtmosFalloff;
uniform vec3 uAtmosSunDir;
uniform vec3 uAtmosAir;
uniform vec3 uAtmosSunTint;
uniform float uAtmosGlow;
uniform float uAtmosMie;
uniform float uAtmosFloor;
uniform vec2 uAtmosEdge;
// Mean of exp(-max(y, 0) / H) along a straight path between heights a and b
// (relative to uAtmosTopY): exact for an even layer topped by an exponential.
float atmosMeanDensity(float a, float b, float H) {
  float lo = min(a, b), hi = max(a, b);
  if (hi <= 0.0) return 1.0;
  float span = hi - lo;
  if (span < 1.0) return exp(-max(0.5 * (a + b), 0.0) / H);
  float l0 = max(lo, 0.0);
  float above = H * (exp(-l0 / H) - exp(-hi / H));
  return (max(-lo, 0.0) + above) / span;
}
// Air seen along a direction from the camera: the air colour, plus sunlight
// scattered towards the eye (broad glow + forward Mie lobe), linear.
vec3 atmosAir(vec3 dir) {
  float c = dot(dir, uAtmosSunDir);
  float g = ${MIE_G.toFixed(2)};
  float hg = (1.0 - g * g) / (12.566 * pow(max(1.0 + g * g - 2.0 * g * c, 1e-4), 1.5));
  float s = uAtmosGlow * pow(max(c, 0.0), 8.0) + uAtmosMie * hg;
  return uAtmosAir + uAtmosSunTint * s;
}
`;

const VERTEX_PARS = /* glsl */ `
#ifdef USE_FOG
  varying vec3 vAtmosWorld;
#endif`;

/** World position the way project_vertex builds it (batching and instancing included). */
const VERTEX_BODY = /* glsl */ `
#ifdef USE_FOG
  {
    vec4 aW = vec4(transformed, 1.0);
    #ifdef USE_BATCHING
      aW = batchingMatrix * aW;
    #endif
    #ifdef USE_INSTANCING
      aW = instanceMatrix * aW;
    #endif
    vAtmosWorld = (modelMatrix * aW).xyz;
  }
#endif`;

const FRAGMENT_PARS = /* glsl */ `
#ifdef USE_FOG
  varying vec3 vAtmosWorld;
  ${ATMOS_PARS_GLSL}
#endif`;

/** Runs on the linear lit colour, before tone mapping and the output encoding. */
const FRAGMENT_BODY = /* glsl */ `
#ifdef USE_FOG
  vec3 aD = vAtmosWorld - cameraPosition;
  float aT = length(aD);
  float aMean = atmosMeanDensity(
    cameraPosition.y - uAtmosTopY, vAtmosWorld.y - uAtmosTopY, uAtmosFalloff);
  float aTrans = exp(-uAtmosBeta * aMean * aT);
  #ifdef ATMOS_CONTACT
    float aRangeFrac = aT * uAtmosBeta / 3.912;
    aTrans = max(aTrans, uAtmosFloor * (1.0 - smoothstep(0.9, 1.0, aRangeFrac)));
  #endif
  vec3 aAir = atmosAir(aD / max(aT, 1e-3));
  gl_FragColor.rgb = mix(aAir, gl_FragColor.rgb, aTrans);
  if (uAtmosEdge.y > 0.0) {
    gl_FragColor.rgb = mix(
      gl_FragColor.rgb, aAir, smoothstep(uAtmosEdge.x, uAtmosEdge.y, length(vAtmosWorld.xz)));
  }
#endif`;

type CompiledShader = Parameters<Material['onBeforeCompile']>[0];

/** Put the chunk into a shader being compiled (after any other patches). */
export function patchAtmosphereShader(shader: CompiledShader, kind: AtmosKind): void {
  Object.assign(shader.uniforms, ATMOS_UNIFORMS);
  const define = kind === 'contact' ? '#define ATMOS_CONTACT\n' : '';
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n${VERTEX_BODY}`);
  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <fog_pars_fragment>',
      `#include <fog_pars_fragment>\n${define}${FRAGMENT_PARS}`,
    )
    // Linear light: blend before the tone curve and the sRGB encoding (decision 184).
    .replace('#include <tonemapping_fragment>', `${FRAGMENT_BODY}\n#include <tonemapping_fragment>`)
    .replace('#include <fog_fragment>', '');
}

/**
 * Give a material the physical fog (once; a no-op with `?atmos=0`). Keeps any
 * onBeforeCompile it already has, and a program cache key of its own so three
 * never reuses a program without the chunk.
 */
export function withAtmosphereFog<M extends Material>(material: M, kind: AtmosKind): M {
  if (!atmosEnabled() || material.userData.atmos) return material;
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    prev.call(material, shader, renderer);
    patchAtmosphereShader(shader, kind);
  };
  material.customProgramCacheKey = () => `${prevKey}|atmos2:${kind}`;
  material.userData.atmos = kind;
  return material;
}

/**
 * three calls a Scene's onBeforeRender as (renderer, scene, camera, renderTarget)
 * (WebGLRenderer.render), not with the mesh arguments its Object3D type lists.
 */
type SceneHook = (
  renderer: WebGLRenderer,
  scene: Scene,
  camera: Camera,
  target: WebGLRenderTarget | null,
) => void;

/** Write a view's air into the shared uniforms right before its scene draws. Returns an undo. */
export function bindAtmosphere(scene: Scene, look: AtmosphereLook): () => void {
  const hooked = scene as unknown as { onBeforeRender: SceneHook };
  const prev = hooked.onBeforeRender;
  const u = ATMOS_UNIFORMS;
  hooked.onBeforeRender = (renderer, s, camera, target) => {
    prev.call(scene, renderer, s, camera, target);
    u.uAtmosBeta.value = look.beta;
    u.uAtmosTopY.value = look.topY;
    u.uAtmosFalloff.value = look.falloffM;
    u.uAtmosSunDir.value.set(...look.sunDir);
    u.uAtmosAir.value.copy(look.horizon);
    u.uAtmosSunTint.value.copy(look.sunTint);
    u.uAtmosGlow.value = look.glow;
    u.uAtmosMie.value = look.mie;
    u.uAtmosFloor.value = look.contactFloor;
    u.uAtmosEdge.value.set(...look.edge);
  };
  return () => {
    hooked.onBeforeRender = prev;
  };
}
