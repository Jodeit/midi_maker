"""Section-fix helpers that need no models: python -m pytest tests/test_sections.py (or run it directly)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "server"))
import sections as S  # noqa: E402

N = lambda p, t, d=0.4, v=0.7, hand="R": {"p": p, "t": t, "d": d, "v": v, "hand": hand}


def test_drop_strays_keeps_short_loud_and_long_quiet():
    notes = [N(60, 0, 0.03, 0.1), N(62, 1, 0.03, 0.9), N(64, 2, 0.5, 0.1)]
    assert [n["p"] for n in S.drop_strays(notes)] == [62, 64]


def test_snap_follows_real_beats_and_merges_duplicates():
    beats = [0.0, 0.5, 1.0, 1.5, 2.0]
    out = S.snap_to_beat([N(60, 0.13, 0.2), N(60, 0.11, 0.5), N(62, 0.98, 0.01)], beats)
    assert [(n["p"], n["t"]) for n in out] == [(60, 0.125), (62, 1.0)]
    assert out[0]["d"] == 0.5 and out[1]["d"] == 0.125  # longer duplicate kept; minimum one grid step


def test_thin_chords_keeps_outer_notes():
    rh = [N(p, 1.0 + i * 0.01) for i, p in enumerate([60, 64, 67, 72, 76])]
    lh = [N(p, 1.0, hand="L") for p in (36, 43, 48)]
    out = S.thin_chords(rh + lh)
    assert sorted(n["p"] for n in out if n["hand"] == "R") == [60, 67, 76]
    assert sorted(n["p"] for n in out if n["hand"] == "L") == [36, 48]


def test_snap_range_and_inside():
    beats = [0.0, 0.5, 1.0, 1.5, 2.0, 2.5]
    assert S.snap_range(beats, 0.45, 2.1) == (0.5, 2.0)
    assert S.snap_range(beats, 0.45, 0.47) == (0.5, 0.47)  # end can't snap onto the start
    assert [n["t"] for n in S.inside([N(60, 0.5), N(60, 1.99), N(60, 2.0)], 0.5, 2.0)] == [0.5, 1.99]


def test_same_ignores_order_and_tiny_timing():
    assert S.same([N(60, 1.0), N(64, 1.0)], [N(64, 1.001), N(60, 1.0)])
    assert not S.same([N(60, 1.0)], [N(60, 1.0, hand="L")])


if __name__ == "__main__":
    for k, f in list(globals().items()):
        if k.startswith("test_"):
            f()
    print("section tests passed")
