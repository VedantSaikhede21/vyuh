"""gen_ground.py: the tiling ground-detail texture (realism plan R3)."""

import numpy as np

from gen_ground import (
    FURROW_PITCH_M,
    GROUND_TILE_M,
    SIZE,
    build,
    cropland,
    fine,
    grass,
    grid,
    periodic_noise,
    rock,
)

CHANNELS = ("cropland", "grass", "rock", "fine")


def seam_step(a: np.ndarray) -> float:
    """Largest jump across the wrap, next to the largest jump just inside it.

    A tile that does not wrap shows a hard line at the join, so the step across
    the edge is far bigger than any step within the tile.
    """
    across = np.abs(a[0, :].astype(float) - a[-1, :].astype(float)).max()
    across = max(across, np.abs(a[:, 0].astype(float) - a[:, -1].astype(float)).max())
    inside = np.abs(np.diff(a.astype(float), axis=0)).max()
    inside = max(inside, np.abs(np.diff(a.astype(float), axis=1)).max())
    return across / max(inside, 1e-9)


def test_every_channel_tiles_without_a_seam() -> None:
    rgba = build(seed=1)
    for i, name in enumerate(CHANNELS):
        assert seam_step(rgba[..., i]) <= 1.05, f"{name} does not wrap"


def test_periodic_noise_wraps_exactly() -> None:
    # Filtering a periodic FFT cannot break periodicity, which is the whole
    # reason the generator shapes noise in the frequency domain.
    n = periodic_noise(np.random.default_rng(7), 2.0, 2, 40)
    assert np.allclose(n[0, :], np.roll(n, -SIZE, axis=0)[0, :])
    rolled = np.roll(n, 1, axis=0)
    assert np.allclose(rolled[0, :], n[-1, :])


def test_channels_use_their_range() -> None:
    rgba = build(seed=2)
    for i, name in enumerate(CHANNELS):
        ch = rgba[..., i] / 255.0
        assert 0.3 < ch.mean() < 0.75, f"{name} mean {ch.mean():.3f} is off centre"
        assert ch.std() > 0.08, f"{name} is too flat to see ({ch.std():.3f})"
        # These are height fields, not pictures: the darkest point is a shadowed
        # gap rather than black, so the bar is the span, not the extremes.
        assert ch.max() - ch.min() > 0.7, f"{name} spans only {ch.max() - ch.min():.2f}"


def test_furrows_run_one_way_at_the_sown_pitch() -> None:
    x, y = grid()
    crop = cropland(np.random.default_rng(3), x, y)
    # Across the furrows the field alternates; along them it barely changes.
    across = np.abs(np.diff(crop, axis=0)).mean()
    along = np.abs(np.diff(crop, axis=1)).mean()
    assert across > 3 * along, "furrows are not directional"
    # The strongest frequency down a column is the furrow count per tile.
    column = crop[:, SIZE // 3] - crop[:, SIZE // 3].mean()
    peak = int(np.argmax(np.abs(np.fft.rfft(column))[1:])) + 1
    assert peak == round(GROUND_TILE_M / FURROW_PITCH_M)


def test_grass_and_rock_are_not_directional() -> None:
    for fn in (grass, rock):
        a = fn(np.random.default_rng(4))
        across = np.abs(np.diff(a, axis=0)).mean()
        along = np.abs(np.diff(a, axis=1)).mean()
        assert 0.5 < across / along < 2.0, f"{fn.__name__} has a grain it should not"


def test_fine_is_the_highest_frequency_channel() -> None:
    rng = np.random.default_rng(5)
    x, y = grid()
    step = {
        "cropland": np.abs(np.diff(cropland(rng, x, y), axis=1)).mean(),
        "grass": np.abs(np.diff(grass(rng), axis=1)).mean(),
        "rock": np.abs(np.diff(rock(rng), axis=1)).mean(),
        "fine": np.abs(np.diff(fine(rng), axis=1)).mean(),
    }
    assert step["fine"] == max(step.values())


def test_the_same_seed_gives_the_same_texture() -> None:
    assert np.array_equal(build(seed=11), build(seed=11))
    assert not np.array_equal(build(seed=11), build(seed=12))
