'use client';

import { createPortal, useFrame, useThree } from '@react-three/fiber';
import {
  AerialPerspectiveEffect,
  AtmosphereParameters,
  getSunDirectionECEF,
  PrecomputedTexturesGenerator,
  SkyLightProbe,
  SunDirectionalLight,
  type PrecomputedTextures,
} from '@takram/three-atmosphere';
import {
  CLOUD_SHAPE_DETAIL_TEXTURE_SIZE,
  CLOUD_SHAPE_TEXTURE_SIZE,
  CloudsEffect,
} from '@takram/three-clouds';
import { DataTextureLoader, parseUint8Array, STBNLoader } from '@takram/three-geospatial';
import { toThree, type SimEnvironment } from '@vyuh/sim-core';
import { Effect, EffectAttribute, EffectComposer, EffectPass, RenderPass } from 'postprocessing';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Data3DTexture,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  LinearMipMapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NoColorSpace,
  type Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  RedFormat,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  Uniform,
  type Color,
  type Vector2,
  type Texture,
  TextureLoader,
  Vector3,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { BuildingsMesh, roofStyleOf } from '@/components/sim/buildings-mesh';
import { Drones } from '@/components/sim/drones';
import { Environment } from '@/components/sim/environment';
import { TerrainMesh } from '@/components/sim/terrain-mesh';
import { VegetationMesh } from '@/components/sim/vegetation-mesh';
import { QUALITY_FEATURES } from '@/lib/gpu-tier';
import { ATMOS_PARS_GLSL, ATMOS_UNIFORMS, withAtmosphereFog } from '@/lib/sim/atmosphere-fog';
import { atmosphereSite } from '@/lib/sim/atmosphere-look';
import { environmentLook } from '@/lib/sim/environment-look';
import { CAMERA_START } from '@/lib/sim/framing';
import type { SimRuntime } from '@/lib/sim/runtime';

// Realism plan R1 (throwaway, not wired into the player). Each view renders its
// own scene with its own camera through its own postprocessing composer into its
// own half-float target (as the player's EO view already renders into a target),
// then a quad in the drei <View> shows it, tone-mapped. With Takram on, the
// composer runs Takram clouds + aerial perspective (clear-air sky, transmittance,
// inscatter) and the scene is lit by Takram's sun and sky light; our haze fog
// chunk stays on every material, with the molecular part handed to Takram.

/** Takram air with aerosol effectively zero (exact 0 divides by zero in Bruneton's Mie extrapolation). */
export const CLEAR_AIR = new AtmosphereParameters({
  mieScattering: new Vector3(1e-9, 1e-9, 1e-9),
  mieExtinction: new Vector3(1e-9, 1e-9, 1e-9),
});

/** Takram's Rayleigh extinction at the ground, luminance-weighted, per metre (scale height 8 km). */
export function rayleighBetaM(altitudeM: number): number {
  const s = CLEAR_AIR.rayleighScattering; // per km
  const lum = 0.2126 * s.x + 0.7152 * s.y + 0.0722 * s.z;
  return (lum / 1000) * Math.exp(-altitudeM / 8000);
}

/** Visibility whose 3.912 / V is the haze part only: 3.912 / V − Takram's molecular extinction. */
export function hazeOnlyVisibilityM(visibilityM: number, altitudeM: number): number {
  return 3.912 / Math.max(3.912 / visibilityM - rayleighBetaM(altitudeM), 1e-7);
}

/** Sky haze switch (question 3): off while calibrating the air colour, then on. */
export const skyHaze = { enabled: false };

/**
 * Our haze layer applied to the sky (and the clouds) after Takram's pass: each sky
 * pixel blends towards the air colour by the haze transmittance along its ray to
 * infinity through the even-then-exponential layer. At the horizon that is 0, so
 * a target's contrast against the sky follows Koschmieder, as in our sky dome.
 */
class HazeSkyEffect extends Effect {
  private readonly cam: PerspectiveCamera;
  constructor(camera: PerspectiveCamera) {
    super(
      'HazeSky',
      /* glsl */ `
${ATMOS_PARS_GLSL}
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform float uCamY;
uniform float uOn;
void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  outputColor = inputColor;
  if (uOn < 0.5 || depth < 0.99999) return;
  vec4 v = uProjInv * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 dir = normalize((uCamWorld * vec4(v.xyz / v.w, 0.0)).xyz);
  float y0 = uCamY - uAtmosTopY;
  float column = max(-y0, 0.0) + uAtmosFalloff * exp(-max(y0, 0.0) / uAtmosFalloff);
  float t = dir.y > 1e-4 ? exp(-uAtmosBeta * column / dir.y) : 0.0;
  outputColor = vec4(inputColor.rgb * t + atmosAir(dir) * (1.0 - t), inputColor.a);
}`,
      {
        attributes: EffectAttribute.DEPTH,
        uniforms: new Map<string, Uniform>([
          ...Object.entries(ATMOS_UNIFORMS).map(([k, u]): [string, Uniform] => [
            k,
            new Uniform(cloneValue(u.value)),
          ]),
          ['uProjInv', new Uniform(new Matrix4())],
          ['uCamWorld', new Uniform(new Matrix4())],
          ['uCamY', new Uniform(0)],
          ['uOn', new Uniform(0)],
        ]),
      },
    );
    this.cam = camera;
  }
  override update(): void {
    const u = this.uniforms;
    // This view's fog values, written into the shared uniforms when its scene drew.
    for (const [k, shared] of Object.entries(ATMOS_UNIFORMS)) {
      const own = u.get(k)!;
      const v: unknown = shared.value;
      if (typeof v === 'number') own.value = v;
      else (own.value as { copy: (x: unknown) => void }).copy(v);
    }
    (u.get('uProjInv')!.value as Matrix4).copy(this.cam.projectionMatrixInverse);
    (u.get('uCamWorld')!.value as Matrix4).copy(this.cam.matrixWorld);
    u.get('uCamY')!.value = this.cam.position.y;
    u.get('uOn')!.value = skyHaze.enabled ? 1 : 0;
  }
}

function cloneValue(v: number | Vector2 | Vector3 | Color): number | Vector2 | Vector3 | Color {
  return typeof v === 'number' ? v : v.clone();
}

/** Baseline: a pass-through effect, so the Takram-off path has the same composer shape. */
const passThrough = () =>
  new Effect(
    'PassThrough',
    'void mainImage(const in vec4 i, const in vec2 uv, out vec4 o) { o = i; }',
  );

interface TakramAssets {
  textures: PrecomputedTextures;
  localWeather: Texture;
  shape: Data3DTexture;
  shapeDetail: Data3DTexture;
  turbulence: Texture;
  stbn: Data3DTexture;
}

const AssetsContext = createContext<TakramAssets | null>(null);

function loadTexture(url: string): Texture {
  return new TextureLoader().load(url, (t) => {
    t.minFilter = LinearMipMapLinearFilter;
    t.magFilter = LinearFilter;
    t.wrapS = RepeatWrapping;
    t.wrapT = RepeatWrapping;
    t.colorSpace = NoColorSpace;
    t.needsUpdate = true;
  });
}

function load3D(url: string, size: number): Data3DTexture {
  return new DataTextureLoader(Data3DTexture, parseUint8Array, {
    width: size,
    height: size,
    depth: size,
    format: RedFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: RepeatWrapping,
    wrapT: RepeatWrapping,
    wrapR: RepeatWrapping,
    colorSpace: NoColorSpace,
  }).load(url);
}

/** Generates the clear-air atmosphere tables once and loads the cloud textures (served from /dev-takram). */
export function TakramAssetsProvider({ children }: { children: ReactNode }) {
  const gl = useThree((s) => s.gl);
  const [assets, setAssets] = useState<TakramAssets | null>(null);
  useEffect(() => {
    let live = true;
    const gen = new PrecomputedTexturesGenerator(gl, { type: HalfFloatType });
    void gen.update(CLEAR_AIR).then((textures) => {
      if (!live) return;
      setAssets({
        textures,
        localWeather: loadTexture('/dev-takram/local_weather.png'),
        shape: load3D('/dev-takram/shape.bin', CLOUD_SHAPE_TEXTURE_SIZE),
        shapeDetail: load3D('/dev-takram/shape_detail.bin', CLOUD_SHAPE_DETAIL_TEXTURE_SIZE),
        turbulence: loadTexture('/dev-takram/turbulence.png'),
        stbn: new STBNLoader().load('/dev-takram/stbn.bin'),
      });
    });
    return () => {
      live = false;
    };
  }, [gl]);
  return <AssetsContext.Provider value={assets}>{children}</AssetsContext.Provider>;
}

export const useTakramAssets = () => useContext(AssetsContext);

export interface ViewOptions {
  kind: 'tactical' | 'eo';
  rt: SimRuntime;
  /** Takram on, or our current sky and lights through the same composer path (baseline). */
  takram: boolean;
  quality: 'high' | 'ultra';
  exposure: number;
  /** Visibility used for the haze (render only), metres. */
  visibilityM: number;
  eo: { azDeg: number; elDeg: number; hfovDeg: number; w: number; h: number };
  /** Throwaway debug: an unlit magenta box 30 m in front of the camera. */
  marker?: boolean;
  /** Instant of the scenario's start (ms) for the sun. */
  instantMs: number;
  cloudCoverage: number;
  /** Altitude of the preset's lowest ground above the ellipsoid (cloud layers are lifted by it). */
  floorAltM: number;
  ecef: Matrix4;
  probes: Probe[];
  register: (kind: 'tactical' | 'eo', api: ViewApi) => void;
}

export interface Probe {
  id: string;
  kind: 'ground' | 'contact';
  rangeM: number;
  azDeg: number;
  /** Board centre height above the ground, metres; board is `sizeM` square. */
  heightM: number;
  sizeM: number;
}

export interface ViewApi {
  camera: PerspectiveCamera;
  /** Throwaway debug: where the image is (or is not) along this view's pipeline. */
  debug: () => Record<string, unknown>;
  /** Linear luminance (Rec. 709) averaged over a square at pixel (x, y) of the composer output, y up. */
  luminanceAt: (x: number, y: number, half: number) => number;
  outputSize: () => { w: number; h: number };
}

interface Pipeline {
  composer: EffectComposer;
  passes: (RenderPass | EffectPass)[];
  clouds: CloudsEffect | null;
  aerial: AerialPerspectiveEffect | null;
  swaps: number;
  w: number;
  h: number;
}

function buildPipeline(
  gl: WebGLRenderer,
  scene: Scene,
  camera: PerspectiveCamera,
  assets: TakramAssets | null,
  opts: Pick<ViewOptions, 'quality' | 'cloudCoverage' | 'floorAltM'>,
): Pipeline {
  const composer = new EffectComposer(gl, { frameBufferType: HalfFloatType, multisampling: 0 });
  composer.autoRenderToScreen = false;
  const render = new RenderPass(scene, camera);
  composer.addPass(render);
  const passes: (RenderPass | EffectPass)[] = [render];
  let clouds: CloudsEffect | null = null;
  let aerial: AerialPerspectiveEffect | null = null;
  if (assets) {
    const high = opts.quality === 'high';
    clouds = new CloudsEffect(camera, { resolutionScale: high ? 0.5 : 1 }, CLEAR_AIR);
    clouds.qualityPreset = high ? 'medium' : 'ultra';
    Object.assign(clouds, assets.textures);
    clouds.localWeatherTexture = assets.localWeather;
    clouds.shapeTexture = assets.shape;
    clouds.shapeDetailTexture = assets.shapeDetail;
    clouds.turbulenceTexture = assets.turbulence;
    clouds.stbnTexture = assets.stbn;
    clouds.coverage = opts.cloudCoverage;
    for (const layer of clouds.cloudLayers) if (layer.height > 0) layer.altitude += opts.floorAltM;
    aerial = new AerialPerspectiveEffect(
      camera,
      {
        ...assets.textures,
        sky: true,
        sun: true,
        transmittance: true,
        inscatter: true,
        sunLight: false,
        skyLight: false,
      },
      CLEAR_AIR,
    );
    const link = () => {
      aerial!.overlay = clouds!.atmosphereOverlay;
      aerial!.shadow = clouds!.atmosphereShadow;
      aerial!.shadowLength = clouds!.atmosphereShadowLength;
    };
    link();
    clouds.events.addEventListener('change', link);
    const fx = new EffectPass(camera, clouds, aerial, new HazeSkyEffect(camera));
    fx.renderToScreen = false;
    composer.addPass(fx);
    passes.push(fx);
  } else {
    // A RenderPass-only composer produced an empty target here; keep one effect pass.
    const fx = new EffectPass(camera, passThrough());
    fx.renderToScreen = false;
    composer.addPass(fx);
    passes.push(fx);
  }
  return {
    composer,
    passes,
    clouds,
    aerial,
    swaps: passes.filter((p) => p.needsSwap).length,
    w: 0,
    h: 0,
  };
}

/** Resize the composer's own buffers and passes (EffectComposer.setSize would resize the shared renderer). */
function resizePipeline(p: Pipeline, w: number, h: number) {
  if (p.w === w && p.h === h) return;
  p.w = w;
  p.h = h;
  const c = p.composer as EffectComposer & { depthRenderTarget: WebGLRenderTarget | null };
  c.inputBuffer.setSize(w, h);
  c.outputBuffer.setSize(w, h);
  c.depthRenderTarget?.setSize(w, h);
  for (const pass of p.passes) pass.setSize(w, h);
}

const outputOf = (p: Pipeline): WebGLRenderTarget =>
  p.swaps % 2 === 1 ? p.composer.outputBuffer : p.composer.inputBuffer;

const SKY_DOME_ORDER = -1000;

/**
 * Our haze's air colour is in display units; Takram's sky is in radiance. Haze seen
 * against the sky must match the horizon sky, so the air colour (and its sun tint)
 * is scaled by `airScale`, calibrated from Takram's sky 0.7° above the horizon in
 * the EO view (calibrateAir). Shared by both views, applied after our Environment
 * writes the shared fog uniforms in onBeforeRender.
 */
export const airCalibration = { scale: 1, baseLuminance: 0 };

type SceneHook = Scene['onBeforeRender'];

function wrapAirScale(scene: Scene, enabled: boolean): () => void {
  const prev: SceneHook = scene.onBeforeRender;
  scene.onBeforeRender = (...args: Parameters<SceneHook>) => {
    prev.apply(scene, args);
    if (!enabled) return;
    const air = ATMOS_UNIFORMS.uAtmosAir.value;
    airCalibration.baseLuminance = 0.2126 * air.r + 0.7152 * air.g + 0.0722 * air.b;
    air.multiplyScalar(airCalibration.scale);
    ATMOS_UNIFORMS.uAtmosSunTint.value.multiplyScalar(airCalibration.scale);
  };
  return () => {
    scene.onBeforeRender = prev;
  };
}

/** Full-view quad in clip space (as the player's EO picture), linear HDR in, tone-mapped sRGB out. */
const QUAD_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;
const QUAD_FRAGMENT = /* glsl */ `
uniform sampler2D tMap;
uniform float uExposure;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(texture2D(tMap, vUv).rgb * uExposure, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Places a view's camera: the EO mast and its pointing, or the tactical start pose. */
/** 30 m along the camera's forward axis (after poseCamera has run). */
function markerPos(camera: PerspectiveCamera): [number, number, number] {
  const d = new Vector3();
  camera.getWorldDirection(d);
  const p = camera.position.clone().addScaledVector(d, 30);
  return [p.x, p.y, p.z];
}

function poseCamera(
  camera: PerspectiveCamera,
  kind: 'tactical' | 'eo',
  aim: ViewOptions['eo'],
  rt: SimRuntime,
): void {
  if (kind === 'eo') {
    const eo = rt.scenario.sensors.find((s) => s.kind === 'EO_IR');
    const mast = eo ? rt.sim.getState().sensorPositions[eo.id] : undefined;
    if (!mast) return;
    const p = toThree(mast);
    camera.position.set(p.x, p.y, p.z);
    const az = (aim.azDeg * Math.PI) / 180;
    const el = (aim.elDeg * Math.PI) / 180;
    const d = toThree({
      x: Math.sin(az) * Math.cos(el),
      y: Math.sin(el),
      z: Math.cos(az) * Math.cos(el),
    });
    camera.fov =
      (2 * Math.atan(Math.tan((aim.hfovDeg * Math.PI) / 360) / (16 / 9)) * 180) / Math.PI;
    camera.lookAt(p.x + d.x, p.y + d.y, p.z + d.z);
  } else {
    const ground = rt.groundHeight(CAMERA_START.x, CAMERA_START.z);
    camera.position.set(
      CAMERA_START.x,
      Math.max(CAMERA_START.height, ground + 600),
      -CAMERA_START.z,
    );
    camera.lookAt(0, 0, 0);
  }
  camera.updateProjectionMatrix();
}

interface FrameStep {
  o: ViewOptions;
  gl: WebGLRenderer;
  size: { width: number; height: number };
  dpr: number;
  pipe: Pipeline;
  camera: PerspectiveCamera;
  scene: Scene;
  lights: { sun: SunDirectionalLight; sky: SkyLightProbe } | null;
  useTakram: boolean;
  sunDir: Vector3;
  ecef: Matrix4;
  quad: ShaderMaterial;
  delta: number;
}

/** One frame of a view: size, lights, Takram uniforms, composer into its own target, quad input. */
function stepFrame({
  o,
  gl,
  size,
  dpr,
  pipe,
  camera,
  scene,
  lights,
  useTakram,
  sunDir,
  ecef,
  quad,
  delta,
}: FrameStep): void {
  const w = o.kind === 'eo' ? o.eo.w : Math.max(2, Math.round(size.width * dpr));
  const h = o.kind === 'eo' ? o.eo.h : Math.max(2, Math.round(size.height * dpr));
  resizePipeline(pipe, w, h);
  if (Math.abs(camera.aspect - w / h) > 1e-4) {
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  // Our Environment's lights and sky dome give way to Takram's.
  scene.traverse((obj: Object3D) => {
    const l = obj as Object3D & { isHemisphereLight?: boolean; isDirectionalLight?: boolean };
    if (l === lights?.sun || l === lights?.sky) return;
    if (l.isHemisphereLight || l.isDirectionalLight || obj.renderOrder === SKY_DOME_ORDER) {
      obj.visible = !useTakram;
    }
  });
  if (lights) {
    for (const light of [lights.sun, lights.sky]) {
      light.sunDirection.copy(sunDir);
      light.worldToECEFMatrix.copy(ecef);
      light.update();
    }
  }
  if (pipe.clouds && pipe.aerial) {
    pipe.clouds.sunDirection.copy(sunDir);
    pipe.clouds.worldToECEFMatrix.copy(ecef);
    pipe.aerial.sunDirection.copy(sunDir);
    pipe.aerial.worldToECEFMatrix.copy(ecef);
  }
  const prev = gl.getRenderTarget();
  const scissor = gl.getScissorTest();
  gl.setScissorTest(false);
  pipe.composer.render(delta);
  gl.setRenderTarget(prev);
  gl.setScissorTest(scissor);
  quad.uniforms.tMap!.value = outputOf(pipe).texture;
  quad.uniforms.uExposure!.value = o.exposure;
}

export function TakramViewport(o: ViewOptions) {
  const gl = useThree((s) => s.gl);
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);
  const assets = useTakramAssets();
  const useTakram = o.takram && assets !== null;
  const scene = useMemo(() => new Scene(), []);
  const camera = useMemo(
    () =>
      o.kind === 'eo'
        ? new PerspectiveCamera(30, 16 / 9, 0.5, 30_000)
        : new PerspectiveCamera(50, 16 / 9, 5, 40_000),
    [o.kind],
  );
  const { rt, quality, cloudCoverage, floorAltM } = o;
  const pipe = useMemo(
    () =>
      buildPipeline(gl, scene, camera, useTakram ? assets : null, {
        quality,
        cloudCoverage,
        floorAltM,
      }),
    [gl, scene, camera, useTakram, assets, quality, cloudCoverage, floorAltM],
  );
  useEffect(() => () => pipe.composer.dispose(), [pipe]);

  // Takram's sun and sky light replace our two lights (forward lighting, question 2).
  const lights = useMemo(() => {
    if (!useTakram || !assets) return null;
    const sun = new SunDirectionalLight(
      { transmittanceTexture: assets.textures.transmittanceTexture },
      CLEAR_AIR,
    );
    const sky = new SkyLightProbe(
      { irradianceTexture: assets.textures.irradianceTexture },
      CLEAR_AIR,
    );
    return { sun, sky };
  }, [useTakram, assets]);

  const sunDir = useMemo(() => getSunDirectionECEF(o.instantMs, new Vector3()), [o.instantMs]);
  const env = rt.sim.getState().environment;
  const renderEnv = useMemo(
    (): SimEnvironment => ({ ...env, weather: { ...env.weather, visibilityM: o.visibilityM } }),
    [env, o.visibilityM],
  );
  const look = useMemo(() => environmentLook(renderEnv, o.kind), [renderEnv, o.kind]);
  const site = useMemo(() => atmosphereSite(rt.scenario.terrain.preset, rt.world), [rt]);

  // After our Environment has bound the fog uniforms (child layout effect), scale its air.
  useEffect(() => wrapAirScale(scene, useTakram), [scene, useTakram]);

  // Camera pose.
  useEffect(() => poseCamera(camera, o.kind, o.eo, rt), [o.kind, o.eo, camera, rt]);

  // Probe boards for question 3 / 4: black, facing the EO mast.
  const probeMeshes = useMemo(() => {
    const eo = rt.scenario.sensors.find((s) => s.kind === 'EO_IR');
    const mast = eo ? toThree(rt.sim.getState().sensorPositions[eo.id]!) : null;
    return o.probes.map((pr) => {
      const az = (pr.azDeg * Math.PI) / 180;
      const x = (mast?.x ?? 0) + Math.sin(az) * pr.rangeM;
      const zNorth = -(mast?.z ?? 0) + Math.cos(az) * pr.rangeM;
      const y = rt.groundHeight(x, zNorth) + pr.heightM;
      const material = withAtmosphereFog(new MeshBasicMaterial({ color: 0x000000 }), pr.kind);
      const m = new Mesh(new PlaneGeometry(pr.sizeM, pr.sizeM), material);
      m.position.set(x, y, -zNorth);
      if (mast) m.lookAt(mast.x, y, mast.z);
      return m;
    });
  }, [o.probes, rt]);

  const quad = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: QUAD_VERTEX,
        fragmentShader: QUAD_FRAGMENT,
        uniforms: { tMap: { value: null }, uExposure: { value: 1 } },
        depthTest: false,
        depthWrite: false,
        toneMapped: true,
      }),
    [],
  );
  const ecef = o.ecef;

  useEffect(() => {
    const lumOf = (target: WebGLRenderTarget) => {
      const buf = new Uint16Array(4);
      gl.readRenderTargetPixels(target, Math.floor(pipe.w / 2), Math.floor(pipe.h / 2), 1, 1, buf);
      return [0, 1, 2].map((i) => Number(DataUtils.fromHalfFloat(buf[i]!).toFixed(4)));
    };
    o.register(o.kind, {
      camera,
      debug: () => {
        let lights = 0;
        let meshes = 0;
        let visibleMeshes = 0;
        scene.traverse((obj) => {
          const t = obj as Object3D & { isLight?: boolean; isMesh?: boolean };
          if (t.isLight && obj.visible) lights++;
          if (t.isMesh) {
            meshes++;
            if (obj.visible) visibleMeshes++;
          }
        });
        return {
          kind: o.kind,
          size: [pipe.w, pipe.h],
          swaps: pipe.swaps,
          passes: pipe.passes.length,
          input: lumOf(pipe.composer.inputBuffer),
          output: lumOf(pipe.composer.outputBuffer),
          sceneChildren: scene.children.length,
          lights,
          meshes,
          visibleMeshes,
          background: scene.background === null ? null : String(scene.background),
          cameraPos: camera.position.toArray().map((v) => Math.round(v)),
        };
      },
      outputSize: () => ({ w: pipe.w, h: pipe.h }),
      luminanceAt: (x, y, half) => {
        const target = outputOf(pipe);
        const n = 2 * half + 1;
        const buf = new Uint16Array(n * n * 4);
        gl.readRenderTargetPixels(target, x - half, y - half, n, n, buf);
        let sum = 0;
        for (let i = 0; i < n * n; i++) {
          const r = DataUtils.fromHalfFloat(buf[i * 4]!);
          const g = DataUtils.fromHalfFloat(buf[i * 4 + 1]!);
          const b = DataUtils.fromHalfFloat(buf[i * 4 + 2]!);
          sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        return sum / (n * n);
      },
    });
  }, [o, camera, pipe, gl, scene]);

  useFrame((_, delta) =>
    stepFrame({
      o,
      gl,
      size,
      dpr,
      pipe,
      camera,
      scene,
      lights,
      useTakram,
      sunDir,
      ecef,
      quad,
      delta,
    }),
  );

  return (
    <>
      {createPortal(
        <>
          {o.marker && (
            <mesh position={markerPos(camera)}>
              <boxGeometry args={[6, 6, 6]} />
              <meshBasicMaterial color={[1, 0, 1]} toneMapped={false} />
            </mesh>
          )}
          <Environment env={renderEnv} variant={o.kind} site={site} />
          {lights && <primitive object={lights.sun} />}
          {lights && <primitive object={lights.sun.target} />}
          {lights && <primitive object={lights.sky} />}
          <TerrainMesh
            world={rt.world}
            look={look}
            quality="HIGH"
            encoded={false}
            edgeFade={o.kind === 'tactical'}
          />
          <BuildingsMesh index={rt.world.buildings} roofStyle={roofStyleOf(rt.world)} />
          <VegetationMesh world={rt.world} viewM={QUALITY_FEATURES.HIGH.treeViewM} />
          <Drones />
          {o.kind === 'eo' && probeMeshes.map((m, i) => <primitive key={i} object={m} />)}
        </>,
        scene,
        { camera },
      )}
      <mesh frustumCulled={false} material={quad} raycast={() => null}>
        <planeGeometry args={[2, 2]} />
      </mesh>
    </>
  );
}
