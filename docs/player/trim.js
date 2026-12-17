// Trim: measures you cut out of a song (Edit > Cut measures). Cuts are kept per song as time ranges in the
// song's own seconds ([{ a, b }]), so the original is never changed. Everything after a cut moves earlier by
// its length: notes, chords, lyrics, beats and bars here, and the recording in backing.js (cutSamples), so the
// notes and the music stay together. Edit mode shows the whole song again, with the cuts marked.
// Pure helpers, no DOM.

const EPS = 1e-6;

/** Sorted, merged, sensible cuts from anything stored ([[a, b]] or [{ a, b }]). */
export function normCuts(list) {
  const cuts = (Array.isArray(list) ? list : [])
    .map((c) => (Array.isArray(c) ? { a: +c[0], b: +c[1] } : { a: +c?.a, b: +c?.b }))
    .filter((c) => isFinite(c.a) && isFinite(c.b) && c.b - c.a > 0.01)
    .map((c) => ({ a: Math.max(0, c.a), b: c.b }))
    .sort((x, y) => x.a - y.a);
  const out = [];
  for (const c of cuts) {
    const last = out[out.length - 1];
    if (last && c.a <= last.b + 0.01) last.b = Math.max(last.b, c.b);
    else out.push({ ...c });
  }
  return out;
}

/** Seconds taken out in all. */
export const cutLength = (cuts) => cuts.reduce((s, c) => s + c.b - c.a, 0);

/** The cut that time t (song seconds) falls in, or null. */
export const cutAt = (t, cuts) => cuts.find((c) => t >= c.a - EPS && t < c.b - EPS) || null;

/** Song time -> trimmed time. A time inside a cut lands where the cut is. */
export function toCut(t, cuts) {
  let s = t;
  for (const c of cuts) {
    if (t >= c.b) s -= c.b - c.a;
    else if (t > c.a) s -= t - c.a;
    else break;
  }
  return s;
}

/** Trimmed time -> song time. Right at a cut, the time just after it (where the music goes on). */
export function fromCut(t, cuts) {
  let o = t;
  for (const c of cuts) {
    if (c.a <= o + EPS) o += c.b - c.a;
    else break;
  }
  return o;
}

/** The first cut starting after t, else Infinity (a note that runs into a cut ends there). */
const nextCutStart = (t, cuts) => { for (const c of cuts) if (c.a > t + EPS) return c.a; return Infinity; };

/** A score with the cuts taken out. Notes keep their song time in t0 (edits and fingers find them by it). */
export function cutScore(sc, cuts) {
  if (!cuts?.length) return sc;
  const notes = [];
  for (const n of sc.notes) {
    if (cutAt(n.t, cuts)) continue;
    const end = Math.min(n.t + n.d, nextCutStart(n.t, cuts));
    const t = toCut(n.t, cuts);
    notes.push({ ...n, t, d: Math.max(0.03, toCut(end, cuts) - t), t0: n.t0 ?? n.t });
  }
  const out = { ...sc, notes, cuts, lyrics0: sc.lyrics0 || sc.lyrics };
  const grid = (list) => list && list.filter((b) => !cutAt(b.t, cuts)).map((b) => ({ ...b, t: toCut(b.t, cuts) }));
  out.beats = grid(sc.beats);
  out.bars = grid(sc.bars)?.map((b, i) => ({ ...b, n: i + 1 }));
  if (sc.chords) out.chords = cutChords(sc.chords, cuts);
  if (sc.lyrics) out.lyrics = cutLyrics(sc.lyrics, cuts);
  out.duration = toCut(sc.duration, cuts);
  if (notes.length) {
    let lo = Infinity, hi = -Infinity;
    for (const n of notes) { if (n.p < lo) lo = n.p; if (n.p > hi) hi = n.p; }
    out.lo = lo; out.hi = hi;
  }
  return out;
}

/** Chords: one that starts inside a cut but goes on past it starts again where the cut ends. */
export function cutChords(chords, cuts) {
  const out = [];
  for (const c of chords) {
    let s = c.t;
    const e = c.t + c.d, inCut = cutAt(s, cuts);
    if (inCut) { if (e <= inCut.b + 0.05) continue; s = inCut.b; }
    const t = toCut(s, cuts), d = toCut(e, cuts) - t;
    if (d < 0.05) continue;
    const prev = out[out.length - 1];
    if (prev && prev.t + prev.d > t) prev.d = Math.max(0.05, t - prev.t);
    out.push({ ...c, t, d });
  }
  return out;
}

/** Lyrics lines ({ t, section, parts: [{ t, text }] }): words inside a cut go, the rest move with the song. */
export function cutLyrics(lines, cuts) {
  if (!lines || !cuts?.length) return lines;
  const out = [];
  for (const l of lines) {
    const parts = l.parts && l.parts.filter((p) => !cutAt(p.t, cuts)).map((p) => ({ ...p, t: toCut(p.t, cuts) }));
    if (l.parts && !parts.length) continue;
    if (!l.parts && cutAt(l.t, cuts)) continue;
    out.push({ ...l, t: cutAt(l.t, cuts) && parts?.length ? parts[0].t : toCut(l.t, cuts), parts });
  }
  return out;
}

/**
 * Mono samples (Int16Array or Float32Array) with the cuts taken out. Each join dips for `fade` seconds
 * (out, then in) so it doesn't click.
 */
export function cutSamples(x, cuts, rate, fade = 0.008) {
  if (!cuts?.length) return x;
  const keep = [];
  let from = 0;
  for (const c of cuts) {
    const a = Math.min(x.length, Math.round(c.a * rate)), b = Math.min(x.length, Math.round(c.b * rate));
    if (a > from) keep.push([from, a]);
    from = Math.max(from, b);
  }
  if (from < x.length) keep.push([from, x.length]);
  const len = keep.reduce((s, [a, b]) => s + b - a, 0);
  const y = new x.constructor(len), F = Math.max(1, Math.round(fade * rate));
  let o = 0;
  keep.forEach(([a, b], k) => {
    y.set(x.subarray(a, b), o);
    const n = b - a;
    if (k > 0) for (let i = 0; i < Math.min(F, n); i++) y[o + i] = y[o + i] * (i / F);
    if (k < keep.length - 1) for (let i = 0; i < Math.min(F, n); i++) y[o + n - 1 - i] = y[o + n - 1 - i] * (i / F);
    o += n;
  });
  return y;
}

/**
 * The song's measures: [{ a, b, n }] from its bar lines (n = the bar's number; 0 for a lead-in before bar 1).
 * Without bar lines, steady blocks of `barLen` seconds.
 */
export function measures(bars, duration, barLen = 2) {
  const out = [];
  if (bars?.length) {
    if (bars[0].t > 0.05) out.push({ a: 0, b: bars[0].t, n: 0 });
    bars.forEach((bar, i) => {
      const b = i + 1 < bars.length ? bars[i + 1].t : Math.max(duration, bar.t + 0.05);
      if (b > bar.t + 0.01) out.push({ a: bar.t, b, n: bar.n ?? i + 1 });
    });
    return out;
  }
  const L = barLen > 0.2 ? barLen : 2;
  for (let a = 0, n = 1; a < duration - 0.01; a += L, n++) out.push({ a, b: Math.min(duration, a + L), n });
  return out;
}

/** Index of the measure that holds t (the first or last one when t is outside the song). */
export function measureAt(list, t) {
  if (!list.length) return -1;
  if (t < list[0].a) return 0;
  const i = list.findIndex((m) => t >= m.a && t < m.b);
  return i >= 0 ? i : list.length - 1;
}

/** "bar 5", "bars 5–8", "the lead-in" for a run of measures. */
export function measuresLabel(list, i, j) {
  const name = (m) => (m.n ? String(m.n) : 'lead-in');
  if (i === j) return list[i].n ? 'bar ' + list[i].n : 'the lead-in';
  return 'bars ' + name(list[i]) + '–' + name(list[j]);
}
