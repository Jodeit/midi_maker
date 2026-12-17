"""Sung words with times, from a vocal track: speech recognition (faster-whisper) with word timestamps.

The player matches a chord sheet's lyrics to these words, so each line lights up when it is sung.
Results are cached by the audio's hash; the model loads on first use (env WHISPER_MODEL, default "small").
"""
import hashlib
import json
import os
import subprocess
import tempfile
import threading
from pathlib import Path

_model = None
_LOCK = threading.Lock()
KEEP_WORDS = int(os.environ.get("MIDI_MAKER_KEEP_WORDS", 200))


def _load():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel  # pip install faster-whisper
        _model = WhisperModel(os.environ.get("WHISPER_MODEL", "small"), device="cpu", compute_type="int8")
    return _model


def _prune_cache(cache_dir: Path, keep: int = KEEP_WORDS):
    try:
        files = sorted(cache_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        for p in files[keep:]:
            p.unlink(missing_ok=True)
    except OSError:
        pass


def words(audio: bytes, cache_dir: Path, lang: str | None = None) -> list[dict]:
    """[{w, t, end, p}] for an audio file's bytes (any format ffmpeg reads)."""
    h = hashlib.sha256(audio)
    if lang:
        h.update(b"\x00lang=" + lang.encode("utf-8", "ignore"))
    key = h.hexdigest()[:40]
    cache = cache_dir / f"{key}.json"
    if cache.exists():
        return json.loads(cache.read_text())
    with tempfile.NamedTemporaryFile(suffix=".audio") as f:
        f.write(audio)
        f.flush()
        # decode with ffmpeg here (faster-whisper's own decoder depends on a PyAV version)
        import numpy as np
        pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", f.name, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
                             check=True, capture_output=True, timeout=120).stdout
        x = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768
        with _LOCK:
            segs, _info = _load().transcribe(x, language=lang, word_timestamps=True, vad_filter=False,
                                             condition_on_previous_text=False, beam_size=5)
            out = [{"w": w.word.strip(), "t": round(float(w.start), 3), "end": round(float(w.end), 3), "p": round(float(w.probability), 3)}
                   for s in segs for w in (s.words or []) if w.word.strip()]
    cache_dir.mkdir(parents=True, exist_ok=True)
    tmp = cache.with_suffix(".tmp")
    tmp.write_text(json.dumps(out))
    tmp.replace(cache)
    _prune_cache(cache_dir)
    return out
