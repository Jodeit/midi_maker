import test from 'node:test';
import assert from 'node:assert/strict';
import { spot, sessionSpot, save, load, label } from '../docs/player/resume.js';

const bars = Array.from({ length: 60 }, (_, i) => ({ t: i * 2, n: i + 1 }));
const eng = (time, extra = {}) => ({ time, speed: 1, loop: null, score: { duration: 120 }, ...extra });

test('resume: where you left off, your loop and speed', () => {
  assert.equal(spot(eng(5)), null, 'nothing to resume near the start');
  assert.equal(spot(eng(115)), null, 'or near the end');
  const s = spot(eng(46.3, { speed: 0.7 }));
  assert.equal(s.t, 46.3); assert.equal(s.speed, 70); assert.equal(s.loop, null);
  assert.equal(label(s, bars), 'Continue from bar 24 · 70%');
  const l = spot(eng(3, { loop: { a: 46, b: 56 } }));
  assert.equal(l.t, 46, 'a loop resumes at its start, wherever the clock was');
  assert.equal(label(l, bars), 'Loop bars 24–28');
  assert.equal(label({ t: 75, speed: 100 }, []), 'Continue from 1:15');

  const store = {};
  save(store, 'Song:full', s);
  assert.deepEqual(load(store, 'Song:full', 120).t, 46.3);
  assert.equal(load(store, 'Song:full', 30), null, 'a spot past the end (song changed) is dropped');
  save(store, 'Song:full', null);
  assert.equal(load(store, 'Song:full', 120), null);
  for (let i = 0; i < 70; i++) save(store, 'S' + i, { ...s, at: i });
  assert.equal(Object.keys(store).length, 60, 'only the latest 60 songs are kept');
  assert.ok(!('player.resume:S0' in store) && 'player.resume:S69' in store);
});

test('sessionSpot captures active Learn chunk/step even near bar 1 for instant reopen', () => {
  const s = sessionSpot(eng(1.5, { speed: 0.6, loop: { a: 0, b: 12.6 } }), { sel: 0, step: 0, partName: 'Opening' });
  assert.ok(s);
  assert.equal(s.sel, 0);
  assert.equal(s.step, 0);
  assert.equal(s.speed, 60);
  assert.equal(s.t, 1.5);
  assert.equal(sessionSpot(eng(0.2), { sel: -1 }), null, 'ignores untouched start with no chunk or loop');
});
