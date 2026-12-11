// MIDI out: the song's notes go to the keyboard's own sound (Song sound = Keyboard / Both), the iPad stays quiet
// where it should, note-offs follow the note length, a repeated key restarts cleanly, and echoes are spotted.
import assert from 'node:assert/strict';

const ipad = [];
const voice = () => ({
  connect() { return this; },
  toDestination() { return this; },
  triggerAttackRelease: (f) => ipad.push(['play', f]),
  triggerAttack: (f) => ipad.push(['down', f]),
  triggerRelease: () => {},
  releaseAll() {},
});
globalThis.window = { Tone: {
  getContext: () => ({}), now: () => 0, immediate: () => 0, start: async () => {},
  Volume: class { toDestination() { return this; } constructor() { this.volume = {}; } },
  PolySynth: class { constructor() { return voice(); } },
  Synth: class { constructor() { return voice(); } toDestination() { return this; } },
  Sampler: class { constructor() { return voice(); } },
} };
const { Piano } = await import('../docs/player/audio.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sent = [];
const port = { name: 'Digital Piano', send: (b) => sent.push(b) };
const piano = new Piano();

// iPad (default): nothing goes out
piano.setOutput(port, 'ipad');
piano.play(60, 0.1, 0.5);
assert.equal(sent.length, 0);
assert.equal(ipad.length, 1);

// Keyboard: note on now, off after its length, iPad quiet
ipad.length = 0;
piano.setOutput(port, 'keyboard');
sent.length = 0;
piano.play(62, 0.08, 1);
assert.deepEqual(sent, [[0x90, 62, 127]]);
assert.equal(ipad.length, 0, 'iPad stays quiet');
assert.ok(piano.isEcho(62), 'just sent: an incoming 62 now is an echo');
await sleep(120);
assert.deepEqual(sent.at(-1), [0x80, 62, 0]);

// the same key again before it ended: off first, then on; the first note's timer doesn't cut the second
sent.length = 0;
piano.play(64, 0.06, 0.5);
piano.play(64, 0.2, 0.5);
assert.deepEqual(sent, [[0x90, 64, 64], [0x80, 64, 0], [0x90, 64, 64]]);
await sleep(100);
assert.equal(sent.length, 3, 'old timer cancelled');
await sleep(150);
assert.deepEqual(sent.at(-1), [0x80, 64, 0]);

// your keys: from the MIDI keyboard -> nothing sent, iPad quiet (the keyboard sounds them);
// touched on screen -> sent to the keyboard, off on release
sent.length = 0;
piano.down(65, 0.5, true); piano.up(65);
assert.equal(sent.length, 0);
assert.equal(ipad.length, 0);
piano.down(67, 0.5); piano.up(67);
assert.deepEqual(sent, [[0x90, 67, 64], [0x80, 67, 0]]);

// Both: iPad and keyboard; MIDI-keyboard presses still not doubled on the iPad
sent.length = 0; ipad.length = 0;
piano.setOutput(port, 'both');
piano.play(69, 0.05, 0.5);
assert.equal(sent.length, 1); assert.equal(ipad.length, 1);
await sleep(80);
piano.down(70, 0.5, true);
assert.equal(ipad.length, 1);

// stop: everything still sounding is let go, sustain up, all notes off
sent.length = 0;
piano.play(72, 5, 0.5);
piano.stopAll();
assert.deepEqual(sent.slice(1), [[0x80, 72, 0], [0xb0, 64, 0], [0xb0, 123, 0]]);
assert.equal(piano.sounding.size, 0);

// no keyboard connected: falls back to the iPad whatever the setting
ipad.length = 0;
piano.setOutput(null, 'keyboard');
piano.play(60, 0.1, 0.5);
assert.equal(ipad.length, 1);
console.log('midi out ok');
