// Sheet music view: beat mapping, spelling, key choice and notation (staff.js).
import assert from 'node:assert/strict';
import { engrave, pressedStaff, speller, beatPos, timeAtBeat, notationKey, keyAlters } from '../docs/player/staff.js';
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

// ties: a note held over the bar line is cut there and tied; a length no single value shows is tied too
const C = { pc: 0, minor: false, sig: 0, fromSheet: true };
const one = (notes) => buildScore([{ name: 'Right hand', notes }]); // 120 bpm: a beat is 0.5 s, a bar 2 s
const tied = engrave(one([{ t: 1, d: 2, p: 72 }]), C, 4).staves.R.filter((i) => i.kind === 'chord');
assert.deepEqual(tied.map((i) => [i.b, i.val, !!i.tie, i.tied]), [[2, 2, true, false], [4, 2, false, true]], 'half tied over the bar line');
const odd = engrave(one([{ t: 0, d: 0.625, p: 72 }, { t: 1, d: 0.5, p: 74 }]), C, 4, undefined, {}).staves.R.filter((i) => i.kind === 'chord');
assert.deepEqual(odd.slice(0, 2).map((i) => i.val), [1, 0.25], 'quarter tied to a sixteenth');
assert.equal(odd[1].heads[0].acc, null);
// a tied-over accidental is not shown again
const sharp = engrave(one([{ t: 1.5, d: 1, p: 73 }]), C, 4).staves.R.filter((i) => i.kind === 'chord');
assert.deepEqual(sharp.map((i) => i.heads[0].acc), [1, null]);
// off-beat eighth then a quarter: syncopation stays a quarter, not tied eighths
const sync = engrave(one([{ t: 0, d: 0.25, p: 72 }, { t: 0.25, d: 0.5, p: 74 }, { t: 0.75, d: 0.25, p: 76 }]), C, 4).staves.R.filter((i) => i.kind === 'chord');
assert.deepEqual(sync.map((i) => i.val), [0.5, 1, 0.5]);

// triplets: three notes evenly across a beat
const tri = engrave(one([0, 1 / 6, 2 / 6, 0.5, 0.75].map((t, i) => ({ t, d: 0.15, p: 72 + i }))), C, 4).staves.R.filter((i) => i.kind === 'chord');
assert.deepEqual(tri.slice(0, 3).map((i) => [+i.b.toFixed(3), +i.val.toFixed(3), i.dv, i.trip]), [[0, 0.333, 0.5, 0], [0.333, 0.333, 0.5, 0], [0.667, 0.333, 0.5, 0]]);
assert.ok(tri[0].beam && tri[0].beam === tri[2].beam, 'triplet beamed');
assert.deepEqual(tri.slice(3).map((i) => [i.b, i.trip]), [[1, null], [1.5, null]], 'next beat is plain eighths');
// a triplet with a rest first
const triR = engrave(one([1 / 6, 2 / 6].map((t, i) => ({ t, d: 0.15, p: 72 + i }))), C, 4).staves.R;
assert.equal(triR[0].kind, 'rest'); assert.equal(triR[0].trip, 0);
// easy reading: no sixteenths or triplets
const easy = engrave(one([0, 1 / 6, 2 / 6, 0.5, 0.625].map((t, i) => ({ t, d: 0.1, p: 72 + i }))), C, 4, undefined, { easy: true }).staves.R;
assert.ok(easy.every((i) => i.trip == null && (i.kind === 'rest' || i.val >= 0.5)));
// four eighths on beats 1-2 share one beam
const four = engrave(one([0, 0.25, 0.5, 0.75].map((t, i) => ({ t, d: 0.2, p: 72 + i }))), C, 4).staves.R.filter((i) => i.kind === 'chord');
assert.equal(new Set(four.map((i) => i.beam)).size, 1);
// every bar adds up
for (const sc2 of [sc, one([1 / 6, 2 / 6, 0.9, 1.3, 2.1].map((t, i) => ({ t, d: 0.7, p: 60 + i })))]) {
  const en = engrave(sc2, C, 4);
  for (const st of Object.values(en.staves)) for (const bar of en.bars) {
    const sum = st.filter((i) => i.b >= bar.b - 1e-6 && i.b < bar.b + 4 - 1e-6).reduce((a, i) => a + i.val, 0);
    assert.ok(Math.abs(sum - 4) < 1e-3, `bar ${bar.n} adds to ${sum}`);
  }
}

// key change: 8 bars of C major then 8 bars of D major -> the signature changes at bar 9
const scaleBars = (tonic, from, bars) => {
  const steps = [0, 2, 4, 5, 7, 9, 11, 12, 11, 9, 7, 5, 4, 2, 0, 4];
  const out = [];
  for (let i = 0; i < bars * 4; i++) out.push({ t: (from * 4 + i) * 0.5, d: 0.45, p: 60 + tonic + steps[i % 16] });
  return out;
};
const mod = buildScore([{ name: 'Right hand', notes: [...scaleBars(0, 0, 8), ...scaleBars(2, 8, 8)] }]);
const me = engrave(mod, null, 4);
assert.deepEqual(me.keys.map((k) => [k.b, k.key.sig]), [[0, 0], [32, 2]], 'C major, then D major from bar 9');
const fsharp = me.staves.R.find((i) => i.kind === 'chord' && i.b >= 32 && i.heads[0].p % 12 === 6);
assert.equal(fsharp.heads[0].acc, null, 'F sharp is in the new key signature');
// a passing accidental doesn't change the key
const passing = buildScore([{ name: 'Right hand', notes: [...scaleBars(0, 0, 8), { t: 16.5, d: 0.4, p: 66 }, ...scaleBars(0, 9, 8)] }]);
assert.equal(engrave(passing, null, 4).keys.length, 1);
// clef change: a right hand that sits low for several bars gets the bass clef there, and back
const low = [...scaleBars(0, 0, 2), ...scaleBars(-12, 2, 3).map((n) => ({ ...n, p: Math.min(n.p, 55) })), ...scaleBars(0, 5, 2)];
const ce = engrave(buildScore([{ name: 'Right hand', notes: low }, { name: 'Left hand', notes: [{ t: 0, d: 1, p: 40 }] }]), C, 4);
assert.deepEqual(ce.clefs.R.map((c) => [c.b, c.clef]), [[0, 'G'], [8, 'F'], [20, 'G']]);
assert.equal(ce.staves.R.find((i) => i.kind === 'chord' && i.b === 8).clef, 'F');
assert.deepEqual(ce.clefs.L.map((c) => c.clef), ['F']);
// a pressed key goes on the staff of the note it belongs to, not simply treble from middle C up
const pn = [{ t: 0, d: 1, p: 60, hand: 'L' }, { t: 0, d: 1, p: 72, hand: 'R' }, { t: 5, d: 1, p: 60, hand: 'R' }, { t: 5, d: 1, p: 48, hand: 'L' }];
assert.equal(pressedStaff(pn, 60, 0.1), 'L', 'left-hand middle C');
assert.equal(pressedStaff(pn, 62, 0.1), 'L', 'a slip next to it');
assert.equal(pressedStaff(pn, 60, 5.1), 'R', 'right-hand middle C');
assert.equal(pressedStaff(pn, 72, 0.1, { R: 'auto', L: 'you' }), 'R', 'far from the left hand');
assert.equal(pressedStaff(pn, 60, 0.1, { R: 'you', L: 'auto' }), 'L', 'the left hand plays it by itself');
assert.equal(pressedStaff(pn, 60, 3), 'R', 'nothing written nearby');
assert.equal(pressedStaff(pn, 59, 3), 'L');
console.log('player-staff ok');
