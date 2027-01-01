import assert from 'node:assert';
import { MicrogestureEdges, actionFor, isHandSource, playingKeys, FramePump } from '../docs/player/microgestures.js';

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
assert.deepEqual(new MicrogestureEdges().update(pad(0, 4)), [], 'the pinch and the menu gesture are not ours');

assert.equal(actionFor('tap-thumb', 'right'), 'toggle-play');
assert.equal(actionFor('swipe-forward', 'right'), 'speed-up');
assert.equal(actionFor('tap-thumb', 'left'), 'loop');
assert.equal(actionFor('tap-thumb', 'none'), 'toggle-play', 'an unknown hand acts as the right one');
assert.equal(actionFor('swipe-backward', 'left', true), 'menu-down');

assert.equal(isHandSource({ hand: {}, profiles: [] }), true);
assert.equal(isHandSource({ profiles: ['oculus-hand'] }), true);
assert.equal(isHandSource({ profiles: ['oculus-touch-v3'] }), false);
assert.equal(isHandSource(null), false);

assert.equal(playingKeys(1000, 500), true);
assert.equal(playingKeys(2000, 500), false);
assert.equal(playingKeys(2000, -Infinity), false);

// the player's frames: its own outside a session, the session's inside one
{
  const own = []; let t = 5;
  const win = { requestAnimationFrame: (cb) => own.push(cb), performance: { now: () => t } };
  const pump = new FramePump(win), seen = [];
  const loop = (now) => { seen.push(now); win.requestAnimationFrame(loop); };
  win.requestAnimationFrame(loop);
  own.shift()(999); assert.deepEqual(seen, [5], "gets the window's own clock");
  pump.drive(true); // a frame is already asked for; the browser may never deliver it
  t = 6; pump.run(); t = 7; pump.run();
  assert.deepEqual(seen, [5, 6, 7]);
  own.shift()(0); assert.deepEqual(seen, [5, 6, 7], 'a late frame of its own runs nothing twice');
  assert.equal(own.length, 0, 'asks for no frames of its own in a session');
  pump.drive(false); t = 8; own.shift()(0);
  assert.deepEqual(seen, [5, 6, 7, 8], 'goes on by itself after the session');
  const id = win.requestAnimationFrame(() => seen.push('no')); win.cancelAnimationFrame(id); pump.run();
  assert.ok(!seen.includes('no'));
}

console.log('microgestures: ok');
