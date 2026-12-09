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
const V = () => b.voices.vocals.el;
const eng = { playing: false, waiting: false, time: -2, speed: 1 };

// count-in: no audio before 0 s, notes move at wall speed
eng.playing = true;
assert.equal(b.clock(eng, 0.1), 0.1);
b.follow(eng);
assert.ok(V().paused);

// crossing 0: audio starts there, and the notes hold until it moves
eng.time = 0.02;
b.follow(eng);
assert.ok(!V().paused);
assert.equal(V().currentTime, 0.02);
assert.equal(b.clock(eng, 0.016), 0);
V().advance(0.05);
assert.ok(b.clock(eng, 0.016) > 0.016, 'notes catch up with audio that is ahead');

// half speed: audio rate follows, pitch kept
eng.speed = 0.5; b.follow(eng);
assert.equal(V().playbackRate, 0.5);
assert.equal(V().preservesPitch, true);

// small drift is pulled in, not jumped: audio 0.1 s behind -> notes slow down
eng.speed = 1; eng.time = 5; V().currentTime = 4.9;
const d = b.clock(eng, 0.016);
assert.ok(d >= 0 && d < 0.016);
b.follow(eng);
assert.equal(V().currentTime, 4.9, 'no re-seek for small drift');

// wait mode: audio pauses while waiting, resumes from the note clock
eng.waiting = true; b.follow(eng);
assert.ok(V().paused);
eng.waiting = false; eng.time = 5.2; b.follow(eng);
assert.ok(!V().paused); assert.equal(V().currentTime, 5.2);

// loop wrap (big jump): audio re-seeks
b.starting = false; eng.time = 1; b.follow(eng);
assert.equal(V().currentTime, 1);

// pause stops audio; Off stops it too
eng.playing = false; b.follow(eng); assert.ok(V().paused);
eng.playing = true; b.select('off'); b.follow(eng); assert.ok(V().paused);
assert.equal(b.clock(eng, 0.016), 0.016);

// a track that fails to load leaves the list
b.select('vocals'); b.follow(eng);
let changed = 0; b.onchange = () => changed++;
V().l.error();
assert.deepEqual(b.tracks, []); assert.equal(changed, 1);

// the mixer: separated parts play together, the piano starts muted, the others follow the leader
{
  const { DEFAULT_MIX } = await import('../docs/player/backing.js');
  const m = new Backing();
  const parts = { vocals: 'https://x/v', drums: 'https://x/d', bass: 'https://x/b', guitar: 'https://x/g', piano: 'https://x/p', other: 'https://x/o', song: 'https://x/s' };
  await m.set(parts);
  assert.ok(m.canMix);
  m.select('mix');
  assert.deepEqual(m.playing, ['vocals', 'drums', 'bass', 'guitar', 'other'], 'piano off by default');
  assert.equal(DEFAULT_MIX.piano, 0);
  const e = { playing: true, waiting: false, time: 3, speed: 1 };
  m.follow(e);
  const el = (n) => m.voices[n].el;
  for (const n of m.playing) { assert.ok(!el(n).paused, n + ' plays'); assert.equal(el(n).currentTime, 3); }
  m.starting = false;
  // followers keep the leader's rate (no per-frame nudging); a drift over 80 ms is re-seeked, at most every 2 s
  for (const n of m.playing) { m.voices[n].seekedAt = -1e9; m.voices[n].checkedAt = -1e9; }
  el('bass').currentTime = 3.05; m.follow(e);
  assert.equal(el('bass').playbackRate, 1);
  assert.equal(el('bass').currentTime, 3.05, 'small drift left alone');
  el('drums').currentTime = 4; m.voices.drums.checkedAt = -1e9; m.follow(e);
  assert.ok(Math.abs(el('drums').currentTime - 3.02) < 1e-9, 'big drift re-seeked');
  el('drums').currentTime = 4; m.voices.drums.checkedAt = -1e9; m.follow(e);
  assert.equal(el('drums').currentTime, 4, 'not again within 2 s');
  // half speed: followers run at the leader's rate
  e.speed = 0.5; el('bass').currentTime = 3; m.follow(e);
  assert.equal(el('guitar').playbackRate, 0.5);
  // mute pauses a part, solo leaves one
  m.setMuted('drums', true); m.follow(e);
  assert.ok(el('drums').paused); assert.ok(!m.playing.includes('drums'));
  m.solo('vocals'); assert.deepEqual(m.playing, ['vocals']);
  m.solo('vocals'); assert.ok(m.playing.length > 1, 'solo again undoes');
  // levels go to the element volume when there is no Web Audio
  m.setLevel('vocals', 0.5); m.volume = 0.8;
  assert.equal(el('vocals').volume, 0.4);
  // a single mix still works on the same song
  m.select('song'); m.follow(e);
  assert.deepEqual(m.playing, ['song']);
  assert.ok(el('vocals').paused && !el('song').paused);
  // older songs without parts: no mixer
  const o = new Backing(); await o.set({ vocals: 'https://x/v', band: 'https://x/b', song: 'https://x/s' });
  assert.ok(!o.canMix);
  assert.equal(o.choice, 'mix', 'the mixer is the default');
  assert.deepEqual(o.rows, ['song'], 'older songs: the mixer has the whole recording');
  assert.deepEqual(o.playing, ['song']);
  o.setMuted('song', true); assert.deepEqual(o.playing, [], 'muted = off');
}
console.log('player-backing ok');
