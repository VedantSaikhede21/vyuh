"""Tree placement (realism plan R4).

Chooses where every tree stands on a preset and which species it is, and writes
``vegetation.bin``. Called by ``build_display.py --trees``.

Display only. The sim's line of sight reads the heightmap and the building
footprints and never a tree (``packages/sim-core/src/world.ts``), so density and
species here cannot change a detection, a track or a score.

Each tree is one 6-byte record::

    x, z   uint16   position over the preset, 0 = west / south edge
    kind   uint8    index into the species list of species.json
    scale  uint8    0..255 across that species' height range, low to high

The niches a tree can stand in are named in ``scripts/trees/species.mjs``, which
writes ``species.json``; every species declares a weight per preset and niche.
Adding a species there is enough — nothing here lists species by name.

Niches built from data we already hold:

``forest``    closed canopy: high tree cover, walkable slope, below the treeline
``treeline``  the thinning band above it, up to where trees stop
``valley``    flat ground low in the mountains, where villages and orchards are
``fieldEdge`` the boundary between two worked fields — the line of poplars that
              defines a Punjab view from the air
``waterway``  the bank of a canal or stream, from the water channel of cover.png
``village``   scattered around houses, but not on them
``street``    the same, at town spacing

``roadside`` is declared by the species file but not placed: the presets carry no
road geometry (OSM buildings only). Those weights are simply unused until a road
layer exists.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import numpy as np

#: Bump when the record layout or the meaning of a field changes.
VEGETATION_VERSION = 2

TREE_RECORD = np.dtype([("x", "<u2"), ("z", "<u2"), ("kind", "u1"), ("scale", "u1")])

#: No preset may ship more than this many trees; the densest niches are thinned
#: first. The renderer instances them and culls per instance against a BVH, so
#: the cost is per *visible* tree, but the file and its decode are not free.
#: Raised from 180,000 in realism R4b, where the cap, not the spacing, was what
#: made J&K's forests read as scattered trees (measured: see decision 206).
TREE_CAP = 300_000

#: Slope beyond which trees do not hold (rise over run); about 38 degrees.
MAX_SLOPE = 0.78

# --- J&K elevation bands, in metres above sea level ------------------------
# The committed JK_MOUNTAIN preset runs from about 2,430 m on the valley floor
# to 5,315 m on the peaks, so the whole map sits above the deodar belt's lower
# edge. Bands are representative (docs/realism-sources.md).
VALLEY_MAX_M = 2_850.0
FOREST_MAX_M = 3_100.0
TREELINE_MAX_M = 3_650.0
#: Flat enough to be valley floor rather than hillside. The floor of this preset
#: is a river valley, not a plain, so this is generous on purpose.
VALLEY_MAX_SLOPE = 0.30
#: Tree-class fraction needed for closed forest, and for the thinning band above
#: it. Alpine grass reads green in the land cover, so the tree channel, not
#: greenness, decides where a forest is.
FOREST_MIN_TREE = 0.22
TREELINE_MIN_TREE = 0.10

#: Metres between trees, per niche. Rows are tighter than open forest.
#:
#: `forest` at 5.5 m is about 33,000 stems a square kilometre, the low end of a
#: natural Himalayan fir and deodar stand (30,000 to 60,000). The first pass used
#: 9 m, which is 12,000 and reads on screen as scattered trees on a green slope
#: rather than as forest; the renderer has the headroom (realism R4b).
SPACING_M = {
    "forest": 5.5,
    "treeline": 11.0,
    "valley": 15.0,
    "fieldEdge": 5.0,
    "waterway": 5.5,
    "village": 12.0,
    "street": 16.0,
}

#: Share of candidate positions kept, per niche. Rows of planted trees have gaps
#: where a gate or a culvert is; a forest does not.
KEEP = {
    "forest": 1.0,
    "treeline": 0.55,
    "valley": 0.5,
    "fieldEdge": 0.45,
    "waterway": 0.6,
    "village": 0.35,
    "street": 0.4,
}

#: How far from a building wall a yard tree may stand, in metres.
VILLAGE_NEAR_M = 26.0


def load_species(path: Path) -> list[dict[str, Any]]:
    """Species list in `kind` order, as scripts/trees/build.mjs wrote it."""
    data = json.loads(path.read_text(encoding="utf-8"))
    return list(data["species"])


def _cell(frac: np.ndarray | float, cells: int) -> np.ndarray:
    """Fraction in [0, 1] to a grid index, clamped. A coordinate exactly on the
    north or east edge would otherwise index one past the end."""
    return np.clip((np.asarray(frac) * cells).astype(int), 0, cells - 1)


def _resample(a: np.ndarray, cells: int) -> np.ndarray:
    """Nearest-cell resample of a square grid (any trailing channels kept).

    The preset's grids do not share a resolution: the heightmap is 512, cover.png
    768 and classes.png 512, so every mask is put on the cover grid first.
    """
    if a.shape[0] == cells:
        return a
    idx = np.clip((np.arange(cells) * (a.shape[0] / cells)).astype(int), 0, a.shape[0] - 1)
    return a[np.ix_(idx, idx)]


def _slope(h_south_first: np.ndarray, step_m: float) -> np.ndarray:
    gr, gc = np.gradient(h_south_first, step_m)
    return np.hypot(gr, gc)


def _north_up(a_south_first: np.ndarray) -> np.ndarray:
    """Row 0 = north, to match cover.png and classes.png."""
    return a_south_first[::-1]


def _grow(mask: np.ndarray, cells: int) -> np.ndarray:
    """Dilate by `cells` in the four directions, without scipy."""
    out = mask.copy()
    for _ in range(max(0, cells)):
        g = out.copy()
        g[1:, :] |= out[:-1, :]
        g[:-1, :] |= out[1:, :]
        g[:, 1:] |= out[:, :-1]
        g[:, :-1] |= out[:, 1:]
        out = g
    return out


def _edges(mask: np.ndarray) -> np.ndarray:
    """Cells inside `mask` that touch a cell outside it: the boundary line."""
    inside = mask
    out = ~mask
    touch = np.zeros_like(mask)
    touch[1:, :] |= out[:-1, :]
    touch[:-1, :] |= out[1:, :]
    touch[:, 1:] |= out[:, :-1]
    touch[:, :-1] |= out[:, 1:]
    return inside & touch


def building_mask(features: Sequence[dict[str, Any]], size_m: float, cells: int) -> np.ndarray:
    """A north-up grid marking cells a building footprint touches.

    Footprint coordinates are local metres with the origin at the preset centre,
    x east and y north, as build_preset.py writes them. Marking the outline is
    enough: the only question asked of it is how far away a tree is.
    """
    mask = np.zeros((cells, cells), dtype=bool)
    half = size_m / 2.0
    for f in features:
        geom = f.get("geometry") or {}
        rings = geom.get("coordinates") or []
        for ring in rings:
            if not isinstance(ring, list):
                continue
            for point in ring:
                if not isinstance(point, (list, tuple)) or len(point) < 2:
                    continue
                u = (float(point[0]) + half) / size_m
                v = (float(point[1]) + half) / size_m
                if not (0.0 <= u < 1.0 and 0.0 <= v < 1.0):
                    continue
                mask[int(_cell(1.0 - v, cells)), int(_cell(u, cells))] = True
    return mask


def _sample(
    mask_north_up: np.ndarray,
    size_m: float,
    spacing_m: float,
    rng: np.random.Generator,
    keep: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Jittered grid over `mask`, returning east and north fractions in [0, 1)."""
    count = max(1, int(size_m / spacing_m))
    edges = (np.arange(count) + 0.5) / count
    u, v = np.meshgrid(edges, edges)
    u = np.clip(u + rng.uniform(-0.45, 0.45, u.shape) / count, 0.0, 0.9999)
    v = np.clip(v + rng.uniform(-0.45, 0.45, v.shape) / count, 0.0, 0.9999)
    n = mask_north_up.shape[0]
    hit = mask_north_up[_cell(1.0 - v, n), _cell(u, n)]
    if keep < 1.0:
        hit &= rng.random(u.shape) < keep
    return u[hit], v[hit]


def niche_masks(
    preset: str,
    heights_south_first: np.ndarray,
    origin_elev_m: float,
    size_m: float,
    cover_north_up: np.ndarray,
    classes_north_up: np.ndarray | None,
    buildings_north_up: np.ndarray | None,
) -> dict[str, np.ndarray]:
    """One boolean north-up mask per niche this preset has.

    `cover_north_up` is (H, W, 4): water, vegetation density, bare, snow.
    `classes_north_up` is (H, W, 4): tree, cropland, built-up, grass fractions.
    """
    n = heights_south_first.shape[0]
    step = size_m / (n - 1)
    elev_nu = _north_up(heights_south_first) + origin_elev_m
    slope_nu = _north_up(_slope(heights_south_first, step))

    cells = cover_north_up.shape[0]

    def at_cover(i: int) -> np.ndarray:
        return cover_north_up[..., i].astype(np.float32) / 255.0

    elev = _resample(elev_nu, cells)
    slope = _resample(slope_nu, cells)
    water = at_cover(0)
    green = at_cover(1)
    snow = at_cover(3)

    if classes_north_up is not None:
        c = _resample(classes_north_up, cells).astype(np.float32) / 255.0
        tree, crop, built = c[..., 0], c[..., 1], c[..., 2]
    else:
        tree, crop, built = green, np.zeros_like(green), np.zeros_like(green)

    dry = (water < 0.3) & (snow < 0.3)
    masks: dict[str, np.ndarray] = {}

    if preset == "JK_MOUNTAIN":
        holds = dry & (slope <= MAX_SLOPE)
        masks["valley"] = dry & (elev < VALLEY_MAX_M) & (slope <= VALLEY_MAX_SLOPE)
        masks["forest"] = (
            holds & (tree > FOREST_MIN_TREE) & (elev < FOREST_MAX_M) & ~masks["valley"]
        )
        masks["treeline"] = (
            holds & (tree > TREELINE_MIN_TREE) & (elev >= FOREST_MAX_M) & (elev < TREELINE_MAX_M)
        )
    else:
        worked = crop > 0.35
        # The line a farmer plants along: inside a field, one cell from its edge.
        masks["fieldEdge"] = dry & _edges(worked)
        masks["waterway"] = _grow(water > 0.4, 1) & ~(water > 0.4) & (slope <= MAX_SLOPE)
        if buildings_north_up is not None:
            # At least two cells, or the ring would be the dilation it subtracts
            # and come out empty: the cover grid is about 18 m a cell.
            near = max(2, round(VILLAGE_NEAR_M / (size_m / cells)))
            around = _grow(buildings_north_up, near) & ~buildings_north_up
            masks["village"] = around & dry
            masks["street"] = around & dry & (built > 0.3)
            # A street tree is not also a village tree.
            masks["village"] = masks["village"] & ~masks["street"]
    return {k: v for k, v in masks.items() if v.any()}


def place(
    preset: str,
    heights_south_first: np.ndarray,
    origin_elev_m: float,
    size_m: float,
    cover_north_up: np.ndarray,
    classes_north_up: np.ndarray | None,
    buildings: Sequence[dict[str, Any]] | None,
    species: Sequence[dict[str, Any]],
    seed: int = 1,
) -> np.ndarray:
    """Every tree on the preset as a TREE_RECORD array. The same seed, the same trees."""
    rng = np.random.default_rng(seed)
    cells = cover_north_up.shape[0]
    b_mask = building_mask(buildings, size_m, cells) if buildings else None
    masks = niche_masks(
        preset,
        heights_south_first,
        origin_elev_m,
        size_m,
        cover_north_up,
        classes_north_up,
        b_mask,
    )

    us: list[np.ndarray] = []
    vs: list[np.ndarray] = []
    kinds: list[np.ndarray] = []
    report: list[str] = []
    for niche in sorted(masks):
        # Which species may stand here, and how often.
        weights = np.array(
            [float((s.get("where", {}).get(preset) or {}).get(niche, 0.0)) for s in species],
            dtype=np.float64,
        )
        total = weights.sum()
        if total <= 0:
            continue
        u, v = _sample(masks[niche], size_m, SPACING_M[niche], rng, KEEP[niche])
        area = float(masks[niche].mean()) * 100.0
        report.append(f"{niche} {u.size} ({area:.1f}% of map)")
        if u.size == 0:
            continue
        kind = rng.choice(len(species), size=u.size, p=weights / total)
        us.append(u)
        vs.append(v)
        kinds.append(kind.astype("u1"))

    niches_placed = "; ".join(report) if report else "no niche matched"
    print(f"  niches: {niches_placed}")
    if not us:
        return np.zeros(0, dtype=TREE_RECORD)
    u = np.concatenate(us)
    v = np.concatenate(vs)
    kind = np.concatenate(kinds)

    if u.size > TREE_CAP:
        pick = rng.choice(u.size, TREE_CAP, replace=False)
        pick.sort()
        u, v, kind = u[pick], v[pick], kind[pick]

    out = np.zeros(u.size, dtype=TREE_RECORD)
    out["x"] = (u * 65535.0).astype("<u2")
    out["z"] = (v * 65535.0).astype("<u2")
    out["kind"] = kind
    out["scale"] = rng.integers(0, 256, u.size, dtype="u1")
    # Sorted by position so the file compresses and decodes in a stable order.
    order = np.lexsort((out["x"], out["z"]))
    return out[order]


def counts_by_species(trees: np.ndarray, species: Sequence[dict[str, Any]]) -> str:
    """One line naming how many of each species were placed, for the build log."""
    if trees.size == 0:
        return "no trees"
    bins = np.bincount(trees["kind"], minlength=len(species))
    parts = [f"{s['id']} {int(n)}" for s, n in zip(species, bins, strict=True) if n]
    return ", ".join(parts)


def write_vegetation_bin(path: Path, trees: np.ndarray) -> None:
    path.write_bytes(trees.astype(TREE_RECORD).tobytes())
