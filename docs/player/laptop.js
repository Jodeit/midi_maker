// Laptop keys: play a song on a computer keyboard with the fingers you'd use on a piano, without leaving the
// position you type in.
//
// Fingers rest where a typist's do: left hand on A S D F, right hand on J K L ;, both thumbs on the space bar. Each
// finger has its own key and keeps it. A note is played by the finger that plays it on a piano (learn.js works those
// out), so what your hands learn here carries over. A black key is the same finger, one row up, as on a piano.
// A piano hand travels; here the hand stays and the piano moves under it, so nothing is a stretch and the hands never
// meet. Where each hand is on a real piano shows on the small piano above the keys.
// No DOM here (drawing takes a canvas context), so it can be tested on its own.
import { isBlack } from './score.js';

// The part of a US keyboard that's drawn: code, what's printed on it, width in key units. Row 0 = the Q row.
const ROWS = [
  [['Tab', 'tab', 1.5], ['KeyQ', 'Q'], ['KeyW', 'W'], ['KeyE', 'E'], ['KeyR', 'R'], ['KeyT', 'T'], ['KeyY', 'Y'], ['KeyU', 'U'], ['KeyI', 'I'],
    ['KeyO', 'O'], ['KeyP', 'P'], ['BracketLeft', '['], ['BracketRight', ']'], ['Backslash', '\\', 1.5]],
  [['CapsLock', 'caps', 1.75], ['KeyA', 'A'], ['KeyS', 'S'], ['KeyD', 'D'], ['KeyF', 'F'], ['KeyG', 'G'], ['KeyH', 'H'], ['KeyJ', 'J'], ['KeyK', 'K'],
    ['KeyL', 'L'], ['Semicolon', ';'], ['Quote', "'"], ['Enter', 'return: play / pause', 2.25]],
  [['ShiftLeft', 'shift', 2.25], ['KeyZ', 'Z'], ['KeyX', 'X'], ['KeyC', 'C'], ['KeyV', 'V'], ['KeyB', 'B'], ['KeyN', 'N'], ['KeyM', 'M'],
    ['Comma', ','], ['Period', '.'], ['Slash', '/'], ['ShiftRight', 'shift', 2.75]],
  [['Fn', '', 1], ['ControlLeft', '', 1], ['AltLeft', '', 1], ['MetaLeft', '', 1.25], ['Space', 'space', 5], ['MetaRight', '', 1.25], ['AltRight', '', 1], ['Arrows', '', 3.5]],
];
export const UNITS = 15; // the keyboard's width in key units
export const KEYS = new Map(); // code -> { code, label, row, x, w, cx }
ROWS.forEach((list, row) => {
  let x = 0;
  for (const [code, label, w = 1] of list) { KEYS.set(code, { code, label, row, x, w, cx: x + w / 2 }); x += w; }
});

/** Each finger's keys: FINGERS[hand][finger] = [white, black]. Both thumbs share the space bar, whatever the note. */
export const FINGERS = {
  R: [null, ['Space', 'Space'], ['KeyJ', 'KeyU'], ['KeyK', 'KeyI'], ['KeyL', 'KeyO'], ['Semicolon', 'KeyP']],
  L: [null, ['Space', 'Space'], ['KeyF', 'KeyR'], ['KeyD', 'KeyE'], ['KeyS', 'KeyW'], ['KeyA', 'KeyQ']],
};
// Where each thumb comes down on the space bar, in key units: under G and H, between the two index fingers
const THUMB = { L: 6.25, R: 7.25 };
/** code -> [{ hand, f, black }] (the space bar has both thumbs; V and N are the left and right thumb on their own) */
export const ROLE = new Map([['Space', [{ hand: 'R', f: 1 }, { hand: 'L', f: 1 }]], ['KeyV', [{ hand: 'L', f: 1 }]], ['KeyN', [{ hand: 'R', f: 1 }]]]);
for (const hand of ['R', 'L']) for (let f = 2; f <= 5; f++) FINGERS[hand][f].forEach((c, i) => ROLE.set(c, [{ hand, f, black: !!i }]));

const DEG = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6], PC = [0, 2, 4, 5, 7, 9, 11];
const step = (p) => Math.floor(p / 12) * 7 + DEG[p % 12]; // white keys counted from C-1 (a black key: the one below it)
const whitePitch = (w) => Math.floor(w / 7) * 12 + PC[((w % 7) + 7) % 7];

/**
 * Give every note its finger and key. Returns { slot: Map(note -> { hand, f, black }), keyOf: Map(note -> code),
 * rest: { R: [{ t, w }], L } } where w is the white key (step number) under the thumb of the relaxed hand from t on.
 */
export function mapSong(notes) {
  const out = { slot: new Map(), keyOf: new Map(), rest: { R: [], L: [] } };
  for (const hand of ['R', 'L']) {
    const mine = notes.filter((n) => n.hand === hand).sort((a, b) => a.t - b.t || a.p - b.p), ok = (n) => n.f >= 1 && n.f <= 5;
    for (let i = 0; i < mine.length;) {
      let j = i + 1;
      while (j < mine.length && mine[j].t - mine[i].t < 0.05) j++;
      const ch = mine.slice(i, j).sort((a, b) => a.p - b.p), used = new Map(), fingered = ch.filter(ok);
      ch.forEach((n, k) => {
        // more notes than fingers (nobody's hand could play it): the extra ones go with the nearest note's finger
        let f = ok(n) ? n.f : 0;
        if (!f && fingered.length) f = fingered.reduce((a, b) => (Math.abs(b.p - n.p) < Math.abs(a.p - n.p) ? b : a)).f;
        if (!f) f = 1 + Math.round((ch.length > 1 ? k / (ch.length - 1) : 0.5) * 4);
        if (!ok(n) && !fingered.length && hand === 'L') f = 6 - f;
        if (!used.has(f)) used.set(f, isBlack((fingered.find((x) => x.f === f) || n).p)); // one finger, one key
        const black = used.get(f);
        out.slot.set(n, { hand, f, black });
        out.keyOf.set(n, FINGERS[hand][f][+black]);
      });
      // the relaxed hand here: the thumb a white key further for each finger
      const th = ch.map((n) => step(n.p) - (hand === 'R' ? 1 : -1) * (out.slot.get(n).f - 1)).sort((a, b) => a - b);
      out.rest[hand].push({ t: ch[0].t, w: th[th.length >> 1] });
      i = j;
    }
    if (!out.rest[hand].length) out.rest[hand].push({ t: 0, w: step(hand === 'R' ? 60 : 55) });
  }
  return out;
}

/** What a finger would play where its hand is now: the white key under it, or the black one beside that. */
export function restPitch(map, { hand, f, black }, t) {
  const r = map.rest[hand];
  let lo = 0, hi = r.length; // the next place the hand goes, else the last
  while (lo < hi) { const m = (lo + hi) >> 1; if (r[m].t < t - 0.15) lo = m + 1; else hi = m; }
  const p = whitePitch(r[Math.min(lo, r.length - 1)].w + (hand === 'R' ? 1 : -1) * (f - 1));
  return !black ? p : isBlack(p + 1) ? p + 1 : p - 1; // (every white key has a black one on at least one side)
}

/**
 * The pitches a key press means now: the notes of yours that finger has to play (due now or about to be), else what
 * lies under the finger. Returns [{ p, v }]; empty for a key no finger uses.
 */
export function pressPitches(map, code, engine) {
  const roles = ROLE.get(code);
  if (!roles) return [];
  const sp = engine.speed, t = engine.waiting ? engine.waitAt : engine.time;
  const before = 0.35 * sp, after = (engine.wait ? engine.early : 0.35) * sp;
  let best = null, all = [];
  for (const n of engine.score.notes) {
    if (n.t > t + after) break;
    if (n.t < t - before || n.hit || n.miss || !engine.mine(n)) continue;
    const s = map.slot.get(n);
    if (!s || !roles.some((r) => r.hand === s.hand && r.f === s.f && (s.f === 1 || r.black === s.black))) continue;
    if (!best || (!engine.wait && Math.abs(n.t - t) < Math.abs(best.t - t) - 0.05)) { best = n; all = [n]; }
    else if (Math.abs(n.t - best.t) < 0.05 && !all.some((x) => x.p === n.p)) all.push(n); // both thumbs at once, or notes sharing a finger
  }
  if (all.length) return all.map((n) => ({ p: n.p, v: Math.max(0.35, n.v ?? 0.7) }));
  const role = roles.find((r) => engine.hands[r.hand] === 'you') || roles[0];
  const p = restPitch(map, role, t);
  return p < 21 || p > 108 ? [] : [{ p, v: 0.7 }];
}

// ---------- drawing ----------
/** Where things go in the bottom keyH px of a W × H canvas: a small piano, then the keyboard, then room for the palms. */
export function laptopLayout(W, H, keyH) {
  const ph = Math.round(Math.max(34, Math.min(58, keyH * 0.15))), y = ph + 12;
  const h = (keyH - y) / 4.35;
  const u = Math.min((W - 16) / UNITS, h * 1.35);
  return { mode: 'laptop', u, h, ph, x0: (W - u * UNITS) / 2, y0: H - keyH + y, top: y, ww: u, keys: new Map(), lo: 0, hi: 127 };
}
/** The middle of a finger's key, in key units across. */
const across = ({ hand, f, black }) => (f === 1 ? THUMB[hand] : KEYS.get(FINGERS[hand][f][+!!black]).cx);
/** The falling-note column of a note: over its finger's key, narrower for a black key. */
export function column(lay, map, n) {
  const s = map.slot.get(n);
  if (!s) return null;
  const black = isBlack(n.p), w = lay.u * (black ? 0.66 : 0.88);
  return { x: lay.x0 + across(s) * lay.u - w / 2, w, black };
}
/** The playable key at a point, or null. */
export function codeAt(lay, x, y) {
  const row = Math.floor((y - lay.y0) / lay.h), u = (x - lay.x0) / lay.u;
  for (const k of KEYS.values()) if (k.row === row && u >= k.x && u < k.x + k.w) return ROLE.has(k.code) ? k.code : null;
  return null;
}
/** Your notes the song wants now, and the next ones of each hand: two Maps 'R3' -> note. */
function wanted(v) {
  const now = new Map(), next = new Map(), nextT = { R: null, L: null };
  for (const n of v.score.notes) {
    if (n.t > v.time + v.lookahead) break;
    const s = v.laptop.map.slot.get(n);
    if (!s || v.hands[n.hand] !== 'you' || n.hit || n.miss) continue;
    if (v.waitAt != null && Math.abs(n.t - v.waitAt) < 0.05) { now.set(s.hand + s.f, n); continue; }
    if (n.t < v.time - 0.1) continue;
    nextT[n.hand] ??= n.t;
    if (n.t - nextT[n.hand] < 0.05) next.set(s.hand + s.f, n);
  }
  return { now, next };
}
/** The hands in typing position, a finger up a row where its note is a black key. hands: which to show. */
export function laptopHandsAt(lay, v, hands) {
  const { now, next } = wanted({ ...v, hands: Object.fromEntries(['R', 'L'].map((h) => [h, hands.includes(h) ? 'you' : 'hide'])) }), out = { R: null, L: null };
  for (const hand of hands) {
    const fingers = [1, 2, 3, 4, 5].map((f) => {
      const n = now.get(hand + f) || next.get(hand + f), black = !!n && f > 1 && v.laptop.map.slot.get(n).black;
      return { f, x: lay.x0 + across({ hand, f, black }) * lay.u, black, p: n?.p ?? null, active: !!n, waiting: now.has(hand + f) };
    });
    out[hand] = { hand, fingers, palmX: lay.x0 + (hand === 'R' ? 9.45 : 4.05) * lay.u, waiting: fingers.some((f) => f.waiting) };
  }
  return out;
}

const fit = (g, text, size, weight, max) => {
  g.font = `${weight} ${size}px system-ui, sans-serif`;
  const w = g.measureText(text).width;
  if (w > max) g.font = `${weight} ${Math.max(8, size * max / w)}px system-ui, sans-serif`;
};

/** The small piano over the laptop's keys: where these notes are on a real one, with the finger on each. */
function drawPiano(g, W, top, h, v, T, WAIT, now, next) {
  const lo = Math.max(21, Math.floor((Math.min(v.score.lo ?? 48, 55) - 1) / 12) * 12), hi = Math.min(108, Math.ceil(((v.score.hi ?? 72) + 2) / 12) * 12);
  const base = step(lo), n = step(hi) - base + 1, x0 = v.lay.x0 + 1, w = (v.lay.u * UNITS - 2) / n;
  const at = (p) => (isBlack(p) ? { x: x0 + (step(p) - base + 0.68) * w, w: w * 0.64, h: h * 0.6, b: true } : { x: x0 + (step(p) - base) * w, w, h, b: false });
  const mark = new Map();
  for (const [p, a] of v.active) mark.set(p, [T.dim[a.hand || a]]);
  for (const [set, c] of [[next, null], [now, WAIT]]) for (const m of set.values()) mark.set(m.p, [c || T.hand[m.hand], v.laptop.map.slot.get(m).f]);
  for (const b of [false, true]) for (let p = lo; p <= hi; p++) {
    if (isBlack(p) !== b) continue;
    const k = at(p), m = mark.get(p);
    g.fillStyle = m ? m[0] : b ? T.black : T.white;
    g.beginPath(); g.roundRect(k.x + (b ? 0 : 0.5), top, k.w - (b ? 0 : 1), k.h, [0, 0, 3, 3]); g.fill();
    if (b && T.black !== '#1a2238') { g.strokeStyle = '#3a4a75'; g.lineWidth = 1; g.stroke(); }
    if (!b && p % 12 === 0 && !m) { g.fillStyle = T.keyName; g.font = `600 ${Math.min(10, w * 0.5)}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillText('C' + (p / 12 - 1), k.x + w / 2, top + h - 4); }
  }
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const [p, [, f]] of mark) {
    if (!f || p < lo || p > hi) continue;
    const k = at(p);
    g.fillStyle = '#101830'; g.font = `800 ${Math.max(9, Math.min(14, k.w * 0.75))}px system-ui, sans-serif`;
    g.fillText(String(f), k.x + k.w / 2, top + k.h - Math.min(10, k.h * 0.3));
  }
  g.textBaseline = 'alphabetic';
}

/**
 * The laptop keyboard with the hands over it. v: draw()'s view plus laptop: { map, down: Map(code -> { r }) }.
 */
export function drawLaptop(g, W, H, v, T, WAIT) {
  // (sheet music above: the canvas is shifted, so the keyboard starts at this H, not the layout's)
  const lay = { ...v.lay, y0: H - v.keyH + v.lay.top }; v = { ...v, lay };
  const light = T.white === '#ffffff', { map, down } = v.laptop, { u, h, x0, y0 } = lay, gap = Math.max(2, u * 0.045);
  g.fillStyle = light ? '#cfd6e4' : '#070b17';
  g.fillRect(0, H - v.keyH, W, v.keyH);
  const { now, next } = wanted(v), t = v.time, mine = v.hands.R === 'you' || v.hands.L === 'you';
  drawPiano(g, W, H - v.keyH + 4, lay.ph, v, T, WAIT, now, next);
  const sound = new Map(); // keys of the notes the computer plays (just listening)
  if (!mine) for (const n of v.score.notes) { if (n.t > t) break; if (n.t + n.d > t && map.keyOf.has(n)) sound.set(map.keyOf.get(n), n.hand); }
  const face = light ? { w: '#ffffff', b: '#2a3350', off: '#dfe4ee', wText: '#1a2238', bText: '#eef2ff', offText: '#b2bacb' }
    : { w: '#dfe5f2', b: '#1a2444', off: '#0f1629', wText: '#101830', bText: '#dbe3f8', offText: '#33405f' };
  const caps = [];
  for (const k of KEYS.values()) {
    const roles = (ROLE.get(k.code) || []).filter((r) => !mine || v.hands[r.hand] === 'you');
    const on = roles.length > 0 && k.code !== 'KeyV' && k.code !== 'KeyN';
    const x = x0 + k.x * u + gap / 2, y = y0 + k.row * h + gap / 2, w = k.w * u - gap, hh = h - gap;
    const find = (set) => { for (const r of on ? roles : []) { const n = set.get(r.hand + r.f); if (n && (r.f === 1 || map.slot.get(n).black === r.black)) return n; } return null; };
    const nn = find(now), nx = find(next), pr = down.get(k.code)?.r;
    let fill = !on ? face.off : roles[0].black ? face.b : face.w, text = !on ? face.offText : roles[0].black ? face.bText : face.wText;
    if (pr) { fill = pr === 'hit' ? '#7ef0c0' : pr === 'miss' ? '#ef6b73' : '#c9cfdb'; text = '#101830'; }
    else if (nn) { fill = WAIT; text = '#101830'; g.shadowColor = WAIT; g.shadowBlur = 6 + 14 * (v.pulse ?? 1); }
    else if (sound.has(k.code)) { fill = T.dim[sound.get(k.code)]; text = light ? '#101830' : '#ffffff'; }
    g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, hh, Math.min(9, u * 0.12)); g.fill();
    g.shadowBlur = 0;
    if (nx && !pr && !nn) { g.strokeStyle = T.hand[nx.hand]; g.lineWidth = 3; g.beginPath(); g.roundRect(x + 1.5, y + 1.5, w - 3, hh - 3, Math.min(8, u * 0.11)); g.stroke(); }
    if (k.code === 'KeyF' || k.code === 'KeyJ') { g.fillStyle = text; g.globalAlpha = 0.5; g.fillRect(x + w * 0.36, y + hh - 5, w * 0.28, 2); g.globalAlpha = 1; } // the bumps you find by feel
    // the note it plays: what the finger has to play next, else what's under it
    const p = k.code === 'Space' ? null : on ? (nn || nx)?.p ?? restPitch(map, roles[0], t) : null;
    caps.push({ k, x, y, w, hh, text, on, p });
  }
  if (v.handGuide) laptopHands(g, W, H, v, T);
  // what's printed on the keys stays readable over the hands
  for (const { k, x, y, w, hh, text, on, p } of caps) {
    g.fillStyle = text; g.textBaseline = 'alphabetic';
    const size = Math.min(hh * 0.36, u * 0.34, 26);
    g.textAlign = 'left';
    fit(g, k.label, k.label.length > 1 ? size * 0.55 : size, on ? 700 : 500, w - 8);
    g.fillText(k.label, x + Math.min(8, w * 0.12), y + size + 1);
    if (on && p != null && v.names) {
      g.textAlign = 'right'; g.globalAlpha = 0.72;
      fit(g, v.names[p % 12], Math.max(9, size * 0.5), 600, w * 0.5);
      g.fillText(v.names[p % 12], x + w - Math.min(6, w * 0.1), y + size * 0.62 + 2);
      g.globalAlpha = 1;
    }
  }
  if (v.handGuide || v.fingers) fingerTips(g, v, T, WAIT, now, next);
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
}

// A finger's tip on its key: low on the cap, under the letter; thumbs on the space bar
const tip = (lay, { f, x, b, black }) => ({ x, y: lay.y0 + (f === 1 ? 3.5 : 1.68 - (b ?? +!!black)) * lay.h }); // (b eases between the rows)
let layer = null;
/** See-through hands over the keys: fingers curled on the home row, palms below, thumbs on the space bar. */
function laptopHands(g, W, H, v, T) {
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
    const dir = hand === 'R' ? 1 : -1, tips = po.fingers.map((f) => tip(lay, f));
    const ky = lay.y0 + 3.45 * h, cx = po.palmX, span = 3.3 * u, R = Math.min(u * 0.32, h * 0.42);
    const knuckle = [0, 1, 2, 3].map((i) => ({ x: cx + dir * span * (i / 3 - 0.5) * 0.9, y: ky + [0.05, -0.1, 0, 0.22][i] * h }));
    const shape = (grow, style) => {
      c.strokeStyle = c.fillStyle = style; c.lineCap = c.lineJoin = 'round';
      tips.forEach((p, i) => {
        const k = i ? knuckle[i - 1] : { x: cx - dir * span * 0.34, y: ky + 1.3 * h }; // the thumb comes in from the side of the palm
        c.lineWidth = 2 * R * [1.1, 1, 1.03, 0.98, 0.84][i] + grow;
        c.beginPath(); c.moveTo(p.x, p.y); c.quadraticCurveTo(p.x + (k.x - p.x) * 0.25, p.y + (k.y - p.y) * 0.55, k.x, k.y); c.stroke();
      });
      c.lineWidth = R * 1.9 + grow;
      c.beginPath(); c.moveTo(knuckle[0].x, knuckle[0].y); for (const k of knuckle) c.lineTo(k.x, k.y);
      c.lineTo(cx + dir * span * 0.42, H + 2 * h); c.lineTo(cx - dir * span * 0.36, H + 2 * h); c.closePath(); c.fill(); c.stroke();
    };
    shape(5, T.hand[hand]);
    shape(0, T.white === '#ffffff' ? '#8fa0bf' : '#1d2b52');
    g.save(); g.globalAlpha = po.waiting ? 0.6 : 0.5; g.drawImage(layer, 0, 0, cw, ch, 0, top, W, keyH); g.restore();
  }
}
/** Finger numbers on the keys: the fingers that play now or next (filled), the resting ones faint. */
function fingerTips(g, v, T, WAIT, now, next) {
  const { lay } = v, r = Math.max(8, Math.min(15, lay.h * 0.2, lay.u * 0.2));
  for (const hand of ['L', 'R']) for (let f = 1; f <= 5; f++) {
    const id = hand + f, n = now.get(id) || next.get(id), po = v.handPostures?.[hand]?.fingers[f - 1];
    if (!n && !po) continue;
    const s = n && v.laptop.map.slot.get(n), amber = now.has(id);
    const { x, y } = tip(lay, n ? { f, x: lay.x0 + across(s) * lay.u, black: s.black } : po);
    g.globalAlpha = n ? 1 : 0.4; g.fillStyle = amber ? '#101830' : T.hand[hand]; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    g.fillStyle = amber ? WAIT : T.label; g.font = `700 ${Math.round(r * 1.3)}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(f), x, y + 0.5); g.globalAlpha = 1;
  }
}
