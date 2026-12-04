"""Fix one section of a song: re-run the models on just that stretch of audio and offer
several replacements to pick from.

The server keeps each song's original audio (songs/<id>/audio.flac) after making its MIDI,
so a fix needs no new download. For a section [a, b) we cut the audio with a little context
on both sides, run the models on that clip, shift the notes back to song time and keep the
ones that start inside the section. The player swaps them in for the notes it had there.

Candidates:
  - re-transcriptions with Transkun, from the band minus vocals/drums and from the piano stem
  - a few Pop2Piano covers in different styles (another take, not a small correction)
  - clean-ups of the notes the player has now: drop stray notes, snap to the beat,
    thin out big chords, redo the hand split for the section
"""
import json, random, shutil, subprocess, sys, tempfile, time
from pathlib import Path

import numpy as np
import pretty_midi
import soundfile as sf

CONTEXT = 2.0          # seconds of audio kept on each side of the section
MAX_SECTION = 45.0     # longest section one request may fix
STRAY_LEN, STRAY_VEL = 0.07, 0.25   # notes shorter than this (s) AND quieter than this (0..1) are strays
GRID = 4               # snap to quarter-beat steps (sixteenths in 4/4)
CHORD_WINDOW = 0.05    # onsets this close count as one chord
MAX_CHORD = {"R": 3, "L": 2}
KEEP_SONGS = 30        # oldest songs are pruned past this


# ---------- the song store ----------

def song_dir(root: Path, sid: str) -> Path:
    return root / sid


def keep_song(root: Path, sid: str, wav: Path, info: dict):
    """Save a song's original audio and settings so sections can be fixed later."""
    d = song_dir(root, sid)
    d.mkdir(parents=True, exist_ok=True)
    x, sr = sf.read(str(wav), always_2d=True)
    sf.write(str(d / "audio.flac"), x, sr)
    (d / "meta.json").write_text(json.dumps({**info, "sr": sr, "created": time.time()}))
    prune(root)


def prune(root: Path, keep=KEEP_SONGS):
    songs = sorted((p for p in root.iterdir() if (p / "meta.json").exists()),
                   key=lambda p: p.stat().st_mtime, reverse=True)
    for p in songs[keep:]:
        shutil.rmtree(p, ignore_errors=True)


def load_meta(root: Path, sid: str) -> dict:
    return json.loads((song_dir(root, sid) / "meta.json").read_text())


def beats(root: Path, sid: str) -> list:
    """Beat times of the whole song (librosa), computed once and cached."""
    d = song_dir(root, sid)
    cache = d / "beats.json"
    if cache.exists():
        return json.loads(cache.read_text())
    import librosa
    y, sr = librosa.load(str(d / "audio.flac"), sr=22050, mono=True)
    _, frames = librosa.beat.beat_track(y=y, sr=sr)
    bt = [round(float(t), 4) for t in librosa.frames_to_time(frames, sr=sr)]
    cache.write_text(json.dumps(bt))
    return bt


def clip(root: Path, sid: str, start: float, end: float, out: Path, mono_sr=None) -> float:
    """Write audio [start, end) of a song to out; returns the clip's real start time."""
    path = song_dir(root, sid) / "audio.flac"
    info = sf.info(str(path))
    s0 = max(0, int(start * info.samplerate))
    s1 = min(info.frames, int(end * info.samplerate))
    x, sr = sf.read(str(path), start=s0, stop=max(s1, s0 + 1), always_2d=True)
    if mono_sr:
        import librosa
        x = librosa.resample(x.mean(axis=1), orig_sr=sr, target_sr=mono_sr)
        sr = mono_sr
    sf.write(str(out), x, sr)
    return s0 / info.samplerate


# ---------- note helpers (notes are dicts: p pitch, t start s, d length s, v 0..1, hand R/L) ----------

def to_dict(n: pretty_midi.Note, hand: str, offset=0.0) -> dict:
    start, end = float(n.start), float(n.end)  # models can hand back numpy floats
    return {"p": int(n.pitch), "t": round(start + offset, 4), "d": round(max(0.03, end - start), 4),
            "v": round(int(n.velocity) / 127, 3), "hand": hand}


def to_pm(d: dict) -> pretty_midi.Note:
    return pretty_midi.Note(velocity=max(1, min(127, round(d["v"] * 127))), pitch=d["p"],
                            start=d["t"], end=d["t"] + d["d"])


def inside(notes, a, b):
    return [n for n in notes if a - 1e-6 <= n["t"] < b - 1e-6]


def same(x, y):
    key = lambda ns: sorted((n["p"], round(n["t"], 2), n["hand"]) for n in ns)
    return key(x) == key(y)


def snap_range(bt, a, b):
    """Move the section's ends to the nearest beats (when a beat is within half a beat)."""
    if len(bt) < 2:
        return a, b
    step = float(np.median(np.diff(bt)))
    near = lambda t: min(bt, key=lambda x: abs(x - t))
    na, nb = near(a), near(b)
    a = na if abs(na - a) <= step / 2 else a
    b = nb if abs(nb - b) <= step / 2 and nb > a else b
    return round(a, 4), round(b, 4)


# ---------- clean-ups of what the player has now ----------

def drop_strays(notes):
    return [n for n in notes if not (n["d"] < STRAY_LEN and n["v"] < STRAY_VEL)]


def snap_to_beat(notes, bt):
    """Move onsets (and ends) onto a quarter-beat grid that follows the song's real beats."""
    if len(bt) < 2:
        return notes
    grid = []
    for x, y in zip(bt, bt[1:]):
        grid += [x + (y - x) * i / GRID for i in range(GRID)]
    grid.append(bt[-1])
    g = np.array(grid)
    step = float(np.median(np.diff(g)))
    q = lambda t: float(g[np.abs(g - t).argmin()]) if g[0] - step <= t <= g[-1] + step else t
    out = []
    for n in notes:
        t = q(n["t"])
        e = max(q(n["t"] + n["d"]), t + step)
        out.append({**n, "t": round(t, 4), "d": round(e - t, 4)})
    # two notes of one pitch landing on the same step: keep the longer
    best = {}
    for n in out:
        k = (n["p"], n["t"])
        if k not in best or n["d"] > best[k]["d"]:
            best[k] = n
    return sorted(best.values(), key=lambda n: (n["t"], n["p"]))


def thin_chords(notes):
    """Keep at most 3 notes per right-hand chord and 2 per left-hand chord (outer notes first)."""
    out = []
    for hand in ("R", "L"):
        hs = sorted((n for n in notes if n["hand"] == hand), key=lambda n: n["t"])
        i = 0
        while i < len(hs):
            j = i
            while j + 1 < len(hs) and hs[j + 1]["t"] - hs[i]["t"] <= CHORD_WINDOW:
                j += 1
            chord = sorted({n["p"]: n for n in hs[i:j + 1]}.values(), key=lambda n: n["p"])  # drop doubled pitches
            k = MAX_CHORD[hand]
            if len(chord) > k:
                # left hand keeps its bass and top; right hand keeps melody (top), bass, and the middle note
                keep = [chord[0], chord[-1]] + ([chord[len(chord) // 2]] if k == 3 else [])
                chord = sorted(keep, key=lambda n: n["p"])
            out += chord
            i = j + 1
    return sorted(out, key=lambda n: (n["t"], n["p"]))


def resplit(notes, tempo, how):
    from pipeline import split
    pm = [to_pm(n) for n in notes]
    r, l = split(pm, tempo, how, log=lambda *_: None)
    return sorted([to_dict(n, "R") for n in r] + [to_dict(n, "L") for n in l], key=lambda n: (n["t"], n["p"]))


# ---------- model re-runs ----------

def stems_for(clip_wav: Path, work: Path, log) -> dict:
    """Demucs on the clip -> {'mix': band minus vocals/drums, 'piano': piano stem}."""
    from pipeline import KEEP_STEMS, run
    run([sys.executable, "-m", "demucs", "-n", "htdemucs_6s", "-o", str(work / "stems"), str(clip_wav)], log)
    d = work / "stems" / "htdemucs_6s" / clip_wav.stem
    out = {}
    mix, sr = None, None
    for name in KEEP_STEMS:
        x, sr = sf.read(str(d / f"{name}.wav"))
        mix = x if mix is None else mix + x
        if name == "piano":
            out["piano"] = d / "piano.wav"
    sf.write(str(work / "mix.wav"), mix, sr)
    out["mix"] = work / "mix.wav"
    return out


def transkun_notes(wav: Path, work: Path, log):
    from pipeline import transcribe
    sub = work / wav.stem
    sub.mkdir(exist_ok=True)
    return transcribe(wav, sub, log)


def fix(root: Path, sid: str, a: float, b: float, current: list, log=print,
        styles=3, progress=lambda s: None) -> dict:
    """Candidates that could replace the notes starting in [a, b) of a song."""
    meta = load_meta(root, sid)
    tempo = meta.get("tempo", 120.0)
    bt = beats(root, sid)
    a, b = snap_range(bt, max(0.0, a), b)
    if b - a > MAX_SECTION:
        raise ValueError(f"Pick a section shorter than {int(MAX_SECTION)} seconds")
    now = inside(current, a, b)
    sec_bt = [t for t in bt if a - 1 <= t <= b + 1]
    cands = []

    def add(kind, label, notes, note=""):
        notes = inside(notes, a, b)
        if notes and not same(notes, now) and not any(same(notes, c["notes"]) for c in cands):
            cands.append({"kind": kind, "label": label, "note": note, "notes": notes})

    # clean-ups first: instant, and usually what a small mistake needs
    if now:
        add("cleanup", "Drop stray notes", drop_strays(now), "Removes very short, quiet notes")
        add("cleanup", "Snap to the beat", snap_to_beat(now, sec_bt), "Moves notes onto the nearest sixteenth")
        add("cleanup", "Thinner chords", thin_chords(now), "At most 3 notes per chord in the right hand, 2 in the left")
        for how, label in (("ml", "Redo hands (learned)"), ("beam", "Redo hands (by position)")):
            try:
                add("hands", label, resplit(now, tempo, how), "Same notes, new left/right split")
            except Exception as e:
                log(f"hand split {how} failed: {e}")

    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        wav = work / "clip.wav"
        off = clip(root, sid, a - CONTEXT, b + CONTEXT, wav)

        def from_model(notes):
            from pipeline import split
            r, l = split(notes, tempo, "ml", log)
            return [to_dict(n, "R", off) for n in r] + [to_dict(n, "L", off) for n in l]

        try:
            progress("Separating instruments")
            stems = stems_for(wav, work, log)
            for key, label, note in (("mix", "Re-transcribe: band", "Everything but vocals and drums"),
                                     ("piano", "Re-transcribe: piano only", "Only the piano Demucs hears")):
                progress(label)
                try:
                    add("transcribe", label, from_model(transkun_notes(stems[key], work, log)), note)
                except Exception as e:
                    log(f"transkun {key} failed: {e}")
        except Exception as e:
            log(f"demucs failed: {e}")

        try:
            from cover import COMPOSERS, cover_notes
            pool = [c for c in COMPOSERS if c != meta.get("composer")]
            for c in random.sample(pool, min(styles, len(pool))):
                n = int(c.replace("composer", ""))
                progress(f"Cover style {n}")
                add("cover", f"Cover style {n}", from_model(cover_notes(wav, composer=c, log=log)),
                    "A fresh piano arrangement of this part")
        except Exception as e:
            log(f"pop2piano failed: {e}")

    return {"start": a, "end": b, "current": now, "candidates": cands}
