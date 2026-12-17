// Keyboard layout modes: full song, focus hand/section, and 1:1 physical key width (render.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { layout, focusRange, keyAt } from '../docs/player/render.js';
import { buildScore } from '../docs/player/score.js';

const R = [
  { t: 0, d: 0.5, p: 60, v: 0.7 }, { t: 1, d: 0.5, p: 67, v: 0.7 }, // section 1: C4..G4
  { t: 10, d: 0.5, p: 76, v: 0.7 }, { t: 11, d: 0.5, p: 84, v: 0.7 }, // section 2: E5..C6
];
const L = [
  { t: 0, d: 0.5, p: 36, v: 0.7 }, { t: 1, d: 0.5, p: 48, v: 0.7 }, // C2..C3
  { t: 10, d: 0.5, p: 41, v: 0.7 },
];
const sc = buildScore([{ name: 'Right', notes: R }, { name: 'Left', notes: L }], 'test');

test('focusRange narrows to active hand and active loop section', () => {
  const rhAll = focusRange(sc, { R: 'you', L: 'auto' }, null);
  assert.deepEqual(rhAll, { lo: 60, hi: 84 });
  const rhSec1 = focusRange(sc, { R: 'you', L: 'auto' }, { a: 0, b: 4 });
  assert.deepEqual(rhSec1, { lo: 60, hi: 67 });
  const lhSec1 = focusRange(sc, { R: 'auto', L: 'you' }, { a: 0, b: 4 });
  assert.deepEqual(lhSec1, { lo: 36, hi: 48 });
  const bothSec1 = focusRange(sc, { R: 'you', L: 'you' }, { a: 0, b: 4 });
  assert.deepEqual(bothSec1, { lo: 36, hi: 67 });
});

test('focus layout zooms tightly with wider touchscreen keys than full layout', () => {
  const full = layout(sc.lo, sc.hi, 1080);
  const rhSec1 = focusRange(sc, { R: 'you', L: 'auto' }, { a: 0, b: 4 });
  const foc = layout(rhSec1.lo, rhSec1.hi, 1080, { mode: 'focus' });
  assert.ok(foc.ww > full.ww * 2.5, `focus ww ${foc.ww} should be much wider than full ${full.ww}`);
  assert.ok(foc.lo <= 60 && foc.hi >= 67);
  // pan shifts the zoomed window up by 3 white keys
  const panned = layout(rhSec1.lo, rhSec1.hi, 1080, { mode: 'focus', pan: 3 });
  assert.ok(panned.lo > foc.lo && panned.hi > foc.hi);
  assert.equal(panned.whites, foc.whites);
});

test('real layout matches exact physical white-key width and anchors pitch cleanly', () => {
  const real = layout(60, 72, 1098, { mode: 'real', keyWidthPx: 122, anchorPitch: 60 });
  assert.equal(real.ww, 122);
  const c4 = real.keys.get(60);
  assert.ok(c4, 'Middle C present');
  assert.ok(Math.abs((c4.x + c4.w / 2) - 1098 / 2) < 1, 'Middle C centered on screen');
  // keyAt hits Middle C at screen center, and C#4 on the upper-right black key area
  assert.equal(keyAt(real, 140, 600, c4.x + c4.w / 2, 560), 60);
  const cs4 = real.keys.get(61);
  assert.equal(keyAt(real, 140, 600, cs4.x + cs4.w / 2, 480), 61);
});
