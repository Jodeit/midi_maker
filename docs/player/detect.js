// Chords heard in a song's transcription or separated audio stems, for songs with no chord sheet: so "Part"
// (Chords / + fills / Full) works for every song — including organ, synth, brass and guitar tracks that a
// piano-only transcriber misses. One chord per beat at most, from major, minor, 7 and m7 chords on all 12
// roots, chosen by a Viterbi pass that only changes chord when the harmony clearly asks for it.
import { chroma, template, fit, HOP } from './align.js';

const QUAL = [['', 0], ['m', 0], ['7', 0.03], ['m7', 0.03]]; // name, small handicap so plain triads win ties
const SHARP = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
// Krumhansl-Kessler major profile, for a rough key (only used to spell chord names with sharps or flats)
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];

// Precomputed Hann window + bit-reversal + twiddle tables for N=4096 radix-2 FFT.
const FFT_N = 4096;
let fftTables = null;
function getFftTables() {
  if (fftTables) return fftTables;
  const N = FFT_N, win = new Float32Array(N), rev = new Uint16Array(N);
  const cos = new Float32Array(N >> 1), sin = new Float32Array(N >> 1);
  const bits = Math.log2(N);
  for (let i = 0; i < N; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    let x = i, r = 0;
    for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  for (let i = 0; i < (N >> 1); i++) {
    const a = (-2 * Math.PI * i) / N;
    cos[i] = Math.cos(a); sin[i] = Math.sin(a);
  }
  fftTables = { win, rev, cos, sin };
  return fftTables;
}

function fftInPlace(re, im, { rev, cos, sin }) {
  const N = re.length;
  for (let i = 0; i < N; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let i = 0; i < N; i += size) {
      for (let j = 0, tw = 0; j < half; j++, tw += step) {
        const k = i + j, l = k + half;
        const wr = cos[tw], wi = sin[tw];
        const tr = wr * re[l] - wi * im[l], ti = wr * im[l] + wi * re[l];
        re[l] = re[k] - tr; im[l] = im[k] - ti;
        re[k] += tr; im[k] += ti;
      }
    }
  }
}

/**
 * Audio chroma from separated Demucs parts ({ piano, other, guitar, bass } or fallback band/song),
 * returning the same { n, C, B, E } shape as align.js chroma(notes, duration) at HOP = 0.1 s.
 * Decimates to ~8 kHz before N=4096 FFT (~1.95 Hz/bin) so low bass fundamentals like D2 (73.4 Hz)
 * and G1/G2 (49/98 Hz) resolve cleanly without bin blind spots, and subtracts each frame's spectral
 * floor so subtle Rhodes/organ/guitar chord changes stand out clearly for Viterbi decoding.
 */
export async function audioChromaAsync(parts, rate, duration = 0, gone = () => false) {
  if (!parts || !rate) return null;
  const harmonic = ['piano', 'other', 'guitar'].map((k) => parts[k]).filter((x) => x && x.length);
  const bassStem = parts.bass && parts.bass.length ? parts.bass : null;
  const fallback = !harmonic.length ? (parts.band || parts.song || null) : null;
  const srcs = harmonic.length ? harmonic : (fallback ? [fallback] : []);
  if (!srcs.length && !bassStem) return null;

  const sampleLen = Math.max(
    duration > 0 ? Math.ceil(duration * rate) : 0,
    ...srcs.map((x) => x.length),
    bassStem ? bassStem.length : 0,
  );
  // Anti-aliased decimation to ~8 kHz gives ~1.95 Hz/bin at N=4096 (vs 7.8 Hz/bin at 32 kHz),
  // eliminating bass pitch-class blind spots while keeping all chord harmonics up to 2.1 kHz.
  const dec = Math.max(1, Math.round(rate / 8000));
  const dRate = rate / dec;
  const dLen = Math.floor(sampleLen / dec);
  if (dLen < 512) return null;

  const hBuf = new Float32Array(dLen);
  const bBuf = bassStem ? new Float32Array(dLen) : null;
  const inv = 1 / (32768 * dec);
  for (let i = 0; i < dLen; i++) {
    const base = i * dec;
    let hs = 0, bs = 0;
    for (let k = 0; k < dec; k++) {
      const idx = base + k;
      for (let s = 0; s < srcs.length; s++) { const a = srcs[s]; if (idx < a.length) hs += a[idx]; }
      if (bassStem && idx < bassStem.length) bs += bassStem[idx];
    }
    hBuf[i] = (hs + bs * 0.45) * inv;
    if (bBuf) bBuf[i] = bs * inv;
  }

  const hopS = Math.round(dRate * HOP);
  const n = Math.max(1, Math.ceil(dLen / hopS));
  const C = new Float32Array(n * 12), B = new Float32Array(n * 12), E = new Float32Array(n);
  const tbl = getFftTables();
  const re = new Float32Array(FFT_N), im = new Float32Array(FFT_N);
  const bRe = bBuf ? new Float32Array(FFT_N) : null, bIm = bBuf ? new Float32Array(FFT_N) : null;

  // Map FFT bins [45 Hz .. 2100 Hz] to pitch classes with tuning tolerance (handles Leslie vibrato / Rhodes).
  const minK = Math.max(1, Math.floor((45 * FFT_N) / dRate));
  const maxK = Math.min((FFT_N >> 1) - 1, Math.ceil((2100 * FFT_N) / dRate));
  const bassMaxK = Math.min(maxK, Math.ceil((200 * FFT_N) / dRate));
  const binPc = new Int8Array(maxK + 1).fill(-1);
  const binW = new Float32Array(maxK + 1);
  const bassFw = new Float32Array(bassMaxK + 1);
  for (let k = minK; k <= maxK; k++) {
    const f = (k * dRate) / FFT_N;
    const midi = 69 + 12 * Math.log2(f / 440);
    const nearest = Math.round(midi);
    const cents = (midi - nearest) * 100;
    if (Math.abs(cents) > 42) continue;
    binPc[k] = ((nearest % 12) + 12) % 12;
    binW[k] = Math.exp(-0.5 * (cents / 28) ** 2);
    if (k <= bassMaxK) bassFw[k] = f <= 145 ? 1.0 : 0.45;
  }

  let t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const tmp = new Float32Array(12);
  const bTmp = new Float32Array(12);
  for (let f = 0; f < n; f++) {
    const center = f * hopS, start = center - (FFT_N >> 1);
    let sq = 0;
    for (let i = 0; i < FFT_N; i++) {
      const idx = start + i;
      const v = idx >= 0 && idx < dLen ? hBuf[idx] : 0;
      sq += v * v;
      re[i] = v * tbl.win[i];
      im[i] = 0;
      if (bRe) {
        const bv = idx >= 0 && idx < dLen ? bBuf[idx] : 0;
        bRe[i] = bv * tbl.win[i];
        bIm[i] = 0;
      }
    }
    E[f] = Math.sqrt(sq / FFT_N);
    fftInPlace(re, im, tbl);
    const off = f * 12;
    tmp.fill(0);
    if (!bRe) bTmp.fill(0);
    for (let k = minK; k <= maxK; k++) {
      const pc = binPc[k];
      if (pc < 0) continue;
      const m = Math.hypot(re[k], im[k]);
      tmp[pc] += Math.pow(m, 0.85) * binW[k];
      if (!bRe && k <= bassMaxK) bTmp[pc] += m * m * binW[k] * bassFw[k];
    }
    // Subtract background bleed floor (35th percentile of 12 pitch classes) for strong chord contrast.
    const s12 = Float32Array.from(tmp).sort();
    const floor = s12[4] * 0.85;
    for (let p = 0; p < 12; p++) C[off + p] = Math.max(0, tmp[p] - floor);

    if (bRe) {
      fftInPlace(bRe, bIm, tbl);
      bTmp.fill(0);
      for (let k = minK; k <= bassMaxK; k++) {
        const pc = binPc[k];
        if (pc < 0) continue;
        const m = Math.hypot(bRe[k], bIm[k]);
        bTmp[pc] += m * m * binW[k] * bassFw[k];
      }
    }
    const bs12 = Float32Array.from(bTmp).sort();
    const bFloor = bs12[6];
    for (let p = 0; p < 12; p++) B[off + p] = Math.max(0, bTmp[p] - bFloor);

    if ((f & 31) === 31) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - t0 > 14) {
        await new Promise((r) => setTimeout(r, 0));
        if (gone()) return null;
        t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      }
    }
  }
  // Normalize frame energy relative to the song's 90th-percentile RMS so silence (< 0.05) matches align.js.
  const sorted = Float32Array.from(E).sort();
  const ref = sorted[Math.floor(sorted.length * 0.9)] || 1;
  const invRef = ref > 1e-6 ? 1 / ref : 0;
  for (let f = 0; f < n; f++) E[f] *= invRef;
  return { n, C, B, E };
}

/**
 * notes: [{t,d,p,v}], beats: [{t}] (the song's beat grid). Returns [{ name, t, d }] (seconds), merged runs.
 * opts.change: cost of changing chord (default 0.35); higher = fewer changes.
 * opts.chroma: optional precomputed { n, C, B, E } (e.g. from audioChromaAsync).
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
  const pre = opts.chroma || null;
  if (!pre && !notes.length) return { chords: [], bt: [] };
  const noteDur = notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);
  const duration = Math.max(noteDur, pre ? (pre.n - 1) * HOP : 0, opts.duration || 0);
  let bt = (beats || []).map((b) => b.t).filter((t) => t >= 0 && t <= duration + 0.01);
  if (bt.length < 4) { bt = []; for (let t = 0; t <= duration; t += 0.5) bt.push(t); }
  if (bt[0] > 0.05) bt.unshift(0);
  const ch = pre || chroma(notes, duration);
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
