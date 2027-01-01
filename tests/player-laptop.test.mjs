// Laptop keys: which key plays each of a song's notes, and what a key press plays. And the web song library's sorting.
import assert from 'node:assert/strict';
import { mapSong, pressPitches, restPitch, laptopLayout, column, codeAt, FINGERS, KEYS, ROLE } from '../docs/player/laptop.js';
import { Engine } from '../docs/player/engine.js';
import { buildScore, isBlack } from '../docs/player/score.js';
import { assignFingers } from '../docs/player/learn.js';
import { makeDemo, DEMOS } from '../docs/player/demo.js';
import { groupFiles, songState } from '../docs/player/weblib.js';

// typing position: every finger has its own key in the home row, a black key is straight up from it
for (const hand of ['R', 'L']) for (let f = 2; f <= 5; f++) {
  const [w, b] = FINGERS[hand][f].map((c) => KEYS.get(c));
  assert.equal(w.row, 1); assert.equal(b.row, 0); assert.ok(Math.abs(w.cx - b.cx) < 0.5);
}
const song = (R, L = []) => { const s = buildScore([{ name: 'Right', notes: R }, { name: 'Left', notes: L }], 'x'); assignFingers(s.notes); return s; };
const run = (ps, d = 0.5) => ps.map((p, i) => ({ t: i * d, d: d * 0.9, p, v: 0.7 }));
const typed = (s, h) => { const m = mapSong(s.notes); return s.notes.filter((n) => n.hand === h).map((n) => KEYS.get(m.keyOf.get(n)).label).join(' '); };
let s = song(run([60, 62, 64, 65, 67]), run([48, 50, 52, 53, 55]));
assert.equal(typed(s, 'R'), 'space J K L ;'); assert.equal(typed(s, 'L'), 'A S D F space');
assert.equal(typed(song(run([60, 62, 64, 65, 67, 69, 71, 72])), 'R'), 'space J K space J K L ;', 'a scale keeps its thumb-under');
assert.equal(typed(song([{ t: 0, d: 1, p: 62 }, { t: 0, d: 1, p: 66 }, { t: 0, d: 1, p: 69 }]), 'R'), 'space I ;', 'D major: F# is one row up');

// the built-in songs: every note has the piano's finger, and both hands played by their keys get everything right
for (const d of DEMOS) {
  const sc = makeDemo(d.id); assignFingers(sc.notes);
  const mm = mapSong(sc.notes), e = new Engine(sc, { play() {} });
  for (const n of sc.notes) { const x = mm.slot.get(n); assert.equal(x.hand, n.hand); if (n.f) assert.equal(x.f, n.f); }
  e.hands = { R: 'you', L: 'you' }; e.playing = true;
  for (let i = 0; i < 60000 && e.playing; i++) {
    e.tick(0.02);
    if (!e.waiting) continue;
    const n = sc.notes.find((x) => !x.hit && Math.abs(x.t - e.waitAt) < 0.05), hits = pressPitches(mm, mm.keyOf.get(n), e);
    assert.ok(hits.some((h) => h.p === n.p), d.id);
    for (const h of hits) assert.equal(e.press(h.p), 'hit');
  }
  assert.ok(sc.notes.every((n) => n.hit), d.id); assert.equal(e.wrong, 0);
}
// six notes in one hand: none is left out
s = song([48, 52, 55, 60, 64, 67].map((p) => ({ t: 0, d: 1, p })));
assert.equal(mapSong(s.notes).keyOf.size, 6);
// a finger the song doesn't want plays what's under it, and the wrong row is the wrong note
s = song(run([60, 62, 64, 65, 67])); const m = mapSong(s.notes), e = new Engine(s, { play() {} });
assert.deepEqual(pressPitches(m, 'KeyL', e).map((x) => x.p), [65]);
assert.ok(isBlack(pressPitches(m, 'KeyI', e)[0].p));
assert.deepEqual(pressPitches(m, 'KeyB', e), []);
for (const roles of ROLE.values()) for (const r of roles) assert.equal(isBlack(restPitch(m, r, 0)), !!r.black);

// drawing places: ten columns side by side, hands apart; a click finds the key
const lay = laptopLayout(1440, 800, 400);
const cols = ['L', 'R'].flatMap((h) => (h === 'L' ? [5, 4, 3, 2, 1] : [1, 2, 3, 4, 5]).map((f) => { const n = { p: 60 }; return column(lay, { slot: new Map([[n, { hand: h, f, black: false }]]) }, n); }));
cols.reduce((a, b) => { assert.ok(b.x >= a.x + a.w - 1e-6); return b; });
const J = KEYS.get('KeyJ');
assert.equal(codeAt(lay, lay.x0 + J.cx * lay.u, lay.y0 + 1.5 * lay.h), 'KeyJ');

// web library: files into songs
const f = (name) => ({ name });
const g = groupFiles(['A - B.mid', 'A - B.vocals.m4a', 'A - B.ug.json', 'Cafe\u0301.mid', 'Café.captions.json', 'lost.song.m4a', 'iPad-204A1B8B.json', '.DS_Store', 'x.musicxml'].map(f));
assert.deepEqual(g.songs.map((x) => [x.name, Object.keys(x.tracks).join(), !!x.tab, !!x.captions]), [['A - B', 'vocals', true, false], ['Café', '', false, true]]);
assert.equal(g.states.length, 1); assert.deepEqual(g.rest.map((x) => x.name), ['x.musicxml']);
// … and from the app's saved state only what belongs to a song, the newest of each
assert.deepEqual(songState([{ keys: { 'player.edits:x': { v: '1', t: 1 }, accessKey: { v: 'secret', t: 9 }, 'player.settings': { v: '{}', t: 9 } } },
  { keys: { 'player.edits:x': { v: '2', t: 2 }, 'player.cuts:y': { t: 3 } } }]), { 'player.edits:x': '2' });
