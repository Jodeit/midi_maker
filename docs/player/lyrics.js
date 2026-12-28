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
    const next = Math.min(lyrics.slice(i + 1).find((x) => x.text && x.t != null)?.t ?? end, l.end ?? Infinity);
    const span = Math.max(0.3, Math.min(next - l.t - 0.15, syl * 0.45));
    let t = l.t;
    const parts = ws.map((w) => { const p = { t: +t.toFixed(3), text: w.text }; t += (span * w.weight) / syl; return p; });
    return { ...l, parts, spread: true };
  });
}

const shiftLine = (l, d) => ({ ...l, t: +(l.t + d).toFixed(3), parts: l.parts && l.parts.map((p) => ({ ...p, t: +(p.t + d).toFixed(3) })) });

/** Shift every lyric line and word by `delta` seconds (for manual timing nudge). */
export function shiftLyrics(lyrics, delta) {
  if (!lyrics?.length || !delta) return lyrics;
  return lyrics.map((l) => (l.t == null ? l : shiftLine(l, delta)));
}

/**
 * Pixel X along the lyric track at song time `t`, piecewise-linear across the rendered word positions
 * `items = [{ t, x }]`. Keeps every word crossing the "now" marker at its exact timestamp even when wide
 * or fast words had to be pushed right to avoid overlapping.
 */
export function tickerX(items, t, tickPx = 150) {
  if (!items?.length) return t * tickPx;
  const n = items.length;
  if (t <= items[0].t) return items[0].x - (items[0].t - t) * tickPx;
  if (t >= items[n - 1].t) return items[n - 1].x + (t - items[n - 1].t) * tickPx;
  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) {
    const m = (lo + hi) >> 1;
    if (items[m].t <= t) lo = m; else hi = m;
  }
  const a = items[lo], b = items[hi];
  const dt = b.t - a.t;
  if (dt <= 1e-6) return a.x;
  const frac = (t - a.t) / dt;
  return a.x + (b.x - a.x) * frac;
}

/**
 * Normalize timed lyrics into monotonic phrase rows for the stationary main-view lyric bar,
 * matching the Lead Sheet's exact line/word timing model so words never rubber-band or jump backward.
 */
export function buildPhrases(lyrics) {
  const norm = (lyrics || [])
    .filter((l) => l && l.text && l.text.trim() && isFinite(l.t))
    .slice()
    .sort((a, b) => a.t - b.t);
  return norm.map((l, i) => {
    const nextT = i + 1 < norm.length ? norm[i + 1].t : Infinity;
    const rawEnd = l.end && l.end > l.t ? l.end : l.t + 6;
    const lineEnd = Math.min(rawEnd, nextT);
    let words;
    if (Array.isArray(l.parts) && l.parts.length) {
      let prevT = -Infinity;
      const maxT = nextT < Infinity ? Math.max(l.t, nextT - 0.06) : Infinity;
      words = l.parts.map((p) => {
        const t = Math.min(maxT, Math.max(prevT + 0.02, p.t));
        prevT = t;
        return { t: +t.toFixed(3), end: +(t + 0.25).toFixed(3), text: p.text, unsure: !!p.unsure };
      });
      for (let wi = 0; wi < words.length; wi++) {
        const wEnd = wi + 1 < words.length
          ? Math.max(words[wi].t + 0.05, words[wi + 1].t)
          : Math.max(words[wi].t + 0.35, Math.min(lineEnd, words[wi].t + 1.4));
        words[wi].end = +(nextT < Infinity ? Math.min(wEnd, nextT) : wEnd).toFixed(3);
      }
    } else {
      const tokens = l.text.trim().split(/\s+/).filter(Boolean);
      const span = Math.max(0.4, isFinite(lineEnd) ? lineEnd - l.t : Math.min(4.5, tokens.length * 0.45));
      const step = span / Math.max(1, tokens.length);
      words = tokens.map((tok, wi) => ({
        t: +(l.t + wi * step).toFixed(3),
        end: +(l.t + (wi + 1) * step).toFixed(3),
        text: tok + (wi + 1 < tokens.length ? ' ' : ''),
        unsure: false,
      }));
    }
    const t0 = words.length ? words[0].t : l.t;
    const t1 = words.length ? words[words.length - 1].end : lineEnd;
    return {
      idx: i,
      t0,
      t1,
      text: l.text.trim(),
      section: l.section || '',
      note: l.note || '',
      words,
    };
  });
}

/**
 * Current and upcoming phrase state at song time `t` for the stationary 2-line lyric bar.
 * Always keeps the upcoming lyric line visible well before it starts (during intros, between lines,
 * and across instrumental breaks) and lights up words in place using the same lead times as Lead Sheet.
 */
export function phraseState(phrases, t) {
  if (!phrases?.length || !isFinite(t)) {
    return { curIdx: -1, nextIdx: -1, wordIdx: -1, sungIdx: -1, mode: 'done', countdown: 0, soon: false };
  }
  const LINE_LEAD = 0.18;
  const WORD_LEAD = 0.06;
  const n = phrases.length;

  // Before the first phrase: show line 0 ready on the top row and line 1 previewed below
  if (t < phrases[0].t0 - LINE_LEAD) {
    return {
      curIdx: 0,
      nextIdx: n > 1 ? 1 : -1,
      wordIdx: -1,
      sungIdx: -1,
      mode: 'wait',
      countdown: Math.max(0, phrases[0].t0 - t),
      soon: false,
    };
  }

  // Last phrase whose start (minus lead) has been reached
  let i = 0;
  for (let k = 1; k < n; k++) {
    if (t >= phrases[k].t0 - LINE_LEAD) i = k;
    else break;
  }
  const cur = phrases[i];
  const next = i + 1 < n ? phrases[i + 1] : null;

  // Instrumental break between phrases: after a calm tail on the finished line, pre-promote the
  // upcoming phrase onto the top row so it is already in place (and line i+2 previewed below) well before entry.
  if (next && next.t0 - cur.t1 > 1.8 && t > cur.t1 + 0.7) {
    return {
      curIdx: i + 1,
      nextIdx: i + 2 < n ? i + 2 : -1,
      wordIdx: -1,
      sungIdx: -1,
      mode: 'wait',
      countdown: Math.max(0, next.t0 - t),
      soon: false,
    };
  }

  // After the very last phrase finishes
  if (!next && t > cur.t1 + 1.5) {
    return {
      curIdx: i,
      nextIdx: -1,
      wordIdx: -1,
      sungIdx: cur.words.length - 1,
      mode: 'done',
      countdown: 0,
      soon: false,
    };
  }

  // Active phrase: highlight words in place, clearing active coral once the last word finishes
  let sungIdx = -1;
  for (let wi = 0; wi < cur.words.length; wi++) {
    if (t >= cur.words[wi].t - WORD_LEAD) sungIdx = wi;
    else break;
  }
  const wordIdx = sungIdx >= 0 && t < cur.words[sungIdx].end + 0.08 ? sungIdx : -1;
  const soon = !!(next && next.t0 - t <= 0.6);
  return { curIdx: i, nextIdx: next ? i + 1 : -1, wordIdx, sungIdx, mode: 'active', countdown: 0, soon };
}

/**
 * The one shift (s) that puts the most syllables on a vocal onset. Searched widely (±`range` s, the tab may be
 * timed to a video with a different lead-in), coarse then fine; a far shift has to be clearly better than a
 * near one, so a repeated chorus doesn't pull the words a whole section away.
 */
export function lyricOffset(sylT, onsetNear, range = 30) {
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
  // chord-timed lines keep the times their chords give them: measured against the words speech recognition
  // hears (Dec 10, two real songs), snapping them to phrase starts (placeLines) made them later, not better.
  // The heard words (alignToWords) are what fixes them; placeLines stays for reference.
  if (!lyrics.some((l) => l.caption)) out = leadIn(out, env);
  // words follow the singing: spread over the voiced frames until the next line, then each word moves onto
  // a syllable onset close by
  return out.map((l, i) => {
    if (!l.text || l.parts?.length) return l;
    const next = Math.min(out.slice(i + 1).find((x) => x.text)?.t ?? l.t + 6, l.end ? Math.max(l.end, l.t + 0.5) : Infinity);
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
 * A chord sheet without the recording's intro lines its first chords up with the intro, so its first lines
 * show before anyone sings (Untitled Hymn: 16 s early). Lines that start well before the singer's first phrase
 * move, in order, onto the phrase starts from there on that come before the next line.
 */
export function leadIn(lyrics, env) {
  const S = phraseStarts(env, 0.25);
  if (!S.length) return lyrics;
  const idx = lyrics.map((l, i) => (l.text && l.t != null ? i : -1)).filter((i) => i >= 0);
  const early = idx.filter((i) => lyrics[i].t < S[0] - 1);
  if (!early.length) return lyrics;
  const nextT = lyrics[idx[early.length]]?.t ?? Infinity;
  const free = S.filter((x) => x < nextT - 0.5);
  const out = lyrics.slice();
  early.forEach((i, k) => {
    // more early lines than phrases: the rest share the time left before the next line
    const t = k < free.length ? free[k] : (free[free.length - 1] ?? S[0]) + 1.5 * (k - free.length + 1);
    const { parts, spread, ...rest } = lyrics[i];
    out[i] = { ...rest, t: +Math.min(t, nextT - 0.3).toFixed(3) };
  });
  return out;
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
 * After the whole-song shift, each timed line may move a little more on its own (tracking gradual tempo drift
 * across the song). A line only moves when that clearly lands more of its syllables on onsets, and lines stay
 * in order.
 */
function refineLines(lyrics, onsetNear) {
  let prevEnd = -Infinity, drift = 0;
  return lyrics.map((l, i) => {
    if (!l.parts?.length || l.spread) return l;
    const ts = l.parts.map((p) => p.t);
    const nextStart = lyrics.slice(i + 1).find((x) => x.parts?.length && !x.spread)?.parts[0].t ?? Infinity;
    const score = (d) => ts.reduce((s, t) => s + onsetNear(t + d), 0);
    const base = score(0);
    const center = drift;
    let best = center, bestScore = score(center);
    for (let d = center - 0.5; d <= center + 0.5001; d += 0.01) {
      if (ts[0] + d <= prevEnd || ts[ts.length - 1] + d >= nextStart + 0.5) continue;
      const sc = score(d);
      if (sc > bestScore + 1e-9) { best = d; bestScore = sc; }
    }
    const clear = base === 0 ? bestScore > 0 : bestScore > base * 1.25;
    const chosen = clear ? +best.toFixed(3) : 0;
    if (clear) drift = drift * 0.4 + chosen * 0.6;
    const out = chosen ? shiftLine(l, chosen) : l;
    prevEnd = out.parts[out.parts.length - 1].t;
    return out;
  });
}

// ---------- lyrics matched to the words heard in the vocal track (speech recognition on the Mac/iPad) ----------

const norm = (w) => w.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');
const ALIASES = new Map([
  ['gonna', 'going'], ['wanna', 'want'], ['gotta', 'got'], ['kinda', 'kind'], ['sorta', 'sort'],
  ['outta', 'out'], ['cause', 'because'], ['cuz', 'because'], ['til', 'until'], ['till', 'until'],
  ['ya', 'you'], ['em', 'them'], ['aint', 'is'], ['cannot', 'cant'], ['dont', 'do'],
  ['im', 'i'], ['ive', 'i'], ['id', 'i'], ['ill', 'i'], ['youre', 'you'], ['youve', 'you'],
  ['thats', 'that'], ['whats', 'what'], ['theres', 'there'], ['heres', 'here'], ['cant', 'can'],
]);
const stem = (w) => {
  const a = ALIASES.get(w);
  if (a) return a;
  if (w.length > 4 && w.endsWith('in')) return w + 'g'; // walkin -> walking
  return w;
};

/** How alike two normalized words are, 0..1 (1 = same). */
function alike(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const sa = stem(a), sb = stem(b);
  if (sa === sb) return 0.92;
  if (a.length > 3 && b.length > 3 && (a.startsWith(b) || b.startsWith(a))) return 0.8;
  const n = a.length, m = b.length;
  if (Math.abs(n - m) > 3) return 0;
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return Math.max(0, 1 - prev[m] / Math.max(n, m));
}

/** Estimate a coarse global shift (s) between lyric priors and heard words via rare-word histogram. */
function coarseShift(A, H) {
  const freqA = new Map(), freqH = new Map();
  for (const a of A) freqA.set(a.n, (freqA.get(a.n) || 0) + 1);
  for (const h of H) freqH.set(h.n, (freqH.get(h.n) || 0) + 1);
  const byWord = new Map();
  for (const h of H) {
    if (h.n.length < 3 || (freqH.get(h.n) || 0) > 6) continue;
    if (!byWord.has(h.n)) byWord.set(h.n, []);
    byWord.get(h.n).push(h.t);
  }
  const bins = new Map(); // 2s bucket -> weighted votes
  let totalVotes = 0;
  for (const a of A) {
    if (a.prior == null || a.n.length < 3 || (freqA.get(a.n) || 0) > 6) continue;
    const hs = byWord.get(a.n);
    if (!hs) continue;
    const w = 1 / Math.sqrt((freqA.get(a.n) || 1) * hs.length);
    for (const ht of hs) {
      const d = ht - a.prior;
      if (Math.abs(d) > 60) continue;
      const b = Math.round(d / 2);
      bins.set(b, (bins.get(b) || 0) + w);
      totalVotes += w;
    }
  }
  if (totalVotes < 2) return 0;
  let bestB = 0, bestV = 0;
  for (const [b, v] of bins) {
    const s = v + (bins.get(b - 1) || 0) * 0.5 + (bins.get(b + 1) || 0) * 0.5;
    if (s > bestV) { bestV = s; bestB = b; }
  }
  const zeroV = (bins.get(0) || 0) + (bins.get(-1) || 0) * 0.5 + (bins.get(1) || 0) * 0.5;
  if (Math.abs(bestB) <= 1 || bestV < Math.max(2.5, zeroV * 1.4)) return 0;
  return bestB * 2;
}

/**
 * Put each lyric word on the time it is heard: `heard` = [{ w, t, end }] from speech recognition. The sheet's
 * words and the heard words are lined up in order (dynamic programming after estimating any coarse global shift,
 * so even 20-30 s intro mismatches align cleanly). Matched lines reject stray outlier words and serve as anchors
 * to piecewise-linearly interpolate unmatched lines in between (snapped gently onto vocal phrases when `env` is
 * given). Returns { lyrics, matched }.
 */
export function alignToWords(lyrics, heard, env = null) {
  if (!lyrics?.length || !heard?.length) return { lyrics, matched: 0 };
  const toks = [];
  lyrics.forEach((l, li) => {
    if (!l.text) return;
    const ws = l.parts?.length ? l.parts.map((p) => ({ text: p.text })) : words(l.text);
    ws.forEach((w, wi) => toks.push({ li, wi, text: w.text, n: norm(w.text), prior: l.t }));
  });
  const H = heard.map((h) => ({ ...h, n: norm(h.w) })).filter((h) => h.n);
  const A = toks.filter((t) => t.n), n = A.length, m = H.length;
  if (!n || !m) return { lyrics, matched: 0 };
  const gShift = coarseShift(A, H);
  const GAP_SHEET = -0.4, GAP_HEARD = -0.15;
  // score matrix, row by row (n*m can be ~ 400*600)
  const S = new Float32Array((n + 1) * (m + 1)), B = new Uint8Array((n + 1) * (m + 1)); // 1 diag, 2 up, 3 left
  const at = (i, j) => i * (m + 1) + j;
  for (let i = 1; i <= n; i++) { S[at(i, 0)] = i * GAP_SHEET; B[at(i, 0)] = 2; }
  for (let j = 1; j <= m; j++) { S[at(0, j)] = 0; B[at(0, j)] = 3; } // heard words before the sheet starts are free
  for (let i = 1; i <= n; i++) {
    const a = A[i - 1];
    const exp = a.prior == null ? null : a.prior + gShift;
    for (let j = 1; j <= m; j++) {
      const h = H[j - 1];
      const sim = alike(a.n, h.n);
      const far = exp == null ? 0 : Math.min(1.1, Math.max(0, Math.abs(h.t - exp) - 10) / 18);
      const d = S[at(i - 1, j - 1)] + (sim >= 0.6 ? 2 * sim - far : -1);
      const u = S[at(i - 1, j)] + GAP_SHEET;
      const l = S[at(i, j - 1)] + (i === n ? 0 : GAP_HEARD); // heard words after the sheet ends are free
      if (d >= u && d >= l) { S[at(i, j)] = d; B[at(i, j)] = 1; } else if (u >= l) { S[at(i, j)] = u; B[at(i, j)] = 2; } else { S[at(i, j)] = l; B[at(i, j)] = 3; }
    }
  }
  const time = new Map(); // token -> heard time
  for (let i = n, j = m; i > 0 && j > 0;) {
    const b = B[at(i, j)];
    if (b === 1) { if (alike(A[i - 1].n, H[j - 1].n) >= 0.6) time.set(A[i - 1], H[j - 1].t); i--; j--; } else if (b === 2) i--; else j--;
  }
  let matched = 0;
  const origTimes = lyrics.map((l) => l.t);
  const out = lyrics.map((l, li) => {
    const mine = A.filter((t) => t.li === li);
    const hits = mine.filter((t) => time.has(t));
    if (!mine.length || hits.length < Math.max(1, Math.ceil(mine.length / 3))) return l;
    const all = toks.filter((t) => t.li === li);
    // Reject wild outlier matches inside a line (e.g. a stray common word matched far away)
    let ts = all.map((t) => time.get(t) ?? null);
    const known0 = ts.map((t, k) => (t == null ? -1 : k)).filter((k) => k >= 0);
    if (known0.length >= 3) {
      const est = known0.map((k) => ts[k] - k * 0.35).sort((x, y) => x - y);
      const med = est[est.length >> 1];
      const maxSpan = Math.max(3.5, all.length * 0.75);
      for (const k of known0) if (Math.abs((ts[k] - k * 0.35) - med) > maxSpan) ts[k] = null;
    }
    const known = ts.map((t, k) => (t == null ? -1 : k)).filter((k) => k >= 0);
    if (known.length < Math.max(1, Math.ceil(mine.length / 3))) return l;
    matched++;
    // times for every word: matched ones as heard, others between their neighbours
    for (let k = 0; k < ts.length; k++) {
      if (ts[k] != null) continue;
      const a = known.filter((x) => x < k).pop(), b = known.find((x) => x > k);
      if (a != null && b != null) ts[k] = ts[a] + ((ts[b] - ts[a]) * (k - a)) / (b - a);
      else if (a != null) ts[k] = ts[a] + 0.3 * (k - a);
      else ts[k] = ts[b] - 0.3 * (b - k);
    }
    for (let k = 1; k < ts.length; k++) ts[k] = Math.max(ts[k], ts[k - 1] + 0.05);
    const parts = all.map((t, k) => ({ t: +ts[k].toFixed(3), text: t.text }));
    return { ...l, t: parts[0].t, parts, heard: true, spread: false };
  });

  // Piecewise-linearly interpolate unmatched lines between matched anchor lines, so an unrecognised line
  // rides along with the song's real offset/tempo instead of staying stuck at its old chord-sheet time.
  const anchors = [];
  out.forEach((l, i) => {
    if (l.heard && origTimes[i] != null && isFinite(origTimes[i])) anchors.push({ i, orig: origTimes[i], t: l.t });
  });
  const starts = env ? phraseStarts(env, 0.25) : null;
  if (anchors.length) {
    for (let i = 0; i < out.length; i++) {
      const l = out[i];
      if (!l.text || l.heard || origTimes[i] == null) continue;
      const ot = origTimes[i];
      let a = null, b = null;
      for (const x of anchors) { if (x.i < i) a = x; else if (x.i > i) { b = x; break; } }
      let t;
      if (a && b && b.orig > a.orig + 0.05) {
        t = a.t + ((ot - a.orig) / (b.orig - a.orig)) * (b.t - a.t);
      } else if (a) {
        t = ot + (a.t - a.orig);
      } else if (b) {
        t = Math.max(0, ot + (b.t - b.orig));
      } else continue;
      if (starts?.length) {
        let bestP = null, bestD = 1.0;
        for (const p of starts) {
          const d = Math.abs(p - t);
          if (d < bestD && (!a || p > a.t + 0.3) && (!b || p < b.t - 0.3)) { bestD = d; bestP = p; }
        }
        if (bestP != null) t = bestP;
      }
      out[i] = { ...l, t: +Math.max(0, t).toFixed(3), parts: undefined, spread: false };
    }
  }

  // keep lines in order: a line that didn't match stays between its neighbours
  for (let i = 1; i < out.length; i++) {
    const l = out[i];
    if (!l.text || l.heard || l.t == null) continue;
    const prev = out.slice(0, i).reverse().find((x) => x.text && x.t != null);
    const next = out.slice(i + 1).find((x) => x.heard);
    if (prev && l.t <= prev.t) out[i] = { ...l, t: +(prev.t + 0.5).toFixed(3), parts: undefined };
    if (next && out[i].t >= next.t) out[i] = { ...out[i], t: +Math.max((prev?.t ?? 0) + 0.3, next.t - 1.5).toFixed(3), parts: undefined };
  }
  return { lyrics: out, matched };
}

// ---------- lyrics for a song without a chord sheet: YouTube's captions, or the words heard in the vocal track ----------

const SOUND = /\[[^\]]*\]|\((?:[^)]*\b(?:music|applause|cheer(?:s|ing)?|laugh(?:s|ter|ing)?|instrumental|silence|door|phone|footsteps|chatter|engine|thunder|wind|crowd|sighs?|gasps?|coughs?|creak(?:s|ing)|ringing|beep(?:s|ing)|bark(?:s|ing)|whistl(?:es|ing))\b[^)]*)\)|[♪♫♬♩]/gi;
const cleanCaption = (s) => s.replace(/<[^>]*>/g, ' ').replace(/^\s*(?:\([^()]* [^()]*ing\)\s*)+$/i, ' ').replace(SOUND, ' ').replace(/^\s*(?:>>+|[-–—])\s*/, '').replace(/^\s*(?:[A-Z][A-Z .'&-]{2,})?:\s*/, '')
  .replace(/[\s\u200b\ufeff]+/g, ' ').trim();

/** A line typed in capitals, in ordinary writing. */
const calm = (s) => s.toLowerCase().replace(/^[^\p{L}]*\p{L}/u, (c) => c.toUpperCase()).replace(/\bi(?=$|[^\p{L}\p{N}])/gu, 'I');

/**
 * A video's captions as lyrics. `data` = { kind: 'human' | 'auto', events } as the app saved them (events are
 * YouTube's json3: { tStartMs, dDurationMs, segs: [{ utf8, tOffsetMs }] }). `cut` = seconds of intro the song lost.
 * Human captions give each line's time (words are placed on the singing later); automatic ones time every word,
 * so those lines are `fixed`: nothing moves them. Returns null when there's too little to call lyrics.
 */
export function captionLines(data, cut = 0) {
  const auto = data?.kind === 'auto', out = [];
  const events = (Array.isArray(data?.events) ? data.events : []).filter((e) => e?.segs?.length && isFinite(e.tStartMs))
    .sort((a, b) => a.tStartMs - b.tStartMs);
  for (const e of events) {
    const t = e.tStartMs / 1000 - cut;
    if (t < -0.5) continue; // in the intro that was cut
    const line = { t: +Math.max(0, t).toFixed(3) };
    if (auto) {
      const parts = [];
      for (const s of e.segs) {
        const w = cleanCaption(s.utf8 || '');
        if (w) parts.push({ t: +Math.max(0, t + (s.tOffsetMs || 0) / 1000).toFixed(3), text: w + ' ' });
      }
      if (!parts.length) continue;
      out.push({ ...line, t: parts[0].t, text: parts.map((p) => p.text).join('').trim(), parts, fixed: true });
    } else {
      const text = cleanCaption(e.segs.map((s) => s.utf8 || '').join(''));
      const last = out[out.length - 1];
      if (!text || (last && last.text === text && line.t - last.t < 0.3)) continue;
      out.push({ ...line, text, caption: true, ...(e.dDurationMs > 0 ? { end: +(line.t + e.dDurationMs / 1000).toFixed(3) } : {}) });
    }
  }
  if (out.reduce((n, l) => n + l.text.split(' ').length, 0) < 8) return null;
  const letters = out.map((l) => l.text).join('').replace(/[^\p{L}]/gu, '');
  if (!auto && letters.replace(/[^\p{Lu}]/gu, '').length > letters.length * 0.85) for (const l of out) l.text = calm(l.text);
  out[0].note = data?.source === 'lrclib' ? 'Synced lyrics' : (auto ? 'YouTube auto captions' : 'YouTube captions');
  return out;
}

/**
 * Word times for people's captions. Their line times are good already (Dec 27, three songs: about 0.1 s from the
 * singing), so the vocal track and the heard words only place the words: a line they would move further than
 * `most` seconds stays where its caption is.
 */
export function placeCaptions(lines, env, heard, most = 1.2) {
  const base = spreadWords(env ? refineLyrics(lines, env) : lines);
  if (!heard?.length) return base;
  const near = alignToWords(base, heard, env).lyrics;
  let prev = -Infinity;
  return base.map((l, i) => {
    const n = near[i], next = base[i + 1]?.t ?? Infinity;
    const ok = n?.heard && Math.abs(n.t - l.t) <= most && n.t > prev && n.parts[n.parts.length - 1].t < Math.max(next, l.end ?? 0) + most;
    const out = ok ? n : l;
    prev = out.parts?.length ? out.parts[out.parts.length - 1].t : out.t;
    return out;
  });
}

/** Heard by a recognizer good enough to show its words as lyrics (those give each word a confidence, p). */
export const heardWell = (heard) => !!heard?.length && heard.some((h) => h.p != null);

/**
 * The words heard in the vocal track as lyric lines: a new line where the singer rests, or at the widest gap of a
 * long run. Words heard where nobody sings (`env`) are dropped; unsure ones are marked. Null when it isn't singing:
 * a few stray words, or mostly guesses.
 */
export function heardLines(heard, env = null) {
  if (!heardWell(heard)) return null;
  const sings = (h) => {
    if (!env) return true;
    for (let f = Math.floor((h.t - 0.1) / env.hop), e = Math.ceil((Math.max(h.end ?? 0, h.t) + 0.1) / env.hop); f <= e; f++) if (voiced(env, f)) return true;
    return false;
  };
  const W = [];
  for (const h of heard) {
    const w = String(h.w).trim();
    if (!norm(w)) continue; // punctuation on its own
    if (sings(h)) W.push({ t: h.t, end: Math.max(h.end ?? h.t, h.t), text: w, p: h.p ?? 0.5 });
  }
  if (W.length < 8 || W.map((w) => w.p).sort((a, b) => a - b)[W.length >> 1] < 0.3) return null;
  const REST = 0.7, MOST = 10;
  const out = [];
  const add = (a, b) => { // words a..b-1: one line, or two if it's long
    if (b - a > MOST) {
      let k = a + 3, g = -Infinity;
      for (let i = a + 3; i <= b - 3; i++) {
        const gap = W[i].t - W[i - 1].end + (/[.,!?;]$/.test(W[i - 1].text) ? 0.3 : 0);
        if (gap > g + 1e-6) { g = gap; k = i; }
      }
      add(a, k); add(k, b);
      return;
    }
    const parts = W.slice(a, b).map((w) => ({ t: +w.t.toFixed(3), text: w.text + ' ', ...(w.p < 0.3 ? { unsure: true } : {}) }));
    out.push({ t: parts[0].t, text: parts.map((p) => p.text).join('').trim(), parts, fixed: true });
  };
  let from = 0;
  for (let i = 1; i <= W.length; i++) if (i === W.length || W[i].t - W[i - 1].end > REST) { add(from, i); from = i; }
  out[0].note = 'Heard in the recording';
  return out;
}
