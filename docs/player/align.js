// Line a chord sheet up with a song's transcription (the notes Make MIDI heard in the recording).
// Each 0.1 s frame of the transcription becomes a 12-note "chroma" (how much of each pitch class sounds, low notes
// counted again as the bass). The chords, in the sheet's order, are matched to the frames with a left-to-right
// Viterbi pass: every chord lasts at least a moment, none is skipped, and nothing may go backwards.
import { parseChord } from './import-chords.js';

export const HOP = 0.1;

/** notes -> { n (frames), C: Float32Array(n*12) all notes, B: Float32Array(n*12) bass, E: energy per frame } */
export function chroma(notes, duration) {
  const n = Math.max(1, Math.ceil(duration / HOP) + 1);
  const C = new Float32Array(n * 12), B = new Float32Array(n * 12), E = new Float32Array(n);
  for (const x of notes) {
    const a = Math.max(0, Math.floor(x.t / HOP)), b = Math.min(n - 1, Math.ceil((x.t + Math.max(x.d, 0.1)) / HOP));
    const pc = ((x.p % 12) + 12) % 12, v = x.v ?? 0.7;
    for (let f = a; f <= b; f++) {
      const w = v * Math.exp(-Math.max(0, f * HOP - x.t) / 1.5); // a struck note counts most when it starts
      C[f * 12 + pc] += w; E[f] += w;
      if (x.p < 55) B[f * 12 + pc] += w;
    }
  }
  return { n, C, B, E };
}

/** Chord -> pitch-class template (root strongest) and its bass pitch class. */
export function template(sym, shift = 0) {
  const ch = parseChord(sym);
  if (!ch) return null;
  const T = new Float32Array(12);
  for (const t of ch.tones) T[(ch.root + t + shift + 120) % 12] = Math.max(T[(ch.root + t + shift + 120) % 12], t % 12 === 0 ? 1 : 0.8);
  let norm = 0; for (const x of T) norm += x * x; norm = Math.sqrt(norm);
  for (let i = 0; i < 12; i++) T[i] /= norm;
  return { T, bass: (ch.bass + shift + 120) % 12 };
}

/** How well frame f fits a chord template, 0..1 (silence: a neutral 0.3). */
export function fit(ch, f, tp) {
  let c = 0, nc = 0, b = 0, nb = 0;
  for (let i = 0; i < 12; i++) {
    const x = ch.C[f * 12 + i]; c += x * tp.T[i]; nc += x * x;
    const y = ch.B[f * 12 + i]; nb += y; if (i === tp.bass) b = y;
  }
  if (nc < 1e-6) return 0.3;
  const cos = c / Math.sqrt(nc);
  return nb > 1e-6 ? 0.75 * cos + 0.25 * (b / nb) : cos;
}

/**
 * names: chord symbols in order. notes: the song's notes. Returns [{ t, d }] for each chord (seconds), or null.
 * opts: { shift (semitones the sheet is transposed by), prior: [t...] expected starts (seconds) to stay near,
 *         minDur (s, default 0.6) }
 */
export function alignChords(names, notes, opts = {}) {
  if (!names.length || !notes.length) return null;
  const duration = notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);
  const ch = chroma(notes, duration);
  const tps = names.map((s) => template(s, opts.shift || 0));
  const minF = Math.max(2, Math.round((opts.minDur ?? 0.6) / HOP));
  const N = names.length, S = N * minF + 2; // state 0 = before the first chord, S-1 = after the last
  const nF = ch.n;
  // the emission of each chord per frame (computed once), with an optional pull toward expected times
  const em = new Float32Array(N * nF);
  for (let i = 0; i < N; i++) for (let f = 0; f < nF; f++) {
    let e = tps[i] ? fit(ch, f, tps[i]) : 0.3;
    if (opts.prior) e -= 0.25 * Math.min(1, Math.abs(f * HOP - opts.prior[i]) / 6);
    em[i * nF + f] = e;
  }
  const quiet = (f) => (ch.E[f] < 0.05 ? 0.9 : 0.12);
  // Viterbi over sub-states: chord i, step k (0..minF-1); step minF-1 may stay.
  let prev = new Float32Array(S).fill(-1e9), cur = new Float32Array(S);
  const back = new Int32Array(S * nF);
  prev[0] = quiet(0); prev[1] = em[0];
  for (let f = 1; f < nF; f++) {
    cur.fill(-1e9);
    for (let s = 0; s < S; s++) {
      // states run in a line: each comes from the one before; only "before", "after" and a chord's last step may stay
      const k = s === 0 || s === S - 1 ? -1 : (s - 1) % minF;
      const canStay = k === -1 || k === minF - 1;
      let best = canStay ? prev[s] : -1e9, from = s;
      if (s > 0) {
        const adv = prev[s - 1] - (k === 0 ? 0.05 : 0);
        if (adv > best) { best = adv; from = s - 1; }
      }
      if (best <= -1e8) continue;
      const i = k === -1 ? -1 : Math.floor((s - 1) / minF);
      cur[s] = best + (i < 0 ? quiet(f) : em[i * nF + f]);
      back[s * nF + f] = from;
    }
    [prev, cur] = [cur, prev];
  }
  // end in the "after" state or the last chord's final step
  let s = prev[S - 1] >= prev[S - 2] ? S - 1 : S - 2;
  const starts = new Array(N).fill(null);
  for (let f = nF - 1; f >= 0; f--) {
    if (s > 0 && s < S - 1 && (s - 1) % minF === 0) starts[Math.floor((s - 1) / minF)] = f * HOP;
    s = f ? back[s * nF + f] : s;
  }
  if (starts.some((x) => x == null)) return null;
  return snapToOnsets(starts, notes, duration);
}

/** Move each chord start onto the nearest bass (else any) note onset within 0.3 s. */
function snapToOnsets(starts, notes, duration) {
  const ons = [...new Set(notes.filter((n) => n.p < 55).map((n) => Math.round(n.t * 100) / 100))].sort((a, b) => a - b);
  const all = [...new Set(notes.map((n) => Math.round(n.t * 100) / 100))].sort((a, b) => a - b);
  const near = (arr, t) => { let b = null; for (const x of arr) if (Math.abs(x - t) <= 0.3 && (b == null || Math.abs(x - t) < Math.abs(b - t))) b = x; return b; };
  const out = starts.map((t) => near(ons, t) ?? near(all, t) ?? t);
  for (let i = 1; i < out.length; i++) if (out[i] <= out[i - 1] + 0.2) out[i] = Math.max(starts[i], out[i - 1] + 0.2);
  return out.map((t, i) => ({ t, d: (i + 1 < out.length ? out[i + 1] : Math.max(duration, t + 1)) - t }));
}

/**
 * Timed chords (e.g. from an official UG tab, timed on UG's own recording) -> the shift in seconds that best
 * fits them to this song's transcription, searching ±range s. Returns { offset, score, base } (base = no shift).
 */
export function bestOffset(timed, notes, range = 12, shift = 0) {
  if (!timed.length || !notes.length) return { offset: 0, score: 0, base: 0 };
  const duration = notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);
  const ch = chroma(notes, duration);
  const tps = timed.map((c) => template(c.name, shift));
  const score = (off) => {
    let s = 0, w = 0;
    timed.forEach((c, i) => {
      if (!tps[i]) return;
      for (let t = c.t + off; t < c.t + off + c.d; t += HOP) {
        const f = Math.round(t / HOP);
        if (f < 0 || f >= ch.n || ch.E[f] < 0.05) continue;
        s += fit(ch, f, tps[i]); w++;
      }
    });
    return w ? s / w : 0;
  };
  let best = { offset: 0, score: score(0) };
  const base = best.score;
  for (let off = -range; off <= range + 1e-9; off += HOP) {
    const sc = score(off);
    if (sc > best.score + 1e-6) best = { offset: Math.round(off * 100) / 100, score: sc };
  }
  return { ...best, base };
}
