// Built-in 5-minute coffee-shop demos (docs/player/demo.js) + pickup-clean Für Elise chunk boundaries.
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeDemo, DEMOS, DEMO_TITLE } from '../docs/player/demo.js';
import { isBlack } from '../docs/player/score.js';
import { songMap, assignFingers } from '../docs/player/learn.js';
import { focusRange, layout } from '../docs/player/render.js';

test('default demo is Pachelbel Canon in C: all white keys, 4 clean chunks, huge zoomed keys', () => {
  const sc = makeDemo();
  assert.equal(sc.title, DEMO_TITLE);
  assert.equal(sc.demo, true);
  assert.equal(sc.sections.length, 4);
  assert.ok(sc.notes.every((n) => !isBlack(n.p)), 'Canon in C uses all white keys');
  assignFingers(sc.notes);
  assert.ok(sc.notes.every((n) => n.f >= 1 && n.f <= 5));
  const m = songMap(sc, sc.sections);
  assert.deepEqual(m.map((s) => s.name), ['The Theme', 'The Flow', 'The Cascade', 'The Finale']);
  const r1 = focusRange(sc, { R: 'you', L: 'auto' }, { a: m[0].a, b: m[0].b });
  const lay = layout(r1.lo, r1.hi, 1080, { mode: 'focus' });
  assert.ok(lay.ww >= 90, `Chunk 1 zoomed key width should be generous, got ${lay.ww}`);
});

test('all starter demos build cleanly and Für Elise cuts before pickup notes (no dangling pickup)', () => {
  for (const d of DEMOS) {
    const sc = makeDemo(d.id);
    assert.ok(sc.notes.length > 30, d.id);
    assert.equal(songMap(sc, sc.sections).length, 4, d.id);
  }
  const fe = makeDemo('furelise');
  const m = songMap(fe, fe.sections);
  // Bar 5 has cadence C5 (beat 12) then pickup E4 E5 D#5 (beats 13.5..14.5) before Bar 6 (beat 15).
  // Chunk 1 should end BEFORE the pickup at beat 13.5 (~6.42s), not at Bar 6 (7.14s)!
  const bar6T = fe.bars[5].t;
  assert.ok(m[0].b < bar6T - 0.5, `Chunk 1 should end before pickup: ${m[0].b} vs bar 6 ${bar6T}`);
  assert.equal(m[1].a, m[0].b, 'Chunk 2 starts right at the pickup');
});
