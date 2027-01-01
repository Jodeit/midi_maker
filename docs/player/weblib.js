// Your songs in the web version: a song library kept in this browser (IndexedDB), filled from song files you pick or
// drop, such as the Songs folder the app keeps (<name>.mid, <name>.<part>.m4a, <name>.ug.json, <name>.captions.json).
// Nothing is uploaded anywhere.
const PARTS = ['vocals', 'band', 'song', 'drums', 'bass', 'guitar', 'piano', 'other'];
const SUFFIX = new RegExp(`^(.+?)\\.(?:(mid|midi)|(${PARTS.join('|')})\\.m4a|(ug|captions)\\.json)$`, 'i');

/** Sort files into songs. Returns { songs: [{ name, midi, tracks: { part: file }, tab, captions }], states: [file], rest: [file] }. */
export function groupFiles(files) {
  const by = new Map(), states = [], rest = [];
  for (const f of files) {
    if (f.name.startsWith('.')) continue;
    const m = SUFFIX.exec(f.name);
    if (!m) { (/^(iPad|iPhone)-[0-9A-F]+\.json$/i.test(f.name) ? states : rest).push(f); continue; }
    const name = m[1].normalize('NFC'); // (macOS can hand over é as two characters)
    if (!by.has(name)) by.set(name, { name, tracks: {} });
    const s = by.get(name);
    if (m[2]) s.midi = f; else if (m[3]) s.tracks[m[3].toLowerCase()] = f; else s[m[4].toLowerCase() === 'ug' ? 'tab' : 'captions'] = f;
  }
  return { songs: [...by.values()].filter((s) => s.midi), states, rest };
}

// What the app saves about a song (its note edits, chord sheet, parts, progress…). Only these come along from the
// app's State files: they also hold settings and a server key that have no business here.
const PER_SONG = /^player\.(part|simp|sheetFor|edits|chordEdits|cuts|shift|meter|parts|learned|lyricOff|srcOff|resume):./;
/** The newest value of each per-song key in the app's State files. */
export function songState(states) {
  const best = new Map();
  for (const st of states) for (const [k, x] of Object.entries(st?.keys || {})) {
    if (PER_SONG.test(k) && (!best.has(k) || best.get(k).t < x.t)) best.set(k, x);
  }
  return Object.fromEntries([...best].filter(([, x]) => typeof x.v === 'string').map(([k, x]) => [k, x.v]));
}

/** All files in a drop, folders included. Call it right in the drop event. */
export async function droppedFiles(dt) {
  const entries = [...(dt.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  const walk = async (e) => {
    if (e.isFile) { out.push(await new Promise((ok, no) => e.file(ok, no))); return; }
    const r = e.createReader();
    for (;;) { // it hands over 100 at a time
      const some = await new Promise((ok, no) => r.readEntries(ok, no));
      if (!some.length) break;
      for (const x of some) await walk(x);
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

const req = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
let db = null;
const open = () => (db ||= (() => {
  const r = indexedDB.open('keys-songs', 1);
  // the list is read on its own, so showing it doesn't touch the recordings
  r.onupgradeneeded = () => { r.result.createObjectStore('list', { keyPath: 'name' }); r.result.createObjectStore('files', { keyPath: 'name' }); };
  return req(r).catch((e) => { db = null; throw e; });
})());
const tx = async (mode, fn) => {
  const t = (await open()).transaction(['list', 'files'], mode);
  const done = new Promise((ok, no) => { t.oncomplete = ok; t.onabort = t.onerror = () => no(t.error); });
  const out = await fn(t.objectStore('list'), t.objectStore('files'));
  await done;
  return out;
};
/** [{ name, parts, tab, at }], the one played or added last first. */
export const list = async () => (await tx('readonly', (l) => req(l.getAll()))).sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
/** { name, midi: bytes, tracks: { part: Blob }, tab: text, captions: text } or undefined. */
export const get = (name) => tx('readonly', (l, f) => req(f.get(name)));
export const remove = (name) => tx('readwrite', (l, f) => { l.delete(name); f.delete(name); });
export async function played(name) {
  await tx('readwrite', async (l) => { const s = await req(l.get(name)); if (s) l.put({ ...s, at: Date.now() }); });
}
/** Saves one song from groupFiles(), on top of what's here already (a song added again without its recording keeps it). */
export async function save(s) {
  const buf = await s.midi.arrayBuffer(), tracks = {};
  for (const [k, f] of Object.entries(s.tracks)) tracks[k] = new Blob([await f.arrayBuffer()], { type: 'audio/mp4' });
  const tab = s.tab ? await s.tab.text() : '', captions = s.captions ? await s.captions.text() : '';
  await tx('readwrite', async (l, f) => {
    const old = await req(f.get(s.name));
    const all = { ...old?.tracks, ...tracks }, t = tab || old?.tab || '';
    f.put({ name: s.name, midi: new Uint8Array(buf), tracks: all, tab: t, captions: captions || old?.captions || '' });
    l.put({ name: s.name, parts: Object.keys(all).length, tab: !!t, at: Date.now() });
  });
}
