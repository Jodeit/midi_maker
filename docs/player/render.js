// Canvas drawing: falling notes above an on-screen keyboard. Pure drawing, no state.
import { isBlack, noteName } from './score.js';
import { column, drawLaptop } from './laptop.js';
import { SOURCE_LETTER as SRC_LETTER, SOURCE_COLORS } from './sources.js';

// Notes that have reached the keys fade to OLD_ALPHA over FADE_SEC; a held key settles to KEY_HELD of its colour.
const FADE_SEC = 0.45, OLD_ALPHA = 0.28, KEY_HELD = 0.35;

/** Mix colour a (#rrggbb) over b by f (1 = all a). */
function blend(a, b, f) {
  const n = (c, i) => parseInt(c.slice(1 + 2 * i, 3 + 2 * i), 16);
  return '#' + [0, 1, 2].map((i) => Math.round(n(a, i) * f + n(b, i) * (1 - f)).toString(16).padStart(2, '0')).join('');
}

export const HAND_COLOR = { R: '#2ee6c5', L: '#ff7a59' };
// wait mode: the notes the song is holding for, and their keys, glow amber
export const WAIT_COLOR = '#ffc94d';

// Colors match the app icon: navy night, teal right hand, coral left hand.
export const THEMES = {
  dark: { bg: '#0b1020', lane: '#0f1629', octave: '#1b2544', bar: '#2c3a60', beat: '#141d36', num: '#6c7aa0',
    hitLine: '#2ee6c5', white: '#f4f6fb', black: '#0d1324', label: '#06141a', keyName: '#7f8aa8',
    hand: HAND_COLOR, dim: { R: '#1f9988', L: '#b8583f' }, src: SOURCE_COLORS.dark, srcDim: SOURCE_COLORS.darkDim, miss: '#5a2a3a', chord: '#b7c4ff',
    // sheet music (staff.js)
    ink: '#eef1f8', staff: '#56627f', auto: '#6f7c9c', hit: '#2ee6c5', sheetMiss: '#ff6b78', wait: '#ffc94d', past: 'rgba(11,16,32,0.62)', pastEdge: 'rgba(11,16,32,0.18)' },
  light: { bg: '#f5f7fb', lane: '#edf0f6', octave: '#dde3ee', bar: '#c9d1e0', beat: '#e7ebf3', num: '#8a94ab',
    hitLine: '#10b394', white: '#ffffff', keyBed: '#b9c2d4', black: '#1a2238', label: '#ffffff', keyName: '#9aa3b8',
    hand: { R: '#10b394', L: '#f0643c' }, dim: { R: '#a5e2d6', L: '#f7c3b3' }, src: SOURCE_COLORS.light, srcDim: SOURCE_COLORS.lightDim, miss: '#f0c2c8', chord: '#4b5bd6',
    ink: '#141a2c', staff: '#8b94aa', auto: '#9aa3b8', hit: '#0e9e83', sheetMiss: '#e0434f', wait: '#e0a000', past: 'rgba(245,247,251,0.66)', pastEdge: 'rgba(245,247,251,0.2)' },
};

/** A loop handle: a pill centred on (x, y) with grip dots and Start/End, brighter while held. */
export function loopHandle(g, x, y, text, held) {
  const w = 56, h = 22;
  g.save();
  g.fillStyle = held ? '#c9bcff' : 'rgba(160,140,255,0.92)';
  g.beginPath(); g.roundRect(x - w / 2, y - h / 2, w, h, h / 2); g.fill();
  g.fillStyle = '#1a1440'; g.font = '600 11px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, x + 5, y + 0.5);
  for (const dy of [-4, 0, 4]) { g.beginPath(); g.arc(x - w / 2 + 9, y + dy, 1.3, 0, 7); g.fill(); }
  g.restore();
}

// All 52 white keys of a standard 88-key piano (A0=21 .. C8=108).
const ALL_WHITES = [];
for (let p = 21; p <= 108; p++) if (!isBlack(p)) ALL_WHITES.push(p);

/** Nearest index in ALL_WHITES for pitch p (rounding down or up). */
function whiteIdx(p, up = false) {
  p = Math.max(21, Math.min(108, Math.round(p)));
  if (isBlack(p)) p += up ? 1 : -1;
  p = Math.max(21, Math.min(108, p));
  let lo = 0, hi = ALL_WHITES.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (ALL_WHITES[m] < p) lo = m + 1; else hi = m; }
  return lo;
}

/**
 * Pitch range [lo, hi] for the notes the user is focusing on: their active hand(s) inside the active
 * loop/section (falling back to that hand across the song, then the whole song).
 */
export function focusRange(score, hands = { R: 'you', L: 'you' }, loop = null) {
  if (!score?.notes?.length) return { lo: score?.lo ?? 48, hi: score?.hi ?? 72 };
  const hasYou = hands.R === 'you' || hands.L === 'you';
  const want = (n) => (hasYou ? hands[n.hand] === 'you' : hands[n.hand] !== 'hide');
  const scan = (a, b, filter) => {
    let lo = Infinity, hi = -Infinity;
    for (const n of score.notes) {
      if (n.t > b) break;
      if (n.t + n.d < a) continue;
      if (filter && !filter(n)) continue;
      if (n.p < lo) lo = n.p;
      if (n.p > hi) hi = n.p;
    }
    return lo <= hi ? { lo, hi } : null;
  };
  return (loop && scan(loop.a - 0.05, loop.b + 0.05, want))
    || scan(-Infinity, Infinity, want)
    || { lo: score.lo ?? 48, hi: score.hi ?? 72 };
}

/**
 * Key layout for pitches lo..hi.
 * opts.mode:
 *   - 'full' (default): whole octaves C..B, at least 3 octaves (entire song)
 *   - 'focus': tight white-key range around lo..hi for touchscreen one-hand/section practice (min ~9 white keys)
 *   - 'real': exact physical white-key width (`opts.keyWidthPx`, default 122 CSS px ≈ 23.5 mm on iPad Retina),
 *             centred on `opts.anchorPitch` (default Middle C = 60, or midpoint of lo..hi if `opts.follow`)
 */
export function layout(lo, hi, width, opts = {}) {
  const mode = opts.mode || 'full';
  const pan = Math.round(opts.pan || 0); // shift in white keys

  if (mode === 'real') {
    const ww = Math.max(48, Math.min(200, Number(opts.keyWidthPx) || 122));
    const anchorP = opts.follow ? Math.round((lo + hi) / 2) : (opts.anchorPitch ?? 60);
    const centerIdx = Math.max(0, Math.min(ALL_WHITES.length - 1, whiteIdx(anchorP) + pan));
    const halfKeys = width / (2 * ww);
    const leftF = centerIdx + 0.5 - halfKeys; // continuous white-key coordinate at x = 0
    const firstI = Math.max(0, Math.floor(leftF) - 1);
    const lastI = Math.min(ALL_WHITES.length - 1, Math.ceil(leftF + width / ww) + 1);
    const keys = new Map();
    for (let i = firstI; i <= lastI; i++) {
      const p = ALL_WHITES[i];
      keys.set(p, { x: (i - leftF) * ww, w: ww, black: false });
    }
    const minP = ALL_WHITES[firstI], maxP = ALL_WHITES[lastI];
    for (let p = minP; p <= maxP; p++) {
      if (!isBlack(p)) continue;
      const left = keys.get(p - 1);
      if (left) keys.set(p, { x: left.x + ww * 0.68, w: ww * 0.64, black: true });
    }
    // visible range (keys whose centre sits on screen)
    const vis = [];
    for (const [p, k] of keys) if (!k.black && k.x + k.w * 0.5 >= 0 && k.x + k.w * 0.5 <= width) vis.push(p);
    return { lo: vis[0] ?? minP, hi: vis[vis.length - 1] ?? maxP, keys, ww, mode, whites: vis.length };
  }

  let whites;
  if (mode === 'focus') {
    let i0 = whiteIdx(Math.max(21, lo - 2), false);
    let i1 = whiteIdx(Math.min(108, hi + 2), true);
    const minW = Math.max(7, Math.min(21, opts.minWhites || 10));
    if (i1 - i0 + 1 < minW) {
      const need = minW - (i1 - i0 + 1);
      i0 = Math.max(0, i0 - Math.floor(need / 2));
      i1 = Math.min(ALL_WHITES.length - 1, i0 + minW - 1);
      i0 = Math.max(0, i1 - minW + 1);
    }
    if (pan) {
      const span = i1 - i0;
      i0 = Math.max(0, Math.min(ALL_WHITES.length - 1 - span, i0 + pan));
      i1 = i0 + span;
    }
    whites = ALL_WHITES.slice(i0, i1 + 1);
    lo = whites[0];
    hi = whites[whites.length - 1];
  } else {
    lo = Math.min(lo - 2, 60);
    lo = Math.max(21, lo - (lo % 12)); // a little room, then down to a C
    hi = Math.min(108, Math.max(hi + 2, lo + 35));
    hi = Math.min(108, hi + ((11 - (hi % 12)) % 12)); // up to a B
    whites = [];
    for (let p = lo; p <= hi; p++) if (!isBlack(p)) whites.push(p);
  }
  const ww = width / whites.length;
  const keys = new Map();
  whites.forEach((p, i) => keys.set(p, { x: i * ww, w: ww, black: false }));
  for (let p = lo; p <= hi; p++) {
    if (!isBlack(p)) continue;
    const left = keys.get(p - 1);
    if (left) keys.set(p, { x: left.x + ww * 0.68, w: ww * 0.64, black: true });
  }
  return { lo, hi, keys, ww, mode, whites: whites.length };
}

/**
 * Draw one frame.
 * view = { score, time, lookahead, lay, keyH, hands, pressed: Map(p -> 'hit'|'miss'|'free'),
 *          active: Map(p -> hand), loop, labels, fingers, waiting,
 *          waitAt: time of the chord the song is waiting for (or null), pulse: 0..1 (animates the wait glow),
 *          sel: key ('p@t') of the note selected in Edit mode, selChord: start time of the chord selected there }
 */
export const CUT_COLOR = '#ff7a59';
/** A band of time in Edit > Cut measures: a cut (hatched; brighter when tapped) or measures selected to cut. */
export function cutBand(g, x, y, w, h, c, axis) {
  g.save();
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  if (c.kind === 'sel') {
    g.fillStyle = 'rgba(255,122,89,0.22)'; g.fillRect(x, y, w, h);
  } else {
    g.fillStyle = c.on ? 'rgba(255,122,89,0.32)' : 'rgba(11,16,32,0.55)'; g.fillRect(x, y, w, h);
    g.strokeStyle = 'rgba(255,122,89,0.55)'; g.lineWidth = 2;
    g.beginPath();
    for (let d = -h; d < w + h; d += 18) { g.moveTo(x + d, y + h); g.lineTo(x + d + h, y); }
    g.stroke();
  }
  g.fillStyle = CUT_COLOR;
  if (axis === 'y') { g.fillRect(x, y, w, 2); g.fillRect(x, y + h - 2, w, 2); } else { g.fillRect(x, y, 2, h); g.fillRect(x + w - 2, y, 2, h); }
  const label = c.kind === 'sel' ? 'Selected to cut' : c.on ? 'Cut: Put back?' : '✂ Cut';
  g.font = '700 13px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
  const tw = g.measureText(label).width + 12, lx = axis === 'y' ? x + 40 : x + 6, ly = axis === 'y' ? Math.max(y + 6, Math.min(y + h - 24, y + h / 2 - 9)) : y + 30;
  g.fillStyle = '#0b1020'; g.globalAlpha = 0.85; g.fillRect(lx, ly, tw, 20); g.globalAlpha = 1;
  g.fillStyle = CUT_COLOR; g.fillText(label, lx + 6, ly + 3);
  g.textBaseline = 'alphabetic';
  g.restore();
}

export function draw(g, W, H, v) {
  const { lay, keyH } = v;
  const T = v.theme || THEMES.dark;
  const rollH = H - keyH;
  g.fillStyle = T.bg;
  g.fillRect(0, 0, W, H);

  // octave guide lines at each C, plus a faint lane behind black keys
  for (const [p, k] of lay.keys) {
    if (k.black) { g.fillStyle = T.lane; g.fillRect(k.x, 0, k.w, rollH); }
    if (p % 12 === 0) { g.fillStyle = T.octave; g.fillRect(k.x, 0, 1, rollH); }
  }

  const pxPerSec = rollH / v.lookahead;
  const yOf = (t) => rollH - (t - v.time) * pxPerSec;

  // beat and bar lines with measure numbers
  g.textAlign = 'left';
  g.font = '12px system-ui, sans-serif';
  for (const b of v.score.beats || []) {
    if (b.t < v.time - 0.05) continue;
    if (b.t > v.time + v.lookahead) break;
    if (!b.down) { g.fillStyle = T.beat; g.fillRect(0, yOf(b.t), W, 1); }
  }
  for (const b of v.score.bars || []) {
    if (b.t < v.time - 0.05) continue;
    if (b.t > v.time + v.lookahead) break;
    g.fillStyle = T.bar; g.fillRect(0, yOf(b.t), W, 1);
  }

  // loop region
  if (v.loop) {
    const ya = yOf(v.loop.a), yb = yOf(v.loop.b);
    g.fillStyle = 'rgba(160,140,255,0.07)';
    g.fillRect(0, Math.max(0, yb), W, Math.min(rollH, ya) - Math.max(0, yb));
    g.fillStyle = 'rgba(160,140,255,0.6)';
    if (yb > 0 && yb < rollH) g.fillRect(0, yb, W, 2);
    if (ya > 0 && ya < rollH) g.fillRect(0, ya, W, 2);
    // where its edges are, for app.js to draw the drag handles over the notes and hit-test them
    if (v.loopEdges) Object.assign(v.loopEdges, { axis: 'y', a: ya, b: yb, min: -11, max: rollH + 11 });
  } else if (v.loopEdges) Object.assign(v.loopEdges, { a: null, b: null });

  // Edit > Cut measures: the cuts (hatched, coral) and the measures selected to cut
  for (const c of v.cutBands || []) {
    const top = Math.max(0, yOf(c.b)), bot = Math.min(rollH, yOf(c.a));
    if (bot <= top) continue;
    cutBand(g, 0, top, W, bot - top, c, 'y');
  }
  // where measures were cut (playing): a dashed coral line
  for (const t of v.cutMarks || []) {
    const y = yOf(t);
    if (y < 0 || y > rollH) continue;
    g.strokeStyle = CUT_COLOR; g.lineWidth = 2; g.setLineDash([8, 6]);
    g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.setLineDash([]);
  }

  // notes (white-key lanes first so black-key notes sit on top)
  g.font = `600 ${Math.max(9, Math.min(13, lay.ww * 0.45))}px system-ui, sans-serif`;
  g.textAlign = 'center';
  for (const pass of [false, true]) {
    for (const n of v.score.notes) {
      if (n.t > v.time + v.lookahead) break;
      if (n.t + n.d < v.time - 0.05) continue;
      const mode = v.hands[n.hand];
      if (mode === 'hide') continue;
      const k = v.laptop ? column(lay, v.laptop.map, n) : lay.keys.get(n.p);
      if (!k || k.black !== pass) continue;
      const y1 = yOf(n.t), y0 = yOf(n.t + n.d);
      const bot = Math.min(rollH, y1);
      if (bot <= Math.max(-4, y0)) continue;
      const mark = v.laptop && mode === 'you' && !n.hit && !n.miss; // room for its key's letter, however short the note
      const top = Math.max(-4, mark ? Math.min(y0, bot - 26) : y0);
      const f = v.laptop ? v.laptop.finger(n) : n.f;
      const pad = k.black ? 1 : 2;
      const srcCol = v.srcColors && n.src && T.src?.[n.src] ? (mode === 'auto' ? (T.srcDim?.[n.src] || T.src[n.src]) : T.src[n.src]) : null;
      const col = n.miss ? T.miss : srcCol || (mode === 'auto' ? T.dim[n.hand] : T.hand[n.hand]);
      const held = v.waitAt != null && mode === 'you' && !n.hit && Math.abs(n.t - v.waitAt) < 0.03;
      // once a note reaches the keys it fades, so the ones still coming (the new ones) stand out;
      // a note you played dims right away, one the song is waiting for stays bright
      g.globalAlpha = v.laptop && mode === 'auto' ? 0.35 : held ? 1 : n.hit ? 0.3
        : n.t > v.time ? 1 : Math.max(OLD_ALPHA, 1 - (v.time - n.t) / FADE_SEC * (1 - OLD_ALPHA));
      roundRect(g, k.x + pad, top, k.w - pad * 2, Math.max(4, bot - top), Math.min(8, k.w / 2.6));
      if (n.fill && !n.miss) { // fills (Part: Chords + fills) are lighter with a solid edge, so the chords stand out
        const a = g.globalAlpha;
        g.fillStyle = col; g.globalAlpha = 0.45 * a; g.fill(); g.globalAlpha = a;
        g.strokeStyle = col; g.lineWidth = 1.5; g.stroke();
      } else { // fades in toward the top, like the icon
        const gr = g.createLinearGradient(0, top, 0, bot);
        gr.addColorStop(0, col + '80'); gr.addColorStop(Math.min(1, 40 / Math.max(1, bot - top)), col); gr.addColorStop(1, col);
        g.fillStyle = gr; g.fill();
      }
      if (held) { // the chord the song is waiting for: thick amber outline that pulses
        g.globalAlpha = 1;
        g.strokeStyle = WAIT_COLOR; g.lineWidth = 3;
        g.shadowColor = WAIT_COLOR; g.shadowBlur = 8 + 10 * (v.pulse ?? 1);
        g.stroke(); g.shadowBlur = 0;
      } else if (n.hit) { g.strokeStyle = '#ffffff'; g.globalAlpha = 0.7; g.lineWidth = 1.5; g.stroke(); }
      else if (n.miss) { g.globalAlpha = 0.9; g.strokeStyle = '#ef6b73'; g.lineWidth = 1.5; g.setLineDash([4, 3]); g.stroke(); g.setLineDash([]); }
      if (v.sel && (n.key || n.p + '@' + n.t.toFixed(3)) === v.sel) { // Edit mode: the selected note
        g.globalAlpha = 1; g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.setLineDash([6, 4]);
        g.shadowColor = '#ffffff'; g.shadowBlur = 10; g.stroke(); g.shadowBlur = 0; g.setLineDash([]);
      } else if (v.editing && n.added) { g.globalAlpha = 1; g.strokeStyle = '#ffffff'; g.lineWidth = 1; g.setLineDash([2, 3]); g.stroke(); g.setLineDash([]); }
      g.globalAlpha = 1;
      let base = bot - 5;
      if (mark && bot > 20) { // laptop keys: the letter to press, where the note meets the keyboard
        const f0 = g.font;
        g.font = `800 ${Math.round(Math.min(22, k.w * 0.5))}px system-ui, sans-serif`;
        g.fillStyle = T.label; g.fillText(v.laptop.label(n), k.x + k.w / 2, base - 2);
        g.font = f0; base -= 22;
      }
      if (v.fingers && f && !(v.laptop && mode === 'auto') && base - top > 10 && k.w > 10) { // finger number in a small disc where the note meets the keys
        const r = Math.max(6, Math.min(9, k.w * 0.4)), cy = base + 2 - r;
        g.beginPath(); g.arc(k.x + k.w / 2, cy, r, 0, Math.PI * 2);
        g.fillStyle = T.label; g.globalAlpha = n.t > v.time ? 0.9 : 0.5; g.fill(); g.globalAlpha = 1;
        g.fillStyle = col; g.textBaseline = 'middle'; g.fillText(String(f), k.x + k.w / 2, cy + 0.5); g.textBaseline = 'alphabetic';
        base = cy - r - 4;
      }
      if (v.sources && n.src && base - top > 12 && k.w > 10) { // Mix open: which instrument the note came from
        const f0 = g.font;
        g.fillStyle = T.label; g.font = '700 10px system-ui, sans-serif';
        g.fillText(SRC_LETTER[n.src] || '', k.x + k.w / 2, base);
        g.font = f0; base -= 13;
      }
      if (v.labels && base - top > 12 && k.w > 12) {
        g.fillStyle = T.label;
        g.fillText(v.names ? v.names[n.p % 12] : noteName(n.p).replace(/-?\d+$/, ''), k.x + k.w / 2, base); // names: spelled for the key (D♭ not C♯)
      }
    }
  }

  // Edit mode: where a new note would go (it's added only when you press Add note)
  if (v.ghost) {
    const k = lay.keys.get(v.ghost.p);
    if (k) {
      const y1 = yOf(v.ghost.t), y0 = yOf(v.ghost.t + v.ghost.d);
      roundRect(g, k.x + 1, y0, k.w - 2, Math.max(6, y1 - y0), Math.min(8, k.w / 2.6));
      g.fillStyle = '#ffffff33'; g.fill();
      g.strokeStyle = '#ffffff'; g.lineWidth = 2; g.setLineDash([5, 4]); g.stroke(); g.setLineDash([]);
    }
  }

  // measure numbers on top of everything in the roll
  g.textAlign = 'left';
  g.font = '600 12px system-ui, sans-serif';
  for (const b of v.score.bars || []) {
    if (b.t < v.time - 0.05) continue;
    if (b.t > v.time + v.lookahead) break;
    const y = yOf(b.t), label = String(b.n), w = g.measureText(label).width + 8;
    if (y < 16 || y > rollH - 4) continue;
    g.fillStyle = T.bg; g.globalAlpha = 0.85; g.fillRect(2, y - 16, w, 15); g.globalAlpha = 1;
    g.fillStyle = T.num; g.fillText(label, 6, y - 4);
  }

  // chord names (chord-sheet songs): a tag on the right edge where each chord starts
  if (v.score.chords) {
    g.textAlign = 'right';
    g.font = '700 15px system-ui, sans-serif';
    let prevY = 1e9;
    for (const c of v.score.chords) {
      if (c.t + c.d < v.time - 0.05) continue;
      if (c.t > v.time + v.lookahead) break;
      const y = Math.min(rollH - 4, yOf(c.t));
      const sel = v.selChord != null && Math.abs(c.t - v.selChord) < 0.01;
      if (y < 18 || (prevY - y < 18 && !sel)) continue;
      prevY = y;
      // the chord as the tab writes it; with a capo the piano plays it higher, so that name follows, smaller
      const label = c.label || c.name, sound = c.label && c.label !== c.name ? c.name : '', num = v.chordNum?.(c.name) || '';
      g.font = '700 15px system-ui, sans-serif';
      const lw = g.measureText(label).width;
      g.font = '600 11px system-ui, sans-serif';
      const sw = sound ? g.measureText('(' + sound + ')').width + 5 : 0;
      const nw = num ? g.measureText(num).width + 7 : 0; // its number in the key (6m), before the name
      const w = lw + sw + nw + 12;
      g.fillStyle = T.bg; g.globalAlpha = 0.85; g.fillRect(W - w - 4, y - 18, w, 17); g.globalAlpha = 1;
      if (sel || c.edited) { g.strokeStyle = sel ? '#ffc94d' : T.chord || T.num; g.lineWidth = sel ? 2 : 1; g.strokeRect(W - w - 4, y - 18, w, 17); }
      g.font = '700 15px system-ui, sans-serif';
      g.fillStyle = T.chord || T.num; g.fillText(label, W - 10 - sw, y - 5); // e.g. "C (C#)": tab's C, sounds C#
      if (num) { g.font = '600 11px system-ui, sans-serif'; g.fillStyle = T.num; g.fillText(num, W - 10 - sw - lw - 7, y - 5); g.fillStyle = T.chord || T.num; }
      if (sound) { g.font = '600 11px system-ui, sans-serif'; g.globalAlpha = 0.7; g.fillText('(' + sound + ')', W - 10, y - 5); g.globalAlpha = 1; }
    }
    g.textAlign = 'left';
  }

  // off-screen note indicators when zoomed in: only for hands you play (or visible hands in Just listen)
  if (lay.mode && lay.mode !== 'full' && !v.laptop) {
    const hasYou = v.hands.R === 'you' || v.hands.L === 'you';
    let offLo = null, offHi = null;
    for (const n of v.score.notes) {
      if (n.t > v.time + v.lookahead) break;
      if (n.t + n.d < v.time - 0.05) continue;
      const mode = v.hands[n.hand];
      if (hasYou ? mode !== 'you' : mode === 'hide') continue;
      const k = lay.keys.get(n.p);
      const vis = k && k.x + k.w > 2 && k.x < W - 2;
      if (vis) continue;
      const held = v.waitAt != null && mode === 'you' && !n.hit && Math.abs(n.t - v.waitAt) < 0.03;
      if (n.p < lay.lo && (!offLo || held)) offLo = { p: n.p, hand: n.hand, held };
      if (n.p > lay.hi && (!offHi || held)) offHi = { p: n.p, hand: n.hand, held };
    }
    const edgeTag = (side, info) => {
      const text = (side < 0 ? '◀ ' : '') + noteName(info.p) + (side > 0 ? ' ▶' : '');
      g.font = '700 12px system-ui, sans-serif';
      const tw = g.measureText(text).width + 14;
      const x = side < 0 ? 6 : W - tw - 6, y = rollH - 34;
      g.fillStyle = info.held ? WAIT_COLOR : T.hand[info.hand];
      g.globalAlpha = 0.92;
      roundRect(g, x, y, tw, 24, 12); g.fill();
      g.globalAlpha = 1;
      g.fillStyle = T.label; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(text, x + tw / 2, y + 12.5);
      g.textBaseline = 'alphabetic'; g.textAlign = 'left';
    };
    if (offLo) edgeTag(-1, offLo);
    if (offHi) edgeTag(1, offHi);
  }

  // hit line
  g.fillStyle = v.waiting ? WAIT_COLOR : T.hitLine;
  g.shadowColor = g.fillStyle; g.shadowBlur = 10;
  g.fillRect(0, rollH - 2, W, 3);
  g.shadowBlur = 0;

  drawKeys(g, W, H, v);
}

/** The on-screen keyboard along the bottom keyH px (lit by what's playing, what you press, what the song waits for). */
export function drawKeys(g, W, H, v) {
  const { lay, keyH } = v;
  const T = v.theme || THEMES.dark;
  if (v.laptop) return drawLaptop(g, W, H, v, T, WAIT_COLOR);
  const rollH = H - keyH;
  g.fillStyle = T.keyBed || T.bg; // shows between the white keys
  g.fillRect(0, rollH, W, keyH);
  g.textAlign = 'left';
  // keyboard: the keys the song is waiting for pulse amber
  const waitKeys = new Set();
  if (v.waitAt != null) for (const n of v.score.notes) {
    if (n.t > v.waitAt + 0.03) break;
    if (n.t > v.waitAt - 0.03 && v.hands[n.hand] === 'you' && !n.hit) waitKeys.add(n.p);
  }
  const lit = (p) => {
    const pr = v.pressed.get(p);
    if (pr === 'hit') return '#7ef0c0';
    if (pr === 'miss') return '#ef6b73';
    if (pr === 'free') return '#c9cfdb';
    if (waitKeys.has(p)) return mix(WAIT_COLOR, p, 0.55 + 0.45 * (v.pulse ?? 1)); // press this one now
    const a = v.active.get(p);
    if (!a) return null;
    const h = typeof a === 'string' ? a : a.hand;
    // a key lights up bright when its note starts, then settles to a pale tint while held
    const age = typeof a === 'string' ? 0 : Math.max(0, v.time - a.t);
    return mix(T.hand[h], p, Math.max(KEY_HELD, 1 - (age / FADE_SEC) * (1 - KEY_HELD)));
  };
  const mix = (col, p, f) => blend(col, lay.keys.get(p).black ? T.black : T.white, f);
  g.save(); g.beginPath(); g.rect(0, rollH, W, keyH); g.clip();
  const labelBottom = keyH >= 200 ? 18 : 6; // stay cleanly above the iPad Home Indicator on tall keys
  for (const [p, k] of lay.keys) {
    if (k.black) continue;
    g.fillStyle = lit(p) || T.white;
    g.fillRect(k.x + 0.5, rollH + 1, k.w - 1, keyH - 1);
    if (p % 12 === 0 || (lay.ww >= 42 && (p % 12 === 5 || p === lay.lo))) {
      g.fillStyle = T.keyName;
      g.font = `${Math.max(8, Math.min(14, k.w * 0.35))}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.fillText(noteName(p), Math.max(12, Math.min(W - 12, k.x + k.w / 2)), H - labelBottom);
    }
  }
  g.textAlign = 'left';
  for (const [p, k] of lay.keys) {
    if (!k.black) continue;
    g.fillStyle = lit(p) || T.black;
    roundRect(g, k.x, rollH + 1, k.w, keyH * 0.62, 2);
    g.fill();
  }
  // the key's notes: a small dot on every key of its scale (D♭ major: all five black keys, F and C)
  if (v.scale) {
    const r = Math.max(2.5, Math.min(5.5, lay.ww * 0.14));
    for (const [p, k] of lay.keys) {
      if (!v.scale.has(p % 12) || lit(p)) continue;
      const y = k.black ? rollH + keyH * 0.62 - r - 6 : H - r - (p % 12 === 0 || lay.ww >= 42 ? labelBottom + 18 : labelBottom + 4);
      g.beginPath(); g.arc(k.x + k.w / 2, y, r, 0, Math.PI * 2);
      g.fillStyle = p % 12 === v.tonic ? T.hitLine : k.black ? '#8792b0' : '#9aa3b8';
      g.fill();
    }
  }
  if (v.handGuide) drawHands(g, W, H, v);
  g.restore();
}

/**
 * Compute natural 5-finger keyboard posture for each hand the user is playing (for the translucent hand shadow).
 * Anchors active/waiting finger(s) onto their exact keys and previews upcoming arpeggio fingers so the hand
 * rests cleanly across the real chord shape (e.g. 1-3-5 on G4-C5-E5 in Bach's Prelude in C).
 */
export function handPosture(score, time, lay, hands = { R: 'you', L: 'auto' }, waitAt = null, opts = {}) {
  const out = { R: null, L: null };
  if (!score?.notes?.length || !lay?.keys) return out;
  const loop = opts.loop || null, F = opts.finger || ((n) => n.f);
  // opts.rest(hand, x): where a finger with no note of its own rests, near x
  // opts.keyOf(note): its key's place when it isn't a piano key (laptop keys)
  const keyX = (n) => { const k = opts.keyOf ? opts.keyOf(n) : lay.keys.get(n.p); return k ? { x: k.x + k.w / 2, black: k.black } : null; };

  for (const h of ['R', 'L']) {
    const show = opts.previewHands ? opts.previewHands.includes(h) : hands[h] === 'you';
    if (!show) continue;
    let focus = [], waiting = false;
    if (waitAt != null) {
      for (const n of score.notes) {
        if (n.t > waitAt + 0.035) break;
        if (n.hand === h && !n.hit && Math.abs(n.t - waitAt) <= 0.035 && F(n) >= 1 && F(n) <= 5) focus.push(n);
      }
      waiting = focus.length > 0;
    }
    if (!focus.length) {
      const loT = Math.max(loop ? loop.a - 0.05 : -1, time - 0.12);
      const hiT = loop ? Math.min(loop.b + 0.05, time + 4.0) : time + 4.0;
      let t0 = null;
      for (const n of score.notes) {
        if (n.t > hiT) break;
        if (n.hand !== h || n.t < loT || n.hit || !(F(n) >= 1 && F(n) <= 5)) continue;
        if (t0 == null) t0 = n.t;
        if (n.t - t0 <= 0.04) focus.push(n);
        else break;
      }
    }
    if (!focus.length) {
      // fallback: first fingered note of this hand inside the active loop (or song)
      const a = loop ? loop.a - 0.05 : 0;
      let t0 = null;
      for (const n of score.notes) {
        if (loop && n.t > loop.b + 0.05) break;
        if (n.hand !== h || n.t < a || !(F(n) >= 1 && F(n) <= 5)) continue;
        if (t0 == null) t0 = n.t;
        if (n.t - t0 <= 0.04) focus.push(n);
        else break;
      }
    }
    if (!focus.length) continue;

    const dir = h === 'R' ? 1 : -1; // right hand: 1..5 goes left->right; left hand: 1..5 goes right->left
    const anchors = new Map();
    for (const n of focus) {
      const k = keyX(n);
      if (k) anchors.set(F(n), { f: F(n), x: k.x, black: k.black, p: n.p, active: true, waiting });
    }
    if (!anchors.size) continue;

    // Look ahead slightly (up to 1.6s) to anchor resting fingers on upcoming chord/arpeggio tones
    const t0 = focus[0].t;
    for (const n of score.notes) {
      if (n.t > t0 + 1.6) break;
      if (n.hand !== h || n.t <= t0 + 0.035 || !(F(n) >= 1 && F(n) <= 5) || anchors.has(F(n))) continue;
      if (loop && n.t > loop.b + 0.05) break;
      const k = keyX(n);
      if (!k) continue;
      // Keep anatomical order & comfortable span relative to already anchored fingers
      let fits = true;
      for (const [af, a] of anchors) {
        const df = F(n) - af;
        const dx = (k.x - a.x) * dir;
        if (df * dx <= 0) { fits = false; break; }
        if (Math.abs(dx) > Math.abs(df) * lay.ww * 2.4 + lay.ww * 0.5) { fits = false; break; }
      }
      if (fits) anchors.set(F(n), { f: F(n), x: k.x, black: k.black, p: n.p, active: false, waiting: false });
      if (anchors.size === 5) break;
    }

    // Interpolate or extrapolate any remaining fingers naturally across adjacent white keys
    const sorted = [...anchors.values()].sort((a, b) => a.f - b.f);
    const step = lay.ww * 1.02;
    const fingers = [];
    for (let f = 1; f <= 5; f++) {
      if (anchors.has(f)) { fingers.push(anchors.get(f)); continue; }
      let prev = null, next = null;
      for (const a of sorted) { if (a.f < f) prev = a; else if (!next) next = a; }
      let x;
      if (prev && next) x = prev.x + ((f - prev.f) / (next.f - prev.f)) * (next.x - prev.x);
      else if (prev) x = prev.x + (f - prev.f) * step * dir;
      else x = next.x + (f - next.f) * step * dir;
      if (opts.rest) x = opts.rest(h, x);
      fingers.push({ f, x, black: false, p: null, active: false, waiting: false });
    }
    const palmX = fingers[1].x * 0.25 + fingers[2].x * 0.5 + fingers[3].x * 0.25;
    out[h] = { hand: h, fingers, palmX, waiting };
  }
  return out;
}

/** Draw translucent anatomical hand shadow(s) with finger numbers 1–5 over the keyboard. */
export function drawHands(g, W, H, v) {
  const { lay, keyH } = v;
  const T = v.theme || THEMES.dark;
  const rollH = H - keyH;
  const light = T === THEMES.light;
  const postures = v.handPostures || handPosture(v.score, v.time, lay, v.hands, v.waitAt, { loop: v.loop, previewHands: v.previewHands });
  if (!postures) return;

  // Natural anatomical finger thickness & knuckle curve for fingers 1 (thumb) .. 5 (pinky)
  const wScale = [0, 1.06, 0.86, 0.88, 0.82, 0.72];
  const kDrop  = [0, 0.14, 0.01, -0.02, 0.01, 0.06];
  const tipBase = keyH >= 200 ? 0.52 : 0.60;
  const tipBlack = 0.36;

  for (const h of ['L', 'R']) {
    const p = postures[h];
    if (!p?.fingers?.length) continue;
    const baseCol = T.hand[h];
    const dir = h === 'R' ? 1 : -1;
    const fW = Math.max(9, Math.min(25, lay.ww * 0.36));
    const knuckleY = rollH + keyH * (keyH >= 200 ? 0.82 : 0.84);
    const wristY = H + 22;

    const pts = p.fingers.map((fn) => {
      const pressShift = fn.active ? -Math.min(7, keyH * 0.03) : 0;
      const tipY = rollH + keyH * (fn.black ? tipBlack : tipBase) + (fn.f === 1 && !fn.black ? keyH * 0.10 : fn.f === 5 && !fn.black ? keyH * 0.04 : 0) + pressShift;
      const ky = Math.min(H - 6, knuckleY + keyH * kDrop[fn.f]);
      const r = fW * 0.5 * wScale[fn.f];
      return { ...fn, tipY, ky, r };
    });

    // Palm silhouette anchored smoothly beneath fingers 2..5 and curving out to the thumb base
    const f1 = pts[0], f2 = pts[1], f5 = pts[4];
    const palmL = Math.min(f2.x, f5.x) - fW * 0.55;
    const palmR = Math.max(f2.x, f5.x) + fW * 0.55;
    const wristW = Math.max(fW * 3.2, (palmR - palmL) * 0.78);
    const wristCx = (palmL + palmR) / 2 - dir * fW * 0.25;

    g.save();
    // 1. Soft translucent palm & thumb web shadow fading out at the bottom edge
    const palmGrad = g.createLinearGradient(0, rollH + keyH * 0.45, 0, H);
    palmGrad.addColorStop(0, light ? 'rgba(20, 32, 58, 0.13)' : 'rgba(11, 16, 32, 0.24)');
    palmGrad.addColorStop(0.55, light ? 'rgba(20, 32, 58, 0.18)' : 'rgba(11, 16, 32, 0.38)');
    palmGrad.addColorStop(1, light ? 'rgba(20, 32, 58, 0.04)' : 'rgba(11, 16, 32, 0.08)');

    g.beginPath();
    if (h === 'R') {
      g.moveTo(wristCx - wristW / 2, wristY);
      g.quadraticCurveTo(f1.x - f1.r * 0.4, f1.ky + keyH * 0.08, f1.x + f1.r * 0.35, f1.ky);
      g.lineTo(f2.x - f2.r * 0.8, f2.ky);
      g.quadraticCurveTo(pts[2].x, pts[2].ky - 8, f5.x + f5.r * 0.85, f5.ky);
      g.quadraticCurveTo(palmR + 4, (f5.ky + wristY) / 2, wristCx + wristW / 2, wristY);
    } else {
      g.moveTo(wristCx + wristW / 2, wristY);
      g.quadraticCurveTo(f1.x + f1.r * 0.4, f1.ky + keyH * 0.08, f1.x - f1.r * 0.35, f1.ky);
      g.lineTo(f2.x + f2.r * 0.8, f2.ky);
      g.quadraticCurveTo(pts[2].x, pts[2].ky - 8, f5.x - f5.r * 0.85, f5.ky);
      g.quadraticCurveTo(palmL - 4, (f5.ky + wristY) / 2, wristCx - wristW / 2, wristY);
    }
    g.closePath();
    g.fillStyle = palmGrad;
    g.fill();
    g.strokeStyle = baseCol + (light ? '44' : '38');
    g.lineWidth = 1.2;
    g.stroke();

    // 2. Five fingers extending gracefully onto the keys
    for (const fn of pts) {
      const col = fn.active ? (fn.waiting ? WAIT_COLOR : baseCol) : baseCol;
      const baseX = fn.f === 1 ? fn.x + dir * Math.min(10, lay.ww * 0.16) : fn.x;
      const fingerGrad = g.createLinearGradient(0, fn.tipY, 0, fn.ky + 8);
      if (fn.active) {
        fingerGrad.addColorStop(0, col + (light ? '99' : '88'));
        fingerGrad.addColorStop(0.55, col + (light ? '48' : '3d'));
        fingerGrad.addColorStop(1, col + '14');
      } else {
        fingerGrad.addColorStop(0, light ? 'rgba(20, 32, 58, 0.22)' : 'rgba(200, 215, 255, 0.18)');
        fingerGrad.addColorStop(0.65, light ? 'rgba(20, 32, 58, 0.14)' : 'rgba(120, 145, 200, 0.12)');
        fingerGrad.addColorStop(1, 'rgba(20, 32, 58, 0.04)');
      }

      // Draw tapered rounded finger capsule from knuckle to fingertip
      g.beginPath();
      const topR = fn.r * 0.86, botR = fn.r * 1.08;
      g.moveTo(baseX - botR, fn.ky);
      g.lineTo(fn.x - topR, fn.tipY + topR);
      g.arc(fn.x, fn.tipY + topR, topR, Math.PI, 0, false);
      g.lineTo(baseX + botR, fn.ky);
      g.closePath();
      if (fn.active) {
        g.shadowColor = col;
        g.shadowBlur = 10 + 8 * (v.pulse ?? 0.6);
      }
      g.fillStyle = fingerGrad;
      g.fill();
      g.shadowBlur = 0;
      g.strokeStyle = fn.active ? col : (baseCol + (light ? '55' : '44'));
      g.lineWidth = fn.active ? 2 : 1.1;
      g.stroke();

      // 3. Fingertip number badge (1 = thumb .. 5 = pinky)
      const br = fn.active ? Math.max(9, Math.min(15, lay.ww * 0.21)) : Math.max(7, Math.min(11.5, lay.ww * 0.16));
      const by = fn.tipY + topR + (fn.active ? 0 : 1);
      g.beginPath();
      g.arc(fn.x, by, br, 0, Math.PI * 2);
      if (fn.active) {
        g.fillStyle = col;
        g.fill();
        g.fillStyle = '#06141a';
        g.font = `800 ${Math.round(br * 1.22)}px system-ui, sans-serif`;
      } else {
        g.fillStyle = light ? 'rgba(255,255,255,0.82)' : 'rgba(11,16,32,0.72)';
        g.fill();
        g.strokeStyle = baseCol + '80';
        g.lineWidth = 1;
        g.stroke();
        g.fillStyle = light ? '#16203a' : '#eef2ff';
        g.font = `700 ${Math.round(br * 1.15)}px system-ui, sans-serif`;
      }
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(fn.f), fn.x, by + 0.5);
    }
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    g.restore();
  }
}

/** Which key is under canvas point (x, y)? Black keys win where they overlap. */
export function keyAt(lay, keyH, H, x, y) {
  const rollH = H - keyH;
  if (y < rollH) return null;
  let white = null;
  for (const [p, k] of lay.keys) {
    if (x < k.x || x > k.x + k.w) continue;
    if (k.black && y < rollH + keyH * 0.62) return p;
    if (!k.black) white = p;
  }
  return white;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r);
  else g.rect(x, y, w, h);
}
