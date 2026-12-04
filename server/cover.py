"""Piano cover mode: Pop2Piano (https://github.com/sweetcocoa/pop2piano) writes a playable
piano arrangement of a pop song from the full mix, instead of transcribing what is there.

Useful for songs with little or no piano, where transcription gives mostly noise.
"""
import os

MODEL = "sweetcocoa/pop2piano"
COMPOSERS = [f"composer{i}" for i in range(1, 22)]  # 21 arrangement styles it learned
_cache = {}


def _load():
    if "model" not in _cache:
        from transformers import Pop2PianoForConditionalGeneration, Pop2PianoProcessor
        _cache["proc"] = Pop2PianoProcessor.from_pretrained(MODEL)
        _cache["model"] = Pop2PianoForConditionalGeneration.from_pretrained(MODEL).eval()
    return _cache["proc"], _cache["model"]


def cover_notes(wav_path, composer="composer1", log=print):
    """Audio file -> list of pretty_midi.Note for a generated piano cover."""
    import librosa, torch
    if composer not in COMPOSERS:
        composer = "composer1"
    audio, sr = librosa.load(str(wav_path), sr=44100)
    proc, model = _load()
    inputs = proc(audio=audio, sampling_rate=sr, return_tensors="pt")
    with torch.no_grad():
        out = model.generate(input_features=inputs["input_features"], composer=composer)
    pm = proc.batch_decode(token_ids=out, feature_extractor_output=inputs)["pretty_midi_objects"][0]
    return [n for inst in pm.instruments for n in inst.notes]


def warm():
    """Download the model now (used when building the Docker images)."""
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    _load()


if __name__ == "__main__":
    warm()
    print("Pop2Piano ready")
