import type { Texture } from 'three';
import { Color, MeshLambertMaterial, MeshStandardMaterial, type IUniform } from 'three';
import { patchAtmosphereShader } from '@/lib/sim/atmosphere-fog';
import { atmosEnabled, terrainDebug } from '@/lib/sim/atmosphere-switch';
import type { EnvironmentLook } from '@/lib/sim/environment-look';
import type { TerrainTextures } from './display';
import { LAYER_COUNT } from './ground-materials';

// Terrain look (terrain plan T1–T3, realism plan R3): physically based, plus
// satellite colour, baked sky view, per-pixel normals, land-cover classes, a
// generated metre-scale structure, photographed centimetre-scale materials, a
// baked sun-shadow mask and height haze. Everything is sampled by world
// position, so the LOD tiles need no UVs. Display only: nothing here reaches
// the sim, which has its own terrain in packages/sim-core.

/** One tile of ground.png covers this much ground; must match gen_ground.py. */
const GROUND_TILE_M = 32;
/**
 * Detail fades out between these distances ÷ zoom (realism plan R3). The divide
 * by zoom makes this a screen-size fade, not a distance one: `d / zoom` is
 * `metres per pixel × viewport height × REF_PROJECTION / 2`, so at 1080 px these
 * are roughly 0.6 and 3 metres per pixel. Below 0.6 m/px the 0.75 m furrows are
 * several pixels wide and worth drawing; past 3 m/px they are far under one
 * pixel and the mip chain has averaged them away anyway.
 */
const DETAIL_FADE_NEAR_M = 700;
const DETAIL_FADE_FAR_M = 3500;
/**
 * The photographed materials fade on the same curve as the generated structure,
 * because they are now the same 32 m tile. Only the normal really needs the
 * fade: the colour is read as a ratio against the layer's own mean, and once the
 * mip chain has averaged a few hundred texels into a pixel that ratio is one by
 * itself, which is the fade doing its own work.
 */
/** Normal-matrix FOV term at 50° vertical: the zoom reference for the fade. */
const REF_PROJECTION = 2.14;
const HAZE_SCALE_M = 900;

export interface TerrainMaterialOptions {
  textures: TerrainTextures;
  sizeM: number;
  /** World height of the lowest ground: haze sits on the valley floor. */
  floorM: number;
  /** Tactical view: fade to the horizon near the map edge. */
  edgeFade: boolean;
  /** Fraction of the half-size at which the edge fade starts and ends. */
  fadeRange: readonly [number, number];
  /** Tiling detail near the camera (High quality). */
  detail: boolean;
}

export interface TerrainUniforms {
  uBlend: IUniform<number>;
  uShadow: IUniform<Texture | null>;
  uShadowOn: IUniform<number>;
  uHorizon: IUniform<Color>;
  uSkyLin: IUniform<Color>;
  uCropTint: IUniform<Color>;
}

/** Shared by both views' material programs; values are per material. */
function fragmentHead(): string {
  return `
  uniform sampler2D uNormalMap;
  uniform sampler2D uAoMap;
  uniform sampler2D uAlbedoMap;
  uniform sampler2D uGroundMap;
  uniform sampler2D uCoverMap;
  uniform sampler2D uClassMap;
  uniform sampler2D uShadowMap;
  uniform float uSize;
  uniform float uBlend;
  uniform float uShadowOn;
  uniform float uFloor;
  uniform float uFadeEnd;
  uniform float uFadeStart;
  uniform vec3 uHorizon;
  uniform vec3 uSkyLin;
  uniform vec3 uCropTint;
  uniform float uDebug;
  uniform float uLayerRough[${LAYER_COUNT}];
  varying vec3 vWorldPos;
  varying float vZoom;

  #ifdef USE_T_DETAIL
  float tHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  /**
   * Two whole-tile offsets and the blend between them, for a tiling texture that
   * never shows the grid of repeats a plain tiling gives. Inigo Quilez's cheap
   * two-sample method: a slow random picks the pair, so the pattern cannot line
   * up with itself. Returned rather than applied, because the generated
   * structure and the photographed material are read on the same offsets and
   * therefore stay registered with each other.
   */
  vec3 tUntile(vec2 uv) {
    float l = tHash(floor(uv * 0.19)) * 8.0;
    return vec3(floor(l), fract(l), 0.0);
  }
  vec2 tOffsetA(float k) { return sin(vec2(3.0, 7.0) * k); }
  vec2 tOffsetB(float k) { return sin(vec2(3.0, 7.0) * (k + 1.0)); }
  /**
   * One tile of generated ground structure. The gradients are taken once from
   * the unshifted coordinate, or the offsets would break mip selection and the
   * seams would show as blur.
   */
  vec4 tGround(vec2 uv, vec3 un) {
    vec2 dx = dFdx(uv);
    vec2 dy = dFdy(uv);
    vec4 a = textureGrad(uGroundMap, uv + tOffsetA(un.x), dx, dy);
    vec4 b = textureGrad(uGroundMap, uv + tOffsetB(un.x), dx, dy);
    return mix(a, b, smoothstep(0.2, 0.8, un.y - 0.1 * dot(a - b, vec4(1.0))));
  }
  #endif

  #ifdef USE_T_MATERIAL
  uniform sampler2DArray uMatColour;
  uniform sampler2DArray uMatSurface;
  uniform float uMatTile;
  uniform vec3 uLayerMean[${LAYER_COUNT}];
  /** One layer of a material array, untiled on the shared offsets. */
  vec4 tMat(sampler2DArray tex, vec2 uv, float layer, vec3 un) {
    vec2 dx = dFdx(uv);
    vec2 dy = dFdy(uv);
    vec4 a = textureGrad(tex, vec3(uv + tOffsetA(un.x), layer), dx, dy);
    vec4 b = textureGrad(tex, vec3(uv + tOffsetB(un.x), layer), dx, dy);
    return mix(a, b, smoothstep(0.2, 0.8, un.y));
  }
  #endif
  `;
}

/**
 * Land cover resolved into one weight per material layer, in the layer order
 * build_materials.py writes. Two maps describe the same ground and they are
 * believed about different things: WorldCover's 10 m classification knows what
 * is growing, and our own Sentinel read knows where the water and the snow were
 * in the season it was shot, which is the part that moves.
 */
function classWeights(): string {
  return `
  vec4 tCls = vec4(0.0, 0.0, 0.0, 1.0);
  #ifdef USE_T_CLASSES
    tCls = texture2D(uClassMap, tUv);
  #endif
  float tW[${LAYER_COUNT}];
  {
    float named = tCls.r + tCls.g + tCls.b + tCls.a;
    float water = tCov.r;
    float snow = tCov.a;
    // What WorldCover left out of a named class, less the water and snow we read
    // ourselves, is bare ground: its classes 60, 70 and 80 are the ones we do
    // not carry a channel for.
    float bare = max(1.0 - named - water - snow, 0.0);
    // A cropland cell on a 30-degree slope is terraced or mis-classified; either
    // way it reads as rough grass rather than a worked field.
    float crop = tCls.g * tFlat;
    tW[0] = crop;
    tW[1] = tCls.a + tCls.g * (1.0 - tFlat);
    tW[2] = tCls.r;
    tW[3] = bare * (1.0 - tFlat);
    tW[4] = tCls.b;
    tW[5] = snow;
    tW[6] = bare * tFlat;
    // Water keeps the imagery: nothing is laid over it.
    float keep = 1.0 - water;
    float sum = 0.0;
    for (int i = 0; i < ${LAYER_COUNT}; i++) {
      tW[i] *= keep;
      sum += tW[i];
    }
    tWsum = max(sum, 0.001);
    tCrop = crop;
  }`;
}

/** Haze colour and shadow strength for this view's environment. */
export function syncTerrainUniforms(
  u: TerrainUniforms,
  look: EnvironmentLook,
  encoded: boolean,
  shadow: Texture | null,
): void {
  const horizon = look.skyHorizon.clone();
  u.uHorizon.value = encoded ? horizon.convertLinearToSRGB() : horizon;
  // The sheen term is lighting, not output, so it needs the linear sky whichever
  // way this view writes its pixels.
  u.uSkyLin.value = look.skyHorizon;
  u.uCropTint.value = look.cropTint;
  u.uShadow.value = shadow;
  u.uShadowOn.value = shadow ? look.shadowStrength : 0;
}

/** Advance the cross-fade from the plain look. */
export function stepTerrainBlend(u: TerrainUniforms, step: number): void {
  if (u.uBlend.value < 1) u.uBlend.value = Math.min(1, u.uBlend.value + step);
}

export function terrainMaterial(opts: TerrainMaterialOptions): {
  material: MeshStandardMaterial;
  uniforms: TerrainUniforms;
} {
  const { textures: t, sizeM, floorM, edgeFade, fadeRange } = opts;
  const useAlbedo = t.albedo !== null;
  const mats = opts.detail ? t.materials : null;
  // Physical fog (atmosphere step 2): the shared chunk does fog and the map-edge
  // fade; the old smoothstep fog below is the `?atmos=0` look.
  const atmos = atmosEnabled();
  // Physically based rather than Lambert (realism plan R3 redo, decision 199):
  // a roughness is what makes low sun, wet ground and a snowfield read
  // differently from dry earth, and Lambert has no term for any of it.
  const material = new MeshStandardMaterial({
    vertexColors: true,
    metalness: 0,
    roughness: 0.6,
  });
  const uniforms = {
    uBlend: { value: 0 },
    uShadow: { value: null },
    uShadowOn: { value: 0 },
    uHorizon: { value: new Color() },
    uSkyLin: { value: new Color() },
    uCropTint: { value: new Color(1, 1, 1) },
  } satisfies TerrainUniforms;
  const defines = [
    useAlbedo && '#define USE_T_ALBEDO',
    t.ao && '#define USE_T_AO',
    t.cover && '#define USE_T_COVER',
    t.classes && '#define USE_T_CLASSES',
    t.ground && t.cover && opts.detail && '#define USE_T_DETAIL',
    mats && t.ground && t.cover && '#define USE_T_MATERIAL',
    edgeFade && !atmos && '#define USE_T_EDGE',
  ]
    .filter(Boolean)
    .join('\n');

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, {
      uNormalMap: { value: t.normal },
      uAoMap: { value: t.ao },
      uAlbedoMap: { value: t.albedo },
      uGroundMap: { value: t.ground },
      uCoverMap: { value: t.cover },
      uClassMap: { value: t.classes },
      uShadowMap: uniforms.uShadow,
      uSize: { value: sizeM },
      uFloor: { value: floorM },
      uFadeStart: { value: (sizeM / 2) * fadeRange[0] },
      uFadeEnd: { value: (sizeM / 2) * fadeRange[1] },
      uLayerRough: { value: mats?.roughness ?? new Float32Array(LAYER_COUNT).fill(0.6) },
      uMatColour: { value: mats?.colour ?? null },
      uMatSurface: { value: mats?.surface ?? null },
      uMatTile: { value: mats?.tileM ?? 8 },
      uLayerMean: { value: mats?.means ?? new Float32Array(LAYER_COUNT * 3).fill(0.5) },
      uDebug: { value: terrainDebug() },
    });
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWorldPos;
        varying float vZoom;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vZoom = projectionMatrix[1][1] / ${REF_PROJECTION.toFixed(2)};`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${defines}\n${fragmentHead()}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 tUv = vec2(vWorldPos.x / uSize + 0.5, -vWorldPos.z / uSize + 0.5);
        float tDetail = 0.0;
        float tRough = 0.6;
        vec2 tMatN = vec2(0.0);
        vec3 tMatRatio = vec3(1.0);
        vec3 tDbg = vec3(0.0);
        float tMatFade = 0.0;
        // Declared here, not inside USE_T_DETAIL: the debug block below reads it
        // whatever the preset's files allow, and GLSL compiles every branch.
        float tFade = 0.0;
        // Land cover says what is growing; the slope says whether it can be
        // worked. Both the season tint and every material weight key off this.
        vec4 tCov = vec4(0.0);
        float tFlat = 0.0;
        float tCrop = 0.0;
        float tWsum = 1.0;
        vec3 tN = vec3(0.0, 1.0, 0.0);
        #ifdef USE_T_COVER
          tCov = texture2D(uCoverMap, tUv);
          tN = texture2D(uNormalMap, tUv).xyz * 2.0 - 1.0;
          tFlat = smoothstep(0.93, 0.985, tN.y);
        #endif
        ${classWeights()}
        #ifndef USE_T_CLASSES
          // Without a classification, the old read: flat and green is a field,
          // steep and green is rough grass, bare is scree.
          tCrop = smoothstep(0.25, 0.7, tCov.g) * tFlat;
        #endif
        // Roughness from the mix of classes, with no texture read, so it holds
        // at every distance and across the whole map.
        {
          float r = 0.0;
          for (int i = 0; i < ${LAYER_COUNT}; i++) r += tW[i] * uLayerRough[i];
          // Water is the one surface where the imagery, not a material, is the
          // whole story; it is also the only near-mirror on the map.
          tRough = mix(clamp(r / tWsum, 0.04, 1.0), 0.06, tCov.r);
        }
        #ifdef USE_T_DETAIL
          float tDist = length(cameraPosition - vWorldPos) / max(vZoom, 1.0);
          vec3 tUn = tUntile(vWorldPos.xz / ${GROUND_TILE_M.toFixed(1)});
          tFade =
            1.0 - smoothstep(${DETAIL_FADE_NEAR_M.toFixed(1)}, ${DETAIL_FADE_FAR_M.toFixed(1)}, tDist);
          if (tFade > 0.002) {
            vec2 tGUv = vWorldPos.xz / ${GROUND_TILE_M.toFixed(1)};
            vec4 tG = tGround(tGUv, tUn);
            // A map projected straight down smears into stripes on anything
            // steep, and half of J&K is steep. Past about 25 degrees a second
            // sample taken on the vertical plane that faces the slope is mixed
            // in, which is the cheap half of triplanar mapping: the horizontal
            // plane is the only one that matters on flat ground, and on a cliff
            // only the facing vertical one does.
            float tTri = smoothstep(0.91, 0.62, tN.y);
            vec2 tAcross = normalize(vec2(tN.z, -tN.x) + vec2(1e-5));
            vec2 tVertUv =
              vec2(dot(vWorldPos.xz, tAcross), vWorldPos.y) / ${GROUND_TILE_M.toFixed(1)};
            if (tTri > 0.01) tG = mix(tG, tGround(tVertUv, tUn), tTri);
            // The generated channels are a worked field, rough grass and scree;
            // the other four classes borrow whichever is closest.
            float wCrop = tW[0];
            float wGrass = tW[1] + tW[2] + tW[4];
            float wRock = tW[3] + tW[5] + tW[6];
            float wSum = max(wCrop + wGrass + wRock, 0.001);
            float tH =
              (wCrop * tG.r + wGrass * tG.g + wRock * tG.b) / wSum + (tG.a - 0.5) * 0.5;
            // Water is a mirror and snow fills its own hollows: neither is rough.
            tDetail = (tH - 0.5) * 2.0 * tFade * (1.0 - tCov.r) * (1.0 - 0.75 * tCov.a);
            if (uDebug > 7.5) tDbg = vec3(tH);
          }
          #ifdef USE_T_MATERIAL
            tMatFade = tFade;
            if (tMatFade > 0.004) {
              // The two heaviest classes, blended by their share of each other.
              // Seven samples a pixel would be most of a frame; two carry the
              // mix everywhere but the few pixels where three classes meet.
              float i0 = 0.0;
              float w0 = -1.0;
              float i1 = 0.0;
              float w1 = -1.0;
              for (int i = 0; i < ${LAYER_COUNT}; i++) {
                float wi = tW[i];
                if (wi > w0) {
                  i1 = i0; w1 = w0; i0 = float(i); w0 = wi;
                } else if (wi > w1) {
                  i1 = float(i); w1 = wi;
                }
              }
              float tMix = w1 / max(w0 + w1, 0.001);
              vec2 tMUv = vWorldPos.xz / uMatTile;
              float tMTri = smoothstep(0.91, 0.62, tN.y);
              if (tMTri > 0.01) {
                vec2 tAx = normalize(vec2(tN.z, -tN.x) + vec2(1e-5));
                tMUv = mix(tMUv, vec2(dot(vWorldPos.xz, tAx), vWorldPos.y) / uMatTile, tMTri);
              }
              vec3 tMUn = tUntile(tMUv);
              vec4 tS0 = tMat(uMatSurface, tMUv, i0, tMUn);
              vec4 tS1 = tMat(uMatSurface, tMUv, i1, tMUn);
              vec4 tS = mix(tS0, tS1, tMix);
                tMatN = (tS.xy * 2.0 - 1.0) * tMatFade;
              tRough = mix(tRough, clamp(tS.z, 0.04, 1.0), tMatFade * (1.0 - tCov.r));
              // The photograph's variation, transferred onto the imagery's
              // colour. Not a per-channel ratio against the layer mean: that
              // divides by whichever channel the material is weakest in, so a
              // brown soil's small blue mean turns the whole field blue. What
              // carries structure is luminance -- a clod is lit or shadowed, not
              // recoloured -- so luminance is taken in full and the hue shift
              // around the material's own mean only in part, which is what lets
              // a damp patch or a bare streak read without fighting the
              // satellite for the colour of the field.
              vec3 tC0 = tMat(uMatColour, tMUv, i0, tMUn).rgb;
              vec3 tC1 = tMat(uMatColour, tMUv, i1, tMUn).rgb;
              vec3 tCm = mix(uLayerMean[int(i0)], uLayerMean[int(i1)], tMix);
              vec3 tCs = mix(tC0, tC1, tMix);
              float tLum = dot(tCs, vec3(0.2126, 0.7152, 0.0722));
              float tLumM = max(dot(tCm, vec3(0.2126, 0.7152, 0.0722)), 0.002);
              vec3 tChroma = (tCs / max(tLum, 0.002)) / max(tCm / tLumM, vec3(0.05));
              // Clamped: a shadowed crevice in a photograph is near-black, and
              // that is the photograph's own lighting, not ours.
              vec3 tRatio =
                clamp(tLum / tLumM, 0.35, 2.2) * mix(vec3(1.0), clamp(tChroma, 0.6, 1.6), 0.3);
              tMatRatio = mix(vec3(1.0), tRatio, tMatFade * (1.0 - tCov.r));
              if (uDebug > 1.5) {
                tDbg = uDebug < 2.5 ? vec3(i0 / 6.0, i1 / 6.0, tMix)
                  : uDebug < 3.5 ? tCs
                  : uDebug < 4.5 ? tCm
                  : uDebug < 5.5 ? tRatio / 3.0
                  : tDbg;
              }
            }
          #endif
        #endif
        #ifdef USE_T_ALBEDO
          vec3 tAlbedo = texture2D(uAlbedoMap, tUv).rgb;
          // Worked fields change colour through the year; the imagery is one
          // season's median, so the tint is relative to the month it was shot.
          tAlbedo *= mix(vec3(1.0), uCropTint, tCrop);
          diffuseColor.rgb = mix(diffuseColor.rgb, tAlbedo, uBlend);
        #endif
        diffuseColor.rgb *= 1.0 + tDetail * 0.42 * uBlend;
        diffuseColor.rgb *= mix(vec3(1.0), tMatRatio, uBlend);
        if (uDebug > 0.5) {
          if (uDebug < 1.5) tDbg = vec3(tW[0], tW[1], tW[3] + tW[6]);
          if (uDebug > 5.5 && uDebug < 6.5) tDbg = vec3(tRough);
          if (uDebug > 6.5 && uDebug < 7.5) tDbg = vec3(tFade, tMatFade, tCov.r);
          // 9 and 10 are the readout's own calibration: known constants.
          if (uDebug > 8.5 && uDebug < 9.5) tDbg = vec3(1.0);
          if (uDebug > 9.5) tDbg = vec3(0.5, 0.25, 0.0);
          diffuseColor.rgb = vec3(0.0);
        }`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // The debug views bypass the lighting: the point is to read the value,
        // not to see it lit. Emissive is added straight to the outgoing light.
        if (uDebug > 0.5) totalEmissiveRadiance = tDbg * 0.3;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        'float roughnessFactor = mix(roughness, tRough, uBlend);',
      )
      .replace(
        '#include <normal_fragment_maps>',
        `vec3 tWorldN = texture2D(uNormalMap, vec2(tUv.x, tUv.y)).xyz * 2.0 - 1.0;
        // Most of the detail should arrive as shape the sun lights, not as paint:
        // a furrow is visible because one side faces the sun, not because it is
        // a darker colour. Both scales do it, the metre-scale structure first and
        // the material's own millimetres on top.
        tWorldN.xz += tDetail * 1.15;
        tWorldN = normalize(tWorldN);
        // The material's normal is tangent-space, so it is turned into the plane
        // of the ground it sits on rather than added to world x and z. On a
        // J&K face that is the difference between scree that faces out of the
        // slope and scree that faces the valley floor.
        {
          vec3 tT = normalize(cross(vec3(0.0, 1.0, 0.0) + vec3(1e-4, 0.0, 0.0), tWorldN));
          vec3 tB = cross(tWorldN, tT);
          tWorldN = normalize(tWorldN + (tT * tMatN.x + tB * tMatN.y) * 1.4);
        }
        normal = normalize(mix(normal, normalize((viewMatrix * vec4(tWorldN, 0.0)).xyz), uBlend));`,
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        #ifdef USE_T_AO
          float tAo = texture2D(uAoMap, tUv).r;
          tAo = mix(1.0, 0.25 + 0.75 * tAo, uBlend);
          reflectedLight.indirectDiffuse *= tAo;
          reflectedLight.directDiffuse *= mix(1.0, tAo, 0.35);
        #endif
        // No indirect specular: with no environment map the physical model has
        // none, and an analytic stand-in was tried and taken out again. It added
        // a constant to every pixel, so wherever the material darkened the
        // ground the sheen stayed put and the shadows turned sky-blue. The sun's
        // own specular is computed properly by the lighting above and is what
        // the per-class roughness is really for; a real sky reflection wants a
        // small cubemap baked from the sky dome, which belongs with wet ground.
        if (uShadowOn > 0.0) {
          float tShadow = texture2D(uShadowMap, tUv).r;
          reflectedLight.directDiffuse *= mix(1.0, 0.2 + 0.8 * tShadow, uShadowOn * uBlend);
          reflectedLight.directSpecular *= mix(1.0, 0.2 + 0.8 * tShadow, uShadowOn * uBlend);
        }`,
      );
    if (atmos) {
      patchAtmosphereShader(shader, 'ground');
      return;
    }
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <fog_fragment>',
      `#ifdef USE_FOG
          float tHaze = exp(-max(vWorldPos.y - uFloor, 0.0) / ${HAZE_SCALE_M.toFixed(1)});
          float tFog = smoothstep(fogNear, fogFar, vFogDepth) * mix(0.4, 1.0, tHaze);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, uHorizon, tFog);
        #endif
        #ifdef USE_T_EDGE
          gl_FragColor.rgb = mix(
            gl_FragColor.rgb, uHorizon, smoothstep(uFadeStart, uFadeEnd, length(vWorldPos.xz)));
        #endif`,
    );
  };
  material.customProgramCacheKey = () => `terrain:${defines}${atmos ? '|atmos:ground' : ''}`;
  return { material, uniforms };
}

/**
 * Thermal terrain by land cover (terrain plan §10): water coldest, then snow,
 * forest, and bare rock warmest, which keeps day heat into the early night.
 * Representative values; contacts stay far hotter.
 */
export function irTerrainMaterial(cover: Texture, sizeM: number): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ color: 0xffffff });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uCover = { value: cover };
    shader.uniforms.uSize = { value: sizeM };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uCover;
        uniform float uSize;
        varying vec3 vWorldPos;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec4 tCover = texture2D(uCover, vec2(vWorldPos.x / uSize + 0.5, -vWorldPos.z / uSize + 0.5));
        float tHeat = 0.34 * tCover.g + 0.52 * tCover.b;
        tHeat = mix(tHeat, 0.20, tCover.a);
        tHeat = mix(tHeat, 0.10, tCover.r);
        diffuseColor.rgb = vec3(tHeat);`,
      );
  };
  material.customProgramCacheKey = () => 'terrain-ir';
  return material;
}
