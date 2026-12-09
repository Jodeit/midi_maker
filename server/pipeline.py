"""YouTube URL -> two-hand MIDI.

yt-dlp -> Demucs (parts for the mixer) -> AMT-APC level1 piano cover of the whole song -> split by hand.
arrange="transcribe" (per job, or MIDI_ARRANGE=transcribe for the server) transcribes the band without vocals and
drums with Transkun V2 Aug instead, as songs were made before; AMT-APC failing falls back to that too.
"""
import os, subprocess, sys, shutil
from pathlib import Path

import numpy as np
import pretty_midi
import soundfile as sf

import apc, models
from hands import split_hands

KEEP_STEMS = ["piano", "other", "guitar", "bass"]  # everything but vocals/drums
# Backing tracks the practice player can play along with the notes (see docs/player/backing.js)
BACKING = {"vocals": ["vocals"], "band": ["drums", "bass", "other", "vocals", "guitar"]}
# ...and each separated part on its own, for the player's mixer (vocals is already above)
PARTS = ["drums", "bass", "guitar", "piano", "other"]


def run(cmd, log):
    log(" ".join(map(str, cmd)))
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode:
        raise RuntimeError((p.stderr or p.stdout)[-600:])


ARRANGE = ("cover", "transcribe")


def make_midi(url: str, workdir: Path, log=print, progress=lambda s: None, arrange=None) -> Path:
    workdir.mkdir(parents=True, exist_ok=True)
    bindir = Path(sys.executable).parent

    progress("Downloading audio")
    # run.sh starts the venv's python without activating the venv, so find yt-dlp next to it
    ytdlp = bindir / "yt-dlp"
    cmd = [str(ytdlp) if ytdlp.exists() else "yt-dlp", "--no-playlist", "-x", "--audio-format", "wav",
           "-o", str(workdir / "audio.%(ext)s")]
    cookies = os.environ.get("YTDLP_COOKIES")  # optional: Netscape cookies.txt contents (hosted setups)
    if cookies:
        cf = workdir / "cookies.txt"
        cf.write_text(cookies)
        cmd += ["--cookies", str(cf)]
    run(cmd + [url], log)
    wav = workdir / "audio.wav"

    progress("Splitting the song into parts")
    run([sys.executable, "-m", "demucs", "-n", "htdemucs_6s", "-o", str(workdir / "stems"), str(wav)], log)
    stems = workdir / "stems" / "htdemucs_6s" / "audio"
    mix, sr = None, None
    for name in KEEP_STEMS:
        x, sr = sf.read(stems / f"{name}.wav")
        mix = x if mix is None else mix + x
    novocals = workdir / "novocals.wav"
    sf.write(novocals, mix, sr)
    progress("Saving the parts")
    try:
        save_backing(stems, wav, workdir, log)
    except Exception as e:  # nice to have: the MIDI doesn't depend on it
        log(f"backing tracks skipped: {e}")
    shutil.rmtree(workdir / "stems", ignore_errors=True)

    raw = workdir / "raw.mid"
    engine = arrange if arrange in ARRANGE else os.environ.get("MIDI_ARRANGE", "cover")
    if engine == "cover":
        progress("Arranging for piano")
        try:
            apc.cover(wav, raw, os.environ.get("APC_STYLE", "level1"), device(), log)
        except Exception as e:  # keep making songs if AMT-APC can't be fetched or run
            log(f"AMT-APC failed, transcribing with Transkun instead: {e}")
            engine = "transcribe"
    if engine != "cover":
        progress("Transcribing piano")
        weight, conf = models.ensure(log)
        run([str(bindir / "transkun"), str(novocals), str(raw), "--weight", str(weight),
             "--conf", str(conf), "--device", device()], log)

    progress("Splitting hands")
    src = pretty_midi.PrettyMIDI(str(raw))
    notes = sorted((n for i in src.instruments for n in i.notes), key=lambda n: n.start)
    beats = track_beats(novocals, log)
    out = pretty_midi.PrettyMIDI(initial_tempo=estimate_tempo(novocals) if beats is None else 120.0)
    if beats is not None:
        set_beat_grid(out, beats)  # bar and beat lines in the player follow the recording
    rh = pretty_midi.Instrument(0, name="Right Hand")
    lh = pretty_midi.Instrument(0, name="Left Hand")
    right, left = split_hands(notes)
    rh.notes = sorted(right, key=lambda n: n.start)
    lh.notes = sorted(left, key=lambda n: n.start)
    out.instruments += [rh, lh]
    result = workdir / "output.mid"
    out.write(str(result))
    return result


def save_backing(stems: Path, original: Path, workdir: Path, log=print):
    """vocals.m4a, band.m4a (no piano) and song.m4a next to the MIDI (AAC 128k), and each other separated
    part (drums, bass, guitar, piano, other) as <part>.m4a at 96k for the mixer."""
    def aac(src, name, rate="128k"):
        run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-c:a", "aac", "-b:a", rate,
             str(workdir / f"{name}.m4a")], log)
    for name, parts in BACKING.items():
        mix, sr = None, None
        for p in parts:
            x, sr = sf.read(stems / f"{p}.wav")
            mix = x if mix is None else mix + x
        tmp = workdir / f"{name}.wav"
        sf.write(tmp, np.clip(mix, -1, 1), sr)
        aac(tmp, name)
        tmp.unlink(missing_ok=True)
    aac(original, "song")
    for p in PARTS:
        aac(stems / f"{p}.wav", p, "96k")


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


def track_beats(path: Path, log=print):
    """Beat times (s) of the recording, or None. librosa's beat tracker at the song's own tempo (only an obviously
    doubled or halved count is corrected). Only bar/beat lines, the metronome and the chord part's rhythm use it:
    the notes keep their real times, so playback speed never changes."""
    try:
        import librosa
        y, sr = librosa.load(str(path), sr=22050)
        tempo, frames = librosa.beat.beat_track(y=y, sr=sr, units="frames")
        beats = librosa.frames_to_time(frames, sr=sr)
        if len(beats) < 8:
            return None
        ibi = float(np.median(np.diff(beats)))
        if ibi < 60 / 200:  # only a clearly doubled count (over 200 bpm): keep every other beat
            beats = beats[::2]
        elif ibi > 60 / 50:  # half time (under 50 bpm): add the beats in between
            mids = (beats[:-1] + beats[1:]) / 2
            beats = np.sort(np.concatenate([beats, mids]))
        log(f"beats: {len(beats)}, about {60 / float(np.median(np.diff(beats))):.0f} bpm")
        return [float(b) for b in beats]
    except Exception as e:
        log(f"beat tracking skipped: {e}")
        return None


def set_beat_grid(pm: "pretty_midi.PrettyMIDI", beats, resolution=None):
    """A tempo map with one quarter note per detected beat, so MIDI beats and bars land on the recording's beats.
    Before the first beat there is one stretched beat from 0 s. Uses pretty_midi's tick table (_tick_scales),
    which write() turns into tempo events."""
    res = resolution or pm.resolution
    pts = [0.0] + [b for b in beats if b > 0.05]
    scales = []
    for i in range(len(pts) - 1):
        scales.append((i * res, (pts[i + 1] - pts[i]) / res))
    last = scales[-1][1] if scales else 0.5 / res
    scales.append(((len(pts) - 1) * res, last))
    pm._tick_scales = scales
    pm._update_tick_to_time(len(pts) * res + 10 * res)
