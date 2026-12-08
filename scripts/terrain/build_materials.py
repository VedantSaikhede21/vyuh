"""Per-class ground materials for the terrain shader (realism plan R3 redo).

    cd scripts/terrain && .venv/Scripts/python build_materials.py

Downloads CC0 PBR materials from ambientCG, trims them to what the terrain
shader reads, and writes one pair of files per class into
apps/web/public/terrain/_materials/ plus an index.json naming the layer order
and the sources.

    <slug>_c.jpg   colour, 1024 x 1024, sRGB
    <slug>_s.png   surface: R, G = normal X, Y (OpenGL); B = roughness

Why a pair and not the usual five maps: the terrain's colour comes from the
satellite composite, which is correct per pixel and carries the real field
boundaries. What a photographed material adds is what the satellite cannot have
at 9 m a pixel -- close-up colour variation, a real normal, and a roughness --
so displacement, AO and the metalness map are dropped. Z is rebuilt in the
shader from X and Y, which is exact for a unit normal and saves a channel.

One tile covers MATERIAL_TILE_M metres, which is the scale the photograph was
taken at. The metre-scale structure (furrows, bunds, clumps, scree) is a
separate, larger tile from gen_ground.py; the two are read together.

Licence: every ambientCG asset is CC0 1.0 Universal, attribution not required
(https://docs.ambientcg.com/license/). Credited anyway in docs/assets.md.
"""

from __future__ import annotations

import argparse
import json
import shutil
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import rasterio

from build_display import write_jpeg, write_png

#: Metres covered by one tile of the material, and deliberately the same as
#: gen_ground.py's: the two are read on one pair of untiling offsets, so the soil
#: and the furrow it lies in move together.
#:
#: A photographed ground material is shot at roughly a centimetre a pixel, and
#: the first build used 8 m a tile for that reason. Measured in the renderer it
#: was the wrong call: the ground is never seen closer than a few tens of metres,
#: so at 8 mm a texel every pixel averaged thirty texels and the material arrived
#: as grain. At 32 m a texel is 31 mm, which is one texel a pixel at the closest
#: the EO camera ever gets, and the four-times stretch lands the photograph's
#: centimetre clods at the ten-centimetre scale a worked field really has.
MATERIAL_TILE_M = 32.0
SHIP_PX = 1024
SOURCE = "2K-JPG"
API = "https://ambientcg.com/get?file={id}_{source}.zip"
UA = "vyuh-terrain-build"

RAW = Path(__file__).resolve().parent / "raw" / "materials"
OUT = Path(__file__).resolve().parents[2] / "apps/web/public/terrain/_materials"


@dataclass(frozen=True)
class GroundMaterial:
    """One layer of the terrain's material array."""

    slug: str
    asset: str
    note: str


#: Layer order. The shader indexes these, so it is part of the contract: adding a
#: class goes on the end, and index.json records it for the loader.
MATERIALS: tuple[GroundMaterial, ...] = (
    GroundMaterial("crop", "Ground106", "worked field earth with sparse growth between rows"),
    GroundMaterial("grass", "Grass004", "mixed turf, not a lawn"),
    GroundMaterial("forest", "Ground078", "needle and leaf litter under conifers"),
    GroundMaterial("rock", "Rock030", "bedded grey rock, for J&K faces and scree"),
    GroundMaterial("built", "Concrete034", "worn concrete and hard standing"),
    GroundMaterial("snow", "Snow006", "settled snow"),
    GroundMaterial("bare", "Ground103", "dry pale earth, stubble and fallow"),
)

#: Which file in the zip feeds which output channel. ambientCG names maps by
#: suffix; NormalGL is the OpenGL convention three expects (green up).
WANTED = {"colour": "Color", "normal": "NormalGL", "rough": "Roughness"}


def fetch(asset: str, source: str = SOURCE) -> Path:
    """The downloaded zip for one asset, cached in the git-ignored raw folder."""
    RAW.mkdir(parents=True, exist_ok=True)
    path = RAW / f"{asset}_{source}.zip"
    if path.exists() and path.stat().st_size > 0:
        return path
    url = API.format(id=asset, source=source)
    if not url.startswith("https://"):
        raise SystemExit(f"refusing a non-https download: {url}")
    req = urllib.request.Request(  # noqa: S310 - fixed https endpoint, checked above
        url, headers={"User-Agent": UA}
    )
    tmp = path.with_suffix(".part")
    with urllib.request.urlopen(req, timeout=300) as reply, tmp.open("wb") as out:  # noqa: S310
        shutil.copyfileobj(reply, out)
    tmp.replace(path)
    return path


def read_map(zip_path: Path, suffix: str) -> np.ndarray:
    """One map out of the zip, as (H, W, bands) uint8."""
    with zipfile.ZipFile(zip_path) as z:
        names = [n for n in z.namelist() if n.endswith((".jpg", ".png")) and suffix in n]
        if not names:
            raise SystemExit(f"{zip_path.name} has no {suffix} map")
        data = z.read(sorted(names, key=len)[0])
    with rasterio.MemoryFile(data) as mem, mem.open() as src:
        return np.moveaxis(src.read(), 0, -1)


def box_down(a: np.ndarray, px: int) -> np.ndarray:
    """Average down to px x px. Averaging, not sampling: it drops the photo's
    own sensor noise instead of carrying it into every mip level.

    Each axis is reduced on its own, so a source that tiles at 2:1 -- ambientCG
    ships a few -- comes out square without being cropped. Cropping would be the
    obvious fix and the wrong one: it cuts the seam that makes the thing tile.
    Squashing one axis keeps both seams and only changes how wide the material's
    features are, which at a texel a pixel nobody can see.
    """
    h, w = a.shape[0], a.shape[1]
    if h == px and w == px:
        return a
    if h % px or w % px:
        raise SystemExit(f"cannot box {h}x{w} down to {px}")
    kh, kw = h // px, w // px
    f = a.astype("float32").reshape(px, kh, px, kw, a.shape[2]).mean(axis=(1, 3))
    return np.rint(f).astype("uint8")


def build_one(m_: GroundMaterial, out: Path, px: int) -> dict[str, object]:
    zip_path = fetch(m_.asset)
    colour = box_down(read_map(zip_path, WANTED["colour"])[..., :3], px)
    normal = box_down(read_map(zip_path, WANTED["normal"])[..., :3], px)
    rough = box_down(read_map(zip_path, WANTED["rough"])[..., :1], px)
    # R, G = the normal's X and Y; B = roughness. Z is rebuilt in the shader.
    surface = np.concatenate([normal[..., :2], rough], axis=-1)
    for name, m in (("colour", colour), ("surface", surface)):
        if m.shape[0] != px or m.shape[1] != px:
            raise SystemExit(f"{m_.slug} {name} came out {m.shape[1]}x{m.shape[0]}, not {px}")
    write_jpeg(out / f"{m_.slug}_c.jpg", colour, quality=94)
    write_png(out / f"{m_.slug}_s.png", surface)
    return {
        "slug": m_.slug,
        "asset": m_.asset,
        "note": m_.note,
        "source": f"https://ambientcg.com/view?id={m_.asset}",
        "licence": "CC0 1.0 Universal",
        "meanColour": [round(float(c), 4) for c in colour.reshape(-1, 3).mean(axis=0) / 255],
        "meanRoughness": round(float(rough.mean()) / 255, 4),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--px", type=int, default=SHIP_PX)
    ap.add_argument("--only", nargs="*", help="slugs to rebuild; default all")
    args = ap.parse_args()

    args.out.mkdir(parents=True, exist_ok=True)
    chosen = [m for m in MATERIALS if not args.only or m.slug in args.only]
    layers = []
    for i, m in enumerate(MATERIALS):
        if m not in chosen:
            continue
        print(f"[{i}] {m.slug:7s} {m.asset} ...", flush=True)
        layers.append({"layer": i, **build_one(m, args.out, args.px)})
        print(f"      mean colour {layers[-1]['meanColour']} rough {layers[-1]['meanRoughness']}")

    index = {
        "tileM": MATERIAL_TILE_M,
        "px": args.px,
        "layers": [
            {"layer": i, "slug": m.slug, "asset": m.asset, "note": m.note}
            for i, m in enumerate(MATERIALS)
        ],
        "source": "ambientCG, CC0 1.0 Universal (https://docs.ambientcg.com/license/)",
        "files": "<slug>_c.jpg = colour; <slug>_s.png = R,G normal XY (OpenGL), B roughness",
    }
    if args.only:
        old = json.loads((args.out / "index.json").read_text(encoding="utf-8"))
        index["layers"] = old["layers"]
    (args.out / "index.json").write_text(
        json.dumps(index, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    total = sum(p.stat().st_size for p in args.out.iterdir() if p.is_file())
    print(f"{args.out}: {total / 1e6:.1f} MB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
