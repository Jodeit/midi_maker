import test from 'node:test';
import assert from 'node:assert/strict';
import { normCuts, toCut, fromCut, cutAt, cutScore, cutChords, cutLyrics, cutSamples, measures, measureAt, measuresLabel, cutLength } from '../docs/player/trim.js';

const cuts = normCuts([[10, 12], [4, 6], [5, 7]]); // overlapping ones merge

test('trim: cuts are sorted and merged', () => {
  assert.deepEqual(cuts, [{ a: 4, b: 7 }, { a: 10, b: 12 }]);
  assert.equal(cutLength(cuts), 5);
  assert.deepEqual(normCuts('junk'), []);
  assert.deepEqual(normCuts([[3, 3]]), [], 'empty cut dropped');
});

test('trim: song time <-> trimmed time', () => {
  assert.equal(toCut(2, cuts), 2);
  assert.equal(toCut(5, cuts), 4, 'inside a cut: where the cut is');
  assert.equal(toCut(8, cuts), 5);
  assert.equal(toCut(13, cuts), 8);
  assert.equal(fromCut(2, cuts), 2);
  assert.equal(fromCut(4, cuts), 7, 'at a cut: the music after it');
  assert.equal(fromCut(5, cuts), 8);
  assert.equal(fromCut(8, cuts), 13);
  for (const t of [0, 3.9, 7, 9.5, 12, 20]) assert.ok(Math.abs(fromCut(toCut(t, cuts), cuts) - t) < 1e-9, 'round trip ' + t);
  assert.equal(fromCut(-2, normCuts([[0, 3]])), -2, 'count-in before the song stays');
  assert.equal(fromCut(0, normCuts([[0, 3]])), 3, 'a cut intro: the song starts after it');
  assert.ok(cutAt(4, cuts) && !cutAt(7, cuts) && !cutAt(3.99, cuts));
});

test('trim: notes, beats, bars, chords and lyrics move with the cuts', () => {
  const sc = {
    title: 't', duration: 14,
    notes: [{ p: 60, t: 1, d: 1 }, { p: 62, t: 3, d: 2 }, { p: 64, t: 5, d: 1 }, { p: 65, t: 8, d: 1, t0: 8 }, { p: 67, t: 12, d: 1 }],
    beats: Array.from({ length: 14 }, (_, i) => ({ t: i, down: i % 2 === 0 })),
    bars: Array.from({ length: 7 }, (_, i) => ({ t: i * 2, n: i + 1 })),
    chords: [{ name: 'C', t: 0, d: 5 }, { name: 'F', t: 5, d: 4 }, { name: 'G', t: 9, d: 5 }],
    lyrics: [{ t: 1, parts: [{ t: 1, text: 'one ' }, { t: 5, text: 'gone' }] }, { t: 6, parts: [{ t: 6.5, text: 'x' }] }, { t: 8, parts: [{ t: 8, text: 'two' }] }],
  };
  const out = cutScore(sc, cuts);
  assert.deepEqual(out.notes.map((n) => [n.p, n.t, n.d, n.t0]), [[60, 1, 1, 1], [62, 3, 1, 3], [65, 5, 1, 8], [67, 7, 1, 12]],
    'a note in a cut goes; one running into a cut ends there; t0 keeps the song time');
  assert.deepEqual(out.beats.map((b) => b.t), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(out.bars.map((b) => [b.t, b.n]), [[0, 1], [2, 2], [5, 3], [7, 4]], 'bars renumbered');
  assert.equal(out.duration, 9);
  assert.deepEqual(cutChords(sc.chords, cuts).map((c) => [c.name, c.t, c.d]), [['C', 0, 4], ['F', 4, 2], ['G', 6, 3]]);
  assert.deepEqual(out.lyrics.map((l) => [l.t, l.parts.map((p) => [p.t, p.text])]), [[1, [[1, 'one ']]], [5, [[5, 'two']]]]);
  assert.equal(out.lyrics0, sc.lyrics, 'the uncut lyrics stay for lining up with the vocals');
  assert.equal(cutScore(sc, []), sc);
  assert.equal(cutLyrics(null, cuts), null);
});

test('trim: the recording loses the same stretch, with soft joins', () => {
  const x = new Int16Array(100).fill(1000);
  const y = cutSamples(x, normCuts([[0.2, 0.5]]), 100, 0.03);
  assert.equal(y.length, 70);
  assert.equal(y[0], 1000);
  assert.ok(y[19] < 1000 && y[20] < 1000, 'dips at the join');
  assert.equal(y[40], 1000);
  assert.equal(cutSamples(x, normCuts([[0.9, 60]]), 100).length, 90, 'a cut past the end');
  assert.equal(cutSamples(x, [], 100), x);
});

test('trim: measures from bar lines', () => {
  const bars = [{ t: 1, n: 1 }, { t: 3, n: 2 }, { t: 5, n: 3 }];
  const list = measures(bars, 8);
  assert.deepEqual(list, [{ a: 0, b: 1, n: 0 }, { a: 1, b: 3, n: 1 }, { a: 3, b: 5, n: 2 }, { a: 5, b: 8, n: 3 }]);
  assert.equal(measureAt(list, 0.5), 0);
  assert.equal(measureAt(list, 4), 2);
  assert.equal(measureAt(list, 99), 3);
  assert.equal(measuresLabel(list, 1, 3), 'bars 1–3');
  assert.equal(measuresLabel(list, 2, 2), 'bar 2');
  assert.equal(measuresLabel(list, 0, 0), 'the lead-in');
  assert.equal(measures(null, 5, 2).length, 3, 'no bar lines: 2 s blocks');
});
