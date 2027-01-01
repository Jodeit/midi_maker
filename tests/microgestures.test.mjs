import assert from 'node:assert';
import { MicrogestureEdges, GESTURE_ACTIONS, isHandSource } from '../docs/player/microgestures.js';

const pad = (...pressed) => {
  const buttons = Array.from({ length: 10 }, () => ({ pressed: false }));
  for (const i of pressed) buttons[i].pressed = true;
  return buttons;
};

const edges = new MicrogestureEdges();
assert.deepEqual(edges.update(pad()), []);
assert.deepEqual(edges.update(pad(9)), ['tap-thumb']);
assert.deepEqual(edges.update(pad(9)), [], 'held gesture fires once');
assert.deepEqual(edges.update(pad()), []);
assert.deepEqual(edges.update(pad(5, 7)), ['swipe-left', 'swipe-forward']);
assert.deepEqual(edges.update([false, false, false, false, false, false, true]), ['swipe-right'], 'boolean buttons work');
edges.reset();
assert.deepEqual(edges.update(pad(8)), ['swipe-backward']);

assert.equal(GESTURE_ACTIONS['tap-thumb'], 'toggle-play');
assert.equal(GESTURE_ACTIONS['swipe-forward'], 'speed-up');

assert.equal(isHandSource({ hand: {}, profiles: [] }), true);
assert.equal(isHandSource({ profiles: ['oculus-hand'] }), true);
assert.equal(isHandSource({ profiles: ['oculus-touch-v3'] }), false);
assert.equal(isHandSource(null), false);

console.log('microgestures: ok');
