"""YouTube URL -> two-hand MIDI.

Transcribe mode: yt-dlp -> Demucs (drop vocals/drums, or keep only the piano stem) -> Transkun V2 Aug.
Cover mode:      yt-dlp -> Pop2Piano (writes a piano arrangement from the full mix).
Then notes are split by hand, with the learned splitter by default and the beam search as fallback.
"""
import os, subprocess, sys, shutil
from pathlib import Path

import numpy as np
import pretty_midi
import soundfile as sf

import models
from hands import split_hands

KEEP_STEMS = ["piano", "other", "guitar", "bass"]  # everything but vocals/drums
MODES = ("transcribe", "cover")
SOURCES = ("mix", "piano")   # transcribe everything but vocals/drums, or only Demucs' piano stem
HANDS = ("ml", "beam")


def run(cmd, log):
    log(" ".join(map(str, cmd)))
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode:
        raise RuntimeError((p.stderr or p.stdout)[-600:])


def make_midi(url: str, workdir: Path, log=print, progress=lambda s: None,
              mode="transcribe", source="mix", hands="ml", composer="composer1",
              song_id=None) -> Path:
    mode = mode if mode in MODES else "transcribe"
    source = source if source in SOURCES else "mix"
    hands = hands if hands in HANDS else "ml"
    workdir.mkdir(parents=True, exist_ok=True)

    progress("Downloading audio")
    cmd = [tool("yt-dlp"), "--no-playlist", "-x", "--audio-format", "wav",
           "-o", str(workdir / "audio.%(ext)s")]
    cookies = os.environ.get("YTDLP_COOKIES")  # optional: Netscape cookies.txt contents (hosted setups)
    if cookies:
        cf = workdir / "cookies.txt"
        cf.write_text(cookies)
        cmd += ["--cookies", str(cf)]
    run(cmd + [url], log)
    wav = workdir / "audio.wav"

    if mode == "cover":
        progress("Arranging piano cover")
        from cover import cover_notes
        notes = cover_notes(wav, composer=composer, log=log)
        tempo_src = wav
    else:
        tempo_src = separate(wav, workdir, source, log, progress)
        progress("Transcribing piano")
        notes = transcribe(tempo_src, workdir, log)
    if not notes:
        raise RuntimeError("No notes were found in this audio")

    progress("Splitting hands")
    tempo = estimate_tempo(tempo_src)
    right, left = split(notes, tempo, hands, log)
    out = pretty_midi.PrettyMIDI(initial_tempo=tempo)
    rh = pretty_midi.Instrument(0, name="Right Hand")
    lh = pretty_midi.Instrument(0, name="Left Hand")
    rh.notes = sorted(right, key=lambda n: n.start)
    lh.notes = sorted(left, key=lambda n: n.start)
    out.instruments += [rh, lh]
    if song_id:  # lets the player ask this server to fix sections of the song later
        out.text_events.append(pretty_midi.Text(f"midimaker-song:{song_id}", 0.0))
    result = workdir / "output.mid"
    out.write(str(result))
    return result


def separate(wav: Path, workdir: Path, source: str, log, progress) -> Path:
    progress("Isolating piano" if source == "piano" else "Removing vocals")
    run([sys.executable, "-m", "demucs", "-n", "htdemucs_6s", "-o", str(workdir / "stems"), str(wav)], log)
    stems = workdir / "stems" / "htdemucs_6s" / "audio"
    mix, sr = None, None
    for name in (["piano"] if source == "piano" else KEEP_STEMS):
        x, sr = sf.read(stems / f"{name}.wav")
        mix = x if mix is None else mix + x
    novocals = workdir / "novocals.wav"
    sf.write(novocals, mix, sr)
    shutil.rmtree(workdir / "stems", ignore_errors=True)
    return novocals


def transcribe(wav: Path, workdir: Path, log) -> list:
    raw = workdir / "raw.mid"
    weight, conf = models.ensure(log)
    bindir = Path(sys.executable).parent
    run([str(bindir / "transkun"), str(wav), str(raw), "--weight", str(weight),
         "--conf", str(conf), "--device", device()], log)
    src = pretty_midi.PrettyMIDI(str(raw))
    return [n for i in src.instruments for n in i.notes]


def split(notes, tempo, hands, log):
    if hands == "ml":
        try:
            from hands_ml import split_hands_ml
            return split_hands_ml(notes, tempo, log)
        except Exception as e:  # missing package/weights: keep working with the heuristic
            log(f"Learned hand splitter unavailable ({e}); using beam search")
    return split_hands(notes)


def tool(name: str) -> str:
    """Prefer the copy installed next to this Python (a venv's bin isn't always on PATH)."""
    local = Path(sys.executable).parent / name
    return str(local) if local.exists() else (shutil.which(name) or name)


def device() -> str:
    try:
        import torch
        if torch.cuda.is_available():
            return "cuda"
    except Exception:
        pass
    return "cpu"


def estimate_tempo(path: Path) -> float:
    try:
        import librosa
        y, sr = librosa.load(str(path), sr=22050)
        t = float(np.atleast_1d(librosa.beat.beat_track(y=y, sr=sr)[0])[0])
        while t > 140: t /= 2
        while t < 60: t *= 2
        return round(t, 1)
    except Exception:
        return 90.0
