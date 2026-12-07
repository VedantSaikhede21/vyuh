import type { Texture } from 'three';
import { Color, MeshLambertMaterial, type IUniform } from 'three';
import { patchAtmosphereShader } from '@/lib/sim/atmosphere-fog';
import { atmosEnabled } from '@/lib/sim/atmosphere-switch';
import type { EnvironmentLook } from '@/lib/sim/environment-look';
import type { TerrainTextures } from './display';

// Terrain look (terrain plan T1–T3): Lambert plus satellite colour, baked sky
// view, per-pixel normals, tiling detail near the camera, a baked sun-shadow
// mask and height haze. Everything is sampled by world position, so the LOD
// tiles need no UVs. Display only: nothing here reaches the sim.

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
  uniform sampler2D uShadowMap;
  uniform float uSize;
  uniform float uBlend;
  uniform float uShadowOn;
  uniform float uFloor;
  uniform float uFadeEnd;
  uniform float uFadeStart;
  uniform vec3 uHorizon;
  uniform vec3 uCropTint;
  varying vec3 vWorldPos;
  varying float vZoom;

  #ifdef USE_T_DETAIL
  float tHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  /**
   * One tile of ground detail, without the grid of repeats a plain tiling gives.
   * Inigo Quilez's cheap two-sample method: a slow random picks a pair of whole
   * tile offsets and the two samples are blended, so the pattern never lines up
   * with itself. The gradients are taken once from the unshifted coordinate, or
   * the offsets would break mip selection and the seams would show as blur.
   */
  vec4 tGround(vec2 uv) {
    vec2 dx = dFdx(uv);
    vec2 dy = dFdy(uv);
    float k = tHash(floor(uv * 0.19));
    float l = k * 8.0;
    float f = fract(l);
    vec2 oa = sin(vec2(3.0, 7.0) * floor(l));
    vec2 ob = sin(vec2(3.0, 7.0) * (floor(l) + 1.0));
    vec4 a = textureGrad(uGroundMap, uv + oa, dx, dy);
    vec4 b = textureGrad(uGroundMap, uv + ob, dx, dy);
    return mix(a, b, smoothstep(0.2, 0.8, f - 0.1 * dot(a - b, vec4(1.0))));
  }
  #endif
  `;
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
  u.uCropTint.value = look.cropTint;
  u.uShadow.value = shadow;
  u.uShadowOn.value = shadow ? look.shadowStrength : 0;
}

/** Advance the cross-fade from the plain look. */
export function stepTerrainBlend(u: TerrainUniforms, step: number): void {
  if (u.uBlend.value < 1) u.uBlend.value = Math.min(1, u.uBlend.value + step);
}

export function terrainMaterial(opts: TerrainMaterialOptions): {
  material: MeshLambertMaterial;
  uniforms: TerrainUniforms;
} {
  const { textures: t, sizeM, floorM, edgeFade, fadeRange } = opts;
  const useAlbedo = t.albedo !== null;
  // Physical fog (atmosphere step 2): the shared chunk does fog and the map-edge
  // fade; the old smoothstep fog below is the `?atmos=0` look.
  const atmos = atmosEnabled();
  const material = new MeshLambertMaterial({ vertexColors: true });
  const uniforms = {
    uBlend: { value: 0 },
    uShadow: { value: null },
    uShadowOn: { value: 0 },
    uHorizon: { value: new Color() },
    uCropTint: { value: new Color(1, 1, 1) },
  } satisfies TerrainUniforms;
  const defines = [
    useAlbedo && '#define USE_T_ALBEDO',
    t.ao && '#define USE_T_AO',
    t.cover && '#define USE_T_COVER',
    t.ground && t.cover && opts.detail && '#define USE_T_DETAIL',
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
      uShadowMap: uniforms.uShadow,
      uSize: { value: sizeM },
      uFloor: { value: floorM },
      uFadeStart: { value: (sizeM / 2) * fadeRange[0] },
      uFadeEnd: { value: (sizeM / 2) * fadeRange[1] },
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
        float tFade = 0.0;
        // Land cover says what is growing; the slope says whether it can be
        // worked. Flat and green is a field, steep and green is rough grass and
        // forest floor, and bare ground is scree where it is steep. Both the
        // season tint and the detail blend below are keyed off this.
        vec4 tCov = vec4(0.0);
        float tFlat = 0.0;
        vec3 tN = vec3(0.0, 1.0, 0.0);
        #ifdef USE_T_COVER
          tCov = texture2D(uCoverMap, tUv);
          tN = texture2D(uNormalMap, tUv).xyz * 2.0 - 1.0;
          tFlat = smoothstep(0.93, 0.985, tN.y);
        #endif
        // A field is a field: once the cover says it is growing, it takes the
        // season in full. The raw density would dilute the tint to nothing.
        float tCrop = smoothstep(0.25, 0.7, tCov.g) * tFlat;
        #ifdef USE_T_DETAIL
          float tDist = length(cameraPosition - vWorldPos) / max(vZoom, 1.0);
          tFade = 1.0 - smoothstep(${DETAIL_FADE_NEAR_M.toFixed(1)}, ${DETAIL_FADE_FAR_M.toFixed(1)}, tDist);
          if (tFade > 0.002) {
            vec4 tG = tGround(vWorldPos.xz / ${GROUND_TILE_M.toFixed(1)});
            // A map projected straight down smears into stripes on anything
            // steep, and half of J&K is steep. Past about 25 degrees a second
            // sample taken on the vertical plane that faces the slope is mixed
            // in, which is the cheap half of triplanar mapping: the horizontal
            // plane is the only one that matters on flat ground, and on a cliff
            // only the facing vertical one does.
            float tTri = smoothstep(0.91, 0.62, tN.y);
            if (tTri > 0.01) {
              vec2 tAcross = normalize(vec2(tN.z, -tN.x) + vec2(1e-5));
              vec2 tVertUv =
                vec2(dot(vWorldPos.xz, tAcross), vWorldPos.y) / ${GROUND_TILE_M.toFixed(1)};
              tG = mix(tG, tGround(tVertUv), tTri);
            }
            float wCrop = tCrop;
            float wGrass = tCov.g * (1.0 - tFlat);
            float wRock = tCov.b;
            float wSum = max(wCrop + wGrass + wRock, 0.001);
            float tH =
              (wCrop * tG.r + wGrass * tG.g + wRock * tG.b) / wSum + (tG.a - 0.5) * 0.5;
            // Water is a mirror and snow fills its own hollows: neither is rough.
            tDetail = (tH - 0.5) * 2.0 * tFade * (1.0 - tCov.r) * (1.0 - 0.75 * tCov.a);
          }
        #endif
        #ifdef USE_T_ALBEDO
          vec3 tAlbedo = texture2D(uAlbedoMap, tUv).rgb;
          // Worked fields change colour through the year; the imagery is one
          // season's median, so the tint is relative to the month it was shot.
          tAlbedo *= mix(vec3(1.0), uCropTint, tCrop);
          diffuseColor.rgb = mix(diffuseColor.rgb, tAlbedo, uBlend);
        #endif
        diffuseColor.rgb *= 1.0 + tDetail * 0.42 * uBlend;`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `vec3 tWorldN = texture2D(uNormalMap, vec2(tUv.x, tUv.y)).xyz * 2.0 - 1.0;
        // Most of the detail should arrive as shape the sun lights, not as paint:
        // a furrow is visible because one side faces the sun, not because it is
        // a darker colour.
        tWorldN.xz += tDetail * 1.15;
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
        if (uShadowOn > 0.0) {
          float tShadow = texture2D(uShadowMap, tUv).r;
          reflectedLight.directDiffuse *= mix(1.0, 0.2 + 0.8 * tShadow, uShadowOn * uBlend);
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
