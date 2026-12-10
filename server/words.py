"""Sung words with times, from a vocal track: speech recognition (faster-whisper) with word timestamps.

The player matches a chord sheet's lyrics to these words, so each line lights up when it is sung.
Results are cached by the audio's hash; the model loads on first use (env WHISPER_MODEL, default "small").
"""
import hashlib
import json
import os
import subprocess
import tempfile
from pathlib import Path

_model = None


def _load():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel  # pip install faster-whisper
        _model = WhisperModel(os.environ.get("WHISPER_MODEL", "small"), device="cpu", compute_type="int8")
    return _model


def words(audio: bytes, cache_dir: Path, lang: str | None = None) -> list[dict]:
    """[{w, t, end, p}] for an audio file's bytes (any format ffmpeg reads)."""
    key = hashlib.sha1(audio).hexdigest()
    cache = cache_dir / f"{key}.json"
    if cache.exists():
        return json.loads(cache.read_text())
    with tempfile.NamedTemporaryFile(suffix=".audio") as f:
        f.write(audio)
        f.flush()
        # decode with ffmpeg here (faster-whisper's own decoder depends on a PyAV version)
        import numpy as np
        pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", f.name, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
                             check=True, capture_output=True).stdout
        x = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768
        segs, _info = _load().transcribe(x, language=lang, word_timestamps=True, vad_filter=False,
                                         condition_on_previous_text=False, beam_size=5)
        out = [{"w": w.word.strip(), "t": round(float(w.start), 3), "end": round(float(w.end), 3), "p": round(float(w.probability), 3)}
               for s in segs for w in (s.words or []) if w.word.strip()]
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(out))
    return out
