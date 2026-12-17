import { buildScore } from './score.js';
import { need } from './lib.js';

const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const kids = (el, tag) => [...el.children].filter((c) => c.tagName === tag);
const kid = (el, tag) => kids(el, tag)[0];
const num = (el, tag, d = 0) => { const k = el && kid(el, tag); return k ? parseFloat(k.textContent) : d; };

/** .mxl (zipped MusicXML) bytes -> score. Uses the JSZip global. */
export async function importMxl(bytes, title) {
  const JSZip = await need('JSZip', 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js');
  const zip = await JSZip.loadAsync(bytes);
  const container = await zip.file('META-INF/container.xml')?.async('string');
  let path = container && new DOMParser().parseFromString(container, 'application/xml')
    .querySelector('rootfile')?.getAttribute('full-path');
  if (!path) path = Object.keys(zip.files).find((f) => /\.(xml|musicxml)$/i.test(f) && !f.startsWith('META-INF'));
  const entry = path && zip.file(path);
  if (!entry) throw new Error('No MusicXML score inside this .mxl file.');
  return importMusicXml(await entry.async('string'), title);
}

/** MusicXML (score-partwise) text -> score. Piano grand staffs: staff 1 = right hand, staff 2 = left. */
export function importMusicXml(text, title) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('This MusicXML file could not be read.');
  const root = doc.documentElement;
  if (root.tagName === 'score-timewise') throw new Error('Timewise MusicXML is not supported yet; export as partwise.');
  const names = {};
  for (const sp of root.querySelectorAll('part-list > score-part'))
    names[sp.getAttribute('id')] = sp.querySelector('part-name')?.textContent || '';
  const parts = kids(root, 'part').map((p) => ({ name: names[p.getAttribute('id')] || '', measures: readPart(p) }));
  if (!parts.length) throw new Error('This MusicXML file has no parts.');

  const order = playOrder(parts[0].measures);
  // Measure lengths and tempo marks come from the first part; all parts share bar lines.
  const starts = [], tempos = [];
  let q = 0;
  for (const mi of order) {
    starts.push(q);
    for (const tm of parts.flatMap((p) => p.measures[mi]?.tempos || [])) tempos.push({ q: q + tm.q, bpm: tm.bpm });
    q += Math.max(...parts.map((p) => p.measures[mi]?.len || 0));
  }
  const toSec = tempoMap(tempos);

  const tracks = [];
  for (const part of parts) {
    const staves = new Map(); // staff -> notes in quarters, ties merged
    order.forEach((mi, k) => {
      for (const n of part.measures[mi]?.notes || []) {
        const list = staves.get(n.staff) || staves.set(n.staff, []).get(n.staff);
        const at = starts[k] + n.q;
        if (n.tieStop) {
          const prev = list.findLast((o) => o.p === n.p && Math.abs(o.q + o.dq - at) < 1e-3);
          if (prev) { prev.dq += n.dq; continue; }
        }
        list.push({ q: at, dq: n.dq, p: n.p, v: n.v });
      }
    });
    const grand = staves.size === 2;
    for (const [staff, list] of [...staves].sort((a, b) => a[0] - b[0])) {
      const name = grand ? (staff === Math.min(...staves.keys()) ? 'Right hand' : 'Left hand') : part.name;
      tracks.push({
        name,
        notes: list.map((n) => { const t = toSec(n.q); return { t, d: Math.max(0.05, toSec(n.q + n.dq) - t), p: n.p, v: n.v }; }),
      });
    }
  }
  const bars = [], beats = [];
  order.forEach((mi, k) => {
    const len = (starts[k + 1] ?? q) - starts[k], step = parts[0].measures[mi].beatQ || 1;
    bars.push({ t: toSec(starts[k]), n: mi + 1 });
    for (let b = 0; b < len - 1e-6; b += step) beats.push({ t: toSec(starts[k] + b), down: b === 0 });
  });
  const t = title || root.querySelector('work > work-title')?.textContent || root.querySelector('movement-title')?.textContent;
  return buildScore(tracks, t || 'Untitled score', { bars, beats });
}

/** One part -> measures of notes positioned in quarter notes from the bar line. */
function readPart(part) {
  let div = 1, bracket = null, beatType = 4;
  return kids(part, 'measure').map((m) => {
    const out = { notes: [], tempos: [], len: 0, repeatStart: false, repeatEnd: 0, endings: null };
    let cur = 0, lastStart = 0, closeAfter = false;
    if (bracket) out.endings = bracket;
    for (const el of m.children) {
      switch (el.tagName) {
        case 'attributes': {
          div = num(el, 'divisions', div) || div;
          const ts = kid(el, 'time');
          if (ts) beatType = num(ts, 'beat-type', beatType) || beatType;
          break;
        }
        case 'backup': cur -= num(el, 'duration') / div; break;
        case 'forward': cur += num(el, 'duration') / div; break;
        case 'sound': if (el.getAttribute('tempo')) out.tempos.push({ q: cur, bpm: +el.getAttribute('tempo') }); break;
        case 'direction': {
          const s = kid(el, 'sound');
          if (s?.getAttribute('tempo')) out.tempos.push({ q: cur, bpm: +s.getAttribute('tempo') });
          break;
        }
        case 'barline': {
          const rep = kid(el, 'repeat');
          if (rep?.getAttribute('direction') === 'forward') out.repeatStart = true;
          if (rep?.getAttribute('direction') === 'backward') out.repeatEnd = +(rep.getAttribute('times') || 2);
          const end = kid(el, 'ending');
          if (end?.getAttribute('type') === 'start')
            bracket = (end.getAttribute('number') || '1').split(/[,\s]+/).map(Number).filter(Boolean);
          if (bracket) out.endings = bracket;
          if (end && end.getAttribute('type') !== 'start') closeAfter = true;
          break;
        }
        case 'note': {
          if (kid(el, 'grace') || kid(el, 'cue')) break;
          const dq = num(el, 'duration') / div;
          const chord = !!kid(el, 'chord');
          const start = chord ? lastStart : cur;
          const pitch = kid(el, 'pitch');
          const stepEl = pitch && kid(pitch, 'step');
          const stepVal = stepEl ? STEP[stepEl.textContent.trim()] : undefined;
          if (stepVal != null && !kid(el, 'rest')) {
            const p = (num(pitch, 'octave') + 1) * 12 + stepVal + num(pitch, 'alter');
            const ties = kids(el, 'tie').map((t) => t.getAttribute('type'));
            const dyn = parseFloat(el.getAttribute('dynamics'));
            out.notes.push({
              q: start, dq, p: Math.round(p), staff: num(el, 'staff', 1),
              v: isFinite(dyn) ? Math.min(1, dyn / 127) : 0.7, tieStop: ties.includes('stop'),
            });
          }
          if (!chord) { lastStart = cur; cur += dq; }
          break;
        }
      }
      out.len = Math.max(out.len, cur);
    }
    if (closeAfter) bracket = null;
    out.beatQ = 4 / beatType;
    return out;
  });
}

/** Unroll repeat bar lines and first/second endings into the order measures are played. */
export function playOrder(measures) {
  const order = [], taken = new Map();
  let i = 0, from = 0, pass = 1, prevEnding = false, guard = 0;
  while (i < measures.length && guard++ < 100000) {
    const m = measures[i];
    if (!m.endings && prevEnding) { pass = 1; from = i; } // past the last ending bracket
    if (m.repeatStart && pass === 1) from = i;
    const skip = m.endings && !m.endings.includes(pass);
    if (!skip) order.push(i);
    prevEnding = !!m.endings;
    if (m.repeatEnd && !skip) {
      const t = taken.get(i) || 0;
      if (t < m.repeatEnd - 1) { taken.set(i, t + 1); pass = t + 2; i = from; prevEnding = false; continue; }
      if (!m.endings) { pass = 1; from = i + 1; }
    }
    i++;
  }
  return order;
}

/** Tempo marks (quarter position, bpm) -> function from quarters to seconds. Default 120 bpm. */
function tempoMap(marks) {
  const pts = [{ q: 0, bpm: 120 }, ...marks.filter((m) => m.bpm > 0)].sort((a, b) => a.q - b.q);
  const segs = [];
  let sec = 0;
  pts.forEach((p, i) => {
    if (i && p.q === pts[i - 1].q) { segs[segs.length - 1].bpm = p.bpm; return; }
    if (segs.length) { const s = segs.at(-1); sec = s.sec + ((p.q - s.q) * 60) / s.bpm; }
    segs.push({ q: p.q, sec, bpm: p.bpm });
  });
  return (q) => {
    let s = segs[0];
    for (const x of segs) if (x.q <= q) s = x; else break;
    return s.sec + ((q - s.q) * 60) / s.bpm;
  };
}
