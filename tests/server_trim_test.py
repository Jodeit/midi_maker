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
