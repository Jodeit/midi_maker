// Blood WebAssembly core (blood/ -> docs/player/keys-core.wasm): hand splitting and acoustic NoteListener parity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bloodCoreLoaded, splitHandsBlood } from '../docs/player/blood-core.js';
import { NoteListener } from '../docs/player/hear.js';

test('keys-core.wasm loads cleanly', () => {
  assert.equal(bloodCoreLoaded(), true);
});

test('splitHandsBlood assigns left/right hands and preserves original indices', () => {
  const starts = new Float64Array([0.5, 0.0, 0.01, 0.51, 0.02, 0.0]);
  const pitches = new Int32Array([74, 72, 48, 45, 36, 64]);
  const out = splitHandsBlood(starts, pitches);
  assert.deepEqual([...out], [1, 1, 0, 0, 0, 1]);
  assert.equal(splitHandsBlood(new Float64Array(0), new Int32Array(0)).length, 0);
});

test('Blood Wasm NoteListener matches JS NoteListener on synthetic piano melody & chord', () => {
  const SR = 48000;
  const notes = [
    { t: 0.4, p: 60, d: 0.5 },
    { t: 1.0, p: 64, d: 0.5 },
    { t: 1.6, p: 67, d: 0.5 },
    { t: 2.2, p: 60, d: 0.7 },
    { t: 2.2, p: 64, d: 0.7 },
    { t: 2.2, p: 67, d: 0.7 },
  ];
  const pcm = new Float32Array(Math.ceil(3.3 * SR));
  for (const { t, p, d } of notes) {
    const f0 = 440 * 2 ** ((p - 69) / 12), B = 0.0004 * 2 ** ((p - 60) / 24), o = Math.floor(t * SR);
    const len = Math.floor((d + 0.1) * SR);
    for (let h = 1; h <= 12; h++) {
      const f = h * f0 * Math.sqrt(1 + B * h * h);
      if (f > 8000) break;
      const a = 0.15 / h ** 0.9, tau = 1.2 / (1 + 0.25 * h);
      for (let i = 0; i < len && o + i < pcm.length; i++) {
        const s = i / SR, rel = s > d ? Math.max(0, 1 - (s - d) / 0.1) : 1;
        pcm[o + i] += a * Math.exp(-s / tau) * rel * Math.min(1, s / 0.003) * Math.sin(2 * Math.PI * f * s);
      }
    }
  }
  const run = (engine) => {
    const got = [];
    const L = new NoteListener(SR, { engine, onDown: (p, v, info) => got.push({ p, at: info.at }) });
    for (let i = 0; i < pcm.length; i += 512) L.push(pcm.subarray(i, i + 512));
    L.dispose?.();
    return got;
  };
  const wasmGot = run('auto');
  const jsGot = run('js');
  assert.deepEqual(wasmGot, jsGot);
});
