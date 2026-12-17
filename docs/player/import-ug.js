// Ultimate Guitar tabs -> chord sheet, with timing when the tab has it.
//
// What a UG page hands over (captured in your own browser, nothing is fetched from here):
//  - ordinary Chords/Tabs pages: the page's ".js-store" JSON, whose store.page.data.tab_view.wiki_tab.content
//    is chords-over-lyrics text with [ch]G[/ch] around chord names and [tab]...[/tab] around chord+lyric pairs;
//  - Official tabs: the page asks api-web.ultimate-guitar.com/v1/tab/pro/meta for JSON whose "lyrics" field
//    is the same markup plus [syllable data-measure-index data-beat-index data-time] around each sung syllable,
//    time in ms on the official recording. That lets every chord be placed in time, bar by bar.
// The notes of the tab/notation itself come in an encrypted file and are not used.
import { parseSheet } from './import-chords.js';

const CH = /\[ch(?:\s[^\]]*)?\]([^[]*)\[\/ch\]/g;
const SYL = /\[syllable([^\]]*)\]([^[]*)\[\/syllable\]/g;

/**
 * Anything UG-shaped -> { title, artist, capo, key, content, durationMs }, or null when it isn't UG.
 * Accepts: the pro/meta JSON (object or text), the page's js-store JSON, a whole page's HTML, or bare [ch] text.
 */
export function readUG(input) {
  let o = input;
  if (typeof o === 'string') {
    const s = o.trim();
    const store = /class="js-store"\s+data-content="([^"]*)"/.exec(s);
    if (store) { try { o = JSON.parse(unescapeHtml(store[1])); } catch { return null; } }
    else if (s.startsWith('{')) { try { o = JSON.parse(s); } catch { o = s; } }
  }
  if (typeof o === 'string') return /\[ch\]|\[ch\s|\[syllable/.test(o) ? { title: '', artist: '', capo: 0, key: '', content: o } : null;
  if (!o || typeof o !== 'object') return null;
  if (typeof o.content === 'string' && 'capo' in o) return o; // already read (stored with a song)
  // the iPad app's bundle (ug-reader.js v4): the Official tab's pro/meta when the page loaded it, plus the page data
  if (o.kind === 'ug-bundle') {
    const fromPage = o.page ? readUG({ page: { data: o.page } }) : null;
    const fromPro = o.proMeta ? readUG(o.proMeta) : null;
    if (fromPro) return { ...fromPro, lines: fromPro.lines || fromPage?.lines || null, youtubeId: fromPage?.youtubeId || '' };
    return fromPage;
  }
  // official tab: pro/meta
  if (typeof o.lyrics === 'string' && /\[ch|\[syllable/.test(o.lyrics)) {
    return { title: o.name || '', artist: o.artist || '', capo: +(o.meta?.capo || 0), key: '', content: o.lyrics,
      durationMs: o.meta?.duration || 0, strum: o.strummingPatterns || null };
  }
  // page store (whole js-store, or just store.page.data)
  const data = o.store?.page?.data || o.page?.data || o.data || o;
  const tv = data.tab_view;
  // Official tabs carry their sung lines, timed in seconds on the recording UG syncs the tab to (youtube_id)
  const ll = tv?.lyrics_lines;
  const lines = Array.isArray(ll?.lyrics) && ll.lyrics.length ? ll.lyrics : null;
  const base = { title: data.tab?.song_name || '', artist: data.tab?.artist_name || '', capo: +(tv?.meta?.capo || 0),
    key: tv?.meta?.tonality || data.tab?.tonality_name || '', lines, youtubeId: ll?.youtube_id || '' };
  if (tv?.wiki_tab?.content) return { ...base, content: tv.wiki_tab.content };
  if (lines) return { ...base, content: '' }; // an Official tab whose chords didn't come with it: lyrics only
  return null;
}

/** The "My Tabs" page -> [{ title, artist, url, type, id }] (from its js-store list). */
export function readUGLibrary(input) {
  let o = input;
  if (typeof o === 'string') {
    const store = /class="js-store"\s+data-content="([^"]*)"/.exec(o);
    try { o = JSON.parse(store ? unescapeHtml(store[1]) : o); } catch { return []; }
  }
  if (!o || typeof o !== 'object') return [];
  const list = o.store?.page?.data?.list?.list || o.page?.data?.list?.list || o.list?.list || o.list || o;
  if (!Array.isArray(list)) return [];
  return list.filter((x) => x && x.song_url).map((x) => ({
    title: x.song_name, artist: x.band_name, url: x.song_url, type: x.type, id: x.tab_id,
  }));
}

const ENTITIES = { quot: '"', lt: '<', gt: '>', amp: '&', apos: "'" };
function unescapeHtml(s) {
  return s.replace(/&(?:(quot|lt|gt|amp|apos)|#x([0-9a-f]+)|#(\d+));/gi, (m, name, hex, dec) => {
    if (name) return ENTITIES[name.toLowerCase()];
    const n = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

const attr = (a, k) => { const m = new RegExp(k + '="([^"]*)"').exec(a); return m ? m[1] : null; };

/**
 * UG markup -> { text, chords, lyrics, syllables }.
 * text: plain chords-over-lyrics (what the page shows; feeds the ordinary chord-sheet reader).
 * chords: [{ name, section, hint }] in order; hint = ms of the syllable sung where the chord sits, or null.
 * syllables: [{ t (ms), m (measure index), b (beat index) }].
 * lyrics: [{ t (ms) | null, text, section, parts }] one per sung line; parts: [{ t (ms), text }] the line cut
 *   at each timed syllable (joined they give text), for karaoke.
 */
/** A lyric row -> [{ t, text }]: the text from each timed syllable to the next. */
function lineParts(r) {
  const syl = r.syl.filter((x) => x.t != null);
  if (!syl.length) return null;
  const parts = syl.map((x, k) => ({ t: x.t, text: r.txt.slice(k ? x.col : 0, k + 1 < syl.length ? syl[k + 1].col : r.txt.length) }));
  for (const p of parts) p.text = p.text.replace(/\s+/g, ' ');
  parts[0].text = parts[0].text.trimStart();
  parts[parts.length - 1].text = parts[parts.length - 1].text.trimEnd();
  return parts;
}

export function parseUG(content) {
  const out = { text: '', chords: [], lyrics: [], syllables: [] };
  const lines = content.replace(/\r\n?/g, '\n').replace(/\[\/?tab\]/g, '').split('\n');
  const plain = [];
  let section = '';
  // one pass to get each line's chords and syllables with their columns in the plain text
  const rows = lines.map((raw) => {
    const chords = [], syl = [];
    let txt = '', last = 0;
    const re = /\[ch(?:\s[^\]]*)?\]([^[]*)\[\/ch\]|\[syllable([^\]]*)\]([^[]*)\[\/syllable\]/g;
    let m;
    while ((m = re.exec(raw))) {
      txt += raw.slice(last, m.index);
      if (m[1] != null) { chords.push({ name: m[1].trim(), col: txt.length }); txt += m[1]; }
      else {
        const t = attr(m[2], 'data-time');
        syl.push({ col: txt.length, len: m[3].length, t: t == null ? null : +t, m: +attr(m[2], 'data-measure-index'), b: +attr(m[2], 'data-beat-index') });
        txt += m[3];
      }
      last = re.lastIndex;
    }
    txt += raw.slice(last);
    txt = txt.replace(/\[\/?[a-z]+[^\]]*\]/g, ''); // any other markup
    return { txt, chords, syl };
  });
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    plain.push(r.txt);
    const sec = /^\s*\[([^\]]+)\]\s*$/.exec(lines[i]);
    if (sec && !r.chords.length) { section = sec[1]; continue; }
    for (const s of r.syl) if (s.t != null) out.syllables.push({ t: s.t, m: s.m, b: s.b });
    if (r.syl.length && !r.chords.length) {
      const t = r.syl.find((s) => s.t != null)?.t ?? null;
      out.lyrics.push({ t, text: r.txt.replace(/\s+/g, ' ').trim(), section, parts: lineParts(r) });
    }
    if (!r.chords.length) continue;
    // the line under a chord line carries the syllables those chords are sung on
    const below = rows[i + 1] && !rows[i + 1].chords.length ? rows[i + 1].syl.filter((s) => s.t != null) : [];
    for (const c of r.chords) {
      let hint = null;
      if (below.length) {
        // the syllable under the chord, or the next one to the right (chords often sit just before a word)
        const over = below.find((s) => c.col >= s.col && c.col < s.col + Math.max(1, s.len));
        const s = over || below.find((s) => s.col >= c.col);
        if (s) hint = s.t;
        // a chord written before a word starts no later than it: round down to the beat instead of to the nearest
        if (s && !over) out.chords.push({ name: c.name, section, hint, before: true });
        else out.chords.push({ name: c.name, section, hint });
      } else out.chords.push({ name: c.name, section, hint });
    }
    // several chords before the same word: only the last one is sung there, the others come earlier
    const mine = out.chords.slice(-r.chords.length);
    for (let k = 0; k + 1 < mine.length; k++) if (mine[k].hint != null && mine[k].hint === mine[k + 1].hint) { mine[k].hint = null; mine[k].before = false; }
  }
  out.text = plain.join('\n');
  return out;
}

/**
 * Bar grid (a tempo map) from the syllables. UG numbers the events of each measure of the vocal part from 0,
 * so a syllable with beat index 0 starts exactly on the downbeat of its measure: those are the anchors.
 * Measures without one are filled in between their neighbours. Returns a grid or null.
 * grid = { bars: [s...] (start of measure index i), bpb, snap(t), barAt(t), beatLen(t) }
 */
export function fitBars(syllables, { strum = null, endSec = 0 } = {}) {
  const anchor = new Map();
  for (const s of syllables) {
    if (s.b !== 0 || !Number.isFinite(s.m)) continue;
    const t = s.t / 1000;
    if (!anchor.has(s.m) || t < anchor.get(s.m)) anchor.set(s.m, t);
  }
  let ms = [...anchor.keys()].sort((a, b) => a - b);
  if (ms.length < 3) return null;
  // local bar lengths; drop anchors that would make time run backwards or a bar wildly off the median
  const lens = [];
  for (let i = 1; i < ms.length; i++) lens.push((anchor.get(ms[i]) - anchor.get(ms[i - 1])) / (ms[i] - ms[i - 1]));
  const med = [...lens].sort((a, b) => a - b)[Math.floor(lens.length / 2)];
  if (!(med > 0.3 && med < 10)) return null;
  const keep = [ms[0]];
  for (const m of ms.slice(1)) {
    const prev = keep[keep.length - 1];
    const len = (anchor.get(m) - anchor.get(prev)) / (m - prev);
    if (len > med * 0.6 && len < med * 1.6) keep.push(m);
  }
  if (keep.length < 2) return null;
  ms = keep;
  const bars = [];
  const last = Math.min(2000, Math.max(ms[ms.length - 1] + 1, Math.ceil(ms[ms.length - 1] + (endSec - anchor.get(ms[ms.length - 1])) / med) + 1));
  const firstRate = (anchor.get(ms[1]) - anchor.get(ms[0])) / (ms[1] - ms[0]);
  let idx = 0;
  for (let m = 0; m <= last; m++) {
    while (idx < ms.length && ms[idx] < m) idx++;
    if (idx < ms.length && ms[idx] === m) { bars[m] = anchor.get(m); continue; }
    const before = idx > 0 ? ms[idx - 1] : null;
    const after = idx < ms.length ? ms[idx] : null;
    if (before != null && after != null) bars[m] = anchor.get(before) + (anchor.get(after) - anchor.get(before)) * (m - before) / (after - before);
    else if (after != null) bars[m] = anchor.get(after) - (after - m) * firstRate;
    else bars[m] = anchor.get(before) + (m - before) * med;
  }
  if (bars.length < 2) return null;
  // beats per bar: from the strumming tempo when UG gives one (e.g. 74 bpm -> 3.24 s bars = 4 beats), else 4
  let bpb = 4;
  if (strum?.bpm) { const k = Math.round(med / (60 / strum.bpm)); if (k >= 2 && k <= 12) bpb = k; }
  return makeGrid(bars, bpb);
}

export function makeGrid(bars, bpb) {
  const barAt = (t) => { let k = 0; while (k + 1 < bars.length && bars[k + 1] <= t) k++; return k; };
  const lenAt = (k) => (k + 1 < bars.length ? bars[k + 1] - bars[k] : bars[k] - bars[k - 1]);
  return {
    bars, bpb,
    barAt,
    barLen: (t) => lenAt(barAt(t)),
    beatLen: (t) => lenAt(barAt(t)) / bpb,
    /** nearest beat (down = the beat at or before t, allowing 60 ms of slack) */
    snap(t, down = false, per = bpb) {
      const k = barAt(t), b = lenAt(k) / per, x = (t - bars[k]) / b;
      return bars[k] + (down ? Math.floor(x + 0.06 / b) : Math.round(x)) * b;
    },
    /** start of the bar containing t */
    floorBar: (t) => bars[barAt(t)],
  };
}

/**
 * Place every chord in time. Chords with a hint snap to the nearest beat of the grid; the ones between
 * (or before the first sung word, like an intro) are spread evenly, also on beats.
 * Returns [{ name, t, d, section }] in seconds, or null when there is not enough timing.
 */
export function timeChords(ug, grid, endSec) {
  const { chords } = ug;
  if (!grid || !chords.some((c) => c.hint != null)) return null;
  const T = chords.map((c) => (c.hint != null ? grid.snap(c.hint / 1000, c.before) : null));
  // keep hinted times increasing; a hint that goes backwards is dropped and re-spread
  let lastT = -Infinity;
  for (let i = 0; i < T.length; i++) { if (T[i] != null) { if (T[i] <= lastT + 1e-3) T[i] = null; else lastT = T[i]; } }
  const first = T.findIndex((t) => t != null);
  // before the first anchor (an intro): half a bar per chord, starting on a bar line
  if (first > 0) {
    let start = T[first] - first * grid.barLen(T[first]) / 2;
    start = grid.floorBar(Math.max(grid.bars[0], start));
    T[0] = Math.max(0, Math.min(start, T[first] - first * grid.beatLen(T[first])));
  }
  for (let i = 0; i < T.length; i++) {
    if (T[i] != null) continue;
    let j = i; while (j < T.length && T[j] == null) j++;
    const a = T[i - 1];
    if (j < T.length) {
      const b = T[j], step = (b - a) / (j - i + 1);
      for (let k = i; k < j; k++) {
        // chords with no word to go by fall on half bars when there is room, else on beats
        const half = grid.snap(a + step * (k - i + 1), false, grid.bpb % 2 ? grid.bpb : 2);
        T[k] = half > T[k - 1] + 1e-3 && half < b - 1e-3 ? half : grid.snap(a + step * (k - i + 1));
      }
    } else for (let k = i; k < T.length; k++) T[k] = T[k - 1] + grid.barLen(T[k - 1]); // after the last sung chord: a bar each
    i = j - 1;
  }
  // after snapping two chords can land together; nudge forward by a beat
  for (let i = 1; i < T.length; i++) if (T[i] <= T[i - 1] + 1e-3) T[i] = T[i - 1] + grid.beatLen(T[i - 1]);
  const lastT2 = T[T.length - 1];
  const end = endSec > lastT2 ? Math.min(endSec, lastT2 + grid.barLen(lastT2) * 2) : lastT2 + grid.barLen(lastT2);
  return chords.map((c, i) => ({ name: c.name, section: c.section, t: T[i], d: (i + 1 < T.length ? T[i + 1] : end) - T[i] }));
}

/**
 * UG input -> { meta, text, timed: [{name,t,d,section}] | null, grid, lyrics: [{t,text,section}] }.
 * text is the readable chord sheet (for the dialog and for sheets without timing).
 */
export function ugSheet(input) {
  const meta = readUG(input);
  if (!meta) return null;
  const ug = parseUG(meta.content);
  const grid = fitBars(ug.syllables, { strum: meta.strum?.[0], endSec: (meta.durationMs || 0) / 1000 });
  const timed = timeChords(ug, grid, (meta.durationMs || 0) / 1000);
  const head = [meta.title && `Title: ${meta.title}`, meta.artist && `Artist: ${meta.artist}`, meta.capo ? `Capo: ${meta.capo}` : '', meta.key && `Key: ${meta.key}`]
    .filter(Boolean).join('\n');
  const text = (head ? head + '\n\n' : '') + ug.text.replace(/\n{3,}/g, '\n\n').trim() + '\n';
  let lyrics = timed ? ug.lyrics.filter((l) => l.t != null).map((l) => ({ t: l.t / 1000, text: l.text, section: l.section,
    parts: l.parts && l.parts.map((p) => ({ t: p.t / 1000, text: p.text })) })) : null;
  // no syllable timing, but the page's own timed lines (Official tabs): each line at its time, words spread later
  if (!lyrics?.length && meta.lines) lyrics = linesLyrics(meta.lines);
  // a section heading shows on the first lyric line after it
  if (lyrics) { let s = null; for (const l of lyrics) { if (l.section === s) l.section = ''; else s = l.section; } }
  return { meta, text, timed, grid, lyrics, chordCount: ug.chords.length ? parseSheet(text).lines.length : 0 };
}

/** tab_view.lyrics_lines.lyrics ([[text, start s, end s], ...]) -> lyric lines { t, text, section: '', lines: true }. */
export function linesLyrics(lines) {
  const out = [];
  for (const l of lines || []) {
    if (!Array.isArray(l)) continue;
    const text = String(l[0] || '').replace(/\s+/g, ' ').trim(), t = parseFloat(l[1]);
    if (text && Number.isFinite(t)) out.push({ t, text, section: '', end: parseFloat(l[2]) || null });
  }
  return out.length ? out.sort((a, b) => a.t - b.t) : null;
}
