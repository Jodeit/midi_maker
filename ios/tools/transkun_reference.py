"""Python reference for transkun_cli: transkun's own transcribe -> CSV, plus server/hands.py counts.

    python transkun_reference.py checkpoint.pt model.conf input.wav out_prefix
"""
import sys
from pathlib import Path
here = Path(__file__).resolve().parent
sys.path.insert(0, str(here)); sys.path.insert(0, str(here.parent.parent / "server"))
import soundfile as sf, torch, pretty_midi
from convert_transkun import load_transkun
from hands import split_hands

weight, conf, wav, out = sys.argv[1:5]
m = load_transkun(weight, conf)
x, sr = sf.read(wav, dtype="float32", always_2d=True)
assert sr == 44100, "resample to 44.1 kHz first"
with torch.no_grad():
    notes = m.transcribe(torch.from_numpy(x))
with open(out + ".csv", "w") as f:
    f.write("start,end,pitch,velocity\n")
    for n in notes:
        f.write(f"{n.start:.6f},{n.end:.6f},{n.pitch},{n.velocity}\n")
pn = [pretty_midi.Note(velocity=max(1, n.velocity), pitch=n.pitch, start=n.start, end=n.end) for n in notes if n.pitch > 0]
rh, lh = split_hands(pn)
print("notes", len(pn), "pedals", sum(n.pitch < 0 for n in notes), "right", len(rh), "left", len(lh))
