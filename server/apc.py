"""AMT-APC piano covers (https://github.com/misya11p/amt-apc, MIT, Komiya & Fukuhara, arXiv 2409.14086).

Writes a playable piano arrangement of the whole song (tune, harmony and bass), with real rhythms and dynamics,
instead of transcribing only the parts that already sound like a piano. Its "level1" style is the plainest.

The code is fetched once at a pinned commit and run in a subprocess with the server's own Python, the same way
Transkun is run, so nothing of it is imported into the server.
"""
import hashlib, io, os, subprocess, sys, tarfile, urllib.request
from pathlib import Path

try:  # trust the OS certificate store (corporate TLS inspection, e.g. Zscaler)
    import truststore
    truststore.inject_into_ssl()
except Exception:
    pass

ROOT = Path(__file__).resolve().parent.parent
APC_DIR = Path(os.environ.get("AMT_APC_DIR") or Path(os.environ.get("MIDI_MAKER_MODELS", ROOT / "models")) / "amt-apc")
COMMIT = "78c1afbbfc9460cf477b526bbd226e0b0a033f36"
CODE_URL = f"https://codeload.github.com/misya11p/amt-apc/tar.gz/{COMMIT}"
WEIGHTS_URL = "https://github.com/misya11p/amt-apc/releases/download/beta/apc.pth"
WEIGHTS_SHA256 = "78ebe9a28d65ec3849132adef6c38de599692abed0ae00191753a5032554fe7b"
WEIGHTS_SIZE = 23_056_962
STYLES = ("level1", "level2", "level3")

# torchaudio 2.9+ reads audio through torchcodec, which the server doesn't install: read it with soundfile instead
RUNNER = """
import runpy, sys, torch, torchaudio, soundfile as sf
def load(path, *a, **k):
    x, sr = sf.read(path, always_2d=True, dtype="float32")
    return torch.from_numpy(x.T.copy()), sr
torchaudio.load = load
sys.argv = ["infer"] + sys.argv[1:]
runpy.run_path("infer", run_name="__main__")
"""


def _download(url, log):
    with urllib.request.urlopen(url, timeout=120) as r:
        return r.read()


def ensure(log=print) -> Path:
    """Return the AMT-APC folder, fetching the pinned code and checksum-verified weights on first use."""
    weights = APC_DIR / "models" / "params" / "apc.pth"
    if (APC_DIR / "infer" / "__main__.py").exists() and weights.exists():
        return APC_DIR
    APC_DIR.mkdir(parents=True, exist_ok=True)
    if not (APC_DIR / "infer" / "__main__.py").exists():
        log(f"Downloading AMT-APC code ({COMMIT[:7]})")
        with tarfile.open(fileobj=io.BytesIO(_download(CODE_URL, log)), mode="r:gz") as t:
            for m in t.getmembers():
                parts = Path(m.name).parts[1:]  # drop the "amt-apc-<commit>/" folder
                if not parts or not (m.isfile() or m.isdir()):
                    continue
                dest = APC_DIR.joinpath(*parts)
                if not dest.resolve().is_relative_to(APC_DIR.resolve()):
                    raise RuntimeError("unsafe path in AMT-APC archive")
                if m.isdir():
                    dest.mkdir(parents=True, exist_ok=True)
                else:
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(t.extractfile(m).read())
    if not weights.exists():
        log("Downloading AMT-APC model (23 MB)")
        data = _download(WEIGHTS_URL, log)
        if len(data) != WEIGHTS_SIZE or hashlib.sha256(data).hexdigest() != WEIGHTS_SHA256:
            raise RuntimeError("AMT-APC model download failed its checksum")
        weights.parent.mkdir(parents=True, exist_ok=True)
        weights.write_bytes(data)
    return APC_DIR


def cover(wav: Path, out_mid: Path, style="level1", device="cpu", log=print):
    """Song audio -> piano-cover MIDI (one track; split it into hands afterwards)."""
    if style not in STYLES:
        style = "level1"
    d = ensure(log)
    cmd = [sys.executable, "-c", RUNNER, str(Path(wav).resolve()), "-o", str(Path(out_mid).resolve()),
           "-s", style, "--device", "cuda" if device == "cuda" else "cpu"]
    log("amt-apc " + " ".join(cmd[3:]))
    p = subprocess.run(cmd, cwd=d, capture_output=True, text=True)
    if p.returncode or not Path(out_mid).exists():
        raise RuntimeError((p.stderr or p.stdout)[-600:])
    return Path(out_mid)


if __name__ == "__main__":
    print(ensure())
