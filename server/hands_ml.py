"""Learned left/right hand assignment (https://github.com/haveyouwantto/piano-hand-assignment, MIT).

Two small taggers (BiLSTM + Transformer) trained on ~30k two-hand MuseScore scores
label each note; their probabilities are averaged. The author reports 94-96% note
accuracy. The checkpoints are pinned to the v0.1.0 release and checksum-verified,
and they must load with torch's safe (weights-only) loader before they are used.
"""
import hashlib, os, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODEL_DIR = Path(os.environ.get("MIDI_MAKER_MODELS", ROOT / "models")) / "piano_hand_assignment"
BASE = "https://github.com/haveyouwantto/piano-hand-assignment/releases/download/v0.1.0"
FILES = {
    "lstm.pt": "435f4723f62e023ebeef8e0e067c01f958785e0557eeca8fff5401939dd6c991",
    "transformer.pt": "0118708ee407def5362155790715ba3aab2249acd26be92bbe2b1ae2e1447ccc",
}
TPB = 480  # ticks per quarter note used to hand notes to the model
_assigner = None


def ensure(log=print) -> Path:
    """Download and verify the checkpoints; return their folder."""
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    for name, sha in FILES.items():
        p = MODEL_DIR / name
        if p.exists() and hashlib.sha256(p.read_bytes()).hexdigest() == sha:
            continue
        log(f"Downloading hand-assignment model {name}")
        tmp = p.with_suffix(".part")
        with urllib.request.urlopen(f"{BASE}/{name}", timeout=120) as r, open(tmp, "wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
        if hashlib.sha256(tmp.read_bytes()).hexdigest() != sha:
            tmp.unlink(missing_ok=True)
            raise RuntimeError(f"hand-assignment model {name} failed its checksum")
        tmp.replace(p)
    import torch
    for name in FILES:  # refuse anything beyond plain tensors and containers
        torch.load(MODEL_DIR / name, map_location="cpu", weights_only=True)
    return MODEL_DIR


def _get(log):
    global _assigner
    if _assigner is None:
        from piano_hand_assignment import HandAssigner
        _assigner = HandAssigner(device="cpu", checkpoint_dir=ensure(log))
    return _assigner


def split_hands_ml(notes, tempo: float, log=print):
    """pretty_midi.Note list -> (right_hand_notes, left_hand_notes)."""
    from piano_hand_assignment.midi_io import Note
    notes = sorted(notes, key=lambda n: (n.start, n.pitch))
    if not notes:
        return [], []
    tick = TPB * tempo / 60.0  # ticks per second
    pha = [Note(start=round(n.start * tick), end=max(round(n.end * tick), round(n.start * tick) + 1),
                pitch=n.pitch, velocity=n.velocity, channel=0, track=0) for n in notes]
    labels, _ = _get(log).assign_notes(pha, TPB)
    right = [n for n, l in zip(notes, labels) if l == 0]
    left = [n for n, l in zip(notes, labels) if l == 1]
    return right, left


if __name__ == "__main__":
    print(ensure())
