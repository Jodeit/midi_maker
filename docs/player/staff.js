// Sheet music view: the song on a grand staff (treble = right hand, bass = left hand) that scrolls right to left
// past a fixed play line, for sight reading instead of falling notes.
//
// engrave() turns the score's notes (seconds) into notation once per score: onsets and lengths snapped to a
// sixteenth of the beat grid, chords, note values, rests, accidentals in the key, beams. drawStaff() then only
// draws what is on screen each frame. Spacing is by beat (not seconds), so a song with a drifting tempo still
// reads evenly. Glyphs come from Bravura (SMuFL, OFL licence), subset to fonts/bravura-keys.woff2.
import { cutBand, CUT_COLOR } from './render.js';

// ---------- beat grid ----------
/** Beat position (fractional beat index) of time t on the score's beat grid; steady beats past either end. */
export function beatPos(beats, t) {
  if (!beats || beats.length < 2) return t * 2; // 120 bpm
  const n = beats.length;
  if (t <= beats[0].t) return (t - beats[0].t) / (beats[1].t - beats[0].t || 0.5);
  if (t >= beats[n - 1].t) return n - 1 + (t - beats[n - 1].t) / (beats[n - 1].t - beats[n - 2].t || 0.5);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m].t <= t) lo = m; else hi = m; }
  return lo + (t - beats[lo].t) / (beats[hi].t - beats[lo].t || 0.5);
}
/** The time at beat position b (inverse of beatPos). */
export function timeAtBeat(beats, b) {
  if (!beats || beats.length < 2) return b / 2;
  const n = beats.length;
  if (b <= 0) return beats[0].t + b * (beats[1].t - beats[0].t);
  if (b >= n - 1) return beats[n - 1].t + (b - n + 1) * (beats[n - 1].t - beats[n - 2].t);
  const i = Math.floor(b);
  return beats[i].t + (b - i) * (beats[i + 1].t - beats[i].t);
}

// ---------- spelling ----------
const LETTER_PC = [0, 2, 4, 5, 7, 9, 11]; // C D E F G A B
const SHARP_SPELL = [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [3, 0], [3, 1], [4, 0], [4, 1], [5, 0], [5, 1], [6, 0]];
const FLAT_SPELL = [[0, 0], [1, -1], [1, 0], [2, -1], [2, 0], [3, 0], [4, -1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]];
// C major / A minor: the usual mixed spelling (C♯ E♭ F♯ A♭ B♭, G♯ in A minor below)
const C_SPELL = [[0, 0], [0, 1], [1, 0], [2, -1], [2, 0], [3, 0], [3, 1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]];
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B (letter indexes)
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3]; // B E A D G C F

/** Alteration (-1, 0, 1) each letter C..B carries in a key signature of `sig` sharps (negative = flats). */
export function keyAlters(sig = 0) {
  const a = new Array(7).fill(0);
  if (sig > 0) SHARP_ORDER.slice(0, sig).forEach((l) => (a[l] = 1));
  if (sig < 0) FLAT_ORDER.slice(0, -sig).forEach((l) => (a[l] = -1));
  return a;
}

/** A function pitch -> { step (diatonic, C4 = 28), alter } for a key ({ pc, minor, sig } from learn.js detectKey). */
export function speller(key) {
  const sig = key?.sig || 0;
  const table = sig > 0 ? SHARP_SPELL : sig < 0 ? FLAT_SPELL : C_SPELL;
  const fixed = new Map();
  if (key) {
    // the key's own notes are spelled from its signature (so F♯ major has E♯, G♭ major has C♭)
    const alters = keyAlters(sig);
    for (let l = 0; l < 7; l++) fixed.set((LETTER_PC[l] + alters[l] + 12) % 12, [l, alters[l]]);
    if (key.minor) { // the raised 7th of a minor key: G♯ in A minor, C♯ in D minor, not D♭
      const tonic = fixed.get(key.pc);
      if (tonic) {
        const l = (tonic[0] + 6) % 7, pc = (key.pc + 11) % 12;
        let alt = pc - LETTER_PC[l];
        if (alt < -6) alt += 12; if (alt > 6) alt -= 12;
        if (Math.abs(alt) <= 1) fixed.set(pc, [l, alt]);
      }
    }
  }
  return (p) => {
    const pc = p % 12;
    const [l, alter] = fixed.get(pc) || table[pc];
    const oct = Math.floor((p - alter) / 12) - 1;
    return { step: (oct + 1) * 7 + l - 7, alter, letter: l };
  };
}
// step numbers: C4 = 28 (octave 4 * 7). Treble lines E4 G4 B4 D5 F5 = 30..38, bass G2 B2 D3 F3 A3 = 18..26.
export const TREBLE = { bottom: 30, mid: 34, top: 38 };
export const BASS = { bottom: 18, mid: 22, top: 26 };
export const CLEFS = { G: TREBLE, F: BASS };
export const HOME = { R: 'G', L: 'F' };
// key signature positions in treble clef (bass clef: two octaves = 14 steps lower)
const SHARP_STEPS = [38, 35, 39, 36, 33, 37, 34], FLAT_STEPS = [34, 37, 33, 36, 32, 35, 31];

// ---------- engraving ----------
const VALUES = [4, 3, 2, 1.5, 1, 0.75, 0.5, 0.25]; // in beats (a beat is a quarter note)
const EPS = 1e-6;
const VAL = { keyGain: 0.15, keyRatio: 0.35 }; // how clearly a new key must fit before the signature changes
const isGrid = (x, g) => Math.abs(x * g - Math.round(x * g)) < 1e-4;
const T3 = 1 / 3;

/**
 * Onset/offset snapping. Exact: sixteenths, but an onset near an eighth goes there (transcriptions wobble around
 * the beat), and a beat whose notes sit on thirds is a triplet. Easy: eighths only, no triplets.
 */
function snapper(easy) {
  if (easy) return { on: (b) => Math.round(b * 2) / 2, off: (b) => Math.round(b * 2) / 2, unit: 0.5 };
  return {
    on: (b) => (Math.abs(b * 2 - Math.round(b * 2)) < 0.3 ? Math.round(b * 2) / 2 : Math.round(b * 4) / 4),
    off: (b) => Math.round(b * 4) / 4, unit: 0.25,
  };
}

/** Beats (integer index) of one staff whose onsets read as triplet eighths. */
export function tripletBeats(onsets) {
  const by = new Map();
  for (const b of onsets) {
    const k = Math.floor(b + 0.08), f = b - k;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(f);
  }
  const out = new Set();
  for (const [k, all] of by) {
    // one entry per onset (a chord's notes start together)
    const fs = [];
    for (const f of all.sort((a, b) => a - b)) if (!fs.length || f - fs[fs.length - 1] > 0.04) fs.push(f);
    let e3 = 0, e4 = 0;
    const thirds = new Set();
    for (const f of fs) {
      const r3 = Math.round(f * 3), r4 = Math.round(f * 4);
      e3 += Math.abs(f - r3 / 3); e4 += Math.abs(f - r4 / 4);
      if (r3 % 3 && Math.abs(f - r3 / 3) < 0.06) thirds.add(r3);
    }
    // a clear third of a beat, and thirds fit the whole beat much better than sixteenths
    // two or more onsets in the beat, one clearly on a third, and thirds fit them all much better than sixteenths
    if (thirds.size && fs.length >= 2 && e3 < e4 * 0.5 && e4 > 0.12 && e3 / fs.length < 0.04) out.add(k);
  }
  return out;
}

/**
 * Notation for a score. Returns { staves: { R: [...items], L: [...items] }, bars: [{ b, n }], bpb, key, sig }.
 * Items: { kind: 'chord', b, val, dv, heads: [{ step, alter, letter, acc, p, notes }], beam, trip, tie (next piece
 * of the same notes, when tied), tied (continues the previous piece) } or { kind: 'rest', b, val, dv, trip, whole }.
 * b = beat position, val = length in beats, dv = the plain value drawn (a triplet eighth has val 1/3, dv 0.5).
 * hands: { R, L } as in the engine ('you' | 'auto' | 'hide'); a hidden hand gets an empty staff.
 * opts.easy: eighths only (no sixteenths or triplets), for easier reading.
 */
export function engrave(score, key, bpb = 4, hands = { R: 'you', L: 'you' }, opts = {}) {
  const beats = score.beats || [];
  key = notationKey(score.notes, key);
  const snap = snapper(!!opts.easy);
  // bar lines as beat positions
  let bars = (score.bars || []).map((b) => ({ b: Math.round(beatPos(beats, b.t)), n: b.n }));
  if (!bars.length) for (let i = 0, n = 1; i <= beatPos(beats, score.duration) + bpb; i += bpb, n++) bars.push({ b: i, n });
  const end = Math.max(beatPos(beats, score.duration), bars[bars.length - 1].b) + bpb;
  const barStarts = bars.map((x) => x.b);
  const barOf = (b) => { // index of the bar holding beat position b
    let lo = 0, hi = barStarts.length - 1;
    if (b < barStarts[0] - EPS) return -1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (barStarts[m] <= b + EPS) lo = m; else hi = m - 1; }
    return lo;
  };
  const barEnd = (i) => (i < 0 ? barStarts[0] : i + 1 < barStarts.length ? barStarts[i + 1] : barStarts[i] + bpb);
  const barStart = (i) => (i < 0 ? Math.floor(barStarts[0] - bpb) : barStarts[i]);

  // key changes: bar by bar, the signature that needs the fewest accidentals over the next 8 bars, switched only
  // when it clearly fits better (a modulation, a last chorus a step up), not for a passing chord
  const nb = barStarts.length;
  const hist = Array.from({ length: nb }, () => new Array(12).fill(0));
  for (const n of score.notes) {
    const bi = barOf(beatPos(beats, n.t));
    if (bi >= 0) hist[bi][n.p % 12] += Math.min(n.d, 2) + 0.05;
  }
  const keyCost = (h, sig) => {
    const a = keyAlters(sig);
    const inKey = new Set(LETTER_PC.map((pc, l) => (pc + a[l] + 12) % 12));
    return h.reduce((t, w, pc) => t + (inKey.has(pc) ? 0 : w), 0);
  };
  const barKey = new Array(nb).fill(key);
  const keys = [{ b: barStarts[0], key }];
  if (!opts.oneKey && !key?.fromSheet) {
    let cur = key;
    for (let i = 0; i < nb; i++) {
      const win = new Array(12).fill(0);
      for (let j = i; j < Math.min(nb, i + 8); j++) hist[j].forEach((w, pc) => (win[pc] += w));
      const total = win.reduce((a, b) => a + b, 0);
      let best = cur.sig || 0, bestCost = keyCost(win, best);
      for (let sg = -6; sg <= 6; sg++) { const c = keyCost(win, sg) + Math.abs(sg - (cur.sig || 0)) * 1e-6; if (c < bestCost - 1e-9) { bestCost = c; best = sg; } }
      const now = keyCost(win, cur.sig || 0);
      // the first bars pick their own key freely; later a change has to be clear, start right here and last
      const clear = (from) => {
        const w2 = new Array(12).fill(0);
        for (let j = from; j < Math.min(nb, from + 8); j++) hist[j].forEach((w, pc) => (w2[pc] += w));
        const t2 = w2.reduce((a, b) => a + b, 0), n2 = keyCost(w2, cur.sig || 0), b2 = keyCost(w2, best);
        return t2 > 4 && n2 - b2 > t2 * VAL.keyGain && b2 < n2 * VAL.keyRatio;
      };
      if (best !== (cur.sig || 0) && total > 4 && (i === 0 ? bestCost < now : clear(i) && clear(Math.min(nb - 1, i + 4)))
        && keyCost(hist[i], best) <= keyCost(hist[i], cur.sig || 0)) {
        cur = best === (key.sig || 0) ? key : { pc: (best * 7 % 12 + 12) % 12, minor: false, sig: best };
        if (i > 0) keys.push({ b: barStarts[i], key: cur }); else keys[0].key = cur;
      }
      barKey[i] = cur;
    }
  }
  const spellers = new Map();
  const spellFor = (k) => { if (!spellers.has(k)) spellers.set(k, speller(k)); return spellers.get(k); };

  // clefs: the top staff turns to bass clef when the right hand stays low for two bars or more (and the left hand
  // to treble when it stays high), so the notes don't hang on a ladder of ledger lines
  const clefs = { R: [], L: [] }, barClef = { R: [], L: [] };
  for (const hand of ['R', 'L']) {
    const home = hand === 'R' ? 'G' : 'F';
    const med = new Array(nb).fill(null);
    const byBar = Array.from({ length: nb }, () => []);
    for (const n of score.notes) if (n.hand === hand) { const bi = barOf(beatPos(beats, n.t)); if (bi >= 0) byBar[bi].push(n.p); }
    byBar.forEach((ps, i) => { if (ps.length) { ps.sort((a, b) => a - b); med[i] = { m: ps[ps.length >> 1], lo: ps[0], hi: ps[ps.length - 1] }; } });
    const away = (x) => x && (hand === 'R' ? x.hi <= 60 && x.m <= 55 : x.lo >= 57 && x.m >= 65);
    const back = (x) => x && (hand === 'R' ? x.m >= 60 : x.m <= 59);
    let cur = home;
    clefs[hand].push({ b: barStarts[0], clef: home });
    for (let i = 0; i < nb; i++) {
      if (cur === home && away(med[i]) && away(med[i + 1])) cur = home === 'G' ? 'F' : 'G';
      else if (cur !== home && back(med[i])) cur = home;
      if (clefs[hand][clefs[hand].length - 1].clef !== cur) {
        if (i === 0) clefs[hand][0].clef = cur; else clefs[hand].push({ b: barStarts[i], clef: cur });
      }
      barClef[hand][i] = cur;
    }
  }

  const staves = {};
  let beamId = 0;
  for (const hand of ['R', 'L']) {
    const items = [];
    staves[hand] = items;
    if (hands[hand] === 'hide') continue;
    const mine = score.notes.filter((n) => n.hand === hand);
    const raw = mine.map((n) => beatPos(beats, n.t));
    const trip = opts.easy ? new Set() : tripletBeats(raw);
    const inTrip = (b) => trip.has(Math.floor(b + EPS));
    // chords: notes that start together after snapping
    const byOn = new Map();
    mine.forEach((n, i) => {
      const b = raw[i], k = Math.floor(b + 0.08);
      let on = trip.has(k) ? k + Math.round((b - k) * 3) / 3 : snap.on(b);
      on = Math.round(on * 12) / 12;
      const bo = beatPos(beats, n.t + n.d);
      const off = Math.max(on + (trip.has(k) ? T3 : snap.unit), inTrip(bo) ? Math.round(bo * 3) / 3 : snap.off(bo));
      const id = on.toFixed(4);
      let c = byOn.get(id);
      if (!c) byOn.set(id, (c = { b: on, end: off, notes: [] }));
      c.end = Math.max(c.end, off);
      c.notes.push(n);
    });
    const chords = [...byOn.values()].sort((a, b) => a.b - b.b);
    // one voice per staff: a chord lasts until the next one starts. It is cut into tied pieces at bar lines and
    // where one value can't show its length (a quarter tied to a sixteenth, say).
    const pieces = [];
    chords.forEach((c, i) => {
      let e = c.end;
      if (i + 1 < chords.length) e = Math.min(e, chords[i + 1].b);
      const ps = [...new Set(c.notes.map((n) => n.p))].sort((x, y) => x - y);
      let prev = null;
      const add = (b, val, dv, isTrip) => {
        const pc = { kind: 'chord', b, val, dv, ps, notes: c.notes, trip: isTrip ? Math.floor(b + EPS) : null, beam: null, tied: !!prev };
        if (prev) prev.tie = pc;
        prev = pc; pieces.push(pc);
      };
      if (inTrip(c.b)) { // a triplet note lasts to the end of its beat at most
        const k = Math.floor(c.b + EPS);
        const len = Math.max(T3, Math.min(e, k + 1) - c.b);
        const n3 = Math.max(1, Math.min(3, Math.round(len * 3)));
        if (n3 === 3) add(c.b, 1, 1, false); else add(c.b, n3 / 3, n3 === 1 ? 0.5 : 1, true);
        return;
      }
      let pos = c.b;
      while (e - pos > EPS) {
        const bi = barOf(pos), z = Math.min(e, barEnd(bi));
        const k = Math.floor(pos + EPS);
        if (inTrip(pos) || (z - pos < 0.25 - EPS)) break; // ran into a triplet beat or less than a sixteenth
        const v = pieceValue(pos - barStart(bi), z - pos, bpb, snap.unit);
        if (!v) break;
        // a run that would end inside a triplet beat stops at that beat
        // Easier to read: fewer ties. What one value can't show inside a bar becomes rest (a held note looks
        // shorter, as a pedalled one does in printed music); a note only goes on over the bar line when it
        // fills its bar to the end and holds at least a beat more.
        if (opts.easy && prev && !(Math.abs(pos - barStart(bi)) < EPS && z - pos >= 1 - EPS && prev.b + prev.val >= pos - EPS)) break;
        add(pos, v, v, false);
        pos += v;
        if (opts.easy && pos < z - EPS) break;
        if (inTrip(pos) && Math.floor(pos + EPS) !== k) break;
      }
    });
    // rests fill the gaps, bar by bar; accidentals follow the key signature, changed by any accidental earlier in
    // the bar on that line or space (a note tied over from the bar before shows none)
    let pi = 0;
    // notes before bar 1 are a pickup: shown from its first note (no rests before it)
    const pickup = pieces.length && pieces[0].b < barStarts[0] - EPS;
    for (let bi = pickup ? -1 : 0; bi < barStarts.length; bi++) {
      const a = bi < 0 ? pieces[0].b : barStarts[bi], z = barEnd(bi);
      if (a >= end) break;
      const inBar = [];
      while (pi < pieces.length && pieces[pi].b < z - EPS) { if (pieces[pi].b >= a - EPS) inBar.push(pieces[pi]); pi++; }
      if (!inBar.length) { items.push({ kind: 'rest', b: a, val: z - a, dv: z - a, whole: true }); continue; }
      let pos = a;
      for (const c of inBar) {
        if (c.b > pos + EPS) rests(items, pos, c.b, a, inTrip);
        pos = Math.max(pos, c.b + c.val);
      }
      if (z > pos + EPS) rests(items, pos, z, a, inTrip);
      const state = new Map();
      const bk = Math.max(0, bi);
      const spell = spellFor(barKey[bk]), alters = keyAlters(barKey[bk]?.sig || 0);
      for (const c of inBar) {
        c.clef = barClef[hand][bk];
        c.heads = c.ps.map((p) => {
          const sp = spell(p);
          const cur = state.has(sp.step) ? state.get(sp.step) : alters[sp.letter];
          const acc = c.tied ? null : cur !== sp.alter ? sp.alter : null;
          if (!c.tied) state.set(sp.step, sp.alter);
          return { step: sp.step, alter: sp.alter, letter: sp.letter, acc, p, notes: c.notes.filter((n) => n.p === p) };
        });
        delete c.ps;
        items.push(c);
      }
    }
    items.sort((x, y) => x.b - y.b || (x.kind === 'rest') - (y.kind === 'rest'));
    // beams: eighths and sixteenths back to back inside one beat (a triplet: its three notes); in 2/4 and 4/4
    // two beats of plain eighths share a beam (half a bar), as printed music does
    const groups = [];
    let group = [];
    const flush = () => { if (group.length) groups.push(group); group = []; };
    for (const it of items) {
      const short = it.kind === 'chord' && it.dv < 1 - EPS;
      const prev = group[group.length - 1];
      if (short && prev && Math.floor(it.b + EPS) === Math.floor(prev.b + EPS) && Math.abs(prev.b + prev.val - it.b) < 1e-4) group.push(it);
      else { flush(); if (short) group = [it]; }
    }
    flush();
    const eighths = (gr) => gr.length === 2 && gr.every((x) => Math.abs(x.val - 0.5) < EPS && x.trip == null) && isGrid(gr[0].b, 1);
    const merged = [];
    for (let i = 0; i < groups.length; i++) {
      const g1 = groups[i], g2 = groups[i + 1];
      const rel = g1[0].b - barStart(barOf(g1[0].b));
      if (g2 && bpb % 2 === 0 && Math.round(rel) % 2 === 0 && eighths(g1) && eighths(g2)
        && Math.abs(g2[0].b - g1[0].b - 1) < EPS && barOf(g2[0].b) === barOf(g1[0].b)) { merged.push([...g1, ...g2]); i++; }
      else merged.push(g1);
    }
    for (const gr of merged) if (gr.length > 1) { beamId++; for (const c of gr) c.beam = beamId; }
  }
  return { staves, bars, bpb, key, sig: key?.sig || 0, end, keys, clefs };
}

/**
 * The key signature to write: the one that needs the fewest accidentals (by note length). The key found by
 * learn.js stays when it is as good, so minor keys keep their raised 7th; otherwise the major key of that signature.
 */
export function notationKey(notes, key) {
  if (key?.fromSheet) return key;
  const h = new Array(12).fill(0);
  for (const n of notes) h[n.p % 12] += Math.min(n.d, 2) + 0.05;
  const cost = (sig) => {
    const a = keyAlters(sig);
    const inKey = new Set(LETTER_PC.map((pc, l) => (pc + a[l] + 12) % 12));
    return h.reduce((t, w, pc) => t + (inKey.has(pc) ? 0 : w), 0);
  };
  let best = 0, bestCost = Infinity;
  for (let sig = -6; sig <= 6; sig++) { const c = cost(sig) + Math.abs(sig) * 1e-6; if (c < bestCost) { bestCost = c; best = sig; } }
  if (key && cost(key.sig || 0) <= bestCost * 1.05 + 1e-9) return key;
  const pc = (best * 7 % 12 + 12) % 12; // C, G, D... / F, B♭...
  return { pc, minor: false, sig: best };
}

/**
 * The length of the next tied piece of a note starting `pos` beats into the bar, with `left` beats to go: the
 * longest plain or dotted value that starts there in a readable way (an off-beat eighth gets at most a quarter, an
 * off-beat sixteenth at most what's left of its beat; in 4/4 nothing longer than a quarter crosses the middle
 * of the bar unless it starts on a beat).
 */
function pieceValue(pos, left, bpb, unit) {
  const frac = pos - Math.floor(pos + EPS);
  let max = left;
  if (frac > EPS) max = Math.min(max, Math.abs(frac - 0.5) < EPS ? 1 : Math.abs(frac - 0.25) < EPS ? 0.75 : 1 - frac);
  for (const v of VALUES) {
    if (v > max + EPS || v < unit - EPS) continue;
    if (v === 3 && !isGrid(pos, 1)) continue;
    if (bpb === 4 && v > 1 && frac < EPS && pos % 2 === 1 && pos + v > 2 + EPS && v !== 2) continue; // no dotted half from beat 2
    return v;
  }
  return left >= unit - EPS ? unit : 0;
}

/** Rests from beat a to z (bar starting at barA): the biggest that start on their own beat; triplet thirds inside a triplet beat. */
function rests(items, a, z, barA, inTrip) {
  let pos = a;
  while (z - pos > 1e-4) {
    const k = Math.floor(pos + EPS);
    if (inTrip(pos) || !isGrid(pos, 4)) { // inside a triplet beat: rests of a third
      const stop = Math.min(z, k + 1);
      while (stop - pos > 1e-4) { items.push({ kind: 'rest', b: pos, val: T3, dv: 0.5, trip: k }); pos += T3; }
      pos = Math.round(pos * 12) / 12;
      continue;
    }
    const rel = pos - barA;
    let lim = z - pos;
    if (inTrip(z - EPS) && !isGrid(z, 1)) lim = Math.floor(z) - pos; // stop where the triplet beat starts
    let v = 0;
    for (const c of [2, 1, 0.5, 0.25]) if (c <= lim + EPS && Math.abs(rel / c - Math.round(rel / c)) < 1e-4) { v = c; break; }
    if (!v) { if (lim > EPS) v = Math.min(lim, 0.25); else { pos = Math.floor(z); continue; } }
    items.push({ kind: 'rest', b: pos, val: v, dv: v });
    pos += v;
  }
}

// ---------- drawing ----------
export const MUSIC_FONT = 'BravuraKeys';
export const G = {
  brace: '', gClef: '', fClef: '', whole: '', half: '', black: '',
  flag8Up: '', flag8Down: '', flag16Up: '', flag16Down: '',
  flat: '', natural: '', sharp: '',
  restWhole: '', restHalf: '', restQuarter: '', rest8: '', rest16: '',
};
export const digits = (n) => String(n).split('').map((d) => String.fromCharCode(0xE080 + +d)).join('');
const ACC = { 1: G.sharp, '-1': G.flat, 0: G.natural };
const ACC_W = { 1: 1.0, '-1': 0.9, 0: 0.7 };

let fontReady = false;
/** Load the music font (once); drawStaff shows a note until it's ready. */
export function loadMusicFont(url) {
  if (fontReady || typeof FontFace === 'undefined') return Promise.resolve();
  const f = new FontFace(MUSIC_FONT, `url(${url})`);
  return f.load().then((ff) => { document.fonts.add(ff); fontReady = true; }).catch((e) => console.warn('music font', e));
}
export const musicFontReady = () => fontReady;

/**
 * Horizontal layout, in staff spaces: each beat gets k spaces, but a stretch between two onsets is never narrower
 * than its notes need (head, dot, flag, the next chord's accidentals, a bar line), so busy bars open up instead
 * of piling up. Returns u(b) (beat -> spaces from the start) and its inverse b(u). Cached per k on the notation.
 */
export function spacing(eng, k) {
  eng._sp ||= new Map();
  const key = k.toFixed(3);
  if (eng._sp.has(key)) return eng._sp.get(key);
  const right = new Map(), left = new Map(); // beat -> room needed after / before it
  const put = (m, b, w) => { const id = Math.round(b * 48); m.set(id, Math.max(m.get(id) || 0, w)); };
  for (const items of Object.values(eng.staves)) for (const it of items) {
    if (it.kind === 'rest') { put(right, it.b, it.whole ? 0 : 1.6); continue; }
    const seconds = it.heads.some((h, i) => i && h.step - it.heads[i - 1].step === 1);
    let w = (it.dv >= 4 ? 1.7 : 1.18) + (seconds ? 1.18 : 0) + 0.55;
    if ([3, 1.5, 0.75].includes(it.dv)) w += 0.7;
    if (!it.beam && it.dv < 1) w += 0.9; // a flag
    put(right, it.b, w);
    const accs = it.heads.filter((h) => h.acc != null).length;
    if (accs) put(left, it.b, 0.4 + 1.25 * Math.min(3, accs > 1 ? 2 : 1));
  }
  for (const bar of eng.bars) put(left, bar.b, 1.2);
  const extra = new Map(); // a key or clef change at a bar line needs room of its own
  const add = (b, w) => { const id = Math.round(b * 48); extra.set(id, (extra.get(id) || 0) + w); };
  (eng.keys || []).forEach((k, i) => { if (i) add(k.b, Math.max(1, Math.abs(k.key.sig || 0), Math.abs(eng.keys[i - 1].key.sig || 0)) * 1.05 + 1.2); });
  for (const st of Object.values(eng.clefs || {})) st.forEach((c, i) => { if (i) add(c.b, 2.6); });
  for (const [id, w] of extra) left.set(id, (left.get(id) || 0) + w);
  const ids = [...new Set([...right.keys(), ...left.keys()])].sort((a, b) => a - b);
  // One steady width per beat for the whole song, so the music scrolls at an even speed (Tom: a
  // variable width made the scroll speed up in busy bars). It is wide enough for nearly every
  // pair of neighbours (95th percentile of the room they need), capped so sparse songs stay readable.
  const ratios = [];
  for (let i = 1; i < ids.length; i++) {
    const db = (ids[i] - ids[i - 1]) / 48;
    ratios.push(((right.get(ids[i - 1]) || 0) + (left.get(ids[i]) || 0)) / db);
  }
  ratios.sort((a, b) => a - b);
  const p95 = ratios.length ? ratios[Math.floor(0.95 * (ratios.length - 1))] : 0;
  k = Math.max(k, Math.min(p95, k * 2.5));
  const bs = [ids.length ? ids[0] / 48 : 0], us = [0];
  for (let i = 1; i < ids.length; i++) { bs.push(ids[i] / 48); us.push(bs[i] * k - bs[0] * k); }
  const n = bs.length;
  const find = (arr, x) => { let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arr[m] <= x) lo = m; else hi = m; } return lo; };
  const sp = {
    u: (b) => {
      if (n < 2 || b <= bs[0]) return us[0] + (b - bs[0]) * k;
      if (b >= bs[n - 1]) return us[n - 1] + (b - bs[n - 1]) * k;
      const i = find(bs, b);
      return us[i] + (b - bs[i]) / (bs[i + 1] - bs[i]) * (us[i + 1] - us[i]);
    },
    b: (u) => {
      if (n < 2 || u <= us[0]) return bs[0] + (u - us[0]) / k;
      if (u >= us[n - 1]) return bs[n - 1] + (u - us[n - 1]) / k;
      const i = find(us, u);
      return bs[i] + (u - us[i]) / (us[i + 1] - us[i]) * (bs[i + 1] - bs[i]);
    },
  };
  eng._sp.set(key, sp);
  return sp;
}

/** Geometry shared by drawing and touch: staff space, where each staff sits, the play line. `top`: px kept free above (lyrics). */
export function staffLayout(W, H, zoom = 3, top = 0) {
  H -= top;
  const s = Math.max(7, Math.min(16, H / 20)); // staff space in px
  const gap = s * 6.5; // treble bottom line to bass top line
  const total = 8 * s + gap;
  const trebleTop = top + Math.round((H - total) / 2 + s * 0.6);
  const bassTop = trebleTop + 4 * s + gap;
  const panel = s * (2.2 + 3.2 + 2.2) + 4; // brace + clef + key signature/time, widened per key in drawStaff
  const ppb = s * Math.max(3.2, 24 / zoom); // px per beat: "Note speed" further ahead = closer together
  return { s, trebleTop, bassTop, panel, ppb, W, H: H + top };
}

/**
 * The staff ('R' treble, 'L' bass) a pressed key belongs on when it didn't hit a written note: that of the note it
 * was closest to around `time`, so middle C goes on the bass staff while the left hand plays there. On
 * a tie a hand you play wins over one the app plays; with nothing written nearby, middle C and up is treble.
 */
export function pressedStaff(notes, p, time, hands = { R: 'you', L: 'you' }) {
  let best = null, cost = Infinity;
  for (const n of notes) {
    if (n.t > time + 1) break;
    if (hands[n.hand] === 'hide') continue;
    const away = Math.max(0, n.t - time, time - n.t - n.d), dp = Math.abs(n.p - p);
    if (away > 1 || dp > 7) continue;
    const c = dp * 10 + (hands[n.hand] === 'you' ? 0 : 5) + away;
    if (c < cost) { cost = c; best = n.hand; }
  }
  return best || (p >= 60 ? 'R' : 'L');
}

/**
 * Draw the grand staff in the area 0..W x 0..H.
 * v = { score, time, eng (from engrave), theme, hands, waitAt, waiting, pulse, loop, zoom, labels }
 */
export function drawStaff(g, W, H, v) {
  const T = v.theme;
  const L = staffLayout(W, H, v.zoom, v.top);
  const { s, ppb } = L;
  const eng = v.eng;
  const beats = v.score.beats || [];
  const ink = T.ink, faint = T.staff;
  const keys = eng.keys || [{ b: -1e9, key: eng.key }];
  const maxSig = Math.max(...keys.map((k) => Math.abs(k.key?.sig || 0)));
  const ksW = maxSig * s * 1.05;
  const panel = s * 1.8 + s * 3.4 + ksW + s * 2.6;
  const now = beatPos(beats, v.time);
  const sp = spacing(eng, ppb / s);
  // the play line sits about half a bar in, so what you just played stays in view behind it
  const pxBeat = (sp.u(1) - sp.u(0)) * s;
  const playX = Math.round(panel + Math.max(s * 3, Math.min(pxBeat * (eng.bpb || 4) / 2 + s, W * 0.4)));
  // where the music is: the beat grid tracked from a recording wobbles a little from beat to beat, so the
  // scroll follows its average over a second (centred, so a note still meets the line when it sounds)
  // instead of changing speed at every beat
  let bSm = 0;
  for (let k = -5; k <= 5; k++) bSm += beatPos(beats, v.time + k * 0.1);
  const uNow = sp.u(bSm / 11);
  const xOf = (b) => playX + (sp.u(b) - uNow) * s;
  const bFrom = sp.b(uNow - (playX - panel) / s) - 1, bTo = sp.b(uNow + (W - playX) / s) + 1;
  const topOf = (staff) => (staff === 'R' ? L.trebleTop : L.bassTop);
  const yIn = (staff, clef) => (_, step) => topOf(staff) + (CLEFS[clef].top - step) * s / 2; // y of a step on that staff in that clef
  const yOf = (staff, step) => yIn(staff, HOME[staff])(staff, step);
  // a bar that starts in a new key has its signature between the bar line and the first note
  const keyW = new Map();
  keys.forEach((k, i) => { if (i) keyW.set(Math.round(k.b * 48), Math.max(1, Math.abs(k.key.sig || 0), Math.abs(keys[i - 1].key.sig || 0)) * 1.05 + 1.2); });
  const barX = (b) => xOf(b) - s * (0.6 + (keyW.get(Math.round(b * 48)) || 0));
  const lastAt = (list, b) => { let r = list[0]; for (const x of list) if (x.b <= b + 1e-6) r = x; else break; return r; };

  g.fillStyle = T.bg; g.fillRect(0, 0, W, H);
  if (!fontReady) {
    g.fillStyle = T.num; g.font = '14px system-ui, sans-serif'; g.textAlign = 'center';
    g.fillText('Loading sheet music…', W / 2, H / 2); g.textAlign = 'left';
    return;
  }
  const mf = (k = 1) => `${Math.round(4 * s * k)}px ${MUSIC_FONT}`;

  // loop region
  if (v.loop) {
    const xa = xOf(beatPos(beats, v.loop.a)), xb = xOf(beatPos(beats, v.loop.b));
    g.fillStyle = 'rgba(160,140,255,0.08)'; g.fillRect(xa, 0, xb - xa, H);
    g.fillStyle = 'rgba(160,140,255,0.6)'; g.fillRect(xa, 0, 2, H); g.fillRect(xb - 2, 0, 2, H);
  }
  if (v.loopEdges) {
    const xa = v.loop ? xOf(beatPos(beats, v.loop.a)) : null, xb = v.loop ? xOf(beatPos(beats, v.loop.b)) : null;
    Object.assign(v.loopEdges, { axis: 'x', a: xa, b: xb, min: panel, max: W + 30 }); // (not behind the clefs)
  }

  if (v.xmap) v.xmap.t = (x) => timeAtBeat(beats, sp.b(uNow + (x - playX) / s)); // song time at x (Edit taps)
  // Edit > Cut measures: cuts and the measures selected to cut; while playing, a dashed line where a cut was
  for (const c of v.cutBands || []) {
    const xa = Math.max(panel, xOf(beatPos(beats, c.a))), xb = Math.min(W, xOf(beatPos(beats, c.b)));
    if (xb > xa) cutBand(g, xa, 0, xb - xa, H, c, 'x');
  }
  for (const t of v.cutMarks || []) {
    const x = xOf(beatPos(beats, t));
    if (x < panel || x > W) continue;
    g.strokeStyle = CUT_COLOR; g.lineWidth = 2; g.setLineDash([8, 6]);
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.setLineDash([]);
  }

  // staff lines
  g.fillStyle = faint;
  const lw = Math.max(1, s * 0.11);
  for (const top of [L.trebleTop, L.bassTop]) for (let i = 0; i < 5; i++) g.fillRect(s * 1.4, top + i * s - lw / 2, W, lw);

  // bar lines + measure numbers
  g.font = `600 ${Math.round(Math.max(10, s * 0.9))}px system-ui, sans-serif`;
  g.textAlign = 'left';
  for (const bar of eng.bars) {
    if (bar.b < bFrom || bar.b > bTo) continue;
    const x = barX(bar.b);
    g.fillStyle = faint; g.fillRect(x, L.trebleTop, Math.max(1, s * 0.13), L.bassTop + 4 * s - L.trebleTop);
    g.fillStyle = T.num; g.fillText(String(bar.n), x + 2, L.trebleTop - s * 1.2);
  }

  // chord names above the treble staff
  if (v.score.chords) {
    g.font = `700 ${Math.round(Math.max(12, s * 1.15))}px system-ui, sans-serif`;
    g.fillStyle = T.chord;
    let lastX = -1e9;
    for (const [ci, c] of v.score.chords.entries()) {
      const b = beatPos(beats, c.t);
      if (b < bFrom || b > bTo) continue;
      const x = xOf(b), label = c.label || c.name;
      if (x - lastX < g.measureText(label).width + 8) continue;
      lastX = x;
      g.fillText(label, x - s * 0.4, L.trebleTop - s * 2.6);
      const num = v.chordNum?.(c.name); // its number in the key (6m), small, after the name if there's room
      if (num) {
        const f = g.font, x1 = x - s * 0.4 + g.measureText(label).width + 5, nx = v.score.chords[ci + 1];
        g.font = `600 ${Math.round(Math.max(11, s * 0.85))}px system-ui, sans-serif`; g.fillStyle = T.num;
        if (!nx || x1 + g.measureText(num).width + 6 < xOf(beatPos(beats, nx.t)) - s * 0.4) g.fillText(num, x1, L.trebleTop - s * 2.6);
        g.font = f; g.fillStyle = T.chord;
      }
    }
  }

  // key and clef changes in the music: the new signature just after the bar line (naturals when it goes to none),
  // a small clef just before it
  g.font = mf();
  keys.forEach((k, i) => {
    if (!i || k.b < bFrom || k.b > bTo) return;
    const x = barX(k.b) + s * 0.5, prev = keys[i - 1].key?.sig || 0, sig = k.key?.sig || 0;
    g.fillStyle = ink;
    for (const staff of ['R', 'L']) {
      const clef = lastAt((eng.clefs || {})[staff] || [{ clef: HOME[staff] }], k.b).clef;
      drawSig(g, sig || prev, x, yIn(staff, clef), s, clef, !sig);
    }
  });
  g.font = mf(0.72);
  for (const staff of ['R', 'L']) ((eng.clefs || {})[staff] || []).forEach((c, i) => {
    if (!i || c.b < bFrom || c.b > bTo) return;
    g.fillStyle = ink;
    const y = yIn(staff, c.clef)(staff, c.clef === 'G' ? 32 : 24);
    g.fillText(c.clef === 'G' ? G.gClef : G.fClef, barX(c.b) - s * 2.3, y);
  });

  // play line (under the notes, so the note you're on stays readable)
  g.fillStyle = v.waiting ? T.wait : T.hitLine;
  g.shadowColor = g.fillStyle; g.shadowBlur = 8;
  g.globalAlpha = 0.9;
  const lineX = playX - s * 0.6, lineTop = L.trebleTop - s * 2, lineBot = L.bassTop + 6 * s;
  g.fillRect(lineX - 2, lineTop, 4, lineBot - lineTop);
  // a marker at each end, so the line reads as "you are here" and not as a bar line
  const tri = s * 0.75;
  g.beginPath(); g.moveTo(lineX - tri, lineTop - tri * 1.2); g.lineTo(lineX + tri, lineTop - tri * 1.2); g.lineTo(lineX, lineTop); g.fill();
  g.beginPath(); g.moveTo(lineX - tri, lineBot + tri * 1.2); g.lineTo(lineX + tri, lineBot + tri * 1.2); g.lineTo(lineX, lineBot); g.fill();
  g.globalAlpha = 1; g.shadowBlur = 0;

  // notes and rests
  drawItems(g, v, eng, L, s, mf, xOf, yIn, bFrom, bTo);

  // what's already played, behind the line, fades back so the music still to come stands out
  {
    const x1 = lineX - s * 0.9, fade = s * 2.5;
    if (x1 > panel) {
      const gr = g.createLinearGradient(x1 - fade, 0, x1, 0);
      gr.addColorStop(0, T.past || 'rgba(11,16,32,0.6)'); gr.addColorStop(1, T.pastEdge || 'rgba(11,16,32,0.25)');
      g.fillStyle = T.past || 'rgba(11,16,32,0.6)';
      g.fillRect(panel, 0, Math.max(0, x1 - fade - panel), H);
      g.fillStyle = gr; g.fillRect(Math.max(panel, x1 - fade), 0, x1 - Math.max(panel, x1 - fade), H);
    }
  }

  // the keys you're pressing, as notes at the play line: teal when right, red when wrong
  if (v.pressed?.size) {
    const keyNow = lastAt(keys, now).key, spell = speller(keyNow), alt = keyAlters(keyNow?.sig || 0);
    g.font = mf();
    for (const [p, state] of v.pressed) {
      const staff = v.pressedHand?.get(p) || (p >= 60 ? 'R' : 'L');
      const clef = lastAt((eng.clefs || {})[staff] || [{ clef: HOME[staff] }], now).clef, C = CLEFS[clef];
      const sp2 = spell(p), y = yIn(staff, clef)(staff, sp2.step), x = playX - s * 1.2;
      const col = state === 'hit' ? T.hit : state === 'miss' ? T.sheetMiss : T.auto;
      g.fillStyle = col; g.globalAlpha = 0.9;
      const lw2 = Math.max(1, s * 0.16);
      for (let k = C.top + 2; k <= sp2.step; k += 2) g.fillRect(x - s * 0.35, yIn(staff, clef)(staff, k) - lw2 / 2, s * 1.9, lw2);
      for (let k = C.bottom - 2; k >= sp2.step; k -= 2) g.fillRect(x - s * 0.35, yIn(staff, clef)(staff, k) - lw2 / 2, s * 1.9, lw2);
      g.shadowColor = col; g.shadowBlur = 10;
      g.fillText(G.black, x, y);
      g.shadowBlur = 0;
      if (sp2.alter !== alt[sp2.letter]) g.fillText(ACC[sp2.alter], x - s * 1.25, y);
      g.globalAlpha = 1;
    }
  }

  // the fixed left panel: brace, clefs, key signature, time signature (the notes slide under it)
  g.fillStyle = T.bg; g.fillRect(0, 0, panel, H);
  const fade = g.createLinearGradient(panel, 0, panel + s * 2, 0);
  fade.addColorStop(0, T.bg); fade.addColorStop(1, T.bg + '00');
  g.fillStyle = fade; g.fillRect(panel, 0, s * 2, H);
  g.fillStyle = faint;
  for (const top of [L.trebleTop, L.bassTop]) for (let i = 0; i < 5; i++) g.fillRect(s * 1.4, top + i * s - lw / 2, panel - s * 1.4, lw);
  g.fillRect(s * 1.4, L.trebleTop, Math.max(1.5, s * 0.16), L.bassTop + 4 * s - L.trebleTop);
  g.fillStyle = ink;
  // brace: scaled to the whole grand staff (its glyph is one staff tall)
  const braceH = L.bassTop + 4 * s - L.trebleTop;
  g.save(); g.translate(s * 0.15, L.bassTop + 4 * s); g.scale(1.5, braceH / (4 * s)); g.font = mf(); g.fillText(G.brace, 0, 0); g.restore();
  g.font = mf();
  const clefX = s * 2.1;
  // the clefs and key where the play line is
  const curSig = lastAt(keys, now).key?.sig || 0;
  for (const staff of ['R', 'L']) {
    const clef = lastAt((eng.clefs || {})[staff] || [{ clef: HOME[staff] }], now).clef;
    g.fillText(clef === 'G' ? G.gClef : G.fClef, clefX, yIn(staff, clef)(staff, clef === 'G' ? 32 : 24));
    if (curSig) drawSig(g, curSig, clefX + s * 3.2, yIn(staff, clef), s, clef, false);
  }
  let kx = clefX + s * 3.2 + ksW;
  // the key's name over the clef, e.g. "E♭ major"
  const kn = keyName(lastAt(keys, now).key);
  if (kn) {
    g.save(); g.font = `600 ${Math.round(Math.max(10, s * 0.85))}px system-ui, sans-serif`; g.fillStyle = T.num;
    g.fillText(kn + (v.simplified ? ` · Simplified ${v.simplified}%: some notes hidden` : ''), clefX - s * 0.3, L.trebleTop - s * 2.4); g.restore(); g.font = mf();
  }
  kx += s * 0.4;
  for (const top of [L.trebleTop, L.bassTop]) {
    g.fillText(digits(eng.bpb), kx, top + s);
    g.fillText(digits(4), kx, top + 3 * s);
  }

}

const staffTopY = (staff, L) => (staff === 'R' ? L.trebleTop : L.bassTop);
const staffBottom = (staff, L, s) => staffTopY(staff, L) + 4 * s;

/**
 * The notes, rests, beams, ties and triplet marks of both staves between beats bFrom and bTo: x = xOf(beat),
 * y from yIn(staff, clef) on the grand staff at L (trebleTop, bassTop). Used by the scrolling staff and the page.
 */
export function drawItems(g, v, eng, L, s, mf, xOf, yIn, bFrom, bTo) {
  const T = v.theme, ink = T.ink;
  for (const staff of ['R', 'L']) {
    const items = eng.staves[staff];
    const mode = v.hands?.[staff] || 'you';
    // first item on screen (binary search)
    let i0 = 0, i1 = items.length;
    const pad = v.exact ? 1e-6 : 4; // a page system draws exactly its own bars
    while (i0 < i1) { const m = (i0 + i1) >> 1; if (items[m].b < bFrom - pad) i0 = m + 1; else i1 = m; }
    const groups = new Map(), drawn = [], trips = new Map();
    const staffTop = staff === 'R' ? L.trebleTop : L.bassTop;
    for (let i = i0; i < items.length; i++) {
      const it = items[i];
      if (v.exact ? it.b >= bTo - 1e-6 : it.b > bTo + 4) break;
      const x = xOf(it.b);
      if (it.kind === 'rest') {
        g.fillStyle = mode === 'auto' ? T.auto : ink; g.globalAlpha = 0.85;
        drawRest(g, it, staffTop, s, x, xOf(it.b + it.val), mf);
        g.globalAlpha = 1;
        if (it.trip != null) drawn.push({ it, x, headW: s, top: staffTop + s * 0.5, bot: staffTop + 3.5 * s });
        continue;
      }
      // stem direction: away from the head farthest from the middle line (beamed groups decide together)
      const C = CLEFS[it.clef || HOME[staff]], yC = yIn(staff, it.clef || HOME[staff]);
      const up = it.beam ? null : stemUp(it, C.mid);
      const st = { it, x, up, yC, mid: C.mid };
      drawn.push(st);
      if (it.beam) { if (!groups.has(it.beam)) groups.set(it.beam, []); groups.get(it.beam).push(st); }
      else drawChord(g, st, staff, v, L, s, mf, yC, C.bottom, C.top, mode, T, true);
    }
    for (const grp of groups.values()) {
      const C = CLEFS[grp[0].it.clef || HOME[staff]];
      drawBeamed(g, grp, staff, v, L, s, mf, grp[0].yC, C.bottom, C.top, mode, T, C.mid);
    }
    // ties to the next piece of the same notes, and a 3 over each triplet
    for (const st of drawn) {
      const it = st.it;
      if (it.tie) drawTies(g, st, xOf(it.tie.b), staff, st.yC, s, mode, T);
      if (it.trip != null) {
        const t = trips.get(it.trip) || { x0: 1e9, x1: -1e9, top: 1e9, bot: -1e9, up: 0 };
        t.x0 = Math.min(t.x0, st.x); t.x1 = Math.max(t.x1, st.x + (st.headW || s));
        t.top = Math.min(t.top, st.top); t.bot = Math.max(t.bot, st.bot);
        if (it.kind === 'chord') t.up += st.up ? 1 : -1;
        t.beams = (t.beams || new Set()).add(it.kind === 'chord' && it.beam ? it.beam : 'x' + it.b);
        trips.set(it.trip, t);
      }
    }
    g.fillStyle = mode === 'auto' ? T.auto : ink;
    g.font = `italic 700 ${Math.round(s * 1.1)}px Georgia, 'Times New Roman', serif`;
    g.textAlign = 'center';
    for (const t of trips.values()) { // above the stems when they point up, else below the heads
      const above = t.up >= 0;
      const y = above ? Math.min(t.top - s * 0.4, staffTop - s * 0.3) : Math.max(t.bot + s * 1.2, staffTop + 5.3 * s);
      const xm = (t.x0 + t.x1) / 2;
      g.fillText('3', xm, y);
      if (t.beams.size > 1) { // not one beamed group: a bracket shows which notes the 3 covers
        const yb = y - s * 0.4, hook = (above ? 1 : -1) * s * 0.5, gap = s * 0.6, lw2 = Math.max(1, s * 0.1);
        g.fillRect(t.x0, yb, xm - gap - t.x0, lw2); g.fillRect(xm + gap, yb, t.x1 - xm - gap, lw2);
        g.fillRect(t.x0, Math.min(yb, yb + hook), lw2, Math.abs(hook)); g.fillRect(t.x1 - lw2, Math.min(yb, yb + hook), lw2, Math.abs(hook));
      }
    }
    g.textAlign = 'left';
  }
}

function stemUp(it, mid) {
  const top = it.heads[it.heads.length - 1].step, bot = it.heads[0].step;
  return (top - mid) + (bot - mid) < 0; // farther below the middle -> stems up
}

/** Colour of a note head: what happened to it (played, missed, waited for), instrument colour, or ink. */
/** A note on this head that is sounding right now, else null. */
function soundingNote(h, v) {
  if (v.time == null) return null;
  for (const n of h.notes) if (n.t <= v.time + 0.02 && v.time < n.t + Math.max(n.d || 0, 0.12)) return n;
  return null;
}

function headColor(h, v, mode, T) {
  const ns = h.notes;
  if (ns.some((n) => n.miss)) return T.sheetMiss;
  const sn = soundingNote(h, v);
  if (sn) {
    if (v.srcColors && sn.src && T.src?.[sn.src]) return T.src[sn.src];
    const sh = sn.hand || 'R';
    if (T.hand?.[sh]) return T.hand[sh];
  }
  if (ns.length && ns.every((n) => n.hit)) return T.hit;
  if (v.waitAt != null && mode === 'you' && ns.some((n) => !n.hit && Math.abs(n.t - v.waitAt) < 0.03)) return T.wait;
  if (v.srcColors && T.src) {
    const src = ns.find((n) => n.src)?.src;
    if (src && T.src[src]) return mode === 'auto' ? (T.srcDim?.[src] || T.auto) : T.src[src];
  }
  return mode === 'auto' ? T.auto : T.ink;
}

/** Note heads, accidentals, dots, ledger lines and (unless beamed) stem + flag of one chord. */
function drawChord(g, st, staff, v, L, s, mf, yOf, lo, hi, mode, T, own) {
  const { it, x } = st;
  const up = st.up;
  const headW = (it.dv >= 4 ? 1.688 : 1.18) * s;
  st.headW = headW;
  const glyph = it.dv >= 4 ? G.whole : it.dv >= 2 ? G.half : G.black;
  // seconds in a chord sit on the other side of the stem
  const side = new Array(it.heads.length).fill(0);
  if (up) { for (let i = 1; i < it.heads.length; i++) if (it.heads[i].step - it.heads[i - 1].step === 1 && !side[i - 1]) side[i] = 1; }
  else { for (let i = it.heads.length - 2; i >= 0; i--) if (it.heads[i + 1].step - it.heads[i].step === 1 && !side[i + 1]) side[i] = -1; }
  const hasLeft = side.includes(-1);
  // ledger lines
  g.fillStyle = mode === 'auto' ? T.auto : T.ink;
  const lw = Math.max(1, s * 0.16);
  const minS = it.heads[0].step, maxS = it.heads[it.heads.length - 1].step;
  const lx = x - s * 0.4 - (hasLeft ? headW : 0), lwid = headW + s * 0.8 + (side.includes(1) || hasLeft ? headW : 0);
  for (let k = hi + 2; k <= maxS; k += 2) g.fillRect(lx, yOf(staff, k) - lw / 2, lwid, lw);
  for (let k = lo - 2; k >= minS; k -= 2) g.fillRect(lx, yOf(staff, k) - lw / 2, lwid, lw);
  // heads
  g.font = mf();
  let accCol = 0, lastAcc = 1e9;
  for (let i = it.heads.length - 1; i >= 0; i--) {
    const h = it.heads[i];
    const y = yOf(staff, h.step);
    const hx = x + side[i] * headW;
    g.fillStyle = headColor(h, v, mode, T);
    const lit = soundingNote(h, v) && !h.notes.some((n) => n.miss);
    if (lit) { g.shadowColor = g.fillStyle; g.shadowBlur = s * 1.6; }
    g.fillText(glyph, hx, y);
    if (lit) g.shadowBlur = 0;
    if (v.hits) v.hits.push({ x: hx + headW / 2, y, notes: h.notes });
    if (v.sel && h.notes.some((n) => (n.key || n.p + '@' + n.t.toFixed(3)) === v.sel)) { // Edit: the selected note
      g.save(); g.strokeStyle = T.ink; g.lineWidth = 2; g.setLineDash([4, 3]); g.shadowColor = T.ink; g.shadowBlur = 8;
      g.beginPath(); g.ellipse(hx + headW / 2, y, headW * 0.95, s * 0.85, 0, 0, Math.PI * 2); g.stroke(); g.restore();
    }
    if (h.acc != null) { // accidentals step left when they would touch the one above
      accCol = lastAcc - h.step < 6 ? accCol + 1 : 0;
      lastAcc = h.step;
      g.fillText(ACC[h.acc], x - (hasLeft ? headW : 0) - s * (ACC_W[h.acc] + 0.25) - accCol * s * 1.1, y);
    }
    if ([3, 1.5, 0.75].includes(it.dv)) { // dot in the space
      const dy = h.step % 2 === 0 ? -s / 2 : 0;
      g.beginPath(); g.arc(x + headW + (side.includes(1) ? headW : 0) + s * 0.45, y + dy, s * 0.2, 0, Math.PI * 2); g.fill();
    }
    if (v.labels) { // Note names: the letter inside the head
      g.save(); g.font = `800 ${Math.round(s * 0.78)}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = glyph === G.black ? T.bg : headColor(h, v, mode, T);
      if (!h.alter) g.fillText('CDEFGAB'[h.letter], hx + headW / 2, y + s * 0.04);
      else { // the sharp or flat the key signature (or an accidental) gives it, small at the letter's top right: "A♭"
        g.font = `800 ${Math.round(s * 0.7)}px system-ui, sans-serif`;
        g.fillText('CDEFGAB'[h.letter], hx + headW / 2 - s * 0.2, y + s * 0.06);
        g.font = `800 ${Math.round(s * 0.62)}px system-ui, sans-serif`;
        g.fillText(h.alter > 0 ? '♯' : '♭', hx + headW / 2 + s * 0.3, y - s * 0.12);
      }
      g.restore(); g.font = mf();
    }
  }
  const yTop = yOf(staff, maxS), yBot = yOf(staff, minS);
  st.top = yTop - s * 0.6; st.bot = yBot + s * 0.6;
  if (v.fingers) { // finger numbers in the hand's colour, on the side of the heads away from the stem
    const fs = it.heads.map((h) => h.notes.find((n) => n.f)?.f).filter(Boolean);
    if (fs.length) {
      g.save(); g.font = `800 ${Math.round(s * 0.95)}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = mode === 'auto' ? T.auto : (T.hand?.[it.heads[0].notes[0]?.hand] || T.ink);
      const below = !!up && it.dv < 4, cx = x + headW / 2, step = s * 0.95;
      const list = below ? [...fs].reverse() : fs; // stacked like the notes: the highest note's finger on top
      list.forEach((f, i) => {
        const y = below ? Math.max(yBot + s * 1.2, staffBottom(staff, L, s) + s * 0.9) + i * step
          : Math.min(yTop - s * 1.2, staffTopY(staff, L) - s * 0.9) - i * step;
        g.fillText(String(f), cx, y);
      });
      g.restore(); g.font = mf();
    }
  }
  if (it.dv >= 4) return null;
  // stem
  const sx = up ? x + headW - s * 0.06 : x + s * 0.06;
  const col = mode === 'auto' ? T.auto : T.ink;
  if (!own) return { sx, yTop, yBot, up };
  let len = s * 3.5;
  const mid = st.mid ?? (staff === 'R' ? TREBLE.mid : BASS.mid);
  if (up && minS < mid - 7) len += (mid - 7 - minS) * s / 2; // far ledger notes: stem reaches the middle line
  if (!up && maxS > mid + 7) len += (maxS - mid - 7) * s / 2;
  const y0 = up ? yBot : yTop, y1 = up ? yTop - len : yBot + len;
  if (up) st.top = Math.min(st.top, y1); else st.bot = Math.max(st.bot, y1);
  g.fillStyle = col;
  g.fillRect(sx - s * 0.06, Math.min(y0, y1), s * 0.12, Math.abs(y1 - y0));
  if (it.dv < 1) {
    const flag = it.dv <= 0.25 ? (up ? G.flag16Up : G.flag16Down) : (up ? G.flag8Up : G.flag8Down);
    g.fillText(flag, sx - s * 0.06, y1);
  }
  return null;
}

/** A group of eighths/sixteenths with one stem direction and beams. */
function drawBeamed(g, grp, staff, v, L, s, mf, yOf, lo, hi, mode, T, mid) {
  const all = grp.flatMap((st) => st.it.heads.map((h) => h.step));
  const far = all.reduce((m, x) => (Math.abs(x - mid) > Math.abs(m - mid) ? x : m), mid);
  const up = far < mid || (far === mid && all.reduce((a, b) => a + b, 0) / all.length < mid);
  const stems = grp.map((st) => { st.up = up; return drawChord(g, st, staff, v, L, s, mf, yOf, lo, hi, mode, T, false); });
  const ends = stems.map((st) => (up ? st.yTop - s * 3.5 : st.yBot + s * 3.5));
  const x0 = stems[0].sx, x1 = stems[stems.length - 1].sx;
  let slope = x1 > x0 ? (ends[ends.length - 1] - ends[0]) / (x1 - x0) : 0;
  slope = Math.max(-0.18, Math.min(0.18, slope));
  // straight beam, moved so that no stem is shorter than it should be
  let c = ends[0];
  stems.forEach((st, i) => {
    const y = c + slope * (st.sx - x0);
    if (up && y > ends[i]) c -= y - ends[i];
    if (!up && y < ends[i]) c += ends[i] - y;
  });
  const beamY = (x) => c + slope * (x - x0);
  const col = mode === 'auto' ? T.auto : T.ink;
  g.fillStyle = col;
  grp.forEach((st) => { const y = beamY(st.x); if (up) st.top = Math.min(st.top, y - s * 0.6); else st.bot = Math.max(st.bot, y + s * 0.6); });
  for (const st of stems) {
    const y0 = up ? st.yBot : st.yTop, y1 = beamY(st.sx);
    g.fillRect(st.sx - s * 0.06, Math.min(y0, y1), s * 0.12, Math.abs(y1 - y0));
  }
  const th = s * 0.5, gap = s * 0.25;
  const beam = (xa, xb, level) => {
    const off = (up ? 1 : -1) * level * (th + gap);
    g.beginPath();
    const ya = beamY(xa) + off, yb = beamY(xb) + off, d = up ? th : -th;
    g.moveTo(xa, ya); g.lineTo(xb, yb); g.lineTo(xb, yb + d); g.lineTo(xa, ya + d); g.closePath(); g.fill();
  };
  beam(x0 - s * 0.06, x1 + s * 0.06, 0);
  // second beam over sixteenths (a lone sixteenth gets a stub pointing at its neighbour)
  grp.forEach((st, i) => {
    if (st.it.dv > 0.25 + 1e-6) return;
    const nx = grp[i + 1], px = grp[i - 1];
    if (nx && nx.it.dv <= 0.25 + 1e-6) beam(stems[i].sx - s * 0.06, stems[i + 1].sx + s * 0.06, 1);
    else if (!(px && px.it.dv <= 0.25 + 1e-6)) {
      const dir = nx ? 1 : -1;
      beam(stems[i].sx + (dir < 0 ? -s * 1.1 : 0), stems[i].sx + (dir > 0 ? s * 1.1 : 0), 1);
    }
  });
}

/** Ties from each head of a chord to the same notes at x1: the top of a chord curves up, the bottom down. */
function drawTies(g, st, x1, staff, yOf, s, mode, T) {
  const it = st.it, n = it.heads.length;
  const xa = st.x + st.headW + s * 0.1, xb = x1 - s * 0.1;
  if (xb - xa < s * 0.9) return; // too close to read as a tie
  g.fillStyle = mode === 'auto' ? T.auto : T.ink;
  it.heads.forEach((h, i) => {
    const up = n > 1 ? i >= n / 2 : !st.up; // single note: away from the stem
    const dir = up ? -1 : 1, y = yOf(staff, h.step) + dir * s * 0.55;
    const hgt = Math.min(s * 1.1, s * 0.35 + (xb - xa) * 0.08) * dir, th = s * 0.2 * dir;
    g.beginPath();
    g.moveTo(xa, y);
    g.quadraticCurveTo((xa + xb) / 2, y + hgt * 2, xb, y);
    g.quadraticCurveTo((xa + xb) / 2, y + hgt * 2 - th * 2, xa, y);
    g.fill();
  });
}

/** "E♭ major", "F♯ minor": a key's name, spelled the way its signature is. */
export function keyName(key) {
  if (!key) return '';
  const sig = key.sig || 0;
  const SH = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'], FL = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
  let name = (sig < 0 ? FL : SH)[((key.pc ?? 0) % 12 + 12) % 12];
  if (sig === -6 && !key.minor) name = 'G♭';
  return name + (key.minor ? ' minor' : ' major');
}

/** A key signature from x: sig sharps (or flats if negative); naturals = the cancelling naturals for it. */
export function drawSig(g, sig, x, yOf, s, clef, naturals) {
  const steps = (sig > 0 ? SHARP_STEPS : FLAT_STEPS).slice(0, Math.abs(sig));
  const glyph = naturals ? G.natural : sig > 0 ? G.sharp : G.flat;
  steps.forEach((step, i) => g.fillText(glyph, x + i * s * 1.05, yOf(null, clef === 'G' ? step : step - 14)));
}

function drawRest(g, it, top, s, x, xEnd, mf) {
  g.font = mf();
  if (it.whole) { g.fillText(G.restWhole, (x + xEnd) / 2 - s * 0.9, top + s); return; }
  const glyph = it.dv >= 2 ? G.restHalf : it.dv >= 1 ? G.restQuarter : it.dv >= 0.5 ? G.rest8 : G.rest16;
  g.fillText(glyph, x, top + 2 * s);
}
