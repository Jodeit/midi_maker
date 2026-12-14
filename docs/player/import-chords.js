// Chord sheets -> a two-hand piano part.
// Reads ChordPro ("[G]Lyrics with [D]chords", {title: ...}) and plain chords-over-lyrics text
// (what you get when you copy a chord sheet from most sites), then voices each chord for piano:
// left hand plays the bass (root, or the slash bass), right hand plays the chord near middle C,
// moving to the nearest inversion so it doesn't jump around.
import { buildScore, gridFromTempo } from './score.js';
import { compPattern } from './comp.js';

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NOTE_RE = '([A-G])([#♯b♭]?)';
const CHORD_RE = new RegExp('^' + NOTE_RE + '([^/\\s]*)(?:/' + NOTE_RE + ')?$');

const pc = (letter, acc) => (PC[letter] + (acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : 0) + 12) % 12;

/**
 * Chord symbol -> { root, bass, tones } where tones are semitones above the root (root = 0),
 * or null when the text is not a chord. Handles triads, 6/7/9/11/13, sus, add, alterations,
 * dim/aug/ø, power chords (5) and slash chords.
 */
export function parseChord(sym) {
  sym = sym.trim().replace(/^\(|\)$/g, '');
  const m = CHORD_RE.exec(sym);
  if (!m) return null;
  const root = pc(m[1], m[2]);
  const bass = m[4] ? pc(m[4], m[5]) : root;
  const tones = quality(m[3]);
  if (!tones) return null;
  return { root, bass, tones, name: sym };
}

function quality(q) {
  let s = q.replace(/\s/g, '').replace(/[()]/g, '').replace(/Δ|△/g, 'maj').replace(/^M(?=$|[0-9])/, 'maj')
    .replace(/^-/, 'm').replace(/^min/, 'm').replace(/^mi(?!n)/, 'm').replace(/^°/, 'dim').replace(/^ø/, 'm7b5').replace(/^\+/, 'aug');
  const set = new Set([0, 4, 7]);
  let third = 4, fifth = 7, seventh = null;
  const take = (re) => { const r = re.exec(s); if (r) s = s.slice(0, r.index) + s.slice(r.index + r[0].length); return r; };
  if (take(/^m7b5/)) { third = 3; fifth = 6; seventh = 10; }
  else if (take(/^dim7/)) { third = 3; fifth = 6; seventh = 9; }
  else if (take(/^dim/)) { third = 3; fifth = 6; }
  else if (take(/^aug/)) { fifth = 8; }
  else if (take(/^m(?!aj)/)) { third = 3; }
  let ext = 0;
  const mj = take(/^maj(7|9|11|13)?/);
  if (mj) { seventh = 11; ext = +(mj[1] || 7); }
  const n = take(/^(13|11|9|7|6|5)/);
  if (n) {
    const k = +n[1];
    if (k === 5) { third = null; }
    else if (k === 6) set.add(9);
    else { if (seventh == null) seventh = third === 3 && fifth === 6 && !q.includes('7b5') && !q.includes('ø') ? 9 : 10; ext = Math.max(ext, k); }
  }
  if (take(/^6\/?9/)) { set.add(9); set.add(14); }
  const sus = take(/^sus(2|4)?/);
  if (sus) third = sus[1] === '2' ? 2 : 5;
  // remaining modifiers: add9, b5, #9, sus4 after 7 (C7sus4), etc.
  let guard = 0;
  while (s && guard++ < 8) {
    let r;
    if ((r = take(/^add(b|#|♭|♯)?(2|4|6|9|11|13)/))) set.add(addTone(r[2], r[1]));
    else if ((r = take(/^sus(2|4)?/))) third = r[1] === '2' ? 2 : 5;
    else if ((r = take(/^(b|#|♭|♯)(5|9|11|13)/))) {
      const sharp = r[1] === '#' || r[1] === '♯';
      if (r[2] === '5') fifth = sharp ? 8 : 6; else set.add(addTone(r[2], r[1]));
    }
    else if ((r = take(/^no(3|5)/))) { if (r[1] === '3') third = null; else fifth = null; }
    else if ((r = take(/^alt/))) { set.add(13); set.add(15); }
    else if ((r = take(/^(2|4)$/))) set.add(r[1] === '2' ? 2 : 5);
    else return null;
  }
  set.delete(4); set.delete(7);
  if (third != null) set.add(third);
  if (fifth != null) set.add(fifth);
  if (seventh != null) set.add(seventh);
  if (ext >= 9) set.add(14);
  if (ext >= 11) set.add(17);
  if (ext >= 13) set.add(21);
  if (ext === 11 && third === 4) set.delete(4); // C11 is usually played without the 3rd
  if (ext === 13 && third === 4) set.delete(17); // and C13 without the 11th
  return [...set].sort((a, b) => a - b);
}

function addTone(deg, acc) {
  const base = { 2: 2, 4: 5, 6: 9, 9: 14, 11: 17, 13: 21 }[deg];
  return base + (acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : 0);
}

const isChordToken = (t) => /^(N\.?C\.?|n\.?c\.?)$/.test(t) || !!parseChord(t);
const NOISE = /^(\||\|\||:\|\||\|\|:|\|:|:\||-+|\/|%|\.{1,3}|x\d+|\(x?\d+x?\)|\d+x)$/i;

/** True when a line holds only chord names (plus bar lines, repeat marks and the like). */
export function isChordLine(line) {
  const toks = line.replace(/\[\/?ch\]/g, '').trim().split(/\s+/).filter(Boolean);
  if (!toks.length) return false;
  let chords = 0;
  for (const t of toks) {
    const bare = t.replace(/^[|(]+|[|)]+$/g, '');
    if (!bare || NOISE.test(t) || NOISE.test(bare)) continue;
    if (isChordToken(bare)) chords++; else return false;
  }
  return chords > 0;
}

/**
 * Sheet text -> { title, artist, key, tempo, beatsPerBar, capo, lines: [{ section, bars: [[chord...]], lyric }] }.
 * Each chord line becomes bars: with "|" bar lines the chords between them share a bar; without,
 * each chord gets its own bar (or the length chosen in the options).
 */
export function parseSheet(text) {
  const meta = { title: '', artist: '', key: '', tempo: 0, beatsPerBar: 0, capo: 0 };
  const lines = [];
  let section = '';
  const src = text.replace(/\r\n?/g, '\n').replace(/\[\/?(tab|ch)\]/g, '').split('\n');
  const isTab = (l) => /^\s*[A-Ga-g]?\s*[|:][-\d|hpbr/\\~x ]{6,}$/.test(l) && /-{3,}/.test(l);
  for (let i = 0; i < src.length; i++) {
    const raw = src[i].replace(/\t/g, '    ');
    const line = raw.trim();
    if (!line || isTab(line)) continue;
    let m;
    if ((m = /^\{\s*([\w_-]+)\s*(?::\s*(.*?))?\s*\}$/.exec(line))) { // ChordPro directive
      const k = m[1].toLowerCase(), v = (m[2] || '').trim();
      if (k === 't' || k === 'title') meta.title = v;
      else if (k === 'st' || k === 'subtitle' || k === 'artist') meta.artist ||= v;
      else if (k === 'key') meta.key = v;
      else if (k === 'tempo') meta.tempo = parseFloat(v) || 0;
      else if (k === 'time') meta.beatsPerBar = parseInt(v) || 0;
      else if (k === 'capo') meta.capo = parseInt(v) || 0;
      else if (/^(soc|start_of_chorus)$/.test(k)) section = v || 'Chorus';
      else if (/^(sov|start_of_verse)$/.test(k)) section = v || 'Verse';
      else if (/^(sob|start_of_bridge)$/.test(k)) section = v || 'Bridge';
      else if (/^(c|comment|ci|comment_italic)$/.test(k)) section = v;
      continue;
    }
    if ((m = /^(title|song|artist|key|tempo|bpm|time|capo)\s*[:=-]\s*(.+)$/i.exec(line)) && !isChordLine(line)) {
      const k = m[1].toLowerCase(), v = m[2].trim();
      if (k === 'title' || k === 'song') meta.title ||= v;
      else if (k === 'artist') meta.artist ||= v;
      else if (k === 'key') meta.key ||= v;
      else if (k === 'tempo' || k === 'bpm') meta.tempo ||= parseFloat(v) || 0;
      else if (k === 'time') meta.beatsPerBar ||= parseInt(v) || 0;
      else if (k === 'capo') meta.capo ||= /no\s*capo/i.test(v) ? 0 : parseInt(v) || 0;
      continue;
    }
    if ((m = /^capo\s*(?:on\s*)?(\d+)/i.exec(line))) { meta.capo ||= +m[1]; continue; }
    if ((m = /^\[([^\]]+)\]\s*:?$/.exec(line)) && !parseChord(m[1])) { section = m[1]; continue; } // [Verse 1]
    if ((m = /^(intro|verse|pre-?chorus|chorus|bridge|outro|solo|interlude|instrumental|refrain|coda|hook)(\s*\d*)\s*:?\s*(.*)$/i.exec(line))
      && (!m[3] || isChordLine(m[3]))) {
      section = (m[1] + m[2]).trim();
      if (!m[3]) continue;
      lines.push({ section, ...barsOf(m[3]), lyric: '' });
      continue;
    }
    if (/\[[^\]]+\]/.test(line) && [...line.matchAll(/\[([^\]]+)\]/g)].some((b) => isChordToken(b[1]))) { // ChordPro inline
      const chords = [...line.matchAll(/\[([^\]]+)\]/g)].map((b) => b[1]).filter(isChordToken);
      const lyric = line.replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
      const inner = line.replace(/\[([^\]]+)\]/g, (_, c) => ' ' + c + ' ');
      lines.push({ section, ...(/\|/.test(line) && isChordLine(inner) ? barsOf(inner) : { bars: chords.map((c) => [c]), barred: false }), lyric });
      continue;
    }
    if (isChordLine(line)) {
      let lyric = '';
      const next = (src[i + 1] || '').trim();
      if (next && !isChordLine(next) && !isTab(next) && !/^[[{]/.test(next) && !/^(intro|verse|chorus|bridge|outro)\b.*:?$/i.test(next)) {
        lyric = next; i++;
      }
      const bars = barsOf(line);
      const rep = /(?:^|\s)\(?x\s*(\d+)\)?\s*$|(?:^|\s)\(?(\d+)\s*x\)?\s*$/i.exec(line);
      const times = rep ? Math.min(16, +(rep[1] || rep[2])) : 1;
      for (let r = 0; r < times; r++) lines.push({ section, ...bars, lyric: r ? '' : lyric });
      continue;
    }
    // A bare lyric line with no chords: keep it for the lyric display, attached to nothing.
  }
  if (!meta.title) {
    const first = src.find((l) => l.trim());
    if (first && !isChordLine(first) && !/[[{]/.test(first) && first.trim().length < 80 && lines.length) {
      const t = first.trim();
      const by = /^(.+?)\s+(?:-|–|by)\s+(.+)$/.exec(t);
      if (!/^(intro|verse|chorus)/i.test(t)) meta.title = by ? by[1] : t;
      if (by) meta.artist ||= by[2];
    }
  }
  return { ...meta, lines };
}

function barsOf(line) {
  const clean = line.replace(/\[\/?ch\]/g, '').replace(/\(?x\s*\d+\)?\s*$|\(?\d+\s*x\)?\s*$/i, '');
  if (/\|/.test(clean)) {
    const bars = clean.split(/\|+:?|:?\|+/).map((seg) => seg.trim().split(/\s+/).map((t) => t.replace(/[()]/g, '')).filter((t) => t && (isChordToken(t) || t === '%')))
      .filter((b) => b.length);
    return { bars, barred: true };
  }
  return { bars: clean.trim().split(/\s+/).map((t) => t.replace(/[()]/g, '')).filter(isChordToken).map((c) => [c]), barred: false };
}

// ---------- voicing ----------

/** Right-hand voicing: chord tones within about an octave, closest to the previous voicing. */
export function voiceRight(ch, prev, { lo = 55, hi = 79, max = 4 } = {}) {
  let tones = [...new Set(ch.tones.map((t) => t % 12))];
  // too many notes for one hand: drop the plain fifth, then the root (the left hand plays it)
  for (const drop of [7, 0]) if (tones.length > max) tones = tones.filter((t) => t !== drop);
  tones = tones.slice(-max);
  const pcs = tones.map((t) => (t + ch.root) % 12);
  let best = null;
  for (let base = lo; base < lo + 12; base++) {
    if (!pcs.includes(base % 12)) continue;
    // stack the other tones upward from this bottom note
    const v = [base];
    for (const p of pcs) if (p !== base % 12) { let n = base + ((p - base % 12 + 12) % 12); v.push(n); }
    v.sort((a, b) => a - b);
    if (v[v.length - 1] > hi) continue;
    const center = v.reduce((s, n) => s + n, 0) / v.length;
    const cost = prev ? motion(prev, v) : Math.abs(center - 66);
    const score = cost + Math.abs(center - 66) * 0.15;
    if (!best || score < best.score) best = { v, score };
  }
  return best ? best.v : pcs.map((p) => 60 + p).sort((a, b) => a - b);
}

function motion(a, b) {
  let s = 0;
  for (const n of b) s += Math.min(...a.map((m) => Math.abs(m - n)));
  for (const n of a) s += Math.min(...b.map((m) => Math.abs(m - n)));
  return s / 2;
}

/** Left-hand bass note: the slash bass or root, kept between E1 and E3 near the last one. */
export function bassNote(ch, prev = 43) {
  let best = 0, bd = 1e9;
  for (let n = 28 + ((ch.bass - 28 % 12 + 12) % 12); n <= 52; n += 12) {
    const d = Math.abs(n - prev) + Math.abs(n - 41) * 0.3;
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}

export const STYLES = {
  song: 'Follow the song (its rhythm)',
  block: 'Held chords',
  pulse: 'Chords on every beat',
  pop: 'Pop: bass on 1 and 3, off-beat chords',
  arpeggio: 'Broken chords (left hand rolls)',
  ballad: 'Ballad: bass octave, right hand arpeggio',
};

/**
 * Sheet -> two tracks of notes. opts: { tempo, beatsPerBar, barsPerChord, style, transpose, useCapo }
 * Returns { tracks, lyrics: [{t, text, section}], chords: [{t, d, name}], duration, tempo, beatsPerBar, title }.
 */
export function arrange(sheet, opts = {}) {
  const tempo = opts.tempo || sheet.tempo || 90;
  const bpb = opts.beatsPerBar || sheet.beatsPerBar || 4;
  const chordBeats = (opts.barsPerChord || 1) * bpb;
  const style = STYLES[opts.style] && opts.style !== 'song' ? opts.style : 'pop'; // no recording to follow here
  const shift = (opts.transpose || 0) + (opts.useCapo === false ? 0 : sheet.capo || 0);
  const beat = 60 / tempo;
  const R = [], L = [], lyrics = [], chords = [];
  let t = 0, prevR = null, prevB = 43, last = null, lastSection = null;
  const add = (arr, p, start, beats, v) => arr.push({ t: start, d: Math.max(0.08, beats * beat * 0.95), p, v });
  for (const line of sheet.lines) {
    if (line.lyric || line.section !== lastSection) lyrics.push({ t, text: line.lyric, section: line.section !== lastSection ? line.section : '' });
    lastSection = line.section;
    for (const bar of line.bars) {
      // a bar written between "|" lines lasts one bar; a lone chord lasts the chosen chord length
      const span = line.barred ? bpb : chordBeats;
      const each = span / bar.length;
      for (const sym of bar) {
        const ch = sym === '%' ? last : /^n\.?c/i.test(sym) ? null : parseChord(sym);
        if (ch) {
          const c = { ...ch, root: (ch.root + shift + 120) % 12, bass: (ch.bass + shift + 120) % 12 };
          const rv = voiceRight(c, prevR);
          const b = bassNote(c, prevB);
          prevR = rv; prevB = b; last = ch;
          chords.push({ t: t * beat, d: each * beat, name: nameOf(c, ch.name, shift), label: ch.name });
          pattern(style, { R, L, rv, b, c, start: t, beats: each, bpb, beat, add });
        }
        t += each;
      }
    }
  }
  const duration = t * beat;
  return {
    tracks: [{ name: 'Right Hand', notes: R }, { name: 'Left Hand', notes: L }],
    lyrics: lyrics.map((l) => ({ ...l, t: l.t * beat })), chords, duration, tempo, beatsPerBar: bpb,
  };
}

/**
 * Chords already placed in time ([{ name, t, d, section }], seconds) -> two tracks, voiced the same way as arrange().
 * opts: { style, transpose, useCapo, capo, beatLen(t) -> seconds per beat near t, beatsPerBar, fitBeats }
 */
export function arrangeTimed(timed, opts = {}) {
  // "song" follows the recording's rhythm (comp.js) and needs its groove; without one, the pop pattern
  let style = STYLES[opts.style] ? opts.style : 'pop';
  if (style === 'song' && !opts.groove) style = 'pop';
  const shift = (opts.transpose || 0) + (opts.useCapo === false ? 0 : opts.capo || 0);
  const bpb = opts.beatsPerBar || 4;
  const R = [], L = [], chords = [];
  let prevR = null, prevB = 43, last = null;
  for (const c of timed) {
    const ch = c.name === '%' ? last : /^n\.?c/i.test(c.name) ? null : parseChord(c.name);
    if (!ch || c.d <= 0.05) continue;
    last = ch;
    const x = { ...ch, root: (ch.root + shift + 120) % 12, bass: (ch.bass + shift + 120) % 12 };
    const rv = voiceRight(x, prevR), b = bassNote(x, prevB);
    prevR = rv; prevB = b;
    const pcs = new Set(x.tones.map((t) => (x.root + t) % 12)).add(x.bass);
    // name: what the piano plays (after capo and transpose); label: the chord as the sheet writes it
    chords.push({ t: c.t, d: c.d, name: nameOf(x, ch.name, shift), label: c.label || ch.name, pcs, ...(c.edited ? { edited: true } : {}) });
    if (style === 'song') { compPattern({ R, L, rv, b, c: x, t0: c.t, t1: c.t + c.d, groove: opts.groove }); continue; }
    let beat = opts.beatLen ? opts.beatLen(c.t) : 0.5;
    // fitBeats: stretch the beat a little so the pattern fills the chord exactly (chords timed off a recording)
    if (opts.fitBeats) beat = c.d / Math.max(1, Math.round(c.d / beat));
    const add = (arr, p, start, beats, v) => arr.push({ t: start, d: Math.max(0.08, beats * beat * 0.95), p, v });
    pattern(style, { R, L, rv, b, c: x, start: c.t / beat, beats: Math.max(0.5, c.d / beat), bpb, beat, add });
  }
  return { tracks: [{ name: 'Right Hand', notes: R }, { name: 'Left Hand', notes: L }], chords };
}

function pattern(style, { R, L, rv, b, start, beats, bpb, beat, add: put }) {
  // never let a note ring into the next chord
  const add = (arr, p, t0, len, v) => put(arr, p, t0, Math.min(len, start + beats - t0 / beat), v);
  const at = (k) => (start + k) * beat; // k in beats from the chord start
  const fifth = b + 7 <= 55 ? b + 7 : b - 5;
  if (style === 'block' || beats < 1) {
    rv.forEach((p) => add(R, p, at(0), beats, 0.6));
    add(L, b, at(0), beats, 0.7);
    if (beats >= 2 && b - 12 >= 28) add(L, b - 12, at(0), beats, 0.6);
    return;
  }
  if (style === 'pulse') {
    for (let k = 0; k < beats; k++) rv.forEach((p) => add(R, p, at(k), 1, k % bpb === 0 ? 0.62 : 0.5));
    add(L, b, at(0), beats, 0.7);
    return;
  }
  if (style === 'pop') {
    for (let k = 0; k < beats; k += 2) add(L, k % 4 === 2 ? fifth : b, at(k), 2, 0.72);
    // right hand on 1, the "and" of 2, and 4 (repeating every 4 beats)
    for (let k = 0; k < beats; k += 4) {
      for (const [off, len, v] of [[0, 1.5, 0.62], [1.5, 1.5, 0.55], [3, 1, 0.5]]) {
        if (k + off < beats) rv.forEach((p) => add(R, p, at(k + off), len, v));
      }
    }
    return;
  }
  if (style === 'arpeggio') {
    rv.forEach((p) => add(R, p, at(0), beats, 0.55));
    const roll = [b, fifth > b ? fifth : b + 7, b + 12, fifth > b ? fifth : b + 7];
    for (let k = 0; k < beats * 2; k++) add(L, roll[k % 4], at(k / 2), 0.5, k % 4 === 0 ? 0.7 : 0.55);
    return;
  }
  // ballad: left hand octave held, right hand climbs the chord in eighths
  add(L, b, at(0), beats, 0.7);
  if (b - 12 >= 28) add(L, b - 12, at(0), beats, 0.6);
  const up = [...rv, rv[0] + 12, ...rv.slice(1).reverse()];
  for (let k = 0; k < beats * 2; k++) add(R, up[k % up.length], at(k / 2), 0.5, k % 2 ? 0.5 : 0.6);
}

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
/** A chord name moved by `shift` semitones (capo, transpose); the name as it is when it isn't a chord. */
export function transposeName(name, shift) {
  if (!shift) return name;
  const ch = parseChord(name);
  if (!ch) return name;
  return nameOf({ ...ch, root: (ch.root + shift + 120) % 12, bass: (ch.bass + shift + 120) % 12 }, ch.name, shift);
}
function nameOf(c, orig, shift) {
  if (!shift) return orig;
  const m = CHORD_RE.exec(orig.replace(/^\(|\)$/g, ''));
  return NAMES[c.root] + (m ? m[3] : '') + (c.bass !== c.root ? '/' + NAMES[c.bass] : '');
}

/** Sheet text -> player score (with lyrics and chord names for display). */
export function importChords(text, opts = {}, title = null) {
  const sheet = parseSheet(text);
  if (!sheet.lines.length) throw new Error('No chords found. Paste chord names like "G  D  Em  C" above the lyrics, or ChordPro like "[G]Hello [D]world".');
  const a = arrange(sheet, opts);
  const score = buildScore(a.tracks, title || [sheet.title, sheet.artist].filter(Boolean).join(' – ') || 'Chord sheet',
    gridFromTempo(a.tempo, a.beatsPerBar, a.duration));
  score.lyrics = a.lyrics;
  score.chords = a.chords;
  score.sheet = { capo: sheet.capo, key: sheet.key, tempo: a.tempo, beatsPerBar: a.beatsPerBar };
  return score;
}

/** Does the text look like a chord sheet? (used to route .txt files) */
export function looksLikeChords(text) {
  const ls = text.split(/\r?\n/).slice(0, 400);
  const chordLines = ls.filter((l) => l.trim() && isChordLine(l)).length;
  const pro = /\{(title|t|start_of_chorus|soc)\b/i.test(text) || /\[[A-G][#b]?[^\]\s]{0,6}\]\w/.test(text);
  return pro || chordLines >= 2;
}
