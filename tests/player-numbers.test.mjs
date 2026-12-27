// Chord numbers, the practice coach's speed ladder, and the learning path's chord steps.
import assert from 'node:assert/strict';
import { chordNumber, chordSummary } from '../docs/player/numbers.js';
import { detectKey, ladder } from '../docs/player/learn.js';
import { KEYS, makeStep } from '../docs/player/path.js';

const G = detectKey([], 'G'), Am = detectKey([], 'Am'), Db = detectKey([], 'Db');
for (const [name, n] of [['G', '1'], ['C', '4'], ['D7', '5'], ['Am', '2m'], ['Bm7', '3m'], ['Em', '6m'], ['F', '♭7'], ['F#dim', '7°'],
  ['A', '2'], ['Dsus4', '5'], ['G/B', '1'], ['Cmaj7', '4'], ['Em9', '6m'], ['N.C.', ''], ['', '']]) assert.equal(chordNumber(name, G), n, name);
assert.equal(chordNumber('Am', Am), '6m'); // minor keys count from the relative major
assert.equal(chordNumber('F', Am), '4');
assert.equal(chordNumber('G♭', Db), '4');
assert.equal(chordNumber('B♭m', Db), '6m');
assert.equal(chordNumber('C', null), '');

const s = chordSummary([{ name: 'G', d: 4 }, { name: 'Em', d: 3 }, { name: 'Em7', d: 1 }, { name: 'F', d: 2 }], G);
assert.deepEqual(s.list.map((c) => c.num + ' ' + c.name), ['1 G', '6m Em', '♭7 F']);
assert.equal(s.six, 0.8);
assert.deepEqual(chordSummary(undefined, G), { list: [], six: 0 });

// two clean passes in a row: about 3 beats a minute more; one slip starts the count again
let st = { speed: 70, streak: 0, slips: 0 };
st = ladder(st, true, 100); assert.deepEqual(st, { speed: 70, streak: 1, slips: 0, move: 0 });
st = ladder(st, false, 100); assert.equal(st.streak, 0); assert.equal(st.speed, 70);
st = ladder(ladder(st, true, 100), true, 100); assert.deepEqual(st, { speed: 73, streak: 0, slips: 0, move: 1 });
st = ladder(ladder(st, false, 100), false, 100); assert.deepEqual(st, { speed: 70, streak: 0, slips: 0, move: -1 });
assert.equal(ladder({ speed: 99, streak: 1 }, true, 60).speed, 100); // never past full speed
assert.equal(ladder({ speed: 40, slips: 1 }, false, 60).speed, 40); // nor under 40%
assert.equal(ladder({ speed: 70, streak: 1 }, true, 0).speed, 73); // no known tempo

// the chord steps, in every key: the names match the notes, and hands stay where they belong
const nums = { six: '1 4 5 1 2m 3m 6m 1', ways: '1 5 6m 4 1 5 6m 4 1 5 6m 4 1', travel: '1 4 5 6m', chords: '1 4 1 5 1 1 4 1 5 1' };
for (const k of KEYS) for (const [kind, want] of Object.entries(nums)) {
  const sc = makeStep(k.id + ':' + kind), key = detectKey(sc.notes, sc.sheet.key);
  const got = sc.chords.map((c) => chordNumber(c.name, key)).join(' ');
  assert.equal(got, want, `${k.id} ${kind}`);
  for (const c of sc.chords) {
    const ns = sc.notes.filter((n) => n.t >= c.t - 1e-6 && n.t < c.t + c.d - 1e-6);
    const rpc = new Set(ns.filter((n) => n.hand === 'R').map((n) => n.p % 12));
    assert.equal(rpc.size, 3, `${k.id} ${kind} ${c.name}`);
    const lh = ns.filter((n) => n.hand === 'L');
    assert.equal(lh.length, 1); assert.ok(rpc.has(lh[0].p % 12));
    assert.ok(Math.min(...ns.filter((n) => n.hand === 'R').map((n) => n.p)) > lh[0].p);
  }
  for (const n of sc.notes) assert.ok(n.p >= 36 && n.p <= 88, `${k.id} ${kind} ${n.p}`);
}
const tr = makeStep('C:travel').notes.filter((n) => n.hand === 'R').slice(0, 12).map((n) => n.p);
assert.deepEqual(tr, [60, 64, 67, 64, 67, 72, 67, 72, 76, 72, 76, 79]);
console.log('player numbers ok');
