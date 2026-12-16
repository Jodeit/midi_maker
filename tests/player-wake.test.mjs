// The page's sound comes back after the iPad interrupts it (an AudioContext left 'interrupted' or 'suspended').
import assert from 'node:assert/strict';
import { keepAudioAlive, needsResume, resumeAll } from '../docs/player/wake.js';

class Ctx {
  constructor(state) { this.state = state; this.resumed = 0; this.l = {}; }
  resume() { this.resumed++; this.state = 'running'; return Promise.resolve(); }
  addEventListener(t, f) { this.l[t] = f; }
}
class Target {
  constructor() { this.l = {}; this.document = { visibilityState: 'visible', l: {}, addEventListener(t, f) { this.l[t] = f; } }; }
  addEventListener(t, f) { this.l[t] = f; }
}

assert.equal(needsResume(new Ctx('interrupted')), true);
assert.equal(needsResume(new Ctx('suspended')), true);
assert.equal(needsResume(new Ctx('running')), false);
assert.equal(needsResume(new Ctx('closed')), false);
assert.equal(needsResume(null), false);

const a = new Ctx('running'), b = new Ctx('interrupted'), c = new Ctx('closed');
assert.equal(resumeAll([a, b, c]), 1);
assert.equal(b.state, 'running');
assert.equal(c.resumed, 0);

// a tap, the page coming back, or the app's call all wake an interrupted context
const t = new Target();
let mic = null;
const piano = new Ctx('running'), song = new Ctx('running');
keepAudioAlive(() => [piano, song, mic], t);
for (const ev of ['pointerdown', 'touchend', 'keydown', 'pageshow', 'focus']) assert.ok(t.l[ev], ev);
assert.ok(t.document.l.visibilitychange);
assert.equal(typeof t.__resumeAudio, 'function');

piano.state = 'interrupted';
t.l.pointerdown();
assert.equal(piano.state, 'running');

song.state = 'suspended';
t.document.l.visibilitychange();
assert.equal(song.state, 'running');

mic = new Ctx('interrupted'); // made later: still found
t.__resumeAudio();
assert.equal(mic.state, 'running');

// hidden page: no resume on becoming hidden
piano.state = 'interrupted';
t.document.visibilityState = 'hidden';
t.document.l.visibilitychange();
assert.equal(piano.state, 'interrupted');
t.document.visibilityState = 'visible';

// a state change to interrupted later tries again by itself
assert.ok(piano.l.statechange);
piano.l.statechange();
await new Promise((r) => setTimeout(r, 350));
assert.equal(piano.state, 'running');

// a context that throws doesn't stop the others
const bad = { state: 'interrupted', resume() { throw new Error('no'); } }, ok = new Ctx('suspended');
assert.equal(resumeAll([bad, ok]), 2);
assert.equal(ok.state, 'running');
console.log('player-wake ok');
