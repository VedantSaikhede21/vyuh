'use client';

import { Canvas } from '@react-three/fiber';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { Box3, Vector3 } from 'three';
import { useAssetGltf } from '@/lib/assets/gltf';
import {
  applyTreeMaterials,
  keepLod,
  TREES_DIR,
  treeIndex,
  type TreeIndex,
  type TreeLook,
} from '@/lib/trees/tree-models';

// Dev-only tree check (realism plan R4): every species from
// public/models/trees/index.json in one row, its three variants side by side,
// drawn against a plain ground. Used for the approval stills and for tuning
// scripts/trees/species.mjs.
//
//   ?lod=0|1          detail level (default 0)
//   ?species=deodar   only these, comma separated
//   ?true=1           true relative heights instead of a common one
//   ?sun=35           sun elevation in degrees (default 42)

const SPACING = 1.5; // crowns apart, in tree heights

// A plain daylight studio, so the only thing being judged is the tree. These are
// not product colours and never reach a user-facing screen: this route does not
// exist in a production build (page.dev.tsx, decision 63).
/* eslint-disable no-restricted-syntax -- dev-only studio backdrop, not UI */
const STUDIO = {
  sky: '#9fb3c8',
  ground: '#6d7850',
  text: '#0d1116',
  skyLight: '#cfe0f0',
  bounceLight: '#59523f',
  sunLight: '#fff2dd',
} as const;
/* eslint-enable no-restricted-syntax */

function Tree({
  url,
  id,
  look,
  lod,
  height,
  x,
  z,
}: {
  url: string;
  id: string;
  look: TreeLook;
  lod: 0 | 1;
  height: number;
  x: number;
  z: number;
}) {
  const gltf = useAssetGltf(url);
  const object = useMemo(() => {
    const scene = gltf.scene.clone(true);
    keepLod(scene, lod);
    applyTreeMaterials(scene, id, look);
    const box = new Box3().setFromObject(scene);
    const h = box.max.y - box.min.y || 1;
    const s = height / h;
    scene.scale.setScalar(s);
    scene.position.set(x, -box.min.y * s, z);
    return scene;
  }, [gltf, id, look, lod, height, x, z]);
  return <primitive object={object} />;
}

export default function DevTreesPage() {
  const params = useSearchParams();
  const lod: 0 | 1 = params.get('lod') === '1' ? 1 : 0;
  const trueScale = params.get('true') === '1';
  const sunDeg = Number(params.get('sun') ?? 42);
  const only = (params.get('species') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const [index, setIndex] = useState<TreeIndex | null>(null);
  useEffect(() => {
    void treeIndex().then(setIndex);
  }, []);

  const { rows, width } = useMemo(() => {
    if (!index) return { rows: [], width: 0 };
    const ids = Object.keys(index.species).filter((id) => !only.length || only.includes(id));
    const maxM = Math.max(1, ...ids.map((id) => index.species[id]!.heightM[1]));
    // A common height by default: shape is what is being judged, and equal
    // heights make the silhouettes directly comparable. ?true=1 for real scale.
    const unit = 10;
    let x = 0;
    const out = ids.map((id) => {
      const s = index.species[id]!;
      const mid = (s.heightM[0] + s.heightM[1]) / 2;
      const height = trueScale ? (mid / maxM) * unit * 1.6 : unit;
      const step = height * SPACING;
      const at = x + step;
      x += step * (s.files.length + 0.6);
      return { id, label: s.label, look: s.look, files: s.files, height, step, at };
    });
    return { rows: out, width: x };
  }, [index, only, trueScale]);

  const sun = useMemo(() => {
    const a = (sunDeg * Math.PI) / 180;
    return new Vector3(Math.cos(a) * -60, Math.sin(a) * 90, 55);
  }, [sunDeg]);

  const centre = width / 2;
  const dist = Math.max(40, width * 0.62);
  return (
    <main style={{ height: '100vh', background: STUDIO.sky }}>
      <div
        style={{
          position: 'absolute',
          zIndex: 1,
          padding: '10px 12px',
          color: STUDIO.text,
          font: '11px ui-monospace, monospace',
          lineHeight: 1.6,
        }}
      >
        {rows.map((r) => (
          <div key={r.id}>
            {r.id} — {r.label}
          </div>
        ))}
        <div style={{ marginTop: 6, opacity: 0.65 }}>
          lod {lod} · {trueScale ? 'true relative height' : 'common height'} · sun {sunDeg}°
        </div>
      </div>
      <Canvas
        camera={{ position: [centre, 7, dist], fov: 38, near: 0.2, far: 4000 }}
        gl={{ antialias: true }}
        shadows={false}
        onCreated={({ camera }) => camera.lookAt(centre, 5.5, 0)}
      >
        <hemisphereLight args={[STUDIO.skyLight, STUDIO.bounceLight, 1.25]} />
        <directionalLight position={sun} intensity={2.6} color={STUDIO.sunLight} />
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[Math.max(400, width * 2), 400]} />
          <meshStandardMaterial color={STUDIO.ground} roughness={1} />
        </mesh>
        <Suspense fallback={null}>
          {rows.map((r) =>
            r.files.map((f, i) => (
              <Tree
                key={f}
                url={`${TREES_DIR}/${f}`}
                id={r.id}
                look={r.look}
                lod={lod}
                height={r.height}
                x={r.at + i * r.step}
                z={0}
              />
            )),
          )}
        </Suspense>
      </Canvas>
    </main>
  );
}
