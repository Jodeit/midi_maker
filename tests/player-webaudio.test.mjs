// Web Audio playback of the mix (fake AudioContext, no browser needed): the notes lock to the audio clock,
// pauses/seeks restart the source, speed changes play a time-stretched copy, and WSOLA keeps the pitch.
import assert from 'node:assert/strict';

class FakeAudio {
  constructor() { this.paused = true; this.currentTime = 0; this.playbackRate = 1; this.duration = 100; this.l = {}; }
  addEventListener(t, f) { this.l[t] = f; }
  removeAttribute() {} play() { this.paused = false; return Promise.resolve(); } pause() { this.paused = true; }
}
const param = () => ({ value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} });
const started = [];
class FakeCtx {
  constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; this.outputLatency = 0; }
  createGain() { return { gain: param(), connect() {} }; }
  createMediaElementSource() { return { connect() {} }; }
  createBuffer(ch, len, rate) { const d = new Float32Array(len); return { duration: len / rate, length: len, copyToChannel: (y) => d.set(y), getChannelData: () => d }; }
  createBufferSource() {
    const s = { playbackRate: param(), connect() {}, stopped: null };
    s.start = (when, off) => { s.when = when; s.off = off; started.push(s); };
    s.stop = (t) => { s.stopped = t ?? 0; };
    return s;
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
}
globalThis.Audio = FakeAudio;
globalThis.AudioContext = FakeCtx;
globalThis.performance ??= { now: () => Date.now() };
globalThis.URL.createObjectURL = () => 'blob:x';
globalThis.URL.revokeObjectURL = () => {};
const { Backing, stretch, RATE } = await import('../docs/player/backing.js');

// WSOLA: half speed doubles the length and keeps the pitch (zero crossings per second)
{
  const f = 440, n = RATE * 2, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.sin((2 * Math.PI * f * i) / RATE);
  const y = await stretch(x, 0.5);
  assert.ok(Math.abs(y.length - n * 2) < 2);
  let zc = 0; for (let i = RATE; i < RATE * 3; i++) if ((y[i - 1] < 0) !== (y[i] < 0)) zc++;
  assert.ok(Math.abs(zc / 2 - 2 * f) < 2 * f * 0.03, 'pitch kept: ' + zc / 2);
  assert.equal(await stretch(x, 1), x, 'normal speed: unchanged');
}

const b = new Backing({ decode: async () => new Int16Array(RATE * 10).fill(1000), remixDelay: 0 });
await b.set({ vocals: 'https://x/vocals', drums: 'https://x/drums', bass: 'https://x/bass' });
await b.mixing;
assert.ok(b.buffered, 'plays through Web Audio once decoded');
const ctx = b.ctx, e = { playing: true, waiting: false, time: 2, speed: 1 };

// starts at the notes' time, a moment ahead; the notes hold until it sounds
b.follow(e);
let s = started.at(-1);
assert.ok(Math.abs(s.off - 2) < 1e-9);
assert.equal(b.clock(e, 0.016), 0, 'held until the audio starts');
// then the notes are locked to the audio clock
ctx.currentTime = s.when + 0.2;
assert.ok(Math.abs(b.clock(e, 0.016) - 0.2) < 1e-9);
e.time = 2.2;
ctx.currentTime += 0.016;
assert.ok(Math.abs(b.clock(e, 0.016) - 0.016) < 1e-9);
e.time += 0.016;

// Wait for me: the source stops, and starts again from the note clock
e.waiting = true; b.follow(e); assert.ok(s.stopped != null); assert.equal(b.node, null);
e.waiting = false; e.time = 3; b.follow(e); s = started.at(-1); assert.ok(Math.abs(s.off - 3) < 1e-9);

// a jump (loop or drag) restarts the source there
e.time = 7; b.follow(e); s = started.at(-1); assert.ok(Math.abs(s.off - 7) < 1e-9);

// half speed: plays at half rate right away, then a stretched copy (pitch kept) takes over
e.speed = 0.5; b.follow(e);
s = started.at(-1);
assert.equal(s.playbackRate.value, 0.5, 'old copy at the new rate meanwhile');
for (let i = 0; i < 50 && b.abuf.speed !== 0.5; i++) await new Promise((r) => setTimeout(r, 5));
assert.equal(b.abuf.speed, 0.5, 'stretched copy ready');
s = started.at(-1);
assert.equal(s.playbackRate.value, 1, 'stretched copy plays at rate 1');
assert.ok(Math.abs(b.abuf.buffer.duration - 20) < 0.01, 'twice as long');
ctx.currentTime = s.when + 1; e.time = b.nodeTime() - 0.5;
assert.ok(Math.abs(b.nodeTime() - (s.off * 0.5 + 0.5)) < 1e-9, 'one second of audio = half a second of song');

// a fader move re-mixes and cross-fades at the same spot
const before = b.abuf;
await b.setLevel('drums', 0.2);
for (let i = 0; i < 50 && b.abuf === before; i++) await new Promise((r) => setTimeout(r, 5));
assert.notEqual(b.abuf, before);

// another key: two semitones up at half speed plays the copy r times as fast, same song timing
{
  const r = 2 ** (2 / 12);
  b.setShift(2);
  for (let i = 0; i < 100 && b.abuf.shift !== 2; i++) await new Promise((res) => setTimeout(res, 5));
  assert.equal(b.abuf.shift, 2, 'moved copy ready');
  const s2 = started.at(-1);
  assert.ok(Math.abs(s2.playbackRate.value - r) < 1e-9, 'played r times as fast');
  assert.ok(Math.abs(b.abuf.buffer.duration * b.abuf.per - 10) < 0.02, 'song length kept');
  ctx.currentTime = s2.when + 1;
  assert.ok(Math.abs(b.nodeTime() - (s2.off * b.abuf.per + 0.5)) < 1e-9, 'still half a second of song per second');
  b.setShift(0);
  for (let i = 0; i < 100 && b.abuf.shift !== 0; i++) await new Promise((res) => setTimeout(res, 5));
  assert.equal(started.at(-1).playbackRate.value, 1);
}
// pitch: stretch by 1/r then play r times as fast = the tone moves up by r (zero crossings per second)
{
  const f = 440, n = RATE * 2, x = new Float32Array(n), r = 2 ** (3 / 12);
  for (let i = 0; i < n; i++) x[i] = Math.sin((2 * Math.PI * f * i) / RATE);
  const y = await stretch(x, 1 / r);
  assert.ok(Math.abs(y.length - n * r) < 2);
  let zc = 0; for (let i = RATE; i < RATE * 2; i++) if ((y[i - 1] < 0) !== (y[i] < 0)) zc++;
  // one second of y played r times as fast lasts 1/r s: the tone is f * r
  assert.ok(Math.abs((zc / 2) * r - f * r) < f * r * 0.03, 'moved up: ' + (zc / 2) * r);
}

// WSOLA cancel + retry: cancelling a stretch must clear `stretching` so returning to that speed works
{
  const e2 = { playing: true, waiting: false, time: 1, speed: 1 };
  b.follow(e2);
  for (let i = 0; i < 100 && Math.abs(b.abuf.speed - 1) > 1e-3; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(b.abuf.speed, 1);
  // start stretching for 0.75, then immediately cancel by returning to speed 1
  e2.speed = 0.75; b.follow(e2);
  assert.equal(b.stretching, 0.75);
  e2.speed = 1; b.follow(e2);
  for (let i = 0; i < 100 && b.stretching !== null; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(b.stretching, null, 'cancelled stretch cleared stretching');
  assert.equal(b.abuf.speed, 1, 'cancelled stretch did not overwrite buffer');
  // returning to 0.75 now must start and finish rebuilding
  e2.speed = 0.75; b.follow(e2);
  for (let i = 0; i < 100 && Math.abs(b.abuf.speed - 0.75) > 1e-3; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(b.abuf.speed, 0.75, 'retry after cancel succeeded');
  assert.equal(b.stretching, null);
  // stopping within the 30 ms scheduled start window never calls stop() before start()
  const pre = started.at(-1);
  ctx.currentTime = pre.when - 0.02;
  b.stopNode();
  assert.ok(pre.stopped >= pre.when, `stop (${pre.stopped}) >= start (${pre.when})`);
}

// pause stops it; everything muted stops it too
e.playing = false; b.follow(e); assert.equal(b.node, null);
b.clear();
console.log('player-webaudio ok');
