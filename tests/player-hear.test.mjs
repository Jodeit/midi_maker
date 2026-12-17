// Listen with mic: NoteListener hears piano-like notes (synthetic strings with a hammer thud and a noisy room).
import test from 'node:test';
import assert from 'node:assert/strict';
import { NoteListener } from '../docs/player/hear.js';
import { Engine } from '../docs/player/engine.js';

const SR = 48000;
let seed = 1;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

/** notes [{ t, p, d, g }] -> a mono recording: stretched harmonics that decay, a thud at each strike, room hiss. */
function piano(notes, dur, hiss = 0.002) {
  const out = new Float32Array(Math.ceil(dur * SR));
  for (const { t, p, d = 0.6, g = 0.5 } of notes) {
    const f0 = 440 * 2 ** ((p - 69) / 12), B = 0.0004 * 2 ** ((p - 60) / 24), o = Math.floor(t * SR);
    const len = Math.floor((d + 0.1) * SR); // the damper stops a let-go key within about a tenth of a second
    for (let h = 1; h <= 14; h++) {
      const f = h * f0 * Math.sqrt(1 + B * h * h);
      if (f > 8000) break;
      const a = g * 0.3 / h ** 0.9, tau = 1.2 / (1 + 0.25 * h), ph = rnd() * 6.28;
      for (let i = 0; i < len && o + i < out.length; i++) {
        const s = i / SR, rel = s > d ? Math.max(0, 1 - (s - d) / 0.1) : 1;
        out[o + i] += a * Math.exp(-s / tau) * rel * Math.min(1, s / 0.003) * Math.sin(6.283 * f * s + ph);
      }
    }
    for (let i = 0; i < 0.015 * SR; i++) out[o + i] += g * 0.05 * (rnd() - 0.5) * Math.exp(-i / (0.004 * SR)); // thud
  }
  for (let i = 0; i < out.length; i++) out[i] += (rnd() - 0.5) * 2 * hiss;
  return out;
}

/** opts.expectedAt(seconds) -> Set of keys the song wants at that moment of the recording. */
function listen(audio, opts = {}) {
  const heard = [];
  const L = new NoteListener(SR, { onDown: (p, v, info) => heard.push({ p, t: info.at / SR, ago: info.ago }), ...opts,
    expected: opts.expectedAt ? () => opts.expectedAt(L.ring.pos / SR) : undefined });
  for (let i = 0; i < audio.length; i += 512) L.push(audio.subarray(i, i + 512)); // blocks, like the mic's
  return heard;
}

test('hears single notes across the keyboard, about a tenth of a second after each strike', () => {
  const notes = [48, 55, 60, 64, 67, 72, 79, 84].map((p, i) => ({ t: 0.5 + i * 0.6, p }));
  const heard = listen(piano(notes, 6));
  assert.deepEqual(heard.map((h) => h.p), notes.map((n) => n.p));
  heard.forEach((h, i) => {
    const late = h.t - notes[i].t;
    assert.ok(late > 0.05 && late < 0.16, `note ${i} heard ${late.toFixed(3)} s after`);
    assert.ok(Math.abs(h.ago - late) < 0.05, 'ago says how long since the strike');
  });
});

test('hears the notes of a chord the song expects', () => {
  const chords = [[60, 64, 67], [57, 60, 64], [53, 57, 60, 65], [55, 59, 62]];
  const notes = chords.flatMap((c, i) => c.map((p) => ({ t: 0.5 + i, p, d: 0.8 })));
  const heard = listen(piano(notes, 5), { expectedAt: (t) => new Set(chords[Math.max(0, Math.min(3, Math.floor(t - 0.5)))]) });
  const got = chords.map((_, i) => heard.filter((h) => h.t > 0.5 + i && h.t < 1.3 + i).map((h) => h.p).sort((a, b) => a - b));
  assert.ok(got.flat().length >= 12, 'most chord notes heard: ' + JSON.stringify(got));
  got.forEach((g, i) => { for (const p of g) assert.ok(chords[i].includes(p), 'no extra keys: ' + JSON.stringify(got)); });
});

test('a key the song wants again, struck while it still rings, is heard again', () => {
  const notes = Array.from({ length: 8 }, (_, i) => ({ t: 0.5 + i * 0.3, p: 64, d: 0.25 }));
  const heard = listen(piano(notes, 3.5), { expectedAt: () => new Set([64]) });
  assert.equal(heard.filter((h) => h.p === 64).length, 8);
  assert.equal(heard.length, 8);
});

test('a quiet room makes no notes, and keys the iPad itself played are ignored', () => {
  assert.equal(listen(piano([], 3, 0.004)).length, 0);
  const heard = listen(piano([{ t: 0.5, p: 62 }, { t: 1.2, p: 69 }], 2.5), { ignore: (p) => p === 69 });
  assert.deepEqual(heard.map((h) => h.p), [62]);
});

test('a press heard late counts from when the key went down', () => {
  const score = { notes: [{ t: 1, d: 0.5, p: 60, v: 0.7, hand: 'R' }], bars: [{ t: 0 }, { t: 2 }], beats: [], duration: 3 };
  const e = new Engine(score, { play: () => {} });
  e.wait = false; e.countIn = false; e.seek(0); e.playing = true;
  e.tick(1.12); // the key went down at 1.02 s; the mic recognised it 0.1 s later
  assert.equal(e.press(60, 0.1), 'hit');
  assert.ok(Math.abs(score.notes[0].off - 0.02) < 1e-6, 'timing measured from the strike: ' + score.notes[0].off);
});

test('NoteListener.reset clears onset, recent, level and noise-floor state', () => {
  const ups = [];
  const L = new NoteListener(SR, { onUp: (p) => ups.push(p) });
  const audio = piano([{ t: 0.2, p: 60, d: 1 }], 0.8);
  for (let i = 0; i < audio.length; i += 512) L.push(audio.subarray(i, i + 512));
  assert.ok(L.level > 0 && L.floor != null && L.floorMag != null && L.lastOnset > 0 && L.recent.size > 0);
  L.reset();
  assert.equal(L.lastOnset, -1e9);
  assert.equal(L.recent.size, 0);
  assert.equal(L.level, 0);
  assert.equal(L.floor, null);
  assert.equal(L.floorMag, null);
  assert.equal(L.held.size, 0);
  assert.ok(ups.includes(60), 'held key released on reset');
});
