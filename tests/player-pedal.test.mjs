// Sustain pedal: keys let go while the pedal is down keep sounding on the iPad until it comes up.
import test from 'node:test';
import assert from 'node:assert/strict';

const log = [];
const voice = () => ({
  connect() { return this; }, toDestination() { return this; },
  triggerAttackRelease() {}, triggerAttack: (f) => log.push(['down', Math.round(f)]),
  triggerRelease: (f) => log.push(['up', Math.round(f)]), releaseAll() {},
});
globalThis.window = { Tone: {
  getContext: () => ({}), now: () => 0, immediate: () => 0, start: async () => {},
  Volume: class { toDestination() { return this; } constructor() { this.volume = {}; } },
  PolySynth: class { constructor() { return voice(); } },
  Synth: class { constructor() { return voice(); } toDestination() { return this; } },
  Sampler: class { constructor() { return voice(); } },
} };
const { Piano } = await import('../docs/player/audio.js');
const { MidiInput } = await import('../docs/player/input.js');

test('sustain pedal holds released keys until it comes up', () => {
  const piano = new Piano();
  const midi = new MidiInput({ onDown: (p, v) => piano.down(p, v, true), onUp: (p) => piano.up(p), onPedal: (d) => piano.pedal(d) });
  const A = 440, E = 659;
  midi.handle([0x90, 69, 100]); midi.handle([0x80, 69, 0]);
  assert.deepEqual(log.splice(0), [['down', A], ['up', A]], 'no pedal: released at once');
  midi.handle([0xb0, 64, 127]);
  midi.handle([0x90, 69, 100]); midi.handle([0x80, 69, 0]);
  midi.handle([0x90, 76, 100]);
  assert.deepEqual(log.splice(0), [['down', A], ['down', E]], 'pedal down: nothing released yet');
  midi.handle([0xb0, 64, 0]);
  assert.deepEqual(log.splice(0), [['up', A]], 'pedal up: let-go keys stop, the held one keeps sounding');
  midi.handle([0x80, 76, 0]);
  assert.deepEqual(log.splice(0), [['up', E]]);
});

test('with the pedal switched off, keys stop when let go', () => {
  const piano = new Piano();
  const midi = new MidiInput({ onDown: (p, v) => piano.down(p, v, true), onUp: (p) => piano.up(p), onPedal: (d) => piano.pedal(d) });
  log.splice(0);
  midi.handle([0xb0, 64, 127]);
  midi.handle([0x90, 69, 100]); midi.handle([0x80, 69, 0]);
  assert.deepEqual(log.splice(0), [['down', 440]], 'pedal down: held');
  piano.usePedal = false;
  assert.deepEqual(log.splice(0), [['up', 440]], 'switching off lets go of what the pedal held');
  midi.handle([0xb0, 64, 127]);
  midi.handle([0x90, 69, 100]); midi.handle([0x80, 69, 0]);
  assert.deepEqual(log.splice(0), [['down', 440], ['up', 440]], 'pedal ignored');
});

test('re-striking a sustained note after sampler loads releases the old synth voice, and missing Tone is safe', () => {
  const synthLog = [], samplerLog = [];
  const piano = new Piano();
  piano.synth = { triggerAttack: (f) => synthLog.push(['down', Math.round(f)]), triggerRelease: (f) => synthLog.push(['up', Math.round(f)]), releaseAll() {} };
  piano.sampler = { triggerAttack: (f) => samplerLog.push(['down', Math.round(f)]), triggerRelease: (f) => samplerLog.push(['up', Math.round(f)]), releaseAll() {} };
  piano.ready = false;
  piano.pedal(true);
  piano.down(69, 0.7); piano.up(69); // sustained on synth
  piano.ready = true;                // sampler becomes active
  piano.down(69, 0.7);               // re-strike must release old synth voice
  assert.deepEqual(synthLog, [['down', 440], ['up', 440]]);
  assert.deepEqual(samplerLog, [['down', 440]]);
  // offline / missing window.Tone does not crash
  const prevTone = globalThis.window.Tone;
  globalThis.window.Tone = undefined;
  try {
    const offline = new Piano();
    offline.play(60, 0.2); offline.down(60); offline.up(60); offline.click(true); offline.stopAll(); offline.volume = -6;
  } finally { globalThis.window.Tone = prevTone; }
});
