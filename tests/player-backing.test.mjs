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
const { Backing, DEFAULT_MIX } = await import('../docs/player/backing.js');

const b = new Backing();
await b.set({ vocals: 'https://example.com/v.m4a' });
assert.deepEqual(b.tracks, ['vocals']);
b.select('vocals');
assert.ok(b.active);
const V = () => b.el;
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

// the mixer: the parts are decoded once and mixed into ONE track at the mixer's levels
{
  const { DEFAULT_MIX, mixParts, wav } = await import('../docs/player/backing.js');
  // fake decoded parts: each part is a constant value, so the mix is easy to check
  const val = { vocals: 100, drums: 200, bass: 300, guitar: 400, piano: 500, other: 600 };
  const made = [];
  globalThis.URL.createObjectURL = (b) => { made.push(b); return 'blob:mix' + made.length; };
  globalThis.URL.revokeObjectURL = () => {};
  const m = new Backing({ decode: async (u) => new Int16Array(10).fill(val[u.split('/').pop()]), remixDelay: 0 });
  await m.set({ vocals: 'https://x/vocals', drums: 'https://x/drums', bass: 'https://x/bass', guitar: 'https://x/guitar', piano: 'https://x/piano', other: 'https://x/other', song: 'https://x/song' });
  assert.ok(m.canMix);
  assert.deepEqual(m.rows, ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other']);
  assert.deepEqual(m.playing, ['vocals', 'drums', 'bass', 'guitar', 'other'], 'piano off by default');
  assert.equal(DEFAULT_MIX.piano, 0);
  assert.ok(m.parts, 'decoded'); assert.ok(m.src.startsWith('blob:mix'), 'plays one mixed track');
  const expect = (lv) => Math.round(Object.entries(val).reduce((s, [k, v]) => s + v * (lv[k] ?? 0), 0));
  const mix = mixParts(m.parts, { ...DEFAULT_MIX });
  assert.equal(mix[0], expect(DEFAULT_MIX));
  // muting re-mixes into a new track; solo leaves one part
  const before = m.src;
  await m.setMuted('drums', true);
  assert.notEqual(m.src, before); assert.ok(!m.playing.includes('drums'));
  await m.solo('vocals'); assert.deepEqual(m.playing, ['vocals']);
  await m.solo('vocals'); assert.ok(m.playing.length > 1, 'solo again undoes');
  // all muted: nothing plays
  for (const p of m.rows) await m.setMuted(p, true);
  assert.ok(!m.active);
  await m.reset(); assert.ok(m.active); assert.deepEqual(m.playing, ['vocals', 'drums', 'bass', 'guitar', 'other']);
  // the single element follows the notes as before
  const e = { playing: true, waiting: false, time: 3, speed: 0.5 };
  m.follow(e);
  assert.ok(!m.el.paused); assert.equal(m.el.currentTime, 3); assert.equal(m.el.playbackRate, 0.5);
  // the WAV is mono 16-bit
  const w = wav(new Int16Array([1, -1]), 32000);
  assert.equal(w.size, 48);
  // clipping
  assert.equal(mixParts({ a: new Int16Array([30000]), b: new Int16Array([30000]) }, { a: 1, b: 1 })[0], 32767);
  // while the parts decode, the whole recording plays
  const waiting = []; const slow = new Backing({ decode: () => new Promise((r) => waiting.push(() => r(new Int16Array(4)))), remixDelay: 0 });
  const release = () => waiting.shift()?.(); // parts decode a few at a time
  const p = slow.set({ vocals: 'https://x/vocals', drums: 'https://x/drums', bass: 'https://x/bass', song: 'https://x/song' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(slow.src, 'https://x/song'); assert.equal(slow.status, 'decoding');
  release(); await new Promise((r) => setTimeout(r, 0)); release(); await new Promise((r) => setTimeout(r, 0)); release(); await p;
  assert.ok(slow.src.startsWith('blob:mix'));
  // older songs without parts: one row, the whole recording
  const o = new Backing(); await o.set({ vocals: 'https://x/v', band: 'https://x/b', song: 'https://x/s' });
  assert.ok(!o.canMix);
  assert.equal(o.choice, 'mix', 'the mixer is the default');
  assert.deepEqual(o.rows, ['song']); assert.equal(o.src, 'https://x/s');
  o.setMuted('song', true); assert.ok(!o.active, 'muted = off');
}
// a fader move while playing: the new mix loads into the spare element and takes over without a gap
{
  const { mixParts, mixPartsAsync } = await import('../docs/player/backing.js');
  const parts = { a: new Int16Array(600000).fill(1000), b: new Int16Array(300000).fill(-500) };
  assert.deepEqual(await mixPartsAsync(parts, { a: 1, b: 0.5 }), mixParts(parts, { a: 1, b: 0.5 }), 'sliced mix = plain mix');
  let n = 0;
  globalThis.URL.createObjectURL = () => 'blob:m' + (++n);
  const m = new Backing({ decode: async () => new Int16Array(10).fill(100), remixDelay: 0 });
  await m.set({ vocals: 'https://x/vocals', drums: 'https://x/drums', bass: 'https://x/bass' });
  const e = { playing: true, waiting: false, time: 10, speed: 1 };
  m.follow(e); m.starting = false;
  const first = m.el; first.readyState = 4; first.currentTime = 10;
  const oldSrc = m.src;
  await m.setLevel('drums', 0.3);
  assert.equal(m.el, first, 'old mix keeps playing');
  assert.ok(!first.paused);
  assert.ok(m.pending && m.spare.src === m.src && m.src !== oldSrc, 'new mix loading in the spare');
  m.spare.readyState = 1; m.follow(e);
  assert.ok(Math.abs(m.spare.currentTime - 10.4) < 1e-9, 'spare seeks a little ahead');
  m.spare.readyState = 4; m.follow(e);
  assert.ok(m.spare.paused, 'waits for the old one to get there');
  first.currentTime = 10.4; e.time = 10.4; m.follow(e);
  await new Promise((r) => setTimeout(r, 0));
  assert.notEqual(m.el, first, 'spare took over'); assert.ok(first.paused); assert.ok(!m.el.paused);
  assert.equal(m.pending, null);
  // paused: a plain swap
  e.playing = false; m.follow(e);
  await m.setLevel('drums', 0.5);
  assert.equal(m.pending, null); assert.equal(m.el.src, m.src);
}

// the note clock ignores tiny audio jitter and never lurches
{
  const b2 = new Backing(); await b2.set({ vocals: 'https://x/v' }); b2.select('vocals');
  const e = { playing: true, waiting: false, time: 2, speed: 1 };
  b2.el.paused = false; b2.el.currentTime = 2.005;
  assert.equal(b2.clock(e, 0.016), 0.016, 'within 15 ms: no pull');
  b2.el.currentTime = 2.25;
  assert.ok(b2.clock(e, 0.016) <= 0.024 + 1e-9, 'at most half a frame faster');
}
// cut measures: the element plays the recording past the cuts, the note clock runs in trimmed time
{
  const b3 = new Backing(); await b3.set({ vocals: 'https://x/v' }); b3.select('vocals');
  b3.setCuts([[4, 7]]);
  const e = { playing: true, waiting: false, time: 5, speed: 1 };
  b3.follow(e);
  assert.equal(b3.el.currentTime, 8, 'trimmed 5 s is 8 s in the recording');
  b3.starting = false; b3.el.paused = false; b3.el.currentTime = 8.005;
  assert.equal(b3.clock(e, 0.016), 0.016, 'in step: no pull');
  b3.el.currentTime = 4.5; // the element reached a cut: jump past it
  e.time = 4.5 - 0; b3.follow(e);
  assert.equal(b3.el.currentTime, 7.5);
  b3.setCuts([]); e.time = 5; b3.follow(e);
  assert.equal(b3.el.currentTime, 5, 'cuts gone: times match again');
}
// prototype keys ignored; partial stem decode failure still yields remaining stems; clear() cancels revoke timers
{
  const revoked = [];
  globalThis.URL.revokeObjectURL = (u) => revoked.push(u);
  const b4 = new Backing({
    decode: async (u) => { if (u.endsWith('/drums')) throw new Error('boom'); return new Int16Array(8).fill(50); },
    remixDelay: 0,
  });
  await b4.set({ vocals: 'https://x/vocals', drums: 'https://x/drums', bass: 'https://x/bass', constructor: 'https://x/bad', toString: 'https://x/bad2' });
  assert.deepEqual(b4.tracks, ['vocals', 'drums', 'bass']);
  assert.ok(b4.parts && b4.parts.vocals && b4.parts.bass && !b4.parts.drums, 'other stems decoded despite one failure');
  await b4.setLevel('bass', 0.5);
  assert.ok(b4.revokeTimers.size >= 1, 'revoke timer tracked');
  b4.select('off');
  b4.setMuted('vocals', true);
  await b4.reset();
  assert.equal(b4.choice, 'mix', 'reset restores mix mode');
  assert.equal(!!b4.muted.vocals, false, 'reset clears mutes');
  assert.equal(b4.levels.bass, DEFAULT_MIX.bass, 'reset restores default levels');
  b4.clear();
  assert.equal(b4.revokeTimers.size, 0, 'clear cancels revoke timers');
  assert.ok(revoked.length >= 1, 'old mix URLs revoked on clear');
}
console.log('player-backing ok');
