// Lead sheet layout: chords anchored directly above the exact lyrics word where they change, with
// instrumental chord-bar rows (intros, solos, outros, or songs without lyrics), section headers from the
// song map, and optional chord numbers (Nashville/Roman). Pure data & timing logic; DOM rendering lives in app.js.
import { chordNumber } from './numbers.js';

/**
 * Build structured lead-sheet sections and rows from chords, timed lyrics, and song-map sections.
 *
 * @param {object} opts
 * @param {Array<{name:string,label?:string,t:number,d:number,edited?:boolean}>} [opts.chords]
 * @param {Array<{t:number,text:string,end?:number,section?:string,parts?:Array<{t:number,text:string,unsure?:boolean}>}>} [opts.lyrics]
 * @param {Array<{a:number,b:number,name:string,order?:number,level?:number,done?:boolean,idx?:number}>} [opts.sections]
 * @param {number} [opts.duration]
 * @param {object|null} [opts.key]
 * @param {boolean} [opts.chordNums]
 */
export function buildLeadSheet({ chords = [], lyrics = [], sections = [], duration = 0, key = null, chordNums = true } = {}) {
  const normChords = (chords || [])
    .filter((c) => c && (c.label || c.name) && isFinite(c.t))
    .map((c, idx) => {
      const label = c.label || c.name;
      const num = chordNums && key && key.pc != null ? chordNumber(c.name || label, key) : '';
      return {
        idx,
        t: c.t,
        d: Math.max(0.1, c.d || 1),
        name: c.name || label,
        label,
        num: num || '',
        edited: !!c.edited,
      };
    })
    .sort((a, b) => a.t - b.t);

  const normLyrics = (lyrics || [])
    .filter((l) => l && l.text && l.text.trim() && isFinite(l.t))
    .slice()
    .sort((a, b) => a.t - b.t);

  const totalDur = Math.max(
    duration || 0,
    normChords.length ? normChords[normChords.length - 1].t + normChords[normChords.length - 1].d : 0,
    normLyrics.length ? (normLyrics[normLyrics.length - 1].end || normLyrics[normLyrics.length - 1].t + 3) : 0,
  );

  // Build lyric line rows with exact word spans.
  const lineRows = normLyrics.map((l, li) => {
    const nextT = li + 1 < normLyrics.length ? normLyrics[li + 1].t : Math.max(totalDur, l.t + 4);
    const lineEnd = l.end && l.end > l.t ? Math.min(l.end, nextT) : Math.min(nextT, l.t + 6);
    let words;
    if (Array.isArray(l.parts) && l.parts.length) {
      words = l.parts.map((p, wi) => {
        const wEnd = wi + 1 < l.parts.length ? Math.max(p.t + 0.05, l.parts[wi + 1].t) : Math.max(p.t + 0.25, lineEnd);
        return { t: p.t, end: wEnd, text: p.text, unsure: !!p.unsure, chords: [] };
      });
    } else {
      const tokens = l.text.trim().split(/\s+/).filter(Boolean);
      const span = Math.max(0.4, lineEnd - l.t);
      const step = span / Math.max(1, tokens.length);
      words = tokens.map((tok, wi) => ({
        t: +(l.t + wi * step).toFixed(3),
        end: +(l.t + (wi + 1) * step).toFixed(3),
        text: tok + (wi + 1 < tokens.length ? ' ' : ''),
        unsure: false,
        chords: [],
      }));
    }
    const t0 = words.length ? words[0].t : l.t;
    const t1 = words.length ? Math.max(lineEnd, words[words.length - 1].end) : lineEnd;
    return {
      kind: 'line',
      t0,
      t1,
      section: l.section || '',
      words,
    };
  });

  // Assign each chord either to the lyric word it falls on (including a small 0.65 s pickup before a line)
  // or to the unassigned pool for instrumental bar rows.
  const freeChords = [];
  for (const c of normChords) {
    let targetLine = null;
    for (let li = 0; li < lineRows.length; li++) {
      const row = lineRows[li];
      const prevEnd = li > 0 ? lineRows[li - 1].t1 : -Infinity;
      const pickupStart = Math.max(prevEnd, row.t0 - 0.65);
      // Do not steal a chord that occurs right at the start of the next line.
      const nextStart = li + 1 < lineRows.length ? lineRows[li + 1].t0 - 0.12 : Infinity;
      const claimEnd = Math.min(row.t1, nextStart);
      if (c.t >= pickupStart - 1e-6 && c.t < claimEnd) {
        targetLine = row;
        break;
      }
    }
    if (targetLine && targetLine.words.length) {
      let bestW = targetLine.words[0];
      let bestDist = Infinity;
      for (const w of targetLine.words) {
        if (c.t >= w.t - 0.08 && c.t < w.end) { bestW = w; bestDist = 0; break; }
        const d = Math.abs(c.t - w.t);
        if (d < bestDist) { bestDist = d; bestW = w; }
      }
      bestW.chords.push(c);
    } else {
      freeChords.push(c);
    }
  }

  // Helper to locate which song-map section a timestamp belongs to.
  const mapSecs = (sections || []).slice().sort((a, b) => a.a - b.a);
  const sectionIdxFor = (t) => {
    if (!mapSecs.length) return -1;
    let best = 0;
    for (let i = 0; i < mapSecs.length; i++) {
      if (t >= mapSecs[i].a - 0.15) best = i;
      else break;
    }
    return best;
  };

  // Turn unassigned chords into chronological instrumental bar rows (max 4 chords per row, split on lyric lines or section boundaries).
  const items = [];
  let fi = 0;
  const flushBars = (untilT, limitSec = null) => {
    let cur = [];
    let curSec = -2;
    const emit = () => {
      if (!cur.length) return;
      items.push({
        kind: 'bars',
        t0: cur[0].t,
        t1: cur[cur.length - 1].t + cur[cur.length - 1].d,
        section: '',
        chords: cur,
      });
      cur = [];
    };
    while (fi < freeChords.length && freeChords[fi].t < untilT) {
      const c = freeChords[fi];
      const sIdx = sectionIdxFor(c.t);
      if (limitSec != null && sIdx > limitSec) break;
      if (cur.length && (cur.length >= 4 || (mapSecs.length && sIdx !== curSec) || c.t - (cur[cur.length - 1].t + cur[cur.length - 1].d) > 3.5)) {
        emit();
      }
      curSec = sIdx;
      cur.push(c);
      fi++;
    }
    emit();
  };

  for (const row of lineRows) {
    flushBars(row.t0);
    items.push(row);
  }
  flushBars(Infinity);

  // Assign stable sequential IDs for O(1) playhead updates.
  let rowId = 0, wordId = 0;
  for (const r of items) {
    r.id = rowId++;
    if (r.kind === 'line') {
      for (const w of r.words) w.id = wordId++;
    }
  }

  // Group rows into display sections.
  const outSections = [];
  for (const r of items) {
    const sIdx = sectionIdxFor(r.t0);
    const ms = sIdx >= 0 ? mapSecs[sIdx] : null;
    const keyId = ms ? `map:${sIdx}` : (r.section ? `sec:${r.section}` : 'all');
    const last = outSections[outSections.length - 1];
    if (last && last._key === keyId && (!r.section || last._explicitSec === r.section || ms)) {
      last.rows.push(r);
      last.t1 = Math.max(last.t1, r.t1);
    } else {
      outSections.push({
        _key: keyId,
        _explicitSec: r.section || '',
        name: ms ? (r.section && /^Part\s+\d+$/i.test(ms.name) ? r.section : ms.name) : (r.section || ''),
        partIdx: ms ? (ms.idx ?? sIdx) : -1,
        order: ms?.order ?? null,
        level: ms?.level ?? 0,
        done: !!ms?.done,
        t0: ms ? Math.min(ms.a, r.t0) : r.t0,
        t1: ms ? Math.max(ms.b, r.t1) : r.t1,
        rows: [r],
      });
    }
  }
  for (const s of outSections) { delete s._key; delete s._explicitSec; }

  return {
    sections: outSections,
    rows: items,
    chords: normChords,
    hasLyrics: lineRows.length > 0,
    hasChords: normChords.length > 0,
  };
}

/**
 * Locate the currently active row, chord, and word at song time `t` (seconds).
 * Returns { rowId, chordIdx, wordId } (each -1 when none active).
 */
export function activeLeadPos(sheet, t) {
  const out = { rowId: -1, chordIdx: -1, wordId: -1 };
  if (!sheet || !isFinite(t) || t < 0) return out;
  for (let i = 0; i < sheet.chords.length; i++) {
    const c = sheet.chords[i];
    if (t >= c.t - 0.05 && t < c.t + c.d) { out.chordIdx = c.idx; break; }
  }
  let row = null;
  for (let i = 0; i < sheet.rows.length; i++) {
    const r = sheet.rows[i];
    const nextT0 = i + 1 < sheet.rows.length ? sheet.rows[i + 1].t0 : Infinity;
    if (t >= r.t0 - 0.15 && t < Math.min(Math.max(r.t1 + 0.2, r.t0 + 0.5), nextT0 - 0.05)) {
      row = r;
      break;
    }
  }
  if (!row) {
    // Keep the most recently started row highlighted gently during short gaps.
    for (let i = sheet.rows.length - 1; i >= 0; i--) {
      if (t >= sheet.rows[i].t0 - 0.15) { row = sheet.rows[i]; break; }
    }
  }
  if (!row) return out;
  out.rowId = row.id;
  if (row.kind === 'line') {
    for (const w of row.words) {
      if (t >= w.t - 0.06 && t < w.end + 0.08) { out.wordId = w.id; break; }
    }
  }
  return out;
}
