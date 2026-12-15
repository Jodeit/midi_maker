// Sheet music view: the song on a grand staff (treble = right hand, bass = left hand) that scrolls right to left
// past a fixed play line, for sight reading instead of falling notes.
//
// engrave() turns the score's notes (seconds) into notation once per score: onsets and lengths snapped to a
// sixteenth of the beat grid, chords, note values, rests, accidentals in the key, beams. drawStaff() then only
// draws what is on screen each frame. Spacing is by beat (not seconds), so a song with a drifting tempo still
// reads evenly. Glyphs come from Bravura (SMuFL, OFL licence), subset to fonts/bravura-keys.woff2.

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

// ---------- engraving ----------
const VALUES = [4, 3, 2, 1.5, 1, 0.75, 0.5, 0.25]; // in beats (a beat is a quarter note)
const Q = 4; // grid: quarters of a beat (sixteenths)
// Transcribed songs wobble around the beat, so an onset near an eighth goes there; only a clear off-eighth stays a sixteenth.
const snap = (b) => (Math.abs(b * 2 - Math.round(b * 2)) < 0.3 ? Math.round(b * 2) / 2 : Math.round(b * Q) / Q);
const valueFor = (d) => VALUES.find((v) => v <= d + 1e-6) || 0.25;

/**
 * Notation for a score. Returns { staves: { R: [...items], L: [...items] }, bars: [{ b, n }], bpb, key, sig }.
 * Items are { kind: 'chord', b, val, heads: [{ step, alter, acc, note }], beam: group id or null }
 * or { kind: 'rest', b, val }. b = beat position, val = length in beats.
 * hands: { R, L } as in the engine ('you' | 'auto' | 'hide'); a hidden hand gets an empty staff.
 */
export function engrave(score, key, bpb = 4, hands = { R: 'you', L: 'you' }) {
  const beats = score.beats || [];
  key = notationKey(score.notes, key);
  const spell = speller(key);
  const alters = keyAlters(key?.sig || 0);
  // bar lines as beat positions
  let bars = (score.bars || []).map((b) => ({ b: Math.round(beatPos(beats, b.t)), n: b.n }));
  if (!bars.length) for (let i = 0, n = 1; i <= beatPos(beats, score.duration) + bpb; i += bpb, n++) bars.push({ b: i, n });
  const end = Math.max(beatPos(beats, score.duration), bars[bars.length - 1].b) + bpb;
  const barStarts = bars.map((x) => x.b);
  const barOf = (b) => { // index of the bar holding beat position b
    let lo = 0, hi = barStarts.length - 1;
    if (b < barStarts[0]) return -1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (barStarts[m] <= b + 1e-6) lo = m; else hi = m - 1; }
    return lo;
  };
  const barEnd = (i) => (i < 0 ? barStarts[0] : i + 1 < barStarts.length ? barStarts[i + 1] : barStarts[i] + bpb);
  const barStart = (i) => (i < 0 ? -1e9 : barStarts[i]);

  const staves = {};
  let beamId = 0;
  for (const hand of ['R', 'L']) {
    const items = [];
    staves[hand] = items;
    if (hands[hand] === 'hide') continue;
    // chords: notes that start on the same sixteenth
    const byOn = new Map();
    for (const n of score.notes) {
      if (n.hand !== hand) continue;
      const on = snap(beatPos(beats, n.t));
      const off = Math.max(on + 1 / Q, snap(beatPos(beats, n.t + n.d)));
      let c = byOn.get(on);
      if (!c) byOn.set(on, (c = { b: on, end: off, notes: [] }));
      c.end = Math.max(c.end, off);
      c.notes.push(n);
    }
    const chords = [...byOn.values()].sort((a, b) => a.b - b.b);
    // one voice per staff: a chord lasts until the next one starts (or the bar ends), whichever is first
    chords.forEach((c, i) => {
      const bi = barOf(c.b);
      let e = Math.min(c.end, barEnd(bi));
      if (i + 1 < chords.length) e = Math.min(e, chords[i + 1].b);
      c.val = fitValue(c.b - barStart(bi), e - c.b);
    });
    // rests fill the gaps, bar by bar
    let ci = 0;
    for (let bi = 0; bi < barStarts.length; bi++) {
      const a = barStarts[bi], z = barEnd(bi);
      if (a >= end) break;
      const inBar = [];
      while (ci < chords.length && chords[ci].b < z - 1e-6) { if (chords[ci].b >= a - 1e-6) inBar.push(chords[ci]); ci++; }
      if (!inBar.length) { items.push({ kind: 'rest', b: a, val: z - a, whole: true }); continue; }
      let pos = a;
      for (const c of inBar) {
        if (c.b > pos + 1e-6) rests(items, pos, c.b, a);
        pos = Math.max(pos, c.b + c.val);
      }
      if (z > pos + 1e-6) rests(items, pos, z, a);
      // accidentals: the key signature, changed by any accidental earlier in the bar (on that line/space)
      const state = new Map();
      for (const c of inBar) {
        const ps = [...new Set(c.notes.map((n) => n.p))].sort((x, y) => x - y);
        c.heads = ps.map((p) => {
          const s = spell(p);
          const cur = state.has(s.step) ? state.get(s.step) : alters[s.letter];
          const acc = cur !== s.alter ? s.alter : null;
          state.set(s.step, s.alter);
          return { step: s.step, alter: s.alter, letter: s.letter, acc, p, notes: c.notes.filter((n) => n.p === p) };
        });
        items.push({ kind: 'chord', b: c.b, val: c.val, heads: c.heads, beam: null });
      }
    }
    items.sort((x, y) => x.b - y.b);
    // beams: eighths and sixteenths back to back inside one beat
    let group = [];
    const flush = () => { if (group.length > 1) { beamId++; for (const c of group) c.beam = beamId; } group = []; };
    for (const it of items) {
      const short = it.kind === 'chord' && it.val < 1 - 1e-6;
      const prev = group[group.length - 1];
      if (short && prev && Math.floor(it.b + 1e-6) === Math.floor(prev.b + 1e-6) && Math.abs(prev.b + prev.val - it.b) < 1e-6) group.push(it);
      else { flush(); if (short) group = [it]; }
    }
    flush();
  }
  return { staves, bars, bpb, key, sig: key?.sig || 0, end };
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

/** The longest plain or dotted value that fits d beats, without a value longer than a beat starting off the beat. */
function fitValue(posInBar, d) {
  let v = valueFor(d);
  const frac = posInBar - Math.floor(posInBar + 1e-6);
  if (frac > 1e-6 && v > 1.5) v = valueFor(1.5); // off the beat: at most a dotted quarter
  return v;
}

/** Rests from beat a to z (bar starting at barA): the biggest that start on their own beat. */
function rests(items, a, z, barA) {
  let pos = a;
  while (z - pos > 1e-6) {
    const rel = pos - barA, left = z - pos;
    let v = 0.25;
    for (const c of [2, 1, 0.5, 0.25]) if (c <= left + 1e-6 && Math.abs(rel / c - Math.round(rel / c)) < 1e-6) { v = c; break; }
    items.push({ kind: 'rest', b: pos, val: v });
    pos += v;
  }
}

// ---------- drawing ----------
export const MUSIC_FONT = 'BravuraKeys';
const G = {
  brace: '', gClef: '', fClef: '', whole: '', half: '', black: '',
  flag8Up: '', flag8Down: '', flag16Up: '', flag16Down: '',
  flat: '', natural: '', sharp: '',
  restWhole: '', restHalf: '', restQuarter: '', rest8: '', rest16: '',
};
const digits = (n) => String(n).split('').map((d) => String.fromCharCode(0xE080 + +d)).join('');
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

/** Geometry shared by drawing and touch: staff space, where each staff sits, the play line. */
export function staffLayout(W, H, zoom = 3) {
  const s = Math.max(7, Math.min(16, H / 20)); // staff space in px
  const gap = s * 6.5; // treble bottom line to bass top line
  const total = 8 * s + gap;
  const trebleTop = Math.round((H - total) / 2 + s * 0.6);
  const bassTop = trebleTop + 4 * s + gap;
  const panel = s * (2.2 + 3.2 + 2.2) + 4; // brace + clef + key signature/time, widened per key in drawStaff
  const ppb = s * Math.max(3.2, 24 / zoom); // px per beat: "Note speed" further ahead = closer together
  return { s, trebleTop, bassTop, panel, ppb, W, H };
}

/**
 * Draw the grand staff in the area 0..W x 0..H.
 * v = { score, time, eng (from engrave), theme, hands, waitAt, waiting, pulse, loop, zoom, labels }
 */
export function drawStaff(g, W, H, v) {
  const T = v.theme;
  const L = staffLayout(W, H, v.zoom);
  const { s, ppb } = L;
  const eng = v.eng;
  const beats = v.score.beats || [];
  const ink = T.ink, faint = T.staff;
  const ksW = Math.abs(eng.sig) * s * 1.05;
  const panel = s * 1.8 + s * 3.4 + ksW + s * 2.6;
  const playX = Math.round(panel + Math.max(s * 3, Math.min(ppb * 1.2, W * 0.16)));
  const now = beatPos(beats, v.time);
  const xOf = (b) => playX + (b - now) * ppb;
  const bFrom = now - (playX - panel) / ppb - 1, bTo = now + (W - playX) / ppb + 1;
  const yOf = (staff, step) => (staff === 'R' ? L.trebleTop + (TREBLE.top - step) * s / 2 : L.bassTop + (BASS.top - step) * s / 2);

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

  // staff lines
  g.fillStyle = faint;
  const lw = Math.max(1, s * 0.11);
  for (const top of [L.trebleTop, L.bassTop]) for (let i = 0; i < 5; i++) g.fillRect(s * 1.4, top + i * s - lw / 2, W, lw);

  // bar lines + measure numbers
  g.font = `600 ${Math.round(Math.max(10, s * 0.9))}px system-ui, sans-serif`;
  g.textAlign = 'left';
  for (const bar of eng.bars) {
    if (bar.b < bFrom || bar.b > bTo) continue;
    const x = xOf(bar.b) - s * 0.6;
    g.fillStyle = faint; g.fillRect(x, L.trebleTop, Math.max(1, s * 0.13), L.bassTop + 4 * s - L.trebleTop);
    g.fillStyle = T.num; g.fillText(String(bar.n), x + 2, L.trebleTop - s * 1.2);
  }

  // chord names above the treble staff
  if (v.score.chords) {
    g.font = `700 ${Math.round(Math.max(12, s * 1.15))}px system-ui, sans-serif`;
    g.fillStyle = T.chord;
    let lastX = -1e9;
    for (const c of v.score.chords) {
      const b = beatPos(beats, c.t);
      if (b < bFrom || b > bTo) continue;
      const x = xOf(b), label = c.label || c.name;
      if (x - lastX < g.measureText(label).width + 8) continue;
      lastX = x;
      g.fillText(label, x - s * 0.4, L.trebleTop - s * 2.6);
    }
  }

  // play line (under the notes, so the note you're on stays readable)
  g.fillStyle = v.waiting ? T.wait : T.hitLine;
  g.shadowColor = g.fillStyle; g.shadowBlur = 8;
  g.globalAlpha = 0.9;
  g.fillRect(playX - 1.5 - s * 0.6, L.trebleTop - s * 2, 3, L.bassTop + 6 * s - L.trebleTop);
  g.globalAlpha = 1; g.shadowBlur = 0;

  // notes and rests
  for (const staff of ['R', 'L']) {
    const items = eng.staves[staff];
    const mode = v.hands?.[staff] || 'you';
    const mid = staff === 'R' ? TREBLE.mid : BASS.mid;
    const lo = staff === 'R' ? TREBLE.bottom : BASS.bottom, hi = lo + 8;
    // first item on screen (binary search)
    let i0 = 0, i1 = items.length;
    while (i0 < i1) { const m = (i0 + i1) >> 1; if (items[m].b < bFrom - 4) i0 = m + 1; else i1 = m; }
    const groups = new Map();
    for (let i = i0; i < items.length; i++) {
      const it = items[i];
      if (it.b > bTo + 4) break;
      const x = xOf(it.b);
      if (it.kind === 'rest') {
        g.fillStyle = mode === 'auto' ? T.auto : ink; g.globalAlpha = 0.85;
        drawRest(g, it, staff === 'R' ? L.trebleTop : L.bassTop, s, x, xOf(it.b + it.val), mf);
        g.globalAlpha = 1;
        continue;
      }
      // stem direction: away from the head farthest from the middle line (beamed groups decide together)
      const up = it.beam ? null : stemUp(it, mid);
      const st = { it, x, up };
      if (it.beam) { if (!groups.has(it.beam)) groups.set(it.beam, []); groups.get(it.beam).push(st); }
      else drawChord(g, st, staff, v, L, s, mf, yOf, lo, hi, mode, T, true);
    }
    for (const grp of groups.values()) drawBeamed(g, grp, staff, v, L, s, mf, yOf, lo, hi, mode, T, mid);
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
  g.fillText(G.gClef, clefX, yOf('R', 32));
  g.fillText(G.fClef, clefX, yOf('L', 24));
  let kx = clefX + s * 3.2;
  if (eng.sig) {
    const order = eng.sig > 0 ? [38, 35, 39, 36, 33, 37, 34] : [34, 37, 33, 36, 32, 35, 31];
    const glyph = eng.sig > 0 ? G.sharp : G.flat;
    order.slice(0, Math.abs(eng.sig)).forEach((step, i) => {
      g.fillText(glyph, kx + i * s * 1.05, yOf('R', step));
      g.fillText(glyph, kx + i * s * 1.05, yOf('L', step - 14));
    });
    kx += ksW;
  }
  kx += s * 0.4;
  for (const top of [L.trebleTop, L.bassTop]) {
    g.fillText(digits(eng.bpb), kx, top + s);
    g.fillText(digits(4), kx, top + 3 * s);
  }

}

function stemUp(it, mid) {
  const top = it.heads[it.heads.length - 1].step, bot = it.heads[0].step;
  return (top - mid) + (bot - mid) < 0; // farther below the middle -> stems up
}

/** Colour of a note head: what happened to it (played, missed, waited for), or ink. */
function headColor(h, v, mode, T) {
  const ns = h.notes;
  if (ns.some((n) => n.miss)) return T.sheetMiss;
  if (ns.length && ns.every((n) => n.hit)) return T.hit;
  if (v.waitAt != null && mode === 'you' && ns.some((n) => !n.hit && Math.abs(n.t - v.waitAt) < 0.03)) return T.wait;
  return mode === 'auto' ? T.auto : T.ink;
}

/** Note heads, accidentals, dots, ledger lines and (unless beamed) stem + flag of one chord. */
function drawChord(g, st, staff, v, L, s, mf, yOf, lo, hi, mode, T, own) {
  const { it, x } = st;
  const up = st.up;
  const headW = (it.val >= 4 ? 1.688 : 1.18) * s;
  const glyph = it.val >= 4 ? G.whole : it.val >= 2 ? G.half : G.black;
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
    g.fillText(glyph, hx, y);
    if (h.acc != null) { // accidentals step left when they would touch the one above
      accCol = lastAcc - h.step < 6 ? accCol + 1 : 0;
      lastAcc = h.step;
      g.fillText(ACC[h.acc], x - (hasLeft ? headW : 0) - s * (ACC_W[h.acc] + 0.25) - accCol * s * 1.1, y);
    }
    if ([3, 1.5, 0.75].includes(it.val)) { // dot in the space
      const dy = h.step % 2 === 0 ? -s / 2 : 0;
      g.beginPath(); g.arc(x + headW + (side.includes(1) ? headW : 0) + s * 0.45, y + dy, s * 0.2, 0, Math.PI * 2); g.fill();
    }
    if (v.labels) { // Note names: the letter inside the head
      g.save(); g.font = `800 ${Math.round(s * 0.78)}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = glyph === G.black ? T.bg : headColor(h, v, mode, T); g.fillText('CDEFGAB'[h.letter], hx + headW / 2, y + s * 0.04); g.restore(); g.font = mf();
    }
  }
  if (it.val >= 4) return null;
  // stem
  const yTop = yOf(staff, maxS), yBot = yOf(staff, minS);
  const sx = up ? x + headW - s * 0.06 : x + s * 0.06;
  const col = mode === 'auto' ? T.auto : T.ink;
  if (!own) return { sx, yTop, yBot, up };
  let len = s * 3.5;
  const mid = (staff === 'R' ? TREBLE.mid : BASS.mid);
  if (up && minS < mid - 7) len += (mid - 7 - minS) * s / 2; // far ledger notes: stem reaches the middle line
  if (!up && maxS > mid + 7) len += (maxS - mid - 7) * s / 2;
  const y0 = up ? yBot : yTop, y1 = up ? yTop - len : yBot + len;
  g.fillStyle = col;
  g.fillRect(sx - s * 0.06, Math.min(y0, y1), s * 0.12, Math.abs(y1 - y0));
  if (it.val < 1) {
    const flag = it.val <= 0.25 ? (up ? G.flag16Up : G.flag16Down) : (up ? G.flag8Up : G.flag8Down);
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
    if (st.it.val > 0.25 + 1e-6) return;
    const nx = grp[i + 1], px = grp[i - 1];
    if (nx && nx.it.val <= 0.25 + 1e-6) beam(stems[i].sx - s * 0.06, stems[i + 1].sx + s * 0.06, 1);
    else if (!(px && px.it.val <= 0.25 + 1e-6)) {
      const dir = nx ? 1 : -1;
      beam(stems[i].sx + (dir < 0 ? -s * 1.1 : 0), stems[i].sx + (dir > 0 ? s * 1.1 : 0), 1);
    }
  });
}

function drawRest(g, it, top, s, x, xEnd, mf) {
  g.font = mf();
  if (it.whole) { g.fillText(G.restWhole, (x + xEnd) / 2 - s * 0.9, top + s); return; }
  const glyph = it.val >= 2 ? G.restHalf : it.val >= 1 ? G.restQuarter : it.val >= 0.5 ? G.rest8 : G.rest16;
  const y = it.val >= 2 ? top + 2 * s : top + 2 * s;
  g.fillText(glyph, x, y);
}

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
