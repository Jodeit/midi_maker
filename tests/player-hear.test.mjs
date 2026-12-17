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

test('rejects knocks, claps, metronome clicks, quiet HVAC swells, and gliding speech (even with expected() active)', () => {
  const dur = 5;
  const buf = new Float32Array(dur * SR);
  // 1. Quiet pink-ish room noise with slow HVAC swell
  let b0 = 0;
  for (let i = 0; i < buf.length; i++) {
    b0 = 0.99 * b0 + (rnd() * 2 - 1) * 0.08;
    buf[i] += b0 * 0.015 * (0.7 + 0.5 * Math.sin(2 * Math.PI * 0.3 * (i / SR)));
  }
  // 2. Table knocks & hand claps
  for (const t of [0.6, 1.5, 2.4]) {
    const o = Math.floor(t * SR);
    for (let i = 0; i < 0.07 * SR && o + i < buf.length; i++) {
      const s = i / SR;
      buf[o + i] += 0.22 * Math.exp(-s / 0.014) * (Math.sin(2 * Math.PI * 150 * s) + 0.6 * (rnd() * 2 - 1));
    }
  }
  // 3. Metronome square ticks (C6 / G5)
  for (const [t, f] of [[1.0, 1046.5], [1.9, 783.99]]) {
    const o = Math.floor(t * SR);
    for (let i = 0; i < 0.03 * SR && o + i < buf.length; i++) {
      buf[o + i] += 0.1 * Math.exp(-i / (0.01 * SR)) * Math.sign(Math.sin(2 * Math.PI * f * (i / SR)));
    }
  }
  // 4. Gliding voiced speech syllables (slow rise + continuous pitch glide)
  for (const [t, f0, f1] of [[3.0, 155, 215], [3.8, 220, 145]]) {
    const o = Math.floor(t * SR), len = Math.floor(0.28 * SR);
    let ph = 0;
    for (let i = 0; i < len && o + i < buf.length; i++) {
      const u = i / len, f = f0 + (f1 - f0) * u;
      ph += (2 * Math.PI * f) / SR;
      let sig = 0;
      for (let h = 1; h <= 10; h++) sig += (1 / h) * Math.sin(h * ph);
      buf[o + i] += sig * Math.sin(Math.PI * u) * 0.07;
    }
  }
  const heard = listen(buf, { expectedAt: () => new Set([67, 72]) });
  assert.equal(heard.length, 0, 'adversarial room noise should not fire false notes: ' + JSON.stringify(heard));
});

test('hears an acoustic piano tuned 20 cents flat without false extras', () => {
  const pitches = [48, 55, 60, 64, 67, 72];
  const detuned = new Float32Array(Math.ceil(5.2 * SR));
  for (let idx = 0; idx < pitches.length; idx++) {
    const p = pitches[idx], f0 = 440 * 2 ** (((p - 69) * 100 - 20) / 1200);
    const o = Math.floor((0.5 + idx * 0.7) * SR), len = Math.floor(0.65 * SR);
    for (let h = 1; h <= 12; h++) {
      const f = h * f0 * Math.sqrt(1 + 0.00025 * h * h);
      if (f > 7000) break;
      const a = 0.18 / h ** 0.9, tau = 1.1 / (1 + 0.25 * h);
      for (let i = 0; i < len && o + i < detuned.length; i++) {
        const s = i / SR;
        detuned[o + i] += a * Math.exp(-s / tau) * Math.min(1, s / 0.003) * Math.sin(6.283 * f * s);
      }
    }
  }
  const heard = listen(detuned);
  assert.deepEqual(heard.map((h) => h.p), pitches);
});

test('hears quiet -22 dB mic input and human-rolled chords (0/+25/+55 ms)', () => {
  // Quiet single notes (-22 dB relative to normal synth level, like iPad AGC-off mic)
  const quietNotes = [55, 60, 64, 67, 72].map((p, i) => ({ t: 0.5 + i * 0.6, p, d: 0.5, g: 0.04 }));
  const heardQuiet = listen(piano(quietNotes, 4, 0.0002));
  assert.deepEqual(heardQuiet.map((h) => h.p), quietNotes.map((n) => n.p));

  // Rolled 3-note chords (fingers landing 0 / +25 / +55 ms apart)
  const chords = [[60, 64, 67], [53, 57, 60]];
  const rolled = chords.flatMap((c, i) => c.map((p, k) => ({ t: 0.5 + i * 1.2 + k * 0.028, p, d: 0.85, g: 0.3 })));
  const heardRolled = listen(piano(rolled, 3.2, 0.001), {
    expectedAt: (t) => new Set(chords[t < 1.5 ? 0 : 1]),
  });
  const got0 = heardRolled.filter((h) => h.t < 1.5).map((h) => h.p).sort((a, b) => a - b);
  const got1 = heardRolled.filter((h) => h.t >= 1.5).map((h) => h.p).sort((a, b) => a - b);
  assert.deepEqual(got0, chords[0]);
  assert.deepEqual(got1, chords[1]);
});
