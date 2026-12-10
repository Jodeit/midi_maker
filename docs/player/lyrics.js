// Lyrics timing: every line gets word (or syllable) times for the ticker, and when the song's separated
// vocal track is at hand, the times are nudged onto where the singer actually sings.
//
// lyrics = [{ t, text, section, parts?: [{ t, text }] }] (see import-ug.js / import-chords.js).

const HOP = 0.01; // envelope frames, s

/** Vocal track (mono 16-bit samples) -> { hop, db: Float32Array (dB re loud level), onset: Float32Array }. */
export function vocalEnvelope(samples, rate) {
  const n = Math.max(1, Math.round(rate * HOP));
  const frames = Math.floor(samples.length / n);
  const db = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = f * n, e = i + n; i < e; i++) { const x = samples[i] / 32768; s += x * x; }
    db[f] = 10 * Math.log10(s / n + 1e-10);
  }
  const sorted = Float32Array.from(db).sort();
  const loud = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  for (let f = 0; f < frames; f++) db[f] -= loud;
  // onset strength: rise in smoothed energy over ~40 ms, only where the voice is audible
  const onset = new Float32Array(frames);
  for (let f = 4; f < frames; f++) {
    const rise = db[f] - Math.min(db[f - 2], db[f - 3], db[f - 4]);
    onset[f] = db[f] > -35 && rise > 0 ? rise : 0;
  }
  return { hop: HOP, db, onset };
}

const voiced = (env, f) => f >= 0 && f < env.db.length && env.db[f] > -30;

/** Where singing starts after a rest of at least `rest` s: [t]. */
function phraseStarts(env, rest = 0.25) {
  const out = [], need = Math.round(rest / env.hop);
  let quiet = need;
  for (let f = 0; f < env.db.length; f++) {
    if (voiced(env, f)) { if (quiet >= need) out.push(f * env.hop); quiet = 0; } else quiet++;
  }
  return out;
}

/** Words of a line, with a weight for how long each takes to sing (about its vowel groups). */
function words(text) {
  return text.split(/(\s+)/).reduce((a, w) => { if (/^\s+$/.test(w) && a.length) a[a.length - 1] += w; else if (w) a.push(w); return a; }, [])
    .map((w) => ({ text: w, weight: syllables(w) }));
}

/** About how many syllables a word has: vowel groups, not counting a silent final e ("one", "time"). */
function syllables(w) {
  const s = w.toLowerCase().replace(/[^a-z]/g, '');
  let n = (s.match(/[aeiouy]+/g) || []).length;
  if (n > 1 && /[^aeiouy]e$/.test(s) && !/le$/.test(s)) n--;
  return Math.max(1, n);
}

/** Lines without word times get them, spread over the time until the next line (at most ~0.45 s a syllable). */
export function spreadWords(lyrics, end = Infinity) {
  return lyrics.map((l, i) => {
    if (l.parts?.length || !l.text || l.t == null) return l;
    const ws = words(l.text);
    const syl = ws.reduce((s, w) => s + w.weight, 0);
    const next = lyrics.slice(i + 1).find((x) => x.text && x.t != null)?.t ?? end;
    const span = Math.max(0.3, Math.min(next - l.t - 0.15, syl * 0.45));
    let t = l.t;
    const parts = ws.map((w) => { const p = { t: +t.toFixed(3), text: w.text }; t += (span * w.weight) / syl; return p; });
    return { ...l, parts, spread: true };
  });
}

const shiftLine = (l, d) => ({ ...l, t: l.t + d, parts: l.parts && l.parts.map((p) => ({ ...p, t: p.t + d })) });

/**
 * The one shift (s) that puts the most syllables on a vocal onset. Searched widely (±`range` s, the tab may be
 * timed to a video with a different lead-in), coarse then fine; a far shift has to be clearly better than a
 * near one, so a repeated chorus doesn't pull the words a whole section away.
 */
export function lyricOffset(sylT, onsetNear, range = 12) {
  const score = (d) => sylT.reduce((s, t) => s + onsetNear(t + d), 0);
  const fine = (c, w, step) => {
    let b = c, bs = score(c);
    for (let d = c - w; d <= c + w + 1e-9; d += step) { const s = score(d); if (s > bs) { b = d; bs = s; } }
    return { d: b, s: bs };
  };
  const near = fine(0, 1, 0.01);
  let far = { d: 0, s: -1 };
  for (let d = -range; d <= range + 1e-9; d += 0.05) { const s = score(d); if (s > far.s) far = { d, s }; }
  far = fine(far.d, 0.06, 0.01);
  const pick = far.s > near.s * 1.1 ? far : near.s > score(0) * 1.05 ? near : { d: 0 };
  return Math.round(pick.d * 1000) / 1000;
}

/**
 * Nudge lyrics onto the vocal track.
 * Lines with real syllable times (Official tabs) move together: the one shift (see lyricOffset) that puts the
 * most syllables on a vocal onset. Lines timed only by their chords each start on the nearest phrase the singer
 * starts (within ±1.5 s), and their words are spread over the singing.
 */
export function refineLyrics(lyrics, env) {
  if (!lyrics?.length || !env) return lyrics;
  const onsetNear = (t) => {
    const f = Math.round(t / env.hop);
    let m = 0;
    for (let k = f - 2; k <= f + 2; k++) if (k >= 0 && k < env.onset.length && env.onset[k] > m) m = env.onset[k];
    return m;
  };
  const timed = lyrics.filter((l) => l.parts?.length && !l.spread);
  let out = lyrics;
  if (timed.length >= 3) {
    const best = lyricOffset(timed.flatMap((l) => l.parts.map((p) => p.t)), onsetNear);
    if (best) out = out.map((l) => (l.parts?.length && !l.spread ? shiftLine(l, best) : l));
    return refineLines(out, onsetNear);
  }
  // chord-timed lines: each line goes to a phrase the singer starts (see placeLines)
  out = placeLines(out, env);
  // words follow the singing: spread over the voiced frames until the next line, then each word moves onto
  // a syllable onset close by
  return out.map((l, i) => {
    if (!l.text || l.parts?.length) return l;
    const next = out.slice(i + 1).find((x) => x.text)?.t ?? l.t + 6;
    let f0 = Math.round(l.t / env.hop), f1 = Math.round(next / env.hop) - 1;
    while (f1 > f0 && !voiced(env, f1)) f1--;
    const ws = words(l.text), syl = ws.reduce((s, w) => s + w.weight, 0);
    const sung = [];
    for (let f = f0; f <= f1; f++) if (voiced(env, f)) sung.push(f * env.hop);
    if (sung.length < 10) return spreadWords([l], next)[0];
    let acc = 0;
    const peaks = onsetPeaks(env, f0, f1);
    let prevT = -Infinity;
    const parts = ws.map((w, k) => {
      let t = sung[Math.min(sung.length - 1, Math.floor((acc / syl) * sung.length))];
      if (k === 0) t = l.t; // the line already starts on the phrase
      else {
        let pk = null;
        for (const p of peaks) if (p > prevT + 0.08 && Math.abs(p - t) <= 0.25 && (pk == null || Math.abs(p - t) < Math.abs(pk - t))) pk = p;
        if (pk != null) t = pk;
      }
      t = Math.max(t, prevT + 0.08);
      prevT = t;
      acc += w.weight;
      return { t: +t.toFixed(3), text: w.text };
    });
    return { ...l, parts, spread: true };
  });
}

/**
 * Lines timed only by their chords (a plain chord sheet lined up chord by chord, which can be off by a bar or
 * more): put each line on a phrase start of the singer, in order. First the whole sheet shifts by the offset
 * that puts the most line starts on phrase starts (±12 s); then a dynamic programme picks one phrase start per
 * line, in order, close to where its chords put it (within 10 s), leaving each line time to be sung (about
 * 0.18 s a syllable). Phrases the sheet doesn't have (ad-libs, repeats) are skipped.
 */
export function placeLines(lyrics, env) {
  const S = phraseStarts(env, 0.25);
  const idx = lyrics.map((l, i) => (l.text && l.t != null ? i : -1)).filter((i) => i >= 0);
  if (!S.length || !idx.length) return lyrics;
  const strip = (l, t) => { const { parts, spread, ...rest } = l; return { ...rest, t, ...(spread || !parts ? {} : { parts }) }; };
  // whole-sheet shift: line starts onto phrase starts
  const near = (t) => { let b = Infinity; for (const x of S) { const d = Math.abs(x - t); if (d < b) b = d; if (x > t + 1) break; } return b; };
  const hits = (d) => idx.reduce((n, i) => n + (near(lyrics[i].t + d) < 0.2 ? 1 : 0), 0);
  // nearer shifts first, and a farther one has to be clearly better; only with enough lines to go on
  let shift = 0, best = hits(0);
  if (idx.length >= 4) {
    for (let k = 1; k <= 240; k++) for (const d of [k * 0.05, -k * 0.05]) {
      const h = hits(d);
      if (h > best * (Math.abs(d) > 1 ? 1.25 : 1) + (Math.abs(d) > 1 ? 1 : 0)) { best = h; shift = d; }
    }
  }
  const prior = idx.map((i) => lyrics[i].t + shift);
  const syl = idx.map((i) => words(lyrics[i].text).reduce((a, w) => a + w.weight, 0));
  // candidates per line: phrase starts within 10 s of its chords' time, or staying put (no phrase fits)
  const n = idx.length, WIN = 10, STAY = 6;
  const C = prior.map((p) => {
    const c = [{ t: p, c: STAY }];
    for (const x of S) if (Math.abs(x - p) <= WIN) { const d = (x - p) / 1.5; c.push({ t: x, c: Math.min(d * d, 30) }); }
    return c;
  });
  const D = C.map((c) => new Float64Array(c.length).fill(Infinity));
  const P = C.map((c) => new Int32Array(c.length).fill(-1));
  C[0].forEach((x, j) => { D[0][j] = x.c; });
  for (let k = 1; k < n; k++) {
    const need = syl[k - 1] * 0.18;
    C[k].forEach((x, j) => {
      let b = Infinity, bj = -1;
      C[k - 1].forEach((y, q) => {
        if (D[k - 1][q] === Infinity || x.t <= y.t + 0.3) return;
        const short = Math.max(0, need - (x.t - y.t));
        const c = D[k - 1][q] + (short / 0.5) ** 2;
        if (c < b) { b = c; bj = q; }
      });
      if (bj >= 0) { D[k][j] = b + x.c; P[k][j] = bj; }
    });
  }
  let j = -1, best2 = Infinity;
  D[n - 1].forEach((v, q) => { if (v < best2) { best2 = v; j = q; } });
  if (j < 0) return lyrics;
  const at = new Array(n);
  for (let k = n - 1; k >= 0; k--) { at[k] = C[k][j].t; j = P[k][j]; }
  const out = lyrics.slice();
  idx.forEach((i, k) => { out[i] = strip(lyrics[i], at[k]); });
  return out;
}

/** Clear syllable onsets between frames f0 and f1: local peaks of onset strength, as times. */
function onsetPeaks(env, f0, f1) {
  const out = [];
  for (let f = Math.max(1, f0); f < Math.min(f1, env.onset.length - 1); f++) {
    const o = env.onset[f];
    if (o > 6 && o >= env.onset[f - 1] && o > env.onset[f + 1]) {
      let peak = true;
      for (let k = Math.max(0, f - 8); k <= Math.min(env.onset.length - 1, f + 8); k++) if (env.onset[k] > o) { peak = false; break; }
      if (peak) out.push(f * env.hop);
    }
  }
  return out;
}

/**
 * After the whole-song shift, each timed line may move a little more on its own (within ±0.3 s), for tabs whose
 * timing drifts against this recording. A line only moves when that clearly lands more of its syllables on
 * onsets, and lines stay in order.
 */
function refineLines(lyrics, onsetNear) {
  let prevEnd = -Infinity;
  return lyrics.map((l, i) => {
    if (!l.parts?.length || l.spread) return l;
    const ts = l.parts.map((p) => p.t);
    const nextStart = lyrics.slice(i + 1).find((x) => x.parts?.length && !x.spread)?.parts[0].t ?? Infinity;
    const score = (d) => ts.reduce((s, t) => s + onsetNear(t + d), 0);
    const base = score(0);
    let best = 0, bestScore = base;
    for (let d = -0.3; d <= 0.3001; d += 0.01) {
      if (ts[0] + d <= prevEnd || ts[ts.length - 1] + d >= nextStart) continue;
      const sc = score(d);
      if (sc > bestScore + 1e-9) { best = d; bestScore = sc; }
    }
    const clear = base === 0 ? bestScore > 0 : bestScore > base * 1.25;
    const out = best && clear ? shiftLine(l, +best.toFixed(3)) : l;
    prevEnd = out.parts[out.parts.length - 1].t;
    return out;
  });
}
