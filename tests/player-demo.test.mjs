// Built-in 5-minute demo: Beethoven's Für Elise (docs/player/demo.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeDemo, DEMO_TITLE } from '../docs/player/demo.js';
import { songMap, assignFingers } from '../docs/player/learn.js';
import { focusRange, layout } from '../docs/player/render.js';

test('makeDemo builds Beethoven Für Elise with 4 named chunks and compact zoomed right-hand range', () => {
  const sc = makeDemo();
  assert.equal(sc.title, DEMO_TITLE);
  assert.equal(sc.demo, true);
  assert.equal(sc.bars.filter((b) => b.t < sc.duration - 0.1).length, 17);
  assert.equal(sc.sections.length, 4);
  assert.ok(sc.chords.length >= 13);
  // First 9 right-hand notes match the iconic E5 D#5 E5 D#5 E5 B4 D5 C5 A4 motif
  const rh = sc.notes.filter((n) => n.hand === 'R');
  assert.deepEqual(rh.slice(0, 9).map((n) => n.p), [76, 75, 76, 75, 76, 71, 74, 72, 69]);
  assert.ok(sc.notes.some((n) => n.hand === 'L'));
  assignFingers(sc.notes);
  assert.ok(sc.notes.every((n) => n.f >= 1 && n.f <= 5));
  const m = songMap(sc, sc.sections);
  assert.deepEqual(m.map((s) => s.name), ['The Hook', 'The Answer', 'The Bright Turn', 'The Return']);
  const r1 = focusRange(sc, { R: 'you', L: 'auto' }, { a: m[0].a, b: m[0].b });
  const lay = layout(r1.lo, r1.hi, 1080, { mode: 'focus' });
  assert.ok(lay.ww >= 75, `Chunk 1 zoomed key width should be generous for touch, got ${lay.ww}`);
});
