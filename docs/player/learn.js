// Learning helpers: finger numbers, the song map (sections, how hard each one is, an order to learn them in),
// the song's key and how to count it, and the "play now" notes. No DOM here, so it can be tested on its own.

// ---------- finger numbers ----------
// Each finger sits a fixed distance from the thumb when the hand is in a relaxed five-finger position
// (C D E F G under 1 2 3 4 5). A note played with finger f puts the thumb at p - OFF[f] (right hand) or
// p + OFF[f] (left hand, thumb on top). A chord is comfortable when all its notes agree on where the thumb is,
// and a run is comfortable when the thumb moves little from one note to the next. A small dynamic program per
// hand picks the fingering with the least moving and stretching, so scales get the usual thumb-under shifts.
const OFF = [0, 0, 2, 4, 5, 7]; // index = finger 1..5
const BLACK = new Set([1, 3, 6, 8, 10]);
const black = (p) => BLACK.has(((p % 12) + 12) % 12);
const COMBOS = [[], [], [], [], [], []]; // COMBOS[k] = increasing finger sets of size k
for (let m = 1; m < 32; m++) {
  const f = [1, 2, 3, 4, 5].filter((x, i) => m & (1 << i));
  COMBOS[f.length].push(f);
}

/** Group one hand's notes (time-sorted) into onsets: notes starting within 40 ms play together. */
function onsets(notes) {
  const out = [];
  for (const n of notes) {
    const last = out[out.length - 1];
    if (last && n.t - last.t < 0.04) last.notes.push(n);
    else out.push({ t: n.t, notes: [n] });
  }
  for (const o of out) o.notes.sort((a, b) => a.p - b.p);
  return out;
}

/** The ways to finger one chord (or single note): [{ f: [finger per note, low to high], pos, cost }]. */
function options(ps, hand) {
  const k = ps.length;
  if (k > 5) return null;
  const res = [];
  for (const set of COMBOS[k]) {
    // left hand: the lowest note takes the highest finger number
    const f = hand === 'R' ? set : [...set].reverse();
    const thumbs = ps.map((p, i) => (hand === 'R' ? p - OFF[f[i]] : p + OFF[f[i]]));
    const pos = thumbs.reduce((s, x) => s + x, 0) / k;
    let cost = 0;
    for (const x of thumbs) cost += (k > 1 ? 2 : 1) * Math.max(0, Math.abs(x - pos) - 0.5); // stretching in a chord counts double
    ps.forEach((p, i) => {
      if (!black(p)) return;
      if (f[i] === 1) cost += k === 1 ? 3 : 1.5; // thumb (and little finger) on a black key is awkward
      else if (f[i] === 5) cost += 0.6;
    });
    if (k === 1 && f[0] === 5 || k === 1 && f[0] === 1) cost += 0.2; // a single note prefers a middle finger a little
    res.push({ f, pos, cost });
  }
  return res;
}

/**
 * Give every note a finger number n.f (1 = thumb .. 5 = little finger), per hand. Onsets with more than five
 * notes in one hand get none. Mutates and returns the notes.
 */
export function assignFingers(notes) {
  for (const hand of ['R', 'L']) {
    const ons = onsets(notes.filter((n) => n.hand === hand).sort((a, b) => a.t - b.t || a.p - b.p));
    let prev = null; // [{ opt, total, from }] for the last fingered onset
    let prevT = -1e9, prevOn = null;
    const chain = [];
    for (const on of ons) {
      const ps = on.notes.map((n) => n.p);
      const opts = options(ps, hand);
      if (!opts) { for (const n of on.notes) delete n.f; continue; }
      const gap = on.t - prevT;
      // moving the hand costs more when there is little time to do it; after a long rest it is free
      const w = gap > 2 ? 0 : gap > 1 ? 0.25 : gap > 0.45 ? 0.6 : 1;
      const cur = opts.map((o) => {
        if (!prev) return { o, total: o.cost, from: -1 };
        let best = Infinity, from = -1;
        prev.forEach((q, j) => {
          let c = q.total + o.cost + w * Math.max(0, Math.abs(o.pos - q.o.pos) - 1);
          // the same finger on a different key, right after, means a jump of that finger
          if (w && ps.length === 1 && prevOn.length === 1 && q.o.f[0] === o.f[0] && prevOn[0] !== ps[0]) c += 4 * w;
          // a finger crossing the thumb in the wrong direction (e.g. right hand going up with 3 after 1 lower)
          if (w && ps.length === 1 && prevOn.length === 1) {
            const up = ps[0] - prevOn[0], a = q.o.f[0], b = o.f[0];
            const dir = hand === 'R' ? up : -up;
            if (dir > 0 && b < a && b !== 1) c += 5 * w; // going outward, only the thumb may pass under
            if (dir < 0 && b > a && a !== 1) c += 5 * w; // going inward, only after the thumb a finger may cross over
            if ((dir > 0 && b === 1 && a !== 1) || (dir < 0 && a === 1 && b !== 1)) c += 1.5 * w; // a crossing
          }
          if (c < best) { best = c; from = j; }
        });
        return { o, total: best, from };
      });
      chain.push({ on, cur });
      prev = cur; prevT = on.t; prevOn = ps;
    }
    // walk back along the cheapest path
    let j = -1;
    for (let i = chain.length - 1; i >= 0; i--) {
      const { on, cur } = chain[i];
      if (j < 0) { j = 0; cur.forEach((c, k) => { if (c.total < cur[j].total) j = k; }); }
      const pick = cur[j];
      on.notes.forEach((n, k) => { n.f = pick.o.f[k]; });
      j = pick.from;
    }
  }
  for (const n of notes) if (n.fix) n.f = n.fix; // fixed fingering (learning path scales and chords)
  return notes;
}

// ---------- key, spelling and counting ----------
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
// sharps (+) or flats (-) in each major key's signature, by tonic pitch class
const SIG = [0, -5, 2, -3, 4, -1, -6, 1, -4, 3, -2, 5];

/** Pitch class names for a key: flats for flat keys. */
export const spell = (pc, flats) => (flats ? FLAT : SHARP)[((pc % 12) + 12) % 12];

function corr(a, b) {
  const ma = a.reduce((s, x) => s + x, 0) / 12, mb = b.reduce((s, x) => s + x, 0) / 12;
  let n = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da && db ? n / Math.sqrt(da * db) : 0;
}

/** Parse a key name like "Am", "D♭", "F#m", "Bb major". */
export function parseKey(name) {
  const m = /^\s*([A-Ga-g])\s*([#♯b♭]?)\s*(m(?!aj)|min|minor)?/.exec(name || '');
  if (!m) return null;
  let pc = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase()];
  if (/[#♯]/.test(m[2])) pc++; if (/[b♭]/.test(m[2])) pc--;
  return { pc: (pc + 12) % 12, minor: !!m[3], flatName: /[b♭]/.test(m[2]) };
}

/**
 * The song's key from how long each pitch class sounds (Krumhansl-Schmuckler), or from a key the chord sheet
 * names. Returns { name, pc, minor, flats, sig, accidentals: [names of the sharps/flats in the key] }.
 */
export function detectKey(notes, named = '') {
  let k = parseKey(named);
  if (!k) {
    const h = new Array(12).fill(0);
    for (const n of notes) h[n.p % 12] += Math.min(n.d, 2);
    let best = -2;
    for (let pc = 0; pc < 12; pc++) for (const minor of [false, true]) {
      const prof = minor ? MINOR : MAJOR;
      const r = corr(h, prof.map((_, i) => prof[(i - pc + 12) % 12]));
      if (r > best) { best = r; k = { pc, minor }; }
    }
    if (!k) return null;
  }
  const rel = k.minor ? (k.pc + 3) % 12 : k.pc; // a minor key shares its signature with the major a third up
  let sig = SIG[rel];
  if (sig === -6 && k.flatName === false && named) sig = 6; // F♯ major / D♯ minor when the sheet says so
  const flats = sig < 0;
  const order = flats ? [10, 3, 8, 1, 6, 11, 4] : [6, 1, 8, 3, 10, 5, 0]; // B♭ E♭ A♭ D♭ G♭ C♭ F♭ / F♯ C♯ ...
  const accidentals = order.slice(0, Math.abs(sig)).map((pc) => (flats ? FLAT : SHARP)[pc]
    .replace(/^B$/, 'C♭').replace(/^E$/, 'F♭').replace(/^F$/, 'E♯').replace(/^C$/, 'B♯'));
  const name = spell(k.pc, flats) + (k.minor ? ' minor' : ' major');
  return { name, pc: k.pc, minor: k.minor, flats, sig, accidentals };
}

/** Key `k` (from detectKey) moved by `shift` semitones, spelled with the fewest sharps or flats. */
export function transposeKey(k, shift) {
  if (!k || !shift) return k;
  const pc = (((k.pc + shift) % 12) + 12) % 12, sig = SIG[k.minor ? (pc + 3) % 12 : pc];
  return detectKey([], spell(pc, sig < 0) + (k.minor ? 'm' : ''));
}

/** Semitones (-6..+6) that move key `k` to a key with few black keys, without moving it far: each sharp or flat
 *  costs 1 and each semitone 0.6 (a recording moved a long way sounds odd). 0 when it's already easy. */
export function easiestShift(k) {
  if (!k) return 0;
  let best = 0, bc = Math.abs(transposeKey(k, 0).sig);
  for (const d of [1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]) {
    const c = Math.abs(transposeKey(k, d).sig) + 0.6 * Math.abs(d);
    if (c < bc - 1e-9) { bc = c; best = d; }
  }
  return best;
}

/** Beats per bar and tempo from the score's grid. */
export function meter(score) {
  const bars = score.bars || [], beats = score.beats || [];
  let bpb = (score.meter && !score.meter.auto && score.meter.bpb) || score.sheet?.beatsPerBar || 0;
  if (!bpb && bars.length > 2) {
    const counts = [];
    for (let i = 0; i + 1 < Math.min(bars.length, 40); i++) counts.push(beats.filter((b) => b.t >= bars[i].t - 1e-6 && b.t < bars[i + 1].t - 1e-6).length);
    counts.sort((a, b) => a - b);
    bpb = counts[counts.length >> 1] || 4;
  }
  bpb ||= 4;
  const gaps = beats.slice(1).map((b, i) => b.t - beats[i].t).filter((x) => x > 0.15 && x < 2).sort((a, b) => a - b);
  const bpm = score.sheet?.tempo || (gaps.length ? Math.round(60 / gaps[gaps.length >> 1]) : 0);
  const count = bpb === 6 ? '1-2-3 4-5-6, lean on 1 and 4' : bpb === 9 ? '1-2-3 4-5-6 7-8-9, lean on 1, 4 and 7'
    : bpb === 12 ? '1-2-3 4-5-6 7-8-9 10-11-12, lean on 1, 4, 7 and 10'
    : Array.from({ length: bpb }, (_, i) => i + 1).join(' ') + ', lean on 1';
  return { bpb, bpm, count };
}

// ---------- song map ----------
/** Bar index range [i, j) of bars that start in [a, b). */
const barIndex = (bars, t) => {
  let lo = 0, hi = bars.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m].t <= t + 1e-6) lo = m; else hi = m - 1; }
  return lo;
};

function chroma(notes, a, b) {
  const h = new Array(12).fill(0);
  for (const n of notes) {
    if (n.t >= b) break;
    const over = Math.min(b, n.t + n.d) - Math.max(a, n.t);
    if (over > 0) h[n.p % 12] += over;
  }
  return h;
}
const cos = (x, y) => {
  let n = 0, a = 0, b = 0;
  for (let i = 0; i < x.length; i++) { n += x[i] * y[i]; a += x[i] * x[i]; b += y[i] * y[i]; }
  return a && b ? n / Math.sqrt(a * b) : x.every((v) => !v) && y.every((v) => !v) ? 1 : 0;
};

/** How hard [a, b) is to play: notes per second, chord size and how far the hands jump, both hands. */
export function difficulty(notes, a, b) {
  const sec = notes.filter((n) => n.t >= a && n.t < b);
  const len = Math.max(0.5, b - a);
  if (!sec.length) return 0;
  let jump = 0, jumps = 0;
  for (const hand of ['R', 'L']) {
    const ons = onsets(sec.filter((n) => n.hand === hand));
    for (let i = 1; i < ons.length; i++) {
      const p = ons[i].notes[0].p, q = ons[i - 1].notes[0].p;
      jump += Math.min(24, Math.abs(p - q)); jumps++;
    }
  }
  const ons = onsets(sec).length;
  return sec.length / len + 0.6 * ons / len + (jumps ? 0.15 * jump / jumps : 0);
}

/** Parts with the same name, give or take a number ("Chorus 2", "Verse x2"), are the same music: learned once. */
export function partGroup(name) {
  const g = String(name || '').replace(/\s*\d+\s*$/, '').replace(/\s*[x×]\s*\d+$/i, '').trim();
  const letter = /^part ([a-z])$/i.exec(g); // the map's own "Part A" (ticks were saved under "A")
  return letter ? letter[1].toUpperCase() : g.toLowerCase() || 'part';
}

/**
 * Detect an anacrusis (pickup notes) at the end of the bar immediately before `tBar`: if the lead hand
 * has a clear rest/cadence in the first half of the preceding bar followed by pickup notes in the second
 * half leading into `tBar`, pull the split point back to just before the pickup so the previous chunk ends
 * on the cadence and the next chunk starts with its pickup.
 */
export function pickupBoundary(notes, tBar, prevBarT) {
  const barLen = tBar - prevBarT;
  if (!(barLen > 0.4)) return tBar;
  const rh = notes.filter((n) => n.hand === 'R' && n.t >= prevBarT - 0.05 && n.t < tBar - 0.04);
  const src = rh.length ? rh : notes.filter((n) => n.t >= prevBarT - 0.05 && n.t < tBar - 0.04);
  if (src.length < 2) return tBar;
  const ons = onsets(src);
  if (ons.length < 2) return tBar;
  // Find the largest clear rest gap between consecutive onsets inside this bar
  let bestGap = 0, splitIdx = -1;
  for (let k = 1; k < ons.length; k++) {
    const prevEnd = Math.max(...ons[k - 1].notes.map((n) => n.t + n.d));
    const silence = ons[k].t - prevEnd;
    const ioi = ons[k].t - ons[k - 1].t;
    // A true mid-bar breath before a pickup: either an audible rest gap (>= 10% of bar) or a long cadence note
    if ((silence >= Math.max(0.12, barLen * 0.1) || ioi >= barLen * 0.42) && ons[k].t >= prevBarT + barLen * 0.38) {
      const score = silence + ioi * 0.35;
      if (score > bestGap) { bestGap = score; splitIdx = k; }
    }
  }
  if (splitIdx < 0) return tBar;
  const pickT = ons[splitIdx].t;
  // Require the pickup to stay reasonably close to the bar line (last 62% of the bar) and connect into the next bar
  const lastPick = ons[ons.length - 1].t;
  if (tBar - lastPick > barLen * 0.45) return tBar;
  // Don't split if there's a note actively sustained across pickT in the same hand
  if (src.some((n) => n.t < pickT - 0.05 && n.t + n.d > pickT + 0.08)) return tBar;
  return Math.max(prevBarT + 0.05, +(pickT - 0.03).toFixed(3));
}

/**
 * Segment bars into musically natural phrases using harmonic chroma novelty, texture/register contrast,
 * and phrase-end rests/cadences (DP over 2..maxLen bar phrases, preferring 4- and 8-bar multiples).
 */
function segmentBars(notes, bars, barT) {
  const B = bars.length;
  const per = B > 72 ? 8 : 4;
  if (B <= per + 1) return [0];
  const barCh = Array.from({ length: B }, (_, i) => chroma(notes, barT(i), barT(i + 1)));
  const barN = new Float64Array(B), barP = new Float64Array(B);
  for (const n of notes) {
    const i = barIndex(bars, n.t);
    if (i >= 0 && i < B) { barN[i]++; barP[i] += n.p; }
  }
  for (let i = 0; i < B; i++) if (barN[i]) barP[i] /= barN[i];

  // Phrase breath / cadence check per bar, normalized against the song's typical bar-end gap
  const rawRest = new Float64Array(B), tiedAt = new Float64Array(B);
  for (let i = 1; i < B; i++) {
    const tb = barT(i), pb = barT(i - 1);
    let tied = 0, lastEnd = pb;
    for (const n of notes) {
      if (n.t >= tb - 0.04) break;
      if (n.t + n.d > tb + 0.12) tied++;
      if (n.t >= pb - 0.05 && n.t + n.d > lastEnd) lastEnd = Math.min(tb, n.t + n.d);
    }
    rawRest[i] = Math.min(1, Math.max(0, (tb - lastEnd) / Math.max(0.4, tb - pb)));
    tiedAt[i] = tied;
  }
  const sortedRest = Array.from(rawRest.slice(1)).sort((a, b) => a - b);
  const medRest = sortedRest[sortedRest.length >> 1] || 0;

  // Compare the bars just before i against the bars just after i (closer bars weighted higher,
  // like a Foote checkerboard kernel, so transitions pinpoint the exact bar where texture/harmony shifts)
  const wCh = (from, step, w) => {
    const h = new Array(12).fill(0);
    for (let k = 0; k < w; k++) {
      const wt = 1 / (1 + 0.5 * k), c = barCh[from + step * k];
      for (let p = 0; p < 12; p++) h[p] += c[p] * wt;
    }
    return h;
  };
  const wAvg = (arr, from, step, w) => {
    let s = 0, sw = 0;
    for (let k = 0; k < w; k++) {
      const wt = 1 / (1 + 0.5 * k), v = arr[from + step * k];
      if (v) { s += v * wt; sw += wt; }
    }
    return sw ? s / sw : 0;
  };

  // Musical novelty + cadence score at every candidate boundary bar i (1..B-1)
  const nov = new Float64Array(B);
  for (let i = 1; i < B; i++) {
    const w = Math.min(per, i, B - i);
    const harm = 1 - cos(wCh(i - 1, -1, w), wCh(i, 1, w));
    const d1 = wAvg(barN, i - 1, -1, w), d2 = wAvg(barN, i, 1, w);
    const dens = Math.abs(d2 - d1) / Math.max(1, (d1 + d2) / 2);
    const p1 = wAvg(barP, i - 1, -1, w), p2 = wAvg(barP, i, 1, w);
    const reg = p1 && p2 ? Math.min(1, Math.abs(p2 - p1) / 10) : 0;
    const extraRest = Math.max(0, rawRest[i] - medRest - 0.05);
    nov[i] = harm * 0.9 + Math.min(1, dens) * 1.4 + reg * 1.1 + extraRest * 0.6 - Math.min(0.8, tiedAt[i] * 0.25);
  }

  // Keep only sharp local novelty peaks (a boundary is where novelty rises above its neighbours)
  const peak = new Float64Array(B);
  for (let i = 1; i < B; i++) {
    const lo = i > 1 ? nov[i - 1] : 0, hi = i + 1 < B ? nov[i + 1] : 0;
    const prom = nov[i] - Math.max(lo, hi);
    if (prom > 0.05) peak[i] = nov[i] + prom * 0.5;
  }

  const minLen = 2, maxLen = per === 8 ? 8 : 6;
  const lenCost = (L) => {
    if (L === per) return 0;
    if (L === 2) return 0.7;
    if (L === 6) return 0.7;
    return 1.3; // odd bar counts (3, 5, 7) only win when novelty peak is genuinely strong
  };

  const dp = new Float64Array(B + 1).fill(Infinity);
  const prev = new Int32Array(B + 1).fill(-1);
  dp[0] = 0;
  for (let b = minLen; b <= B; b++) {
    for (let a = Math.max(0, b - maxLen); a <= b - minLen; a++) {
      if (dp[a] === Infinity) continue;
      const L = b - a;
      const boundaryReward = b < B ? peak[b] : 0;
      const c = dp[a] + lenCost(L) + 0.35 - boundaryReward;
      if (c < dp[b]) { dp[b] = c; prev[b] = a; }
    }
  }
  const cuts = [];
  for (let cur = B; cur > 0;) {
    const p = prev[cur];
    if (p < 0) return Array.from({ length: Math.ceil(B / per) }, (_, k) => k * per);
    cuts.push(p);
    cur = p;
  }
  return cuts.reverse();
}

/**
 * Cut the song into sections for the map.
 * With lyrics that name their sections ([Verse 1], [Chorus] in a tab), those are the sections. Otherwise
 * musical novelty (harmony, texture, rests) finds natural phrase boundaries, compares phrases by which notes
 * they use so repeating music shares a letter (A, B, C...), and adjusts boundaries for anacrusis pickup notes.
 * Returns [{ a, b, barA, barB, name, group, diff, level: 0 easy | 1 harder | 2 hardest, order }]:
 * sections that repeat share a group and an order number, so you learn them once.
 */
export function songMap(score, custom = null) {
  const bars = (score.bars || []).filter((x) => x.t < score.duration - 0.25);
  const notes = score.notes;
  if (!notes.length || bars.length < 2) return [];
  const end = score.duration;
  const barT = (i) => (i < bars.length ? bars[i].t : end);
  let secs = [];
  const named = (score.lyrics || []).filter((l) => l.section && l.t != null && isFinite(l.t));
  if (custom?.length) {
    // your own parts (the score page): each starts at the bar nearest its time; the same name = the same music
    for (const c of [...custom].sort((a, b) => a.t - b.t)) {
      let i = barIndex(bars, c.t);
      if (i + 1 < bars.length && bars[i + 1].t - c.t < c.t - bars[i].t) i++;
      if (secs.length && secs[secs.length - 1].i === i) { secs[secs.length - 1].name = c.name; continue; }
      secs.push({ i, name: c.name });
    }
    if (secs[0].i > 0) secs.unshift({ i: 0, name: 'Intro' });
    secs.forEach((s) => { s.group = partGroup(s.name); });
  } else if (named.length >= 2) {
    // a section starts at its first sung line, pulled back to that line's bar
    let lastName = null;
    for (const l of named) {
      if (l.section === lastName) continue;
      lastName = l.section;
      const i = barIndex(bars, Math.max(0, l.t + 0.15));
      if (secs.length && secs[secs.length - 1].i === i) { secs[secs.length - 1].name = l.section; continue; }
      secs.push({ i, name: l.section });
    }
    if (secs[0].i > 0) secs.unshift({ i: 0, name: 'Intro' });
    secs.forEach((s) => { s.group = partGroup(s.name); });
  } else {
    const starts = segmentBars(notes, bars, barT);
    const phrases = starts.map((i, k) => {
      const j = k + 1 < starts.length ? starts[k + 1] : bars.length;
      // 4-slot normalized fingerprint so phrases of similar harmonic shape match even if bar counts differ
      const h = [], t0 = barT(i), t1 = barT(j);
      for (let q = 0; q < 4; q++) h.push(...chroma(notes, t0 + ((t1 - t0) * q) / 4, t0 + ((t1 - t0) * (q + 1)) / 4));
      return { i, j, h };
    });
    const letters = [];
    for (const ph of phrases) {
      let g = letters.findIndex((L) => cos(L.h, ph.h) > 0.9);
      if (g < 0) { letters.push({ h: ph.h }); g = letters.length - 1; }
      ph.g = g;
    }
    for (const ph of phrases) {
      const last = secs[secs.length - 1];
      if (last && last.g === ph.g && ph.i - last.i < 16) continue;
      secs.push({ i: ph.i, g: ph.g });
    }
    // name them in the order the music first appears
    secs.forEach((s) => { s.name = 'Part ' + String.fromCharCode(65 + Math.min(25, s.g)); s.group = partGroup(s.name); });
  }
  // Adjust interior boundary times for pickup notes (anacrusis) so chunks end on cadences and start with pickups
  const startsT = secs.map((s, k) => {
    if (k === 0) return 0;
    const tb = barT(s.i);
    const prev = s.i > 0 ? barT(s.i - 1) : 0;
    return pickupBoundary(notes, tb, prev);
  });
  secs = secs.map((s, k) => {
    const j = k + 1 < secs.length ? secs[k + 1].i : bars.length;
    const a = startsT[k], b = k + 1 < secs.length ? startsT[k + 1] : end;
    return { a, b, i: s.i, j, barA: bars[s.i].n, barB: (bars[j - 1] || bars[s.i]).n, name: s.name, group: s.group };
  }).filter((s) => s.b - s.a > 0.5);
  for (const s of secs) s.diff = difficulty(notes, s.a, s.b);
  // levels by rank within the song: easiest third, middle, hardest third
  const ranked = [...secs].sort((x, y) => x.diff - y.diff);
  ranked.forEach((s, r) => { s.level = secs.length < 3 ? (r ? 1 : 0) : Math.min(2, Math.floor((3 * r) / secs.length)); });
  // learning order: easy first, and music that comes back often early (you get more of the song for it)
  const groups = new Map();
  for (const s of secs) {
    const g = groups.get(s.group) || { n: 0, diff: 0, first: s.a };
    g.n++; g.diff = Math.max(g.diff, s.diff); groups.set(s.group, g);
  }
  const order = [...groups.entries()].sort((x, y) => x[1].diff / (1 + 0.35 * (x[1].n - 1)) - y[1].diff / (1 + 0.35 * (y[1].n - 1)) || x[1].first - y[1].first);
  order.forEach(([g], k) => { groups.get(g).order = k + 1; });
  for (const s of secs) { s.order = groups.get(s.group).order; s.repeats = groups.get(s.group).n; }
  secs.groups = groups.size;
  return secs;
}

/** Pick a distinct name for a newly split second half so it gets its own learning group. */
function splitNameFor(base, used) {
  const clean = String(base || 'Part').replace(/\s+[a-z]$/i, '').trim() || 'Part';
  if (/^part [a-z]$/i.test(base || '')) {
    for (let c = 0; c < 26; c++) {
      const cand = 'Part ' + String.fromCharCode(65 + c);
      if (!used.has(cand)) return cand;
    }
  }
  for (const suf of ['b', 'c', 'd', 'e', 'f', 'g', 'h']) {
    const cand = `${clean} ${suf}`;
    if (!used.has(cand)) return cand;
  }
  return clean + ' part';
}

/**
 * Split part `idx` of a song map into two parts at bar index `atBar` (defaults to the midpoint bar).
 * Returns [{ i, name }] suitable for editParts, or null if the part is shorter than 2 bars.
 */
export function splitPart(map, idx, atBar = null, newName = null) {
  const s = map?.[idx];
  if (!s || s.j - s.i < 2) return null;
  const cut = (atBar != null && atBar > s.i && atBar < s.j) ? atBar : s.i + Math.floor((s.j - s.i) / 2);
  const used = new Set(map.map((x) => x.name));
  const name = (newName || '').trim() || splitNameFor(s.name, used);
  const out = map.map((x) => ({ i: x.i, name: x.name }));
  out.splice(idx + 1, 0, { i: cut, name });
  return out;
}

/**
 * Merge part `idx` with its neighbour (`dir = -1` previous, `dir = +1` next).
 * Returns [{ i, name }] suitable for editParts, or null if there is no neighbour in that direction.
 */
export function mergeParts(map, idx, dir = 1) {
  if (!map?.length || idx < 0 || idx >= map.length) return null;
  const drop = dir < 0 ? idx : idx + 1;
  if (drop <= 0 || drop >= map.length) return null;
  return map.filter((_, k) => k !== drop).map((x) => ({ i: x.i, name: x.name }));
}

/**
 * Resize part `idx` to cover bar indices [newI, newJ), adjusting neighbours cleanly.
 * Returns [{ i, name }] suitable for editParts, or null if invalid.
 */
export function resizePart(map, idx, newI, newJ, totalBars) {
  const s = map?.[idx];
  if (!s || !totalBars) return null;
  const a = Math.max(0, Math.min(totalBars - 1, Math.round(newI)));
  const b = Math.max(a + 1, Math.min(totalBars, Math.round(newJ)));
  const out = [];
  for (let k = 0; k < map.length; k++) {
    if (k === idx) continue;
    const p = map[k];
    if (p.i < a) out.push({ i: p.i, name: p.name });
    else if (p.i >= b) out.push({ i: p.i, name: p.name });
  }
  out.push({ i: a, name: s.name });
  if (b < totalBars && !out.some((p) => p.i === b)) {
    const cover = map.find((p) => p.i <= b && p.j > b);
    const used = new Set([...map.map((x) => x.name), ...out.map((x) => x.name)]);
    const afterName = cover && cover !== s ? cover.name : splitNameFor(s.name, used);
    out.push({ i: b, name: afterName });
  }
  out.sort((x, y) => x.i - y.i);
  if (out[0].i > 0) out.unshift({ i: 0, name: map[0]?.name || 'Intro' });
  return out;
}

// ---------- the notes to play now ----------
const SUP = ['', '¹', '²', '³', '⁴', '⁵'];
/**
 * The next notes for each hand you play: the first onset at or after `time` that isn't played yet.
 * Returns { R: 'E♭² G⁴', L: 'C⁵' } (finger numbers as superscripts when `fingers`).
 */
export function nextNotes(notes, time, hands, { flats = true, fingers = false, window = 0.15 } = {}) {
  let lo = 0, hi = notes.length; // first note starting at or after time - window (notes are time-sorted)
  while (lo < hi) { const m = (lo + hi) >> 1; if (notes[m].t < time - window) lo = m + 1; else hi = m; }
  const out = {};
  for (const h of ['R', 'L']) {
    if (hands[h] === 'hide') continue;
    let t0 = null;
    const ps = [];
    for (let i = lo; i < notes.length; i++) {
      const n = notes[i];
      if (n.hand !== h || n.hit) continue;
      if (t0 == null) t0 = n.t;
      if (n.t - t0 > 0.04) break;
      ps.push(n);
    }
    if (ps.length && t0 - time < 8) out[h] = ps.sort((a, b) => a.p - b.p).map((n) => spell(n.p, flats) + (fingers && n.f ? SUP[n.f] : '')).join(' ');
  }
  return out;
}

// ---------- getting up to speed ----------
export const LADDER = { clean: 2, slips: 2, bpm: 3, min: 40 };
/**
 * The practice coach's last step: after two clean passes in a row the speed goes up about 3 beats a minute, up to
 * 100%; after two passes in a row with slips it goes back down as much, so mistakes don't get practised in.
 * st = { speed (%), streak, slips }, bpm = the song's tempo at 100%. Returns the new state, with move: 1, -1 or 0.
 */
export function ladder(st, clean, bpm) {
  const step = Math.max(1, Math.round((100 * LADDER.bpm) / (bpm || 100)));
  let { speed, streak = 0, slips = 0 } = st;
  if (clean) { streak++; slips = 0; } else { slips++; streak = 0; }
  if (streak >= LADDER.clean && speed < 100) return { speed: Math.min(100, speed + step), streak: 0, slips: 0, move: 1 };
  if (slips >= LADDER.slips && speed > LADDER.min) return { speed: Math.max(LADDER.min, speed - step), streak: 0, slips: 0, move: -1 };
  return { speed, streak, slips, move: 0 };
}
