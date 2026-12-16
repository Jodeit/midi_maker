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
