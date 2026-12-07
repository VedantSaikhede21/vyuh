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
  /** Cloud layer (realism R2): cover, world y of the base, metres per noise cell. */
  uCloudCover: { value: 0 },
  uCloudY: { value: 1e9 },
  uCloudScale: { value: 3000 },
  /** Scenario offset plus drift by sim time, in metres. */
  uCloudOffset: { value: new Vector2() },
  uCloudShadow: { value: 0 },
  uCloudLit: { value: new Color() },
  uCloudDark: { value: new Color() },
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
uniform float uCloudCover;
uniform float uCloudY;
uniform float uCloudScale;
uniform vec2 uCloudOffset;
uniform float uCloudShadow;
uniform vec3 uCloudLit;
uniform vec3 uCloudDark;
// Value noise: one hash a corner, smoothstep between them. Four octaves give a
// cloud edge that is ragged at two scales without a texture to download.
float atmosHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float atmosValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(atmosHash(i), atmosHash(i + vec2(1.0, 0.0)), u.x),
    mix(atmosHash(i + vec2(0.0, 1.0)), atmosHash(i + vec2(1.0, 1.0)), u.x),
    u.y);
}
float atmosFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * atmosValueNoise(p);
    p = p * 2.03 + 11.7;
    a *= 0.5;
  }
  return v / 0.9375;
}
/**
 * How much cloud covers a point on the layer, 0 to 1. uCloudCover is the share
 * of sky filled: the noise is cut at the level that leaves that share standing,
 * and the cut is soft so edges are not hard lines.
 */
float atmosCloudAt(vec2 world) {
  if (uCloudCover <= 0.001) return 0.0;
  float n = atmosFbm((world + uCloudOffset) / max(uCloudScale, 1.0));
  // The noise is not spread evenly: four octaves pile up around 0.5 with a spread
  // of about 0.12, so a cut at 1 - cover would leave a clear sky at every sensible
  // coverage. The cut is the level that leaves "cover" of the field standing, from
  // the normal distribution it actually has (0.5 + 0.35 x (0.5 - cover) fits the
  // z-score over the range we use), and overcast closes the last gaps.
  float cut = mix(0.5 + 0.35 * (0.5 - uCloudCover), -0.05, smoothstep(0.88, 1.0, uCloudCover));
  return smoothstep(cut, cut + 0.07, n);
}
/**
 * The same field sampled a little way towards the sun: where that side is thick,
 * this point sits in the cloud's own shadow. One extra sample buys the shading
 * that tells a cumulus from a grey smear; a real march through the layer costs
 * tens of samples and this view never gets close enough to see the difference.
 */
float atmosCloudShade(vec2 world) {
  vec2 toSun = uAtmosSunDir.xz;
  float l = length(toSun);
  vec2 step = l > 0.001 ? toSun / l : vec2(1.0, 0.0);
  return atmosCloudAt(world + step * uCloudScale * 0.45);
}
/** Where the sun ray through a point meets the cloud layer; false below the sun. */
bool atmosCloudHit(vec3 world, out vec2 hit) {
  float up = uAtmosSunDir.y;
  if (up < 0.08 || world.y >= uCloudY) return false;
  float t = (uCloudY - world.y) / up;
  if (t > 120000.0) return false;
  hit = world.xz + uAtmosSunDir.xz * t;
  return true;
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
  #ifndef ATMOS_CONTACT
    vec2 aHit;
    if (uCloudShadow > 0.001 && atmosCloudHit(vAtmosWorld, aHit)) {
      gl_FragColor.rgb *= 1.0 - uCloudShadow * atmosCloudAt(aHit);
    }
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

/**
 * Write a view's air into the shared uniforms right before its scene draws. Returns an undo.
 *
 * `simTimeMs` drifts the cloud layer. It is the **sim** clock, never the wall clock:
 * a paused sim holds its sky, a replay shows the sky the run had, and a reference
 * still taken twice is the same picture.
 */
export function bindAtmosphere(
  scene: Scene,
  look: AtmosphereLook,
  simTimeMs: () => number = () => 0,
): () => void {
  const hooked = scene as unknown as { onBeforeRender: SceneHook };
  const prev = hooked.onBeforeRender;
  const u = ATMOS_UNIFORMS;
  hooked.onBeforeRender = (renderer, s, camera, target) => {
    prev.call(scene, renderer, s, camera, target);
    const cl = look.clouds;
    const tS = simTimeMs() / 1000;
    u.uCloudCover.value = cl.cover;
    u.uCloudY.value = cl.baseY;
    u.uCloudScale.value = cl.scaleM;
    u.uCloudOffset.value.set(
      cl.offset[0] + cl.driftMps[0] * tS,
      cl.offset[1] + cl.driftMps[1] * tS,
    );
    u.uCloudShadow.value = cl.shadow;
    u.uCloudLit.value.copy(cl.lit);
    u.uCloudDark.value.copy(cl.dark);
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
