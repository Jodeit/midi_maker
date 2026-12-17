// Learning helpers: finger numbers, key, song map, play-now notes.
import assert from 'node:assert/strict';
import { assignFingers, detectKey, songMap, nextNotes, splitPart, mergeParts, resizePart, partGroup, pickupBoundary } from '../docs/player/learn.js';
import { buildScore } from '../docs/player/score.js';

const run = (ps, hand) => assignFingers(ps.map((p, i) => ({ t: i * 0.3, d: 0.27, p, v: 0.7, hand }))).map((n) => n.f).join('');
assert.equal(run([60, 62, 64, 65, 67, 69, 71, 72], 'R'), '12312345', 'C major scale, right hand');
assert.equal(run([72, 71, 69, 67, 65, 64, 62, 60], 'R'), '54321321', 'C major scale down');
assert.equal(run([48, 50, 52, 53, 55, 57, 59, 60], 'L'), '54321321', 'C major scale, left hand');
assert.equal(run([60, 62, 64, 65, 67, 65, 64, 62, 60], 'R'), '123454321', 'five-finger position');
const chord = (ps, hand) => assignFingers(ps.map((p) => ({ t: 0, d: 1, p, hand }))).map((n) => n.f);
assert.deepEqual(chord([60, 64, 67], 'R'), [1, 3, 5]);
assert.equal(chord([48, 52, 55], 'L')[0], 5, 'left hand chord: little finger on the bottom');
assert.deepEqual(chord([60, 72], 'R'), [1, 5], 'octave');

assert.equal(detectKey([], 'Bb').name, 'B♭ major');
assert.deepEqual(detectKey([], 'Bb').accidentals, ['B♭', 'E♭']);
assert.equal(detectKey([61, 63, 65, 66, 68, 70, 72, 73, 61, 65, 68].map((p, i) => ({ t: i, d: 1, p }))).name, 'D♭ major');

// a song A A B A B: the map finds two kinds of part and puts the repeated, easier A first
const R = [], L = [];
const prog = { A: [60, 57, 53, 55], B: [53, 55, 60, 60] }, mel = { A: [72, 74, 76, 74], B: [77, 79, 81, 79] };
let t = 0;
for (const sec of ['A', 'A', 'B', 'A', 'B']) for (let bar = 0; bar < 4; bar++) {
  L.push({ t, d: 1.9, p: prog[sec][bar] - 12, v: 0.6 });
  for (let k = 0; k < (sec === 'B' ? 8 : 4); k++) R.push({ t: t + k * (sec === 'B' ? 0.25 : 0.5), d: 0.2, p: mel[sec][k % 4], v: 0.7 });
  t += 2;
}
const sc = buildScore([{ name: 'Right', notes: R }, { name: 'Left', notes: L }], 'x');
const m = songMap(sc);
assert.deepEqual(m.map((s) => s.group), ['A', 'B', 'A', 'B']);
assert.equal(m.groups, 2);
assert.equal(m[0].order, 1); assert.equal(m[1].order, 2);
assert.ok(m[1].diff > m[0].diff, 'B is busier');

const nn = nextNotes(sc.notes, 0.6, { R: 'you', L: 'hide' }, { flats: false });
assert.deepEqual(nn, { R: 'D' });

// splitPart, mergeParts, resizePart for editable learning path chunks
const sp = splitPart(m, 0); // Part A is 8 bars (0..8) -> splits at bar 4
assert.equal(sp.length, m.length + 1);
assert.equal(sp[1].i, 4);
assert.notEqual(partGroup(sp[1].name), partGroup(sp[0].name), 'split half gets its own group');
const spAt = splitPart(m, 0, 2, 'Intro');
assert.equal(spAt[1].i, 2);
assert.equal(spAt[1].name, 'Intro');
const mgNext = mergeParts(m, 0, 1);
assert.equal(mgNext.length, m.length - 1);
assert.equal(mgNext[0].i, m[0].i);
assert.equal(mgNext[1].i, m[2].i);
const mgPrev = mergeParts(m, 1, -1);
assert.deepEqual(mgPrev, mgNext);
assert.equal(mergeParts(m, 0, -1), null);
assert.equal(mergeParts(m, m.length - 1, 1), null);
const rz = resizePart(m, 1, 6, 14, sc.bars.length);
assert.ok(rz.some((p) => p.i === 6 && p.name === m[1].name));
assert.ok(rz.some((p) => p.i === 14));

// novelty segmentation finds a 2-bar intro before a 4-bar chorus (not blind 4-bar cuts)
{
  const R2 = [], L2 = [];
  // Bars 0..2: sparse low C-major intro; Bars 2..6: busy high F#-major/G-major chorus; Bars 6..10: quiet C-major verse
  for (let bar = 0; bar < 10; bar++) {
    const bt = bar * 2;
    if (bar < 2) {
      L2.push({ t: bt, d: 1.5, p: 48, v: 0.5 });
      R2.push({ t: bt, d: 1.2, p: 60, v: 0.5 });
    } else if (bar < 6) {
      L2.push({ t: bt, d: 1.8, p: 42, v: 0.7 }, { t: bt + 1, d: 0.8, p: 49, v: 0.7 });
      for (let k = 0; k < 8; k++) R2.push({ t: bt + k * 0.25, d: 0.2, p: [78, 82, 85, 82][k % 4], v: 0.8 });
    } else {
      L2.push({ t: bt, d: 1.5, p: 48, v: 0.5 });
      R2.push({ t: bt, d: 0.8, p: 64, v: 0.6 }, { t: bt + 1, d: 0.8, p: 67, v: 0.6 });
    }
  }
  const sc2 = buildScore([{ name: 'Right', notes: R2 }, { name: 'Left', notes: L2 }], 'intro-test');
  const m2 = songMap(sc2);
  assert.ok(m2.some((s) => s.i === 2), 'finds 2-bar intro boundary at bar 2: ' + m2.map((s) => s.i));
  assert.ok(m2.some((s) => s.i === 6), 'finds chorus end boundary at bar 6: ' + m2.map((s) => s.i));
}

// pickupBoundary pulls a chunk split back before an anacrusis pickup after a mid-bar rest
{
  // Bar from 4.0 to 6.0: cadence C5 at 4.0 (dur 0.6 -> ends 4.6), rest, then pickup E5 D#5 at 5.2, 5.6
  const notes = [
    { t: 4.0, d: 0.6, p: 72, hand: 'R' },
    { t: 5.2, d: 0.35, p: 76, hand: 'R' },
    { t: 5.6, d: 0.35, p: 75, hand: 'R' },
  ];
  const cut = pickupBoundary(notes, 6.0, 4.0);
  assert.ok(cut > 5.1 && cut < 5.2, 'pulled split before pickup at 5.2, got ' + cut);
}
console.log('learn ok');
