// The score page: the whole song as printed sheet music, line under line, to see it all at once and to set out
// the parts you learn it in. It draws the same notation as the scrolling staff (staff.js engrave + drawItems),
// broken into systems of whole bars: 4 to a line (8 on a wide screen) so phrases line up, and a new line at every
// part of the song and every key change. Pure drawing and geometry; the page's buttons live in app.js.
import { spacing, drawItems, drawSig, beatPos, CLEFS, HOME, G, digits, MUSIC_FONT, musicFontReady, keyName } from './staff.js';
import { buildPhrases } from './lyrics.js';

const LEVEL_COL = ['#2ee6c5', '#ffc94d', '#ff7a59']; // easier, harder, hardest (the song map's colours)

const lastAt = (list, b) => { let r = list[0]; for (const x of list) if (x.b <= b + 1e-6) r = x; else break; return r; };

/**
 * Systems for notation `eng` on a page `W` px wide. starts: bar indexes where a part begins (a new line each).
 * opts.hasLyrics: reserve a dedicated lyric lane between the treble and bass staves.
 * Returns { s, systems: [{ i0, i1, bA, bB, y, h, trebleTop, bassTop, lyricY, x0, x1, xn, scale, sig, clefs, first }], height,
 * bars (with a pickup bar first when notes come before bar 1), sp }.
 */
export function pageLayout(eng, W, starts = [], opts = {}) {
  const hasLyrics = !!opts.hasLyrics;
  const s = Math.max(7, Math.min(10.5, W / 115));
  const margin = Math.max(10, s * 1.6);
  const sp = spacing(eng, 3.2);
  const bpb = eng.bpb || 4;
  const bars = eng.bars.map((b, i) => ({ ...b, i }));
  // notes before bar 1: a pickup bar
  const firstItem = Math.min(...['R', 'L'].map((h) => eng.staves[h].find((it) => it.kind === 'chord')?.b ?? Infinity));
  if (bars.length && firstItem < bars[0].b - 1e-6) bars.unshift({ b: Math.floor(firstItem + 1e-6), n: 0, i: -1, pickup: true });
  const barEnd = (k) => (k + 1 < bars.length ? bars[k + 1].b : bars[k].b + bpb);
  const pad = s * 1.3; // room at each bar line
  const nat = (k) => (sp.u(barEnd(k)) - sp.u(bars[k].b)) * s + pad;
  const keys = eng.keys || [{ b: -1e9, key: eng.key }];
  const breakAt = new Set(starts.map((i) => i));
  keys.forEach((k, i) => { if (i) { const j = bars.findIndex((x) => Math.abs(x.b - k.b) < 1e-6); if (j >= 0) breakAt.add(bars[j].i); } });
  const maxSig = Math.max(...keys.map((k) => Math.abs(k.key?.sig || 0)));
  const panel = (first) => s * (1.8 + 3.4) + maxSig * 1.05 * s + (first ? s * 2.8 : s * 0.9);
  const avail = W - 2 * margin;
  const widths = bars.filter((b) => !b.pickup).map((_, k) => nat(k + (bars[0]?.pickup ? 1 : 0))).sort((a, b) => a - b);
  const typ = widths[Math.floor(widths.length * 0.6)] || s * 4 * bpb;
  let per = Math.max(1, Math.floor((avail - panel(false)) / typ));
  per = per >= 8 ? 8 : per >= 4 ? 4 : per;
  const scaleFull = (avail - panel(false)) / (per * typ);
  const systems = [];
  let y = s * 1.5;
  for (let k = 0; k < bars.length;) {
    const k0 = k, first = !systems.length;
    let w = 0;
    const extra = bars[k0].pickup ? 1 : 0; // a pickup comes on top of the line's bars
    do { w += nat(k); k++; } while (k < bars.length && k - k0 < per + extra && !breakAt.has(bars[k].i));
    const full = k - k0 >= per + extra;
    const room = avail - panel(first);
    let scale = full ? room / w : Math.min(room / w, Math.max(1, scaleFull));
    if (scale * w > room) scale = room / w;
    const bA = bars[k0].b, bB = barEnd(k - 1);
    // vertical room: whatever the notes need above the treble staff and below the bass staff
    let up = 4, down = 4; // in staff spaces
    for (const [staff, dir] of [['R', 1], ['L', -1]]) {
      for (const it of eng.staves[staff]) {
        if (it.b < bA - 1e-6 || it.kind !== 'chord') continue;
        if (it.b >= bB - 1e-6) break;
        const C = CLEFS[it.clef || HOME[staff]];
        if (dir > 0) up = Math.max(up, (it.heads[it.heads.length - 1].step - C.top) / 2 + 3.6);
        else down = Math.max(down, (C.bottom - it.heads[0].step) / 2 + 3.6);
      }
    }
    const tag = s * 2.6; // a part's name tag above the line
    const trebleTop = y + tag + Math.min(up, 9) * s;
    const interGap = hasLyrics ? s * 8.4 : s * 6.5;
    const bassTop = trebleTop + 4 * s + interGap;
    const lyricY = hasLyrics ? trebleTop + 4 * s + s * 4.6 : null;
    const h = bassTop + 4 * s + Math.min(down, 9) * s - y;
    const x0 = margin, xn = margin + panel(first);
    const sig = lastAt(keys, bA + 1e-6).key?.sig || 0;
    const clefs = {};
    for (const st of ['R', 'L']) clefs[st] = lastAt((eng.clefs || {})[st] || [{ b: -1e9, clef: HOME[st] }], bA + 1e-6)?.clef || HOME[st];
    systems.push({ k0, k1: k, bA, bB, y, h, trebleTop, bassTop, lyricY, x0, xn, x1: xn + w * scale, scale, sig, clefs, first, key: lastAt(keys, bA + 1e-6).key });
    y += h + s * 1.2;
  }
  return { s, systems, height: y + s * 2, bars, sp, pad, W };
}

/** x of beat b in a system (bar k holds it): bar-line room per bar, then beats spaced as on the staff. */
function xIn(P, sys, b) {
  const { bars, sp, pad, s } = P;
  let k = sys.k0;
  while (k + 1 < sys.k1 && bars[k + 1].b <= b + 1e-6) k++;
  const j = k - sys.k0;
  return sys.xn + (j * pad + pad * 0.7 + (sp.u(Math.min(b, sys.bB)) - sp.u(sys.bA)) * s) * sys.scale;
}
/** x of the bar line before bar k. */
function barLineX(P, sys, k) {
  const { bars, sp, pad, s } = P;
  const j = k - sys.k0;
  return sys.xn + (j * pad + (sp.u(bars[k].b) - sp.u(sys.bA)) * s) * sys.scale;
}

/** The bar (index into P.bars) and system at page point (x, y), or null. */
export function pageHit(P, x, y) {
  const sys = P.systems.find((q) => y >= q.y && y < q.y + q.h);
  if (!sys || x < sys.x0 || x > sys.x1 + P.s) return null;
  let k = sys.k0;
  while (k + 1 < sys.k1 && barLineX(P, sys, k + 1) <= x) k++;
  return { k, sys };
}

/** The y range of bar k's system (for scrolling it into view). */
export function barSystem(P, k) { return P.systems.find((q) => k >= q.k0 && k < q.k1) || null; }

/** Flatten timed lyrics into beat-positioned words for grand-staff engraving. */
export function pageLyricWords(lyrics, beats = []) {
  if (!lyrics?.length) return [];
  const phrases = buildPhrases(lyrics);
  const out = [];
  for (const ph of phrases) {
    for (const w of ph.words) {
      const text = w.text.trim();
      if (!text) continue;
      out.push({ b: beatPos(beats, w.t), t: w.t, end: w.end, text, unsure: w.unsure });
    }
  }
  return out;
}

/**
 * Draw the part of the page between scroll and scroll + H.
 * v = { eng, theme, time (or null), parts: [{ k (bar index into P.bars), name, order, level, done }],
 *   sel: { k0, k1 } bars to highlight, title, meterLabel, labels, fingers, lyrics }
 */
export function drawPage(g, W, H, scroll, P, v) {
  const T = v.theme, s = P.s, eng = v.eng;
  g.fillStyle = T.bg; g.fillRect(0, 0, W, H);
  if (!musicFontReady()) {
    g.fillStyle = T.num; g.font = '14px system-ui, sans-serif'; g.textAlign = 'center';
    g.fillText('Loading sheet music…', W / 2, H / 2); g.textAlign = 'left';
    return;
  }
  const mf = (k = 1) => `${Math.round(4 * s * k)}px ${MUSIC_FONT}`;
  const lw = Math.max(1, s * 0.11);
  const partAt = new Map((v.parts || []).map((p) => [p.k, p]));
  const now = v.time != null ? beatPos(v.score.beats || [], v.time) : null;
  const lyricWords = v.lyrics?.length ? pageLyricWords(v.lyrics, v.score.beats || []) : null;
  for (const sys of P.systems) {
    if (sys.y + sys.h < scroll || sys.y > scroll + H) continue;
    g.save(); g.translate(0, -scroll);
    const L = { trebleTop: sys.trebleTop, bassTop: sys.bassTop };
    const topY = sys.trebleTop, botY = sys.bassTop + 4 * s;
    const yIn = (staff, clef) => (_, step) => (staff === 'R' ? L.trebleTop : L.bassTop) + (CLEFS[clef].top - step) * s / 2;
    const xOf = (b) => xIn(P, sys, b);

    // the bars you picked, and the bar you're in
    if (v.sel) {
      const a = Math.max(v.sel.k0, sys.k0), z = Math.min(v.sel.k1, sys.k1);
      if (z > a) {
        const xa = a === sys.k0 ? sys.xn - s * 0.4 : barLineX(P, sys, a), xb = z === sys.k1 ? sys.x1 : barLineX(P, sys, z);
        g.fillStyle = T.selBand || 'rgba(160,140,255,0.16)';
        g.fillRect(xa, topY - s * 1.5, xb - xa, botY - topY + s * 3);
      }
    }
    if (now != null && now >= sys.bA - 1e-6 && now < sys.bB) {
      g.fillStyle = T.hitLine; g.globalAlpha = 0.85;
      const x = xOf(now);
      g.fillRect(x - 1.5, topY - s * 1.5, 3, botY - topY + s * 3);
      g.globalAlpha = 1;
    }

    // a part starts on this line: its learning number and name, in its difficulty colour
    const part = partAt.get(P.bars[sys.k0].i) || (sys.k0 === 0 && P.bars[0].pickup ? partAt.get(0) : null);
    if (part) {
      const col = LEVEL_COL[part.level] || LEVEL_COL[0];
      g.font = `700 ${Math.round(s * 1.25)}px system-ui, sans-serif`;
      const label = `${part.name}` + (part.done ? '  ✓' : '');
      const tw = g.measureText(label).width;
      const x = sys.x0, y = sys.y + s * 0.2, h = s * 2.1, num = s * 2.1;
      g.fillStyle = col; g.globalAlpha = part.selected ? 0.35 : 0.16;
      g.beginPath(); g.roundRect(x, y, num + tw + s * 1.6, h, h / 2); g.fill();
      g.globalAlpha = 1;
      if (part.selected) { g.strokeStyle = col; g.lineWidth = 2; g.stroke(); }
      g.fillStyle = col;
      g.beginPath(); g.arc(x + h / 2, y + h / 2, h / 2 - 2, 0, 7); g.fill();
      g.fillStyle = T.bg; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `800 ${Math.round(s * 1.1)}px system-ui, sans-serif`;
      g.fillText(String(part.order), x + h / 2, y + h / 2 + 0.5);
      g.textAlign = 'left'; g.fillStyle = T.ink;
      g.font = `700 ${Math.round(s * 1.25)}px system-ui, sans-serif`;
      g.fillText(label, x + num + s * 0.5, y + h / 2 + 0.5);
      g.textBaseline = 'alphabetic';
      part.box = { x, y, w: num + tw + s * 1.6, h };
    }

    // staves, system bracket and brace
    g.fillStyle = T.staff;
    for (const top of [sys.trebleTop, sys.bassTop]) for (let i = 0; i < 5; i++) g.fillRect(sys.x0 + s * 1.4, top + i * s - lw / 2, sys.x1 - sys.x0 - s * 1.4, lw);
    g.fillRect(sys.x0 + s * 1.4, topY, Math.max(1.5, s * 0.16), botY - topY);
    g.fillStyle = T.ink;
    const braceH = botY - topY;
    g.save(); g.translate(sys.x0 + s * 0.15, botY); g.scale(1.5, braceH / (4 * s)); g.font = mf(); g.fillText(G.brace, 0, 0); g.restore();
    g.font = mf();
    const clefX = sys.x0 + s * 2.1;
    for (const staff of ['R', 'L']) {
      const clef = sys.clefs[staff];
      g.fillText(clef === 'G' ? G.gClef : G.fClef, clefX, yIn(staff, clef)(staff, clef === 'G' ? 32 : 24));
      if (sys.sig) drawSig(g, sys.sig, clefX + s * 3.2, yIn(staff, clef), s, clef, false);
    }
    if (sys.first) {
      const tx = clefX + s * 3.4 + Math.abs(sys.sig) * 1.05 * s;
      for (const top of [sys.trebleTop, sys.bassTop]) { g.fillText(digits(eng.bpb), tx, top + s); g.fillText(digits(4), tx, top + 3 * s); }
    }

    // bar lines, the bar number at the start of the line, the last bar line doubled
    g.fillStyle = T.staff;
    const blw = Math.max(1, s * 0.13);
    for (let k = sys.k0 + 1; k < sys.k1; k++) g.fillRect(barLineX(P, sys, k), topY, blw, botY - topY);
    const last = sys.k1 >= P.bars.length;
    g.fillStyle = last ? T.ink : T.staff;
    g.fillRect(sys.x1 - blw, topY, blw, botY - topY);
    if (last) { g.fillRect(sys.x1 - s * 0.9, topY, blw, botY - topY); g.fillRect(sys.x1 - s * 0.5, topY, s * 0.5, botY - topY); }
    g.fillStyle = T.num;
    g.font = `600 ${Math.round(Math.max(10, s * 0.95))}px system-ui, sans-serif`;
    const n0 = P.bars[sys.k0].n;
    if (n0) g.fillText(String(n0), sys.x0 + s * 1.2, topY - s * 0.9);

    // a clef change inside the line: a small clef before its bar line
    g.font = mf(0.72); g.fillStyle = T.ink;
    for (const staff of ['R', 'L']) for (const c of ((eng.clefs || {})[staff] || []).slice(1)) {
      if (c.b <= sys.bA + 1e-6 || c.b >= sys.bB) continue;
      const k = P.bars.findIndex((x) => Math.abs(x.b - c.b) < 1e-6);
      if (k < 0) continue;
      g.fillText(c.clef === 'G' ? G.gClef : G.fClef, barLineX(P, sys, k) - s * 2.3, yIn(staff, c.clef)(staff, c.clef === 'G' ? 32 : 24));
    }

    // chord names over the treble staff
    if (v.score.chords) {
      g.font = `700 ${Math.round(Math.max(11, s * 1.1))}px system-ui, sans-serif`;
      g.fillStyle = T.chord;
      let lastX = -1e9;
      for (const c of v.score.chords) {
        const b = beatPos(v.score.beats || [], c.t);
        if (b < sys.bA - 1e-6 || b >= sys.bB) continue;
        const x = xOf(b), label = c.label || c.name;
        if (x - lastX < g.measureText(label).width + 6) continue;
        lastX = x;
        g.fillText(label, x - s * 0.3, Math.min(topY - s * 2.2, sys.y + s * 4.2));
      }
    }

    // the notes
    drawItems(g, { theme: T, hands: { R: 'you', L: 'you' }, time: v.time, labels: v.labels, fingers: v.fingers, srcColors: v.srcColors, exact: true },
      eng, L, s, mf, xOf, yIn, sys.bA, sys.bB);

    // lyrics between the treble and bass staves (drawn after notes with a subtle backing so words stay crisp)
    if (lyricWords?.length) {
      const ly = sys.lyricY ?? (sys.trebleTop + 4 * s + s * 3.8);
      const fs = Math.round(Math.max(11, s * 1.25));
      const regFont = `500 ${fs}px system-ui, sans-serif`;
      const curFont = `700 ${fs}px system-ui, sans-serif`;
      g.textBaseline = 'middle';
      g.textAlign = 'left';
      let lastX = sys.xn - s * 0.6;
      const maxX = sys.x1 + s * 1.4;
      for (const w of lyricWords) {
        if (w.b < sys.bA - 1e-6) continue;
        if (w.b >= sys.bB - 1e-6) break;
        const active = v.time != null && v.time >= w.t - 0.06 && v.time < w.end + 0.08;
        g.font = active ? curFont : regFont;
        const tw = g.measureText(w.text).width;
        const x = Math.max(xOf(w.b) - s * 0.25, lastX + 4);
        if (x > maxX) continue;
        // Subtle background mask keeps text readable even if a ledger line or stem crosses the lane
        g.fillStyle = T.bg;
        g.globalAlpha = 0.82;
        g.fillRect(x - 2, ly - fs * 0.62, tw + 4, fs * 1.24);
        g.fillStyle = active ? T.hitLine : T.ink;
        g.globalAlpha = active ? 1 : (w.unsure ? 0.55 : (v.time != null && w.end <= v.time ? 0.72 : 0.92));
        g.fillText(w.text, x, ly);
        lastX = x + tw;
      }
      g.globalAlpha = 1;
      g.textBaseline = 'alphabetic';
    }
    g.restore();
  }
}

/** "3/4", or "3/4 (found)" etc.: what the page's Time menu shows. */
export const meterName = (bpb) => `${bpb}/4`;
export { keyName };
