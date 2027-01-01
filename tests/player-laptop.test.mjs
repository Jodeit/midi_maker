// Laptop keys: where a song's notes go on a computer keyboard, and what a key press plays. And the web song library's sorting.
import assert from 'node:assert/strict';
import { mapSong, pressPitches, pitchFor, codeFor, placeAt, laptopLayout, column, codeAt, KEYS, ROLE, MANUAL } from '../docs/player/laptop.js';
import { Engine } from '../docs/player/engine.js';
import { buildScore } from '../docs/player/score.js';
import { makeDemo, DEMOS } from '../docs/player/demo.js';
import { groupFiles, songState } from '../docs/player/weblib.js';

// a black key's key sits between the keys of its white neighbours, in the row above
for (const hand of ['R', 'L']) MANUAL[hand].blacks.forEach((c, i) => {
  const k = KEYS.get(c), lo = KEYS.get(MANUAL[hand].whites[i - 1]), hi = KEYS.get(MANUAL[hand].whites[i]);
  assert.equal(k.row, hi.row - 1);
  assert.ok((!lo || k.cx > lo.cx) && k.cx < hi.cx, c);
});
// a key and its pitch agree, both ways, wherever the rows are
for (let a = 20; a < 50; a++) for (const [c, r] of ROLE) {
  const p = pitchFor(c, a);
  if (p != null) assert.equal(codeFor(r.hand, a, p), c);
}

const song = (R, L = []) => buildScore([{ name: 'Right', notes: R }, { name: 'Left', notes: L }], 'x');
const run = (ps, d = 0.5) => ps.map((p, i) => ({ t: i * d, d: d * 0.9, p, v: 0.7 }));
// five neighbouring white keys = five neighbouring letters, to the right of the left hand's
let s = song(run([60, 62, 64, 65, 67]), run([48, 50, 52, 53, 55]));
let m = mapSong(s.notes);
const letters = (h) => s.notes.filter((n) => n.hand === h).map((n) => KEYS.get(m.keyOf.get(n)));
for (const h of ['R', 'L']) letters(h).reduce((a, b) => { assert.equal(b.cx - a.cx, 1); assert.equal(a.row, b.row); return b; });
assert.ok(Math.max(...letters('L').map((k) => k.cx)) < Math.min(...letters('R').map((k) => k.cx)), 'hands side by side');

// every note of the built-in songs gets a key; notes that don't fit are few, and no two notes of a chord need an impossible key
for (const d of DEMOS) {
  const sc = makeDemo(d.id), mm = mapSong(sc.notes);
  assert.equal(mm.keyOf.size, sc.notes.length, d.id);
  for (const n of sc.notes) assert.equal(ROLE.get(mm.keyOf.get(n)).hand, n.hand);
  assert.ok(mm.places.R.length + mm.places.L.length < 12, d.id + ' moves rarely');
}

// playing a whole song by pressing each note's key gets every note right, folded ones included, chords rolled
for (const id of ['gymnopedie', 'canon']) {
  const sc = makeDemo(id), e = new Engine(sc, { play() {} }), mm = mapSong(sc.notes);
  e.hands = { R: 'you', L: 'you' }; e.playing = true;
  for (let i = 0; i < 60000 && e.playing; i++) {
    e.tick(0.02);
    if (!e.waiting) continue;
    const n = sc.notes.find((x) => !x.hit && Math.abs(x.t - e.waitAt) < 0.05);
    const hits = pressPitches(mm, mm.keyOf.get(n), e);
    assert.ok(hits.some((h) => h.p === n.p), id);
    for (const h of hits) assert.equal(e.press(h.p), 'hit');
  }
  assert.ok(sc.notes.every((n) => n.hit), id); assert.equal(e.wrong, 0);
}
// a key the song doesn't want plays what it stands for; one between E and F plays nothing
s = song(run([60, 64, 67])); m = mapSong(s.notes);
const e = new Engine(s, { play() {} });
const a = placeAt(m, 'R', 0), ef = MANUAL.R.blacks.find((c) => pitchFor(c, a) == null);
assert.deepEqual(pressPitches(m, ef, e), []);
assert.deepEqual(pressPitches(m, codeFor('R', a, 62), e).map((x) => x.p), [62]);

// drawing places
const lay = laptopLayout(1440, 800, 400);
for (const n of s.notes) { const c = column(lay, m, n), k = lay.at(m.keyOf.get(n)); assert.equal(codeAt(lay, c.x + c.w / 2, k.y + 5), m.keyOf.get(n)); }

// web library: files into songs
const f = (name) => ({ name });
const g = groupFiles(['A - B.mid', 'A - B.vocals.m4a', 'A - B.ug.json', 'Cafe\u0301.mid', 'Café.captions.json', 'lost.song.m4a', 'iPad-204A1B8B.json', '.DS_Store', 'x.musicxml'].map(f));
assert.deepEqual(g.songs.map((x) => [x.name, Object.keys(x.tracks).join(), !!x.tab, !!x.captions]), [['A - B', 'vocals', true, false], ['Café', '', false, true]]);
assert.equal(g.states.length, 1); assert.deepEqual(g.rest.map((x) => x.name), ['x.musicxml']);
// … and from the app's saved state only what belongs to a song, the newest of each
assert.deepEqual(songState([{ keys: { 'player.edits:x': { v: '1', t: 1 }, accessKey: { v: 'secret', t: 9 }, 'player.settings': { v: '{}', t: 9 } } },
  { keys: { 'player.edits:x': { v: '2', t: 2 }, 'player.cuts:y': { t: 3 } } }]), { 'player.edits:x': '2' });
