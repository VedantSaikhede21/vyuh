import {
  DataArrayTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three';
import { groundMaterialsEnabled } from '@/lib/sim/atmosphere-switch';

// Photographed ground materials, one layer per land-cover class (realism plan R3
// redo, decision 198). Built by scripts/terrain/build_materials.py from ambientCG
// CC0 sets; see docs/assets.md. Display only: the sim never reads them.
//
// Two array textures rather than fourteen separate ones, because a fragment has
// to read whichever classes it sits on and a sampler array lets it do that with
// one sampler and a layer index. Both are RGBA8, which is what WebGL2 accepts
// for a DataArrayTexture without an extension.
//
//   colour   RGB = the material's colour, used as a ratio against its own mean
//            so the satellite composite keeps the macro hue (see the shader).
//   surface  R, G = normal X, Y (OpenGL); B = roughness. Z is rebuilt in the
//            shader, which is exact for a unit normal.

/** Material layers, in the order build_materials.py writes them. */
export const LAYER_COUNT = 7;

export interface GroundMaterials {
  colour: DataArrayTexture;
  surface: DataArrayTexture;
  /** Metres covered by one tile. */
  tileM: number;
  /** Per-layer mean colour, 3 floats a layer, in the shader's layer order. */
  means: Float32Array;
  /**
   * Per-layer mean roughness, one float a layer. The shader uses this at any
   * distance, past the range where sampling the material is worth a fetch, so
   * the whole map still has a roughness and not just the ground underfoot.
   */
  roughness: Float32Array;
  /** Layer index by slug, for the shader's class constants. */
  index: Readonly<Record<string, number>>;
}

interface MaterialIndex {
  tileM: number;
  px: number;
  layers: { layer: number; slug: string; asset: string }[];
}

const DIR = '/terrain/_materials';

/**
 * sRGB byte to linear, by table. The shader samples the colour array in linear
 * light, so the mean it is divided by has to be a linear mean too — averaging
 * the stored bytes would give a different, wrong number.
 */
const TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Decode one image into tightly packed RGBA bytes. */
async function rgbaBytes(url: string, px: number): Promise<Uint8Array> {
  const reply = await fetch(url);
  if (!reply.ok) throw new Error(`${url}: ${reply.status}`);
  const bitmap = await createImageBitmap(await reply.blob());
  if (bitmap.width !== px || bitmap.height !== px) {
    throw new Error(`${url}: ${bitmap.width}×${bitmap.height}, expected ${px}²`);
  }
  const canvas = new OffscreenCanvas(px, px);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2d context for the ground materials');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Uint8Array(ctx.getImageData(0, 0, px, px).data.buffer);
}

function arrayTexture(data: Uint8Array, px: number, layers: number, srgb: boolean) {
  const tex = new DataArrayTexture(data, px, px, layers);
  tex.format = RGBAFormat;
  tex.type = UnsignedByteType;
  if (srgb) tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 16;
  tex.needsUpdate = true;
  return tex;
}

let job: Promise<GroundMaterials | null> | null = null;

/**
 * Load the material set once per page. A failure is not fatal: the terrain keeps
 * the satellite colour and the generated structure, exactly as before this step.
 */
export function groundMaterials(): Promise<GroundMaterials | null> {
  if (!groundMaterialsEnabled()) return Promise.resolve(null);
  job ??= load().catch((err: unknown) => {
    console.warn('ground materials unavailable, keeping the plain look', err);
    return null;
  });
  return job;
}

async function load(): Promise<GroundMaterials> {
  const reply = await fetch(`${DIR}/index.json`);
  if (!reply.ok) throw new Error(`${DIR}/index.json: ${reply.status}`);
  const meta = (await reply.json()) as MaterialIndex;
  const { px } = meta;
  const n = meta.layers.length;
  const stride = px * px * 4;

  // Every layer is fetched at once; the slowest one sets the wait.
  const pairs = await Promise.all(
    meta.layers.map(async (l) => ({
      layer: l.layer,
      slug: l.slug,
      colour: await rgbaBytes(`${DIR}/${l.slug}_c.jpg`, px),
      surface: await rgbaBytes(`${DIR}/${l.slug}_s.png`, px),
    })),
  );

  const colour = new Uint8Array(stride * n);
  const surface = new Uint8Array(stride * n);
  const means = new Float32Array(n * 3);
  const roughness = new Float32Array(n);
  const index: Record<string, number> = {};
  for (const p of pairs) {
    colour.set(p.colour, p.layer * stride);
    surface.set(p.surface, p.layer * stride);
    index[p.slug] = p.layer;
    // Measured here rather than read from index.json so it always matches the
    // bytes actually uploaded, JPEG rounding included.
    let r = 0;
    let g = 0;
    let b = 0;
    // Roughness is stored in the surface map's blue channel and is a plain
    // number, so it averages as it is, without the colour's linear step.
    let rough = 0;
    for (let i = 0; i < stride; i += 4) {
      r += TO_LINEAR[p.colour[i]!]!;
      g += TO_LINEAR[p.colour[i + 1]!]!;
      b += TO_LINEAR[p.colour[i + 2]!]!;
      rough += p.surface[i + 2]!;
    }
    const texels = stride / 4;
    means[p.layer * 3] = r / texels;
    means[p.layer * 3 + 1] = g / texels;
    means[p.layer * 3 + 2] = b / texels;
    roughness[p.layer] = rough / texels / 255;
  }

  return {
    colour: arrayTexture(colour, px, n, true),
    surface: arrayTexture(surface, px, n, false),
    tileM: meta.tileM,
    means,
    roughness,
    index,
  };
}
