'use client';

import { View } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { Scenario } from '@vyuh/shared';
import { TICK_MS, toThree } from '@vyuh/sim-core';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Vector3 } from 'three';
import { atmosphereSite } from '@/lib/sim/atmosphere-look';
import { SimRuntimeContext } from '@/components/sim/sim-context';
import { SimRuntime } from '@/lib/sim/runtime';
import { rendererToneMapping } from '@/lib/sim/tone-mapping';
import { useSimLoop } from '@/lib/sim/use-sim-loop';
import { loadWorld } from '@/lib/terrain/load-world';
import S05 from '../../../../api/app/seed/scenarios/S05.json';
import S15 from '../../../../api/app/seed/scenarios/S15.json';
import { worldToEcef } from './frame';
import {
  airCalibration,
  skyHaze,
  hazeOnlyVisibilityM,
  rayleighBetaM,
  TakramAssetsProvider,
  TakramViewport,
  useTakramAssets,
  type Probe,
  type ViewApi,
} from './takram-view';

// Realism plan R1: /dev/takram, a throwaway test of @takram/three-atmosphere and
// @takram/three-clouds on S15 and S05. Not wired into the player. Parameters:
//   s=S15|S05  takram=1|0 (0 = our sky and lights through the same composer path)
//   q=high|ultra  main=tactical|eo  t=70 (sim s, defender off)  live=1 (sim runs)
//   vis=6000  render and sim visibility override, metres
//   az= el= fov=  EO pointing      probes=1  question-3 boards in the EO view
//   exp=  tone-mapping exposure override for both views
// window.__takram: { ready, gpu, frames (ms per frame), measure(), info }.

const SCENARIOS: Record<string, unknown> = { S05, S15 };

/** Question-3 boards: black, 30 m square, centre 40 m above the ground, 5.4 / 5.9 / 6.1 km. */
function probesAround(azDeg: number): Probe[] {
  const ranges = [5400, 5900, 6100];
  const out: Probe[] = [];
  ranges.forEach((r, i) => {
    out.push({
      id: `ground-${r}`,
      kind: 'ground',
      rangeM: r,
      azDeg: azDeg - 3.5 + i * 1.4,
      heightM: 40,
      sizeM: 30,
    });
    out.push({
      id: `contact-${r}`,
      kind: 'contact',
      rangeM: r,
      azDeg: azDeg + 0.7 + i * 1.4,
      heightM: 40,
      sizeM: 30,
    });
  });
  return out;
}

interface Measured {
  id: string;
  rangeM: number;
  kind: string;
  board: number;
  background: number;
  contrastPct: number;
  koschmiederPct: number;
}

declare global {
  interface Window {
    __takram?: {
      ready: boolean;
      gpu: string;
      frames: number[];
      info: Record<string, unknown>;
      measure: () => Measured[];
      /** Scale our haze's air colour to Takram's sky 0.7° above the horizon (EO view). */
      calibrateAir: () => { skyLuminance: number; airLuminance: number; scale: number };
      setSkyHaze: (on: boolean) => void;
      debug: () => Record<string, unknown>[];
    };
  }
}

function FrameSampler() {
  useEffect(() => {
    let last = performance.now();
    let id = 0;
    const tick = (now: number) => {
      const t = window.__takram;
      if (t) {
        t.frames.push(now - last);
        if (t.frames.length > 4000) t.frames.splice(0, 2000);
      }
      last = now;
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
  return null;
}

function ReadyFlag({ takram, onReady }: { takram: boolean; onReady: () => void }) {
  const assets = useTakramAssets();
  useEffect(() => {
    if (!takram || assets) {
      const t = setTimeout(onReady, 1500);
      return () => clearTimeout(t);
    }
  }, [takram, assets, onReady]);
  return null;
}

function Takram() {
  const q = useSearchParams();
  const code = q.get('s') ?? 'S15';
  const takram = q.get('takram') !== '0';
  const quality = q.get('q') === 'ultra' ? 'ultra' : 'high';
  const main = q.get('main') === 'eo' ? 'eo' : 'tactical';
  const probesOn = q.get('probes') === '1';
  const [rt, setRt] = useState<SimRuntime | null>(null);
  useSimLoop(q.get('live') === '1' ? rt : null);

  useEffect(() => {
    let live = true;
    void (async () => {
      let scenario = Scenario.parse(SCENARIOS[code]);
      const vis = Number(q.get('vis') ?? NaN);
      if (Number.isFinite(vis)) {
        const env = scenario.environment;
        scenario = Scenario.parse({
          ...scenario,
          environment: { ...env, weather: { ...env.weather, visibilityM: vis } },
        });
      }
      const world = await loadWorld(scenario.terrain.preset);
      const runtime = new SimRuntime(scenario, world, 'PRACTICE');
      const target = Number(q.get('t') ?? 70) * 1000;
      while (runtime.sim.getState().clock.tMs < target && !runtime.ended) runtime.advance(TICK_MS);
      if (live) setRt(runtime);
    })();
    return () => {
      live = false;
    };
  }, [code, q]);

  const tactical = useRef<HTMLDivElement>(null);
  const eo = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const apis = useRef<Partial<Record<'tactical' | 'eo', ViewApi>>>({});
  const register = useCallback((kind: 'tactical' | 'eo', api: ViewApi) => {
    apis.current[kind] = api;
  }, []);

  const setup = useMemo(() => {
    if (!rt) return null;
    const meta = rt.world.meta!;
    const env = rt.scenario.environment;
    const site = atmosphereSite(rt.scenario.terrain.preset, rt.world);
    const [y, mo, d] = env.date.split('-').map(Number) as [number, number, number];
    const [hh, mm] = env.time.split(':').map(Number) as [number, number];
    const instantMs = Date.UTC(y, mo - 1, d, hh, mm) - meta.utcOffsetMin * 60_000;
    const visibilityM = env.weather.visibilityM;
    const altitudeM = site.floorAltM;
    const eoSensor = rt.scenario.sensors.find((s) => s.kind === 'EO_IR');
    const res = eoSensor?.kind === 'EO_IR' ? eoSensor.resolution : [1280, 720];
    return {
      instantMs,
      visibilityM,
      renderVisM: takram ? hazeOnlyVisibilityM(visibilityM, altitudeM) : visibilityM,
      betaRayleigh: rayleighBetaM(altitudeM),
      floorAltM: site.floorAltM,
      ecef: worldToEcef({ lat: meta.origin.lat, lon: meta.origin.lon, heightM: meta.originElevM }),
      cloudCoverage: env.weather.cloudPct / 100,
      eoW: res[0] ?? 1280,
      eoH: res[1] ?? 720,
    };
  }, [rt, takram]);

  const eoAim = useMemo(
    () => ({
      azDeg: Number(q.get('az') ?? (probesOn ? 30 : 0)),
      elDeg: Number(q.get('el') ?? (probesOn ? 0.25 : 0)),
      hfovDeg: Number(q.get('fov') ?? (probesOn ? 10 : 30)),
      w: setup?.eoW ?? 1280,
      h: setup?.eoH ?? 720,
    }),
    [q, probesOn, setup],
  );
  const probes = useMemo(
    () => (probesOn ? probesAround(eoAim.azDeg) : []),
    [probesOn, eoAim.azDeg],
  );
  const exposure = Number(q.get('exp') ?? (takram ? 10 : 1));

  const onReady = useCallback(() => {
    if (!rt || !setup) return;
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    window.__takram = {
      ready: true,
      gpu: gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown',
      frames: [],
      info: { ...setup, ecef: undefined, takram, quality, eoAim },
      debug: () => Object.values(apis.current).map((a) => a.debug()),
      setSkyHaze: (on) => {
        skyHaze.enabled = on;
      },
      calibrateAir: () => {
        const api = apis.current.eo;
        if (!api || airCalibration.baseLuminance <= 0)
          return { skyLuminance: 0, airLuminance: 0, scale: 1 };
        const { w, h } = api.outputSize();
        const cam = api.camera;
        const az = (eoAim.azDeg * Math.PI) / 180;
        const el = (0.7 * Math.PI) / 180;
        const p = new Vector3(
          cam.position.x + Math.sin(az) * Math.cos(el) * 20_000,
          cam.position.y + Math.sin(el) * 20_000,
          cam.position.z - Math.cos(az) * Math.cos(el) * 20_000,
        ).project(cam);
        const sky = api.luminanceAt(Math.round(w * 0.1), Math.round(((p.y + 1) / 2) * h), 3);
        airCalibration.scale = sky / airCalibration.baseLuminance;
        return {
          skyLuminance: sky,
          airLuminance: airCalibration.baseLuminance,
          scale: airCalibration.scale,
        };
      },
      measure: () => {
        const api = apis.current.eo;
        if (!api) return [];
        const { w, h } = api.outputSize();
        const mast = toThree(
          rt.sim.getState().sensorPositions[
            rt.scenario.sensors.find((s) => s.kind === 'EO_IR')!.id
          ]!,
        );
        return probes.map((pr) => {
          const az = (pr.azDeg * Math.PI) / 180;
          const x = mast.x + Math.sin(az) * pr.rangeM;
          const zN = -mast.z + Math.cos(az) * pr.rangeM;
          const p = new Vector3(x, rt.groundHeight(x, zN) + pr.heightM, -zN).project(api.camera);
          const px = Math.round(((p.x + 1) / 2) * w);
          const py = Math.round(((p.y + 1) / 2) * h);
          const halfPx = Math.max(
            2,
            Math.round(((pr.sizeM / pr.rangeM) * (180 / Math.PI) * w) / eoAim.hfovDeg / 2),
          );
          const board = api.luminanceAt(px, py, 1);
          const background = api.luminanceAt(px + halfPx + 6, py, 1);
          return {
            id: pr.id,
            rangeM: pr.rangeM,
            kind: pr.kind,
            board,
            background,
            contrastPct: ((background - board) / background) * 100,
            koschmiederPct: Math.exp((-3.912 * pr.rangeM) / setup.visibilityM) * 100,
          };
        });
      },
    };
  }, [rt, setup, probes, takram, quality, eoAim]);

  if (!rt || !setup) return <div className="p-6 font-mono text-sm">Loading {code}</div>;
  const common = {
    rt,
    takram,
    quality: quality as 'high' | 'ultra',
    instantMs: setup.instantMs,
    cloudCoverage: setup.cloudCoverage,
    floorAltM: setup.floorAltM,
    ecef: setup.ecef,
    eo: eoAim,
    register,
    marker: q.get('marker') === '1',
  };
  const inset = 'absolute bottom-3 left-3 z-10 h-[270px] w-[480px] border border-white/40';
  return (
    <div ref={container} className="fixed inset-0 z-50 bg-black" data-testid="takram-page">
      <div ref={tactical} className={main === 'tactical' ? 'absolute inset-0' : inset} />
      <div ref={eo} className={main === 'eo' ? 'absolute inset-0' : inset} />
      <Canvas
        eventSource={container as RefObject<HTMLElement>}
        dpr={1}
        gl={{
          antialias: true,
          powerPreference: 'high-performance',
          toneMapping: rendererToneMapping(),
        }}
        style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 5 }}
      >
        <SimRuntimeContext.Provider value={rt}>
          <TakramAssetsProvider>
            <View track={tactical as RefObject<HTMLElement>} index={main === 'tactical' ? 1 : 3}>
              <TakramViewport
                {...common}
                kind="tactical"
                exposure={exposure}
                visibilityM={setup.renderVisM}
                probes={[]}
              />
            </View>
            <View track={eo as RefObject<HTMLElement>} index={2}>
              <TakramViewport
                {...common}
                kind="eo"
                exposure={exposure}
                visibilityM={setup.renderVisM}
                probes={probes}
              />
            </View>
            <ReadyFlag takram={takram} onReady={onReady} />
          </TakramAssetsProvider>
        </SimRuntimeContext.Provider>
      </Canvas>
      <FrameSampler />
      <div className="absolute right-3 top-3 z-20 bg-black/70 px-2 py-1 font-mono text-xs text-white">
        {code} · Takram {takram ? `on (${quality})` : 'off'} · V {setup.visibilityM} m
        {takram &&
          ` · haze V′ ${Math.round(setup.renderVisM)} m (β_R ${setup.betaRayleigh.toExponential(2)})`}
      </div>
    </div>
  );
}

export default function TakramPage() {
  return (
    <Suspense>
      <Takram />
    </Suspense>
  );
}
