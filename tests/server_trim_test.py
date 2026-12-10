"""Lead-in trim (server/pipeline.py music_start / trim_start) on synthetic stems. Needs numpy, soundfile, pretty_midi.
Run: python -I tests/server_trim_test.py"""
import sys, types, tempfile, importlib.util
from pathlib import Path
import numpy as np, soundfile as sf

root = Path(__file__).resolve().parent.parent
sys.modules.setdefault("models", types.ModuleType("models")); sys.modules.setdefault("apc", types.ModuleType("apc"))
h = types.ModuleType("hands"); h.split_hands = None; sys.modules.setdefault("hands", h)
spec = importlib.util.spec_from_file_location("pipeline", root / "server" / "pipeline.py")
pl = importlib.util.module_from_spec(spec); spec.loader.exec_module(pl)

SR = 8000


def make(tmp, lead, sfx=False):
    d = Path(tmp) / f"stems{lead}{sfx}"; d.mkdir()
    t = np.arange(40 * SR) / SR; rng = np.random.default_rng(0)
    band = np.where(t >= lead, 0.3 * np.sin(2 * np.pi * 110 * t) + 0.1 * rng.standard_normal(len(t)), 0.0)
    if sfx:  # short bursts during the lead-in
        band += np.where((t < lead) & ((t % 5) < 0.4), 0.2 * rng.standard_normal(len(t)), 0)
    talk = np.where(t < lead, 0.3 * np.sin(2 * np.pi * 200 * t), 0.0)  # vocals stem: talking
    for p in ["drums", "bass", "guitar", "piano", "other"]:
        sf.write(d / f"{p}.wav", np.c_[band / 5, band / 5], SR)
    sf.write(d / "vocals.wav", np.c_[talk, talk], SR)
    orig = Path(tmp) / f"audio{lead}{sfx}.wav"
    sf.write(orig, np.c_[band + talk, band + talk], SR)
    return d, orig


with tempfile.TemporaryDirectory() as tmp:
    assert pl.music_start(make(tmp, 0)[0]) == 0.0, "music from the start: no cut"
    assert pl.music_start(make(tmp, 1.5)[0]) == 0.0, "under 2 s: no cut"
    d, orig = make(tmp, 20)
    cut = pl.music_start(d)
    assert 19.0 <= cut < 20.0, cut  # talking skit, cut just before the band
    pl.trim_start(d, orig, cut)
    assert abs(sf.info(orig).duration - (40 - cut)) < 0.01
    assert abs(sf.info(d / "bass.wav").duration - (40 - cut)) < 0.01
    cut = pl.music_start(make(tmp, 12, sfx=True)[0])
    assert 11.0 <= cut < 12.0, cut  # sound-effect bursts don't count as the music
print("server trim ok")


def song(seconds, seed):
    """A band part that changes chord every 2 s (so its pitch content varies along the song)."""
    rng = np.random.default_rng(seed)
    t = np.arange(int(seconds * SR)) / SR
    y = np.zeros_like(t)
    for k in range(int(np.ceil(seconds / 2))):
        root = 110 * 2 ** (rng.integers(0, 12) / 12)
        sl = slice(int(k * 2 * SR), int((k + 1) * 2 * SR))
        for r in (1, 1.26, 1.5, 2):
            y[sl] += 0.08 * np.sin(2 * np.pi * root * r * t[sl])
    return y + 0.005 * rng.standard_normal(len(t))


def stems_of(tmp, name, band):
    d = Path(tmp) / name; d.mkdir()
    for p in ["drums", "bass", "guitar", "piano", "other"]:
        sf.write(d / f"{p}.wav", np.c_[band / 5, band / 5], SR)
    sf.write(d / "vocals.wav", np.zeros((len(band), 2)), SR)
    return d


with tempfile.TemporaryDirectory() as tmp:
    body = song(120, 1)
    gap = np.zeros(int(2.5 * SR))
    # a 20 s teaser of the ending, a break, then the song from the top
    teased = np.r_[body[-20 * SR:], gap, body]
    cut = pl.music_start(stems_of(tmp, "teaser", teased), log=lambda *a: None)
    assert 21.0 <= cut < 22.5, cut
    # the same with a talking skit between the teaser and the song (vocals only: the band is quiet)
    teased = np.r_[body[-20 * SR:], np.zeros(10 * SR), body]
    cut = pl.music_start(stems_of(tmp, "teaser_skit", teased), log=lambda *a: None)
    assert 28.5 <= cut < 30.0, cut
    # an intro that never comes back, then a break: not a teaser, nothing cut
    other = song(15, 7)
    cut = pl.music_start(stems_of(tmp, "intro", np.r_[other, gap, body]), log=lambda *a: None)
    assert cut == 0.0, cut
    # a song with a break in it but no teaser: nothing cut
    cut = pl.music_start(stems_of(tmp, "break", np.r_[body[:30 * SR], gap, body[30 * SR:]]), log=lambda *a: None)
    assert cut == 0.0, cut
    # a stop after the first 30 s, which come back in the middle of the song: a real break, nothing cut
    rep = np.r_[body[:30 * SR], gap, body[30 * SR:60 * SR], body[:30 * SR], body[60 * SR:]]
    cut = pl.music_start(stems_of(tmp, "chorus", rep), log=lambda *a: None)
    assert cut == 0.0, cut
print("teaser skip ok")
