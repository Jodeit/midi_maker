import { importMidi } from './import-midi.js';
import { importMusicXml, importMxl } from './import-musicxml.js';
import { importAbc } from './import-abc.js';
import { importChords, looksLikeChords, parseSheet, STYLES } from './import-chords.js';
import { buildScore, barAt, gridFromTempo } from './score.js';
import { Engine } from './engine.js';
import { Piano } from './audio.js';
import { MidiInput } from './input.js';
import { layout, draw, keyAt, THEMES } from './render.js';
import { simplify } from './simplify.js';
import { Backing, TRACKS } from './backing.js';

const $ = (id) => document.getElementById(id);
const canvas = $('stage'), g = canvas.getContext('2d');
const piano = new Piano();
const backing = new Backing();
let backingChoice = 'vocals'; // the backing the player last picked; used whenever a song has that track
let engine = null, lay = null, W = 0, H = 0, keyH = 0, lookahead = 3, labels = false, theme = 'dark';
const pressed = new Map(); // pitch -> 'hit' | 'miss' | 'free'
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
  if (/\.(cho|chordpro|chopro|crd|pro)$/.test(lower) || looksLikeChords(text)) {
    localStorage['player.chordText'] = text;
    return importChords(text, chordOpts());
  }
  if (/\.(ly|ily)$/.test(lower)) throw new Error('LilyPond files need converting first: run "lilypond" with a \\midi block, then open the .mid it writes.');
  throw new Error('Unknown file type. Open a MIDI, MusicXML (.musicxml, .xml, .mxl), ABC or chord sheet file.');
}

let original = null; // the score as loaded, before Simplify
function show(score) {
  original = score;
  score = simplify(score, +$('simplify').value);
  simpLabel(score);
  piano.stopAll();
  backing.clear(); // a new song: its own backing tracks (if any) come with setBacking
  if (!engine) engine = new Engine(score, { play: (p, d, v) => piano.play(p, d, v), click: (down) => piano.click(down) });
  else engine.load(score);
  applyControls();
  $('title').textContent = score.title;
  document.title = score.title + ' · Practice';
  $('seek').max = score.duration.toFixed(2);
  lyricKey = null;
  resize();
  say('');
}

async function loadBytes(name, bytes) {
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
    const url = q.get('midi') || q.get('file');
    say('Loading…');
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error('Could not download that file (HTTP ' + r.status + ').');
      return loadBytes(decodeURIComponent(url.split('/').pop().split('?')[0]) || 'song.mid', new Uint8Array(await r.arrayBuffer()));
    } catch (e) { return say(e.message, 1); }
  }
  show(demo());
}

/** A short two-hand exercise so the page is never empty: 8 bars of 4/4 at 100 bpm. */
function demo() {
  const beat = 60 / 100;
  const line = (pairs, v) => { // [pitch, beats] -> notes laid end to end
    let t = 0;
    return pairs.map(([p, b]) => { const n = { t: t * beat, d: b * beat * 0.92, p, v }; t += b; return n; });
  };
  const R = line([
    [64, 1], [62, 1], [60, 1], [62, 1], [64, 1], [64, 1], [64, 2],
    [62, 1], [62, 1], [62, 2], [64, 1], [67, 1], [67, 2],
    [64, 1], [62, 1], [60, 1], [62, 1], [64, 1], [64, 1], [64, 1], [64, 1],
    [62, 1], [62, 1], [64, 1], [62, 1], [60, 4],
  ], 0.75);
  const L = line([ // root then fifth, two per bar: C C G C | C C G C
    [48, 2], [55, 2], [48, 2], [55, 2], [43, 2], [50, 2], [48, 2], [55, 2],
    [48, 2], [55, 2], [48, 2], [55, 2], [43, 2], [50, 2], [48, 4],
  ], 0.55);
  const duration = 32 * beat;
  return buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], 'Warm-up (demo)',
    gridFromTempo(100, 4, duration));
}

$('file').onchange = async (e) => {
  const f = e.target.files[0];
  if (f) loadBytes(f.name, new Uint8Array(await f.arrayBuffer()));
  e.target.value = '';
};
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', () => document.body.classList.remove('drop'));
addEventListener('drop', async (e) => {
  e.preventDefault(); document.body.classList.remove('drop');
  const f = e.dataTransfer.files[0];
  if (f) loadBytes(f.name, new Uint8Array(await f.arrayBuffer()));
});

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
  if (o.style) $('chStyle').value = o.style; else $('chStyle').value = 'pop';
  if (o.tempo) $('chTempo').value = o.tempo;
  if (o.beatsPerBar) $('chBpb').value = o.beatsPerBar;
  if (o.barsPerChord) $('chLen').value = o.barsPerChord;
  if (o.useCapo === false) $('chCapo').checked = false;
} catch {}
function chordPreview() {
  const text = $('chordText').value;
  if (!text.trim()) { $('chordInfo').textContent = ''; $('chCapoN').textContent = ''; return; }
  const sh = parseSheet(text);
  const n = sh.lines.reduce((s, l) => s + l.bars.flat().length, 0);
  $('chCapoN').textContent = sh.capo ? '(capo ' + sh.capo + ')' : '';
  $('chordInfo').textContent = n ? `${n} chords in ${sh.lines.length} lines` + (sh.title ? ' · ' + sh.title : '') : 'No chords found yet';
}
function openChordDialog(text) {
  if (text != null) $('chordText').value = text;
  else if (!$('chordText').value) $('chordText').value = localStorage['player.chordText'] || '';
  chordPreview();
  if (!$('chordDlg').open) $('chordDlg').showModal();
}
function makeFromChords() {
  const text = $('chordText').value, opts = chordOpts();
  localStorage['player.chordText'] = text;
  localStorage['player.chordOpts'] = JSON.stringify(opts);
  return importChords(text, opts);
}
$('chordsBtn').onclick = () => openChordDialog();
$('chordText').oninput = chordPreview;
$('chGo').onclick = () => {
  try { show(makeFromChords()); $('chordDlg').close(); } catch (e) { $('chordInfo').textContent = e.message; }
};
$('chSave').onclick = () => {
  try { saveMidi(makeFromChords()); } catch (e) { $('chordInfo').textContent = e.message; }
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

// lyrics above the falling notes: the line being sung now, and the next one
let lyricKey = null;
function showLyrics(score, t) {
  const L = score.lyrics;
  if (!L?.length) { if (lyricKey !== '') { $('lyric').innerHTML = ''; lyricKey = ''; } return; }
  let i = -1;
  for (let k = 0; k < L.length && L[k].t <= t + 0.15; k++) i = k;
  const nextI = L.findIndex((l, k) => k > i && l.text);
  const key = i + ':' + nextI;
  if (key === lyricKey) return;
  lyricKey = key;
  const esc = (x) => x.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  let sec = '';
  for (let k = i; k >= 0; k--) if (L[k].section) { sec = L[k].section; break; }
  const now = i >= 0 ? L[i].text : '';
  const next = nextI >= 0 ? L[nextI].text : '';
  $('lyric').innerHTML = (sec ? `<div class="sec">${esc(sec)}</div>` : '') + (now ? `<div class="now">${esc(now)}</div>` : '')
    + (next ? `<div class="next">${esc(next)}</div>` : '');
}

// ---------- controls ----------
function simpLabel(score) {
  const v = +$('simplify').value;
  $('simpOut').textContent = v ? `${score.notes.length} of ${original.notes.length}` : 'Off';
}
$('simplify').oninput = () => {
  localStorage['player.simplify'] = $('simplify').value;
  if (!engine || !original) return simpLabel({ notes: [] });
  const t = engine.time, playing = engine.playing, loop = engine.loop;
  const score = simplify(original, +$('simplify').value);
  piano.stopAll();
  engine.load(score);
  engine.loop = loop;
  engine.seek(t);
  engine.playing = playing;
  simpLabel(score);
};
if (localStorage['player.simplify']) $('simplify').value = localStorage['player.simplify'];
function applyControls() {
  if (!engine) return;
  engine.hands.R = $('rh').value;
  engine.hands.L = $('lh').value;
  engine.speed = +$('speed').value / 100;
  engine.wait = $('wait').checked;
  engine.metronome = $('metro').checked;
  engine.countIn = $('count').checked;
  theme = $('theme').checked ? 'light' : 'dark';
  document.body.classList.toggle('light', theme === 'light');
  lookahead = +$('zoom').value;
  labels = $('labels').checked;
  $('speedOut').textContent = $('speed').value + '%';
  localStorage['player.settings'] = JSON.stringify({
    rh: $('rh').value, lh: $('lh').value, speed: $('speed').value, wait: $('wait').checked, zoom: $('zoom').value, labels,
    metro: $('metro').checked, count: $('count').checked, theme: $('theme').checked,
    backing: backingChoice, backVol: $('backVol').value,
  });
  backing.volume = +$('backVol').value / 100;
}
try {
  const s = JSON.parse(localStorage['player.settings'] || '{}');
  for (const k of ['rh', 'lh', 'speed', 'zoom']) if (s[k] != null) $(k).value = s[k];
  for (const k of ['wait', 'labels', 'metro', 'count', 'theme']) if (s[k] != null) $(k).checked = s[k];
  if (s.backing) backingChoice = s.backing;
  if (s.backVol != null) $('backVol').value = s.backVol;
} catch {}
for (const id of ['rh', 'lh', 'speed', 'wait', 'zoom', 'labels', 'metro', 'count', 'theme', 'backVol']) $(id).oninput = applyControls;

// ---------- backing track (vocals etc., when the song came with them) ----------
backing.onchange = () => {
  const have = backing.tracks;
  $('backingGrp').hidden = !have.length;
  $('backing').replaceChildren(...['off', ...have].map((t) => new Option(t === 'off' ? 'Off' : TRACKS[t], t)));
  const pick = have.includes(backingChoice) ? backingChoice : 'off';
  $('backing').value = pick;
  if (backing.choice !== pick) backing.select(pick);
};
$('backing').onchange = () => {
  backingChoice = $('backing').value;
  backing.select(backingChoice);
  backing.unlock();
  applyControls();
};

async function togglePlay() {
  if (!engine) return;
  await piano.start();
  backing.unlock();
  if (engine.time >= engine.score.duration) engine.seek(engine.loop ? engine.loop.a : engine.start);
  engine.playing = !engine.playing;
  if (!engine.playing) piano.stopAll();
}
$('play').onclick = togglePlay;
$('restart').onclick = () => { engine.seek(engine.loop ? engine.loop.a : engine.start); piano.stopAll(); };
$('seek').oninput = () => { engine.seek(+$('seek').value); piano.stopAll(); };
$('loop').onclick = () => {
  if (!engine.loop && engine._a == null) { engine._a = Math.max(0, engine.time); }
  else if (!engine.loop) {
    const a = engine._a, b = Math.max(engine.time, a + 0.5);
    engine.loop = { a: Math.min(a, b), b: Math.max(a, b) }; engine._a = null;
  } else { engine.loop = null; engine._a = null; }
};
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
  if (e.target.tagName === 'TEXTAREA' || $('chordDlg').open) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.code === 'ArrowLeft') engine.seek(engine.time - 5);
  else if (e.code === 'ArrowRight') engine.seek(engine.time + 5);
  else if (e.code === 'KeyL') $('loop').click();
  else if (QWERTY[e.key] != null && !e.repeat) { piano.start(); keyDown(QWERTY[e.key] + octave, 0.7); }
});
addEventListener('keyup', (e) => { if (QWERTY[e.key] != null) keyUp(QWERTY[e.key] + octave); });
// computer-keyboard fallback: one octave from C4 on the home row
const QWERTY = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12 };
let octave = 60;

// ---------- playing keys (MIDI keyboard, touch, mouse, computer keys) ----------
function keyDown(p, vel) {
  piano.down(p, vel);
  const r = engine ? engine.press(p) : 'free';
  pressed.set(p, engine && (engine.hands.R === 'you' || engine.hands.L === 'you') ? r : 'free');
}
function keyUp(p) { piano.up(p); pressed.delete(p); }

const midi = new MidiInput({
  onDown: keyDown, onUp: keyUp,
  onChange: (names) => { $('midiState').textContent = names.length ? '🎹 ' + names.join(', ') : 'No MIDI keyboard'; },
});
$('midiState').textContent = midi.supported ? 'Connect keyboard' : 'No Web MIDI in this browser';
$('midiState').onclick = async () => {
  try { await piano.start(); await midi.connect(); } catch (e) { say('MIDI access was blocked: ' + e.message, 1); }
};
if (window.__nativeMIDI) {
  // inside the iPad app: keyboards come from CoreMIDI, so listen right away; the button pairs Bluetooth ones
  midi.onChange = (names) => {
    $('midiState').textContent = names.length ? '🎹 ' + names.join(', ') : 'Pair Bluetooth keyboard';
  };
  midi.connect();
  $('midiState').onclick = () => window.__nativeMIDI.pairBluetooth();
} else if (midi.supported) navigator.permissions?.query({ name: 'midi' }).then((s) => { if (s.state === 'granted') midi.connect(); }).catch(() => {});

const touches = new Map();
canvas.addEventListener('pointerdown', (e) => {
  const p = keyAt(lay, keyH, H, e.offsetX, e.offsetY);
  if (p == null) return;
  piano.start(); canvas.setPointerCapture(e.pointerId);
  touches.set(e.pointerId, p); keyDown(p, 0.7);
});
const lift = (e) => { const p = touches.get(e.pointerId); if (p != null) { keyUp(p); touches.delete(e.pointerId); } };
canvas.addEventListener('pointerup', lift);
canvas.addEventListener('pointercancel', lift);

// ---------- frame loop ----------
function resize() {
  const dpr = devicePixelRatio || 1;
  W = canvas.clientWidth; H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (engine) lay = layout(engine.score.lo, engine.score.hi, W);
  keyH = Math.max(70, Math.min(150, lay ? lay.ww * 5 : 100, H * 0.24));
}
addEventListener('resize', resize);

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (engine && lay) {
    engine.tick(backing.clock(engine, dt));
    backing.follow(engine);
    draw(g, W, H, {
      score: engine.score, time: engine.time, lookahead, lay, keyH, hands: engine.hands,
      pressed, active: engine.active(), loop: engine.loop, labels, waiting: engine.waiting, theme: THEMES[theme],
    });
    $('play').textContent = engine.playing ? '❚❚' : '▶';
    if (document.activeElement !== $('seek')) $('seek').value = Math.max(0, engine.time);
    const bar = engine.score.bars?.length ? barAt(engine.score.bars, Math.max(0, engine.time)) : null;
    $('clock').textContent = fmt(engine.time) + ' / ' + fmt(engine.score.duration) + (bar ? ' · bar ' + bar.n : '');
    const s = engine.stats;
    $('stats').textContent = s.acc == null ? '' : `${s.hit} right · ${s.miss} missed · ${s.acc}%`;
    $('loop').classList.toggle('on', !!engine.loop || engine._a != null);
    $('loop').textContent = engine.loop ? 'Loop on' : engine._a != null ? 'Set end' : 'Loop';
    $('waitNote').hidden = !(engine.waiting && engine.playing);
    showLyrics(engine.score, engine.time);
  }
  requestAnimationFrame(frame);
}
const fmt = (t) => { t = Math.max(0, t); return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0'); };

applyControls();
loadFromQuery();
requestAnimationFrame(frame);
// openChords(text): the iPad app (or anything embedding the page) hands over chord-sheet text, e.g. from a page
// you are viewing; the dialog opens with it so you can pick a style before making the part.
window.__player = { get engine() { return engine; }, get backing() { return backing; }, openFile, show,
  setBacking: (tracks) => backing.set(tracks), openChords: (text) => openChordDialog(text) };
