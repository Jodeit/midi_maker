#!/usr/bin/env python3
"""Convert the guitar note model (guitar-fl, MIT, https://huggingface.co/xavriley/midi-transcription-models) to Core ML.

    pip install torch==2.7.* coremltools piano_transcription_inference audioread
    curl -LO https://huggingface.co/xavriley/midi-transcription-models/resolve/main/guitar-fl.pth
    python convert_guitar.py guitar-fl.pth --out ../MIDIMakerPractice.swiftpm/Models [--check song.wav]

The Core ML model takes the log-mel spectrogram of 10 s ([1, 1, 1001, 229]) and gives the onset, offset, frame and
velocity curves ([1, 1001, 88]). Guitar_aux.f32 holds the front end's window and mel filters (Guitar/GuitarTranscriber.swift).
--check writes the notes this Python version finds in a recording to <song>.ref.csv, to compare with guitar_cli.swift.
"""
import argparse
from pathlib import Path

import numpy as np
import torch
from piano_transcription_inference.models import Regress_onset_offset_frame_velocity_CRNN as Net


def load(path):
    import numpy.core.multiarray as m
    # by the names in the file: NumPy 2 calls the module numpy._core
    ok = [(m._reconstruct, "numpy.core.multiarray._reconstruct"), (m.scalar, "numpy.core.multiarray.scalar"), np.ndarray, np.dtype] + [type(np.dtype(t)) for t in ("f4", "f8", "i8", "i4", "u4", "bool", "S1", "U1", "O")]
    with torch.serialization.safe_globals(ok):  # numbers only: the file can't run code
        sd = torch.load(path, map_location="cpu", weights_only=True)["model"]
    net = Net(frames_per_second=100, classes_num=88)
    missing = [k for k in net.load_state_dict(sd, strict=False).missing_keys if "num_batches" not in k]
    assert not missing, missing
    return net.eval()


class Core(torch.nn.Module):
    """Net.forward without the spectrogram layers."""
    def __init__(self, net):
        super().__init__()
        self.n = net

    def forward(self, x):
        n = self.n
        x = n.bn0(x.transpose(1, 3)).transpose(1, 3)
        frame, onset, offset, vel = n.frame_model(x), n.reg_onset_model(x), n.reg_offset_model(x), n.velocity_model(x)
        onset = torch.sigmoid(n.reg_onset_fc(n.reg_onset_gru(torch.cat((onset, onset ** 0.5 * vel), dim=2))[0]))
        frame = torch.sigmoid(n.frame_fc(n.frame_gru(torch.cat((frame, onset, offset), dim=2))[0]))
        return onset, offset, frame, vel


def reference(net, wav):
    """The same windows, stitching and thresholds as the app."""
    import librosa
    from piano_transcription_inference.utilities import RegressionPostProcessor
    x, _ = librosa.load(wav, sr=16000, mono=True)
    k = -(-len(x) // 80000)
    p = np.pad(x, (0, (k + 1) * 80000 - len(x)))
    outs = []
    with torch.no_grad():
        for i in range(k):
            o = net(torch.from_numpy(p[None, i * 80000: i * 80000 + 160000]))
            outs.append({n: v[0].numpy() for n, v in o.items()})
    total = len(x) // 160 + 1
    song = {n: np.concatenate([o[n][0 if i == 0 else 250: 1000 if i == k - 1 else 750] for i, o in enumerate(outs)])[:total] for n in outs[0]}
    pp = RegressionPostProcessor(100, classes_num=88, onset_threshold=0.4, offset_threshold=0.3, frame_threshold=0.1, pedal_offset_threshold=0.2)
    return pp.output_dict_to_midi_events(song)[0]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("weights")
    ap.add_argument("--out", type=Path, default=Path("."))
    ap.add_argument("--check")
    ap.add_argument("--fp32", action="store_true", help="also save the fp32 build (the app ships fp16 only)")
    a = ap.parse_args()
    net = load(a.weights)
    if a.check:
        ev = sorted(reference(net, a.check), key=lambda e: (e["onset_time"], e["midi_note"]))
        rows = [f"{e['onset_time']:.6f},{e['offset_time']:.6f},{e['midi_note']},{e['velocity']}" for e in ev]
        Path(a.check + ".ref.csv").write_text("start,end,pitch,velocity\n" + "\n".join(rows) + "\n")
        print("reference notes", len(rows))
    import coremltools as ct
    a.out.mkdir(parents=True, exist_ok=True)
    window = torch.hann_window(2048, periodic=True).numpy()
    np.concatenate([window, net.logmel_extractor.melW.detach().numpy().ravel()]).astype("<f4").tofile(a.out / "Guitar_aux.f32")
    x = torch.rand(1, 1, 1001, 229) * 60 - 60
    traced = torch.jit.trace(Core(net).eval(), (x,))
    for name, prec in [("fp16", ct.precision.FLOAT16)] + ([("fp32", ct.precision.FLOAT32)] if a.fp32 else []):
        ml = ct.convert(traced, inputs=[ct.TensorType(name="logmel", shape=x.shape)],
                        outputs=[ct.TensorType(name=n, dtype=np.float32) for n in ("onset", "offset", "frame", "velocity")],
                        minimum_deployment_target=ct.target.iOS17, convert_to="mlprogram", compute_precision=prec)
        ml.author = "Xavier Riley, Drew Edwards, Simon Dixon (guitar-fl), MIT"
        ml.save(str(a.out / f"Guitar_{name}.mlpackage"))
        print("saved", name)


if __name__ == "__main__":
    main()
