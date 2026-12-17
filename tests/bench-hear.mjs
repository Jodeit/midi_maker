#!/usr/bin/env node
// Realistic acoustic piano & adversarial room-noise simulator/benchmark for NoteListener (docs/player/hear.js).
// Uses the real Salamander Grand Piano samples bundled in ios/MIDIMakerPractice.swiftpm/Piano/*.mp3 (cached as raw
// 48 kHz mono Float32 PCM in /tmp/keys-piano-pcm) + simulated room reverb, acoustic detuning, sustain pedal bleed,
// iPad speaker bleed, speech formants, knocks, claps, rustles, and metronome clicks.
//
// Usage: node tests/bench-hear.mjs

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { NoteListener } from '../docs/player/hear.js';
import { makeDemo } from '../docs/player/demo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const PIANO_DIR = path.join(REPO, 'ios/MIDIMakerPractice.swiftpm/Piano');
const CACHE_DIR = '/tmp/keys-piano-pcm';
const SR = 48000;

// Deterministic PRNG so every benchmark run is 100% reproducible
function makeRng(seed = 42) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const NOTE_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function parseSampleName(file) {
  const m = /^([A-G])(s?)(-?\d+)\.mp3$/.exec(file);
  if (!m) return null;
  return (Number(m[3]) + 1) * 12 + NOTE_PC[m[1]] + (m[2] ? 1 : 0);
}

/** Load (and cache) real Salamander Grand Piano samples as 48 kHz mono Float32Arrays keyed by MIDI pitch. */
function loadRealPianoSamples() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const map = new Map();
  for (const f of fs.readdirSync(PIANO_DIR)) {
    const p = parseSampleName(f);
    if (p == null) continue;
    const pcmPath = path.join(CACHE_DIR, f.replace('.mp3', '.f32'));
    if (!fs.existsSync(pcmPath)) {
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', path.join(PIANO_DIR, f),
        '-ac', '1', '-ar', String(SR), '-f', 'f32le', pcmPath,
      ]);
    }
    const buf = fs.readFileSync(pcmPath);
    map.set(p, new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4));
  }
  return map;
}

const SAMPLES = loadRealPianoSamples();
const SAMPLE_PITCHES = [...SAMPLES.keys()].sort((a, b) => a - b);

function nearestSample(p) {
  let best = SAMPLE_PITCHES[0];
  for (const sp of SAMPLE_PITCHES) if (Math.abs(sp - p) < Math.abs(best - p)) best = sp;
  return best;
}

/** Render real Salamander Grand Piano notes [{ t, p, d, v }] with optional detuning (cents) and sustain pedal. */
function renderRealPiano(notes, dur, { detuneCents = 0, gain = 0.65, sustain = false } = {}) {
  const out = new Float32Array(Math.ceil(dur * SR));
  for (const n of notes) {
    const sp = nearestSample(n.p);
    const src = SAMPLES.get(sp);
    const ratio = 2 ** (((n.p - sp) * 100 + detuneCents) / 1200);
    const start = Math.floor(n.t * SR);
    const holdDur = sustain ? Math.max(n.d ?? 0.6, 2.4) : (n.d ?? 0.6);
    const relSec = sustain ? 0.5 : 0.14;
    const totalLen = Math.min(Math.floor((holdDur + relSec) * SR), Math.floor((src.length - 2) / ratio));
    const amp = (n.v ?? 0.72) * gain;
    for (let i = 0; i < totalLen && start + i < out.length; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s = src[idx] * (1 - frac) + src[idx + 1] * frac;
      const t = i / SR;
      const env = t > holdDur ? Math.max(0, 1 - (t - holdDur) / relSec) : 1;
      out[start + i] += s * amp * env;
    }
  }
  return out;
}

/** Simple realistic living-room acoustic reverb (early reflections + 4 feedback comb filters). */
function addReverb(dry, { wet = 0.28, decay = 0.42 } = {}) {
  const out = new Float32Array(dry.length);
  const taps = [
    [Math.round(0.009 * SR), 0.32],
    [Math.round(0.017 * SR), 0.24],
    [Math.round(0.029 * SR), 0.18],
    [Math.round(0.043 * SR), 0.13],
  ];
  const combs = [1557, 1617, 1491, 1422].map((len) => ({ buf: new Float32Array(len), idx: 0, lp: 0, fb: decay }));
  for (let i = 0; i < dry.length; i++) {
    let early = 0;
    for (const [d, g] of taps) if (i >= d) early += dry[i - d] * g;
    let tail = 0;
    for (const c of combs) {
      const y = c.buf[c.idx];
      c.lp = c.lp * 0.35 + y * 0.65; // warm wall damping
      c.buf[c.idx] = dry[i] + c.lp * c.fb;
      c.idx = (c.idx + 1) % c.buf.length;
      tail += y;
    }
    out[i] = dry[i] * (1 - wet * 0.35) + (early + tail * 0.14) * wet;
  }
  return out;
}

/** High-pass filter (~220 Hz) simulating small iPad speaker playback + 18 ms propagation delay into mic. */
function ipadSpeaker(dry, gain = 0.32) {
  const out = new Float32Array(dry.length);
  const delay = Math.round(0.018 * SR);
  const rc = 1 / (2 * Math.PI * 220);
  const dt = 1 / SR;
  const a = rc / (rc + dt);
  let prevX = 0, prevY = 0;
  for (let i = 0; i < dry.length; i++) {
    const x = dry[i];
    const y = a * (prevY + x - prevX);
    prevX = x; prevY = y;
    if (i + delay < out.length) out[i + delay] = y * gain;
  }
  return addReverb(out, { wet: 0.22, decay: 0.32 });
}

/** Pink/brown ambient room noise + slow HVAC swell. */
function ambientNoise(dur, level = 0.005, seed = 101) {
  const rng = makeRng(seed);
  const out = new Float32Array(Math.ceil(dur * SR));
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0;
  for (let i = 0; i < out.length; i++) {
    const w = rng() * 2 - 1;
    b0 = 0.997 * b0 + w * 0.029;
    b1 = 0.985 * b1 + w * 0.032;
    b2 = 0.950 * b2 + w * 0.048;
    b3 = 0.850 * b3 + w * 0.095;
    const swell = 0.75 + 0.5 * Math.sin(2 * Math.PI * 0.18 * (i / SR));
    out[i] = (b0 + b1 + b2 + b3 + w * 0.08) * level * swell;
  }
  return out;
}

/** Adversarial percussive room sounds: table knocks, claps, page turns, key-bed thumps, metronome clicks. */
function roomTransients(dur, seed = 202) {
  const rng = makeRng(seed);
  const out = ambientNoise(dur, 0.004, seed);
  // Table knocks (low damped thumps)
  for (const t of [0.8, 2.3, 4.1, 6.4, 8.9]) {
    const o = Math.floor(t * SR);
    for (let i = 0; i < 0.09 * SR && o + i < out.length; i++) {
      const s = i / SR;
      out[o + i] += 0.24 * Math.exp(-s / 0.016) * (Math.sin(2 * Math.PI * 145 * s) + 0.5 * (rng() * 2 - 1));
    }
  }
  // Hand claps (multi-burst broadband noise)
  for (const t of [1.5, 3.6, 5.8, 7.7]) {
    for (const dt of [0, 0.011, 0.022]) {
      const o = Math.floor((t + dt) * SR);
      for (let i = 0; i < 0.035 * SR && o + i < out.length; i++) {
        out[o + i] += 0.16 * Math.exp(-i / (0.008 * SR)) * (rng() * 2 - 1);
      }
    }
  }
  // Page turns / paper rustle (0.3s high-passed bursts)
  for (const t of [2.9, 6.9]) {
    const o = Math.floor(t * SR);
    let prev = 0;
    for (let i = 0; i < 0.35 * SR && o + i < out.length; i++) {
      const s = i / SR;
      const env = Math.sin(Math.PI * s / 0.35);
      const w = rng() * 2 - 1;
      const hp = w - prev * 0.85; prev = w;
      out[o + i] += hp * 0.07 * env;
    }
  }
  // Metronome clicks (exact C6/G5 square ticks like audio.js!)
  for (let b = 0; b < dur * 1.5; b++) {
    const t = 0.5 + b * 0.65;
    if (t >= dur - 0.2) break;
    const o = Math.floor(t * SR);
    const f = b % 4 === 0 ? 1046.5 : 783.99;
    for (let i = 0; i < 0.035 * SR && o + i < out.length; i++) {
      const s = i / SR;
      out[o + i] += 0.09 * Math.exp(-s / 0.012) * Math.sign(Math.sin(2 * Math.PI * f * s));
    }
  }
  return addReverb(out, { wet: 0.2, decay: 0.3 });
}

/** Simulated conversational speech: gliding voiced syllables (120–260 Hz with formant shaping) + fricatives. */
function simulatedSpeech(dur, seed = 303) {
  const rng = makeRng(seed);
  const out = ambientNoise(dur, 0.004, seed);
  let t = 0.4;
  while (t < dur - 0.5) {
    const sylDur = 0.14 + rng() * 0.22;
    const fStart = 125 + rng() * 110;
    const fEnd = fStart * (0.78 + rng() * 0.48); // real speech pitch glides continuously!
    const f1 = 450 + rng() * 350, f2 = 1200 + rng() * 900;
    const o = Math.floor(t * SR);
    const len = Math.floor(sylDur * SR);
    let ph = 0;
    for (let i = 0; i < len && o + i < out.length; i++) {
      const u = i / len;
      const f0 = fStart + (fEnd - fStart) * u;
      ph += (2 * Math.PI * f0) / SR;
      // Glottal harmonics weighted by two vowel formants
      let sig = 0;
      for (let h = 1; h <= 14; h++) {
        const fh = h * f0;
        const w1 = 1 / (1 + ((fh - f1) / 110) ** 2);
        const w2 = 0.7 / (1 + ((fh - f2) / 180) ** 2);
        sig += (w1 + w2) * Math.sin(h * ph);
      }
      const env = Math.sin(Math.PI * u) ** 0.6;
      out[o + i] += sig * env * 0.045;
    }
    // Unvoiced consonant burst (/s/, /t/) before/after some syllables
    if (rng() > 0.45) {
      const co = Math.floor((t + sylDur) * SR);
      for (let i = 0; i < 0.05 * SR && co + i < out.length; i++) {
        out[co + i] += (rng() * 2 - 1) * 0.045 * Math.exp(-i / (0.02 * SR));
      }
    }
    t += sylDur + 0.06 + rng() * 0.24;
  }
  return addReverb(out, { wet: 0.22, decay: 0.3 });
}

function mix(...tracks) {
  const len = Math.max(...tracks.map((a) => a.length));
  const out = new Float32Array(len);
  for (const a of tracks) for (let i = 0; i < a.length; i++) out[i] += a[i];
  return out;
}

/** Simulated `piano.soundedNear` tracking (mirrors docs/player/audio.js + app.js). */
function makeIpadTracker(ipadNotes) {
  return (p, isExp, nowSec, rise = 99) => {
    let status = null;
    for (const n of ipadNotes) {
      if (n.t > nowSec + 0.02) break;
      const end = n.t + Math.max(0.55, Math.min(2.2, (n.d ?? 0.6) + 0.35));
      if (nowSec <= end && n.p === p) { status = 'same'; break; }
      if (nowSec - n.t <= 0.32) {
        for (const off of [-12, -19, -24, -28, 12]) if (n.p === p + off) status = status || 'overtone';
      }
    }
    if (!status) return false;
    return status === 'same' || (status === 'overtone' && (!isExp || rise < 1.38));
  };
}

/** Run audio through NoteListener and match detections against ground-truth target notes. */
function evaluate(name, audio, targetNotes, { expectedAt = null, ignoreAt = null } = {}) {
  const dur = audio.length / SR;
  const heard = [];
  const L = new NoteListener(SR, {
    onDown: (p, v, info) => heard.push({ p, t: info.at / SR, onsetT: info.at / SR - info.ago, ago: info.ago, exp: info.expected }),
    expected: expectedAt ? () => expectedAt(L.ring.pos / SR) : undefined,
    ignore: ignoreAt ? (p, isExp, rise) => ignoreAt(p, isExp, L.ring.pos / SR, rise) : undefined,
  });
  for (let i = 0; i < audio.length; i += 512) L.push(audio.subarray(i, i + 512));

  // Greedy match each target note to the earliest matching detection within [-0.04s, +0.28s]
  const used = new Set();
  let tp = 0;
  const latencies = [];
  for (const tgt of targetNotes) {
    let bestIdx = -1, bestDt = Infinity;
    heard.forEach((h, idx) => {
      if (used.has(idx) || h.p !== tgt.p) return;
      const dt = h.t - tgt.t;
      if (dt >= -0.04 && dt <= 0.28 && dt < bestDt) { bestDt = dt; bestIdx = idx; }
    });
    if (bestIdx >= 0) {
      used.add(bestIdx);
      tp++;
      latencies.push(bestDt * 1000);
    }
  }
  // Classify unmatched detections as either phantom ghosts (near a real strike) or standalone false positives
  let ghosts = 0, fp = 0;
  heard.forEach((h, idx) => {
    if (used.has(idx)) return;
    const nearStrike = targetNotes.some((n) => Math.abs(h.t - n.t) <= 0.28);
    if (nearStrike) ghosts++;
    else fp++;
  });
  const totalFP = fp + ghosts;
  const recall = targetNotes.length ? (100 * tp) / targetNotes.length : null;
  const precision = heard.length ? (100 * tp) / heard.length : (targetNotes.length ? 0 : 100);
  latencies.sort((a, b) => a - b);
  const medLat = latencies.length ? latencies[Math.floor(latencies.length / 2)] : null;
  return { name, dur, targets: targetNotes.length, heard: heard.length, tp, fp, ghosts, totalFP, fpPerMin: (totalFP / dur) * 60, recall, precision, medLat, sampleFP: heard.filter((_, i) => !used.has(i)).slice(0, 6).map((h) => `${h.p}@${h.t.toFixed(2)}s`) };
}

// ---------- Build the 9 Realistic Test Scenarios ----------
const results = [];

// 1. NEGATIVE: Quiet room + HVAC noise (10s) with Wait-for-me expecting G4
{
  const audio = ambientNoise(10, 0.006, 11);
  results.push(evaluate('NEG: Quiet room + HVAC (exp G4)', audio, [], {
    expectedAt: () => new Set([67]),
  }));
}

// 2. NEGATIVE: Table knocks, claps, page turns, metronome clicks (10s) with Wait-for-me expecting G4
{
  const audio = roomTransients(10, 22);
  results.push(evaluate('NEG: Knocks/claps/clicks (exp G4)', audio, [], {
    expectedAt: () => new Set([67]),
  }));
}

// 3. NEGATIVE: Conversational speech near piano (10s) with Wait-for-me expecting C5
{
  const audio = simulatedSpeech(10, 33);
  results.push(evaluate('NEG: Speech near iPad (exp C5)', audio, [], {
    expectedAt: () => new Set([72]),
  }));
}

// 4. NEGATIVE: iPad-only speaker bleed (Prelude in C bars 1–4 Left Hand playing, human silent, expecting RH!)
{
  const sc = makeDemo('prelude');
  const lh = sc.notes.filter((n) => n.hand === 'L' && n.t < 12.6);
  const rh = sc.notes.filter((n) => n.hand === 'R' && n.t < 12.6);
  const dur = 13.0;
  const bleed = ipadSpeaker(renderRealPiano(lh, dur, { gain: 0.55 }), 0.35);
  const audio = mix(bleed, ambientNoise(dur, 0.004, 44));
  const expAt = (t) => {
    const next = rh.find((n) => n.t >= t - 0.15);
    return next ? new Set([next.p]) : new Set();
  };
  results.push(evaluate('NEG: iPad LH bleed only (Prelude)', audio, [], {
    expectedAt: expAt,
    ignoreAt: makeIpadTracker(lh),
  }));
}

// 5. POSITIVE: Real Salamander single notes C2..C7 in reverberant room + noise
{
  const pitches = [36, 43, 48, 55, 60, 64, 67, 72, 76, 79, 84, 91];
  const notes = pitches.map((p, i) => ({ t: 0.6 + i * 0.75, p, d: 0.55, v: i % 3 === 0 ? 0.42 : 0.75 }));
  const dur = 10.5;
  const audio = mix(addReverb(renderRealPiano(notes, dur)), ambientNoise(dur, 0.005, 55));
  results.push(evaluate('POS: Real piano C2–C7 (free play)', audio, notes));
}

// 6. POSITIVE: Slightly flat upright piano (-20 cents) in reverberant room
{
  const pitches = [48, 52, 55, 60, 62, 64, 67, 72, 74, 76];
  const notes = pitches.map((p, i) => ({ t: 0.6 + i * 0.7, p, d: 0.55, v: 0.7 }));
  const dur = 8.5;
  const audio = mix(addReverb(renderRealPiano(notes, dur, { detuneCents: -20 })), ambientNoise(dur, 0.005, 66));
  results.push(evaluate('POS: Detuned upright (-20 cents)', audio, notes));
}

// 7. POSITIVE: Bach Prelude in C bars 1–4 (RH real acoustic piano w/ sustain + iPad LH speaker bleed!)
{
  const sc = makeDemo('prelude');
  const lh = sc.notes.filter((n) => n.hand === 'L' && n.t < 12.6);
  const rh = sc.notes.filter((n) => n.hand === 'R' && n.t < 12.6);
  const dur = 13.5;
  const human = addReverb(renderRealPiano(rh, dur, { gain: 0.65, sustain: true }));
  const bleed = ipadSpeaker(renderRealPiano(lh, dur, { gain: 0.55 }), 0.30);
  const audio = mix(human, bleed, ambientNoise(dur, 0.004, 77));
  const expAt = (t) => {
    const s = new Set();
    for (const n of rh) if (n.t >= t - 0.12 && n.t <= t + 0.45) s.add(n.p);
    return s;
  };
  results.push(evaluate('POS: Prelude RH + sustain + LH bleed', audio, rh, {
    expectedAt: expAt,
    ignoreAt: makeIpadTracker(lh),
  }));
}

// 8. POSITIVE: Real Salamander 3- & 4-note chords with expected()
{
  const chords = [[60, 64, 67], [57, 60, 64], [53, 57, 60, 65], [55, 59, 62]];
  const notes = chords.flatMap((c, i) => c.map((p) => ({ t: 0.6 + i * 1.2, p, d: 0.85, v: 0.72 })));
  const dur = 6.0;
  const audio = mix(addReverb(renderRealPiano(notes, dur)), ambientNoise(dur, 0.005, 88));
  results.push(evaluate('POS: Real piano chords (3–4 notes)', audio, notes, {
    expectedAt: (t) => new Set(chords[Math.max(0, Math.min(3, Math.floor((t - 0.5) / 1.2)))]),
  }));
}

// 9. POSITIVE: Repeated same key while ringing with sustain pedal
{
  const notes = Array.from({ length: 8 }, (_, i) => ({ t: 0.6 + i * 0.42, p: 67, d: 0.35, v: 0.72 }));
  const dur = 4.6;
  const audio = mix(addReverb(renderRealPiano(notes, dur, { sustain: true })), ambientNoise(dur, 0.004, 99));
  results.push(evaluate('POS: Repeated G4 w/ sustain pedal', audio, notes, {
    expectedAt: () => new Set([67]),
  }));
}

// 10. POSITIVE: Quiet iPad mic (-22 dB, autoGainControl: false on a music stand)
{
  const pitches = [48, 55, 60, 64, 67, 72, 76, 79];
  const notes = pitches.map((p, i) => ({ t: 0.6 + i * 0.75, p, d: 0.55, v: 0.65 }));
  const dur = 7.2;
  // Real iPad mic with AGC off: piano at ~0.045 gain (RMS ~0.002-0.004) over ~0.0005 quiet room floor
  const audio = mix(addReverb(renderRealPiano(notes, dur, { gain: 0.045 })), ambientNoise(dur, 0.0005, 110));
  results.push(evaluate('POS: Quiet iPad mic (-22 dB, AGC off)', audio, notes));
}

// 11. POSITIVE: Human-rolled chords (fingers land 0 / +22 / +40 ms apart — how humans actually play chords!)
{
  const chords = [[60, 64, 67], [57, 60, 64], [53, 57, 60, 65], [55, 59, 62]];
  const staggers = [0, 0.022, 0.040, 0.055];
  const notes = chords.flatMap((c, i) => c.map((p, k) => ({ t: 0.6 + i * 1.3 + staggers[k], p, d: 0.9, v: 0.72 })));
  const dur = 6.5;
  const audio = mix(addReverb(renderRealPiano(notes, dur, { gain: 0.45 })), ambientNoise(dur, 0.003, 121));
  results.push(evaluate('POS: Human-rolled chords (0/+22/+40ms)', audio, notes, {
    expectedAt: (t) => new Set(chords[Math.max(0, Math.min(3, Math.floor((t - 0.5) / 1.3)))]),
  }));
}

// 12. POSITIVE: Acoustic piano with unison-string beating (+2 cents twin string) + free chords (no expected!)
{
  const chords = [[60, 64, 67], [55, 59, 62], [57, 60, 64]];
  const notes = chords.flatMap((c, i) => c.map((p, k) => ({ t: 0.6 + i * 1.2 + k * 0.018, p, d: 0.85, v: 0.70 })));
  const dur = 5.0;
  const s1 = renderRealPiano(notes, dur, { gain: 0.30, detuneCents: -10 });
  const s2 = renderRealPiano(notes, dur, { gain: 0.25, detuneCents: -7 }); // 3-cent unison chorus beating!
  const audio = mix(addReverb(mix(s1, s2)), ambientNoise(dur, 0.003, 132));
  results.push(evaluate('POS: Unison beating chords (free play)', audio, notes));
}

// 13. POSITIVE: Quiet iPad mic (-20 dB, AGC off) + human-rolled chords (the hardest real-world combo!)
{
  const chords = [[60, 64, 67], [57, 60, 64], [53, 57, 60, 65], [55, 59, 62]];
  const staggers = [0, 0.020, 0.038, 0.052];
  const notes = chords.flatMap((c, i) => c.map((p, k) => ({ t: 0.6 + i * 1.3 + staggers[k], p, d: 0.9, v: 0.65 })));
  const dur = 6.5;
  const audio = mix(addReverb(renderRealPiano(notes, dur, { gain: 0.05 })), ambientNoise(dur, 0.0005, 143));
  results.push(evaluate('POS: Quiet iPad + rolled chords (-20dB)', audio, notes, {
    expectedAt: (t) => new Set(chords[Math.max(0, Math.min(3, Math.floor((t - 0.5) / 1.3)))]),
  }));
}

// 14. POSITIVE: Wide-rolled 4-note chords (0 / +30 / +60 / +90 ms arpeggiated roll on acoustic piano)
{
  const chords = [[60, 64, 67, 72], [57, 60, 64, 69], [53, 57, 60, 65]];
  const staggers = [0, 0.030, 0.060, 0.090];
  const notes = chords.flatMap((c, i) => c.map((p, k) => ({ t: 0.6 + i * 1.4 + staggers[k], p, d: 0.9, v: 0.68 })));
  const dur = 5.5;
  const audio = mix(addReverb(renderRealPiano(notes, dur, { gain: 0.35 })), ambientNoise(dur, 0.002, 154));
  results.push(evaluate('POS: Wide-rolled 4-note chords (90ms)', audio, notes, {
    expectedAt: (t) => new Set(chords[Math.max(0, Math.min(2, Math.floor((t - 0.5) / 1.4)))]),
  }));
}

// ---------- Print Scorecard ----------
console.log('\nAcoustic NoteListener Benchmark (Real Salamander Samples + Adversarial Room Noise)');
console.log('='.repeat(106));
console.log(
  'Scenario'.padEnd(38),
  'Recall'.padStart(9),
  'Prec'.padStart(7),
  'FP'.padStart(5),
  'Ghost'.padStart(6),
  'FP/min'.padStart(8),
  'Lat(ms)'.padStart(8),
  '  Sample extras'
);
console.log('-'.repeat(106));
let negFP = 0, posTP = 0, posTgt = 0, posExtras = 0;
for (const r of results) {
  const recStr = r.recall == null ? '   n/a   ' : `${r.tp}/${r.targets} (${Math.round(r.recall)}%)`.padStart(9);
  const precStr = `${Math.round(r.precision)}%`.padStart(7);
  const latStr = r.medLat == null ? '   -   ' : `${Math.round(r.medLat)}ms`.padStart(8);
  console.log(
    r.name.padEnd(38),
    recStr,
    precStr,
    String(r.fp).padStart(5),
    String(r.ghosts).padStart(6),
    r.fpPerMin.toFixed(1).padStart(8),
    latStr,
    ' ',
    r.sampleFP.join(', ')
  );
  if (r.targets === 0) negFP += r.totalFP;
  else { posTP += r.tp; posTgt += r.targets; posExtras += r.totalFP; }
}
console.log('='.repeat(106));
console.log(`SUMMARY: Negative false positives = ${negFP} | Positive recall = ${posTP}/${posTgt} (${((100 * posTP) / posTgt).toFixed(1)}%) | Positive extra/ghost notes = ${posExtras}\n`);
