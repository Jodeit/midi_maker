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


def make_midi(url: str, workdir: Path, log=print, progress=lambda s: None, arrange=None, trim=True, info=None) -> Path:
    """arrange: "cover" (AMT-APC piano cover, the default) or "transcribe" (Transkun).
    trim: cut a music video's lead-in (talking, sound effects, silence) before the music starts.
    info, if given, gets "trimmed": the seconds cut from the start of the video."""
    info = {} if info is None else info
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
    info["trimmed"] = 0.0
    if trim:
        try:
            cut = music_start(stems)
            if cut > 0:
                log(f"trimming {cut:.2f} s of lead-in")
                trim_start(stems, wav, cut)
                info["trimmed"] = round(cut, 3)
        except Exception as e:  # nice to have: keep the whole video
            log(f"lead-in trim skipped: {e}")
    mix, sr = None, None
    for name in KEEP_STEMS:
        x, sr = sf.read(stems / f"{name}.wav")
        mix = x if mix is None else mix + x
    novocals = workdir / "novocals.wav"
    sf.write(novocals, mix, sr)
    progress("Saving the parts for the mixer")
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
    if info["trimmed"]:
        # the player reads this to line up chord sheets timed to the full video (docs/player/import-midi.js)
        out.text_events.append(pretty_midi.Text(f"midi_maker:trimmed={info['trimmed']}", 0.0))
    rh = pretty_midi.Instrument(0, name="Right Hand")
    lh = pretty_midi.Instrument(0, name="Left Hand")
    right, left = split_hands(notes)
    rh.notes = sorted(right, key=lambda n: n.start)
    lh.notes = sorted(left, key=lambda n: n.start)
    out.instruments += [rh, lh]
    result = workdir / "output.mid"
    out.write(str(result))
    return result


def music_start(stems: Path, hop=0.1, need=4.0, min_cut=2.0) -> float:
    """Seconds of lead-in to cut: where the band (drums, bass, guitar, piano, other; not vocals, so a skit's talking
    doesn't count) first plays steadily, i.e. at least 70% of the next `need` seconds sit above -30 dB of the song's
    loud level. A little before that, on a quiet spot. 0 when the music starts within `min_cut` s."""
    x, sr = None, None
    for p in ["drums", "bass", "guitar", "piano", "other"]:
        y, sr = sf.read(stems / f"{p}.wav", always_2d=True)
        y = y.mean(axis=1)
        x = y if x is None else x + y
    n = int(sr * hop)
    frames = len(x) // n
    if frames < 10:
        return 0.0
    rms = np.sqrt(np.mean(x[: frames * n].reshape(frames, n) ** 2, axis=1) + 1e-12)
    db = 20 * np.log10(rms / (np.percentile(rms, 90) + 1e-12))
    on = (db > -30).astype(float)
    w = int(need / hop)
    if frames <= w:
        return 0.0
    steady = np.convolve(on, np.ones(w) / w, mode="valid")  # steady[i] = share of frames i..i+w that sound
    hits = np.nonzero(steady >= 0.7)[0]
    if not len(hits):
        return 0.0
    i = int(hits[0])
    while i < frames and not on[i]:  # first sounding frame of that stretch
        i += 1
    start = i * hop
    if start < min_cut:
        return 0.0
    # back off half a second, then to the quietest frame in the 1.5 s before, so no attack is clipped
    lo = max(0, i - int(2.0 / hop))
    hi = max(lo + 1, i - int(0.5 / hop))
    seg = rms[lo:hi]
    j = hi - 1 - int(np.argmin(seg[::-1]))  # the latest of the quietest frames
    return max(0.0, j * hop)


def trim_start(stems: Path, original: Path, cut: float):
    """Cut the first `cut` seconds from every stem and the original recording, in place (short fade-in)."""
    for f in [*stems.glob("*.wav"), original]:
        x, sr = sf.read(f, always_2d=True)
        k = int(cut * sr)
        y = x[k:].copy()
        fade = min(len(y), int(0.05 * sr))
        y[:fade] *= np.linspace(0, 1, fade)[:, None]
        sf.write(f, y, sr)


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
