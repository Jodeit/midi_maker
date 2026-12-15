// Sheet music view: beat mapping, spelling, key choice and notation (staff.js).
import assert from 'node:assert/strict';
import { engrave, speller, beatPos, timeAtBeat, notationKey, keyAlters } from '../docs/player/staff.js';
import { buildScore } from '../docs/player/score.js';
import { detectKey } from '../docs/player/learn.js';

// beat grid round trip, also with a tempo change
const beats = [0, 0.5, 1, 1.5, 2, 2.4, 2.8, 3.2].map((t, i) => ({ t, down: i % 4 === 0 }));
for (const t of [0.25, 1.75, 2.6, 4]) assert.ok(Math.abs(timeAtBeat(beats, beatPos(beats, t)) - t) < 1e-9);
assert.ok(Math.abs(beatPos(beats, 2.6) - 5.5) < 1e-9);

// spelling
const c = speller({ pc: 0, minor: false, sig: 0 });
assert.deepEqual([60, 61, 63, 66, 70].map((p) => { const s = c(p); return [s.step, s.alter]; }), [[28, 0], [28, 1], [30, -1], [31, 1], [34, -1]]);
const am = speller({ pc: 9, minor: true, sig: 0 });
assert.equal(am(68).alter, 1, 'G sharp in A minor');
const dm = speller({ pc: 2, minor: true, sig: -1 });
assert.deepEqual([dm(61).letter, dm(61).alter], [0, 1], 'C sharp (not D flat) in D minor');
const fs = speller({ pc: 6, minor: false, sig: 6 });
assert.deepEqual([fs(65).letter, fs(65).alter], [2, 1], 'E sharp in F sharp major');
assert.deepEqual(keyAlters(2), [1, 0, 0, 1, 0, 0, 0]);
assert.deepEqual(keyAlters(-3), [0, 0, -1, 0, 0, -1, -1]);

// key with the fewest accidentals
const scale = (ps) => ps.map((p, i) => ({ t: i * 0.5, d: 0.5, p, hand: 'R' }));
assert.equal(notationKey(scale([62, 64, 66, 67, 69, 71, 73, 74]), null).sig, 2, 'D major');
assert.equal(notationKey(scale([65, 67, 69, 70, 72, 74, 76, 77]), null).sig, -1, 'F major');

// notation: eighths beamed in pairs, a rest, accidentals per bar, whole-bar rests
const R = [60, 62, 64, 65, 67, 69, 71, 72].map((p, i) => ({ t: i * 0.25, d: 0.24, p, v: 0.7 }));
R.push({ t: 2.5, d: 0.5, p: 66, v: 0.7 }, { t: 3, d: 0.5, p: 66, v: 0.7 }, { t: 3.5, d: 0.5, p: 65, v: 0.7 });
const L = [{ t: 0, d: 2, p: 48, v: 0.7 }];
const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }]);
const e = engrave(sc, { pc: 0, minor: false, sig: 0, fromSheet: true }, 4);
const show = (items) => items.map((i) => (i.kind === 'rest' ? `r${i.val}` : i.heads.map((h) => h.step + (h.acc != null ? '_' + h.acc : '')).join('+') + ':' + i.val + (i.beam ? 'b' : ''))).join(' ');
assert.equal(show(e.staves.R).split(' ').slice(0, 13).join(' '), '28:0.5b 29:0.5b 30:0.5b 31:0.5b 32:0.5b 33:0.5b 34:0.5b 35:0.5b r1 31_1:1 31:1 31_0:1 r4');
assert.equal(show(e.staves.L).split(' ')[0], '21:4');
assert.ok(e.staves.R.filter((i) => i.beam).every((i, k, a) => k % 2 === 0 ? a[k + 1].beam === i.beam : true), 'beamed by beat');
// a hidden hand gets an empty staff
assert.equal(engrave(sc, null, 4, { R: 'you', L: 'hide' }).staves.L.length, 0);
// off-grid transcription: onsets near an eighth snap to it, chords merge
const wob = buildScore([{ name: 'Right hand', notes: [{ t: 0.02, d: 0.2, p: 72 }, { t: 0.27, d: 0.2, p: 74 }, { t: 0.26, d: 0.2, p: 77 }] }]);
const w = engrave(wob, detectKey(wob.notes), 4).staves.R.filter((i) => i.kind === 'chord');
assert.deepEqual(w.map((i) => [i.b, i.heads.length]), [[0, 1], [0.5, 2]]);
console.log('player-staff ok');
