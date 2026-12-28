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
assert.equal(e.waiting, true); assert.ok(Math.abs(e.time - e.grace) < 1e-9, 'held just after t=0, got ' + e.time);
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
// wait mode: a press a little late (inside the grace time) never stops the song
const e5 = new Engine(sc, { play() {} });
e5.hands = { R: 'you', L: 'auto' }; e5.countIn = false; e5.seek(0); e5.playing = true;
let stopped = false;
for (let i = 0; i < 8; i++) { e5.tick(0.016); stopped ||= e5.waiting; } // ~0.13 s late
assert.equal(e5.press(60), 'hit');
for (let i = 0; i < 20; i++) { e5.tick(0.016); stopped ||= e5.waiting; }
assert.equal(stopped, false, 'no pause for a slightly late press');
// wait mode: waitAt names the chord being held for
const e6 = new Engine(sc, { play() {} });
e6.hands = { R: 'you', L: 'auto' }; e6.countIn = false; e6.seek(0); e6.playing = true;
for (let i = 0; i < 40; i++) e6.tick(0.016);
assert.equal(e6.waiting, true); assert.equal(e6.waitAt, 0);
e6.press(60); e6.tick(0.016); assert.equal(e6.waitAt, null);
// wait mode: a key of your next chord counts well before it's due (the song waits for late ones too),
// but not a later chord's while an earlier one is still unplayed
const e8 = new Engine(sc, { play() {} });
e8.hands = { R: 'you', L: 'auto' }; e8.countIn = false; e8.seek(0); e8.playing = true;
e8.tick(0.016); assert.equal(e8.press(60), 'hit');
while (e8.time < 0.5) e8.tick(0.016);
assert.equal(e8.press(62), 'hit', 'half a second early'); assert.ok(e8.lastHit.off < -0.4);
const e9 = new Engine(sc, { play() {} });
e9.hands = { R: 'you', L: 'auto' }; e9.countIn = false; e9.seek(0.5); e9.time = 0.2; e9.playing = true;
assert.equal(e9.press(62), 'miss', 'too early: 0.8 s'); e9.seek(0); e9.tick(0.016);
assert.equal(e9.press(62), 'miss', 'the t=0 chord comes first');
// wait mode: a late press is for the note the song stopped on, not the same key repeated just after
const rep = buildScore([{ name: 'Right', notes: [{ t: 0, d: .2, p: 60, v: 1 }, { t: 0.35, d: .2, p: 60, v: 1 }] }]);
const e10 = new Engine(rep, { play() {} });
e10.countIn = false; e10.seek(0); e10.playing = true;
for (let i = 0; i < 60; i++) e10.tick(0.016);
assert.equal(e10.waitAt, 0); assert.equal(e10.press(60), 'hit'); assert.equal(rep.notes[0].hit, true);
// wait mode wants whole chords: keys of a chord count only when all are down together
const ch = buildScore([{ name: 'Right', notes: [{ t: 0, d: .5, p: 60, v: 1 }, { t: 0.02, d: .5, p: 64, v: 1 }, { t: 0.04, d: .5, p: 67, v: 1 }, { t: 1, d: .5, p: 72, v: 1 }] }]);
const e11 = new Engine(ch, { play() {} });
e11.countIn = false; e11.seek(0); e11.playing = true;
for (let i = 0; i < 40; i++) e11.tick(0.016);
assert.equal(e11.waitAt, 0);
assert.equal(e11.press(60), 'hit'); assert.equal(e11.press(64), 'hit');
assert.equal(e11.partChord, true, 'part of the chord is down');
e11.release(60); // let go of C before G is down: it doesn't count any more
assert.equal(ch.notes[0].hit, false); assert.equal(e11.release(72), false);
assert.equal(e11.press(67), 'hit');
for (let i = 0; i < 30; i++) e11.tick(0.016);
assert.equal(e11.waiting, true, 'still waiting: C was let go'); assert.ok(e11.time < 0.3);
assert.equal(e11.press(60), 'hit'); // now all three are down
assert.equal(e11.partChord, false);
e11.release(60); e11.release(64); e11.release(67); // letting go of a whole chord keeps it
assert.ok(ch.notes.slice(0, 3).every((n) => n.hit));
for (let i = 0; i < 30; i++) e11.tick(0.016);
assert.ok(e11.time > 0.4, 'moved on: ' + e11.time);
// a single note counts at once; play along ignores releases
assert.equal(e11.press(72), 'hit'); e11.release(72); assert.equal(ch.notes[3].hit, true);
const e12 = new Engine(ch, { play() {} });
e12.wait = false; e12.countIn = false; e12.seek(0); e12.playing = true; e12.tick(0.016);
e12.press(60); e12.release(60); assert.equal(ch.notes[0].hit, true);
// play along: streaks, misses end them, onEnd reports the run
const e7 = new Engine(sc, { play() {} });
let end = null; e7.onEnd = (p) => { end = p; };
e7.wait = false; e7.hands = { R: 'you', L: 'auto' }; e7.countIn = false; e7.seek(0); e7.playing = true;
e7.tick(0.016); assert.equal(e7.press(60), 'hit'); assert.equal(e7.streak, 1); assert.ok(e7.lastHit.off >= 0);
for (let i = 0; i < 200; i++) e7.tick(0.016); // t=1 note goes by unplayed
assert.equal(e7.streak, 0); assert.equal(e7.best, 1); assert.equal(e7.playing, false);
assert.deepEqual(end, { total: 2, hit: 1, miss: 1, wrong: 0 });
// play along: seeking mid-song must not mark earlier notes as missed
const scMid = buildScore([{ name: 'Right', notes: [
  { t: 0, d: 0.4, p: 60, v: 1 }, { t: 1, d: 0.4, p: 62, v: 1 },
  { t: 2, d: 0.4, p: 64, v: 1 }, { t: 3, d: 0.4, p: 65, v: 1 },
] }]);
const eMid = new Engine(scMid, { play() {} });
eMid.wait = false; eMid.countIn = false; eMid.seek(2); eMid.playing = true;
eMid.tick(0.016); assert.equal(eMid.press(64), 'hit');
for (let i = 0; i < 30; i++) eMid.tick(0.016); // t ~ 2.5
assert.equal(scMid.notes[0].miss, false, 'note before seek not missed');
assert.equal(scMid.notes[1].miss, false, 'note before seek not missed');
assert.deepEqual(eMid.stats, { hit: 1, miss: 0, acc: 100 });

// large score: buildScore must not overflow the call stack when computing pitch range
const bigNotes = Array.from({ length: 150000 }, (_, i) => ({ t: i * 0.01, d: 0.01, p: 21 + (i % 88), v: 0.7 }));
const bigScore = buildScore([{ name: 'Right Hand', notes: bigNotes }], 'Big');
assert.equal(bigScore.notes.length, 150000);
assert.equal(bigScore.lo, 21);
assert.equal(bigScore.hi, 108);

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

// ghost-note cleaner (score.js): drops 2-frame bleed blips, pre-echoes, vibrato stutters, and quiet bleed
{
  const { cleanGhostNotes } = await import('../docs/player/score.js');
  const v = (x) => x / 127;
  const base = Array.from({ length: 14 }, (_, i) => ({ t: 20 + i * 0.5, d: 0.4, p: 60 + (i % 4), v: v(64), hand: 'R' }));
  const sample = [
    ...base,
    { t: 0.57, d: 0.042, p: 58, v: v(48), hand: 'R' }, // pre-echo blip right before real note
    { t: 0.64, d: 0.45, p: 58, v: v(57), hand: 'R' },  // real note -> kept
    { t: 2.00, d: 0.046, p: 33, v: v(55), hand: 'L' }, // 2-frame sub-bass hum blip -> dropped
    { t: 3.00, d: 0.25, p: 51, v: v(20), hand: 'L' },  // ultra-quiet bleed -> dropped
    // 4-fragment quiet vibrato stutter chain on D4 -> merged into 1 held note
    { t: 10.64, d: 0.146, p: 62, v: v(35), hand: 'R' },
    { t: 10.79, d: 0.136, p: 62, v: v(37), hand: 'R' },
    { t: 10.92, d: 0.137, p: 62, v: v(37), hand: 'R' },
    { t: 11.06, d: 0.164, p: 62, v: v(31), hand: 'R' },
    // Loud accented staccato -> kept
    { t: 15.00, d: 0.048, p: 72, v: v(86), hand: 'R' },
  ];
  const cleaned = cleanGhostNotes(sample);
  assert.equal(cleaned.filter((n) => n.p === 58).length, 1, 'pre-echo removed, real Bb3 kept');
  assert.equal(cleaned.filter((n) => n.p === 33).length, 0, '2-frame sub-bass blip dropped');
  assert.equal(cleaned.filter((n) => n.p === 51).length, 0, 'quiet bleed dropped');
  const d4 = cleaned.filter((n) => n.p === 62 && n.t < 20);
  assert.equal(d4.length, 1, 'vibrato stutter chain merged into one note');
  assert.ok(d4[0].d > 0.55, 'merged duration spans full chain: ' + d4[0].d);
  assert.equal(cleaned.filter((n) => n.p === 72).length, 1, 'loud accented staccato preserved');
}
console.log('ghost note cleaner tests passed');
