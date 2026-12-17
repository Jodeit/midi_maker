// Built-in 5-minute coffee-shop demos & MIDI export (docs/player/demo.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeDemo, DEMOS, DEMO_TITLE, scoreToMidi } from '../docs/player/demo.js';
import { isBlack } from '../docs/player/score.js';
import { songMap, assignFingers } from '../docs/player/learn.js';
import { focusRange, layout, handPosture } from '../docs/player/render.js';

test('default demo is Bach Prelude in C (BWV 846): complete 35 bars, 5 chunks, single-note arpeggios', () => {
  const sc = makeDemo();
  assert.equal(sc.title, DEMO_TITLE);
  assert.equal(sc.demo, true);
  assert.equal(sc.bars.filter((b) => b.t < sc.duration - 0.1).length, 35);
  assert.equal(sc.sections.length, 5);
  // First 6 right-hand notes match Bach BWV 846 bar 1: G4 C5 E5 G4 C5 E5
  const rh = sc.notes.filter((n) => n.hand === 'R');
  assert.deepEqual(rh.slice(0, 6).map((n) => n.p), [67, 72, 76, 67, 72, 76]);
  // Opening 4 bars are all white keys with huge zoomed touchscreen keys
  const m = songMap(sc, sc.sections);
  assert.deepEqual(m.map((s) => s.name), ['Opening', 'To G Major', 'The Descent', 'The Tension', 'The Resolution']);
  const r1 = focusRange(sc, { R: 'you', L: 'auto' }, { a: m[0].a, b: m[0].b });
  const lay = layout(r1.lo, r1.hi, 1080, { mode: 'focus' });
  assert.ok(lay.ww >= 90, `Chunk 1 zoomed key width should be generous, got ${lay.ww}`);
  assignFingers(sc.notes);
  assert.ok(sc.notes.every((n) => n.f >= 1 && n.f <= 5));
});

test('all library demos build cleanly, Canon is all white keys, and scoreToMidi writes valid SMF', () => {
  for (const d of DEMOS) {
    const sc = makeDemo(d.id);
    assert.ok(sc.notes.length > 30, d.id);
    assert.ok(songMap(sc, sc.sections).length >= 4, d.id);
    const bytes = scoreToMidi(sc);
    assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'MThd', d.id);
    assert.ok(bytes.length > 500, d.id);
  }
  const canon = makeDemo('canon');
  assert.ok(canon.notes.every((n) => !isBlack(n.p)), 'Canon in C is all white keys');

  // Debussy Arabesque No. 1 (E major, 19 bars, 4 chunks, authentic opening cascade)
  const arab = makeDemo('arabesque');
  assert.equal(arab.sheet.key, 'E');
  assert.equal(arab.sections.length, 4);
  assert.deepEqual(arab.notes.filter((n) => n.hand === 'R').slice(0, 6).map((n) => n.p), [73, 76, 78, 80, 75, 71]);

  // Schubert Minuet in A Major (D. 334, A major, 32 bars, 4 chunks, single-note right hand)
  const min = makeDemo('minuet');
  assert.equal(min.sheet.key, 'A');
  assert.equal(min.bars.filter((b) => b.t < min.duration - 0.1).length, 32);
  assert.deepEqual(min.notes.filter((n) => n.hand === 'R').slice(0, 6).map((n) => n.p), [73, 71, 69, 73, 76, 74]);
});

test('handPosture anchors active finger on exact key and preserves anatomical 1-5 order', () => {
  const sc = makeDemo('prelude');
  assignFingers(sc.notes);
  const m = songMap(sc, sc.sections);
  const r1 = focusRange(sc, { R: 'you', L: 'auto' }, { a: m[0].a, b: m[0].b });
  const lay = layout(r1.lo, r1.hi, 1080, { mode: 'focus' });
  const firstR = sc.notes.find((n) => n.hand === 'R');
  const pos = handPosture(sc, firstR.t, lay, { R: 'you', L: 'auto' }, firstR.t, { loop: { a: m[0].a, b: m[0].b } });
  assert.ok(pos.R && !pos.L, 'only active user hand gets a shadow');
  assert.equal(pos.R.fingers.length, 5);
  assert.equal(pos.R.waiting, true);
  // Active finger aligns with the exact center of G4
  const act = pos.R.fingers.find((f) => f.active);
  const g4 = lay.keys.get(firstR.p);
  assert.ok(act && Math.abs(act.x - (g4.x + g4.w / 2)) < 0.01);
  // Right hand fingers 1..5 run strictly left to right
  for (let i = 1; i < 5; i++) assert.ok(pos.R.fingers[i].x > pos.R.fingers[i - 1].x);
});
