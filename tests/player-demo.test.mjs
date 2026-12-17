// Built-in 5-minute coffee-shop party-trick demo (docs/player/demo.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeDemo, DEMO_TITLE } from '../docs/player/demo.js';
import { isBlack } from '../docs/player/score.js';
import { songMap, assignFingers } from '../docs/player/learn.js';
import { focusRange, layout } from '../docs/player/render.js';

test('makeDemo builds an all-white-key 16-bar song with 4 named chunks and chords', () => {
  const sc = makeDemo();
  assert.equal(sc.title, DEMO_TITLE);
  assert.equal(sc.demo, true);
  assert.equal(sc.bars.filter((b) => b.t < sc.duration - 0.1).length, 16);
  assert.equal(sc.sections.length, 4);
  assert.ok(sc.chords.length >= 16);
  // Every single note is a white key so beginners can play it effortlessly on screen or a party piano
  assert.ok(sc.notes.every((n) => !isBlack(n.p)), 'all notes should be white keys');
  // Both hands present, and fingering assigns cleanly
  assert.ok(sc.notes.some((n) => n.hand === 'R'));
  assert.ok(sc.notes.some((n) => n.hand === 'L'));
  assignFingers(sc.notes);
  assert.ok(sc.notes.every((n) => n.f >= 1 && n.f <= 5));
  // Song map uses the 4 custom chunks and Focus-hand zoom keeps Chunk 1 compact (~10 white keys -> huge touchscreen keys)
  const m = songMap(sc, sc.sections);
  assert.deepEqual(m.map((s) => s.name), ['The Groove', 'The Hook', 'The Ripple', 'The Finale']);
  const r1 = focusRange(sc, { R: 'you', L: 'auto' }, { a: m[0].a, b: m[0].b });
  const lay = layout(r1.lo, r1.hi, 1080, { mode: 'focus' });
  assert.ok(lay.ww >= 90, `Chunk 1 zoomed key width should be generous for touch, got ${lay.ww}`);
});
