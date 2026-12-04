import { splice, notesIn, History, songIdFrom } from '../docs/player/edit.js';
import { buildScore } from '../docs/player/score.js';
import assert from 'node:assert/strict';

const score = buildScore([
  { name: 'Right Hand', notes: [{ t: 0, d: 1, p: 60, v: 1 }, { t: 2, d: 1, p: 62, v: 1 }, { t: 4, d: 1, p: 64, v: 1 }] },
  { name: 'Left Hand', notes: [{ t: 2.5, d: 1, p: 40, v: 1 }] },
]);
assert.deepEqual(notesIn(score, 2, 4).map((n) => n.p), [62, 40], 'start inclusive, end exclusive');

const h = new History();
h.push(score);
splice(score, 2, 4, [{ t: 2.1, d: 3, p: 90, v: 0.5, hand: 'R' }]);
assert.deepEqual(score.notes.map((n) => n.p), [60, 90, 64], 'section swapped, outside untouched');
assert.equal(score.hi, 90); assert.equal(score.duration, 5.1);
assert.equal(h.undo(score), true);
assert.deepEqual(score.notes.map((n) => [n.p, n.hand]), [[60, 'R'], [62, 'R'], [40, 'L'], [64, 'R']], 'undo restores');
assert.equal(score.hi, 64);
assert.equal(h.undo(score), false);

assert.equal(songIdFrom([{ type: 'text', text: 'midimaker-song:0123456789' }]), '0123456789');
assert.equal(songIdFrom([{ type: 'text', text: 'midimaker-song:../etc' }]), null);
assert.equal(songIdFrom(), null);
console.log('edit tests passed');
