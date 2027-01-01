// Laptop keys: play a song on a computer keyboard with the fingering you'd use on a piano.
//
// The keyboard becomes two small pianos, one per hand. Each white piano key is one key of a letter row and the black
// keys sit in the row above, between their neighbours, so a hand keeps its piano shape: five neighbouring white keys
// are five neighbouring fingers, and a black key is up and in between.
//   right hand: Q W E R T Y U I O P [ ] \   with the black keys on the number row
//   left hand:  Z X C V B N M , . /         with the black keys on the home row (A S D …)
// A piano is wider than that, so each hand's rows cover the part of the piano its notes are in, and move when the song
// does (rarely, in a rest when there is one, and by whole octaves when possible so a letter keeps its note name).
// No DOM here (drawing takes a canvas context), so it can be tested on its own.
import { isBlack } from './score.js';
import { assignFingers } from './learn.js';

// Every key of a US keyboard: code, what's printed on it, row (0 = numbers … 3 = Z row), left edge and width in key units.
const ROWS = [
  [0, 0, [['Backquote', '`'], ['Digit1', '1'], ['Digit2', '2'], ['Digit3', '3'], ['Digit4', '4'], ['Digit5', '5'], ['Digit6', '6'], ['Digit7', '7'],
    ['Digit8', '8'], ['Digit9', '9'], ['Digit0', '0'], ['Minus', '-'], ['Equal', '='], ['Backspace', '⌫', 2]]],
  [1, 0, [['Tab', 'tab', 1.5], ['KeyQ', 'Q'], ['KeyW', 'W'], ['KeyE', 'E'], ['KeyR', 'R'], ['KeyT', 'T'], ['KeyY', 'Y'], ['KeyU', 'U'], ['KeyI', 'I'],
    ['KeyO', 'O'], ['KeyP', 'P'], ['BracketLeft', '['], ['BracketRight', ']'], ['Backslash', '\\', 1.5]]],
  [2, 0, [['CapsLock', 'caps', 1.75], ['KeyA', 'A'], ['KeyS', 'S'], ['KeyD', 'D'], ['KeyF', 'F'], ['KeyG', 'G'], ['KeyH', 'H'], ['KeyJ', 'J'], ['KeyK', 'K'],
    ['KeyL', 'L'], ['Semicolon', ';'], ['Quote', "'"], ['Enter', 'return', 2.25]]],
  [3, 0, [['ShiftLeft', 'shift', 2.25], ['KeyZ', 'Z'], ['KeyX', 'X'], ['KeyC', 'C'], ['KeyV', 'V'], ['KeyB', 'B'], ['KeyN', 'N'], ['KeyM', 'M'],
    ['Comma', ','], ['Period', '.'], ['Slash', '/'], ['ShiftRight', 'shift', 2.75]]],
];
export const UNITS = 15; // the keyboard's width in key units
export const KEYS = new Map(); // code -> { code, label, row, x, w, cx }
for (const [row, x0, list] of ROWS) {
  let x = x0;
  for (const [code, label, w = 1] of list) { KEYS.set(code, { code, label, row, x, w, cx: x + w / 2 }); x += w; }
}

// whites[i] is the i-th white key of the hand's rows; blacks[i] the one between whites[i - 1] and whites[i].
// lo/hi: the whites where the hand sits well. Further left the right hand would be on top of the left one, and
// the left hand further right under the right one; the right hand's last key is a stretch.
export const MANUAL = {
  R: { lo: 5, hi: 11,
    whites: ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Backslash'],
    blacks: ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal', 'Backspace'] },
  L: { lo: 0, hi: 4,
    whites: ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'],
    blacks: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon'] },
};
/** code -> { hand, i, black } */
export const ROLE = new Map();
for (const hand of ['R', 'L']) {
  MANUAL[hand].whites.forEach((c, i) => ROLE.set(c, { hand, i, black: false }));
  MANUAL[hand].blacks.forEach((c, i) => ROLE.set(c, { hand, i, black: true }));
}

const DEG = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6]; // pitch class -> white key at or just below it
const PC = [0, 2, 4, 5, 7, 9, 11];
/** White keys counted from C-1: a white pitch's own number, a black one's is the white key just above it. */
const step = (p) => Math.floor(p / 12) * 7 + DEG[p % 12] + (isBlack(p) ? 1 : 0);
const whitePitch = (w) => Math.floor(w / 7) * 12 + PC[((w % 7) + 7) % 7];

/** The key for pitch p when the hand's first white key is white number `a`, or null if it's outside the hand's rows. */
export function codeFor(hand, a, p) {
  return (isBlack(p) ? MANUAL[hand].blacks : MANUAL[hand].whites)[step(p) - a] || null;
}
/** The pitch a key plays when the hand's rows start at white number `a`; null where a piano has no black key. */
export function pitchFor(code, a) {
  const r = ROLE.get(code);
  if (!r) return null;
  const w = whitePitch(a + r.i);
  if (!r.black) return w;
  return isBlack(w - 1) ? w - 1 : null;
}

// What a note costs in the best-place search
const FOLD = 14;           // it doesn't fit: played an octave nearer
const MOVE = [[0.25, 60], [0.5, 32], [1, 20], [2, 11], [Infinity, 7]]; // moving the rows, by seconds since the hand's last notes
const ODD = 4;             // … to a place where the letters get other note names (not whole octaves away)
function noteCost(hand, a, p) {
  const m = MANUAL[hand], i = step(p) - a;
  if (!(isBlack(p) ? m.blacks : m.whites)[i]) return FOLD;
  return i < m.lo ? (m.lo - i) * 0.35 : i > m.hi ? (i - m.hi) * 0.35 : 0;
}

const CROSS = 3;           // left-hand key to the right of where the right hand is then: the hands would cross
/**
 * Lay the song on the keyboard. Returns { keyOf: Map(note -> code), folded: Map(note -> the pitch its key stands for),
 * fingers: Map(note -> finger) for a hand with folded notes (its hand shapes differ from the piano's), places: { R: [{ t, a }], L: … } }
 * where `a` is the white key (step number) under the first key of the hand's rows from time t on.
 */
export function mapSong(notes) {
  const out = { keyOf: new Map(), folded: new Map(), fingers: new Map(), places: { R: [], L: [] } };
  for (const hand of ['R', 'L']) {
    const mine = notes.filter((n) => n.hand === hand).sort((x, y) => x.t - y.t || x.p - y.p);
    if (!mine.length) { out.places[hand] = [{ t: -1e9, a: hand === 'R' ? step(60) : step(48) }]; continue; }
    const ons = [];
    for (const n of mine) {
      const last = ons[ons.length - 1];
      if (last && n.t - last.t < 0.05) last.notes.push(n); else ons.push({ t: n.t, notes: [n] });
    }
    const steps = mine.map((n) => step(n.p)), lo = Math.min(...steps) - MANUAL[hand].whites.length + 1, hi = Math.max(...steps);
    const A = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
    // (the right hand is placed first, and the left one keeps out of its way)
    const right = hand === 'L' ? leftEdge(notes, out.keyOf, ons.map((o) => o.t)) : null;
    const cost = ons.map((o, k) => A.map((a) => o.notes.reduce((s, n) => {
      const c = right && right[k] < UNITS ? codeFor(hand, a, n.p) : null;
      return s + noteCost(hand, a, n.p) + (c && KEYS.get(c).cx > right[k] - 0.4 ? CROSS : 0);
    }, 0)));
    // the one place that suits the whole song best: others are preferably whole octaves from it
    const sums = A.map((_, j) => cost.reduce((s, c) => s + c[j], 0));
    const home = A[sums.indexOf(Math.min(...sums))];
    const odd = A.map((a) => ((a - home) % 7 ? ODD : 0));
    let prev = cost[0].map((c, j) => c + odd[j]);
    const back = [null];
    for (let k = 1; k < ons.length; k++) {
      const gap = ons[k].t - ons[k - 1].t, mv = MOVE.find(([g]) => gap < g)[1];
      let bj = 0; // cheapest place to come from, if the rows move (the odd cost is paid on the way in)
      prev.forEach((c, j) => { if (c < prev[bj]) bj = j; });
      const from = new Int32Array(A.length);
      const cur = prev.map((c, j) => {
        const go = prev[bj] + mv + odd[j];
        from[j] = go < c ? bj : j;
        return Math.min(c, go) + cost[k][j];
      });
      back.push(from); prev = cur;
    }
    let j = prev.indexOf(Math.min(...prev));
    const at = new Array(ons.length);
    for (let k = ons.length - 1; k >= 0; k--) { at[k] = A[j]; if (k) j = back[k][j]; }
    ons.forEach((o, k) => {
      const a = at[k], pl = out.places[hand];
      if (!pl.length || pl[pl.length - 1].a !== a) pl.push({ t: k ? o.t : -1e9, a });
      for (const n of o.notes) {
        let p = n.p, c = codeFor(hand, a, p);
        for (const d of step(p) < a ? [12, 24, 36, 48, 60] : [-12, -24, -36, -48, -60]) { if (c) break; c = codeFor(hand, a, p = n.p + d); }
        if (!c) continue;
        out.keyOf.set(n, c);
        if (p !== n.p) out.folded.set(n, p);
      }
    });
    if (mine.some((n) => out.folded.has(n))) {
      const as = mine.map((n) => ({ hand, t: n.t, d: n.d, p: out.folded.get(n) ?? n.p, fix: n.fix }));
      assignFingers(as);
      mine.forEach((n, i) => { if (as[i].f) out.fingers.set(n, as[i].f); });
    }
  }
  return out;
}

/** At each time in ts, how far left the right hand reaches within about half a second (UNITS: it isn't playing). */
function leftEdge(notes, keyOf, ts) {
  const r = notes.filter((n) => n.hand === 'R' && keyOf.has(n)).sort((x, y) => x.t - y.t);
  let i = 0;
  return ts.map((t) => {
    while (i < r.length && r[i].t < t - 0.6) i++;
    let x = UNITS;
    for (let j = i; j < r.length && r[j].t <= t + 0.6; j++) x = Math.min(x, KEYS.get(keyOf.get(r[j])).cx);
    return x;
  });
}

/** Where a hand's rows are at time t (a little ahead, so the keys are ready for the next notes). */
export function placeAt(map, hand, t) {
  const pl = map.places[hand];
  let a = pl[0].a;
  for (const x of pl) { if (x.t > t) break; a = x.a; }
  return a;
}

/**
 * The pitches a key press means now. The note of yours the song wants on that key (due now or about to be) decides,
 * so a key always sounds right even just before its hand moves; otherwise it's whatever the key stands for here.
 * Returns [{ p, v }]: empty for a key with no note (or where a piano has no black key).
 */
export function pressPitches(map, code, engine) {
  const role = ROLE.get(code);
  if (!role) return [];
  const sp = engine.speed, t = engine.waiting ? engine.waitAt : engine.time;
  const before = 0.35 * sp, after = (engine.wait ? engine.early : 0.35) * sp;
  let best = null, all = [];
  for (const n of engine.score.notes) {
    if (n.t > t + after) break;
    if (n.t < t - before || n.hit || n.miss || !engine.mine(n) || map.keyOf.get(n) !== code) continue;
    if (!best || (!engine.wait && Math.abs(n.t - t) < Math.abs(best.t - t) - 0.05)) { best = n; all = [n]; }
    else if (Math.abs(n.t - best.t) < 0.05 && !all.some((x) => x.p === n.p)) all.push(n); // an octave folded onto one key
  }
  if (all.length) return all.map((n) => ({ p: n.p, v: Math.max(0.35, n.v ?? 0.7) }));
  const p = pitchFor(code, placeAt(map, role.hand, t + 0.1));
  return p == null || p < 21 || p > 108 ? [] : [{ p, v: 0.7 }];
}

// ---------- drawing ----------
/** Where the keyboard goes in the bottom keyH px of a W × H canvas. */
export function laptopLayout(W, H, keyH) {
  const h = (keyH - 12) / 4.55; // four rows and a short space bar
  const u = Math.min((W - 16) / UNITS, h * 1.45);
  const x0 = (W - u * UNITS) / 2, y0 = H - keyH + 8;
  return { mode: 'laptop', u, h, x0, y0, ww: u, keys: new Map(), lo: 0, hi: 127,
    at(code) {
      const k = KEYS.get(code);
      return k && { x: x0 + k.x * u, y: this.y0 + k.row * h, w: k.w * u, h, black: !!ROLE.get(code)?.black, cx: x0 + k.cx * u };
    } };
}
/** The key at a point, or null. */
export function codeAt(lay, x, y) {
  const row = Math.floor((y - lay.y0) / lay.h), u = (x - lay.x0) / lay.u;
  for (const k of KEYS.values()) if (k.row === row && u >= k.x && u < k.x + k.w) return ROLE.has(k.code) ? k.code : null;
  return null;
}
/** The falling-note column of a note: its key's place, narrower for a black key. */
export function column(lay, map, n) {
  const k = lay.at(map.keyOf.get(n));
  if (!k) return null;
  const w = lay.u * (k.black ? 0.62 : 0.86);
  return { x: k.cx - w / 2, w, black: k.black };
}

/** Where a finger with nothing to play rests: the middle of the hand's nearest white key. */
export function restAt(lay, hand, x) {
  let best = x, d = Infinity;
  for (const c of MANUAL[hand].whites) { const k = lay.at(c); if (Math.abs(k.cx - x) < d) { d = Math.abs(k.cx - x); best = k.cx; } }
  return d < lay.u ? best : x;
}

const fit = (g, text, size, weight, max) => {
  g.font = `${weight} ${size}px system-ui, sans-serif`;
  const w = g.measureText(text).width;
  if (w > max) g.font = `${weight} ${Math.max(8, size * max / w)}px system-ui, sans-serif`;
};

/**
 * The laptop keyboard with the hands over it. v: draw()'s view plus laptop: { map, down: Map(code -> 'hit'|'miss'|'free') }.
 */
export function drawLaptop(g, W, H, v, T, WAIT) {
  // (sheet music above: the canvas is shifted, so the keyboard starts at this H, not the layout's)
  const lay = { ...v.lay, y0: H - v.keyH + 8 }; v = { ...v, lay };
  const { keyH, laptop } = v, light = T.white === '#ffffff', { map, down } = laptop;
  const { u, h, x0, y0 } = lay, top = H - keyH, gap = Math.max(2, u * 0.045);
  g.fillStyle = light ? '#cfd6e4' : '#070b17';
  g.fillRect(0, top, W, keyH);
  // the keys wanted now (amber), and the ones after them
  const now = new Map(), next = new Map(), sound = new Map();
  const t = v.time;
  const nextT = { R: null, L: null }, mine = v.hands.R === 'you' || v.hands.L === 'you';
  for (const n of v.score.notes) {
    if (n.t > t + v.lookahead) break;
    const c = map.keyOf.get(n), mode = v.hands[n.hand];
    if (!c || mode === 'hide') continue;
    if (n.t <= t && n.t + n.d > t && (mode === 'auto' || n.hit)) sound.set(c, n.hand);
    if (mode !== 'you' || n.hit || n.miss) continue;
    if (v.waitAt != null && Math.abs(n.t - v.waitAt) < 0.05) { now.set(c, n); continue; }
    if (n.t < t - 0.1) continue;
    if (nextT[n.hand] == null) nextT[n.hand] = n.t;
    if (n.t - nextT[n.hand] < 0.05) next.set(c, n);
  }
  const face = light ? { w: '#ffffff', b: '#2a3350', off: '#e3e8f1', wText: '#1a2238', bText: '#eef2ff', offText: '#a3acbf' }
    : { w: '#dfe5f2', b: '#1a2444', off: '#0f1629', wText: '#101830', bText: '#dbe3f8', offText: '#3c4767' };
  const caps = [];
  for (const k of KEYS.values()) {
    const role = ROLE.get(k.code);
    const x = x0 + k.x * u + gap / 2, y = y0 + k.row * h + gap / 2, w = k.w * u - gap, hh = h - gap;
    const p = role ? pitchFor(k.code, placeAt(map, role.hand, t + 0.1)) : null;
    const wanted = now.get(k.code) || next.get(k.code);
    const on = p != null && (v.hands[role.hand] === 'you' || !mine) || !!wanted; // the other hand's keys stay dark
    let fill = !on ? face.off : role.black ? face.b : face.w, text = !on ? face.offText : role.black ? face.bText : face.wText;
    const pr = down.get(k.code), col = role && T.hand[role.hand];
    g.globalAlpha = 1; g.shadowBlur = 0;
    if (pr) { fill = pr === 'hit' ? '#7ef0c0' : pr === 'miss' ? '#ef6b73' : '#c9cfdb'; text = '#101830'; }
    else if (now.has(k.code)) { fill = WAIT; text = '#101830'; g.shadowColor = WAIT; g.shadowBlur = 6 + 14 * (v.pulse ?? 1); }
    else if (sound.has(k.code)) { fill = T.dim[role.hand]; text = light ? '#101830' : '#ffffff'; }
    g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, hh, Math.min(9, u * 0.12)); g.fill();
    g.shadowBlur = 0;
    if (next.has(k.code) && !pr && !now.has(k.code)) { g.strokeStyle = col; g.lineWidth = 3; g.beginPath(); g.roundRect(x + 1.5, y + 1.5, w - 3, hh - 3, Math.min(8, u * 0.11)); g.stroke(); }
    else if (on) { g.fillStyle = col; g.globalAlpha = 0.75; g.fillRect(x + w * 0.2, y + hh - 3, w * 0.6, 2); g.globalAlpha = 1; }
    caps.push({ k, x, y, w, hh, text, on, p: wanted && !pr ? wanted.p : p });
  }
  // space bar
  g.fillStyle = face.off; g.beginPath(); g.roundRect(x0 + 4 * u, y0 + 4 * h + gap / 2, 6 * u, h * 0.45 - gap, 5); g.fill();
  if (v.handGuide) laptopHands(g, W, H, v, T, WAIT);
  // what's printed on the keys stays readable over the hands
  for (const { k, x, y, w, hh, text, on, p } of caps) {
    g.fillStyle = text; g.textBaseline = 'alphabetic';
    const size = Math.min(hh * 0.36, u * 0.34, 26);
    g.textAlign = 'left';
    fit(g, k.label, k.label.length > 1 ? size * 0.5 : size, on ? 700 : 500, w - 8);
    g.fillText(k.label, x + Math.min(8, w * 0.12), y + size + 1);
    if (on && p != null) {
      g.textAlign = 'right'; g.globalAlpha = 0.72;
      fit(g, v.names ? v.names[p % 12] : '', Math.max(9, size * 0.5), 600, w * 0.5);
      g.fillText(v.names ? v.names[p % 12] : '', x + w - Math.min(6, w * 0.1), y + size * 0.62 + 2);
      g.globalAlpha = 1;
    }
  }
  g.textBaseline = 'middle'; g.textAlign = 'center';
  g.fillStyle = light ? '#6d7894' : '#7f8aa8'; g.font = `600 ${Math.max(9, h * 0.19)}px system-ui, sans-serif`;
  g.fillText('space = play / pause', x0 + 7 * u, y0 + 4.23 * h);
  if (v.handGuide || v.fingers) fingerTips(g, v, T, WAIT, now, next);
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
}

// A finger's tip on its key: low on the cap, under the letter
const tip = (lay, hand, f) => {
  const row = (hand === 'R' ? 1 : 3) - (f.b ?? (f.black ? 1 : 0)); // (b eases between the rows)
  return { x: f.x, y: lay.y0 + (row + 0.69) * lay.h };
};
let layer = null;
/** See-through hands over the keys, each finger reaching its key. */
function laptopHands(g, W, H, v, T, WAIT) {
  const { lay, keyH } = v, top = H - keyH, { u, h } = lay, dpr = g.getTransform().a || 1;
  if (!v.handPostures) return;
  layer ||= typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
  const cw = Math.round(W * dpr), ch = Math.round(keyH * dpr);
  for (const hand of ['L', 'R']) {
    const po = v.handPostures[hand];
    if (!po) continue;
    if (layer.width !== cw || layer.height !== ch) { layer.width = cw; layer.height = ch; }
    const c = layer.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, cw, ch);
    c.setTransform(dpr, 0, 0, dpr, 0, -top * dpr);
    const dir = hand === 'R' ? 1 : -1, tips = po.fingers.map((f) => tip(lay, hand, f));
    const baseRow = hand === 'R' ? 1 : 3;
    const ky = lay.y0 + (baseRow + 2.15) * h; // knuckles, a bit over one row below the letter row
    const cx = po.palmX, span = Math.max(3.1 * u, Math.min(4.4 * u, Math.abs(tips[4].x - tips[1].x) * 0.95));
    const knuckle = [2, 3, 4, 5].map((f, i) => ({ x: cx + dir * span * (i / 3 - 0.5) * 0.92, y: ky + [0.02, -0.1, -0.02, 0.18][i] * h }));
    const wrist = { x: cx - dir * u * 0.15, y: ky + 2.6 * h };
    const R = Math.min(u * 0.33, h * 0.44);
    const shape = (grow, style) => {
      c.strokeStyle = c.fillStyle = style; c.lineCap = c.lineJoin = 'round';
      tips.forEach((p, i) => {
        if (!i) { // thumb: from the side of the palm
          const b = { x: cx - dir * span * 0.5, y: ky + 1.25 * h };
          c.lineWidth = 2 * R * 1.12 + grow;
          c.beginPath(); c.moveTo(p.x, p.y); c.quadraticCurveTo(p.x - dir * u * 0.12, p.y + (b.y - p.y) * 0.6, b.x, b.y); c.stroke();
          return;
        }
        const k = knuckle[i - 1];
        c.lineWidth = 2 * R * [0, 1, 1.03, 0.98, 0.84][i] + grow;
        c.beginPath(); c.moveTo(p.x, p.y); c.quadraticCurveTo(p.x + (k.x - p.x) * 0.25, p.y + (k.y - p.y) * 0.55, k.x, k.y); c.stroke();
      });
      c.lineWidth = R * 1.9 + grow;
      c.beginPath(); c.moveTo(knuckle[0].x, knuckle[0].y); for (const k of knuckle) c.lineTo(k.x, k.y);
      c.lineTo(wrist.x + dir * span * 0.34, wrist.y); c.lineTo(wrist.x - dir * span * 0.34, wrist.y);
      c.lineTo(cx - dir * span * 0.48, ky + 1.2 * h); c.closePath(); c.fill(); c.stroke();
    };
    shape(5, T.hand[hand]);
    shape(0, T.white === '#ffffff' ? '#8fa0bf' : '#1d2b52');
    g.save(); g.globalAlpha = po.waiting ? 0.6 : 0.5; g.drawImage(layer, 0, 0, cw, ch, 0, top, W, keyH); g.restore();
  }
}
/** Finger numbers on the keys: where each finger goes now (filled), and where the others rest (faint). */
function fingerTips(g, v, T, WAIT, now, next) {
  const { lay } = v, r = Math.max(8, Math.min(15, lay.h * 0.2, lay.u * 0.2));
  const disc = (x, y, f, fill, text, a) => {
    g.globalAlpha = a; g.fillStyle = fill; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    g.fillStyle = text; g.font = `700 ${Math.round(r * 1.3)}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(f), x, y + 0.5); g.globalAlpha = 1;
  };
  const done = new Set();
  for (const [set, amber] of [[now, true], [next, false]]) for (const [code, n] of set) {
    const f = v.laptop.finger(n);
    if (!f || (!amber && now.has(code))) continue;
    const k = lay.at(code);
    done.add(n.hand + f);
    disc(k.cx, k.y + k.h * 0.69, f, amber ? '#101830' : T.hand[n.hand], amber ? WAIT : T.label, 1);
  }
  if (v.handGuide) for (const hand of ['L', 'R']) for (const f of v.handPostures?.[hand]?.fingers || []) {
    if (done.has(hand + f.f)) continue;
    const p = tip(lay, hand, f);
    disc(p.x, p.y, f.f, T.hand[hand], T.label, 0.4);
  }
}
