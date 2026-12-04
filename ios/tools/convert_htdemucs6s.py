#!/usr/bin/env python3
"""Convert demucs htdemucs_6s to Core ML for the iPad app's on-device stem split.

The STFT/iSTFT stay outside the model (coremltools can't convert complex tensors);
the app does them with Accelerate in Demucs/DemucsSeparator.swift.

    pip install torch demucs coremltools einops safetensors
    python convert_htdemucs6s.py --out ../MIDIMakerPractice.swiftpm/Models

Inputs:  spec [1,4,2048,336]  CaC STFT of a 7.8 s chunk (L.re, L.im, R.re, R.im)
         wave [1,2,343980]    the same chunk as samples
Outputs: freq_out [1,24,2048,336], time_out [1,12,343980]
Source order: drums, bass, other, vocals, guitar, piano.
"""
import argparse
import json
import fractions
from pathlib import Path

import numpy as np
import torch
import coremltools as ct
from coremltools.converters.mil import Builder as mb
from coremltools.converters.mil.frontend.torch import ops as _ops
from einops import rearrange


class SplitBody(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, spec, wave):
        m = self.model
        x, xt = spec, wave
        B, C, Fq, T = x.shape
        mean = x.mean(dim=(1, 2, 3), keepdim=True)
        std = x.std(dim=(1, 2, 3), keepdim=True)
        x = (x - mean) / (1e-5 + std)
        tmean = xt.mean(dim=(1, 2), keepdim=True)
        tstd = xt.std(dim=(1, 2), keepdim=True)
        xt = (xt - tmean) / (1e-5 + tstd)
        saved, saved_t, lengths, lengths_t = [], [], [], []
        for idx, enc in enumerate(m.encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(m.tencoder):
                lengths_t.append(xt.shape[-1])
                tenc = m.tencoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = enc(x, inject)
            if idx == 0 and m.freq_emb is not None:
                fr = torch.arange(x.shape[-2], device=x.device)
                emb = m.freq_emb(fr).t()[None, :, :, None].expand_as(x)
                x = x + m.freq_emb_scale * emb
            saved.append(x)
        if m.crosstransformer:
            if m.bottom_channels:
                _, _, f, _ = x.shape
                x = rearrange(x, "b c f t -> b c (f t)")
                x = m.channel_upsampler(x)
                x = rearrange(x, "b c (f t) -> b c f t", f=f)
                xt = m.channel_upsampler_t(xt)
            x, xt = m.crosstransformer(x, xt)
            if m.bottom_channels:
                _, _, f, _ = x.shape
                x = rearrange(x, "b c f t -> b c (f t)")
                x = m.channel_downsampler(x)
                x = rearrange(x, "b c (f t) -> b c f t", f=f)
                xt = m.channel_downsampler_t(xt)
        for idx, dec in enumerate(m.decoder):
            skip = saved.pop(-1)
            x, pre = dec(x, skip, lengths.pop(-1))
            off = m.depth - len(m.tdecoder)
            if idx >= off:
                tdec = m.tdecoder[idx - off]
                lt = lengths_t.pop(-1)
                if tdec.empty:
                    xt, _ = tdec(pre[:, :, 0], None, lt)
                else:
                    xt, _ = tdec(xt, saved_t.pop(-1), lt)
        S = len(m.sources)
        fo = x.view(B, S, -1, Fq, T) * std[:, None] + mean[:, None]
        to = xt.view(B, S, -1, wave.shape[-1]) * tstd[:, None] + tmean[:, None]
        return fo.reshape(B, S * C, Fq, T), to.reshape(B, S * 2, wave.shape[-1])


def load_model(safetensors_path=None):
    if safetensors_path is None:
        from demucs.pretrained import get_model
        bag = get_model("htdemucs_6s")
        m = bag.models[0] if hasattr(bag, "models") else bag
    else:
        from safetensors import safe_open
        from safetensors.torch import load_file
        from demucs.htdemucs import HTDemucs
        meta = safe_open(safetensors_path, "pt").metadata()
        kw = json.loads(meta["kwargs"])
        for k, v in list(kw.items()):
            if isinstance(v, dict) and v.get("_type") == "fraction":
                kw[k] = fractions.Fraction(v["numerator"], v["denominator"])
        m = HTDemucs(*json.loads(meta["args"]), **kw)
        m.load_state_dict(load_file(safetensors_path), strict=True)
    return m.eval()


_orig_cast = _ops._cast


def _cast_fixed(context, node, dtype, dtype_name):
    # coremltools 9 + numpy 2: dtype(x.val) fails on 1-element arrays.
    x = _ops._get_inputs(context, node, expected=1)[0]
    if x.can_be_folded_to_const() and not isinstance(x.val, dtype):
        context.add(mb.const(val=dtype(np.asarray(x.val).reshape(-1)[0]), name=node.name), node.name)
        return
    _orig_cast(context, node, dtype, dtype_name)


_ops._cast = _cast_fixed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=Path("."))
    ap.add_argument("--safetensors", help="load weights from a .safetensors file instead of demucs' download")
    ap.add_argument("--check", action="store_true", help="check the wrapper against the full PyTorch model")
    args = ap.parse_args()
    m = load_model(args.safetensors)
    w = SplitBody(m).eval()
    if args.check:
        torch.manual_seed(0)
        x = torch.randn(1, 2, 343980) * 0.1
        with torch.no_grad():
            ref = m(x)
            z = m._spec(x)
            fo, to = w(m._magnitude(z), x)
            out = m._ispec(m._mask(z, fo.view(1, 6, 4, 2048, 336)), 343980) + to.view(1, 6, 2, 343980)
        print("wrapper max diff vs PyTorch:", (out - ref).abs().max().item())
    spec, wave = torch.randn(1, 4, 2048, 336), torch.randn(1, 2, 343980)
    traced = torch.jit.trace(w, (spec, wave), strict=False, check_trace=False)
    args.out.mkdir(parents=True, exist_ok=True)
    for name, prec in [("fp16", ct.precision.FLOAT16), ("fp32", ct.precision.FLOAT32)]:
        ml = ct.convert(
            traced,
            inputs=[ct.TensorType(name="spec", shape=spec.shape), ct.TensorType(name="wave", shape=wave.shape)],
            outputs=[ct.TensorType(name="freq_out"), ct.TensorType(name="time_out")],
            minimum_deployment_target=ct.target.iOS17,
            convert_to="mlprogram",
            compute_precision=prec,
        )
        ml.author = "Meta Research (Demucs), MIT"
        ml.short_description = "htdemucs_6s network body; STFT/iSTFT done by the app."
        path = args.out / f"HTDemucs6s_{name}.mlpackage"
        ml.save(str(path))
        print("saved", path)


if __name__ == "__main__":
    main()
