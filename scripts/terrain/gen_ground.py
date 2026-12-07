"""Tiling ground-detail texture for the terrain shader (realism plan R3).

    cd scripts/terrain && .venv/Scripts/python gen_ground.py

Writes apps/web/public/terrain/_detail/ground.png, one seamless RGBA tile
covering GROUND_TILE_M metres. Each channel is a height field in 0..1 that the
shader turns into brightness and a normal; nothing here reaches the sim.

    R  cropland   straight furrows with a wandering line, field bunds, mottle
    G  grass      soft clumps
    B  rock       angular scree and bedding planes
    A  fine       common high-frequency break-up, all classes

Why generated and not photographed: the EO camera looks at ground from a few
hundred metres to a few kilometres, which is 0.1 to 2 metres per pixel. A CC0
soil photograph is shot at about a millimetre per pixel, so tiled over a few
metres it lands far below one pixel and reads as grain -- which is what the old
detail.png already was. The structure that is actually visible at this range is
metre-scale: furrows, bunds, clumps, scree. Those are cheap to generate, tile
exactly, cost one small file, and carry no licence.

Every number is representative (see docs/realism-sources.md).
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import rasterio

#: One tile of the texture covers this many metres on the ground.
GROUND_TILE_M = 32.0
#: 6.25 cm a texel, so a 0.75 m furrow is 12 texels and survives to about
#: 0.2 m per pixel, which is as close as the EO camera ever gets to the ground.
SIZE = 512
#: Wheat is sown in beds; a bed plus its furrow is a little under a metre.
FURROW_PITCH_M = 0.75
#: Field bunds (the raised earth walls between parcels) every few tens of metres.
BUND_PITCH_M = 16.0

OUT = Path(__file__).resolve().parents[2] / "apps/web/public/terrain/_detail/ground.png"


def grid() -> tuple[np.ndarray, np.ndarray]:
    """Texel centres in metres, as (x, y) arrays of SIZE x SIZE."""
    m = (np.arange(SIZE) + 0.5) * (GROUND_TILE_M / SIZE)
    return np.meshgrid(m, m, indexing="xy")


def periodic_noise(rng: np.random.Generator, exponent: float, lo: int, hi: int) -> np.ndarray:
    """Seamless noise: white noise shaped in the frequency domain.

    Filtering a periodic FFT keeps the result periodic, so the tile wraps
    exactly however the spectrum is shaped -- no mirroring or blending seam.
    `exponent` is the power-law slope (higher = smoother), and `lo`/`hi` bound
    the wavelengths kept, in cycles across the tile.
    """
    spec = np.fft.fft2(rng.standard_normal((SIZE, SIZE)))
    fx = np.fft.fftfreq(SIZE) * SIZE
    r = np.hypot(*np.meshgrid(fx, fx, indexing="xy"))
    gain = np.zeros_like(r)
    keep = (r >= lo) & (r <= hi)
    gain[keep] = r[keep] ** (-exponent)
    out = np.real(np.fft.ifft2(spec * gain))
    return out


def unit(a: np.ndarray) -> np.ndarray:
    """Rescale to 0..1 by its own range."""
    lo, hi = float(a.min()), float(a.max())
    return (a - lo) / (hi - lo) if hi > lo else np.zeros_like(a)


def normalised(a: np.ndarray, spread: float = 2.2) -> np.ndarray:
    """Rescale to 0..1 around the mean, so one outlier cannot flatten the rest."""
    s = float(a.std())
    return np.clip(0.5 + a / (spread * s), 0.0, 1.0) if s > 0 else np.full_like(a, 0.5)


def cropland(rng: np.random.Generator, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Furrows that wander, bunds across them, and a slow parcel mottle."""
    # The furrow count must be a whole number of cycles per tile or the tile seam
    # shows as a phase jump.
    cycles = round(GROUND_TILE_M / FURROW_PITCH_M)
    wander = periodic_noise(rng, 2.6, 1, 6)
    wander = (wander / (np.abs(wander).max() or 1.0)) * 0.22  # metres
    furrow = np.cos(2 * np.pi * cycles * (y / GROUND_TILE_M + wander / GROUND_TILE_M))
    # Beds are flat on top with a narrow trench between: a cosine is too soft.
    furrow = np.sign(furrow) * np.abs(furrow) ** 0.55

    bunds = round(GROUND_TILE_M / BUND_PITCH_M)
    along = np.cos(2 * np.pi * bunds * x / GROUND_TILE_M)
    bund = np.clip((np.abs(along) - 0.88) / 0.12, 0.0, 1.0)

    mottle = normalised(periodic_noise(rng, 2.9, 1, 4))
    grit = normalised(periodic_noise(rng, 1.1, 24, 180))
    out = 0.5 + 0.30 * furrow + 0.22 * (mottle - 0.5) + 0.10 * (grit - 0.5)
    return np.clip(out + 0.28 * bund, 0.0, 1.0)


def grass(rng: np.random.Generator) -> np.ndarray:
    """Clumps about a metre across over a slower patchiness."""
    clump = normalised(periodic_noise(rng, 1.5, 16, 90), spread=2.0)
    patch = normalised(periodic_noise(rng, 2.6, 2, 8))
    # Clumps sit proud, and the gaps between them hold shadow, so the channel
    # has to reach the dark end as well as the light one.
    clump = clump**1.3
    return np.clip(0.26 + 0.62 * clump + 0.24 * (patch - 0.5), 0.0, 1.0)


def rock(rng: np.random.Generator) -> np.ndarray:
    """Angular scree over bedding planes, sharpened into facets."""
    blocks = periodic_noise(rng, 1.25, 8, 120)
    # Worley-ish facets without the cost: the absolute value of a signed noise has
    # creases where it crosses zero. Those creases are the shadowed gaps between
    # blocks, so they are the low values, not the high ones.
    facets = np.clip(np.abs(blocks) / (1.1 * (blocks.std() or 1.0)), 0.0, 1.0)
    u = np.linspace(0, 1, SIZE, endpoint=False)
    bedding = np.cos(2 * np.pi * 5 * (u[None, :] + 0.6 * u[:, None]))
    coarse = normalised(periodic_noise(rng, 2.4, 2, 7))
    out = 0.5 + 0.46 * (facets - 0.5) + 0.20 * (coarse - 0.5) + 0.08 * bedding
    return np.clip(out, 0.0, 1.0)


def fine(rng: np.random.Generator) -> np.ndarray:
    """The common grain: near-white noise, kept subtle."""
    return normalised(periodic_noise(rng, 0.8, 60, 230), spread=4.5)


def build(seed: int) -> np.ndarray:
    x, y = grid()
    rgba = np.stack(
        [
            cropland(np.random.default_rng(seed + 1), x, y),
            grass(np.random.default_rng(seed + 2)),
            rock(np.random.default_rng(seed + 3)),
            fine(np.random.default_rng(seed + 4)),
        ],
        axis=-1,
    )
    return np.rint(rgba * 255.0).astype(np.uint8)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--seed", type=int, default=20261207)
    ap.add_argument("--out", type=Path, default=OUT)
    args = ap.parse_args()

    rgba = build(args.seed)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    arr = np.moveaxis(rgba, -1, 0)
    with rasterio.open(
        args.out,
        "w",
        driver="PNG",
        width=SIZE,
        height=SIZE,
        count=4,
        dtype="uint8",
        ZLEVEL=9,
    ) as dst:
        dst.write(arr)
    kb = args.out.stat().st_size / 1024
    print(f"{args.out}: {SIZE}x{SIZE} RGBA, {GROUND_TILE_M:g} m tile, {kb:.0f} KB")
    for i, name in enumerate(("cropland", "grass", "rock", "fine")):
        ch = rgba[..., i]
        print(f"  {name:9s} mean {ch.mean() / 255:.3f}  std {ch.std() / 255:.3f}")


if __name__ == "__main__":
    main()
