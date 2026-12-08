"""Tree placement (realism plan R4)."""

import numpy as np

from place_trees import (
    TREE_RECORD,
    building_mask,
    counts_by_species,
    niche_masks,
    place,
)

CELLS = 64
SIZE_M = 2000.0

#: Species indexes used below. The order is the `kind` byte, as in species.json.
DEODAR, BIRCH, POPLAR, NEEM = 0, 1, 2, 3

#: Two species per niche so the weighting is observable, and one (neem) with no
#: weight in J&K at all.
SPECIES = [
    {"id": "deodar", "heightM": [25, 45], "where": {"JK_MOUNTAIN": {"forest": 3}}},
    {
        "id": "birch",
        "heightM": [6, 12],
        "where": {"JK_MOUNTAIN": {"treeline": 4, "forest": 1}},
    },
    {
        "id": "poplar",
        "heightM": [20, 35],
        "where": {"JK_MOUNTAIN": {"valley": 2}, "PUNJAB_PLAINS": {"fieldEdge": 3}},
    },
    {"id": "neem", "heightM": [8, 18], "where": {"PUNJAB_PLAINS": {"village": 1}}},
]


def _cover(water=0.0, green=1.0, snow=0.0, cells=CELLS):
    """(cells, cells, 4) uint8 cover grid: water, vegetation, bare, snow."""
    c = np.zeros((cells, cells, 4), dtype="uint8")
    c[..., 0] = round(water * 255)
    c[..., 1] = round(green * 255)
    c[..., 3] = round(snow * 255)
    return c


def _classes(tree=0.0, crop=0.0, built=0.0, grass=0.0, cells=CELLS):
    """(cells, cells, 4) uint8 land-cover classes: tree, cropland, built-up, grass."""
    c = np.zeros((cells, cells, 4), dtype="uint8")
    for i, v in enumerate((tree, crop, built, grass)):
        c[..., i] = round(v * 255)
    return c


def _square(x_m, z_m, side=12.0):
    """One square building footprint in local metres (x east, y north, centre origin)."""
    h = side / 2
    ring = [
        [x_m - h, z_m - h],
        [x_m + h, z_m - h],
        [x_m + h, z_m + h],
        [x_m - h, z_m + h],
        [x_m - h, z_m - h],
    ]
    return {"geometry": {"type": "Polygon", "coordinates": [ring]}, "properties": {}}


def _jk_forest(**kw):
    """A J&K preset whose whole map is closed forest: above the valley band,
    below the tree line, flat, fully tree-classed."""
    args = {
        "preset": "JK_MOUNTAIN",
        "heights_south_first": np.zeros((CELLS, CELLS)),
        "origin_elev_m": 2_900.0,
        "size_m": SIZE_M,
        "cover_north_up": _cover(),
        "classes_north_up": _classes(tree=0.9),
        "buildings": None,
        "species": SPECIES,
    }
    args.update(kw)
    return args


def _punjab_field(**kw):
    """A Punjab preset with one square worked field, so there are field edges."""
    classes = _classes()
    classes[16:48, 16:48, 1] = 255
    args = {
        "preset": "PUNJAB_PLAINS",
        "heights_south_first": np.zeros((CELLS, CELLS)),
        "origin_elev_m": 230.0,
        "size_m": SIZE_M,
        "cover_north_up": _cover(green=0.4),
        "classes_north_up": classes,
        "buildings": None,
        "species": SPECIES,
    }
    args.update(kw)
    return args


# --- determinism -----------------------------------------------------------


def test_same_seed_gives_identical_trees():
    a = place(**_jk_forest(seed=7))
    b = place(**_jk_forest(seed=7))
    assert a.size > 100
    assert a.dtype == TREE_RECORD
    assert np.array_equal(a, b)


def test_a_different_seed_gives_different_trees():
    assert not np.array_equal(place(**_jk_forest(seed=1)), place(**_jk_forest(seed=2)))


def test_records_are_sorted_by_position():
    """The file decodes in a stable order whatever the niches contributed."""
    trees = place(**_jk_forest(seed=3))
    order = np.lexsort((trees["x"], trees["z"]))
    assert np.array_equal(order, np.arange(trees.size))


# --- where trees may stand -------------------------------------------------


def test_no_trees_on_water_or_under_snow():
    for cover in (_cover(water=1.0, green=0.0), _cover(snow=1.0, green=0.0)):
        assert place(**_jk_forest(cover_north_up=cover)).size == 0


def test_no_forest_without_the_tree_class():
    """Alpine grass reads green in the cover, so greenness alone plants nothing."""
    trees = place(**_jk_forest(classes_north_up=_classes(grass=1.0)))
    assert trees.size == 0


def test_no_trees_above_the_tree_line():
    trees = place(**_jk_forest(origin_elev_m=4_000.0))
    assert trees.size == 0


def test_steep_ground_holds_no_trees():
    """A slope of about 45 degrees across the whole map, which is past MAX_SLOPE."""
    step = SIZE_M / (CELLS - 1)
    ramp = np.arange(CELLS) * step
    heights = np.broadcast_to(ramp, (CELLS, CELLS)).copy()
    assert place(**_jk_forest(heights_south_first=heights)).size == 0


# --- species choice --------------------------------------------------------


def test_species_follow_the_altitude_band():
    """The east half sits in the tree line, the west half in closed forest, so
    the species mix differs across the map."""
    heights = np.zeros((CELLS, CELLS))
    heights[:, CELLS // 2 :] = 400.0  # 2,900 + 400 m is above FOREST_MAX_M
    trees = place(**_jk_forest(heights_south_first=heights, seed=3))
    east = trees[(trees["x"] / 65535.0) > 0.55]
    west = trees[(trees["x"] / 65535.0) < 0.45]
    assert east.size > 20 and west.size > 20
    # Birch is the only tree-line species; in the forest it is one weight in four.
    assert (east["kind"] == BIRCH).all()
    assert 0.1 < (west["kind"] == BIRCH).mean() < 0.45
    assert (west["kind"] == DEODAR).mean() > 0.5


def test_a_species_with_no_weight_here_is_never_placed():
    trees = place(**_jk_forest(seed=9))
    assert trees.size > 0
    assert not (trees["kind"] == NEEM).any()
    assert not (trees["kind"] == POPLAR).any()


def test_scale_spans_the_species_height_range():
    trees = place(**_jk_forest(seed=4))
    assert trees["scale"].min() < 16
    assert trees["scale"].max() > 239


# --- planted rows and yards ------------------------------------------------


def test_field_edges_make_rows_not_a_blanket():
    trees = place(**_punjab_field(seed=5))
    assert trees.size > 100
    u = trees["x"] / 65535.0
    v = trees["z"] / 65535.0
    row = np.clip(((1.0 - v) * CELLS).astype(int), 0, CELLS - 1)
    col = np.clip((u * CELLS).astype(int), 0, CELLS - 1)
    inside = (row > 18) & (row < 45) & (col > 18) & (col < 45)
    assert inside.mean() < 0.05, "the middle of the field stays clear"
    assert (trees["kind"] == POPLAR).all()


def test_village_trees_stand_around_houses_not_on_them():
    houses = [_square(0.0, 0.0), _square(400.0, -300.0)]
    trees = place(**_punjab_field(buildings=houses, classes_north_up=_classes(), seed=4))
    assert trees.size > 0, "the yard ring must not come out empty"
    assert (trees["kind"] == NEEM).all()
    x = (trees["x"] / 65535.0) * SIZE_M - SIZE_M / 2
    z = (trees["z"] / 65535.0) * SIZE_M - SIZE_M / 2
    near = np.minimum(np.hypot(x, z), np.hypot(x - 400.0, z + 300.0))
    assert near.max() < 150.0, "every yard tree is close to a house"
    # Both houses get trees, not just the first.
    assert (np.hypot(x, z) < 150.0).any()
    assert (np.hypot(x - 400.0, z + 300.0) < 150.0).any()


def test_street_trees_need_built_up_cover():
    houses = [_square(0.0, 0.0)]
    bare = niche_masks(
        "URBAN_GENERIC",
        np.zeros((CELLS, CELLS)),
        230.0,
        SIZE_M,
        _cover(green=0.4),
        _classes(),
        building_mask(houses, SIZE_M, CELLS),
    )
    town = niche_masks(
        "URBAN_GENERIC",
        np.zeros((CELLS, CELLS)),
        230.0,
        SIZE_M,
        _cover(green=0.4),
        _classes(built=0.9),
        building_mask(houses, SIZE_M, CELLS),
    )
    assert "street" not in bare
    assert "street" in town
    # A street tree is not also counted as a village tree.
    assert not (town["street"] & town.get("village", np.zeros_like(town["street"]))).any()


# --- grids and footprints --------------------------------------------------


def test_building_mask_marks_the_footprint_only():
    mask = building_mask([_square(0.0, 0.0, 10.0)], SIZE_M, CELLS)
    assert mask.any()
    assert mask.mean() < 0.01
    assert mask[CELLS // 2, CELLS // 2], "local metres put the origin at the centre"


def test_a_tree_exactly_on_the_north_east_corner_stays_in_range():
    """The corner of the map maps to the last cell, not one past the end."""
    mask = building_mask([_square(SIZE_M / 2 - 1.0, SIZE_M / 2 - 1.0, 1.0)], SIZE_M, CELLS)
    assert mask[0, CELLS - 1]


def test_grids_of_different_resolutions_are_resampled():
    """cover.png is 768 and classes.png 512 on the real presets, so the masks
    must not depend on the two matching."""
    trees = place(
        **_jk_forest(
            cover_north_up=_cover(cells=96),
            classes_north_up=_classes(tree=0.9, cells=48),
            seed=6,
        )
    )
    assert trees.size > 100


def test_niches_are_per_preset():
    jk = niche_masks(
        "JK_MOUNTAIN",
        np.zeros((CELLS, CELLS)),
        2_900.0,
        SIZE_M,
        _cover(),
        _classes(tree=0.9),
        None,
    )
    args = _punjab_field()
    punjab = niche_masks(
        args["preset"],
        args["heights_south_first"],
        args["origin_elev_m"],
        SIZE_M,
        args["cover_north_up"],
        args["classes_north_up"],
        None,
    )
    assert set(jk) == {"forest"}
    assert set(punjab) == {"fieldEdge"}


# --- the build log ---------------------------------------------------------


def test_counts_by_species_names_what_was_placed():
    trees = place(**_jk_forest(seed=11))
    line = counts_by_species(trees, SPECIES)
    assert "deodar" in line and "birch" in line
    assert "neem" not in line
    assert counts_by_species(np.zeros(0, dtype=TREE_RECORD), SPECIES) == "no trees"
