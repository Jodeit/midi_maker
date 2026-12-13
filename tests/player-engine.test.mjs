import { Engine } from '../docs/player/engine.js';
import { buildScore, splitByPitch, handFromName } from '../docs/player/score.js';
import assert from 'node:assert/strict';

assert.equal(handFromName('Right Hand'), 'R'); assert.equal(handFromName('Left Hand'), 'L');
assert.equal(handFromName('Piano'), null); assert.equal(handFromName('Bright Pad'), null);
// named tracks win even when the "left" track sits higher
let s = buildScore([{ name: 'Left Hand', notes: [{ t: 0, d: 1, p: 80, v: 1 }] }, { name: 'Right Hand', notes: [{ t: 0, d: 1, p: 40, v: 1 }] }]);
assert.deepEqual(s.notes.map((n) => [n.p, n.hand]), [[40, 'R'], [80, 'L']]);
// unnamed two tracks: lower = left
s = buildScore([{ name: 'A', notes: [{ t: 0, d: 1, p: 72, v: 1 }] }, { name: 'B', notes: [{ t: 0, d: 1, p: 48, v: 1 }] }]);
assert.deepEqual(s.notes.map((n) => n.hand), ['L', 'R']);
// single track split
assert.deepEqual(splitByPitch([{ t: 0, p: 72 }, { t: 0, p: 40 }, { t: 1, p: 59 }]).map((n) => n.hand), ['R', 'L', 'R']);

// engine: wait mode holds the clock at the first note until it is pressed
const sc = buildScore([{ name: 'Right', notes: [{ t: 0, d: .5, p: 60, v: 1 }, { t: 1, d: .5, p: 62, v: 1 }] },
  { name: 'Left', notes: [{ t: 0, d: 1, p: 48, v: 1 }] }]);
const played = [];
const e = new Engine(sc, { play: (p) => played.push(p) });
e.hands = { R: 'you', L: 'auto' };
e.playing = true;
for (let i = 0; i < 200; i++) e.tick(0.016);
assert.equal(e.waiting, true); assert.ok(Math.abs(e.time - 0.18) < 1e-9, 'held just after t=0 (late window), got ' + e.time);
assert.deepEqual(played, [48], 'computer played the left hand');
assert.equal(e.press(61), 'miss');
assert.equal(e.press(60), 'hit');
for (let i = 0; i < 30; i++) e.tick(0.016);
assert.ok(e.time > 0.4 && e.time < 1, 'moved on: ' + e.time);
// early press within window counts
for (let i = 0; i < 40; i++) e.tick(0.016);
assert.equal(e.press(62), 'hit');
for (let i = 0; i < 200; i++) e.tick(0.016);
assert.equal(e.playing, false, 'finished');
assert.deepEqual(e.stats, { hit: 2, miss: 0, acc: 100 });

// wait mode: a press a little after the note (on time for a person) never stops the clock
{
  const w = new Engine(sc, { play() {} });
  w.hands = { R: 'you', L: 'auto' }; w.countIn = false; w.seek(0); w.playing = true;
  let held = false;
  for (let i = 0; i < 70; i++) { w.tick(0.016); held ||= w.waiting; if (Math.abs(w.time - 0.1) < 0.009) assert.equal(w.press(60), 'hit'); }
  // pressed 0.1 s late at t=0, never waited; now play note 2 at 1.08 s (late by 0.08)
  for (let i = 0; i < 80; i++) { w.tick(0.016); held ||= w.waiting; if (w.time >= 1.08 && !w.score.notes.find((n) => n.p === 62).hit) assert.equal(w.press(62), 'hit'); }
  assert.equal(held, false, 'never paused');
}
// no wait: unplayed notes become misses; speed scales the clock
const e2 = new Engine(sc, { play() {} });
e2.wait = false; e2.speed = 0.5; e2.countIn = false; e2.seek(0); e2.playing = true;
for (let i = 0; i < 40; i++) e2.tick(0.05); // 2 s wall = 1 s song
assert.ok(Math.abs(e2.time - 1.0) < 0.01, 'time ' + e2.time);
assert.equal(e2.stats.miss, 2); // the t=1 note is still inside the window
// loop
const e3 = new Engine(sc, { play() {} });
e3.wait = false; e3.loop = { a: 0.2, b: 0.8 }; e3.seek(0.2); e3.playing = true;
for (let i = 0; i < 100; i++) e3.tick(0.05);
assert.ok(e3.time >= 0.2 && e3.time < 0.8, 'looped ' + e3.time);
// count-in clicks one bar (4 beats at the default 120 bpm grid) before t=0, metronome off
const clicks = [];
const e4 = new Engine(sc, { play() {}, click: (d) => clicks.push(d) });
e4.wait = false; e4.playing = true;
assert.equal(e4.time, -2);
for (let i = 0; i < 40; i++) e4.tick(0.05);
assert.deepEqual(clicks, [true, false, false, false]);
e4.metronome = true; e4.seek(0); clicks.length = 0;
e4.playing = true; for (let i = 0; i < 25; i++) e4.tick(0.05);
assert.deepEqual(clicks, [true, false, false]);
console.log('engine/score tests passed');

// chord sheets -> two-hand piano part
const { parseChord, parseSheet, arrange, voiceRight, isChordLine } = await import('../docs/player/import-chords.js');
assert.deepEqual(parseChord('Am7').tones, [0, 3, 7, 10]);
assert.deepEqual([parseChord('D/F#').root, parseChord('D/F#').bass], [2, 6]);
assert.deepEqual(parseChord('F#m7b5').tones, [0, 3, 6, 10]);
assert.deepEqual(parseChord('Dsus4').tones, [0, 5, 7]);
assert.deepEqual(parseChord('Cadd9').tones, [0, 4, 7, 14]);
assert.equal(parseChord('Hello'), null);
assert.equal(isChordLine('G   D/F#   Em  C'), true);
assert.equal(isChordLine('A man walks in'), false);
assert.equal(isChordLine('| G  D | Em C | x2'), true);
const sheet = parseSheet(`Test Song - Nobody
Capo 2
[Verse]
G          D
First line here
[Chorus]
| C  G | Am D | x2
{tempo: 100}`);
assert.equal(sheet.title, 'Test Song'); assert.equal(sheet.capo, 2); assert.equal(sheet.tempo, 100);
assert.deepEqual(sheet.lines.map((l) => l.bars), [[['G'], ['D']], [['C', 'G'], ['Am', 'D']], [['C', 'G'], ['Am', 'D']]]);
assert.equal(sheet.lines[0].lyric, 'First line here');
const pro = parseSheet('{title: P}\n[C]One [Am]two\n[F]three [G7]four');
assert.deepEqual(pro.lines.map((l) => l.lyric), ['One two', 'three four']);
// 2 single-chord bars + 4 barred bars x 4 beats = 24 beats at 100 bpm; capo 2 raises G to A
const arr = arrange(sheet, { style: 'block' });
assert.ok(Math.abs(arr.duration - 24 * 0.6) < 1e-9, 'duration ' + arr.duration);
assert.equal(arr.chords[0].name, 'A');
assert.equal(arr.tracks[1].notes[0].p % 12, 9);
// voice leading: C -> F keeps the common tone C and moves little
const v1 = voiceRight(parseChord('C')), v2 = voiceRight(parseChord('F'), v1);
assert.ok(v2.some((p) => v1.includes(p)), `${v1} -> ${v2}`);
for (const style of ['block', 'pulse', 'pop', 'arpeggio', 'ballad']) {
  const a = arrange(sheet, { style });
  for (const t of a.tracks) for (const n of t.notes) assert.ok(n.d > 0 && n.t + n.d <= a.duration + 1e-6 && n.p >= 28 && n.p <= 88, style);
}
console.log('chord sheet tests passed');
