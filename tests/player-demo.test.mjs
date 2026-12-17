// Built-in 5-minute coffee-shop demos & MIDI export (docs/player/demo.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeDemo, DEMOS, DEMO_TITLE, scoreToMidi } from '../docs/player/demo.js';
import { isBlack } from '../docs/player/score.js';
import { songMap, assignFingers } from '../docs/player/learn.js';
import { focusRange, layout } from '../docs/player/render.js';

test('default demo is House of the Rising Sun: single-note right hand, 4 chunks, huge zoomed keys', () => {
  const sc = makeDemo();
  assert.equal(sc.title, DEMO_TITLE);
  assert.equal(sc.demo, true);
  assert.equal(sc.sections.length, 4);
  // Right hand has no simultaneous chords (100% single notes for easy iPad touchscreen play)
  const rh = sc.notes.filter((n) => n.hand === 'R');
  for (let i = 1; i < rh.length; i++) assert.ok(rh[i].t - rh[i - 1].t > 0.05, 'single-note RH melody/arpeggios');
  assignFingers(sc.notes);
  assert.ok(sc.notes.every((n) => n.f >= 1 && n.f <= 5));
  const m = songMap(sc, sc.sections);
  assert.deepEqual(m.map((s) => s.name), ['The Riff', 'The Verse', 'The Climb', 'The Outro Riff']);
  const r1 = focusRange(sc, { R: 'you', L: 'auto' }, { a: m[0].a, b: m[0].b });
  const lay = layout(r1.lo, r1.hi, 1080, { mode: 'focus' });
  assert.ok(lay.ww >= 75, `Chunk 1 zoomed key width should be generous, got ${lay.ww}`);
});

test('all library demos build cleanly, Canon is all white keys, and scoreToMidi writes valid SMF', () => {
  for (const d of DEMOS) {
    const sc = makeDemo(d.id);
    assert.ok(sc.notes.length > 30, d.id);
    assert.equal(songMap(sc, sc.sections).length, 4, d.id);
    const bytes = scoreToMidi(sc);
    assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'MThd', d.id);
    assert.ok(bytes.length > 500, d.id);
  }
  const canon = makeDemo('canon');
  assert.ok(canon.notes.every((n) => !isBlack(n.p)), 'Canon in C is all white keys');
});
