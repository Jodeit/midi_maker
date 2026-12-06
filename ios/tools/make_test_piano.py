"""Synthesise a 40 s piano-like test clip (melody + chords) for checking transcription: make_test_piano.py out.wav"""
import sys
import numpy as np, soundfile as sf
sr = 44100; dur = 40; n = dur * sr
rng = np.random.default_rng(3)
x = np.zeros((2, n))
def tone(p, t0, d, v):
    f = 440 * 2 ** ((p - 69) / 12); i = int(t0 * sr); L = min(int((d + 1.0) * sr), n - i)
    t = np.arange(L) / sr
    y = sum(np.sin(2*np.pi*f*h*t) * (0.6**h) * np.exp(-t*(1.5+h)) for h in range(1, 7))
    rel = np.clip(1 - (t - d) / 0.15, 0, 1); y *= rel
    pan = (p - 40) / 60
    x[0, i:i+L] += v * y * (1 - pan * 0.5); x[1, i:i+L] += v * y * (0.5 + pan * 0.5)
beat = 0.5
for b in range(int(dur / beat) - 2):
    t0 = b * beat
    tone(int(rng.choice([60, 62, 64, 65, 67, 69, 71, 72, 74, 76])), t0, beat * 0.9, 0.15)
    if b % 2 == 0:
        root = int(rng.choice([36, 41, 43, 45, 48]))
        for p in (root, root + 7, root + 12):
            tone(p, t0, beat * 1.8, 0.08)
x = (x / np.abs(x).max() * 0.8).astype(np.float32)
sf.write(sys.argv[1], x.T, sr, subtype='FLOAT')
