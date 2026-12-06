// Backing track sync logic with a fake <audio> element (no browser needed).
import assert from 'node:assert/strict';

class FakeAudio {
  constructor() { this.paused = true; this.currentTime = 0; this.playbackRate = 1; this.duration = 100; this.volume = 1; this.l = {}; }
  addEventListener(t, f) { this.l[t] = f; }
  removeAttribute() {}
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  advance(sec) { if (!this.paused) this.currentTime += sec * this.playbackRate; }
}
globalThis.Audio = FakeAudio;
globalThis.performance ??= { now: () => Date.now() };
const { Backing } = await import('../docs/player/backing.js');

const b = new Backing();
await b.set({ vocals: 'https://example.com/v.m4a' });
assert.deepEqual(b.tracks, ['vocals']);
b.select('vocals');
assert.ok(b.active);
const eng = { playing: false, waiting: false, time: -2, speed: 1 };

// count-in: no audio before 0 s, notes move at wall speed
eng.playing = true;
assert.equal(b.clock(eng, 0.1), 0.1);
b.follow(eng);
assert.ok(b.el.paused);

// crossing 0: audio starts there, and the notes hold until it moves
eng.time = 0.02;
b.follow(eng);
assert.ok(!b.el.paused);
assert.equal(b.el.currentTime, 0.02);
assert.equal(b.clock(eng, 0.016), 0);
b.el.advance(0.05);
assert.ok(b.clock(eng, 0.016) > 0.016, 'notes catch up with audio that is ahead');

// half speed: audio rate follows, pitch kept
eng.speed = 0.5; b.follow(eng);
assert.equal(b.el.playbackRate, 0.5);
assert.equal(b.el.preservesPitch, true);

// small drift is pulled in, not jumped: audio 0.1 s behind -> notes slow down
eng.speed = 1; eng.time = 5; b.el.currentTime = 4.9;
const d = b.clock(eng, 0.016);
assert.ok(d >= 0 && d < 0.016);
b.follow(eng);
assert.equal(b.el.currentTime, 4.9, 'no re-seek for small drift');

// wait mode: audio pauses while waiting, resumes from the note clock
eng.waiting = true; b.follow(eng);
assert.ok(b.el.paused);
eng.waiting = false; eng.time = 5.2; b.follow(eng);
assert.ok(!b.el.paused); assert.equal(b.el.currentTime, 5.2);

// loop wrap (big jump): audio re-seeks
b.starting = false; eng.time = 1; b.follow(eng);
assert.equal(b.el.currentTime, 1);

// pause stops audio; Off stops it too
eng.playing = false; b.follow(eng); assert.ok(b.el.paused);
eng.playing = true; b.select('off'); b.follow(eng); assert.ok(b.el.paused);
assert.equal(b.clock(eng, 0.016), 0.016);

// a track that fails to load leaves the list
b.select('vocals'); b.follow(eng);
let changed = 0; b.onchange = () => changed++;
b.el.l.error();
assert.deepEqual(b.tracks, []); assert.equal(changed, 1);
console.log('player-backing ok');
