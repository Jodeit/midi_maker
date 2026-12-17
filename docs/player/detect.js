// Chords heard in a song's transcription, for songs with no chord sheet: so "Part" (Chords / + fills / Full)
// works for every song. One chord per beat at most, from major, minor, 7 and m7 chords on all 12 roots, chosen
// by a Viterbi pass that only changes chord when the notes clearly ask for it.
import { chroma, template, fit, HOP } from './align.js';

const QUAL = [['', 0], ['m', 0], ['7', 0.03], ['m7', 0.03]]; // name, small handicap so plain triads win ties
const SHARP = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
// Krumhansl-Kessler major profile, for a rough key (only used to spell chord names with sharps or flats)
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];

/**
 * notes: [{t,d,p,v}], beats: [{t}] (the song's beat grid). Returns [{ name, t, d }] (seconds), merged runs.
 * opts.change: cost of changing chord (default 0.35); higher = fewer changes.
 */
export function detectChords(notes, beats, opts = {}) {
  // first pass: any beat may change chord; then find where bars start (most changes) and run again
  // preferring changes on the bar line, then the half bar, so a fifth in the bass doesn't flip G into Dm mid-bar
  const first = detectPass(notes, beats, opts, null);
  if (opts.phase === false || first.chords.length < 4) return first.chords;
  const g = rephase(first.bt.map((t) => ({ t })), first.chords, 4);
  if (!g) return first.chords;
  const phase = g.beats.findIndex((b) => b.down);
  return detectPass(notes, beats, opts, phase).chords;
}

function detectPass(notes, beats, opts, phase) {
  if (!notes.length) return { chords: [], bt: [] };
  const duration = notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);
  let bt = (beats || []).map((b) => b.t).filter((t) => t >= 0 && t <= duration + 0.01);
  if (bt.length < 4) { bt = []; for (let t = 0; t <= duration; t += 0.5) bt.push(t); }
  if (bt[0] > 0.05) bt.unshift(0);
  const ch = chroma(notes, duration);
  const key = guessKey(ch);
  const names = key.flats ? FLAT : SHARP;
  const states = [];
  for (let r = 0; r < 12; r++) for (const [q, pen] of QUAL) states.push({ name: names[r] + q, pen, tp: template(names[r] + q) });
  const N = states.length, B = bt.length;
  // emission per beat: average fit over the frames of the beat (silent beats: every chord equal)
  const em = new Float32Array(B * (N + 1));
  for (let b = 0; b < B; b++) {
    const f0 = Math.floor(bt[b] / HOP), f1 = Math.max(f0 + 1, Math.floor((b + 1 < B ? bt[b + 1] : bt[b] + 0.5) / HOP));
    let energy = 0;
    for (let f = f0; f < f1 && f < ch.n; f++) energy += ch.E[f];
    for (let s = 0; s < N; s++) {
      let e = 0, k = 0;
      for (let f = f0; f < f1 && f < ch.n; f++) if (ch.E[f] >= 0.05) { e += fit(ch, f, states[s].tp); k++; }
      em[b * (N + 1) + s] = (k ? e / k : 0.3) - states[s].pen;
    }
    em[b * (N + 1) + N] = energy < 0.05 * (f1 - f0) ? 0.6 : 0.05; // "no chord" for silence
  }
  const base = opts.change ?? 0.35, S = N + 1;
  const costAt = (b) => phase == null ? base : (b - phase) % 4 === 0 ? base * 0.8 : (b - phase) % 2 === 0 ? base * 1.4 : base * 2.2;
  let prev = new Float32Array(S), cur = new Float32Array(S);
  const back = new Int16Array(B * S);
  for (let s = 0; s < S; s++) prev[s] = em[s];
  for (let b = 1; b < B; b++) {
    let best = -1e9, bi = 0;
    for (let s = 0; s < S; s++) if (prev[s] > best) { best = prev[s]; bi = s; }
    const change = costAt(b);
    for (let s = 0; s < S; s++) {
      const stay = prev[s], move = best - change;
      if (stay >= move) { cur[s] = stay; back[b * S + s] = s; } else { cur[s] = move; back[b * S + s] = bi; }
      cur[s] += em[b * S + s];
    }
    [prev, cur] = [cur, prev];
  }
  let s = 0; for (let k = 1; k < S; k++) if (prev[k] > prev[s]) s = k;
  const path = new Array(B);
  for (let b = B - 1; b >= 0; b--) { path[b] = s; s = b ? back[b * S + s] : s; }
  const out = [];
  for (let b = 0; b < B; b++) {
    const end = b + 1 < B ? bt[b + 1] : Math.max(duration, bt[b] + 0.5);
    if (path[b] === N) continue;
    const name = states[path[b]].name, last = out[out.length - 1];
    if (last && last.name === name && Math.abs(last.t + last.d - bt[b]) < 1e-6) last.d = end - last.t;
    else out.push({ name, t: bt[b], d: end - bt[b] });
  }
  return { chords: out, bt };
}

function guessKey(ch) {
  const tot = new Float64Array(12);
  for (let f = 0; f < ch.n; f++) for (let i = 0; i < 12; i++) tot[i] += ch.C[f * 12 + i];
  let best = 0, bs = -Infinity;
  for (let k = 0; k < 12; k++) {
    let s = 0; for (let i = 0; i < 12; i++) s += tot[(i + k) % 12] * MAJOR[i];
    if (s > bs) { bs = s; best = k; }
  }
  return { tonic: best, flats: [5, 10, 3, 8, 1, 6].includes(best) };
}

/**
 * Bars start on the beat where most chords change. bars/beats come from the song's grid ({ t, down }).
 * Returns { bars, beats } re-phased, or null when there is nothing to go by.
 */
export function rephase(beats, chords, perBar = 4) {
  if (!beats?.length || !chords?.length) return null;
  const bt = beats.map((b) => b.t);
  const near = (t) => { let lo = 0, hi = bt.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (bt[m] < t) lo = m + 1; else hi = m; }
    return lo > 0 && Math.abs(bt[lo - 1] - t) < Math.abs(bt[lo] - t) ? lo - 1 : lo; };
  const votes = new Array(perBar).fill(0);
  for (const c of chords) { const i = near(c.t); if (Math.abs(bt[i] - c.t) < 0.2) votes[i % perBar] += 1; }
  const phase = votes.indexOf(Math.max(...votes));
  if (!votes[phase]) return null;
  const outBeats = bt.map((t, i) => ({ t, down: (i - phase) % perBar === 0 }));
  const bars = []; let n = 1;
  outBeats.forEach((b) => { if (b.down) bars.push({ t: b.t, n: n++ }); });
  return { bars, beats: outBeats };
}
