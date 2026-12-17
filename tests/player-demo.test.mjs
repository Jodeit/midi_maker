// Built-in 5-minute coffee-shop demos & MIDI export (docs/player/demo.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeDemo, DEMOS, DEMO_TITLE, scoreToMidi } from '../docs/player/demo.js';
import { isBlack } from '../docs/player/score.js';
import { songMap, assignFingers } from '../docs/player/learn.js';
import { focusRange, layout } from '../docs/player/render.js';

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
});
