import test from 'node:test';
import assert from 'node:assert/strict';
import { nearBeat, moveEdge, edgeAt, rangeX, rangeT, MIN_LOOP } from '../docs/player/loop.js';

const beats = Array.from({ length: 40 }, (_, i) => ({ t: i * 0.5 }));

test('loop handles: edges snap to beats and stay in order', () => {
  assert.equal(nearBeat(beats, 3.2), 3);
  assert.equal(nearBeat(beats, 3.3), 3.5);
  assert.equal(nearBeat([], 3.3), 3.3, 'no beat grid: no snapping');
  const loop = { a: 4, b: 8 };
  assert.deepEqual(moveEdge(loop, 'a', 2.1, { beats, duration: 20 }), { a: 2, b: 8 });
  assert.deepEqual(moveEdge(loop, 'b', 11.8, { beats, duration: 20 }), { a: 4, b: 12 });
  assert.deepEqual(moveEdge(loop, 'a', 9, { beats, duration: 20 }), { a: 8 - MIN_LOOP, b: 8 }, 'start can\'t pass the end');
  assert.deepEqual(moveEdge(loop, 'b', 1, { beats, duration: 20 }), { a: 4, b: 4 + MIN_LOOP }, 'end can\'t pass the start');
  assert.deepEqual(moveEdge(loop, 'b', 30, { beats, duration: 20 }), { a: 4, b: 19.5 }, 'kept inside the song (on its last beat)');
  assert.deepEqual(moveEdge(loop, 'a', -3, { duration: 20 }), { a: 0, b: 8 });
});

test('loop handles: grabbing the nearer edge within reach', () => {
  assert.equal(edgeAt({ a: 100, b: 300 }, 110), 'a');
  assert.equal(edgeAt({ a: 100, b: 300 }, 285), 'b');
  assert.equal(edgeAt({ a: 100, b: 300 }, 200), null);
  assert.equal(edgeAt({ a: 100, b: 110 }, 107), 'b');
  assert.equal(edgeAt({ a: null, b: 300 }, 90), null, 'an edge off screen can\'t be grabbed');
  assert.equal(edgeAt(null, 5), null);
});

test('loop handles: seek bar positions round trip', () => {
  for (const t of [0, 12.5, 60]) assert.ok(Math.abs(rangeT(rangeX(t, 60, 400), 60, 400) - t) < 1e-9);
  assert.equal(rangeX(0, 60, 400), 13);
  assert.equal(rangeX(60, 60, 400), 387);
});
