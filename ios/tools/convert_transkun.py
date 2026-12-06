#!/usr/bin/env python3
"""Convert Transkun V2 (e.g. the V2 Aug checkpoint server/models.py downloads) to Core ML for the iPad app.

    pip install transkun moduleconf torchaudio coremltools
    python convert_transkun.py checkpoint.pt model.conf --out ../MIDIMakerPractice.swiftpm/Models

The Core ML model is the transformer backbone plus the scorer projection; the app does the
front end (frames, 6 windows, mel), the fp32 interval scores, the semi-CRF decode and the
velocity / onset-offset heads (Transkun/Transkun.swift), using Transkun_aux.f32 for their weights.
"""
import argparse, math
from pathlib import Path
import torch, moduleconf
import numpy as np
from coremltools.converters.mil import Builder as mb
from coremltools.converters.mil.frontend.torch import ops as _ops

_orig_cast = _ops._cast


def _cast_fixed(context, node, dtype, dtype_name):
    # coremltools 9 + numpy 2: dtype(x.val) fails on 1-element arrays.
    x = _ops._get_inputs(context, node, expected=1)[0]
    if x.can_be_folded_to_const() and not isinstance(x.val, dtype):
        context.add(mb.const(val=dtype(np.asarray(x.val).reshape(-1)[0]), name=node.name), node.name)
        return
    _orig_cast(context, node, dtype, dtype_name)


_ops._cast = _cast_fixed
from transkun import LayersTransformer as _LT


def _pos_forward(self, *coords):
    # same as LearnableSpatialPositionEmbedding.forward, minus 1-input meshgrid (coremltools can't convert it)
    if len(coords) == 1:
        coord = coords[0].unsqueeze(-1)
    else:
        coord = torch.stack(torch.meshgrid(coords, indexing="ij"), dim=-1)
    phi = self.proj(coord.float())
    z = torch.cos(phi) / math.sqrt(phi.shape[-1] / 2)
    return self.mlp(z)


_LT.LearnableSpatialPositionEmbedding.forward = _pos_forward


def load_transkun(weight, conf):
    cm = moduleconf.parseFromFile(conf)
    TransKun = cm["Model"].module.TransKun
    m = TransKun(conf=cm["Model"].config)
    ck = torch.load(weight, map_location="cpu", weights_only=False)
    sd = ck["best_state_dict"] if "best_state_dict" in ck else ck["state_dict"]
    missing, unexpected = m.load_state_dict(sd, strict=False)
    print("missing", missing, "unexpected", unexpected)
    return m.eval()


class TKBody(torch.nn.Module):
    """features [1,T,229,6] -> S [1,90,T,T] (end, begin), ctx [1,90,T,256]."""
    def __init__(self, m):
        super().__init__()
        self.m = m
        self.register_buffer("pitches", torch.tensor(m.targetMIDIPitch))

    def forward(self, features):
        m = self.m
        ctx = m.backbone(features, outputIndices=self.pitches)
        sc = m.scorer
        q, k, diag = sc.map(ctx).split([sc.size * sc.expansionFactor, sc.size * sc.expansionFactor, 1], dim=-1)
        q = q / math.sqrt(q.shape[-1])
        S = torch.matmul(q, k.transpose(-1, -2))          # [1,90,T(e),T(b)]
        T = S.shape[-1]
        idx = torch.arange(T, dtype=S.dtype)
        S = S * (idx[:, None] - idx[None, :]).abs()
        S = S + torch.diag_embed(diag.squeeze(-1))
        return S, ctx


def front_end(m, frames):
    """frames [1,2,T,4096] -> features [1,T,229,6] exactly as processFramesBatch."""
    mean = frames.mean(dim=[1, 2, 3], keepdim=True)
    std = frames.std(dim=[1, 2, 3], keepdim=True)
    f = (frames - mean) / (std + 1e-8)
    feats = m.framewiseFeatureExtractor(f).contiguous()
    return feats.view(1, *feats.shape[-3:])


class TKCore(torch.nn.Module):
    """features [1,T,229,6] -> ctx [1,90,T,256], q [1,90,T,256] (already / sqrt(256)), k, diag [1,90,T].
    The interval score S = (q k^T) * |e-b| + diag is formed in fp32 by the app (it exceeds fp16 range)."""
    def __init__(self, m):
        super().__init__()
        self.m = m
        self.register_buffer("pitches", torch.tensor(m.targetMIDIPitch))

    def forward(self, features):
        m = self.m
        ctx = m.backbone(features, outputIndices=self.pitches)
        sc = m.scorer
        n = sc.size * sc.expansionFactor
        q, k, diag = sc.map(ctx).split([n, n, 1], dim=-1)
        return ctx, q / math.sqrt(n), k, diag.squeeze(-1)


def export_aux(m, path):
    """Front-end windows, mel filterbank and attribute heads as one little-endian float32 blob.
    Order: windows[6,4096], mel[2049,229], vel.W1[512,768], vel.b1[512], vel.W2[128,512], vel.b2[128],
           of.W1[512,768], of.b1[512], of.W2[4,512], of.b2[4]."""
    import numpy as np
    fe = m.framewiseFeatureExtractor
    sp = fe.spectrogramExtractor
    with torch.no_grad():
        wins = torch.cat([sp.win.unsqueeze(0), sp.winGen.get().t()], dim=0)
        parts = [wins, fe.freq2mels,
                 m.velocityPredictor[0].weight, m.velocityPredictor[0].bias,
                 m.velocityPredictor[3].weight, m.velocityPredictor[3].bias,
                 m.refinedOFPredictor[0].weight, m.refinedOFPredictor[0].bias,
                 m.refinedOFPredictor[3].weight, m.refinedOFPredictor[3].bias]
    for p in parts:
        print(tuple(p.shape))
    blob = np.concatenate([p.detach().float().numpy().ravel() for p in parts]).astype('<f4')
    blob.tofile(path)
    print('aux floats', blob.size)


class _StrideEqualsKernelConvT(torch.nn.Module):
    """ConvTranspose1d with kernel == stride (no overlap) written as a matmul + reshape.
    Apple's GPU compiler (MPSGraph, macOS 27.2) asserts on the backbone's upConv1dSkip conv_transpose."""
    def __init__(self, conv):
        super().__init__()
        cin, cout, k = conv.weight.shape
        self.cout, self.k = cout, k
        self.weight = torch.nn.Parameter(conv.weight.detach().reshape(cin, cout * k).clone())
        self.bias = torch.nn.Parameter(conv.bias.detach().clone() if conv.bias is not None else torch.zeros(cout))

    def forward(self, x):                      # x [N, Cin, L]
        n, _, L = x.shape
        y = torch.matmul(x.transpose(1, 2), self.weight)          # [N, L, Cout*K]
        y = y.reshape(n, L, self.cout, self.k).permute(0, 2, 1, 3).reshape(n, self.cout, L * self.k)
        return y + self.bias[:, None]


def replace_conv_transpose(module):
    """Swap every non-overlapping ConvTranspose1d for the matmul form."""
    for name, child in list(module.named_children()):
        if (isinstance(child, torch.nn.ConvTranspose1d) and child.kernel_size == child.stride
                and child.padding == (0,) and child.output_padding == (0,) and child.groups == 1 and child.dilation == (1,)):
            setattr(module, name, _StrideEqualsKernelConvT(child))
        else:
            replace_conv_transpose(child)


def main():
    ap = argparse.ArgumentParser(description="Convert Transkun V2 to Core ML for the iPad app")
    ap.add_argument("weight"); ap.add_argument("conf")
    ap.add_argument("--out", type=Path, default=Path("."))
    args = ap.parse_args()
    import coremltools as ct
    m = load_transkun(args.weight, args.conf)
    m.backbone.useGradientCheckpoint = False
    replace_conv_transpose(m)
    w = TKCore(m).eval()
    feats = torch.rand(1, 691, 229, 6)          # one 16 s segment
    traced = torch.jit.trace(w, (feats,), strict=False, check_trace=False)
    args.out.mkdir(parents=True, exist_ok=True)
    for name, prec in [("fp32", ct.precision.FLOAT32), ("fp16", ct.precision.FLOAT16)]:
        ml = ct.convert(traced, inputs=[ct.TensorType(name="features", shape=feats.shape)],
                        outputs=[ct.TensorType(name=n) for n in ["ctx", "q", "k", "diag"]],
                        minimum_deployment_target=ct.target.iOS17, convert_to="mlprogram", compute_precision=prec)
        ml.author = "Yujia Yan (Transkun), MIT"
        ml.save(str(args.out / f"Transkun_{name}.mlpackage")); print("saved", name)
    export_aux(m, args.out / "Transkun_aux.f32")


if __name__ == "__main__":
    main()
