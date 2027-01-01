import { importMidi } from './import-midi.js';
import { importMusicXml, importMxl } from './import-musicxml.js';
import { importAbc } from './import-abc.js';
import { importChords, looksLikeChords, parseSheet, parseChord, transposeName, arrange, arrangeTimed, STYLES } from './import-chords.js';
import { ugSheet } from './import-ug.js';
import { alignChords, bestOffset } from './align.js';
import { layerNotes, MODES } from './layers.js';
import { detectChords, audioChromaAsync, rephase } from './detect.js';
import { analyzeGroove, onsetEnvelopeAsync } from './comp.js';
import { buildScore, barAt, gridFromTempo, noteName } from './score.js';
import { Engine } from './engine.js';
import { Piano } from './audio.js';
import { MidiInput } from './input.js';
import { Mic } from './mic.js';
import { layout, focusRange, handPosture, draw, drawKeys, keyAt, loopHandle, THEMES } from './render.js';
import { moveEdge, edgeAt, rangeX, rangeT } from './loop.js';
import { makeDrill, DrillScore, LEVELS as DRILL_LEVELS } from './drill.js';
import { chordNumber, chordSummary } from './numbers.js';
import { STEPS as PATH_STEPS, KEYS as PATH_KEYS, PASS, makeStep, keyLesson, loadProgress, saveResult, passed as pathPassed, nextStep as pathNext, keyForSig } from './path.js';
import { engrave, drawStaff, pressedStaff, staffLayout, spacing, loadMusicFont, beatPos, timeAtBeat, keyName } from './staff.js';
import { simplify } from './simplify.js';
import { Backing, TRACKS, PARTS, RATE, wav } from './backing.js';
import { vocalEnvelope, refineLyrics, spreadWords, alignToWords, shiftLyrics, buildPhrases, phraseState, captionLines, placeCaptions, heardLines, heardWell } from './lyrics.js';
import { attributeSources, sourceCounts, SOURCES, SOURCE_LETTER, SOURCE_NAME } from './sources.js';
import { assignFingers, detectKey, transposeKey, easiestShift, songMap, nextNotes, meter, spell, splitPart, mergeParts, resizePart, ladder, LADDER } from './learn.js';
import { regrid, withMeter, barLengthOf } from './beats.js';
import { pageLayout, drawPage, pageHit, barSystem } from './page.js';
import { buildLeadSheet, activeLeadPos } from './leadsheet.js';
import * as resume from './resume.js';
import * as practice from './practice.js';
import { keepAudioAlive } from './wake.js';
import { normCuts, cutScore, cutLyrics, toCut, fromCut, cutAt, measures, measureAt, measuresLabel } from './trim.js';
import { makeDemo, DEMOS } from './demo.js';
import { mapSong, pressPitches, laptopLayout, laptopHandsAt, codeAt, KEYS as LAPTOP_KEYS, ROLE as LAPTOP_ROLE } from './laptop.js';
import * as weblib from './weblib.js';

const $ = (id) => document.getElementById(id);
const storeSet = (k, v) => { try { localStorage[k] = v; } catch {} };
const storeDel = (k) => { try { delete localStorage[k]; } catch {} };
function pitchRange(notes) {
  let lo = Infinity, hi = -Infinity;
  for (const n of notes) { if (n.p < lo) lo = n.p; if (n.p > hi) hi = n.p; }
  return [lo, hi];
}
function maxEnd(list, init = 0) {
  let m = init;
  for (const n of list) { const e = n.t + n.d; if (e > m) m = e; }
  return m;
}
// Shown in the header so you can tell an update has arrived. Bump it with every change to the player.
export const PLAYER_VERSION = '2027.01.01-3';
$('ver').textContent = 'v' + PLAYER_VERSION + (window.__appBuild ? ' · app ' + window.__appBuild : '');
const canvas = $('stage'), g = canvas.getContext('2d');
const piano = new Piano();
const backing = new Backing();
let engine = null, lay = null, W = 0, H = 0, keyH = 0, lookahead = 3, labels = false, theme = 'dark', postedTheme = null;
let fingers = false, handGuide = false, nowOn = true, mapOn = true, keyDots = true, chordNums = true, srcColors = true, micListening = false;
let currentDemoId = 'prelude', tourStep = -1; // tourStep: -1 = off, 0..2 = active welcome tour step
// Keyboard zoom: 'full' (whole song), 'focus' (active hand + section for iPad touchscreen), 'real' (1:1 MIDI key width)
let keyZoom = 'full', keyPan = 0, realKeyPx = 122, realAnchor = 60, realFollow = false;
// View (gear > Screen): falling notes, or sheet music that scrolls right to left (staff.js)
let sheetView = false, bothView = false, sheetEng = null, sheetHits = [];
let hideHead = true, headPeek = 0; // the top bar slides away while playing; a tap on the music brings it back for a few seconds
loadMusicFont(new URL('./fonts/bravura-keys.woff2', import.meta.url).href);
/** The score as notation, made again only when the notes, the hands or the key change. */
function sheetFor(score) {
  const key = keyInfo || detectKey(score.notes, score.sheet?.key || '');
  const easy = $('rhythm').value === 'easy';
  const id = engine.hands.R + engine.hands.L + (key?.sig ?? '') + easy;
  if (!sheetEng || sheetEng.score !== score || sheetEng.id !== id) {
    sheetEng = { score, id, eng: engrave(score, key, meter(score).bpb, engine.hands, { easy }) };
  }
  return sheetEng.eng;
}
// Laptop keys (You play > Laptop keys, web only): the song laid out on the computer's keyboard (laptop.js)
const lapDown = new Map(); // code held down -> { ps: pitches it plays, r: 'hit' | 'miss' | 'free' }
let lapFor = null, lapSong = null;
const laptopOn = () => keyZoom === 'laptop' && !editing;
/** Which key plays each note, worked out again only when the notes change. */
function laptopMap() {
  if (lapFor !== engine.score.notes) { lapFor = engine.score.notes; lapSong = mapSong(lapFor); }
  return lapSong;
}
const keyLetter = (n) => LAPTOP_KEYS.get(laptopMap().keyOf.get(n))?.label || '';
const keyFinger = (n) => laptopMap().slot.get(n)?.f;
function laptopPress(code) {
  if (!engine || lapDown.has(code)) return;
  piano.start();
  const hits = pressPitches(laptopMap(), code, engine);
  if (!hits.length) return;
  let r = 'miss';
  for (const { p, v } of hits) { keyDown(p, v); if (pressed.get(p) !== 'miss') r = pressed.get(p); }
  lapDown.set(code, { ps: hits.map((x) => x.p), r });
}
function laptopRelease(code) {
  const k = lapDown.get(code);
  if (!k) return;
  lapDown.delete(code);
  // The space bar is both thumbs: one press can hold both their notes.
  // Like the mic, a key let go doesn't take its chord note back: many laptops can't register a whole
  // chord of keys held at once, so a chord may be rolled
  for (const p of k.ps) keyUp(p, true);
}
addEventListener('blur', () => { for (const c of [...lapDown.keys()]) laptopRelease(c); });
const pressed = new Map(); // pitch -> 'hit' | 'miss' | 'free'
const pressedHand = new Map(); // pitch -> 'R' | 'L': the staff a pressed key is drawn on
const say = (t, err) => { $('msg').textContent = t || ''; $('msg').className = err ? 'err' : ''; };

// ---------- loading ----------
export async function openFile(name, bytes) {
  const lower = name.toLowerCase();
  const head = new TextDecoder().decode(bytes.slice(0, 400));
  const title = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
  if (head.startsWith('MThd') || /\.midi?$/.test(lower)) return importMidi(bytes, title);
  if (head.startsWith('PK') || lower.endsWith('.mxl')) return importMxl(bytes, null);
  const text = new TextDecoder().decode(bytes);
  if (/\.(musicxml|xml)$/.test(lower) || /<score-(partwise|timewise)/.test(head + text.slice(0, 4000))) return importMusicXml(text, null);
  if (lower.endsWith('.abc') || /^X:\s*\d/m.test(text)) return importAbc(text, null);
  const ug = /\[ch[\]\s]|\[syllable|js-store/.test(text) ? ugSheet(text) : null;
  if (ug) return chordScore(ug.text, ug, chordOpts());
  if (/\.(cho|chordpro|chopro|crd|pro)$/.test(lower) || looksLikeChords(text)) {
    storeSet('player.chordText', text);
    return importChords(text, chordOpts());
  }
  if (/\.(ly|ily)$/.test(lower)) throw new Error('LilyPond files need converting first: run "lilypond" with a \\midi block, then open the .mid it writes.');
  throw new Error('Unknown file type. Open a MIDI, MusicXML (.musicxml, .xml, .mxl), ABC or chord sheet file.');
}

let original = null; // the score as loaded, before Simplify
// A song (transcribed MIDI etc.) can carry a chord layer made from a chord sheet: then `part` picks what to show.
// Part starts on Full song (the transcription); Chords only when the song has no notes of its own. The choice
// is kept per song.
let song = null, layer = null, part = 'full';
const partKey = () => song && 'player.part:' + song.title;
// Simplify is kept per song too (older setups had one global value: that stays the default)
const simpKey = () => (song ? 'player.simp:' + song.title : 'player.simplify');
const loadSimp = () => { $('simplify').value = localStorage[simpKey()] ?? localStorage['player.simplify'] ?? 0; };
/** A new song or sheet. A MIDI-like song gets back the chord sheet last lined up with it, if any. */
function show(score, opts = {}) {
  // a song made from a recording: on its own beat, with 3 or 4 beats to a bar (beats.js)
  try { score = regrid(score); } catch (e) { console.warn('beats', e); }
  keepSpot(true);
  flushPractice(); // time on the song before this one
  if (!score.drill) endDrill();
  if (!score.demo) { tourStep = -1; $('welcome').hidden = true; }
  // the next song opens in the normal player: a preview or a lesson on the last one gives your settings back
  if (onrampOpen) closeOnramp();
  if (coach) closeCoach(true);
  if (score.sheet || score.demo) {
    song = null; layer = null; audioChords = null; audioChordsFor = null; loadSimp(); loadShift(); partUI();
    const shown = present(score);
    if (opts.autoResume) {
      const s = resume.load(localStorage, resumeKey(), engine.score.duration);
      if (s) applyResumeSpot(s, { announce: true });
    }
    return shown;
  }
  {
    song = score; layer = null; heard = loadHeard(); songOnsets = null;
    audioChords = loadAudioChords(); audioChordsFor = null;
    srcOff = loadSrcOff(); srcFor = null;
    restoreLayer();
    part = localStorage[partKey()] || (song.notes.length || !layer ? 'full' : 'chords');
    loadSimp();
  }
  loadShift();
  if (editing) { editing = null; editUI(); }
  partUI();
  const shown = present(compose());
  if (opts.autoResume) {
    const savedSpot = resume.load(localStorage, resumeKey(), engine.score.duration);
    if (savedSpot) applyResumeSpot(savedSpot, { announce: true });
  } else {
    offerResume();
  }
  saveLastSession();
  return shown;
}
/** The song's chord layer: the chord sheet last lined up with it, else the chords heard in the recording. */
function restoreLayer() {
  layer = null;
  const saved = localStorage['player.sheetFor:' + song.title];
  // the chord style is one setting for every song (a sheet saved with an older style follows the current one)
  if (saved) try { const o = JSON.parse(saved); layer = makeLayer(o.text, o.ug ? ugSheet(o.ug) : null, { ...o.opts, style: chordOpts().style }); } catch (e) { console.warn(e); }
  if (!layer) try { layer = heardLayer(chordOpts()); } catch (e) { console.warn(e); }
}
// "Follow the song" plays where the recording plays (comp.js). It reads the rhythm from the transcription at
// first, and from the separated parts (guitar, piano, other; bass) once the mixer has decoded them.
let songOnsets = null;
function grooveFor(timed, style) {
  if (style !== 'song' || !song) return null;
  const g = rephase(song.beats, timed, song.meter?.bpb || 4);
  return analyzeGroove(song.notes, g ? g.beats : song.beats || [], songOnsets);
}
async function useParts() {
  const parts = backing.parts;
  // only chord parts follow the song's rhythm: without one, skip the analysis (about a second of work per song)
  if (!parts || !layer || useParts.parts === parts) return;
  useParts.parts = parts;
  const band = ['guitar', 'piano', 'other'].map((k) => parts[k]).filter(Boolean);
  if (!band.length) return;
  const len = Math.max(...band.map((x) => x.length)), mix = new Int16Array(len);
  for (const x of band) for (let i = 0; i < x.length; i++) { const v = mix[i] + x[i]; mix[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v; }
  const gone = () => backing.parts !== parts;
  const comp = await onsetEnvelopeAsync(mix, RATE, gone);
  const bass = parts.bass ? await onsetEnvelopeAsync(parts.bass, RATE, gone) : null;
  if (!comp || gone() || !song) return;
  songOnsets = { comp, bass };
  if (layer && chordOpts().style === 'song') { restoreLayer(); refresh(compose()); onrampUI(); }
}
// Audio-chroma chord detection from separated Demucs stems (piano + other + guitar + bass): catches sustained
// Hammond organ, Rhodes, synth, brass and guitar chords that a piano-only transcriber misses. Cached per song.
const AUDIO_CHORDS_VER = 2;
let audioChords = null, audioChordsFor = null, audioChordsBusy = false;
function loadAudioChords() {
  if (!song) return null;
  try {
    const o = JSON.parse(localStorage['player.audioChords:' + song.title] || 'null');
    if (o && o.v === AUDIO_CHORDS_VER && Math.abs((o.dur || 0) - song.duration) < 1.5 && Array.isArray(o.chords) && o.chords.length >= 2) return o.chords;
  } catch {}
  return null;
}
async function useAudioChords() {
  const parts = backing.parts, s = song;
  if (!parts || !s || audioChordsFor === parts) return;
  audioChordsFor = parts;
  if (localStorage['player.sheetFor:' + s.title]) { onrampUI(); return; }
  if (audioChords?.length) { onrampUI(); return; }
  audioChordsBusy = true;
  onrampUI();
  const gone = () => backing.parts !== parts || song !== s;
  const ch = await audioChromaAsync(parts, RATE, s.duration, gone);
  audioChordsBusy = false;
  if (!ch || gone()) { onrampUI(); return; }
  const detected = detectChords(s.notes, s.beats, { chroma: ch, duration: s.duration, change: 0.28 });
  if (detected.length >= 2) {
    audioChords = detected;
    storeSet('player.audioChords:' + s.title, JSON.stringify({ v: AUDIO_CHORDS_VER, dur: +s.duration.toFixed(2), chords: detected }));
    if (!localStorage['player.sheetFor:' + s.title]) {
      restoreLayer();
      partUI();
      refresh(compose());
    }
  }
  onrampUI();
  if (pageOn && pageMode === 'lead') leadRender();
}
// Which instrument each of the song's notes came from (sources.js), once the mixer has decoded the parts.
// The ♪ on a part's row in Mix leaves that instrument's notes out (kept per song).
let srcOff = new Set(), srcFor = null;
const srcKey = () => song && 'player.srcOff:' + song.title;
function loadSrcOff() { try { return new Set(JSON.parse(localStorage[srcKey()] || '[]')); } catch { return new Set(); } }
function saveSrcOff() { if (song) storeSet(srcKey(), JSON.stringify([...srcOff])); }
async function useSources() {
  const parts = backing.parts, s = song;
  if (!parts || !s || srcFor === parts) return;
  srcFor = parts;
  // worked out once per song and kept: opening the song again doesn't redo it
  const key = 'player.src:' + s.title, sig = s.notes.length + ':' + s.duration.toFixed(2);
  const codes = SOURCES.map((x) => SOURCE_LETTER[x]);
  let ok = false;
  try {
    const kept = JSON.parse(localStorage[key] || 'null');
    if (kept?.sig === sig && kept.src.length === s.notes.length) {
      s.notes.forEach((n, i) => { const j = codes.indexOf(kept.src[i]); n.src = j >= 0 ? SOURCES[j] : undefined; });
      ok = true;
    }
  } catch {}
  if (!ok) {
    ok = await attributeSources(s.notes, parts, RATE, () => backing.parts !== parts || song !== s);
    if (ok) try { localStorage[key] = JSON.stringify({ sig, src: s.notes.map((n) => SOURCE_LETTER[n.src] || '-').join('') }); } catch {}
  }
  if (!ok || song !== s) return;
  refresh(compose());
  mixerUI();
  if (pageOn && pageMode === 'sheet') { pageEng = null; pageP = null; pageInstUI(); pageDraw(); }
}
const withoutSources = (score) => (srcOff.size && song
  ? { ...score, notes: score.notes.filter((n) => !n.src || !srcOff.has(n.src)) } : score);
/** The score to play: the song, the chord part, or both layered (see layers.js). */
function compose() {
  if (!song) return original;
  return composeRaw();
}
/** What the engine plays: Simplify first, then your edits on top, so a note you move to the other hand or
 *  remove never makes Simplify drop or bring back other notes. */
/** Height of the sheet music area in sheet view: the rest above the keys shows falling notes. */
const sheetH = (H) => (bothView ? Math.round((H - keyH) * 0.64) : H - keyH);
const playable = (score) => trimmed(transposed(withEdits(simplify(withoutSources(metered(score)), +$('simplify').value))));
// ---------- Time: your own beats to a bar, and where bar 1 starts (the score page) ----------
// Kept per song in localStorage player.meter:<title> = { bpb: 2 | 3 | 4 | 'auto', shift: beats }.
const meterKey = () => song && !song.drill && 'player.meter:' + song.title;
function loadMeter() { try { return meterKey() && JSON.parse(localStorage[meterKey()] || 'null'); } catch { return null; } }
function saveMeter(o) {
  const k = meterKey(); if (!k) return;
  if (!o || (o.bpb === 'auto' && !o.shift)) delete localStorage[k]; else localStorage[k] = JSON.stringify(o);
}
function metered(sc) {
  const o = song && !sc.drill ? loadMeter() : null;
  if (!o) return sc;
  return withMeter(sc, { bpb: o.bpb === 'auto' ? barLengthOf(sc) : o.bpb, shift: o.shift || 0 });
}
// ---------- Cut measures: the song trimmed (Edit > Cut measures; trim.js) ----------
// Kept per song (every version) in localStorage player.cuts:<title> as [[a, b]] song seconds. While Edit is
// open the whole song shows, with the cuts marked, so you can put one back.
const cutsKey = () => song && !song.drill && 'player.cuts:' + song.title;
function loadCuts() { try { return normCuts(JSON.parse(localStorage[cutsKey()] || '[]')); } catch { return []; } }
function saveCuts(cuts) {
  const k = cutsKey(); if (!k) return;
  cuts = normCuts(cuts);
  if (cuts.length) storeSet(k, JSON.stringify(cuts.map((c) => [+c.a.toFixed(3), +c.b.toFixed(3)]))); else storeDel(k);
}
const cutsNow = () => (song && !editing ? loadCuts() : []);
function trimmed(sc) {
  if (sc.drill) return sc;
  const cuts = cutsNow();
  return cuts.length ? cutScore(sc, cuts) : sc;
}
// ---------- Key: the song moved up or down ----------
// Semitones, kept per song (-6..+6). The notes, the chord names and the sheet music move, and so does the
// recording (backing.setShift). Edits are kept in the song's own key: Edit shows the song there while it's open.
let keyShift = 0, songKey = null; // songKey: the key before the move
const shiftKey = () => song && 'player.shift:' + song.title;
function loadShift() {
  keyShift = song && !song.drill ? Math.max(-6, Math.min(6, Math.round(+localStorage[shiftKey()] || 0))) : 0;
  backing.setShift(keyShift);
}
const shiftNow = () => (editing ? 0 : keyShift);
function transposed(sc) {
  const s = shiftNow();
  if (!s || sc.drill) return sc;
  const notes = sc.notes.map((n) => {
    let p = n.p + s;
    while (p > 108) p -= 12; // past the ends of the keyboard: an octave in
    while (p < 21) p += 12;
    return { ...n, p, p0: n.p };
  });
  const out = { ...sc, notes, shift: s };
  if (sc.chords) out.chords = sc.chords.map((c) => ({ ...c, name: transposeName(c.name, s), label: c.label && transposeName(c.label, s) }));
  if (notes.length) { [out.lo, out.hi] = pitchRange(notes); }
  return out;
}
function setShift(n) {
  if (!song || song.drill) return;
  keyShift = Math.max(-6, Math.min(6, Math.round(n)));
  if (keyShift) storeSet(shiftKey(), String(keyShift)); else storeDel(shiftKey());
  backing.setShift(keyShift);
  if (engine && original) refresh(compose());
  verUI();
  if (pageOn) {
    pageEng = null; pageP = null;
    pageTimeUI();
    if (pageMode === 'lead') leadRender(); else pageDraw();
  }
}
const keyLabel = (k) => k ? k.name.replace(' major', '').replace(' minor', 'm') : '';
function keyUI() {
  const show = !!(song && !song.drill && songKey);
  $('keyRow').hidden = !show;
  if (!show) return;
  const now = transposeKey(songKey, keyShift), easy = easiestShift(songKey);
  $('keyOut').textContent = now.name;
  $('keyNote').textContent = keyShift ? `${keyShift > 0 ? 'Up' : 'Down'} ${Math.abs(keyShift)} from ${songKey.name}` : 'The song\'s own key';
  const n = now.accidentals.length;
  $('keyBlack').textContent = n ? `${n} ${now.flats ? 'flat' : 'sharp'}${n > 1 ? 's' : ''}` : 'no sharps or flats';
  $('keyDown').disabled = keyShift <= -6; $('keyUp').disabled = keyShift >= 6;
  $('keyOrig').hidden = !keyShift;
  $('keyEasy').hidden = easy === keyShift;
  if (easy !== keyShift) $('keyEasy').textContent = 'Easiest: ' + transposeKey(songKey, easy).name;
  $('keyWait').hidden = !keyShift || !backing.tracks.length || (backing.abuf?.shift === keyShift);
}
$('keyDown').onclick = () => setShift(keyShift - 1);
$('keyUp').onclick = () => setShift(keyShift + 1);
$('keyOrig').onclick = () => setShift(0);
$('keyEasy').onclick = () => setShift(easiestShift(songKey));
function composeRaw(pt = part) {
  if (!layer) return song;
  const notes = layerNotes(pt, layer.notes, song.notes, layer.chords);
  const sc = { ...song, notes, chords: layer.chords, lyrics: layer.lyrics?.length ? layer.lyrics : song.lyrics };
  // bar lines start where the chords change (the beat grid from the recording doesn't know where bar 1 is);
  // chords heard in the notes themselves are no surer guide than beats.js, which already found bar 1
  const g = layer.heard && song.meter?.auto ? null : rephase(song.beats, layer.chords, song.meter?.bpb || 4);
  if (g) { sc.bars = g.bars; sc.beats = g.beats; }
  if (!notes.length) return song;
  [sc.lo, sc.hi] = pitchRange(notes);
  sc.duration = maxEnd(notes, song.duration);
  return sc;
}
// ---------- note edits: Edit mode ----------
// Edit (in the toolbar) pauses the song; tap a note to select it (then Remove, or move it to the other hand), tap an
// empty spot to add a note there. Save keeps the changes, Cancel puts back what you had when you started.
// Edits are kept per song and per Part (in localStorage) on top of the original, which is never changed:
// Notes: Original in the gear switches back to it (and My edits to the edited version) at any time.
const noteKey = (n) => n.key || (n.p0 ?? n.p) + '@' + (n.t0 ?? n.t).toFixed(3); // key: the edit that moved this note to the other hand
const editsKey = () => song && 'player.edits:' + song.title + ':' + (layer ? part : 'full');
function loadEdits() {
  try {
    const o = JSON.parse(localStorage[editsKey()] || '{}');
    return { del: o.del || [], add: o.add || [], hand: o.hand || {}, fing: o.fing || {}, off: !!o.off };
  } catch { return { del: [], add: [], hand: {}, fing: {}, off: false }; }
}
const hasEdits = (e) => e.del.length || e.add.length || Object.keys(e.hand).length || Object.keys(e.fing || {}).length;
/** Your own finger numbers (Edit > Finger) over the suggested ones. */
function fingerEdits(notes) {
  const e = song ? loadEdits() : null;
  if (!e || e.off || !Object.keys(e.fing).length) return;
  for (const n of notes) {
    const k = noteKey(n);
    let f = e.fing[k];
    if (f == null) for (const [kk, ff] of Object.entries(e.fing)) { const [p, t] = kk.split('@'); if (+p === (n.p0 ?? n.p) && Math.abs(+t - (n.t0 ?? n.t)) < 0.06) { f = ff; break; } }
    if (f != null) { n.f = f; n.myF = true; }
  }
}
function saveEdits(e) {
  const k = editsKey(); if (!k) return;
  if (!hasEdits(e)) storeDel(k); else storeSet(k, JSON.stringify(e));
  notesUI();
}
function withEdits(sc) {
  const e = song ? loadEdits() : null;
  if (!e || e.off || !hasEdits(e)) return sc;
  // an edit finds its note by pitch and time, give or take 60 ms (a chord part rebuilt from the recording
  // can move its notes a little)
  const near = (keys) => {
    const m = new Map();
    for (const k of keys) { const [p, t] = k.split('@'); (m.get(+p) || m.set(+p, []).get(+p)).push({ t: +t, k }); }
    return (n) => m.get(n.p)?.find((x) => Math.abs(x.t - n.t) < 0.06)?.k;
  };
  const isDel = near(e.del), handOf = near(Object.keys(e.hand));
  const notes = sc.notes.filter((n) => !n.added && !isDel(n))
    .map((n) => { const k = handOf(n); return k ? { ...n, hand: e.hand[k], key: k } : n; })
    .concat(e.add.map((n) => ({ ...n, added: true })));
  notes.sort((a, b) => a.t - b.t || a.p - b.p);
  const out = { ...sc, notes };
  if (notes.length) {
    [out.lo, out.hi] = pitchRange(notes);
    out.duration = maxEnd(notes, sc.duration);
  }
  return out;
}
/** The note drawn at (x, y) in the falling-notes area, or null. Same geometry as render.js. */
function noteAtPoint(x, y) {
  // a finger is wide: a tap up to 16 px off a note (8 px to the side) still picks it, the nearest one wins
  const rollH = H - keyH, pps = rollH / lookahead, yOf = (t) => rollH - (t - engine.time) * pps;
  const TY = 16, TX = 8;
  let best = null, bestD = Infinity;
  for (const n of engine.score.notes) {
    const bot = yOf(n.t), top = Math.min(bot - 4, yOf(n.t + n.d));
    if (bot < y - TY || (bothView && bot < sheetH(H))) break; // later notes are all higher up
    if (top > y + TY || engine.hands[n.hand] === 'hide') continue;
    const k = lay.keys.get(n.p);
    if (!k) continue;
    const dx = x < k.x ? k.x - x : x > k.x + k.w ? x - k.x - k.w : 0;
    const dy = y < top ? top - y : y > bot ? y - bot : 0;
    if (dx > TX || dy > TY) continue;
    const d = dx + dy - (k.black && !dx && !dy ? 0.5 : 0); // black-key notes are drawn on top
    if (d < bestD) { best = n; bestD = d; }
  }
  return best;
}
/** The key lane under x (black keys win where they overlap white ones). */
function laneAt(x) {
  let white = null;
  for (const [p, k] of lay.keys) {
    if (x < k.x || x > k.x + k.w) continue;
    if (k.black) return p;
    white = p;
  }
  return white;
}
let editing = null; // { start: edits when Edit was pressed, undo: [earlier edits], sel: key of the selected note }
const HANDS = { R: 'right hand', L: 'left hand' };
function startEdit() {
  if (!song || !engine) { toast('Open a song to edit its notes.'); return; }
  engine.playing = false; piano.stopAll();
  const e = loadEdits();
  if (e.off) { e.off = false; saveEdits(e); refresh(compose()); } // editing works on your version
  editing = { start: snapshot(), undo: [], sel: null, chord: null, chordNew: null, cut: null, cutSel: null };
  pop('opts', false);
  const cut = loadCuts().length;
  if (keyShift || cut) refresh(compose()); // the whole song, in its own key
  if (keyShift) toast(`Editing in the song's own key (${songKey?.name || 'original'}). It moves back when you're done.`);
  else if (cut) toast('The whole song shows while you edit; the measures you cut are marked.');
  editUI();
  if (keyZoom === 'laptop') updateKeyLayout(); // notes are edited over a piano
  keyBarUI();
}
function endEdit(keep) {
  if (!editing) return;
  if (!keep) restoreSnapshot(editing.start);
  const cutsBefore = JSON.stringify(JSON.parse(editing.start).x || []), cutsAfter = JSON.stringify(loadCuts());
  editing = null;
  if (keyShift || loadCuts().length || engine.score.cuts) refresh(compose());
  editUI();
  if (keyZoom === 'laptop') updateKeyLayout();
  keyBarUI();
  const cut = loadCuts().reduce((n, c) => n + c.b - c.a, 0);
  toast(!keep ? 'Changes undone.'
    : cutsBefore !== cutsAfter ? (cut ? `Saved: the song is now ${fmt(engine.score.duration)} long. Edit shows the cuts again, to put any back.` : 'Saved: the whole song is back.')
    : 'Changes saved. Switch back to the original any time: ⚙︎ > Notes.');
}
function change(fn, sel = editing.sel) {
  editing.undo.push(snapshot());
  editing.chord = null; editing.chordNew = null;
  const e = loadEdits();
  fn(e);
  saveEdits(e);
  editing.sel = sel;
  refresh(compose());
  editUI();
}
const selected = () => editing?.sel && engine.score.notes.find((n) => noteKey(n) === editing.sel);
function editTap(x, y) {
  if (editing.cut) return cutTap(x, y);
  if (sheetView && (!bothView || y < sheetH(H))) { // sheet music: the nearest note head within a finger's width
    let best = null, bd = 22;
    for (const h of sheetHits) { const d = Math.hypot(h.x - x, h.y - y); if (d < bd) { bd = d; best = h.notes[0]; } }
    editing.ghost = null; editing.chord = null;
    editing.sel = best && editing.sel !== noteKey(best) ? noteKey(best) : null;
    editUI(); return;
  }
  // a chord name on the right edge: select it, to rename or remove it
  const c = chordAtPoint(x, y);
  if (c) {
    editing.sel = null; editing.ghost = null; editing.chordNew = null;
    editing.chord = editing.chord != null && Math.abs(editing.chord - c.t) < 0.01 ? null : c.t;
    if (editing.chord != null) $('editChordName').value = c.label || c.name;
    editUI(); return;
  }
  if (editing.chord != null || editing.chordNew != null) { editing.chord = null; editing.chordNew = null; editUI(); return; }
  const n = noteAtPoint(x, y);
  editing.ghost = null;
  if (n) { editing.sel = editing.sel === noteKey(n) ? null : noteKey(n); editUI(); return; }
  if (editing.sel) { editing.sel = null; editUI(); return; } // a tap off the selected note just lets go of it
  // an empty spot: show where the new note would go; it's only added when you press Add note
  const p = laneAt(x);
  if (p == null) return;
  const rollH = H - keyH, pps = rollH / lookahead;
  let t = engine.time + (rollH - y) / pps;
  // snap to the nearest half beat when the song has beats, and last one beat
  const beats = (engine.score.beats || []).map((b) => b.t);
  let d = 0.5;
  if (beats.length > 2) {
    let i = beats.findIndex((b) => b > t); if (i < 1) i = 1;
    const len = beats[i] - beats[i - 1] || 0.5;
    const half = Math.round((t - beats[i - 1]) / (len / 2));
    t = beats[i - 1] + half * (len / 2);
    d = len;
  }
  t = Math.max(0, +t.toFixed(3));
  editing.ghost = { t, d, p, v: 0.7, hand: p >= 60 ? 'R' : 'L' };
  piano.play(p, 0.4, 0.7);
  editUI();
}
$('editAdd').onclick = () => {
  const a = editing?.ghost; if (!a) return;
  editing.ghost = null;
  change((e) => e.add.push(a), noteKey(a));
};
// Finger: your own finger number for the selected note (Auto = the suggested one again)
for (const b of document.querySelectorAll('#editFing button')) b.onclick = () => {
  const n = selected(); if (!n) return;
  const k = noteKey(n), f = +b.dataset.f;
  change((e) => { if (f) e.fing[k] = f; else delete e.fing[k]; });
  if (!fingers) toast('Finger numbers are off: turn them on in ⚙ to see them.');
};
$('editRemove').onclick = () => {
  const n = selected(); if (!n) return;
  const k = noteKey(n);
  change((e) => {
    if (n.added) e.add = e.add.filter((a) => noteKey(a) !== k);
    else { e.del.push(k); delete e.hand[k]; }
  }, null);
};
$('editHand').onclick = () => {
  const n = selected(); if (!n) return;
  const k = noteKey(n), to = n.hand === 'R' ? 'L' : 'R';
  change((e) => {
    if (n.added) { const a = e.add.find((x) => noteKey(x) === k); if (a) a.hand = to; }
    else {
      const orig = composeRaw().notes.find((x) => x.p === n.p && Math.abs(x.t - n.t) < 0.06);
      if (orig && orig.hand === to) delete e.hand[k]; else e.hand[k] = to;
    }
  });
};
$('editUndo').onclick = () => {
  if (!editing?.undo.length) return;
  restoreSnapshot(editing.undo.pop());
  editing.ghost = null;
  editing.sel = null; editing.chord = null; editing.chordNew = null;
  if (editing.cut) editing.cut = { sel: null };
  editUI();
};
$('editChordBtn').onclick = () => { // "Add chord here" at the spot tapped
  const gh = editing?.ghost; if (!gh) return;
  editing.chordNew = gh.t; editing.ghost = null;
  const cur = (engine.score.chords || []).find((c) => c.t <= gh.t && gh.t < c.t + c.d);
  $('editChordName').value = cur ? cur.label || cur.name : '';
  editUI(); $('editChordName').focus();
};
$('editChordSet').onclick = setChordFromInput;
$('editChordName').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); setChordFromInput(); } };
$('editChordDel').onclick = () => {
  const t = editing?.chord; if (t == null) return;
  changeChords((ce) => { ce[t.toFixed(3)] = ''; }, null);
};
// Cut measures: tap a measure, then another to take in the ones between, then Delete. A cut is marked; tap it
// to put it back. Bars are those of the version you see (Edit shows the whole song).
function cutTap(x, y) {
  let t;
  const sh = sheetView ? sheetH(H) : 0;
  if (sheetView && y < sh) {
    if (!sheetX.t) return;
    t = sheetX.t(x);
  } else { // falling notes (under the sheet music, they're a strip at the same speed)
    const rollH = H - keyH - sh;
    if (y - sh > rollH || rollH < 2) return;
    t = engine.time + (rollH - (y - sh)) / ((H - keyH) / lookahead);
  }
  const c = cutAt(t, loadCuts());
  if (c) { editing.cutSel = null; editing.cut = { put: c }; editUI(); return; }
  const list = cutMeasures(), m = measureAt(list, t);
  if (m < 0) return;
  const s = editing.cut.sel;
  if (!s) editing.cut = { sel: { i: m, j: m } };
  else if (s.i === s.j && s.i === m) editing.cut = { sel: null };
  else editing.cut = { sel: { i: Math.min(s.i, m), j: Math.max(s.j, m) } };
  editing.cut.list = list;
  editUI();
}
const cutMeasures = () => measures(engine.score.bars, engine.score.duration, engine.barLen);
/** The measures selected or the cut tapped, as time bands for draw()/drawStaff(), plus the cuts. */
function cutBands() {
  if (!editing) return null;
  const bands = loadCuts().map((c) => ({ a: c.a, b: c.b, kind: 'cut', on: editing.cut?.put && Math.abs(editing.cut.put.a - c.a) < 1e-3 }));
  const s = editing.cut?.sel, list = editing.cut?.list;
  if (s && list) bands.push({ a: list[s.i].a, b: list[s.j].b, kind: 'sel' });
  return bands.length ? bands : null;
}
$('editCut').onclick = () => {
  if (!editing) return;
  editing.sel = null; editing.ghost = null; editing.chord = null; editing.chordNew = null;
  editing.cut = editing.cut ? null : { sel: null };
  if (editing.cut && engine.loop) { // a loop is set: start with its measures
    const list = cutMeasures(), i = measureAt(list, engine.loop.a + 0.01), j = measureAt(list, engine.loop.b - 0.01);
    if (i >= 0 && j >= i) editing.cut = { sel: { i, j }, list };
  }
  editUI();
};
$('editCutDel').onclick = () => {
  const s = editing?.cut?.sel, list = editing?.cut?.list; if (!s || !list) return;
  const a = list[s.i].a, last = s.j === list.length - 1;
  const b = last ? list[s.j].b + 3600 : list[s.j].b; // the last measure: the rest of the recording goes too
  if (s.i === 0 && last) { toast('That\'s the whole song: keep at least one measure.'); return; }
  const label = measuresLabel(list, s.i, s.j);
  changeCuts((cuts) => cuts.push({ a, b }));
  toast(`Cut ${label}. Tap the mark to put it back; Save keeps it.`);
};
$('editCutPut').onclick = () => {
  const c = editing?.cut?.put; if (!c) return;
  changeCuts((cuts) => cuts.splice(0, cuts.length, ...cuts.filter((x) => Math.abs(x.a - c.a) > 1e-3)));
};
function changeCuts(fn) {
  editing.undo.push(snapshot());
  const cuts = loadCuts();
  fn(cuts);
  saveCuts(cuts);
  editing.cut = { sel: null };
  editing.sel = null; editing.ghost = null;
  editUI();
}
$('editSave').onclick = () => endEdit(true);
$('editCancel').onclick = () => endEdit(false);
$('editBtn').onclick = () => {
  if (editing) return endEdit(true);
  startEdit();
};
function editUI() {
  $('editBar').hidden = !editing;
  $('editBtn').classList.toggle('on', !!editing);
  document.body.classList.toggle('editing', !!editing);
  if (!editing) return;
  const cm = editing.cut;
  $('editCut').classList.toggle('on', !!cm);
  $('editCut').textContent = cm ? 'Done cutting' : '✂ Cut measures';
  $('editCutDel').hidden = !cm?.sel; $('editCutPut').hidden = !cm?.put;
  if (cm) {
    $('editChordName').hidden = $('editChordSet').hidden = $('editChordDel').hidden = $('editChordBtn').hidden = true;
    $('editAdd').hidden = $('editRemove').hidden = $('editHand').hidden = $('editFing').hidden = true;
    $('editUndo').disabled = !editing.undo.length;
    const n = cm.sel ? cm.sel.j - cm.sel.i + 1 : 0;
    if (cm.sel) $('editCutDel').textContent = `Delete ${n} measure${n > 1 ? 's' : ''}`;
    $('editWhat').textContent = cm.put ? 'Cut measures: put them back in the song?'
      : cm.sel ? `${measuresLabel(cm.list, cm.sel.i, cm.sel.j)[0].toUpperCase()}${measuresLabel(cm.list, cm.sel.i, cm.sel.j).slice(1)} selected. Tap another measure to select up to it.`
      : 'Tap a measure to cut, then another to take in the ones between. Drag to move through the song.';
    return;
  }
  const n = selected(), gh = editing.ghost;
  const ch = editing.chord != null ? (engine.score.chords || []).find((c) => Math.abs(c.t - editing.chord) < 0.01) : null;
  const chordRow = !!ch || editing.chordNew != null;
  $('editChordName').hidden = $('editChordSet').hidden = !chordRow;
  $('editChordDel').hidden = !ch;
  $('editChordBtn').hidden = !gh;
  $('editChordSet').textContent = ch ? 'Change' : 'Add chord';
  if (chordRow) {
    $('editWhat').textContent = ch ? `Chord ${ch.label || ch.name}${ch.label && ch.label !== ch.name ? ' (sounds ' + ch.name + ')' : ''}:` : 'New chord here:';
    $('editAdd').hidden = $('editRemove').hidden = $('editHand').hidden = $('editFing').hidden = true;
    $('editUndo').disabled = !editing.undo.length;
    return;
  }
  $('editWhat').textContent = n
    ? `${noteName(n.p)} · ${HANDS[n.hand]}${n.added ? ' · added by you' : n.src ? ' · from ' + PARTS[n.src] : ''}`
    : gh ? `New note ${noteName(gh.p)} (${HANDS[gh.hand]}) here?`
    : sheetView ? 'Tap a note to change it or set its finger. Drag sideways to move through the song. (Add notes in the falling-notes view.)'
    : 'Tap a note to change it, an empty spot to add one, or a chord name on the right to change it. Drag to move through the song.';
  $('editAdd').hidden = !gh;
  $('editRemove').hidden = !n;
  $('editHand').hidden = !n;
  $('editFing').hidden = !n;
  if (n) for (const b of document.querySelectorAll('#editFing button')) b.classList.toggle('on', +b.dataset.f === (n.myF ? n.f : 0));
  if (n) $('editHand').textContent = 'Move to ' + HANDS[n.hand === 'R' ? 'L' : 'R'];
  $('editUndo').disabled = !editing.undo.length;
}
// Notes (in the gear): your edited version or the original, for songs you've changed
function notesUI() {
  const e = song ? loadEdits() : null;
  $('notesRow').hidden = !e || !hasEdits(e);
  if (e) $('notesSel').value = e.off ? 'orig' : 'mine';
}
$('notesSel').onchange = () => {
  const e = loadEdits(); e.off = $('notesSel').value === 'orig';
  storeSet(editsKey(), JSON.stringify(e));
  refresh(compose());
};
$('notesReset').onclick = () => {
  if (!confirmReset()) return;
  saveEdits({ del: [], add: [], hand: {}, off: false });
  refresh(compose());
};
function confirmReset() {
  if (confirmReset.armed) { confirmReset.armed = false; $('notesReset').textContent = 'Delete my edits'; return true; }
  confirmReset.armed = true; $('notesReset').textContent = 'Tap again to delete';
  setTimeout(() => { confirmReset.armed = false; $('notesReset').textContent = 'Delete my edits'; }, 3000);
  return false;
}

function partUI() {
  if (part !== 'full' && !(song && layer)) part = 'full';
  verUI();
}

// Version: one song at several levels, easiest first. A version is a Part (chords / chords + fills / the
// transcription) plus a Simplify level, kept per song. Moving the fine-tune slider gives a custom version.
const VERSIONS = [
  { k: 'chords', label: 'Chords only', part: 'chords', simp: 0, layer: true, desc: 'Just the chords, in both hands' },
  { k: 'melody', label: 'Melody + bass', part: 'full', simp: 100, desc: 'One note at a time in each hand' },
  { k: 'fills', label: 'Chords + fills', part: 'fills', simp: 0, layer: true, desc: 'The chords, plus the tune and runs from the recording' },
  { k: 'easier', label: 'Easier', part: 'full', simp: 50, desc: 'Smaller chords; quiet, very short and crowded notes left out' },
  { k: 'full', label: 'Full song', part: 'full', simp: 0, desc: 'Every note, as transcribed' },
];
const versionsHere = () => VERSIONS.filter((v) => !v.layer || (song && layer));
const curVersion = () => versionsHere().find((v) => v.part === part && v.simp === +$('simplify').value) || null;
function verLabel() {
  const v = curVersion();
  const inKey = keyShift && songKey ? ' · in ' + keyLabel(transposeKey(songKey, keyShift)) : '';
  if (v) return v.label + inKey;
  return (part === 'full' ? 'Full song' : MODES[part]) + ' · fewer notes' + inKey;
}
function noteCount(v) {
  const base = song ? (layer ? composeRaw(v.part) : song) : original;
  return base ? simplify(withoutSources(base), v.simp).notes.length : 0;
}
function verUI() {
  $('verVal').textContent = verLabel();
  if ($('verMenu').hidden) return;
  keyUI();
  const cur = curVersion(), list = $('verList');
  list.textContent = '';
  // easiest (fewest notes) first; Full song always last
  const vs = versionsHere().map((v) => ({ v, n: noteCount(v) }));
  vs.sort((x, y) => (x.v.k === 'full') - (y.v.k === 'full') || x.n - y.n);
  for (const { v, n } of vs) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = v === cur ? 'on' : '';
    b.innerHTML = '<b></b><i></i><span></span>';
    b.querySelector('b').textContent = v.label;
    b.querySelector('i').textContent = n + ' notes';
    b.querySelector('span').textContent = v.desc;
    b.onclick = () => setVersion(v.k);
    list.append(b);
  }
  if (!cur) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'on';
    b.innerHTML = '<b></b><i></i><span>Your own level: set with the slider below</span>';
    b.querySelector('b').textContent = verLabel();
    b.querySelector('i').textContent = (engine?.score.notes.length ?? 0) + ' notes';
    list.append(b);
  }
  $('verChords').hidden = !song || !!layer;
}
function setVersion(k) {
  const v = versionsHere().find((x) => x.k === k);
  if (!v) return false;
  part = v.part;
  if (song) storeSet(partKey(), part);
  $('simplify').value = v.simp;
  storeSet(simpKey(), String(v.simp));
  verUI();
  if (engine && original) refresh(song ? compose() : original);
  onrampUI();
  return true;
}
// for the Songs drawer (later): the versions of the open song, and a way to pick one
window.__versions = () => versionsHere().map((v) => ({ key: v.k, label: v.label, desc: v.desc, notes: noteCount(v), current: v === curVersion() }));
window.__setVersion = setVersion;
$('verChords').onclick = () => { menu(null); $('chordsBtn').click(); };

// small menus under the header chips (Version, You play): one open at a time, a tap elsewhere closes it
function menu(id) {
  for (const [m, b] of [['verMenu', 'verBtn'], ['youMenu', 'youBtn']]) {
    const open = m === id;
    $(m).hidden = !open; $(b).classList.toggle('on', open);
    if (!open) continue;
    const r = $(b).getBoundingClientRect(), w = $(m).offsetWidth;
    $(m).style.top = Math.round(r.bottom + 6) + 'px';
    $(m).style.left = Math.round(Math.max(8, Math.min(r.left, innerWidth - w - 8))) + 'px';
  }
  verUI(); youUI();
}
$('verBtn').onclick = () => menu($('verMenu').hidden ? 'verMenu' : null);
$('youBtn').onclick = () => menu($('youMenu').hidden ? 'youMenu' : null);
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest?.('.pop.menu,.chip.menu')) menu(null);
});
addEventListener('keydown', (e) => { if (e.key === 'Escape') menu(null); });
addEventListener('resize', () => menu(null));

// You play: which hands, and whether the music waits for you (was two chips: You play and Mode)
const YOU_HANDS = { right: 'Right hand', left: 'Left hand', both: 'Both hands', listen: 'Just listen' };
function youUI() {
  const h = $('hands').value, wait = $('wait').checked;
  const micTag = micListening && h !== 'listen' ? ' · 🎤' : '';
  $('youVal').textContent = h === 'listen' ? YOU_HANDS[h] : YOU_HANDS[h] + ' · ' + (wait ? 'Wait for me' : 'Play along') + micTag;
  for (const b of $('youHands').children) b.classList.toggle('on', b.dataset.v === h);
  for (const b of $('youMode').children) b.classList.toggle('on', (b.dataset.v === 'wait') === wait);
  for (const b of $('youOther').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === $('other').value);
  for (const b of $('youZoomSeg').children) b.classList.toggle('on', b.dataset.v === $('keyZoom').value);
  $('youHow').hidden = h === 'listen';
  $('youOther').hidden = h !== 'right' && h !== 'left';
}
for (const b of $('youHands').children) b.onclick = () => { $('hands').value = b.dataset.v; keyPan = 0; handsToRL(); };
for (const b of $('youMode').children) b.onclick = () => { $('wait').checked = b.dataset.v === 'wait'; applyControls(); };
for (const b of $('youOther').querySelectorAll('button')) b.onclick = () => { $('other').value = b.dataset.v; handsToRL(); };
for (const b of $('youZoomSeg').children) b.onclick = () => setKeyZoom(b.dataset.v);
function setKeyZoom(v) {
  for (const c of [...lapDown.keys()]) laptopRelease(c);
  if (v === 'laptop' && keyZoom !== 'laptop') $('fingers').checked = $('handGuide').checked = true; // what it's for (each has its own switch in the gear)
  $('keyZoom').value = v; keyPan = 0;
  applyControls();
  $('laptopBtn').classList.toggle('on', v === 'laptop');
}
/** Swap the notes in place (part or Simplify changed): same song, same spot, backing keeps playing. */
function refresh(score) {
  if (!engine) return present(score);
  original = score;
  const playing = engine.playing;
  const sc = playable(original);
  // the same spot in the music when cuts come or go (Edit shows the whole song)
  const was = engine.score.cuts || [], now = sc.cuts || [];
  const move = (x) => (was === now || x < 0 ? x : toCut(fromCut(x, was), now));
  const t = move(engine.time);
  let loop = engine.loop && { a: move(engine.loop.a), b: move(engine.loop.b) };
  if (loop && loop.b - loop.a < 0.25) loop = null;
  backing.setCuts(now);
  assignFingers(sc.notes);
  fingerEdits(sc.notes);
  piano.stopAll();
  engine.load(sc);
  engine.loop = loop;
  engine.seek(t);
  engine.playing = playing;
  $('seek').max = sc.duration.toFixed(2);
  simpLabel(sc);
  lyricKey = null;
  buildMap(true);
  resize();
}
function present(score) {
  original = score;
  score = playable(score);
  assignFingers(score.notes);
  fingerEdits(score.notes);
  simpLabel(score);
  piano.stopAll();
  backing.clear(); // a new song: its own backing tracks (if any) come with setBacking
  backing.setCuts(score.cuts || []);
  if (!engine) engine = new Engine(score, { play: handPlay, click: (down) => piano.click(down) });
  else engine.load(score);
  applyControls();
  $('title').textContent = score.title;
  document.title = score.title + ' · Keys';
  $('seek').max = score.duration.toFixed(2);
  lyricKey = null;
  $('lyricSync').hidden = true;
  keyPan = 0;
  engine.onLoop = (p) => { coachPass(p); alongResult(p, 'Loop'); };
  engine.onEnd = (p) => { alongResult(p, 'Song'); if (song) resume.save(localStorage, resumeKey(), null); };
  notesUI();
  buildMap(false);
  resize();
  say('');
}

async function loadBytes(name, bytes) {
  webName = null;
  try { show(await openFile(name, bytes)); } catch (e) { say(e.message, 1); }
}

async function loadFromQuery() {
  const q = new URLSearchParams(location.search);
  if (q.get('from') === 'last' && localStorage['midimaker.last']) {
    const b64 = localStorage['midimaker.last'];
    await loadBytes(localStorage['midimaker.lastName'] || 'two_hands.mid', Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    const tpl = localStorage['midimaker.lastAudio']; // set by the Make MIDI page when the server kept the stems
    if (tpl) backing.set(Object.fromEntries(Object.keys(TRACKS).map((t) => [t, tpl.replace('{track}', t)])));
    return;
  }
  if (q.get('midi') || q.get('file')) {
    const raw = q.get('midi') || q.get('file');
    say('Loading…');
    try {
      const u = new URL(raw, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http(s) links can be loaded.');
      const r = await fetch(u.href);
      if (!r.ok) throw new Error('Could not download that file (HTTP ' + r.status + ').');
      return loadBytes(decodeURIComponent(u.pathname.split('/').pop() || '') || 'song.mid', new Uint8Array(await r.arrayBuffer()));
    } catch (e) { return say(e.message, 1); }
  }
  // Inside the iOS app, if the app is immediately reopening the user's last library song, skip flashing the demo/tour.
  if (window.__appWillOpenSong && localStorage['keys.welcomed']) {
    say('Opening your last song…');
    setTimeout(() => {
      if (!engine) {
        const lastSess = loadLastSession();
        openDemo(false, lastSess?.demoId || 'prelude', { autoResume: true });
      }
    }, 2500);
    return;
  }
  // First-time user: launch the warm interactive tour straight into Learn 1 of Bach's Prelude in C.
  if (!localStorage['keys.welcomed']) {
    startTour();
    return;
  }
  // Returning user (web, or iOS without a saved library song): restore where they were last.
  const lastSess = loadLastSession();
  if (lastSess?.demoId) {
    openDemo(false, lastSess.demoId, { autoResume: true });
    return;
  }
  if (web && lastSess?.web) {
    const has = await weblib.list().then((l) => l.some((x) => x.name === lastSess.web)).catch(() => false);
    if (has) return openWebSong(lastSess.web, { autoResume: true });
  }
  openDemo(false, 'prelude', { autoResume: true });
}

/** Open the built-in 5-minute demo in zoomed right-hand practice mode. */
function openDemo(startChunk = false, id = 'prelude', opts = {}) {
  currentDemoId = id; webName = null;
  const sc = makeDemo(id);
  // On first launch (or when explicitly starting the demo), focus tightly on the right hand for iPad touchscreen play
  let savedZoom = null;
  try { savedZoom = JSON.parse(localStorage['player.settings'] || '{}').keyZoom; } catch {}
  if (startChunk || !savedZoom) {
    if (keyZoom !== 'laptop') $('keyZoom').value = keyZoom = 'focus';
    keyPan = 0;
  }
  if (startChunk) {
    $('hands').value = 'right';
    $('wait').checked = true;
    handsToRL();
  }
  show(sc, opts);
  if (startChunk && map.length) {
    if (sel !== 0) selectPart(0);
    if (engine && !engine.playing) togglePlay();
  }
}

// ---------- warm first-time intro tour (straight into Learn 1 of Bach's Prelude in C) ----------
const TOUR_STEPS = [
  {
    eyebrow: 'Welcome to Keys · 1 of 3',
    title: 'Play Bach’s Prelude in C in 5 minutes',
    body: 'No piano needed — play right on the screen, or connect a keyboard. Keys zooms into one hand at a time and breaks the piece into bite-sized chunks.',
    pills: true,
    hint: '',
    next: 'Quick tour →',
    showJump: true,
  },
  {
    eyebrow: 'Falling notes · 2 of 3',
    title: 'Follow the teal bars down to the keys',
    body: 'Teal bars drop toward your right hand — tap each key as its bar meets the glowing line. Keys plays Bach’s gentle left hand underneath automatically.',
    pills: false,
    hint: 'Look at the first 3 teal bars above the keys: G4, C5, E5 — one finger at a time.',
    next: 'Next: Hand & fingers →',
    showJump: false,
  },
  {
    eyebrow: 'Hand & fingers · 3 of 3',
    title: 'Match the hand shadow & tap the glowing key',
    body: 'The translucent hand shows a relaxed posture (1 = thumb, 5 = pinky). With Wait for me on, the music patiently waits for every note — you’re already in Learn 1!',
    pills: false,
    hint: 'Try tapping the glowing amber key right now — finger 1 (thumb) on G4!',
    next: 'Got it — keep playing',
    showJump: false,
  },
];
// the same tour on a laptop's keyboard
const TOUR_LAPTOP = [
  { body: 'No piano needed: rest your hands as if to type, fingers on A S D F and J K L ;, thumbs on the space bar. Each finger keeps its own key and plays the notes it would play on a piano. For a black key, the same finger goes one row up.' },
  { title: 'Follow the teal bars down to your keys',
    body: 'Each bar falls to the key that plays it, with its letter on it. Press the key as its bar meets the glowing line. Keys plays Bach’s gentle left hand underneath automatically.',
    hint: 'Look at the first 3 teal bars: one finger each, left to right.' },
  { title: 'Put your hand where the shadow hand is',
    body: 'The see-through hand shows which finger goes on which key (1 = thumb, 5 = little finger). With Wait for me on, the music waits for every note, so take your time.',
    hint: 'Press the glowing amber key now, with your thumb!' },
];
let tourSavedCount = null;
function startTour() {
  pop('opts', false);
  menu(null);
  $('news').hidden = true;
  currentDemoId = 'prelude';
  // Warm, uncluttered setup for a first-time user: Falling notes + zoomed Right hand + Finger numbers + Hand shadow
  $('view').value = 'falling';
  if (keyZoom !== 'laptop') $('keyZoom').value = keyZoom = 'focus';
  $('hands').value = 'right';
  $('other').value = 'auto';
  $('wait').checked = true;
  $('fingers').checked = true;
  $('handGuide').checked = true;
  keyPan = 0;
  handsToRL();
  show(makeDemo('prelude'));
  if (map.length) {
    if (sel !== 0) selectPart(0);
    // Keep the coach card tucked away while the tour card is open so nothing overlaps
    $('coach').hidden = true;
    engine.seek(0);
    engine.playing = false;
    piano.stopAll();
  }
  tourStep = 0;
  renderTour();
}
async function renderTour() {
  if (tourStep < 0 || tourStep >= TOUR_STEPS.length) { $('welcome').hidden = true; return; }
  const st = { ...TOUR_STEPS[tourStep], ...(keyZoom === 'laptop' ? TOUR_LAPTOP[tourStep] : null) };
  $('welcome').hidden = false;
  $('tourEyebrow').textContent = st.eyebrow;
  $('tourTitle').textContent = st.title;
  $('tourBody').textContent = st.body;
  $('tourPills').hidden = !st.pills;
  $('tourHint').hidden = !st.hint;
  if (st.hint) $('tourHint').textContent = st.hint;
  $('tourBack').hidden = tourStep === 0;
  $('tourJump').hidden = !st.showJump;
  $('welcomeSongs').hidden = tourStep > 0;
  $('welcomeOk').textContent = st.next;
  [...$('tourDots').children].forEach((d, i) => d.classList.toggle('on', i === tourStep));
  if (engine && map.length) {
    if (sel !== 0) { selectPart(0); $('coach').hidden = true; }
    if (tourStep === 0 || tourStep === 1) {
      engine.playing = false;
      piano.stopAll();
      // Position right at beat 0 so the first rolling G4-C5-E5 bars sit visibly above the keys
      engine.seek(0);
    } else if (tourStep === 2) {
      // Immediately engage them in Learn 1: glide right into the first waiting right-hand note (G4) without count-in delay
      if (tourSavedCount == null) tourSavedCount = $('count').checked;
      engine.countIn = false;
      engine.seek(0.12);
      await piano.start();
      backing.unlock();
      engine.playing = true;
    }
  }
}
function finishTour({ play = true, openSongs = false, celebrated = false } = {}) {
  tourStep = -1;
  $('welcome').hidden = true;
  storeSet('keys.welcomed', '1');
  storeSet('keys.news', NEWS_VERSION);
  if (tourSavedCount != null) { engine && (engine.countIn = tourSavedCount); tourSavedCount = null; }
  if (openSongs) {
    if (engine) { engine.playing = false; piano.stopAll(); }
    if (web) webSongs(true); else window.webkit?.messageHandlers?.midi?.postMessage('songs');
    return;
  }
  if (engine && map.length) {
    if (sel !== 0) selectPart(0);
    $('coach').hidden = false;
    coachMini(true); // compact pill at top-right so falling notes & tall keys stay wide open
    if (play && !engine.playing) {
      const wasCount = engine.countIn;
      engine.countIn = false;
      togglePlay().then(() => { if (engine) engine.countIn = wasCount; });
    }
  }
  // Notify the iOS app so reopening returns right back to Prelude in C (until they pick another song)
  try { window.webkit?.messageHandlers?.midi?.postMessage({ type: 'lastSong', title: engine?.score?.title || 'Prelude in C - Bach' }); } catch {}
  keepSpot(true);
  saveLastSession();
  if (celebrated) toast('Nice! Keep following the glowing keys — you’re playing Bach’s Prelude in C.');
}
$('tourSkip').onclick = () => finishTour({ play: false });
$('tourJump').onclick = () => finishTour({ play: true });
$('tourBack').onclick = () => { if (tourStep > 0) { tourStep--; renderTour(); } };
$('welcomeOk').onclick = () => {
  if (tourStep >= 0 && tourStep < TOUR_STEPS.length - 1) { tourStep++; renderTour(); }
  else finishTour({ play: true });
};
$('welcomeSongs').onclick = () => finishTour({ play: false, openSongs: true });
$('tourReplay').onclick = () => startTour();

$('file').onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  pop('opts', false);
  addFiles(files);
};
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', () => document.body.classList.remove('drop'));
addEventListener('drop', async (e) => {
  e.preventDefault(); document.body.classList.remove('drop');
  addFiles(await weblib.droppedFiles(e.dataTransfer));
});

// ---------- Songs in the web version (weblib.js): the built-in ones, and yours, kept in this browser ----------
const web = !window.__nativeMIDI;
/** Files picked or dropped: songs go in the list and the first (or only) one opens; any other file just opens. */
async function addFiles(files) {
  if (!files.length) return;
  const open1 = async (f) => loadBytes(f.name, new Uint8Array(await f.arrayBuffer()));
  const { songs, states, rest } = weblib.groupFiles(files);
  if (!web || !songs.length) { const f = songs[0]?.midi || rest[0]; return f ? open1(f) : say('No songs in there. Pick .mid files, or the folder they are in.', 1); }
  try {
    navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear them when space runs low
    let i = 0;
    for (const s of songs) { say(`Adding songs… ${++i} of ${songs.length}`); await weblib.save(s); }
    // your note edits, chord sheets, parts and progress from the app, where this browser has none of its own yet
    const parsed = [];
    for (const f of states) try { parsed.push(JSON.parse(await f.text())); } catch {}
    for (const [k, v] of Object.entries(weblib.songState(parsed))) if (localStorage[k] == null) storeSet(k, v);
    say('');
    if (songs.length > 1) { toast(`${songs.length} songs added.`); webSongs(true); } else openWebSong(songs[0].name);
  } catch (e) {
    console.warn(e);
    say('This browser could not keep the songs (' + (e?.name || 'storage') + '). Opening the first one.', 1);
    open1(songs[0].midi);
  }
}
let webOpening = 0, webName = null;
async function openWebSong(name, opts = {}) {
  const mine = ++webOpening;
  pop('webSongs', false);
  say('Opening ' + name + '…');
  try {
    const s = await weblib.get(name);
    if (!s) throw new Error('That song is not in this browser any more.');
    const score = await openFile(name + '.mid', s.midi);
    if (mine !== webOpening) return; // another song was picked meanwhile
    webName = name; // (the score keeps its own title: what you've saved about a song goes by that, as in the app)
    show(score, opts);
    webName = name; saveLastSession();
    weblib.played(name).catch(() => {});
    if (s.captions) setCaptions(s.captions);
    backing.set(s.tracks || {});
    if (s.tab) setSheet(s.tab, { keep: true });
  } catch (e) { say(e.message, 1); }
}
async function webSongs(open = $('webSongs').hidden) {
  pop('webSongs', open);
  if (!open) return;
  let mine = [];
  try { mine = await weblib.list(); } catch (e) { console.warn(e); }
  const row = (name, sub, go, del) => {
    const d = document.createElement('div'), b = document.createElement('button');
    d.className = 'wsong'; b.type = 'button'; b.onclick = go;
    b.append(Object.assign(document.createElement('b'), { textContent: name }), Object.assign(document.createElement('span'), { textContent: sub }));
    b.classList.toggle('on', webName === name || engine?.score.title === name);
    d.append(b);
    if (del) d.append(Object.assign(document.createElement('button'), { type: 'button', className: 'wdel', textContent: '✕', title: 'Remove from this browser', onclick: del }));
    return d;
  };
  const builtIn = new Set(DEMOS.map((d) => d.title));
  $('webMine').replaceChildren(...mine.filter((s) => !builtIn.has(s.name)).map((s) => row(s.name, [s.parts ? 'with the recording' : 'notes only', s.tab ? 'chords and lyrics' : ''].filter(Boolean).join(' · '),
    () => openWebSong(s.name), async () => { await weblib.remove(s.name); webSongs(true); })));
  $('webNone').hidden = !!$('webMine').childElementCount;
  $('webDemos').replaceChildren(...DEMOS.map((d) => row(d.title, d.subtitle, () => { webOpening++; pop('webSongs', false); openDemo(false, d.id, { autoResume: true }); })));
}
if (web) {
  $('songsBtn').hidden = false;
  $('songsBtn').onclick = $('title').onclick = () => webSongs();
  $('webClose').onclick = () => webSongs(false);
  $('file').multiple = true;
  $('webFiles').onchange = $('webFolder').onchange = (e) => { const files = [...e.target.files]; e.target.value = ''; addFiles(files); };
}

// ---------- chord sheets ----------
for (const [k, label] of Object.entries(STYLES)) $('chStyle').add(new Option(label, k));
function chordOpts() {
  return {
    style: $('chStyle').value, tempo: +$('chTempo').value || 0, beatsPerBar: +$('chBpb').value || 0,
    barsPerChord: +$('chLen').value || 1, transpose: +$('chShift').value || 0, useCapo: $('chCapo').checked,
  };
}
try {
  const o = JSON.parse(localStorage['player.chordOpts'] || '{}');
  // Dec 12: "Follow the song" became the default; everyone moves to it once (the older patterns stay in the list)
  if (!localStorage['player.chordStyle2']) { o.style = 'song'; localStorage['player.chordStyle2'] = '1'; localStorage['player.chordOpts'] = JSON.stringify(o); }
  $('chStyle').value = STYLES[o.style] ? o.style : 'song';
  if (o.tempo) $('chTempo').value = o.tempo;
  if (o.beatsPerBar) $('chBpb').value = o.beatsPerBar;
  if (o.barsPerChord) $('chLen').value = o.barsPerChord;
  if (o.useCapo === false) $('chCapo').checked = false;
} catch {}
let pendingUG = null; // a tab handed over from Ultimate Guitar (ugSheet), until its text is edited
function chordPreview() {
  let text = $('chordText').value;
  // pasted straight from UG (page source, its JSON, or [ch] markup): show the readable sheet instead
  if (/\[ch[\]\s]|\[syllable|js-store|"wiki_tab"|"lyrics"\s*:/.test(text)) {
    const ug = ugSheet(text);
    if (ug) { pendingUG = ug; $('chordText').value = text = ug.text; }
  }
  if (pendingUG && text !== pendingUG.text) pendingUG = null;
  $('chAlignRow').hidden = !song;
  $('chHeard').hidden = !song;
  $('chAlignName').textContent = song ? song.title : '';
  if (!text.trim()) { $('chordInfo').textContent = ''; $('chCapoN').textContent = ''; return; }
  const sh = parseSheet(text);
  const n = sh.lines.reduce((s, l) => s + l.bars.flat().length, 0);
  $('chCapoN').textContent = sh.capo ? '(capo ' + sh.capo + ')' : '';
  $('chordInfo').textContent = n ? `${n} chords in ${sh.lines.length} lines` + (sh.title ? ' · ' + sh.title : '')
    + (pendingUG?.timed ? ' · timed to the recording by Ultimate Guitar' : '') : 'No chords found yet';
}
function openChordDialog(text, ug = null) {
  if (text != null) $('chordText').value = text;
  else if (!$('chordText').value) $('chordText').value = localStorage['player.chordText'] || '';
  pendingUG = ug;
  if (ug) $('chordText').value = ug.text;
  chordPreview();
  if (!$('chordDlg').open) $('chordDlg').showModal();
}
/** A tab from Ultimate Guitar (the page's data, as the iPad app's browser captures it). */
function openUG(data) {
  const ug = ugSheet(data);
  if (!ug) throw new Error('That page has no chords the player can read.');
  if (!ug.chordCount) {
    // an Official tab whose chord names didn't come with the page: its lyrics still go with a song
    if (song) { const r = setSheet(data); say(`Lyrics from the tab, chords heard in the recording (${r.chords}).`); return { title: ug.meta.title, chords: r.chords, timed: false }; }
    throw new Error('This tab came without chord names. Make a song from it (Songs → My Tabs) to get the chords from the recording.');
  }
  openChordDialog(null, ug);
  return { title: ug.meta.title, chords: ug.timed?.length || ug.chordCount, timed: !!ug.timed };
}

/**
 * Chord sheet -> a chord layer lined up with the open song: { notes, chords, lyrics }.
 * Timed UG tabs keep their timing, shifted and stretched to this recording; other sheets are matched chord by chord
 * against the transcription (align.js).
 */
function makeLayer(text, ug, opts) {
  if (!song) return null;
  const notes = song.notes;
  const beats = song.beats || [];
  const beat0 = beats.length > 2 ? median(beats.slice(1).map((b, i) => b.t - beats[i].t)) : 0.5;
  let timed, lyrics, shift, preShift = 0;
  if (ug && !ug.chordCount) {
    // no chord names in the tab (an Official tab read without its timed chords): the chords heard in the
    // recording, with the tab's lyrics (timed on the tab's own video, less any intro the Mac cut)
    const heard = heardLayer(opts);
    if (!heard && !ug.lyrics) throw new Error('No chords found in the tab or the recording.');
    const cut = song.trimmed || 0;
    const ly = ug.lyrics && ug.lyrics.map((l) => ({ ...l, t: l.t - cut, parts: l.parts && l.parts.map((p) => ({ ...p, t: p.t - cut })) }));
    return { ...(heard || { notes: [], chords: [] }), lyrics: ly, heard: !!heard };
  }
  if (ug?.timed) {
    shift = (opts.transpose || 0) + (opts.useCapo === false ? 0 : ug.meta.capo || 0);
    // a tab is timed to the whole video; the Mac may have cut the video's lead-in from this song
    const cut = song.trimmed || 0;
    const ut = cut ? ug.timed.map((c) => ({ ...c, t: c.t - cut })) : ug.timed;
    const ul = cut && ug.lyrics ? ug.lyrics.map((l) => ({ ...l, t: l.t - cut, parts: l.parts && l.parts.map((p) => ({ ...p, t: p.t - cut })) })) : ug.lyrics;
    const off = bestOffset(ut, notes, 15, shift);
    const prior = ut.map((c) => c.t + off.offset);
    const al = alignChords(ut.map((c) => c.name), notes, { shift, prior });
    timed = ut.map((c, i) => ({ ...c, ...(al ? al[i] : { t: prior[i] }) }));
    // the tab's syllable times are exact for its video: move them as one (the chords' overall offset), not
    // chord by chord; refineLyrics then puts them on the singer once the vocal track is decoded
    lyrics = ul && ul.map((l) => ({ ...l, t: l.t + off.offset, parts: l.parts && l.parts.map((p) => ({ ...p, t: p.t + off.offset })) }));
  } else {
    const sheet = parseSheet(text);
    if (!sheet.lines.length) throw new Error('No chords found in the sheet.');
    const a = arrange(sheet, opts); // its chord names already carry the transpose and capo (labels don't)
    shift = 0;
    preShift = (opts.transpose || 0) + (opts.useCapo === false ? 0 : sheet.capo || 0);
    const al = alignChords(a.chords.map((c) => c.name), notes, { minDur: 0.6 });
    if (!al) throw new Error('Could not line the chords up with this song.');
    timed = a.chords.map((c, i) => ({ name: c.name, label: c.label, t: al[i].t, d: al[i].d }));
    lyrics = warp(a.lyrics, a.chords.map((c) => c.t), timed.map((c) => c.t));
  }
  timed = applyChordEdits(snapToBeats(timed, beats), preShift);
  const arr = arrangeTimed(timed, { style: opts.style, transpose: shift ? opts.transpose : 0, useCapo: !!shift && opts.useCapo,
    capo: ug?.meta?.capo || 0, beatLen: () => beat0, fitBeats: true, groove: grooveFor(timed, opts.style) });
  const out = [];
  for (const tr of arr.tracks) for (const n of tr.notes) out.push({ ...n, hand: /left/i.test(tr.name) ? 'L' : 'R' });
  return { notes: out, chords: arr.chords, lyrics };
}
/**
 * Put each chord change on the song's nearest beat, so the chord part's pattern lands on the beats of the
 * recording (the beat tracker's grid, which follows the real tempo). Chords squeezed to nothing are dropped.
 */
function snapToBeats(timed, beats) {
  const bt = (beats || []).map((b) => b.t);
  if (bt.length < 4 || !timed.length) return timed;
  const near = (t) => {
    let lo = 0, hi = bt.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (bt[m] <= t) lo = m; else hi = m; }
    const best = Math.abs(bt[lo] - t) <= Math.abs(bt[hi] - t) ? bt[lo] : bt[hi];
    const gap = (bt[hi] - bt[lo]) || 0.5;
    return Math.abs(best - t) <= gap * 0.6 ? best : t; // outside the grid (intro, outro): as it was
  };
  const out = [];
  for (const c of timed) {
    const a = near(c.t), b = near(c.t + c.d);
    if (b - a < 0.05) continue;
    const prev = out[out.length - 1];
    if (prev && prev.t + prev.d > a) prev.d = Math.max(0.05, a - prev.t);
    out.push({ ...c, t: a, d: b - a });
  }
  return out;
}
/** The chords heard in the song itself (detect.js: audio chroma when decoded, else MIDI), voiced in the chosen style. */
function heardLayer(opts) {
  const beats = song.beats || [];
  const raw = audioChords?.length ? audioChords : detectChords(song.notes, song.beats);
  const timed = applyChordEdits(snapToBeats(raw, beats), 0);
  if (timed.length < 2) return null;
  const beat0 = beats.length > 2 ? median(beats.slice(1).map((b, i) => b.t - beats[i].t)) : 0.5;
  const arr = arrangeTimed(timed, { style: opts.style, beatLen: () => beat0, fitBeats: true, groove: grooveFor(timed, opts.style) });
  const notes = [];
  for (const tr of arr.tracks) for (const n of tr.notes) notes.push({ ...n, hand: /left/i.test(tr.name) ? 'L' : 'R' });
  return { notes, chords: arr.chords, lyrics: null, heard: true, fromAudio: !!audioChords?.length };
}
// ---------- chord edits (Edit mode: tap a chord name on the right to change or remove it, or add one) ----------
// Kept per song in localStorage player.chordEdits:<title> as { "<start time>": "G" | "" (removed) }. A time that
// matches no chord adds one there. Names are written the tab's way (before capo); the piano follows the capo.
const chordEditsKey = () => song && 'player.chordEdits:' + song.title;
function loadChordEdits() { try { return JSON.parse(localStorage[chordEditsKey()] || '{}'); } catch { return {}; } }
function saveChordEdits(ce) {
  const k = chordEditsKey(); if (!k) return;
  if (!Object.keys(ce).length) storeDel(k); else storeSet(k, JSON.stringify(ce));
}
/** timed chords [{ name, label, t, d }] with this song's chord edits; shift: what turns a label into its name. */
function applyChordEdits(timed, shift) {
  const ce = song ? loadChordEdits() : {};
  const keys = Object.keys(ce);
  if (!keys.length) return timed;
  let out = timed.map((c) => ({ ...c }));
  const named = (c, label) => Object.assign(c, { label, name: transposeName(label, shift), edited: true });
  for (const k of keys.sort((a, b) => a - b)) {
    const t = +k, label = ce[k];
    const i = out.findIndex((c) => Math.abs(c.t - t) < 0.12);
    if (i >= 0) {
      if (label) { named(out[i], label); continue; }
      // removed: the chord before it carries on through its time
      const prev = out[i - 1];
      if (prev && Math.abs(prev.t + prev.d - out[i].t) < 0.05) prev.d += out[i].d;
      out.splice(i, 1);
      continue;
    }
    if (!label) continue;
    const j = out.findIndex((c) => c.t < t && t < c.t + c.d);
    if (j >= 0) { // added inside a chord: it takes the rest of that chord's time
      const c = out[j], end = c.t + c.d;
      c.d = t - c.t;
      out.splice(j + 1, 0, named({ t, d: end - t }, label));
    } else {
      const next = out.find((c) => c.t > t);
      out.push(named({ t, d: next ? Math.min(4, next.t - t) : 2 }, label));
      out.sort((a, b) => a.t - b.t);
    }
  }
  return out;
}
/** The chord whose name tag is at (x, y) on the right edge, or null. Same layout as render.js. */
function chordAtPoint(x, y) {
  if (!engine.score.chords || x < W - 120) return null;
  const rollH = H - keyH, pps = rollH / lookahead;
  let best = null, bestD = 16;
  for (const c of engine.score.chords) {
    const cy = Math.min(rollH - 4, rollH - (c.t - engine.time) * pps) - 9;
    const d = Math.abs(cy - y);
    if (d < bestD) { best = c; bestD = d; }
  }
  return best;
}
function changeChords(fn, selChord = null) {
  editing.undo.push(snapshot());
  const ce = loadChordEdits();
  fn(ce);
  saveChordEdits(ce);
  editing.chord = selChord; editing.sel = null; editing.ghost = null;
  restoreLayer();
  refresh(compose());
  editUI();
}
const snapshot = () => JSON.stringify({ n: loadEdits(), c: loadChordEdits(), x: loadCuts() });
function restoreSnapshot(json) {
  const o = JSON.parse(json);
  const chordsChanged = JSON.stringify(o.c) !== JSON.stringify(loadChordEdits());
  saveEdits(o.n); saveChordEdits(o.c); saveCuts(o.x || []);
  if (chordsChanged) restoreLayer();
  refresh(compose());
}
function setChordFromInput() {
  const name = $('editChordName').value.trim();
  const target = editing?.chord ?? editing?.chordNew;
  if (target == null) return;
  if (!parseChord(name)) { toast(name ? `"${name}" isn't a chord name the player knows (try G, Em, D7, C/E).` : 'Type a chord name.'); return; }
  changeChords((ce) => { ce[target.toFixed(3)] = name; }, target);
  editing.chordNew = null;
}
/** Apply a chord sheet (UG page data or text) to the open song without the dialog; it is remembered for the song. */
function setSheet(data, { keep = false } = {}) {
  if (!song) throw new Error('Open a song first.');
  // keep: the app hands over the tab saved with the song each time it opens; a sheet already lined up here wins
  if (keep && localStorage['player.sheetFor:' + song.title]) return { kept: true };
  const ug = typeof data === 'string' && !/\[ch[\]\s]|\[syllable|js-store|"wiki_tab"|"lyrics"\s*:|^\s*\{/.test(data) ? null : ugSheet(data);
  const text = ug ? ug.text : String(data);
  const opts = chordOpts();
  layer = makeLayer(text, ug, opts); useParts();
  try { localStorage['player.sheetFor:' + song.title] = JSON.stringify({ text, ug: ug?.meta || null, opts }); } catch {}
  partUI(); // the part you're on stays (Full song by default)
  refresh(compose());
  return { chords: layer.chords.length, timed: !!ug?.timed };
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] || 0.5; };
/** Move lyric times along with the chords: piecewise-linear from the chords' old starts to their new ones. */
function warp(lyrics, from, to) {
  if (!lyrics?.length || !from.length) return lyrics;
  const map = (t) => {
    let i = 0; while (i + 1 < from.length && from[i + 1] <= t) i++;
    const j = Math.min(i + 1, from.length - 1);
    if (j === i || from[j] === from[i]) return t - from[i] + to[i];
    return to[i] + (to[j] - to[i]) * (t - from[i]) / (from[j] - from[i]);
  };
  return lyrics.map((l) => ({ ...l, t: map(l.t), parts: l.parts && l.parts.map((p) => ({ ...p, t: map(p.t) })) }));
}

/** Chord sheet on its own (no song open): a timed UG tab keeps its bars; others get a steady tempo. */
function chordScore(text, ug, opts) {
  if (!ug?.timed) return importChords(text, opts);
  const g = ug.grid;
  const arr = arrangeTimed(ug.timed, { ...opts, capo: ug.meta.capo, beatLen: (t) => g.beatLen(t), beatsPerBar: g.bpb });
  const bars = [], beats = [];
  const endT = maxEnd(ug.timed, 0);
  g.bars.forEach((t, i) => {
    if (t > endT + 0.01) return;
    bars.push({ t, n: i + 1 });
    const len = g.barLen(t + 1e-3);
    for (let k = 0; k < g.bpb; k++) beats.push({ t: t + (k * len) / g.bpb, down: k === 0 });
  });
  const title = [ug.meta.title, ug.meta.artist].filter(Boolean).join(' – ') || 'Chord sheet';
  const score = buildScore(arr.tracks, title, { bars, beats });
  score.chords = arr.chords;
  score.lyrics = ug.lyrics;
  score.sheet = { capo: ug.meta.capo, key: ug.meta.key, tempo: Math.round(60 / g.beatLen(ug.timed[0].t)), beatsPerBar: g.bpb };
  return score;
}

function makeFromChords() {
  const text = $('chordText').value, opts = chordOpts();
  storeSet('player.chordText', text);
  storeSet('player.chordOpts', JSON.stringify(opts));
  return chordScore(text, pendingUG, opts);
}
$('chordsBtn').onclick = () => { pop('opts', false); openChordDialog(); };
$('chHeard').onclick = () => {
  if (!song) return;
  storeDel('player.sheetFor:' + song.title);
  layer = heardLayer(chordOpts()); useParts();
  partUI(); refresh(compose());
  $('chordDlg').close();
};
$('chordText').oninput = chordPreview;
$('chGo').onclick = () => {
  try {
    if (song && $('chAlign').checked) {
      const text = $('chordText').value, opts = chordOpts();
      storeSet('player.chordText', text);
      storeSet('player.chordOpts', JSON.stringify(opts));
      $('chordInfo').textContent = 'Lining up with the song…';
      layer = makeLayer(text, pendingUG, opts); useParts();
      // remember it for this song, so it comes back the next time the song is opened
      storeSet('player.sheetFor:' + song.title, JSON.stringify({ text, ug: pendingUG?.meta || null, opts }));
      if (part === 'full') { part = 'chords'; storeSet(partKey(), part); } // you pasted chords: show them
      partUI();
      refresh(compose());
      onrampUI();
      $('chordDlg').close();
      say(`${layer.chords.length} chords lined up with the song. Use Part to add the fills.`);
      setTimeout(() => say(''), 4000);
      return;
    }
    show(makeFromChords()); $('chordDlg').close();
  } catch (e) { $('chordInfo').textContent = e.message; }
};
$('chSave').onclick = () => {
  try { saveMidi(song && layer ? { ...cutScore(withEdits(compose()), loadCuts()), title: song.title + ' (' + MODES[part] + ')' } : makeFromChords()); } catch (e) { $('chordInfo').textContent = e.message; }
};
/** Score -> .mid download (two named tracks, so midi_maker and other players keep the hands). */
function saveMidi(score) {
  const m = new window.Midi();
  m.header.setTempo(score.sheet?.tempo || 120);
  m.header.timeSignatures.push({ ticks: 0, timeSignature: [score.sheet?.beatsPerBar || 4, 4] });
  m.header.name = score.title;
  m.header.update();
  for (const [hand, name] of [['R', 'Right Hand'], ['L', 'Left Hand']]) {
    const tr = m.addTrack(); tr.name = name;
    for (const n of score.notes) if (n.hand === hand) tr.addNote({ midi: n.p, time: n.t, duration: n.d, velocity: n.v });
  }
  const url = URL.createObjectURL(new Blob([m.toArray()], { type: 'audio/midi' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: score.title.replace(/–/g, '-').replace(/[^\w\s-]+/g, '').trim() + ' (piano).mid' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Lyrics as a ticker across the top: the words slide from right to left and light up as they pass the line
// Stationary 2-line phrase bar across the top (matching Lead Sheet timing): current line with in-place word
// highlight on top, upcoming line previewed below (and pre-promoted during intros/instrumental breaks).
let vocalEnv = null, lyricKey = null, tick = null;
const prepCache = new WeakMap();
const lyricOffKey = () => song && !song.drill && 'player.lyricOff:' + song.title;
function lyricOffNow() {
  const k = lyricOffKey();
  const v = k ? parseFloat(localStorage[k] || '0') : 0;
  return isFinite(v) ? Math.round(v * 1000) / 1000 : 0;
}
function setLyricOff(v) {
  const k = lyricOffKey();
  const clean = Math.max(-60, Math.min(60, Math.round(v * 100) / 100));
  if (k) { if (clean) storeSet(k, String(clean)); else storeDel(k); }
  lyricKey = null;
  lyricSyncUI();
  if (pageOn) { if (pageMode === 'lead') leadRender(); else { pageP = null; pageDraw(); } }
}
function lyricSyncUI() {
  const off = lyricOffNow();
  $('lyricOffVal').textContent = (off > 0 ? '+' : '') + off.toFixed(1) + 's';
  $('lyrRelisten').hidden = !(window.webkit?.messageHandlers?.midi && backing.parts?.vocals && !tabLyrics()?.some((l) => l.fixed));
}
function prepLyrics(L) {
  if (!L?.length) return null;
  if (vocalEnv && !heard) requestHeard(); // once per song
  const fixed = L.some((l) => l.fixed); // every word already has its own time (automatic captions)
  const off = lyricOffNow();
  let c = prepCache.get(L);
  if (!c || c.env !== vocalEnv || c.heard !== heard || c.off !== off) {
    const caption = L.some((l) => l.caption);
    let out = caption ? placeCaptions(L, vocalEnv, heard) : spreadWords(vocalEnv && !fixed ? refineLyrics(L, vocalEnv) : L);
    // the words heard in the vocal track (speech recognition on the iPad/Mac) put each word where it's sung
    if (heard?.length && !fixed && !caption) out = spreadWords(alignToWords(out, heard, vocalEnv).lyrics);
    if (off) out = shiftLyrics(out, off);
    c = { env: vocalEnv, heard, off, out }; prepCache.set(L, c);
  }
  return c.out;
}

// ---------- sung words, from speech recognition on your iPad/Mac, once per song ----------
let heard = null, heardAsked = null;
function loadHeard() {
  try {
    const arr = JSON.parse(localStorage['player.heard:' + (song?.title || '')] || 'null');
    return Array.isArray(arr) && arr.length ? arr : null;
  } catch { return null; }
}
/** The open song's lyrics from its chord sheet, or else from its YouTube video's captions. */
const tabLyrics = () => [layer?.lyrics, song?.lyrics].find((l) => l?.length) || null;
/** No sheet and no captions: the words heard in the vocal track are the lyrics. */
let heardL = null;
function heardLyrics() {
  if (!song || song.drill || !heard) return null;
  const off = lyricOffNow();
  if (heardL?.heard !== heard || heardL.env !== vocalEnv || heardL.off !== off) {
    const L = heardLines(heard, vocalEnv);
    heardL = { heard, env: vocalEnv, off, out: L && shiftLyrics(L, off) };
  }
  return heardL.out;
}
/** The app hands over the captions it saved with a YouTube song (JSON text, see captionLines). */
function setCaptions(text) {
  if (!song) return;
  let L = null;
  try { L = captionLines(JSON.parse(text), song.trimmed || 0); } catch (e) { console.warn('captions', e); }
  if (!L) return;
  song.lyrics = L;
  refresh(compose());
  if (pageOn) { if (pageMode === 'lead') leadRender(); else { pageP = null; pageDraw(); } }
}
async function requestHeard(force = false) {
  const v = backing.parts?.vocals;
  const lyr = tabLyrics();
  // with lyrics, the words heard put them in time; without, they are the lyrics (where the app hears well enough)
  const want = lyr ? !lyr.some((l) => l.fixed) : window.__appHearsWell;
  if (!song || song.drill || (!force && (lyr ? heard : heardWell(heard))) || !v || !want || !window.webkit?.messageHandlers?.midi || (!force && heardAsked === song.title)) return;
  const title = song.title;
  heardAsked = title;
  const half = new Int16Array(v.length >> 1); // 16 kHz is all speech recognition wants
  for (let i = 0; i < half.length; i++) half[i] = (v[2 * i] + v[2 * i + 1]) >> 1;
  const b64 = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.readAsDataURL(wav(half, RATE / 2)); });
  if (!song || song.title !== title) return;
  window.__heardWords = (forTitle, result) => {
    if (!result || result.error) { console.warn('sung words:', result?.error); if (force) toast('Could not hear lyrics on the vocal track.'); return; }
    if (!Array.isArray(result.words) || !result.words.length) return;
    storeSet('player.heard:' + forTitle, JSON.stringify(result.words));
    if (song?.title === forTitle) {
      heard = result.words; lyricKey = null;
      if (pageOn) { if (pageMode === 'lead') leadRender(); else { pageP = null; pageDraw(); } }
      if (force) toast('Lyrics lined up with the vocals.');
    }
  };
  window.webkit.messageHandlers.midi.postMessage({ type: 'words', title, wav: b64 });
}
/** Room the lyrics take at the top of the sheet music, so they don't cover its chord names. */
const lyricH = () => ($('lyric').hidden ? 0 : 60);
const cutLyricsCache = new WeakMap();
function showLyrics(score, t) {
  // lined up with the vocals on the whole recording, then the cuts taken out
  let L = !$('lyricsOn').checked ? null : prepLyrics(score.lyrics0 || score.lyrics) || heardLyrics();
  if (L && score.cuts?.length) {
    const c = cutLyricsCache.get(L);
    if (c?.cuts === score.cuts) L = c.out;
    else { const out = cutLyrics(L, score.cuts); cutLyricsCache.set(L, { cuts: score.cuts, out }); L = out; }
  }
  const box = $('lyric');
  if (!L) { if (lyricKey !== '') { box.replaceChildren(); box.hidden = true; $('lyricSync').hidden = true; lyricKey = ''; tick = null; } return; }
  if (lyricKey !== L) {
    const phrases = buildPhrases(L);
    if (!phrases.length) { if (lyricKey !== '') { box.replaceChildren(); box.hidden = true; $('lyricSync').hidden = true; lyricKey = ''; tick = null; } return; }
    lyricKey = L;
    const curRow = Object.assign(document.createElement('div'), { className: 'lyr-cur' });
    const tagEl = Object.assign(document.createElement('span'), { className: 'lyr-tag', hidden: true });
    const wordsEl = Object.assign(document.createElement('span'), { className: 'lyr-words' });
    curRow.append(tagEl, wordsEl);
    const nextRow = Object.assign(document.createElement('div'), { className: 'lyr-next' });
    box.replaceChildren(curRow, nextRow);
    box.hidden = false;
    tick = {
      phrases, lines: L, curRow, tagEl, wordsEl, nextRow,
      wordEls: [], curIdx: -2, nextIdx: -2, wordIdx: -2, sungIdx: -2, mode: '', tagText: null, soon: false,
    };
  }
  const st = phraseState(tick.phrases, t);
  const cur = st.curIdx >= 0 ? tick.phrases[st.curIdx] : null;
  const next = st.nextIdx >= 0 ? tick.phrases[st.nextIdx] : null;

  if (st.curIdx !== tick.curIdx) {
    tick.curIdx = st.curIdx;
    tick.wordIdx = -2;
    tick.sungIdx = -2;
    tick.wordEls = [];
    tick.wordsEl.style.transform = '';
    tick.curRow.style.justifyContent = '';
    if (cur) {
      const frag = document.createDocumentFragment();
      for (const w of cur.words) {
        const span = Object.assign(document.createElement('span'), {
          className: w.unsure ? 'w unsure' : 'w',
          textContent: w.text,
        });
        tick.wordEls.push(span);
        frag.append(span);
      }
      tick.wordsEl.replaceChildren(frag);
    } else {
      tick.wordsEl.replaceChildren();
    }
  }

  if (st.nextIdx !== tick.nextIdx) {
    tick.nextIdx = st.nextIdx;
    if (next) {
      if (next.section && next.section !== cur?.section) {
        const nt = Object.assign(document.createElement('span'), { className: 'lyr-ntag', textContent: next.section });
        tick.nextRow.replaceChildren(nt, document.createTextNode(next.text));
      } else {
        tick.nextRow.textContent = next.text;
      }
      tick.nextRow.hidden = false;
    } else {
      tick.nextRow.textContent = '';
      tick.nextRow.hidden = true;
    }
  }

  if (st.mode !== tick.mode) {
    tick.mode = st.mode;
    tick.curRow.classList.toggle('wait', st.mode === 'wait');
    tick.curRow.classList.toggle('done', st.mode === 'done');
  }

  if (st.soon !== tick.soon) {
    tick.soon = st.soon;
    tick.nextRow.classList.toggle('soon', st.soon);
  }

  let tagText = '';
  if (cur && st.mode === 'wait') {
    const secs = Math.ceil(st.countdown);
    const prefix = cur.section || (st.curIdx === 0 && cur.note ? cur.note : 'Up next');
    tagText = secs >= 2 ? `${prefix} · ${secs}s` : prefix;
  } else if (cur && st.mode === 'active' && cur.section) {
    tagText = cur.section;
  }
  if (tagText !== tick.tagText) {
    tick.tagText = tagText;
    tick.tagEl.textContent = tagText;
    tick.tagEl.hidden = !tagText;
  }

  if (st.wordIdx !== tick.wordIdx || st.sungIdx !== tick.sungIdx) {
    tick.wordIdx = st.wordIdx;
    tick.sungIdx = st.sungIdx;
    for (let wi = 0; wi < tick.wordEls.length; wi++) {
      const el = tick.wordEls[wi];
      el.classList.toggle('sung', wi <= st.sungIdx);
      el.classList.toggle('cur', wi === st.wordIdx);
    }
    // Only pan horizontally if a very long line overflows a narrow screen
    const tagW = tick.tagEl.hidden ? 0 : tick.tagEl.offsetWidth + 8;
    const avail = Math.max(80, tick.curRow.clientWidth - tagW);
    const over = tick.wordsEl.scrollWidth > avail;
    tick.curRow.style.justifyContent = over ? 'flex-start' : '';
    if (over && st.wordIdx >= 0) {
      const activeEl = tick.wordEls[st.wordIdx];
      const maxShift = Math.max(0, tick.wordsEl.scrollWidth - avail);
      const shift = Math.max(0, Math.min(maxShift, activeEl.offsetLeft - avail * 0.35));
      tick.wordsEl.style.transform = shift > 1 ? `translateX(${-shift.toFixed(0)}px)` : '';
    } else if (!over && tick.wordsEl.style.transform) {
      tick.wordsEl.style.transform = '';
    }
  }
}
$('lyric').onclick = () => {
  if (!tick?.phrases?.length) return;
  lyricSyncUI();
  $('lyricSync').hidden = !$('lyricSync').hidden;
};
$('lyrBack5').onclick = () => setLyricOff(lyricOffNow() - 0.5);
$('lyrBack1').onclick = () => setLyricOff(lyricOffNow() - 0.1);
$('lyrFwd1').onclick = () => setLyricOff(lyricOffNow() + 0.1);
$('lyrFwd5').onclick = () => setLyricOff(lyricOffNow() + 0.5);
$('lyrReset').onclick = () => setLyricOff(0);
$('lyrClose').onclick = () => { $('lyricSync').hidden = true; };
$('lyrNow').onclick = () => {
  if (!engine || !tick?.lines?.length) return;
  const now = Math.max(0, engine.time);
  const lines = tick.lines.filter((l) => l.text && l.t != null);
  if (!lines.length) return;
  let best = lines[0], bd = Infinity;
  for (const l of lines) { const d = Math.abs(l.t - now); if (d < bd) { bd = d; best = l; } }
  setLyricOff(lyricOffNow() + (now - best.t));
  toast(`Synced "${best.text.slice(0, 28)}" to now`);
};
$('lyrRelisten').onclick = () => {
  if (!song) return;
  storeDel('player.heard:' + song.title);
  heard = null; heardAsked = null; lyricKey = null;
  toast('Listening to vocals to line up lyrics…');
  requestHeard(true);
};
// the vocal track arrives with the mixer's parts: line the lyrics up with it
function useVocals() {
  if (backing.parts === useVocals.parts) return;
  useVocals.parts = backing.parts;
  const v = backing.parts?.vocals;
  vocalEnv = v ? vocalEnvelope(v, RATE) : null;
  lyricKey = null;
  if (pageOn) { if (pageMode === 'lead') leadRender(); else { pageP = null; pageDraw(); } }
  requestHeard();
}

// ---------- controls ----------
function simpLabel(score) {
  const v = +$('simplify').value;
  $('simpOut').textContent = v ? `${score.notes.length} of ${original.notes.length}` : 'Off';
  verUI();
}
$('simplify').oninput = () => {
  storeSet(simpKey(), $('simplify').value);
  verUI();
  if (!engine || !original) return simpLabel({ notes: [] });
  refresh(original);
};
loadSimp();
function applyControls() {
  youUI();
  document.body.classList.toggle('along', !$('wait').checked);
  if (!engine) return;
  engine.hands.R = $('rh').value;
  engine.hands.L = $('lh').value;
  if (!$('mixer').hidden) mixerUI();
  engine.speed = +$('speed').value / 100;
  engine.wait = !pageOn && $('wait').checked;
  engine.metronome = $('metro').checked;
  engine.countIn = $('count').checked;
  theme = $('theme').checked ? 'light' : 'dark';
  document.body.classList.toggle('light', theme === 'light');
  // the app's own Songs drawer follows the player's Light setting
  if (window.__nativeMIDI && postedTheme !== theme) { postedTheme = theme; window.webkit?.messageHandlers?.midi?.postMessage({ type: 'theme', light: theme === 'light' }); }
  lookahead = +$('zoom').value;
  labels = $('labels').checked;
  fingers = $('fingers').checked;
  handGuide = $('handGuide').checked;
  nowOn = $('nowOn').checked;
  keyDots = $('keyDots').checked;
  chordNums = $('chordNums').checked;
  srcColors = $('srcColors').checked;
  mapOn = $('mapOn').checked;
  const prevBoth = bothView, prevSheet = sheetView, prevZoom = keyZoom;
  sheetView = $('view').value !== 'falling';
  bothView = $('view').value === 'both';
  keyZoom = $('keyZoom').value || 'full';
  hideHead = $('hideHead').checked;
  if (bothView !== prevBoth || sheetView !== prevSheet || keyZoom !== prevZoom || !lay || W !== canvas.clientWidth || H !== canvas.clientHeight) resize();
  else if (keyZoom !== 'full') updateKeyLayout();
  $('rhythmRow').hidden = !sheetView;
  document.body.classList.toggle('sheet', sheetView);
  mapShow();
  $('speedVal').textContent = $('speed').value + '%';
  // a preview or a lesson changes hands, speed and mode for a while: what's kept for next time is what you had before
  const own = previewPrev || coach?.prev, [ownR, ownL] = own ? rlFor(own.hands) : [$('rh').value, $('lh').value];
  storeSet('player.settings', JSON.stringify({
    rh: ownR, lh: ownL, speed: own?.speed ?? $('speed').value, wait: own?.wait ?? $('wait').checked, zoom: $('zoom').value, labels,
    fingers, handGuide, nowOn, mapOn, keyDots, chordNums, srcColors, lyricsOn: $('lyricsOn').checked, hideHead, view: $('view').value, rhythm: $('rhythm').value,
    keyZoom, realKeyPx, realAnchor, realFollow,
    metro: $('metro').checked, count: $('count').checked, theme: $('theme').checked,
    backVol: $('backVol').value,
  }));
  backing.volume = +$('backVol').value / 100;
}
try {
  const s = JSON.parse(localStorage['player.settings'] || '{}');
  for (const k of ['rh', 'lh', 'speed', 'zoom']) if (s[k] != null) $(k).value = s[k];
  for (const k of ['wait', 'labels', 'metro', 'count', 'theme', 'fingers', 'handGuide', 'nowOn', 'mapOn', 'keyDots', 'chordNums', 'srcColors', 'lyricsOn']) if (s[k] != null) $(k).checked = s[k];
  // Dec 28: lessons and previews used to leave their slow speed / "Just listen" behind for every song; clear that once
  if (!localStorage['player.lessonFix']) {
    if (s.speed == 60 || s.speed == 70) $('speed').value = 100;
    if (s.rh === 'auto' && s.lh === 'auto') $('rh').value = 'you';
    localStorage['player.lessonFix'] = '1';
  }
  if (s.backVol != null) $('backVol').value = s.backVol;
  // Dec 15: Both (sheet music over falling notes) became the default view; switch everyone over once
  if (s.view) $('view').value = !localStorage['player.viewBoth'] && s.view === 'sheet' ? 'both' : s.view;
  localStorage['player.viewBoth'] = '1';
  if (s.hideHead === false) $('hideHead').checked = false;
  if (s.rhythm) $('rhythm').value = s.rhythm;
  if (s.keyZoom) $('keyZoom').value = keyZoom = s.keyZoom;
  if (s.realKeyPx >= 60 && s.realKeyPx <= 160) realKeyPx = s.realKeyPx;
  if (s.realAnchor >= 21 && s.realAnchor <= 108) realAnchor = s.realAnchor;
  if (typeof s.realFollow === 'boolean') realFollow = s.realFollow;
} catch {}
// Laptop keys are for the web version on a computer, and what it starts with there (a MIDI keyboard or the
// on-screen piano is a tap away: the Laptop keys button, or You play > Keyboard)
if (window.__nativeMIDI) {
  $('keyZoom').querySelector('[value=laptop]').remove(); $('youZoomSeg').querySelector('[data-v=laptop]').remove();
  if (keyZoom === 'laptop') $('keyZoom').value = keyZoom = 'full';
} else if (matchMedia('(hover:hover) and (pointer:fine)').matches) {
  $('laptopBtn').hidden = false;
  if (!localStorage['player.laptopSeen']) {
    storeSet('player.laptopSeen', '1');
    $('keyZoom').value = keyZoom = 'laptop';
    $('fingers').checked = $('handGuide').checked = true;
    $('view').value = 'falling';
  }
  $('laptopBtn').classList.toggle('on', keyZoom === 'laptop');
}
$('laptopBtn').onclick = () => setKeyZoom(keyZoom === 'laptop' ? 'full' : 'laptop');
$('keyWidthSlider').value = String(realKeyPx);
$('keyFollowChk').checked = realFollow;
// Speed: − / + in 5% steps (a slider was too fiddly by finger); tap the number for 100%
const setSpeed = (v) => { $('speed').value = Math.max(25, Math.min(150, v)); applyControls(); };
$('slower').onclick = () => setSpeed(Math.ceil(+$('speed').value / 5) * 5 - 5); // (the coach can leave it in between)
$('faster').onclick = () => setSpeed(Math.floor(+$('speed').value / 5) * 5 + 5);
$('speedOut').onclick = () => setSpeed(100);
// no iOS long-press menu on the notes
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('selectstart', (e) => { if (!e.target.closest?.('textarea,input')) e.preventDefault(); });
for (const id of ['rh', 'lh', 'speed', 'wait', 'zoom', 'labels', 'metro', 'count', 'theme', 'backVol', 'fingers', 'handGuide', 'nowOn', 'mapOn', 'keyDots', 'chordNums', 'srcColors', 'lyricsOn', 'view', 'hideHead']) $(id).oninput = applyControls;
$('view').onchange = applyControls;
$('keyZoom').onchange = () => setKeyZoom($('keyZoom').value);
$('rhythm').onchange = applyControls;

// Hands (which hand you play) + Other hand (the computer plays it, or it's hidden) set the per-hand rh / lh values.
function handsFromRL() {
  const r = $('rh').value, l = $('lh').value;
  $('hands').value = r === 'you' && l === 'you' ? 'both' : r === 'you' ? 'right' : l === 'you' ? 'left' : 'listen';
  const other = [r, l].find((v) => v !== 'you');
  $('other').value = other === 'hide' ? 'hide' : 'auto';
}
function rlFor(h) {
  const other = $('other').value;
  return ['right', 'left'].map((x) => (h === x || h === 'both' ? 'you' : h === 'listen' ? 'auto' : other));
}
function handsToRL() {
  [$('rh').value, $('lh').value] = rlFor($('hands').value);
  applyControls();
}
handsFromRL();
$('hands').onchange = handsToRL;
$('other').onchange = handsToRL;

// the gear: Settings, a full-height drawer from the right; the mixer, song card and path are panels over the notes
// (one open at a time)
function pop(id, open) {
  if (open) { for (const k of ['mixer', 'about', 'path', 'webSongs']) $(k).hidden = k !== id; drawer(id === 'opts'); }
  else if (id === 'opts') drawer(false);
  else $(id).hidden = true;
  $('mixBtn').classList.toggle('on', !$('mixer').hidden);
}
let drawerTimer = 0;
function drawer(open) {
  const d = $('opts'), scrim = $('optsScrim');
  if (open === !d.hidden && d.classList.contains('in') === open) return;
  clearTimeout(drawerTimer);
  d.style.transform = '';
  if (open) {
    // the drawer's gear sits exactly where the header's is, so the same tap opens and closes it
    const g = $('gear').getBoundingClientRect();
    d.style.setProperty('--gt', Math.max(0, g.top) + 'px');
    d.style.setProperty('--gr', Math.max(0, innerWidth - g.right) + 'px');
    d.hidden = scrim.hidden = false;
    d.offsetWidth; // start the slide from off screen
    d.classList.add('in'); scrim.classList.add('in');
  } else {
    d.classList.remove('in'); scrim.classList.remove('in');
    drawerTimer = setTimeout(() => { d.hidden = scrim.hidden = true; }, 260);
  }
  $('gear').classList.toggle('on', open);
}
$('gear').onclick = () => pop('opts', !$('opts').classList.contains('in'));
$('optsClose').onclick = () => pop('opts', false);
$('optsScrim').onclick = () => pop('opts', false);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('opts').classList.contains('in')) pop('opts', false); });
// swipe right on the drawer to close it (it follows your finger; a short fast flick is enough too)
{
  const d = $('opts');
  let sw = null, swiped = false;
  d.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || e.target.closest('input[type=range],input[type=url],select')) return;
    sw = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), dx: 0, on: false };
  });
  d.addEventListener('pointermove', (e) => {
    if (!sw || e.pointerId !== sw.id) return;
    const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
    if (!sw.on) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { sw = null; return; } // scrolling the list
      if (dx < 12 || dx < Math.abs(dy) * 1.5) return;
      sw.on = true; d.classList.add('drag');
      try { d.setPointerCapture(e.pointerId); } catch {}
    }
    sw.dx = Math.max(0, dx);
    d.style.transform = `translateX(${sw.dx}px)`;
    $('optsScrim').style.opacity = String(1 - sw.dx / d.offsetWidth);
  });
  const end = (e) => {
    if (!sw || e.pointerId !== sw.id) return;
    const s = sw; sw = null;
    if (!s.on) return;
    swiped = true; setTimeout(() => { swiped = false; }, 80);
    d.classList.remove('drag'); $('optsScrim').style.opacity = '';
    const fast = s.dx / Math.max(1, performance.now() - s.t) > 0.5;
    if (s.dx > d.offsetWidth * 0.3 || (fast && s.dx > 40)) pop('opts', false);
    else d.style.transform = '';
  };
  d.addEventListener('pointerup', end);
  d.addEventListener('pointercancel', end);
  // a swipe shouldn't also press the button it started on
  d.addEventListener('click', (e) => { if (swiped) { e.stopPropagation(); e.preventDefault(); } }, true);
}

// ---------- backing track (vocals etc., when the song came with them) ----------
// The Mix button opens the mixer: each separated part (or, for older songs, the whole recording) with a level,
// mute and solo. The older Backing menu (Vocals / Band / Whole song) is gone; muting everything is "off".
backing.onshift = () => { if (!$('verMenu').hidden) keyUI(); };
backing.onchange = () => {
  useVocals();
  useParts();
  useAudioChords();
  useSources();
  $('mixBtn').classList.toggle('busy', backing.status === 'decoding');
  $('mixTxt').textContent = backing.status === 'decoding' ? 'Mix…' : 'Mix';
  if (previewHear !== 'orig' && backing.choice !== 'mix') backing.select('mix');
  mixerUI();
  onrampUI();
};

// the mixer: a level, mute and solo for each separated part, plus the app's own piano part as two channels,
// Right hand and Left hand (which notes are which follows the hand edits, since the score already has them)
const HAND_CH = { R: 'Right hand', L: 'Left hand' };
const hmix = { levels: { R: 1, L: 1 }, muted: {} };
try {
  const m = JSON.parse(localStorage['player.mix'] || '{}');
  Object.assign(backing.levels, m.levels || {});
  Object.assign(backing.muted, m.muted || {});
  Object.assign(hmix.levels, m.hands?.levels || {});
  Object.assign(hmix.muted, m.hands?.muted || {});
} catch {}
const saveMix = () => { storeSet('player.mix', JSON.stringify({ levels: backing.levels, muted: backing.muted, hands: hmix })); };
/** The app playing a note of the song: through that hand's channel. */
function handPlay(p, d, v, hand) {
  if (previewHear === 'orig') return;
  const lvl = hmix.muted[hand] ? 0 : hmix.levels[hand] ?? 1;
  if (lvl > 0) piano.play(p, d, v * lvl);
}
// every channel, backing parts and hands, as { muted, setMuted } so Solo works across all of them
const channels = () => [
  ...backing.rows.map((p) => ({ id: p, muted: !!backing.muted[p], set: (m) => backing.setMuted(p, m) })),
  ...['R', 'L'].map((h) => ({ id: 'hand' + h, muted: !!hmix.muted[h], set: (m) => { hmix.muted[h] = m; } })),
];
function soloChannel(id) {
  const all = channels(), me = all.find((c) => c.id === id), others = all.filter((c) => c !== me);
  const soloed = !me.muted && others.every((c) => c.muted);
  for (const c of others) if (c.muted === soloed) c.set(!soloed);
  if (me.muted) me.set(false);
  if (hmix.muted.R || hmix.muted.L) piano.stopAll(); // a hand may just have gone quiet: don't leave its notes ringing
}
function mixRow(id, label, cls, isMuted, setMuted, level, setLevel, note, notes, dotColor = '') {
  const row = document.createElement('div');
  row.className = 'mixrow ' + cls + (isMuted() ? ' muted' : '');
  const name = Object.assign(document.createElement('span'), {});
  if (dotColor) {
    const dot = Object.assign(document.createElement('i'), { className: 'sdot' });
    dot.style.setProperty('--ic', dotColor);
    name.append(dot);
  }
  name.append(document.createTextNode(label));
  if (note) { name.title = note; name.append(Object.assign(document.createElement('small'), { textContent: ' (you)' })); }
  const mute = Object.assign(document.createElement('button'), { textContent: 'M', title: 'Mute ' + label });
  mute.className = 'mute' + (isMuted() ? ' on' : '');
  mute.onclick = () => { setMuted(!isMuted()); backing.unlock(); saveMix(); mixerUI(); };
  const solo = Object.assign(document.createElement('button'), { textContent: 'S', title: 'Only ' + label });
  solo.onclick = () => { soloChannel(id); backing.unlock(); saveMix(); mixerUI(); };
  const lvl = Object.assign(document.createElement('input'), { type: 'range', min: 0, max: 100, value: Math.round(level() * 100) });
  lvl.oninput = () => {
    setLevel(lvl.value / 100);
    if (isMuted() && lvl.value > 0) { setMuted(false); row.classList.remove('muted'); mute.classList.remove('on'); }
    backing.unlock(); saveMix();
  };
  row.append(name, mute, solo);
  if (notes) row.append(notes);
  else if (cls === 'part') row.append(document.createElement('i'));
  row.append(lvl);
  return row;
}
// Songs made on the iPad before Dec 14 (and on the Mac before Dec 8) kept only the whole recording. The app can split
// it into instruments on the iPad (Demucs, about as long as making the song's first step); the notes stay as they are.
const split = { title: null, p: 0, err: '' };
function splitUI() {
  const can = !!(song && window.__appCanSplit && !backing.canMix && backing.urls?.song);
  const el = $('mixSplit');
  el.hidden = !can && split.title !== song?.title;
  if (el.hidden) return;
  const busy = split.title === song.title;
  $('splitBtn').disabled = busy;
  $('splitBtn').textContent = busy ? `Splitting… ${Math.round(split.p * 100)}%` : 'Split into instruments';
  $('splitMsg').textContent = split.err || (busy
    ? 'You can keep playing. The tracks show up here when it\'s done.'
    : 'This song only has the whole recording. Split it on this iPad to get vocals, drums, bass, guitar, piano and other. Your notes stay as they are.');
}
window.__splitProgress = (title, p) => { if (split.title === title) { split.p = p; splitUI(); } };
window.__splitDone = (title, err) => {
  if (split.title !== title) return;
  split.title = null; split.err = err || ''; splitUI();
  if (!err) say('Split into instruments: the tracks are in Mix');
};
function mixerUI() {
  const counts = song ? sourceCounts(song.notes) : {};
  const Tsrc = THEMES[theme].src || {};
  const notesBtn = (p) => {
    if (!counts[p]) return null;
    const off = srcOff.has(p), b = document.createElement('button');
    b.textContent = '♪';
    b.className = 'notes' + (off ? '' : ' in');
    if (Tsrc[p]) b.style.setProperty('--ic', Tsrc[p]);
    b.title = `${counts[p]} notes to learn came from ${PARTS[p]}: ${off ? 'left out, tap to put them back' : 'tap to leave them out'}`;
    b.onclick = () => {
      if (off) srcOff.delete(p); else srcOff.add(p);
      saveSrcOff(); refresh(compose()); mixerUI();
      if (pageOn && pageMode === 'sheet') { pageEng = null; pageP = null; pageInstUI(); pageDraw(); }
    };
    return b;
  };
  const rows = backing.rows.map((p) => mixRow(p, PARTS[p] || TRACKS[p], 'part', () => !!backing.muted[p],
    (m) => backing.setMuted(p, m), () => backing.levels[p] ?? 1, (v) => backing.setLevel(p, v), '', notesBtn(p), counts[p] ? (Tsrc[p] || '') : ''));
  $('mixSrcNote').hidden = !Object.keys(counts).length;
  splitUI();
  const hands = ['R', 'L'].map((h) => mixRow('hand' + h, HAND_CH[h], 'hand' + h, () => !!hmix.muted[h],
    (m) => { hmix.muted[h] = m; if (m) piano.stopAll(); }, () => hmix.levels[h] ?? 1, (v) => { hmix.levels[h] = v; },
    engine && engine.hands[h] === 'you' ? 'You play this hand, so the app doesn\'t' : ''));
  $('mixSong').hidden = !backing.rows.length;
  $('mixSong').querySelector('.master').hidden = backing.rows.length < 2; // one track: its own row is the volume
  $('mixRows').replaceChildren(...rows);
  $('mixHands').replaceChildren(...hands);
  if ($('mixer').style.left) placeMixer(mixPos()); // it may have grown: keep it on screen
}
$('mixBtn').onclick = () => { pop('mixer', $('mixer').hidden); backing.unlock(); mixerUI(); placeMixer(mixPos()); };
$('mixClose').onclick = () => pop('mixer', false);
$('splitBtn').onclick = () => {
  if (!song || split.title) return;
  Object.assign(split, { title: song.title, p: 0, err: '' });
  window.webkit?.messageHandlers?.midi?.postMessage({ type: 'split', title: song.title });
  splitUI();
};
// The mixer can be dragged by its grab handle (or its title) to anywhere over the notes; the spot is kept.
// Double-tap the handle to put it back in the corner.
function placeMixer(pos) {
  const m = $('mixer'), box = m.offsetParent;
  if (!pos || !box) { m.style.left = m.style.top = m.style.right = ''; return; }
  const x = Math.max(0, Math.min(pos.x, box.clientWidth - m.offsetWidth));
  const y = Math.max(0, Math.min(pos.y, box.clientHeight - Math.min(m.offsetHeight, 80)));
  Object.assign(m.style, { left: x + 'px', top: y + 'px', right: 'auto' });
}
const mixPos = () => { try { return JSON.parse(localStorage['player.mixPos'] || 'null'); } catch { return null; } };
for (const h of [$('mixGrip'), $('mixer').querySelector('.mixhead b')]) {
  h.addEventListener('pointerdown', (e) => {
    const m = $('mixer'), r = m.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const box = m.offsetParent.getBoundingClientRect();
    h.setPointerCapture(e.pointerId);
    m.classList.add('dragging');
    e.preventDefault();
    const move = (ev) => placeMixer({ x: ev.clientX - box.left - dx, y: ev.clientY - box.top - dy });
    const up = () => {
      h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
      m.classList.remove('dragging');
      if (m.style.left) storeSet('player.mixPos', JSON.stringify({ x: parseFloat(m.style.left), y: parseFloat(m.style.top) }));
    };
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
  });
}
let gripTap = 0;
$('mixGrip').addEventListener('pointerdown', () => { // double-tap (touch has no dblclick here)
  if (performance.now() - gripTap < 350) { storeDel('player.mixPos'); placeMixer(null); gripTap = 0; }
  else gripTap = performance.now();
});
addEventListener('resize', () => { if (!$('mixer').hidden) placeMixer(mixPos()); });
$('mixReset').onclick = () => {
  backing.unlock();
  if (previewHear) previewHear = 'both';
  $('backVol').value = '80';
  backing.volume = 0.8;
  backing.reset();
  hmix.levels = { R: 1, L: 1 };
  hmix.muted = {};
  if (srcOff.size) { srcOff.clear(); saveSrcOff(); if (engine && song) refresh(compose()); }
  applyControls();
  saveMix();
  mixerUI();
  onrampUI();
  if (pageOn && pageMode === 'sheet') { pageEng = null; pageP = null; pageInstUI(); pageDraw(); }
};

async function togglePlay() {
  if (!engine) return;
  $('resume').hidden = true;
  backing.unlock();
  await piano.start();
  if (engine.time >= engine.score.duration) engine.seek(engine.loop ? engine.loop.a : engine.start);
  engine.playing = !engine.playing;
  if (!engine.playing) { piano.stopAll(); keepSpot(true); }
  onrampPlayUI();
}
$('play').onclick = togglePlay;

// ---------- First-look song preview on-ramp ----------
// Opened with ▶ Preview next to the song map (never by itself: songs open in the normal player).
// Lets you hear a song at 100% (Piano + Band / Piano only / Original), audition versions
// (Full song, Easier, Melody + bass, Chords + fills, Chords only), or grab a tab / rewrite notes before
// launching into slower Wait-for-me learning.
let onrampOpen = false, previewHear = null, previewPrev = null;
let onrampLearnSpeed = +(localStorage['player.learnSpeed'] || 70);
if (![60, 70, 80, 100].includes(onrampLearnSpeed)) onrampLearnSpeed = 70;

function onrampPlayUI() {
  if (!$('onrampPlay')) return;
  $('onrampPlay').textContent = engine?.playing ? '⏸ Pause' : '▶ Play preview';
}
function setPreviewHear(mode) {
  previewHear = mode;
  if (mode === 'piano') {
    backing.volume = 0;
    if (backing.choice !== 'mix') backing.select('mix');
  } else if (mode === 'orig') {
    backing.volume = +$('backVol').value / 100;
    if (backing.urls.song) backing.select('song');
    piano.stopAll();
  } else {
    backing.volume = +$('backVol').value / 100;
    if (backing.choice !== 'mix') backing.select('mix');
  }
  for (const b of $('onrampHear').children) b.classList.toggle('on', b.dataset.h === mode);
}
function onrampUI() {
  if (!onrampOpen || $('onramp').hidden) return;
  $('onrampTitle').textContent = song?.title || engine?.score?.title || 'Song preview';
  onrampPlayUI();
  const hasBack = Object.keys(backing.urls).length > 0;
  $('onrampHear').hidden = !hasBack;
  const origBtn = $('onrampHear').querySelector('[data-h="orig"]');
  if (origBtn) origBtn.hidden = !backing.urls.song;
  if (!hasBack) previewHear = 'piano';
  for (const b of $('onrampHear').children) b.classList.toggle('on', b.dataset.h === (previewHear || 'both'));

  // Status note on chord source
  let note = '';
  if (localStorage['player.sheetFor:' + (song?.title || '')]) note = 'Tab chords lined up';
  else if (audioChordsBusy || (backing.status === 'decoding' && !audioChords)) note = 'Listening to recording for chords…';
  else if (layer?.fromAudio) note = `${layer.chords.length} chords heard from recording`;
  else if (layer?.heard) note = `${layer.chords.length} chords from notes`;
  $('onrampNote').textContent = note;

  // Version cards
  const cur = curVersion(), list = $('onrampVers');
  list.textContent = '';
  const vs = versionsHere().map((v) => ({ v, n: noteCount(v) }));
  vs.sort((x, y) => (x.v.k === 'full') - (y.v.k === 'full') || x.n - y.n);
  for (const { v, n } of vs) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = v === cur ? 'on' : '';
    b.innerHTML = '<b></b><i></i>';
    b.querySelector('b').textContent = v.label;
    b.querySelector('i').textContent = n + ' notes';
    b.onclick = () => { setVersion(v.k); };
    list.append(b);
  }
  const canRewrite = !!window.__appCanRewrite && !!window.webkit?.messageHandlers?.midi;
  $('onrampRewritePiano').hidden = !canRewrite;
  $('onrampRewriteGuitar').hidden = !canRewrite;
  $('onrampTab').textContent = window.webkit?.messageHandlers?.midi ? 'Find chord tab (UG)' : 'Add chord sheet';
  for (const b of $('onrampSpeeds').querySelectorAll('button')) b.classList.toggle('on', +b.dataset.s === onrampLearnSpeed);
}
function openOnramp() {
  if (!engine) return;
  if (coach) closeCoach(true); // before noting your settings below: a lesson has its own hands and speed
  if (!onrampOpen) {
    previewPrev = {
      hands: $('hands').value,
      wait: $('wait').checked,
      speed: $('speed').value,
      loop: engine.loop ? { ...engine.loop } : null,
    };
  }
  onrampOpen = true;
  $('resume').hidden = true;
  $('coach').hidden = true;
  menu(null);
  pop('about', false); pop('mixer', false); pop('path', false);
  // Enter 100% full-song preview ("Just listen")
  engine.loop = null;
  $('hands').value = 'listen';
  setSpeed(100);
  handsToRL();
  setPreviewHear(Object.keys(backing.urls).length ? 'both' : 'piano');
  $('onramp').hidden = false;
  onrampUI();
}
function closeOnramp({ restore = true } = {}) {
  if (!onrampOpen) return;
  onrampOpen = false;
  $('onramp').hidden = true;
  const wasOrig = previewHear === 'orig';
  previewHear = null;
  backing.volume = +$('backVol').value / 100;
  if (wasOrig && backing.choice !== 'mix') backing.select('mix');
  if (restore && previewPrev) {
    $('hands').value = previewPrev.hands;
    $('wait').checked = previewPrev.wait;
    setSpeed(+previewPrev.speed);
    handsToRL();
    if (engine) engine.loop = previewPrev.loop;
  }
  previewPrev = null;
}
function startLearningFromOnramp() {
  const prev = previewPrev, prevHands = prev?.hands;
  const learnHands = prevHands && prevHands !== 'listen' ? prevHands : 'right';
  if (engine?.playing) { engine.playing = false; piano.stopAll(); }
  closeOnramp({ restore: false });
  $('hands').value = learnHands;
  $('wait').checked = true;
  handsToRL();
  if (engine && map.length) {
    if (sel !== 0) selectPart(0);
    if (prev) coach.prev = { hands: prev.hands, speed: prev.speed, wait: prev.wait }; // back to these when the lesson closes
    $('coach').hidden = false;
    coachMini(true);
    setSpeed(onrampLearnSpeed);
    engine.seek(engine.loop ? engine.loop.a : 0);
  } else if (engine) {
    setSpeed(onrampLearnSpeed);
    engine.seek(0);
  }
  keepSpot(true);
  saveLastSession();
}
$('previewBtn').onclick = () => (onrampOpen ? closeOnramp({ restore: true }) : openOnramp());
$('onrampSkip').onclick = () => closeOnramp({ restore: true });
$('onrampPlay').onclick = () => togglePlay();
for (const b of $('onrampHear').children) b.onclick = () => setPreviewHear(b.dataset.h);
for (const b of $('onrampSpeeds').querySelectorAll('button')) b.onclick = () => {
  onrampLearnSpeed = +b.dataset.s;
  storeSet('player.learnSpeed', String(onrampLearnSpeed));
  onrampUI();
};
$('onrampStart').onclick = startLearningFromOnramp;
$('onrampTab').onclick = () => {
  if (engine?.playing) togglePlay();
  if (window.webkit?.messageHandlers?.midi && song) {
    window.webkit.messageHandlers.midi.postMessage({ type: 'findTab', title: song.title });
  } else {
    closeOnramp({ restore: true });
    $('chordsBtn').click();
  }
};
$('onrampRewritePiano').onclick = () => {
  if (engine?.playing) togglePlay();
  window.webkit?.messageHandlers?.midi?.postMessage({ type: 'rewrite', style: 'piano' });
  closeOnramp({ restore: true });
  toast('Rewriting notes with the piano model…');
};
$('onrampRewriteGuitar').onclick = () => {
  if (engine?.playing) togglePlay();
  window.webkit?.messageHandlers?.midi?.postMessage({ type: 'rewrite', style: 'guitar' });
  closeOnramp({ restore: true });
  toast('Rewriting notes with the guitar model…');
};

// ---------- continue where you left off ----------
// Every few seconds while a song plays (and on pause / chunk change / hide), where you are (including loop, speed,
// and active Learn chunk/step) is saved. On app reopen you jump straight back to that exact spot.
const resumeKey = () => (song ? song.title + ':' + part : engine?.score?.title ? engine.score.title + ':full' : '');
function saveLastSession() {
  if (!engine?.score || engine.score.drill) return;
  const info = {
    title: engine.score.title,
    demoId: engine.score.demo ? currentDemoId : null,
    web: engine.score.demo ? null : webName,
    at: Date.now(),
  };
  storeSet('player.lastSession', JSON.stringify(info));
}
function loadLastSession() {
  try { return JSON.parse(localStorage['player.lastSession'] || 'null'); } catch { return null; }
}
function keepSpot(force = false) {
  if (!engine?.score || engine.score.drill) return;
  if (!force && !engine.playing) return;
  const k = resumeKey();
  if (!k) return;
  const s = resume.sessionSpot(engine, {
    sel,
    step: coach?.step ?? 0,
    partName: sel >= 0 ? map[sel]?.name : null,
  });
  if (s) {
    resume.save(localStorage, k, s);
    saveLastSession();
  }
}
setInterval(() => keepSpot(false), 3000);

// practice time: wall-clock seconds while a song plays (waiting for you counts), per day and per song
let practiceAt = 0, practiceSecs = 0;
setInterval(() => {
  const now = performance.now(), on = !!(song && engine?.playing && !engine.score.demo);
  if (on && practiceAt) practiceSecs += Math.min(4, (now - practiceAt) / 1000);
  practiceAt = on ? now : 0;
  if (practiceSecs >= 15 || (!on && practiceSecs > 0)) flushPractice();
}, 1000);
function flushPractice() {
  if (!song || !(practiceSecs > 0)) { practiceSecs = 0; return; }
  const log = practice.record(localStorage, song.title, practiceSecs);
  practiceSecs = 0;
  // the app shows it in the Songs list
  const sum = practice.summary(log, song.title);
  try { window.webkit?.messageHandlers?.midi?.postMessage({ type: 'practice', title: song.title, song: sum.song?.secs || 0, week: sum.week, streak: sum.streak }); } catch {}
}
addEventListener('pagehide', () => { flushPractice(); keepSpot(true); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { flushPractice(); keepSpot(true); } });
let resumeSpot = null;
function applyResumeSpot(s, { announce = false } = {}) {
  if (!s || !engine) return;
  $('resume').hidden = true;
  if (typeof s.sel === 'number' && s.sel >= 0 && map[s.sel]) {
    if (sel !== s.sel) selectPart(s.sel);
    if (coach && typeof s.step === 'number' && s.step >= 0 && s.step < coach.steps.length && coach.step !== s.step) {
      coach.step = s.step;
      applyStep();
    }
    if (s.loop) {
      engine.loop = { a: s.loop.a, b: s.loop.b };
      if (coach) coach.a = s.loop.a;
    }
    if (s.speed) setSpeed(s.speed);
  } else {
    if (s.speed) setSpeed(s.speed);
    engine._a = null;
    engine.loop = s.loop || null;
  }
  engine.playing = false;
  engine.seek(Math.max(0, Math.min(engine.score.duration, s.t)));
  piano.stopAll(); lastSeek = '';
  if (keyZoom !== 'full') { keyPan = 0; updateKeyLayout(); }
  if (announce) {
    const tag = s.sel >= 0 && map[s.sel] ? `${map[s.sel].name}` : resume.label(s, engine.score.bars).replace(/^Continue from /, '');
    toast(`Back where you left off · ${tag}`);
  }
}
function offerResume() {
  clearTimeout(offerResume.t);
  resumeSpot = song && engine ? resume.load(localStorage, resumeKey(), engine.score.duration) : null;
  // Only show the manual jump pill when they're noticeably into the song or had an active loop/part
  if (resumeSpot && !resumeSpot.loop && !(resumeSpot.sel >= 0) && resumeSpot.t < 15) resumeSpot = null;
  $('resume').hidden = !resumeSpot;
  if (!resumeSpot) return;
  const tag = resumeSpot.sel >= 0 && map[resumeSpot.sel]
    ? `Learn ${map[resumeSpot.sel].order} · ${map[resumeSpot.sel].name}` + (resumeSpot.speed && resumeSpot.speed !== 100 ? ` · ${resumeSpot.speed}%` : '')
    : resume.label(resumeSpot, engine.score.bars);
  $('resumeGo').textContent = '↻ ' + tag;
  $('resume').style.bottom = keyH + 18 + 'px';
  offerResume.t = setTimeout(() => { $('resume').hidden = true; }, 20000);
}
$('resumeGo').onclick = () => applyResumeSpot(resumeSpot);
$('resumeX').onclick = () => { $('resume').hidden = true; };
$('restart').onclick = () => { if (!engine) return; engine.seek(engine.loop ? engine.loop.a : engine.start); piano.stopAll(); };
$('seek').oninput = () => { if (!engine) return; engine.seek(+$('seek').value); piano.stopAll(); lastSeek = ''; };
$('seek').onchange = () => keepSpot(true);
$('loop').onclick = () => {
  if (!engine) return;
  if (!engine.loop && engine._a == null) { engine._a = Math.max(0, engine.time); }
  else if (!engine.loop) {
    const a = engine._a, b = Math.max(engine.time, a + 0.5);
    engine.loop = { a: Math.min(a, b), b: Math.max(a, b) }; engine._a = null;
    if (keyZoom !== 'full') { keyPan = 0; updateKeyLayout(); }
  } else { engine.loop = null; engine._a = null; if (keyZoom !== 'full') { keyPan = 0; updateKeyLayout(); } }
};
// Once a loop is set, its start and end can be dragged: the Start/End handles on the notes, or the
// purple tabs on the seek bar. Edges snap to the nearest beat.
const loopEdges = { axis: 'y', a: null, b: null }; // filled in by draw()/drawStaff() each frame
const sheetX = {}; // drawStaff() leaves t(x) here: the song time at x on the sheet music (Cut measures taps)
let loopGrab = null; // 'a' | 'b' while one is held (drawn brighter)
function setLoopEdge(edge, t) {
  if (!engine?.loop) return;
  loopGrab = edge;
  engine.loop = moveEdge(engine.loop, edge, t, { duration: engine.score.duration, beats: engine.score.beats });
  if (coach) coach.a = engine.loop.a; // the coach keeps teaching the part you widened or narrowed
}
function loopDone() {
  loopGrab = null;
  const l = engine?.loop;
  if (l && (engine.time < l.a - 0.05 || engine.time >= l.b)) { engine.seek(l.a); piano.stopAll(); }
  if (coach && sel >= 0) coachUI();
  if (keyZoom !== 'full') { keyPan = 0; updateKeyLayout(); }
  keepSpot(true);
}
for (const edge of ['a', 'b']) {
  const tab = $(edge === 'a' ? 'loopA' : 'loopB');
  tab.addEventListener('pointerdown', (e) => {
    if (!engine?.loop) return;
    e.preventDefault(); tab.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const r = $('seek').getBoundingClientRect();
      setLoopEdge(edge, rangeT(ev.clientX - r.left, engine.score.duration, r.width));
    };
    const up = () => {
      tab.removeEventListener('pointermove', move); tab.removeEventListener('pointerup', up); tab.removeEventListener('pointercancel', up);
      loopDone();
    };
    tab.addEventListener('pointermove', move); tab.addEventListener('pointerup', up); tab.addEventListener('pointercancel', up);
  });
}
/** The loop's band and tabs on the seek bar (only touched when the loop or the bar's width changed). */
function loopBarUI() {
  const l = engine.loop, w = $('seek').clientWidth;
  const key = l ? `${l.a.toFixed(2)}-${l.b.toFixed(2)}-${w}-${loopGrab}` : '';
  if (loopBarUI.key === key) return;
  loopBarUI.key = key;
  $('loopBar').hidden = !l;
  if (!l) return;
  const max = engine.score.duration, xa = rangeX(l.a, max, w), xb = rangeX(l.b, max, w);
  $('loopBand').style.left = xa + 'px'; $('loopBand').style.width = Math.max(2, xb - xa) + 'px';
  $('loopA').style.left = xa + 'px'; $('loopB').style.left = xb + 'px';
  $('loopA').classList.toggle('held', loopGrab === 'a'); $('loopB').classList.toggle('held', loopGrab === 'b');
}
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
  if (e.target.tagName === 'TEXTAREA' || $('chordDlg').open) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return; // the browser's own shortcuts
  if (laptopOn() && !pageOn) { // the letters are piano keys
    // the space bar is the thumbs while the music runs, and starts it when it doesn't; Return does both
    const panel = e.target.closest?.('.pop,#welcome,#onramp,#news,#opts');
    if (e.code === 'Space' && e.repeat) { e.preventDefault(); return; }
    if (e.code === 'Enter' && !panel) { e.preventDefault(); if (!e.repeat) togglePlay(); return; }
    if (LAPTOP_ROLE.has(e.code) && (e.code !== 'Space' || engine?.playing)) { e.preventDefault(); if (!e.repeat) laptopPress(e.code); return; }
    if (e.code === 'ArrowUp' || e.code === 'ArrowDown') { e.preventDefault(); setSpeed(+$('speed').value + (e.code === 'ArrowUp' ? 5 : -5)); return; }
  }
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.code === 'ArrowLeft') engine?.seek(engine.time - 5);
  else if (e.code === 'ArrowRight') engine?.seek(engine.time + 5);
  else if (e.code === 'KeyL') $('loop').click();
  else if (QWERTY[e.key] != null && !e.repeat) { piano.start(); keyDown(QWERTY[e.key] + octave, 0.7); }
});
addEventListener('keyup', (e) => { if (lapDown.has(e.code)) { laptopRelease(e.code); return; } if (QWERTY[e.key] != null) keyUp(QWERTY[e.key] + octave); });
// computer-keyboard fallback: one octave from C4 on the home row
const QWERTY = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12 };
let octave = 60;

// ---------- playing keys (MIDI keyboard, touch, mouse, computer keys) ----------
// fromKeyboard: true for a MIDI keyboard, 'mic' for an acoustic piano heard through the mic (it sounds by itself,
// and is heard `ago` seconds after the key went down)
function keyDown(p, vel, fromKeyboard = false, ago = 0) {
  if (fromKeyboard !== 'mic') piano.down(p, vel, fromKeyboard);
  const r = engine ? engine.press(p, ago) : 'free';
  if (drill && engine.score.drill) drill.score.press(r);
  pressed.set(p, engine && (engine.hands.R === 'you' || engine.hands.L === 'you') ? r : 'free');
  if (engine) pressedHand.set(p, r === 'hit' ? engine.lastHit.hand : pressedStaff(engine.score.notes, p, engine.time, engine.hands));
  // During Step 3 of the welcome tour, tapping the glowing waiting note smoothly graduates into live Learn 1!
  if (tourStep === 2 && r === 'hit') finishTour({ play: true, celebrated: true });
}
// fromMic: the mic only guesses when a key came up (the sound fades), so that doesn't take back a chord key
function keyUp(p, fromMic = false) {
  piano.up(p); pressed.delete(p);
  if (!fromMic && engine?.release(p)) chordHint = performance.now();
}
let chordHint = -1e9; // when Wait for me last took back a key let go before its whole chord was down

// ---------- Listen with mic: an acoustic piano heard through the iPad's microphone ----------
// The notes it hears count like a MIDI keyboard's: Wait for me, scoring, the reading drill.
const micHeld = new Set();
const mic = new Mic({
  onDown: (p, vel, info) => {
    if (micHeld.has(p)) { micHeld.delete(p); keyUp(p, true); }
    micHeld.add(p);
    keyDown(p, vel, 'mic', info.ago);
    micSeen(p);
  },
  onUp: (p) => { if (micHeld.delete(p)) keyUp(p, true); },
  // the keys the song wants from you now: the chord it waits for or is about to reach (these are easier to hear)
  expected: () => {
    if (!engine || !(engine.hands.R === 'you' || engine.hands.L === 'you')) return null;
    const notes = engine.score.notes, t = engine.time, sp = engine.speed;
    const set = new Set();
    let next = null;
    for (const n of notes) {
      if (n.t > t + 1.5 * sp) break;
      if (!engine.mine(n) || n.hit || n.miss || n.t < t - 0.4 * sp) continue;
      if (!next) next = n;
      if (n.t - next.t < 0.05 || Math.abs(n.t - t) < 0.3 * sp) set.add(n.p);
    }
    return set;
  },
  // the iPad's own notes (the other hand, the metronome) coming out of its speaker aren't you playing
  ignore: (p, expected, rise = 99) => {
    const s = piano.soundedNear(p);
    return s === 'same' || s === 'click' || (s === 'overtone' && (!expected || rise < 1.38));
  },
});
function micSeen(p) {
  const msg = '🎤 Heard ' + noteName(p);
  if ($('micState')) $('micState').textContent = msg;
  if ($('youMicState')) $('youMicState').textContent = msg;
}
function micUI() {
  micListening = !!mic.on;
  $('micOn').checked = mic.on;
  $('micOpts').hidden = !mic.on;
  const msg = !mic.on
    ? (mic.supported ? 'Play an acoustic piano and Keys hears which keys you press' : 'No microphone in this browser')
    : ($('micState').textContent.startsWith('🎤') ? $('micState').textContent : '🎤 Listening… play a key');
  $('micState').textContent = msg;
  $('youMicBtn').classList.toggle('on', mic.on);
  $('youMicTitle').textContent = mic.on ? '🎤 Listening with mic (On)' : '🎤 Listen with mic (acoustic piano)';
  $('youMicState').textContent = mic.on ? msg : 'Play a real piano and Keys listens through the mic';
  $('youMicMeter').hidden = !mic.on;
  youUI();
  syncMicMeter();
}
async function micStart() {
  try {
    const sens = +($('micSens')?.value || 1.2);
    await mic.start({ cancelEcho: $('micEcho').checked, sensitivity: sens });
    if (mic.on) {
      storeSet('player.mic', '1');
      $('micState').textContent = '🎤 Listening… play a key';
    }
  } catch (e) {
    storeSet('player.mic', '');
    $('micState').textContent = 'The microphone is off: ' + (e.name === 'NotAllowedError' ? 'allow Keys to use it in Settings > Privacy > Microphone' : e.message);
  }
  micUI();
}
mic.onEnded = () => { micUI(); say('The microphone stopped (another app may be using it)', 1); };
$('micOn').onchange = () => { if ($('micOn').checked) micStart(); else { mic.stop(); micHeld.clear(); storeSet('player.mic', ''); micUI(); } };
$('youMicBtn').onclick = () => { $('micOn').checked = !mic.on; $('micOn').onchange(); };
// Default echoCancellation OFF on iPad (Apple's VoiceProcessing AEC aggressively suppresses piano chords!)
if (!localStorage['player.micRaw2']) { storeSet('player.micRaw2', '1'); storeSet('player.micEcho', '0'); }
$('micEcho').checked = localStorage['player.micEcho'] === '1';
$('micEcho').onchange = () => { storeSet('player.micEcho', $('micEcho').checked ? '1' : '0'); if (mic.on) { mic.stop(); micStart(); } };
const micSensVal = Math.max(0.6, Math.min(2.2, +(localStorage['player.micSens'] || 1.2)));
$('micSens').value = String(micSensVal);
$('micSensOut').textContent = micSensVal.toFixed(1) + '×';
$('micSens').oninput = () => {
  const v = +$('micSens').value;
  $('micSensOut').textContent = v.toFixed(1) + '×';
  storeSet('player.micSens', String(v));
  mic.setSensitivity(v);
};
// the input level, as a bar under the switch (runs only while the mic is on)
let micMeterRaf = 0;
function micMeter() {
  micMeterRaf = 0;
  if (!mic.on) { $('micLevel').style.width = '0%'; $('youMicLevel').style.width = '0%'; return; }
  const w = Math.min(100, Math.round(Math.sqrt(mic.level) * 300)) + '%';
  $('micLevel').style.width = w;
  $('youMicLevel').style.width = w;
  micMeterRaf = requestAnimationFrame(micMeter);
}
function syncMicMeter() {
  if (mic.on && !micMeterRaf) micMeterRaf = requestAnimationFrame(micMeter);
  else if (!mic.on && micMeterRaf) { cancelAnimationFrame(micMeterRaf); micMeterRaf = 0; $('micLevel').style.width = '0%'; $('youMicLevel').style.width = '0%'; }
}
// an older iPad app can't use the mic (it has no permission to ask for it): no switch there until it's updated
const micAllowed = mic.supported && (!window.__nativeMIDI || window.__appCanMic);
$('micOn').closest('label').hidden = $('micBox').hidden = $('youMic').hidden = !micAllowed;
micUI();
if (localStorage['player.mic'] === '1' && micAllowed) micStart();
// the piano, the song and the mic stay audible after the iPad interrupts the sound (making a song, a preview, …)
keepAudioAlive(() => [piano.rawContext, backing.ctx, mic.ctx]);

// a keyboard that echoes what it's sent (MIDI thru) would look like you playing the song's notes: skip those
const echoed = new Set();
const midi = new MidiInput({
  onDown: (p, vel) => {
    if (piano.toKeyboard && piano.isEcho(p)) { echoed.add(p); return; }
    keyDown(p, vel, true);
  },
  onUp: (p) => { if (echoed.delete(p)) return; keyUp(p); },
  onPedal: (down) => piano.pedal(down),
  onChange: (names, outs) => { $('midiState').textContent = names.length ? '🎹 ' + names.join(', ') : 'No MIDI keyboard'; outputsUI(outs); },
});

// Sustain pedal on/off for the iPad's piano (and the app's Free play piano)
const pedalSet = () => {
  piano.usePedal = $('pedalOn').checked;
  window.webkit?.messageHandlers?.midi?.postMessage({ type: 'app', set: 'pedal', on: $('pedalOn').checked });
};
$('pedalOn').checked = localStorage['player.pedal'] !== '0';
$('pedalOn').onchange = () => { storeSet('player.pedal', $('pedalOn').checked ? '1' : '0'); pedalSet(); };
pedalSet();
// ---------- Song sound: iPad speaker, the keyboard's own sound (MIDI out), or both ----------
let outs = [];
function outputsUI(list = outs) {
  outs = list || [];
  $('soundRow').hidden = !outs.length;
  $('soundPortRow').hidden = outs.length < 2;
  const want = localStorage['player.soundPort'] || '';
  $('soundPort').replaceChildren(...outs.map((o) => new Option(o.name, o.name)));
  if (outs.some((o) => o.name === want)) $('soundPort').value = want;
  applySound();
}
function applySound() {
  const port = outs.find((o) => o.name === $('soundPort').value) || outs[0] || null;
  const route = $('soundOut').value;
  piano.setOutput(port, route);
  $('soundOut').title = route === 'ipad' ? 'The song and the keys you touch play on the iPad'
    : 'The song plays on ' + (port?.name || 'the keyboard') + "'s own sound" + (route === 'both' ? ', and on the iPad' : '')
      + '. Backing tracks still play on the iPad.';
}
$('soundOut').value = localStorage['player.soundOut'] || 'ipad';
$('soundOut').onchange = () => { storeSet('player.soundOut', $('soundOut').value); applySound(); };
$('soundPort').onchange = () => { storeSet('player.soundPort', $('soundPort').value); applySound(); };
$('midiState').textContent = midi.supported ? 'Connect keyboard' : 'No Web MIDI in this browser';
$('midiState').onclick = async () => {
  try { await piano.start(); await midi.connect(); } catch (e) { say('MIDI access was blocked: ' + e.message, 1); }
};
const NEWS_VERSION = '2026-12-27b';
if (window.__nativeMIDI) {
  // inside the iPad app: the song title opens the app's Songs list (where Make MIDI and tabs live);
  // the gear's panel ends with App settings
  document.body.classList.add('app');
  $('makeLink').hidden = true;
  $('appSec').hidden = false;
  const tell = (m) => window.webkit?.messageHandlers?.midi?.postMessage(m);
  $('title').onclick = () => tell('songs');
  // the Songs button (left of the title): the app opens its Songs drawer from the left with its close button right over this one
  $('songsBtn').hidden = false;
  $('songsBtn').onclick = () => {
    pop('opts', false);
    const r = $('songsBtn').getBoundingClientRect();
    window.webkit?.messageHandlers?.midi?.postMessage({ type: 'songs', rect: [r.left, r.top, r.width, r.height] });
  };
  // What's new: once per batch of changes, for people who have used Keys before (new ones get the welcome tour instead)
  if (localStorage['keys.welcomed'] && localStorage['keys.news'] !== NEWS_VERSION) $('news').hidden = false;
  $('newsOk').onclick = () => { $('news').hidden = true; storeSet('keys.news', NEWS_VERSION); };
  // App settings live in the drawer too (they used to be a separate sheet in the app)
  const appState = (st) => {
    if ('useMac' in st) $('useMac').checked = !!st.useMac;
    if ('playerURL' in st) $('playerURL').value = st.playerURL;
    // iCloud: only in app builds that have it (nil = not offered)
    // Free play: the app plays the keyboard (also in the background); this page stays quiet for keyboard notes
    if ('freePlay' in st) {
      window.__nativePiano = !!st.freePlay;
      $('freePlayRow').hidden = false;
      $('freePlay').checked = !!st.freePlay;
    }
    if ('icloud' in st) {
      $('icloudRow').hidden = false;
      $('icloud').checked = !!st.icloud;
      $('icloudState').hidden = !st.icloudState;
      $('icloudState').textContent = st.icloudState || '';
    }
  };
  window.__appState = appState;
  if (window.__appSettings) appState(window.__appSettings);
  if (window.__appCanFreePlay) { $('freePlayRow').hidden = false; $('freePlay').checked = !!window.__nativePiano; }
  $('freePlay').onchange = () => {
    window.__nativePiano = $('freePlay').checked;
    if (window.__nativePiano) piano.stopAll(); // notes the page was holding: the app takes over from here
    window.webkit?.messageHandlers?.midi?.postMessage({ type: 'app', set: 'freePlay', on: $('freePlay').checked });
  };
  $('icloud').onchange = () => window.webkit?.messageHandlers?.midi?.postMessage({ type: 'app', set: 'icloud', on: $('icloud').checked });
  // on an iPhone, the words say iPhone (the page was written for the iPad)
  if (window.__appDevice && window.__appDevice !== 'iPad') {
    const dev = window.__appDevice, w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) if (n.nodeValue.includes('iPad')) n.nodeValue = n.nodeValue.replaceAll('iPad', dev);
    for (const el of document.querySelectorAll('[title*="iPad"]')) el.title = el.title.replaceAll('iPad', dev);
  }
  $('useMac').onchange = () => window.webkit?.messageHandlers?.midi?.postMessage({ type: 'app', set: 'useMac', on: $('useMac').checked });
  $('reloadBtn').onclick = () => tell('reload');
  $('playerURLUse').onclick = () => window.webkit?.messageHandlers?.midi?.postMessage({ type: 'app', set: 'playerURL', url: $('playerURL').value.trim() });
  $('playerURLReset').onclick = () => window.webkit?.messageHandlers?.midi?.postMessage({ type: 'app', set: 'playerURL', url: '' });
  $('spikeBtn').onclick = () => { pop('opts', false); tell('spike'); };
  tell('appUI'); // lets the app hide its own fallback buttons
  // inside the iPad app: keyboards come from CoreMIDI, so listen right away; the button pairs Bluetooth ones
  midi.onChange = (names, list) => {
    $('midiState').textContent = names.length ? '🎹 ' + names.join(', ') : 'Pair Bluetooth keyboard';
    outputsUI(list);
  };
  midi.connect();
  $('midiState').onclick = () => window.__nativeMIDI.pairBluetooth();
} else if (midi.supported) navigator.permissions?.query({ name: 'midi' }).then((s) => { if (s.state === 'granted') midi.connect(); }).catch(() => {});

const touches = new Map();
// drag the falling notes up and down to move through the song (down = later, as if pulling the notes onto the keys)
let drag = null;
canvas.addEventListener('pointerdown', (e) => {
  if (engine?.loop && !editing && !drag && e.offsetY < (sheetView ? sheetH(H) : H - keyH)) { // a loop's start or end line: drag it
    const E = loopEdges, vis = (k) => E[k] != null && E[k] >= E.min && E[k] <= E.max;
    const edge = edgeAt({ a: vis('a') ? E.a : null, b: vis('b') ? E.b : null }, E.axis === 'x' ? e.offsetX : e.offsetY, e.pointerType === 'mouse' ? 10 : 22);
    if (edge) {
      canvas.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, edge, x: e.offsetX, y0: e.offsetY, t0: engine.loop[edge] };
      return;
    }
  }
  if (lay?.mode === 'laptop' && e.offsetY >= H - keyH) { // a click on a laptop key plays it
    const code = codeAt(lay, e.offsetX, e.offsetY);
    if (code) { canvas.setPointerCapture(e.pointerId); laptopPress(code); touches.set(e.pointerId, code); }
    return;
  }
  const p = keyAt(lay, keyH, H, e.offsetX, e.offsetY);
  if (p == null) {
    if (!engine || drag) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, y0: e.offsetY, t0: engine.time, playing: engine.playing };
    drag.x = e.offsetX; // in Edit mode a tap (no drag) selects or adds a note
    return;
  }
  piano.start(); canvas.setPointerCapture(e.pointerId);
  touches.set(e.pointerId, p); keyDown(p, 0.7);
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dy = e.offsetY - drag.y0, dx = e.offsetX - drag.x;
  if (drag.edge) { // moving the loop's start or end (the notes stay where they are)
    let t;
    if (sheetView) {
      const beats = engine.score.beats, L = staffLayout(W, sheetH(H), lookahead, lyricH()), sp = spacing(sheetFor(engine.score), L.ppb / L.s);
      t = timeAtBeat(beats, sp.b(sp.u(beatPos(beats, drag.t0)) + dx / L.s));
    } else t = drag.t0 - dy / ((H - keyH) / lookahead);
    setLoopEdge(drag.edge, t);
    return;
  }
  if (!drag.moved && Math.abs(sheetView ? dx : dy) < 6) return;
  if (!drag.moved) { drag.moved = true; engine.playing = false; piano.stopAll(); backing.stop(); }
  if (sheetView) { // sheet music: drag left to move on through the song, right to go back
    const beats = engine.score.beats, L = staffLayout(W, sheetH(H), lookahead, lyricH()), sp = spacing(sheetFor(engine.score), L.ppb / L.s);
    scrubTo(timeAtBeat(beats, sp.b(sp.u(beatPos(beats, drag.t0)) - dx / L.s)));
  } else scrubTo(drag.t0 + dy / ((H - keyH) / lookahead));
});
/** Seek while dragging the paused music, sounding each note that crosses the play line (either way). */
function scrubTo(t) {
  const from = engine.time;
  engine.seek(t);
  const lo = Math.min(from, t), hi = Math.max(from, t);
  if (hi - lo > 4) return; // a big jump: don't play a smear of notes
  let n = 0;
  for (const note of engine.score.notes) {
    if (note.t > lo && note.t <= hi && n++ < 10) handPlay(note.p, Math.min(note.d, 0.6), note.v ?? 0.7, note.hand);
  }
}
const lift = (e) => {
  if (drag && e.pointerId === drag.id && drag.edge) { drag = null; loopDone(); return; }
  if (drag && e.pointerId === drag.id) {
    if (!drag.moved && editing && e.type === 'pointerup') editTap(drag.x, drag.y0);
    else if (!drag.moved && e.type === 'pointerup' && document.body.classList.contains('headHidden')) headPeek = performance.now() + 4000;
    if (drag.moved && drag.playing) engine.playing = true;
    drag = null;
    return;
  }
  const p = touches.get(e.pointerId); if (p != null) { if (typeof p === 'string') laptopRelease(p); else keyUp(p); touches.delete(e.pointerId); }
};
canvas.addEventListener('pointerup', lift);
canvas.addEventListener('pointercancel', lift);

// ---------- learning: song map, practice coach, play-now notes, song card ----------
// The song map cuts the song into parts (from the tab's [Verse]/[Chorus] when there is one, otherwise from
// music that repeats), colours them by how hard they are and numbers them in a good order to learn them.
// Tapping a part loops it and opens the coach: right hand, left hand, both slowly, then up to full speed.
// Playing along, three clean passes in a row move you on by themselves.
let map = [], keyInfo = null, sel = -1, coach = null;
const LEVELS = ['Easier', 'Harder', 'Hardest'];
const learnedKey = () => 'player.learned:' + (engine?.score.title || '') + (song && layer ? ':' + part : '');
function loadLearned() { try { return new Set(JSON.parse(localStorage[learnedKey()] || '[]')); } catch { return new Set(); } }
function saveLearned(set) { try { localStorage[learnedKey()] = JSON.stringify([...set]); } catch {} }

/** New notes: cut the song into parts again. keep = the same song (Part or Simplify changed). */
function buildMap(keep) {
  const was = keep && sel >= 0 ? map[sel] : null;
  map = songMap(engine.score, partsNow());
  songKey = detectKey(original.notes, engine.score.sheet?.key || '');
  keyInfo = transposeKey(songKey, shiftNow());
  verUI();
  stripUI();
  mapShow();
  if (!was) { if (coach || sel >= 0) closeCoach(false); return; }
  sel = map.findIndex((s) => s.barA === was.barA && s.barB === was.barB);
  if (sel < 0) sel = map.findIndex((s) => s.i === was.i);
  if (sel < 0) closeCoach(true);
  else { engine.loop = { a: map[sel].a, b: map[sel].b }; coach.a = map[sel].a; coach.steps = stepsFor(map[sel]); coach.step = Math.min(coach.step, coach.steps.length - 1); coachUI(); stripUI(); if (keyZoom !== 'full') { keyPan = 0; updateKeyLayout(); } }
}
function mapShow() { $('map').hidden = !mapOn || map.length < 2 || !!engine?.score.drill; // a drill has no parts to learn
  if ($('map').hidden) pop('about', false); }
function stripUI() {
  const learned = loadLearned();
  $('strip').replaceChildren(...map.map((s, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `seg l${s.level}` + (learned.has(s.group) ? ' done' : '') + (i === sel ? ' sel' : '');
    b.style.flexGrow = Math.max(0.6, s.b - s.a).toFixed(2);
    b.innerHTML = `${s.order}<small></small>`;
    b.querySelector('small').textContent = s.name;
    b.title = `Learn ${s.order} of ${map.groups}: ${s.name}, bars ${s.barA}–${s.barB} (${LEVELS[s.level].toLowerCase()})`
      + (s.repeats > 1 ? `, comes ${s.repeats} times` : '') + '. Tap to loop it and learn it step by step.';
    b.onclick = () => selectPart(i);
    return b;
  }));
  stripUI.cur = -1;
}

const STEP_TIPS = {
  right: 'Right hand alone, slowly. Keep the same fingers every time.',
  left: 'Left hand alone, slowly. Listen for how it fits under the tune.',
  both: 'Both hands together, still slowly. Wrong notes are fine; keep going.',
  ramp: 'Go slow enough to get it right, and look ahead to what comes next. Two clean passes in a row add about 3 beats a minute, up to full speed.',
};
function stepsFor(s) {
  const has = (h) => engine.score.notes.some((n) => n.hand === h && n.t >= s.a && n.t < s.b);
  const R = has('R'), L = has('L');
  if (R && L) return [
    { hands: 'right', speed: 60, title: 'Right hand alone', tip: STEP_TIPS.right },
    { hands: 'left', speed: 60, title: 'Left hand alone', tip: STEP_TIPS.left },
    { hands: 'both', speed: 60, title: 'Both hands, slowly', tip: STEP_TIPS.both },
    { hands: 'both', speed: 70, ramp: true, title: 'Up to full speed', tip: STEP_TIPS.ramp },
  ];
  const h = L ? 'left' : 'right', name = L ? 'Left hand' : 'Right hand';
  return [
    { hands: h, speed: 60, title: name + ', slowly', tip: STEP_TIPS[h] },
    { hands: h, speed: 70, ramp: true, title: 'Up to full speed', tip: STEP_TIPS.ramp },
  ];
}
function selectPart(i) {
  if (sel === i) return closeCoach(true);
  const first = !coach;
  if (first) coach = { prev: { hands: $('hands').value, speed: $('speed').value } };
  sel = i;
  const s = map[i];
  engine._a = null;
  engine.loop = { a: s.a, b: s.b };
  Object.assign(coach, { a: s.a, steps: stepsFor(s), step: 0, streak: 0, last: null, finished: false });
  applyStep();
  $('coach').hidden = tourStep >= 0;
  stripUI();
  if (keyZoom !== 'full') { keyPan = 0; updateKeyLayout(); }
  keepSpot(true);
}
function applyStep() {
  const st = coach.steps[coach.step];
  $('hands').value = st.hands;
  keyPan = 0;
  handsToRL();
  setSpeed(st.speed);
  coach.streak = 0; coach.slips = 0;
  engine.seek(engine.loop ? engine.loop.a : map[sel].a);
  piano.stopAll();
  coachUI();
}
function closeCoach(restore) {
  if (coach?.prev && restore) { $('hands').value = coach.prev.hands; if (coach.prev.wait != null) $('wait').checked = coach.prev.wait; handsToRL(); setSpeed(+coach.prev.speed); }
  if (sel >= 0 && engine?.loop && engine.loop.a === coach?.a) engine.loop = null;
  coach = null; sel = -1;
  $('coach').hidden = true;
  $('coachRenameRow').hidden = true;
  stripUI();
  if (keyZoom !== 'full') { keyPan = 0; updateKeyLayout(); }
}
const toast = (t) => { say(t); clearTimeout(toast.t); toast.t = setTimeout(() => { if ($('msg').textContent === t) say(''); }, 3500); };
/** The loop went round: count a clean pass (9 in 10 of your notes right, wrong keys count against you). */
// ---------- Play along: the song doesn't wait, you get a score ----------
// Mode (in the toolbar) = Wait for me / Play along; it is the same setting as Wait for me in the gear.
const pct = (p) => Math.round((100 * p.hit) / Math.max(1, p.total + p.wrong));
function alongResult(p, what) {
  if (engine.wait || !p.total || (coach && sel >= 0)) return;
  const n = pct(p);
  const cheer = n >= 95 ? 'Brilliant!' : n >= 85 ? 'Great!' : n >= 70 ? 'Good.' : 'Keep going.';
  toast(`${what}: ${n}% · ${p.hit} of ${p.total} notes${p.wrong ? ` · ${p.wrong} wrong keys` : ''} · best streak ${engine.best}. ${cheer}`);
}
let lastHitSeen = null, timingUntil = 0;
function scoreFrame(s) {
  const mine = engine.hands.R === 'you' || engine.hands.L === 'you';
  const on = !engine.wait && mine && !editing && $('coach').hidden && (engine.playing || s.acc != null); // a lesson shows its own score
  if ($('score').hidden === on) $('score').hidden = !on;
  if (!on) return;
  const p = engine.pass(engine.runFrom, Math.max(engine.runFrom, engine.time - engine.window * engine.speed));
  const h = engine.lastHit;
  if (h && h !== lastHitSeen) { lastHitSeen = h; timingUntil = performance.now() + 700; }
  const off = h?.off ?? 0, tol = 0.07 * engine.speed;
  const timing = performance.now() < timingUntil ? (Math.abs(off) <= tol ? 'On time' : off < 0 ? 'Early' : 'Late') : '';
  setText('scorePct', p.total ? pct(p) + '%' : '–');
  setText('scoreStreak', engine.streak > 1 ? `${engine.streak} in a row` : engine.best > 1 ? `best ${engine.best} in a row` : '');
  setText('scoreTiming', timing);
  $('scoreTiming').className = timing === 'On time' ? 'good' : timing ? 'off' : '';
}
function coachPass(p) {
  if (!coach || sel < 0 || !p.total || !p.hit) return;
  const acc = p.hit / (p.total + p.wrong);
  coach.last = Math.round(acc * 100);
  const st = coach.steps[coach.step];
  const speed = +$('speed').value, bpm = meter(engine.score).bpm;
  if (st.ramp && (speed < 100 || acc < 0.9)) {
    const r = ladder({ speed, streak: coach.streak, slips: coach.slips }, acc >= 0.9, bpm);
    coach.streak = r.streak; coach.slips = r.slips;
    if (r.move) {
      setSpeed(r.speed);
      const at = r.speed + '%' + (bpm ? ` (${Math.round((bpm * r.speed) / 100)} beats a minute)` : '');
      toast(r.move > 0 ? `2 clean passes! Up to ${at}` : `A little slower, so it comes out right: ${at}`);
    }
  } else if (acc < 0.9) coach.streak = 0;
  else if (++coach.streak >= 3) nextStep(true);
  coachUI();
}
function nextStep(earned) {
  if (coach.step + 1 < coach.steps.length) {
    coach.step++;
    applyStep();
    toast((earned ? '3 clean passes! ' : '') + 'Next: ' + coach.steps[coach.step].title.toLowerCase());
  } else {
    coach.finished = true;
    const set = loadLearned(); set.add(map[sel].group); saveLearned(set);
    toast(`You can play ${map[sel].name}! Ticked off on the song map.`);
    stripUI(); coachUI();
  }
  keepSpot(true);
}
function coachUI() {
  if (!coach || sel < 0) return;
  const s = map[sel], st = coach.steps[coach.step];
  $('coachTitle').textContent = `Learn ${s.order} of ${map.groups} · ${s.name}`;
  $('coachSub').textContent = `Bars ${s.barA}–${s.barB} · ${LEVELS[s.level]}` + (s.repeats > 1 ? ` · comes ${s.repeats} times` : '');
  $('coachSteps').replaceChildren(...coach.steps.map((x, i) => {
    const li = document.createElement('li');
    li.className = i === coach.step && !coach.finished ? 'on' : i < coach.step || coach.finished ? 'ok' : '';
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `<span class="n">${i < coach.step || coach.finished ? '✓' : i + 1}</span><span></span><small>${x.ramp ? x.speed + '→100%' : x.speed + '%'}</small>`;
    b.children[1].textContent = x.title;
    b.onclick = () => { coach.step = i; coach.finished = false; applyStep(); };
    li.append(b);
    return li;
  }));
  const climbing = st.ramp && +$('speed').value < 100, need = climbing ? LADDER.clean : 3;
  const tip = $('coachTip');
  tip.textContent = coach.finished ? 'Done! Keep replaying it now and then so it stays fresh, or pick the next part on the map.' : st.tip + ' ';
  if (!coach.finished) {
    const dots = document.createElement('span'); dots.id = 'dots';
    for (let i = 0; i < need; i++) dots.append(Object.assign(document.createElement('i'), { className: i < coach.streak ? 'f' : '' }));
    const lab = document.createElement('span'); lab.style.color = 'var(--dim)'; lab.style.fontSize = '12px';
    lab.textContent = climbing ? '2 clean passes in a row speed it up:' : '3 clean passes in a row:';
    tip.append(document.createElement('br'), lab, dots);
    if (coach.last != null) tip.append(Object.assign(document.createElement('span'), { id: 'coachLast', textContent: `last pass ${coach.last}%` }));
  }
  const mini = $('coachMini');
  mini.textContent = coach.finished ? `${s.name}: done ✓` : `${s.name} · ${coach.step + 1}/${coach.steps.length} ${st.title}`;
  if (!coach.finished) for (let i = 0; i < need; i++) mini.append(Object.assign(document.createElement('i'), { className: i < coach.streak ? 'f' : '' }));
  if (coach.last != null && !coach.finished) mini.append(` ${coach.last}%`);
  $('coachNext').hidden = coach.finished || coach.step + 1 >= coach.steps.length;
  const done = loadLearned().has(s.group);
  $('coachDone').textContent = done ? 'Untick this part' : '✓ I can play this';
  const canEdit = !!partsKey() && map.length > 0 && engine.score.bars?.length >= 2;
  $('coachParts').hidden = !canEdit;
  if (canEdit) {
    const loopMoved = !!engine.loop && (Math.abs(engine.loop.a - s.a) > 0.25 || Math.abs(engine.loop.b - s.b) > 0.25);
    $('coachSaveLoop').hidden = !loopMoved;
    $('coachMergePrev').hidden = sel <= 0;
    $('coachMergeNext').hidden = sel >= map.length - 1;
    const canSplit = s.j - s.i >= 2;
    $('coachSplit').hidden = !canSplit;
    if (canSplit) {
      const curBar = barIdxNear(engine.time);
      const inside = curBar > s.i && curBar < s.j;
      $('coachSplit').textContent = inside ? `Split at bar ${engine.score.bars[curBar].n}` : 'Split in half';
    }
    $('coachResetParts').hidden = !loadParts();
  }
}
function barIdxNear(t) {
  const bars = engine?.score?.bars || [];
  if (!bars.length) return 0;
  let lo = 0, hi = bars.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m].t <= t + 0.05) lo = m; else hi = m - 1; }
  if (lo + 1 < bars.length && bars[lo + 1].t - t < t - bars[lo].t) lo++;
  return lo;
}
function coachEditParts(nextList, focusIdx) {
  if (!nextList?.length) return;
  editParts(() => nextList);
  const idx = Math.max(0, Math.min(map.length - 1, focusIdx));
  if (map[idx]) {
    sel = idx;
    if (!coach) coach = { prev: { hands: $('hands').value, speed: $('speed').value }, step: 0, streak: 0, last: null, finished: false };
    engine.loop = { a: map[idx].a, b: map[idx].b };
    coach.a = map[idx].a; coach.steps = stepsFor(map[idx]); coach.step = Math.min(coach.step, coach.steps.length - 1);
    $('coach').hidden = false;
    coachUI(); stripUI();
    if (keyZoom !== 'full') { keyPan = 0; updateKeyLayout(); }
  }
}
$('coachMergePrev').onclick = () => {
  if (sel <= 0) return;
  const next = mergeParts(map, sel, -1);
  if (next) { coachEditParts(next, sel - 1); toast(`Merged into ${map[sel].name}`); }
};
$('coachMergeNext').onclick = () => {
  if (sel < 0 || sel >= map.length - 1) return;
  const next = mergeParts(map, sel, 1);
  if (next) { coachEditParts(next, sel); toast(`Merged into ${map[sel].name}`); }
};
$('coachSplit').onclick = () => {
  const s = map[sel];
  if (!s || s.j - s.i < 2) return;
  const curBar = barIdxNear(engine.time);
  const at = curBar > s.i && curBar < s.j ? curBar : null;
  const next = splitPart(map, sel, at);
  if (next) { coachEditParts(next, sel); toast(`Split into ${map[sel].name} & ${map[sel + 1]?.name || ''}`); }
};
$('coachSaveLoop').onclick = () => {
  const s = map[sel], l = engine?.loop, bars = engine?.score?.bars;
  if (!s || !l || !bars?.length) return;
  const newI = barIdxNear(l.a);
  let newJ = l.b >= engine.score.duration - 0.3 ? bars.length : barIdxNear(l.b);
  if (newJ <= newI) newJ = Math.min(bars.length, newI + 1);
  const next = resizePart(map, sel, newI, newJ, bars.length);
  if (next) {
    const targetIdx = next.findIndex((p) => p.i === newI);
    coachEditParts(next, targetIdx >= 0 ? targetIdx : sel);
    toast(`Saved bars ${map[sel].barA}–${map[sel].barB} to ${map[sel].name}`);
  }
};
$('coachRename').onclick = () => {
  const s = map[sel];
  if (!s) return;
  $('coachRenameInp').value = s.name;
  $('coachRenameRow').hidden = false;
  setTimeout(() => { $('coachRenameInp').focus(); $('coachRenameInp').select(); }, 0);
};
function saveCoachRename() {
  const s = map[sel], name = $('coachRenameInp').value.trim().slice(0, 40);
  $('coachRenameRow').hidden = true;
  if (s && name && name !== s.name) {
    const next = map.map((p, k) => ({ i: p.i, name: k === sel ? name : p.name }));
    coachEditParts(next, sel);
  }
}
$('coachRenameSave').onclick = saveCoachRename;
$('coachRenameCancel').onclick = () => { $('coachRenameRow').hidden = true; };
$('coachRenameInp').onkeydown = (e) => { if (e.key === 'Enter') saveCoachRename(); if (e.key === 'Escape') $('coachRenameRow').hidden = true; };
$('coachResetParts').onclick = () => {
  const k = partsKey();
  if (k) storeDel(k);
  pageChanged();
  toast('Back to automatic parts');
};
$('coachClose').onclick = () => closeCoach(true);
$('coachNext').onclick = () => nextStep(false);
$('coachDone').onclick = () => {
  const set = loadLearned(), g = map[sel].group;
  if (set.has(g)) set.delete(g); else set.add(g);
  saveLearned(set); stripUI(); coachUI();
};
// ▾ shrinks the lesson to one small line (step, clean passes, last score) so it stays out of the falling notes;
// tap the line (or ▴) to open it again. Remembered for next time.
function coachMini(on) {
  $('coach').classList.toggle('mini', on);
  $('coachMin').textContent = on ? '▴' : '▾';
  $('coachMin').title = on ? 'Show the lesson steps' : 'Make this smaller (the lesson keeps going)';
  storeSet('player.coachMini', on ? '1' : '');
}
coachMini(!!localStorage['player.coachMini']);
$('coachMin').onclick = () => coachMini(!$('coach').classList.contains('mini'));
$('coachTitle').onclick = () => coachMini(true);
$('coachMini').onclick = () => coachMini(false);

// Before you start: key, counting, the parts and how to practise them
function aboutUI() {
  const sc = engine.score, k = keyInfo, m = meter(sc), learned = loadLearned();
  const P = (label, text) => { const p = document.createElement('p'); p.innerHTML = `<b>${label}</b> `; p.append(text); return p; };
  const out = [];
  if (k) {
    const n = k.accidentals.length;
    const where = sc.sheet?.key ? 'from the tab' : 'worked out from the notes';
    out.push(P('Key', `${k.name} (${where}). ` + (!n ? 'No sharps or flats: all white keys, the black ones only now and then.'
      : `${n} ${k.flats ? 'flat' : 'sharp'}${n > 1 ? 's' : ''}: ${k.accidentals.join(' ')}. `
        + (n <= 5 ? `Those are black keys${n === 5 ? ': all five of them' : ''}, so expect them often.` : ''))));
  }
  const pk = k && keyForSig(k.sig);
  if (pk) { // this key on the learning path: its scale and chords make the song's sharps or flats feel natural
    const p = P('Learning path', `${k.minor ? k.name + ' uses the same notes as ' + pk.name + '. ' : ''}Practising the ${pk.name} scale and chords first puts your fingers on the right black keys before you read a note. `);
    const b = document.createElement('button'); b.type = 'button'; b.textContent = pk.name + ' steps';
    b.onclick = () => openPath(pk.id);
    p.append(b); out.push(p);
  }
  const cs = chordSummary(sc.chords, k);
  if (cs.list.length) { // the song's chords as numbers: the same shapes and moves work in any key
    out.push(P('Chords', cs.list.slice(0, 8).map((c) => `${c.name} (${c.num})`).join(', ') + (cs.list.length > 8 ? ' and a few more' : '')
      + `. The six main chords (1, 4, 5, 2m, 3m, 6m) cover ${Math.round(100 * cs.six)}% of the song. The number counts up from ${k.minor ? spell(k.pc + 3, k.flats) + ', the major key with the same notes' : 'the key\'s own note'}.`));
  }
  const pr = practice.summary(practice.loadLog(localStorage), song?.title);
  if (pr.song?.secs >= 60) {
    out.push(P('Your practice', `${practice.mins(pr.song.secs)} on this song, over ${pr.song.days} day${pr.song.days > 1 ? 's' : ''}. `
      + `This week ${practice.mins(pr.week)} in all` + (pr.streak > 1 ? `, ${pr.streak} days in a row.` : '.')));
  }
  out.push(P('Counting', `${m.bpb} beats in a bar` + (m.bpm ? `, about ${m.bpm} a minute` : '') + `. Count ${m.count}.`));
  const nG = map.groups || 0, nDone = new Set(map.filter((s) => learned.has(s.group)).map((s) => s.group)).size;
  out.push(P('The parts', `${map.length} parts, ${nG} different ones to learn` + (nDone ? `; ${nDone} ticked off` : '')
    + '. The numbers are the order to learn them in, which is not the order you hear them: easier parts and the ones that come back often go first. Teal is easier, yellow harder, coral hardest. Tap a part to loop it with a step-by-step coach.'));
  out.push(P('The practice loop', 'A few bars at a time: right hand alone, left hand alone, then both, slowly. Move on after 3 clean tries in a row. Next day, start by replaying yesterday\'s part.'));
  out.push(P('Fingers', 'Turn on Finger numbers in ⚙︎: 1 is the thumb, 5 the little finger. They are a suggestion; whatever you pick, use the same fingers every time.'));
  const tip = document.createElement('p'); tip.className = 'tip';
  tip.textContent = 'Parts, difficulty and key are worked out by the computer, so take them as a guide.';
  out.push(tip);
  $('aboutBody').replaceChildren(...out);
}
$('aboutBtn').onclick = () => { if (!engine) return; aboutUI(); pop('about', $('about').hidden); };
$('aboutClose').onclick = () => pop('about', false);

/** Every frame: the play-now notes, the part you're in, and the coach losing its loop. */
function learnFrame() {
  if (sel >= 0 && (!engine.loop || Math.abs(engine.loop.a - coach.a) > 1e-3)) closeCoach(true); // Loop was cleared by hand
  let html = '';
  if (nowOn && !sheetView) { // (sheet music is for reading the notes yourself)
    const h = engine.hands, mine = h.R === 'you' || h.L === 'you';
    const show = mine ? { R: h.R === 'you' ? 'you' : 'hide', L: h.L === 'you' ? 'you' : 'hide' } : h;
    const nn = laptopOn() ? {} : nextNotes(engine.score.notes, engine.time, show, { flats: keyInfo ? keyInfo.flats : true, fingers });
    if (nn.R) html += `<span class="rh"><small>Right</small>${nn.R}</span>`;
    if (nn.L) html += `<span class="lh"><small>Left</small>${nn.L}</span>`;
  }
  if (learnFrame.html !== html) { learnFrame.html = html; $('now').innerHTML = html; }
  const top = $('lyric').hidden || !$('lyric').childElementCount ? '12px' : '58px';
  if ($('now').style.top !== top) $('now').style.top = top;
  if (!$('map').hidden) {
    const t = Math.max(0, engine.time);
    const i = map.findIndex((s) => t >= s.a && t < s.b);
    if (i !== stripUI.cur) {
      $('strip').children[stripUI.cur]?.classList.remove('cur');
      $('strip').children[i]?.classList.add('cur');
      stripUI.cur = i;
    }
  }
}

// ---------- the score page: the whole song on one page (page.js) ----------
// 𝄞 Whole song (next to the song map, and in ⚙︎ > Learn) shows the song as printed sheet music, line under line,
// with the song map's parts as numbered tags. Tap a bar to play from it, start a new part there, rename a part or
// join it to the one before, or learn it. Your parts are kept per song in localStorage player.parts:<title> as
// [{ t: song seconds, name }]; parts with the same name are the same music (learned once). Time and Bar lines set
// the time signature (player.meter:<title>).
const partsKey = () => (song && !song.drill ? 'player.parts:' + song.title : engine?.score?.demo ? 'player.parts:' + engine.score.title : null);
function loadParts() { try { const k = partsKey(); return k ? JSON.parse(localStorage[k] || 'null') : null; } catch { return null; } }
/** Your parts in the playing score's time (cut measures taken out), or the score's built-in sections. */
function partsNow() {
  const list = loadParts();
  if (!list?.length) return engine?.score?.sections || null;
  const cuts = cutsNow();
  return list.filter((p) => !cutAt(p.t, cuts)).map((p) => ({ t: toCut(p.t, cuts), name: p.name }));
}
let pageOn = false, pageEng = null, pageP = null, pageSel = null, pageNaming = false, pageParts = [], pageUserScroll = 0, pageAutoScroll = false;
let pageMode = localStorage['player.pageMode'] === 'sheet' ? 'sheet' : 'lead';
let leadSheet = null, leadSelChord = null, leadCur = { rowId: -1, chordIdx: -1, wordId: -1 };
let leadFontSize = Math.max(14, Math.min(28, +(localStorage['player.leadSize'] || 18)));
let leadCols = localStorage['player.leadCols'] === '2' ? 2 : 1;
const LEVEL_COL_LS = ['#2ee6c5', '#ffc94d', '#ff7a59'];

function leadLyricsNow() {
  if (!engine) return [];
  const sc = engine.score;
  let L = prepLyrics(sc.lyrics0 || sc.lyrics) || heardLyrics() || [];
  if (L.length && sc.cuts?.length) L = cutLyrics(L, sc.cuts);
  return L;
}
function leadChordsNow() {
  if (!engine) return [];
  if (engine.score.chords?.length) return engine.score.chords;
  if (layer?.chords?.length) {
    const s = shiftNow();
    const cuts = cutsNow();
    let cs = layer.chords.map((c) => (s ? { ...c, name: transposeName(c.name, s), label: c.label && transposeName(c.label, s) } : { ...c }));
    if (cuts.length) cs = cutScore({ notes: [], chords: cs, duration: song?.duration || engine.score.duration }, cuts).chords || [];
    return cs;
  }
  return [];
}
function leadHeadUI() {
  const isLead = pageMode === 'lead';
  for (const b of $('pageModeSeg').children) b.classList.toggle('on', b.dataset.m === pageMode);
  $('pageTimeChip').hidden = isLead;
  $('pageBar1').hidden = isLead;
  $('leadKeyWrap').hidden = !isLead || !song || !!song.drill || !songKey;
  $('leadNumsBtn').hidden = !isLead;
  $('leadSizeWrap').hidden = !isLead;
  $('leadColsBtn').hidden = !isLead;
  $('pageCanvas').hidden = isLead;
  $('pageSpacer').hidden = isLead;
  $('leadBody').hidden = !isLead;
  if (isLead) {
    const curK = songKey ? transposeKey(songKey, keyShift) : keyInfo;
    $('leadKeyVal').textContent = curK ? keyLabel(curK) : 'Key';
    $('leadKeyDown').disabled = keyShift <= -6;
    $('leadKeyUp').disabled = keyShift >= 6;
    $('leadNumsBtn').classList.toggle('on', chordNums);
    $('leadColsBtn').classList.toggle('on', leadCols === 2);
    $('leadColsBtn').textContent = leadCols === 2 ? '1 col' : '2 col';
    $('leadBody').style.setProperty('--ls-size', leadFontSize + 'px');
    $('leadBody').classList.toggle('cols2', leadCols === 2);
  }
  pageInstUI();
}
function pageInstUI() {
  const bar = $('pageInstBar');
  if (!bar) return;
  const counts = song && !song.drill ? sourceCounts(song.notes) : {};
  const order = ['piano', 'guitar', 'bass', 'other', 'vocals'].filter((p) => counts[p] > 0);
  const show = pageOn && pageMode === 'sheet' && order.length >= 2;
  bar.hidden = !show;
  if (!show) return;
  const Tsrc = THEMES[theme].src || {};
  const els = [];
  for (const p of order) {
    const off = srcOff.has(p);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ipill' + (off ? ' off' : '');
    btn.style.setProperty('--ic', Tsrc[p] || '#2ee6c5');
    btn.title = off ? `Show ${SOURCE_NAME[p]} notes on sheet music` : `Hide ${SOURCE_NAME[p]} notes from sheet music`;
    btn.append(document.createElement('i'), document.createTextNode(SOURCE_NAME[p] + ' '));
    const sm = document.createElement('small'); sm.textContent = String(counts[p]);
    btn.append(sm);
    btn.onclick = () => {
      if (off) srcOff.delete(p); else srcOff.add(p);
      saveSrcOff(); refresh(compose());
      pageEng = null; pageP = null;
      mixerUI(); pageInstUI(); pageDraw();
    };
    els.push(btn);
  }
  if (srcOff.size) {
    const all = document.createElement('button');
    all.type = 'button'; all.className = 'imode'; all.style.marginLeft = '2px'; all.textContent = 'Show all';
    all.onclick = () => { srcOff.clear(); saveSrcOff(); refresh(compose()); pageEng = null; pageP = null; mixerUI(); pageInstUI(); pageDraw(); };
    els.push(all);
  }
  const colBtn = document.createElement('button');
  colBtn.type = 'button';
  colBtn.className = 'imode' + (srcColors ? ' on' : '');
  colBtn.textContent = srcColors ? 'Color: Instruments' : 'Color: Hands';
  colBtn.title = 'Switch note colors between Instruments and Hands';
  colBtn.onclick = () => {
    $('srcColors').checked = !srcColors;
    applyControls();
    pageInstUI();
    pageDraw();
  };
  els.push(colBtn);
  bar.replaceChildren(...els);
}
function pagePlayFrom(t) {
  if (!engine) return;
  const target = Math.max(0, Math.min(t, Math.max(0, engine.score.duration - 0.05)));
  // Whole-song playback should never be trapped by a previous chunk loop or frozen by Wait-for-me
  engine.loop = null;
  engine.wait = false;
  engine.waiting = false;
  engine.waitAt = null;
  engine.seek(target);
  piano.stopAll();
  backing.unlock();
  pageUserScroll = 0;
  if (engine.playing) {
    backing.follow(engine);
    if (pageMode === 'lead') leadUpdateActive(true); else pageDraw();
  } else {
    togglePlay().then(() => {
      if (!engine || !pageOn) return;
      engine.wait = false;
      backing.follow(engine);
      if (pageMode === 'lead') leadUpdateActive(true); else pageDraw();
    });
  }
}

function leadRender() {
  if (!pageOn || pageMode !== 'lead' || !engine) return;
  leadHeadUI();
  const learned = loadLearned();
  const curK = songKey ? transposeKey(songKey, keyShift) : (keyInfo || detectKey(engine.score.notes, engine.score.sheet?.key || ''));
  const secs = map.map((s, idx) => ({ a: s.a, b: s.b, name: s.name, order: s.order, level: s.level, done: learned.has(s.group), idx }));
  leadSheet = buildLeadSheet({
    chords: leadChordsNow(),
    lyrics: leadLyricsNow(),
    sections: secs,
    duration: engine.score.duration,
    key: curK,
    chordNums,
  });
  leadCur = { rowId: -1, chordIdx: -1, wordId: -1 };
  const body = $('leadBody');
  body.textContent = '';

  if (!leadSheet.sections.length) {
    const empty = document.createElement('div');
    empty.className = 'ls-empty';
    empty.textContent = (audioChordsBusy || backing.status === 'decoding')
      ? 'Listening to the recording for chords…'
      : 'No chords or lyrics on this song yet. Switch to Sheet music, or paste/find a chord tab.';
    body.append(empty);
    leadFootUI();
    return;
  }

  const makeChordBtn = (c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ls-c' + (leadSelChord && Math.abs(leadSelChord.t - c.t) < 0.08 ? ' sel' : '');
    btn.dataset.chord = String(c.idx);
    btn.append(document.createTextNode(c.label));
    if (c.num) {
      const n = document.createElement('span');
      n.className = 'ls-num';
      n.textContent = c.num;
      btn.append(n);
    }
    btn.onclick = (e) => {
      e.stopPropagation();
      leadSelChord = (leadSelChord && Math.abs(leadSelChord.t - c.t) < 0.08) ? null : c;
      leadSyncSel();
      leadFootUI();
    };
    return btn;
  };

  for (const sec of leadSheet.sections) {
    const card = document.createElement('section');
    card.className = 'ls-sec';
    if (sec.name || sec.partIdx >= 0) {
      const head = document.createElement('div');
      head.className = 'ls-sech';
      const pill = document.createElement('span');
      pill.className = 'ls-pill';
      pill.style.setProperty('--c', LEVEL_COL_LS[sec.level] || LEVEL_COL_LS[0]);
      if (sec.order != null) {
        const num = document.createElement('i');
        num.textContent = String(sec.order);
        pill.append(num);
      }
      pill.append(document.createTextNode((sec.name || 'Section') + (sec.done ? ' ✓' : '')));
      head.append(pill);
      if (sec.partIdx >= 0) {
        const acts = document.createElement('div');
        acts.className = 'ls-sec-acts';
        const playSec = document.createElement('button');
        playSec.type = 'button'; playSec.textContent = '▶ Play';
        playSec.onclick = (e) => {
          e.stopPropagation();
          pagePlayFrom(sec.t0);
        };
        const learnSec = document.createElement('button');
        learnSec.type = 'button'; learnSec.textContent = 'Learn';
        learnSec.onclick = () => { closePage(); if (sel !== sec.partIdx) selectPart(sec.partIdx); };
        acts.append(playSec, learnSec);
        head.append(acts);
      }
      card.append(head);
    }

    for (const row of sec.rows) {
      if (row.kind === 'bars') {
        const div = document.createElement('div');
        div.className = 'ls-bars';
        div.dataset.row = String(row.id);
        row.chords.forEach((c, ci) => {
          if (ci > 0) {
            const sep = document.createElement('span');
            sep.className = 'ls-bar-sep'; sep.textContent = '|';
            div.append(sep);
          }
          div.append(makeChordBtn(c));
        });
        div.onclick = () => pagePlayFrom(row.t0);
        card.append(div);
      } else {
        const div = document.createElement('div');
        div.className = 'ls-line';
        div.dataset.row = String(row.id);
        const anyChord = row.words.some((w) => w.chords.length);
        for (const w of row.words) {
          const ws = document.createElement('span');
          ws.className = 'ls-w';
          if (anyChord) {
            const ch = document.createElement('span');
            ch.className = 'ls-ch';
            for (const c of w.chords) ch.append(makeChordBtn(c));
            ws.append(ch);
          }
          const txt = document.createElement('span');
          txt.className = 'ls-txt' + (w.unsure ? ' unsure' : '');
          txt.dataset.word = String(w.id);
          txt.textContent = w.text;
          ws.append(txt);
          div.append(ws);
        }
        div.onclick = () => pagePlayFrom(row.t0);
        card.append(div);
      }
    }
    body.append(card);
  }
  leadUpdateActive(false);
  leadFootUI();
}
function leadSyncSel() {
  const body = $('leadBody');
  for (const el of body.querySelectorAll('.ls-c.sel')) el.classList.remove('sel');
  if (leadSelChord) {
    const el = body.querySelector(`.ls-c[data-chord="${leadSelChord.idx}"]`);
    if (el) el.classList.add('sel');
  }
}
function leadUpdateActive(scrollIfNeeded) {
  if (!pageOn || pageMode !== 'lead' || !leadSheet || !engine) return;
  const active = (engine.playing || engine.time > 0.05) ? activeLeadPos(leadSheet, engine.time) : { rowId: -1, chordIdx: -1, wordId: -1 };
  const body = $('leadBody');
  if (active.rowId !== leadCur.rowId) {
    if (leadCur.rowId >= 0) body.querySelector(`[data-row="${leadCur.rowId}"]`)?.classList.remove('cur');
    const nextEl = active.rowId >= 0 ? body.querySelector(`[data-row="${active.rowId}"]`) : null;
    if (nextEl) {
      nextEl.classList.add('cur');
      if (scrollIfNeeded && performance.now() - pageUserScroll > 2500) {
        const box = $('pageScroll');
        const r = nextEl.getBoundingClientRect(), br = box.getBoundingClientRect();
        if (r.top < br.top + 24 || r.bottom > br.bottom - 48) {
          pageAutoScroll = true;
          box.scrollTop = Math.max(0, box.scrollTop + (r.top - br.top) - br.height * 0.28);
        }
      }
    }
  }
  if (active.chordIdx !== leadCur.chordIdx) {
    if (leadCur.chordIdx >= 0) body.querySelector(`.ls-c[data-chord="${leadCur.chordIdx}"]`)?.classList.remove('cur');
    if (active.chordIdx >= 0) body.querySelector(`.ls-c[data-chord="${active.chordIdx}"]`)?.classList.add('cur');
  }
  if (active.wordId !== leadCur.wordId) {
    if (leadCur.wordId >= 0) body.querySelector(`.ls-txt[data-word="${leadCur.wordId}"]`)?.classList.remove('cur');
    if (active.wordId >= 0) body.querySelector(`.ls-txt[data-word="${active.wordId}"]`)?.classList.add('cur');
  }
  leadCur = active;
}
function leadEditChord(chord, newLabel) {
  if (!song || !chord) return;
  const rawT = +fromCut(chord.t, cutsNow()).toFixed(3);
  const s = shiftNow();
  const ce = loadChordEdits();
  // Match any existing edit key near rawT so re-editing replaces it cleanly.
  const existing = Object.keys(ce).find((k) => Math.abs(+k - rawT) < 0.12);
  const keyT = existing ?? rawT.toFixed(3);
  if (!newLabel) {
    ce[keyT] = '';
  } else {
    const nativeLabel = s ? transposeName(newLabel, -s) : newLabel;
    ce[keyT] = nativeLabel;
  }
  saveChordEdits(ce);
  restoreLayer();
  refresh(compose());
  leadSelChord = null;
  leadRender();
}
function leadFootUI() {
  const foot = $('pageFoot');
  const el = (tag, text, cls, on) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; if (on) e.onclick = on; if (tag === 'button') e.type = 'button'; return e; };
  if (!engine) return;
  if (!leadSelChord) {
    const what = el('div', null, 'what');
    const bits = [];
    if (localStorage['player.sheetFor:' + (song?.title || '')]) bits.push('Tab chords');
    else if (layer?.fromAudio) bits.push('Chords heard from recording');
    else if (layer?.heard) bits.push('Chords from notes');
    const L = leadLyricsNow();
    if (L.length && L[0]?.note) bits.push(L[0].note);
    else if (L.length) bits.push('Lyrics');
    what.innerHTML = '<b>Tap a line</b> to jump &amp; play, or <b>tap a chord</b> to edit it.' + (bits.length ? ' · ' + bits.join(' · ') : '');
    foot.replaceChildren(what);
    return;
  }
  const c = leadSelChord;
  const what = el('div', null, 'what');
  what.innerHTML = `<b></b> at ${fmt(c.t)}` + (c.num ? ` (${c.num})` : '');
  what.querySelector('b').textContent = c.label;
  const out = [what];
  out.push(el('button', '▶ Play from here', '', () => pagePlayFrom(c.t)));
  if (song) {
    const inp = el('input'); inp.id = 'pageName'; inp.type = 'text'; inp.value = c.label; inp.placeholder = 'e.g. G7';
    inp.style.width = '7.5em';
    const save = () => {
      const v = inp.value.trim();
      if (!v) return;
      if (!parseChord(v)) { toast('Try a chord like G, Bm7, or D/F#'); return; }
      leadEditChord(c, v);
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { leadSelChord = null; leadSyncSel(); leadFootUI(); } };
    out.push(inp, el('button', 'Save', 'go', save), el('button', 'Remove', '', () => leadEditChord(c, '')));
  }
  out.push(el('button', '✕', '', () => { leadSelChord = null; leadSyncSel(); leadFootUI(); }));
  foot.replaceChildren(...out);
}
function setPageMode(mode) {
  pageMode = mode === 'sheet' ? 'sheet' : 'lead';
  storeSet('player.pageMode', pageMode);
  pageSel = null; pageNaming = false; leadSelChord = null;
  leadHeadUI();
  if (pageMode === 'lead') {
    leadRender();
    leadUpdateActive(true);
  } else {
    pageP = null;
    pageTimeUI(); pageFootUI(); pageDraw();
  }
}
for (const b of $('pageModeSeg').children) b.onclick = () => setPageMode(b.dataset.m);
$('leadKeyDown').onclick = () => setShift(keyShift - 1);
$('leadKeyUp').onclick = () => setShift(keyShift + 1);
$('leadNumsBtn').onclick = () => {
  chordNums = !chordNums;
  $('chordNums').checked = chordNums;
  applyControls();
  leadRender();
};
$('leadSizeDown').onclick = () => {
  leadFontSize = Math.max(14, leadFontSize - 2);
  storeSet('player.leadSize', String(leadFontSize));
  leadHeadUI();
};
$('leadSizeUp').onclick = () => {
  leadFontSize = Math.min(28, leadFontSize + 2);
  storeSet('player.leadSize', String(leadFontSize));
  leadHeadUI();
};
$('leadColsBtn').onclick = () => {
  leadCols = leadCols === 2 ? 1 : 2;
  storeSet('player.leadCols', String(leadCols));
  leadHeadUI();
};
function pageEngrave() {
  const sc = engine.score, key = keyInfo || detectKey(sc.notes, sc.sheet?.key || ''), easy = $('rhythm').value === 'easy';
  const id = (key?.sig ?? '') + ':' + easy;
  if (!pageEng || pageEng.score !== sc || pageEng.id !== id) pageEng = { score: sc, id, eng: engrave(sc, key, meter(sc).bpb, { R: 'you', L: 'you' }, { easy }) };
  return pageEng.eng;
}
function pageLayoutNow() {
  const eng = pageEngrave(), W = $('pageScroll').clientWidth;
  const starts = map.map((s) => s.i).filter((i) => i > 0);
  const hasLyrics = $('lyricsOn').checked && leadLyricsNow().length > 0;
  const id = W + ':' + starts.join(',') + ':' + (hasLyrics ? '1' : '0');
  if (!pageP || pageP.eng !== eng || pageP.id !== id) { pageP = pageLayout(eng, W, starts, { hasLyrics }); pageP.eng = eng; pageP.id = id; }
  return pageP;
}
const kOfBar = (P, i) => P.bars.findIndex((b) => b.i === i);
/** Index into map of the part holding bar k of the page. */
function partOfK(P, k) {
  const i = P.bars[k].i;
  let r = 0;
  map.forEach((s, idx) => { if (s.i <= i) r = idx; });
  return r;
}
const barTimeK = (P, k) => (P.bars[k].i < 0 ? 0 : engine.score.bars[P.bars[k].i].t);
function pageDraw() {
  if (!pageOn || !engine) return;
  const P = pageLayoutNow(), box = $('pageScroll'), c = $('pageCanvas');
  const Wp = box.clientWidth, Hp = box.clientHeight, dpr = window.devicePixelRatio || 1;
  if (c.width !== Math.round(Wp * dpr) || c.height !== Math.round(Hp * dpr)) {
    c.width = Math.round(Wp * dpr); c.height = Math.round(Hp * dpr); c.style.height = Hp + 'px';
  }
  const sp = Math.max(0, Math.ceil(P.height - Hp)) + 'px';
  if ($('pageSpacer').style.height !== sp) $('pageSpacer').style.height = sp;
  const pg = c.getContext('2d');
  pg.setTransform(dpr, 0, 0, dpr, 0, 0);
  const learned = loadLearned();
  const selPart = pageSel ? partOfK(P, pageSel.k) : -1;
  pageParts = map.map((s, idx) => ({ k: s.i, name: s.name, order: s.order, level: s.level, done: learned.has(s.group), selected: idx === selPart }));
  const lyrics = $('lyricsOn').checked ? leadLyricsNow() : [];
  drawPage(pg, Wp, Hp, box.scrollTop, P, {
    eng: P.eng, theme: THEMES[theme], score: engine.score, time: engine.playing || engine.time > 0.05 ? engine.time : null,
    parts: pageParts, sel: pageSel ? { k0: pageSel.k, k1: pageSel.k + 1 } : null, labels, fingers, srcColors, lyrics,
  });
}
/** While playing: draw every frame, and keep the line you're on in view (unless you just scrolled). */
function pageFrame() {
  setText('pagePlay', engine.playing ? '❚❚ Pause' : '▶ Play');
  if (pageMode === 'lead') {
    if (!engine.playing) { if (pageFrame.was) leadUpdateActive(false); pageFrame.was = false; return; }
    pageFrame.was = true;
    leadUpdateActive(true);
    return;
  }
  if (!engine.playing) { if (pageFrame.was) pageDraw(); pageFrame.was = false; return; }
  pageFrame.was = true;
  const P = pageLayoutNow(), box = $('pageScroll');
  if (performance.now() - pageUserScroll > 2500) {
    const b = beatPos(engine.score.beats || [], engine.time);
    const sys = P.systems.find((q) => b >= q.bA - 1e-6 && b < q.bB) || null;
    const H2 = box.clientHeight;
    if (sys && (sys.y < box.scrollTop || sys.y + sys.h > box.scrollTop + H2)) {
      pageAutoScroll = true;
      box.scrollTop = Math.max(0, sys.y - H2 * 0.12);
    }
  }
  pageDraw();
}
function pageFootUI() {
  const foot = $('pageFoot');
  const el = (tag, text, cls, on) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; if (on) e.onclick = on; if (tag === 'button') e.type = 'button'; return e; };
  if (!engine) return;
  const P = pageLayoutNow();
  if (!pageSel || pageSel.k >= P.bars.length) {
    pageSel = null;
    const what = el('div', null, 'what');
    what.innerHTML = map.length
      ? '<b>Tap a bar</b> to play from it, start a new part there, or rename a part. The numbers are the order to learn the parts in; parts with the same name are the same music, so you learn them once.'
      : '<b>Tap a bar</b> to play from it.';
    const out = [what];
    if (loadParts()) out.push(el('button', 'Automatic parts', '', () => { delete localStorage[partsKey()]; pageChanged(); }));
    foot.replaceChildren(...out);
    return;
  }
  const k = pageSel.k, bar = P.bars[k], pi = partOfK(P, k), part = map[pi];
  const isStart = part && (part.i === bar.i || (pi === 0 && k === 0));
  if (pageNaming && part) {
    const inp = el('input'); inp.id = 'pageName'; inp.type = 'text'; inp.value = part.name; inp.setAttribute('list', 'pageNames');
    const dl = el('datalist'); dl.id = 'pageNames';
    for (const n of new Set(['Intro', 'Verse', 'Pre-chorus', 'Chorus', 'Bridge', 'Solo', 'Outro', ...map.map((s) => s.name)])) { const o = document.createElement('option'); o.value = n; dl.append(o); }
    const save = () => {
      const name = inp.value.trim().slice(0, 40);
      pageNaming = false;
      if (name && name !== part.name) editParts((list) => list.map((p) => (p.i === part.i ? { ...p, name } : p)));
      else pageFootUI();
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { pageNaming = false; pageFootUI(); } };
    const what = el('div', null, 'what'); what.innerHTML = '<b>Name this part</b><br>Give parts that are the same music the same name (Chorus, Chorus 2…).';
    foot.replaceChildren(what, inp, dl, el('button', 'Cancel', '', () => { pageNaming = false; pageFootUI(); }), el('button', 'Save', 'go', save));
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
    return;
  }
  const what = el('div', null, 'what');
  const LV = ['easier', 'harder', 'hardest'];
  what.innerHTML = `<b>${bar.pickup ? 'Pickup' : 'Bar ' + bar.n}</b>` + (part ? ` · in <b></b> (learn it ${part.order} of ${map.groups}, ${LV[part.level]})` : '');
  if (part) what.querySelector('b + b').textContent = part.name;
  const out = [what];
  out.push(el('button', '▶ Play from here', '', () => pagePlayFrom(barTimeK(P, k))));
  if (part) {
    if (isStart) {
      out.push(el('button', 'Rename', '', () => { pageNaming = true; pageFootUI(); }));
      if (part.j - part.i >= 2) out.push(el('button', 'Split in half', '', () => {
        const next = splitPart(map, pi);
        if (next) editParts(() => next);
      }));
    } else if (bar.i >= 0) {
      out.push(el('button', 'Split here', '', () => {
        const next = splitPart(map, pi, bar.i);
        if (next) { editParts(() => next); pageNaming = true; pageFootUI(); }
      }));
    }
    if (pi > 0) out.push(el('button', '← Merge with ' + map[pi - 1].name, '', () => {
      const next = mergeParts(map, pi, -1);
      if (next) editParts(() => next);
    }));
    if (pi + 1 < map.length) out.push(el('button', 'Merge with ' + map[pi + 1].name + ' →', '', () => {
      const next = mergeParts(map, pi, 1);
      if (next) editParts(() => next);
    }));
    out.push(el('button', 'Learn this part', 'go', () => { const idx = partOfK(P, k); closePage(); if (sel !== idx) selectPart(idx); }));
  }
  out.push(el('button', '✕', '', () => { pageSel = null; pageNaming = false; pageFootUI(); pageDraw(); }));
  out[out.length - 1].title = 'Nothing selected';
  foot.replaceChildren(...out);
}
/**
 * Change your parts. fn gets [{ i: bar index, name }] (the parts as they are now) and returns the new list.
 * Stored in song seconds, so cut measures and a new time signature keep them where they were.
 */
function editParts(fn) {
  const cuts = cutsNow(), bars = engine.score.bars;
  const hidden = (loadParts() || []).filter((p) => cutAt(p.t, cuts)); // parts inside cut measures stay
  const list = fn(map.map((s) => ({ i: s.i, name: s.name })))
    .filter((p) => bars[p.i])
    .map((p) => ({ t: +fromCut(p.i === 0 ? Math.min(bars[0].t, 0) : bars[p.i].t, cuts).toFixed(3), name: p.name }));
  storeSet(partsKey(), JSON.stringify([...hidden, ...list].sort((a, b) => a.t - b.t)));
  pageChanged();
}
function pageChanged() {
  buildMap(true);
  pageP = null;
  pageFootUI(); pageDraw();
}
function pageTimeUI() {
  const o = loadMeter(), on = !!song && !song.drill;
  $('pageTime').disabled = !on; $('bar1Back').disabled = !on; $('bar1Fwd').disabled = !on;
  const auto = song ? barLengthOf(song.meter ? song : original) : meter(engine.score).bpb;
  $('pageTime').options[0].textContent = `Auto (${auto}/4)`;
  $('pageTime').value = o && o.bpb !== 'auto' ? String(o.bpb) : 'auto';
  const k = pageEngrave().key;
  $('pageKey').textContent = (k ? keyName(k) : '') + ` · ${meter(engine.score).bpb}/4` + (engine.score.bars?.length ? ` · ${engine.score.bars.length} bars` : '');
}
function setMeter(change) {
  const o = { bpb: 'auto', shift: 0, ...(loadMeter() || {}) };
  change(o);
  const per = o.bpb === 'auto' ? meter(engine.score).bpb : o.bpb;
  o.shift = ((o.shift % per) + per) % per;
  saveMeter(o);
  refresh(compose());
  pageEng = null; pageP = null;
  pageTimeUI(); pageFootUI(); pageDraw();
}
$('pageTime').onchange = () => setMeter((o) => { o.bpb = $('pageTime').value === 'auto' ? 'auto' : +$('pageTime').value; });
$('bar1Back').onclick = () => setMeter((o) => { o.shift -= 1; });
$('bar1Fwd').onclick = () => setMeter((o) => { o.shift += 1; });
function openPage() {
  if (!engine) return;
  menu(null); pop('opts', false);
  if (onrampOpen) closeOnramp({ restore: true });
  pageOn = true; pageSel = null; pageNaming = false; pageP = null; leadSelChord = null;
  // Whole-song view plays continuously without stalling on Wait-for-me (restored on closePage)
  engine.wait = false; engine.waiting = false; engine.waitAt = null;
  // Default to Lead sheet when the song has chords or lyrics, else Sheet music (unless user picked a mode)
  if (!localStorage['player.pageMode']) {
    pageMode = (leadChordsNow().length || leadLyricsNow().length) ? 'lead' : 'sheet';
  }
  $('page').hidden = false;
  $('lyricSync').hidden = true;
  keyBarUI();
  $('pageTitle').textContent = engine.score.title;
  pageTimeUI();
  leadHeadUI();
  if (pageMode === 'lead') {
    leadRender();
    pageUserScroll = 0;
    leadUpdateActive(true);
    return;
  }
  pageFootUI();
  // start at the line you're on
  const P = pageLayoutNow(), b = beatPos(engine.score.beats || [], Math.max(0, engine.time));
  const sys = P.systems.find((q) => b >= q.bA - 1e-6 && b < q.bB);
  pageAutoScroll = true;
  $('pageScroll').scrollTop = sys ? Math.max(0, sys.y - 20) : 0;
  pageDraw();
}
function closePage() {
  pageOn = false;
  $('page').hidden = true;
  applyControls();
  resize();
}
$('pageBtn').onclick = openPage;
$('pageOpen').onclick = openPage;
$('pageClose').onclick = closePage;
$('pagePlay').onclick = () => togglePlay();
addEventListener('keydown', (e) => { if (e.key === 'Escape' && pageOn) { if (leadSelChord) { leadSelChord = null; leadSyncSel(); leadFootUI(); } else if (pageSel) { pageSel = null; pageNaming = false; pageFootUI(); pageDraw(); } else closePage(); } });
addEventListener('resize', () => { if (pageOn && pageMode === 'sheet') { pageP = null; pageDraw(); } });
$('pageScroll').addEventListener('scroll', () => {
  if (pageAutoScroll) pageAutoScroll = false; else pageUserScroll = performance.now();
  if (pageMode === 'sheet') pageDraw();
}, { passive: true });
$('pageCanvas').addEventListener('click', (e) => {
  if (!engine || pageNaming) return;
  const r = $('pageCanvas').getBoundingClientRect(), P = pageLayoutNow();
  const x = e.clientX - r.left, y = e.clientY - r.top + $('pageScroll').scrollTop;
  const tag = pageParts.find((p) => p.box && x >= p.box.x && x <= p.box.x + p.box.w && y >= p.box.y && y <= p.box.y + p.box.h);
  let k = tag ? Math.max(0, kOfBar(P, tag.k)) : null;
  if (tag && tag.k === 0 && P.bars[0].pickup) k = 0;
  if (k == null) { const hit = pageHit(P, x, y); k = hit ? hit.k : null; }
  pageSel = k == null || (pageSel && pageSel.k === k && !tag) ? null : { k };
  pageFootUI(); pageDraw();
});
window.__page = { open: openPage, close: closePage, get layout() { return pageP; }, select: (k) => { pageSel = { k }; pageFootUI(); pageDraw(); } };

// ---------- reading drill ----------
// ⚙ > Reading drill: rounds of random quarter notes on the sheet music that wait for you, scored on notes read
// right the first time and notes a minute (best kept per level). Starting one switches to Sheet music, both hands
// and Wait for me; opening a song puts your own settings back.
let drill = null; // { level, path: learning-path step id or null, score: DrillScore, saved: your settings before }
for (const l of DRILL_LEVELS) $('drillLevel').add(new Option(l.id + '. ' + l.label, l.id));
$('drillLevel').value = localStorage['player.drillLevel'] || '1';
const drillBest = (lv) => +(localStorage['player.drillBest:' + lv] || 0);
/** A drill round, or a step of the learning path (pathId), as a score that waits for you. */
function startDrill(pathId = null) {
  const level = pathId ? 0 : +$('drillLevel').value;
  if (!pathId) storeSet('player.drillLevel', level);
  const saved = drill?.saved || { view: $('view').value, hands: coach?.prev?.hands ?? $('hands').value, other: $('other').value, wait: coach?.prev?.wait ?? $('wait').checked, fingers: $('fingers').checked };
  const sc = pathId ? makeStep(pathId) : makeDrill(level);
  show(sc);
  drill = { level, path: pathId, saved, score: new DrillScore(sc.notes.length) };
  const st = pathId && PATH_STEPS.find((s) => s.id === pathId);
  $('view').value = 'sheet'; $('hands').value = pathHands(st); $('wait').checked = true;
  if (st && !st.drill && st.kind !== 'read') $('fingers').checked = true; // scales and chords: the fingering is the point
  handsToRL(); // applies the controls
  engine.onEnd = drillEnd;
  pop('opts', false);
  mapShow();
  toast(st ? `${sc.title}: ${st.how} Press ▶ to start.`
    : `Reading drill, level ${level}: play each note as you read it; the music waits for you. Press ▶ to start.`);
}
function drillEnd() {
  const d = drill; if (!d) return;
  if (d.path) return pathEnd(d);
  const pm = d.score.perMinute, best = drillBest(d.level);
  const good = d.score.pct >= 90;
  if (good && pm && pm > best) storeSet('player.drillBest:' + d.level, pm); // a record only counts when you read them right
  const line = `Round done: ${d.score.pct ?? 0}% right first time` + (pm ? `, ${pm} notes a minute` : '')
    + (good && pm > best ? best ? ` (new best, was ${best})` : ' (your first best)' : best ? ` (best ${best})` : '')
    + (d.score.pct < 80 ? '. Take it slower: right first time matters more than speed.' : '.')
    + ' Press ▶ for a new round.';
  const sc = makeDrill(d.level);
  show(sc);
  drill = { ...d, score: new DrillScore(sc.notes.length) };
  applyControls();
  engine.onEnd = drillEnd;
  mapShow();
  say(line);
}
/** Which hands a step is for (a one-hand scale: just that hand). */
const pathHands = (st) => (st?.kind === 'scaleR' ? 'right' : st?.kind === 'scaleL' ? 'left' : 'both');
/** A learning-path step ended: keep your best, and on a pass go on to the next step. */
function pathEnd(d) {
  const pct = d.score.pct ?? 0;
  const prog = saveResult(localStorage, d.path, pct);
  const ok = pct >= PASS, nx = ok ? pathNext(prog) : null;
  const id = ok && nx ? nx.id : d.path;
  const sc = makeStep(id);
  show(sc);
  drill = { ...d, path: id, score: new DrillScore(sc.notes.length) };
  const st = PATH_STEPS.find((s) => s.id === id);
  if (!st.drill && st.kind !== 'read') $('fingers').checked = true;
  $('hands').value = pathHands(st);
  handsToRL();
  engine.onEnd = drillEnd;
  mapShow();
  say(ok ? (nx ? `Passed with ${pct}% right first time. Next: ${sc.title}. ${st.how} Press ▶ to start.` : `Passed with ${pct}%: that's the whole path. Well done!`)
    : `${pct}% right first time; ${PASS}% passes. Slow down and go again: press ▶.` + (pct >= 70 ? ' Nearly there.' : ''));
}
function endDrill() {
  if (!drill) return;
  const s = drill.saved;
  drill = null;
  $('view').value = s.view; $('hands').value = s.hands; $('other').value = s.other; $('wait').checked = s.wait;
  if (s.fingers != null) $('fingers').checked = s.fingers;
  handsToRL();
}
$('drillGo').onclick = () => startDrill();

// ---------- learning path ----------
// ⚙ > Learning path (and ⓘ Song for the song's key): reading first, then each key's scale, chords and reading,
// one sharp or flat more each time. Each step passes at 90% right first time; the next step loads by itself.
function pathUI(openGroup) {
  const prog = loadProgress(localStorage), nx = pathNext(prog);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const out = [];
  const intro = el('p', 'tip');
  intro.textContent = 'The order piano methods and exams use: read around middle C, then one key at a time, each adding one sharp or flat. '
    + 'For each key you learn its scale and chords with your fingers, so its sharps or flats become where your hand already goes, not a list to remember. '
    + `A step passes at ${PASS}% right the first time.`;
  out.push(intro);
  if (nx) {
    const row = el('div', 'next');
    const b = el('button', 'go', 'Start'); b.type = 'button'; b.onclick = () => startDrill(nx.id);
    row.append(el('span', null, 'Next up: '), el('b', null, (nx.key ? nx.key.name + ' · ' : '') + nx.title), b);
    out.push(row);
  }
  const groups = [{ id: 'reading', name: 'Reading the notes', steps: PATH_STEPS.filter((s) => s.group === 'reading') },
    ...PATH_KEYS.map((k) => ({ id: k.id, name: k.name, key: k, steps: PATH_STEPS.filter((s) => s.group === k.id) }))];
  for (const gr of groups) {
    const det = el('details'), sum = el('summary');
    const done = gr.steps.filter((s) => pathPassed(prog, s.id)).length;
    sum.append(el('span', null, gr.name), el('small', null, gr.key ? (gr.key.sig ? `${Math.abs(gr.key.sig)} ${gr.key.sig > 0 ? '♯' : '♭'}` : 'no ♯ or ♭') : ''),
      el('i', done === gr.steps.length ? 'ok' : '', `${done}/${gr.steps.length}`));
    det.append(sum);
    if (gr.key) det.append(el('p', 'lesson', keyLesson(gr.key)));
    for (const s of gr.steps) {
      const b = el('button', 'step' + (pathPassed(prog, s.id) ? ' ok' : '') + (nx?.id === s.id ? ' on' : '')); b.type = 'button';
      b.title = s.how;
      b.append(el('span', 'n', pathPassed(prog, s.id) ? '✓' : ''), el('span', null, s.title), el('small', null, prog[s.id] != null ? `best ${prog[s.id]}%` : ''));
      b.onclick = () => startDrill(s.id);
      det.append(b);
    }
    det.open = gr.id === (openGroup || nx?.group);
    out.push(det);
  }
  $('pathBody').replaceChildren(...out);
}
function openPath(group) { pathUI(group); pop('path', true); $('pathBody').querySelector('details[open]')?.scrollIntoView({ block: 'nearest' }); }
$('pathBtn').onclick = () => openPath();
$('pathClose').onclick = () => pop('path', false);
/** For drawing: the key's scale (dots on the keys) and note names spelled for the key. */
let keyViewCache = null;
function keyView() {
  if (!keyInfo) return {};
  if (keyViewCache?.k !== keyInfo) {
    const major = keyInfo.minor ? (keyInfo.pc + 3) % 12 : keyInfo.pc;
    const nums = new Map(), key = keyInfo;
    keyViewCache = { k: keyInfo, num: (name) => { if (!nums.has(name)) nums.set(name, chordNumber(name, key)); return nums.get(name); }, scale: new Set([0, 2, 4, 5, 7, 9, 11].map((x) => (x + major) % 12)),
      names: Array.from({ length: 12 }, (_, pc) => spell(pc, keyInfo.flats)) };
  }
  return { chordNum: chordNums ? keyViewCache.num : null, scale: keyDots ? keyViewCache.scale : null, tonic: keyInfo.pc, names: keyViewCache.names };
}


// ---------- frame loop & keyboard zoom layout ----------
function updateKeyLayout() {
  if (!engine || !W || !H) return;
  const sc = engine.score;
  if (laptopOn()) {
    keyH = Math.round(Math.max(170, Math.min(H * (bothView ? 0.45 : 0.52), W * 0.32, 430)));
    lay = laptopLayout(W, H, keyH);
  } else if (keyZoom === 'focus') {
    const r = focusRange(sc, engine.hands, engine.loop);
    lay = layout(r.lo, r.hi, W, { mode: 'focus', pan: keyPan });
    const frac = bothView ? 0.34 : sheetView ? 0.40 : 0.46;
    const cap = bothView ? 270 : sheetView ? 330 : 380;
    keyH = Math.round(Math.max(bothView ? 110 : 140, Math.min(cap, lay.ww * (bothView ? 2.8 : 3.8), H * frac)));
  } else if (keyZoom === 'real') {
    const r = realFollow ? focusRange(sc, engine.hands, engine.loop) : { lo: realAnchor, hi: realAnchor };
    lay = layout(r.lo, r.hi, W, { mode: 'real', keyWidthPx: realKeyPx, anchorPitch: realAnchor, follow: realFollow, pan: keyPan });
    const frac = bothView ? 0.32 : sheetView ? 0.38 : 0.42;
    const cap = bothView ? 250 : sheetView ? 310 : 360;
    keyH = Math.round(Math.max(bothView ? 110 : 140, Math.min(cap, lay.ww * (bothView ? 2.4 : 3.0), H * frac)));
  } else {
    lay = layout(sc.lo, sc.hi, W);
    keyH = Math.max(70, Math.min(150, lay ? lay.ww * 5 : 100, H * 0.24));
    if (bothView) keyH = Math.max(60, Math.round(keyH * 0.75)); // Both: smaller keys leave the music more room
  }
  keyBarUI();
}
function keyBarUI() {
  const bar = $('keyBar');
  const show = keyZoom !== 'full' && keyZoom !== 'laptop' && !!lay && !pageOn && !editing;
  bar.hidden = !show;
  if (!show) return;
  bar.style.bottom = Math.round(keyH + 8) + 'px';
  const isReal = keyZoom === 'real';
  $('keyOctL').hidden = !isReal;
  $('keyOctR').hidden = !isReal;
  $('keyCalBtn').hidden = !isReal;
  if (!isReal) $('keyCal').hidden = true;
  $('keyReset').textContent = isReal ? 'C4' : 'Fit';
  $('keyRangeTxt').textContent = `${noteName(lay.lo)}–${noteName(lay.hi)}` + (isReal ? ` · ${realKeyPx}px` : '');
  $('keyWidthOut').textContent = `${realKeyPx}px (~${(realKeyPx / 5.2).toFixed(1)}mm)`;
  $('keyCalBtn').classList.toggle('on', !$('keyCal').hidden);
}
function panKeys(deltaWhites) {
  if (keyZoom === 'real' && !realFollow) {
    // shift realAnchor cleanly in white-key steps so it persists
    keyPan += deltaWhites;
    updateKeyLayout();
    const mid = Math.round((lay.lo + lay.hi) / 2);
    realAnchor = Math.max(21, Math.min(108, mid));
    keyPan = 0;
    applyControls();
  } else {
    keyPan += deltaWhites;
    updateKeyLayout();
  }
}
$('keyPanL').onclick = () => panKeys(-1);
$('keyPanR').onclick = () => panKeys(1);
$('keyOctL').onclick = () => panKeys(-7);
$('keyOctR').onclick = () => panKeys(7);
$('keyReset').onclick = () => {
  keyPan = 0;
  if (keyZoom === 'real') { realAnchor = 60; applyControls(); }
  else updateKeyLayout();
};
$('keyCalBtn').onclick = () => { $('keyCal').hidden = !$('keyCal').hidden; keyBarUI(); };
$('keyFullBtn').onclick = () => { $('keyZoom').value = 'full'; keyPan = 0; applyControls(); };
$('keyWidthSlider').oninput = () => { realKeyPx = +$('keyWidthSlider').value; applyControls(); };
$('keyFollowChk').onchange = () => { realFollow = $('keyFollowChk').checked; keyPan = 0; applyControls(); };

function resize() {
  const dpr = devicePixelRatio || 1;
  W = canvas.clientWidth; H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (engine) updateKeyLayout();
  else {
    keyH = Math.max(70, Math.min(150, 100, H * 0.24));
    if (bothView) keyH = Math.max(60, Math.round(keyH * 0.75));
  }
}
addEventListener('resize', resize);
new ResizeObserver(() => resize()).observe(canvas); // the top bar sliding away resizes the music

let last = performance.now(), lastSeek = '';
const shown = new Map();
const setText = (id, text) => { if (shown.get(id) !== text) { shown.set(id, text); $(id).textContent = text; } };
// Smoothly eases the translucent hand shadow across the keys between notes
const handAnim = { R: null, L: null };
function smoothHands(target, dt) {
  const alpha = 1 - Math.exp(-Math.min(0.1, dt) * 14);
  const out = { R: null, L: null };
  for (const h of ['R', 'L']) {
    const t = target?.[h];
    if (!t) { handAnim[h] = null; continue; }
    const prev = handAnim[h];
    if (!prev || prev.fingers.length !== t.fingers.length || Math.abs(prev.palmX - t.palmX) > 420) {
      handAnim[h] = { ...t, fingers: t.fingers.map((f) => ({ ...f })) };
    } else {
      prev.palmX += (t.palmX - prev.palmX) * alpha;
      prev.waiting = t.waiting;
      for (let i = 0; i < t.fingers.length; i++) {
        const pf = prev.fingers[i], tf = t.fingers[i];
        pf.x += (tf.x - pf.x) * alpha;
        pf.b = (pf.b ?? +pf.black) + (+tf.black - (pf.b ?? +pf.black)) * alpha; pf.black = tf.black; pf.p = tf.p; pf.active = tf.active; pf.waiting = tf.waiting;
      }
    }
    out[h] = handAnim[h];
  }
  return out;
}
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (engine) { // slide the top bar away while playing (not while editing, in a drill menu or with a panel open)
    const hide = hideHead && engine.playing && !editing && tourStep < 0 && now > headPeek;
    if (hide !== document.body.classList.contains('headHidden')) {
      const hd = document.querySelector('header');
      document.body.classList.toggle('headHidden', hide);
      hd.style.marginTop = hide ? -hd.offsetHeight + 'px' : '';
    }
  }
  if (engine && lay) {
    engine.tick(backing.clock(engine, dt));
    backing.follow(engine);
    const waitAt = engine.playing ? engine.waitAt : null;
    const lap = lay.mode === 'laptop' ? { map: laptopMap(), down: lapDown, label: keyLetter, finger: keyFinger } : null;
    const showHands = (handGuide || tourStep >= 0) && !editing;
    const handPostures = showHands
      ? smoothHands(lap ? laptopHandsAt(lay, { score: engine.score, time: engine.time, lookahead: 4, waitAt, laptop: lap }, tourStep >= 0 ? ['R'] : ['R', 'L'].filter((h) => engine.hands[h] === 'you')) : handPosture(engine.score, engine.time, lay, engine.hands, waitAt, { loop: engine.loop, previewHands: tourStep >= 0 ? ['R'] : null }), dt)
      : null;
    const view = {
      score: engine.score, time: engine.time, lookahead, lay, keyH, hands: engine.hands,
      pressed, pressedHand, active: engine.active(), loop: engine.loop, loopEdges, labels, fingers: fingers || tourStep >= 0,
      laptop: lap, handGuide: showHands, handPostures, sources: !$('mixer').hidden, srcColors, waiting: engine.waiting, theme: THEMES[theme],
      waitAt, pulse: 0.5 + 0.5 * Math.sin(now / 160),
      sel: editing?.sel, editing: !!editing, ghost: editing?.ghost, selChord: editing?.chord ?? null,
      cutBands: cutBands(), cutMarks: engine.score.cuts?.map((c) => toCut(c.a, engine.score.cuts)), xmap: sheetX,
      ...keyView(),
    };
    if (pageOn) { /* the score page covers the player: only it is drawn */ } else if (sheetView) {
      sheetHits = [];
      // staff on top; under it a strip of falling notes at the usual speed, then the keys
      const sh = sheetH(H), strip = H - keyH - sh;
      if (strip > 1) {
        g.save(); g.translate(0, sh);
        draw(g, W, H - sh, { ...view, lookahead: lookahead * strip / (H - keyH), waitAt: lap ? waitAt : null });
        g.restore();
      } else drawKeys(g, W, H, { ...view, waitAt: lap ? waitAt : null });
      drawStaff(g, W, sh, { ...view, eng: sheetFor(engine.score), zoom: lookahead, top: lyricH(), hits: editing ? sheetHits : null, simplified: +$('simplify').value || 0 });
    } else draw(g, W, H, view);
    if (engine.loop && !editing) { // the loop's drag handles, over the notes (one you hold stays in view at the edge)
      const rollH = H - keyH, E = loopEdges;
      const at = (k) => E[k] != null && (loopGrab === k || (E[k] >= E.min && E[k] <= E.max));
      const cl = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
      if (E.axis === 'x') { // sheet music: tabs at the top of the start and end lines
        if (at('a')) loopHandle(g, cl(E.a + 29, E.min + 29, W - 30), 14, 'Start', loopGrab === 'a');
        if (at('b')) loopHandle(g, cl(E.b - 29, E.min + 29, W - 30), 14, 'End', loopGrab === 'b');
      } else { // falling notes: tabs at the right end of the lines
        if (at('b')) loopHandle(g, W - 40, cl(E.b, 11, rollH - 11), 'End', loopGrab === 'b');
        if (at('a')) loopHandle(g, W - 40, cl(E.a, 11, rollH - 11), 'Start', loopGrab === 'a');
      }
    }
    loopBarUI();
    // only touch the page when something changed: rewriting text every frame costs layout time
    // on the iPad, and a busy frame delays the next key press from your keyboard
    setText('play', engine.playing ? '❚❚' : '▶');
    const seekVal = String(Math.max(0, engine.time).toFixed(1));
    if (document.activeElement !== $('seek') && seekVal !== lastSeek) { $('seek').value = seekVal; lastSeek = seekVal; }
    const bar = engine.score.bars?.length ? barAt(engine.score.bars, Math.max(0, engine.time)) : null;
    setText('clock', fmt(engine.time) + ' / ' + fmt(engine.score.duration) + (bar ? ' · bar ' + bar.n : ''));
    const s = engine.stats;
    setText('stats', drill && engine.score.drill ? drill.score.text() : s.acc == null ? '' : `${s.hit} right · ${s.miss} missed · ${s.acc}%`);
    scoreFrame(s);
    const loopOn = !!engine.loop || engine._a != null;
    if ($('loop').classList.contains('on') !== loopOn) $('loop').classList.toggle('on', loopOn);
    setText('loopTxt', engine.loop ? 'Loop on' : engine._a != null ? 'Set end' : 'Loop');
    const hideWait = !(engine.waiting && engine.playing);
    if ($('waitNote').hidden !== hideWait) $('waitNote').hidden = hideWait;
    if (!hideWait) setText('waitNote', engine.partChord ? 'Now the rest of the chord…'
      : performance.now() - chordHint < 3000 ? 'Hold all the chord’s notes down together' : 'Waiting for you…');
    showLyrics(engine.score, engine.time);
    learnFrame();
    if (pageOn) pageFrame();
  }
  requestAnimationFrame(frame);
}
const fmt = (t) => { t = Math.max(0, t); return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0'); };

applyControls();
loadFromQuery();
requestAnimationFrame(frame);
// openChords(text): the iPad app (or anything embedding the page) hands over chord-sheet text, e.g. from a page
// you are viewing; the dialog opens with it so you can pick a style before making the part.
window.__player = { get engine() { return engine; }, get backing() { return backing; }, get mic() { return mic; }, openFile, show, loopEdges, startTour,
  setBacking: (tracks) => backing.set(tracks), openChords: (text) => openChordDialog(text), openUG, setSheet, setCaptions,
  press: (p, vel = 0.7) => { keyDown(p, vel); keyUp(p); }, down: (p, vel = 0.7) => keyDown(p, vel), up: (p) => keyUp(p) }; // press: play a key as if from a keyboard (tests, automation)
// The controls for a page that shows the player somewhere else (quest.html puts the notes on a panel in VR, where the
// toolbar and the menus can't be seen).
const HANDS_ORDER = ['right', 'left', 'both', 'listen'];
window.__player.remote = {
  /** Call it in the click that enters VR: sound needs a click, and nothing may cover the notes. */
  enter() {
    backing.unlock(); piano.start().catch(() => {});
    if (tourStep >= 0) finishTour({ play: false });
    if (pageOn) closePage();
    if (keyZoom === 'laptop') setKeyZoom('full'); // there's a piano in front of you, not this computer
    menu(null); pop('opts', false); for (const k of ['mixer', 'about', 'path', 'webSongs', 'news', 'welcome']) $(k).hidden = true;
  },
  resize,
  togglePlay,
  pause() { if (engine?.playing) togglePlay(); },
  /** Back or ahead by s seconds, inside the loop if there is one. */
  seekBy(s) {
    if (!engine) return;
    const l = engine.loop, t = engine.time + s;
    engine.seek(l ? Math.max(l.a, Math.min(l.b - 0.1, t)) : t);
    piano.stopAll(); lastSeek = ''; keepSpot(true);
  },
  speedBy(d) { setSpeed(+$('speed').value + d); },
  /** Start of the loop here, then its end, then off: the same three presses as the Loop button. */
  loop() { $('loop').click(); },
  /** Learn the part after (1) or before (-1) the one you're in; before the first one is the whole song. */
  part(d) {
    if (!engine || !map.length) return false;
    const at = sel >= 0 ? sel : map.findIndex((s) => engine.time < s.b);
    const to = sel < 0 ? (d > 0 ? Math.max(0, at) : -1) : at + d;
    if (to >= map.length) return false;
    if (to < 0) { if (sel < 0) return false; closeCoach(true); return true; }
    selectPart(to);
    engine.seek(map[to].a); piano.stopAll(); lastSeek = '';
    return true;
  },
  hands() { $('hands').value = HANDS_ORDER[(HANDS_ORDER.indexOf($('hands').value) + 1) % HANDS_ORDER.length]; keyPan = 0; handsToRL(); },
  wait() { $('wait').checked = !$('wait').checked; applyControls(); },
  state() {
    const e = engine;
    if (!e) return null;
    return {
      title: e.score.title || '', playing: e.playing, waiting: e.playing && e.waiting, clock: $('clock').textContent,
      speed: +$('speed').value, hands: YOU_HANDS[$('hands').value], listen: $('hands').value === 'listen', wait: $('wait').checked,
      loop: e.loop ? 'on' : e._a != null ? 'start' : 'off', part: sel >= 0 && map[sel] ? map[sel].name : '', parts: map.length,
      lyric: $('lyric').hidden ? '' : $('lyric').querySelector('.lyr-words')?.textContent || '',
      keyboard: midi.inputs.map((i) => i.name).join(', '), stats: $('stats').textContent, msg: $('msg').textContent,
    };
  },
  /** [{ name, sub, open }]: yours first (the last played on top), then the built-in ones. */
  async songs() {
    const mine = await weblib.list().catch(() => []), builtIn = new Set(DEMOS.map((d) => d.title));
    return [
      ...mine.filter((s) => !builtIn.has(s.name)).map((s) => ({ name: s.name, sub: s.parts ? 'with the recording' : 'notes only', open: () => openWebSong(s.name) })),
      ...DEMOS.map((d) => ({ name: d.title, sub: d.subtitle, open: async () => { webOpening++; openDemo(false, d.id, { autoResume: true }); } })),
    ];
  },
  addFiles,
};
// the laptop keys the song wants now (tests, automation)
window.__wanted = () => { const e = engine, t = e.waiting ? e.waitAt : e.time; return [...new Set(e.score.notes.filter((n) => e.mine(n) && !n.hit && Math.abs(n.t - t) < 0.05).map((n) => laptopMap().keyOf.get(n)))]; };
