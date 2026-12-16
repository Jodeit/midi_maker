// The song's own beat and time signature, worked out from its notes.
//
// Songs made on the iPad come with a made-up grid (a steady 90 bpm, 4 beats to a bar) that knows nothing of the
// recording, and every song made from a recording was taken to be in 4/4. Here the transcribed notes stand in for
// the recording: their onsets give an onset-strength curve, its autocorrelation the tempo, and a dynamic-programming
// beat tracker (Ellis 2007) the beats themselves. Then the beats that start bars stand out: the bass moves and the
// harmony changes there. Comparing how strongly every 3rd and every 4th beat stand out gives 3/4 or 4/4, and where
// they stand out gives bar 1.
//
// gridKind() decides whether a score's grid is worth keeping: a tab or chord sheet's own bars, a MIDI file with a
// time signature other than 4/4, or a MIDI file whose notes sit on its own beat grid (written music, not a
// transcription) are kept as they are.

const FPS = 50; // onset curve frames per second

/** Onset strength per frame: every onset adds its loudness (bass notes count more, chords a little more). */
export function onsetCurve(notes, duration) {
  const n = Math.max(1, Math.ceil(duration * FPS) + FPS);
  const env = new Float32Array(n);
  for (const x of notes) {
    const i = Math.round(x.t * FPS);
    if (i < 0 || i >= n) continue;
    env[i] += (0.4 + (x.v ?? 0.7)) * (x.p < 55 ? 1.5 : 1);
  }
  // compress (a big chord is not ten times a beat) and smear over ±2 frames
  const out = new Float32Array(n);
  const k = [0.25, 0.6, 1, 0.6, 0.25];
  for (let i = 0; i < n; i++) {
    if (!env[i]) continue;
    const v = Math.log1p(env[i]);
    for (let j = -2; j <= 2; j++) if (i + j >= 0 && i + j < n) out[i + j] += v * k[j + 2];
  }
  return out;
}

/** Frames per beat: the autocorrelation peak, weighted towards ~110 bpm (a log-Gaussian, about an octave wide). */
export function tempoOf(env) {
  const lo = Math.round((60 / 200) * FPS), hi = Math.round((60 / 45) * FPS);
  let mean = 0; for (const v of env) mean += v; mean /= env.length || 1;
  const x = Float32Array.from(env, (v) => v - mean);
  const ac = new Float32Array(hi + 2);
  for (let lag = lo - 1; lag <= hi + 1; lag++) { let s = 0; for (let i = lag; i < x.length; i++) s += x[i] * x[i - lag]; ac[lag] = s; }
  const pref = (60 / 110) * FPS;
  let best = 0, bestLag = Math.round(pref);
  for (let lag = lo; lag <= hi; lag++) {
    const w = Math.exp(-0.5 * (Math.log2(lag / pref) / 0.9) ** 2);
    const v = ac[lag] * w;
    if (v > best) { best = v; bestLag = lag; }
  }
  // sub-frame peak
  const a = ac[bestLag - 1], b = ac[bestLag], c = ac[bestLag + 1], d = a - 2 * b + c;
  return d < 0 ? bestLag + 0.5 * (a - c) / d : bestLag;
}

/** Beat times (s) through the onset curve: Ellis' dynamic programme, beats about `period` frames apart. */
export function trackBeats(env, period, tight = 100) {
  const n = env.length;
  let sd = 0, m = 0; for (const v of env) m += v; m /= n || 1;
  for (const v of env) sd += (v - m) ** 2; sd = Math.sqrt(sd / (n || 1)) || 1;
  const loc = Float32Array.from(env, (v) => v / sd);
  const score = new Float32Array(n), back = new Int32Array(n).fill(-1);
  const pMin = Math.round(period / 2), pMax = Math.round(period * 2);
  for (let i = 0; i < n; i++) {
    let best = -Infinity, arg = -1;
    for (let j = i - pMax; j <= i - pMin; j++) {
      if (j < 0) continue;
      const v = score[j] - tight * Math.log((i - j) / period) ** 2;
      if (v > best) { best = v; arg = j; }
    }
    score[i] = loc[i] + (arg >= 0 ? best : 0);
    back[i] = arg;
  }
  // the end: the best score in the last beat with onsets
  let last = n - 1; while (last > 0 && env[last] === 0) last--;
  let i = last, top = -Infinity;
  for (let j = Math.max(0, last - Math.round(period)); j <= last; j++) if (score[j] > top) { top = score[j]; i = j; }
  const out = [];
  while (i >= 0) { out.push(i / FPS); i = back[i]; }
  return out.reverse();
}

/** Steady beats before the first and after the last, so the grid covers the whole song. */
function extend(times, duration) {
  if (times.length < 2) return times;
  const step = (a, b) => b - a;
  const head = [], tail = [];
  const s0 = step(times[0], times[Math.min(4, times.length - 1)]) / Math.min(4, times.length - 1);
  for (let t = times[0] - s0; t > -s0 * 0.5; t -= s0) head.unshift(Math.max(0, t));
  if (head.length && head[0] < 0.02 && times[0] - head[0] < s0 * 0.5) head.shift();
  const k = Math.min(4, times.length - 1), s1 = step(times[times.length - 1 - k], times[times.length - 1]) / k;
  for (let t = times[times.length - 1] + s1; t < duration + s1; t += s1) tail.push(t);
  return [...head, ...times, ...tail];
}

/** How much each beat sounds like the start of a bar: bass onset on it, and how much the harmony changes there. */
export function accents(notes, bt) {
  const nb = bt.length;
  const bass = new Float32Array(nb), all = new Float32Array(nb), change = new Float32Array(nb);
  const near = (t) => {
    let lo = 0, hi = nb - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (bt[m] < t) lo = m + 1; else hi = m; }
    if (lo > 0 && Math.abs(bt[lo - 1] - t) < Math.abs(bt[lo] - t)) lo--;
    return lo;
  };
  const chroma = Array.from({ length: nb }, () => new Float32Array(12));
  for (const x of notes) {
    const i = near(x.t);
    const len = i + 1 < nb ? bt[i + 1] - bt[i] : bt[i] - bt[Math.max(0, i - 1)] || 0.5;
    if (Math.abs(x.t - bt[i]) < 0.2 * len) {
      const w = (0.4 + (x.v ?? 0.7));
      all[i] += w;
      if (x.p < 55) bass[i] += w;
    }
    // what sounds during each beat (for harmony changes)
    const end = x.t + x.d;
    for (let j = Math.max(0, near(x.t) - 1); j < nb && bt[j] < end; j++) {
      const a = bt[j], b = j + 1 < nb ? bt[j + 1] : a + len;
      const over = Math.min(b, end) - Math.max(a, x.t);
      if (over > 0) chroma[j][x.p % 12] += over * (x.p < 55 ? 2 : 1);
    }
  }
  const unit = (v) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; return v.map((x) => x / s); };
  // a change: the next two beats against the two before
  for (let i = 1; i < nb; i++) {
    const before = new Float32Array(12), after = new Float32Array(12);
    for (let k = 0; k < 12; k++) { before[k] = chroma[i - 1][k] + (i > 1 ? chroma[i - 2][k] : 0); after[k] = chroma[i][k] + (i + 1 < nb ? chroma[i + 1][k] : 0); }
    const A = unit(before), B = unit(after);
    let dot = 0; for (let k = 0; k < 12; k++) dot += A[k] * B[k];
    change[i] = 1 - dot;
  }
  const norm = (v) => { let m = 0; for (const x of v) m += x; m /= nb || 1; return v.map((x) => (m ? x / m : 0)); };
  const b = norm(bass), a = norm(all), c = norm(change);
  return Float32Array.from({ length: nb }, (_, i) => b[i] + 0.5 * a[i] + 1.5 * c[i]);
}

/** How strongly every `per`-th beat stands out, at its best phase: { s, phase }. */
function comb(acc, per) {
  let mean = 0; for (const x of acc) mean += x; mean /= acc.length || 1;
  let best = -Infinity, phase = 0;
  for (let p = 0; p < per; p++) {
    let s = 0, k = 0;
    for (let i = p; i < acc.length; i += per) { s += acc[i]; k++; }
    const v = k ? s / k - mean : 0;
    if (v > best) { best = v; phase = p; }
  }
  return { s: best, phase };
}

/**
 * Beats per bar (3 or 4) and which beat starts bar 1, from the notes on a beat grid (times). 4 unless 3 clearly
 * fits better. Returns { bpb, phase, three, four } (the comb strengths, for tests and tuning).
 */
export function detectMeter(notes, bt) {
  if (bt.length < 16 || notes.length < 16) return { bpb: 4, phase: 0, three: 0, four: 0 };
  const acc = accents(notes, bt);
  const c3 = comb(acc, 3), c4 = comb(acc, 4), c6 = comb(acc, 6), c8 = comb(acc, 8);
  // a bar of 3 also shows every 6th beat, a bar of 4 every 8th
  const three = c3.s + 0.5 * c6.s, four = c4.s + 0.5 * c8.s;
  if (three > 1.25 * four && c3.s > 0.25) return { bpb: 3, phase: c3.phase, three, four };
  return { bpb: 4, phase: c4.phase, three, four };
}

/** { bars, beats } for beat times with `bpb` beats to a bar, bar 1 at beat index `phase` (a pickup before it). */
export function barGrid(bt, bpb, phase = 0) {
  phase = ((phase % bpb) + bpb) % bpb;
  const beats = bt.map((t, i) => ({ t, down: (i - phase) % bpb === 0 }));
  const bars = [];
  let n = 1;
  beats.forEach((b) => { if (b.down) bars.push({ t: b.t, n: n++ }); });
  return { bars, beats };
}

/**
 * Where a score's grid comes from: 'kept' (its own bars are right: a tab, a sheet, a written-out MIDI file),
 * 'beats' (beats follow the recording, but 4/4 was assumed: Mac-made songs) or 'none' (a made-up steady grid).
 * midi: { sigs: [num/den...], tempos: count, onGrid: share of onsets on the file's 16th grid } from import-midi.
 */
export function gridKind(score) {
  if (score.sheet || score.drill || score.demo) return 'kept';
  const m = score.midi;
  if (!m) return 'kept';
  if (m.sigs.some((s) => s !== '4/4')) return 'kept';
  if (m.onGrid > 0.8) return 'kept';
  return m.tempos > 1 ? 'beats' : 'none';
}

/**
 * The song on its own beat: a new grid for a made-up one, and 3 or 4 beats to a bar for an assumed 4/4.
 * Returns the score with { beats, bars, meter: { bpb, phase, auto: true, kind } }, or the score unchanged.
 */
export function regrid(score) {
  const kind = gridKind(score);
  if (kind === 'kept') return score;
  let bt = (score.beats || []).map((b) => b.t);
  if (kind === 'none') {
    const env = onsetCurve(score.notes, score.duration);
    const period = tempoOf(env);
    const found = trackBeats(env, period);
    if (found.length < 8) return score;
    bt = extend(found, score.duration);
  }
  if (bt.length < 8) return score;
  const m = detectMeter(score.notes, bt);
  const g = barGrid(bt, m.bpb, m.phase);
  return { ...score, ...g, meter: { bpb: m.bpb, phase: m.phase, auto: true, kind } };
}

/** Beats per bar of a score's grid: the most common gap between bars (in beats). */
export function barLengthOf(score) {
  const beats = score.beats || [], bars = score.bars || [];
  if (bars.length < 3) return 4;
  const counts = [];
  let bi = 0;
  for (let i = 0; i + 1 < Math.min(bars.length, 40); i++) {
    while (bi < beats.length && beats[bi].t < bars[i].t - 1e-6) bi++;
    let k = 0; while (bi + k < beats.length && beats[bi + k].t < bars[i + 1].t - 1e-6) k++;
    counts.push(k);
  }
  counts.sort((a, b) => a - b);
  return counts[counts.length >> 1] || 4;
}

/**
 * Your own time signature on top (Time on the score page): `bpb` beats to a bar, bar 1 moved `shift` beats.
 * The beats stay where they are; only the bar lines move.
 */
export function withMeter(score, o) {
  if (!o || !score.beats?.length) return score;
  const first = Math.max(0, score.beats.findIndex((b) => b.down));
  const g = barGrid(score.beats.map((b) => b.t), o.bpb, first + (o.shift || 0));
  return { ...score, ...g, meter: { ...(score.meter || {}), bpb: o.bpb, shift: o.shift || 0, auto: false } };
}
