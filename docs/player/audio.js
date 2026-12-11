// Piano sound: Salamander Grand samples (CC-BY 3.0, Alexander Holm) via Tone.js,
// with a plain synth until (or if) the samples load.
import { noteName } from './score.js';

const SAMPLES = 'https://tonejs.github.io/audio/salamander/';
const freq = (p) => 440 * 2 ** ((p - 69) / 12);

export class Piano {
  constructor() {
    const Tone = window.Tone;
    this.Tone = Tone;
    // Tone.js schedules everything 0.1 s ahead by default (lookAhead), which made every key you play
    // sound a tenth of a second late. Live playing needs "now", so drop the look-ahead.
    try { Tone.getContext().lookAhead = 0; } catch {}
    this.out = new Tone.Volume(-4).toDestination();
    this.synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle' }, envelope: { attack: 0.005, decay: 0.6, sustain: 0.15, release: 0.8 },
    }).connect(this.out);
    this.ready = false;
    const urls = {};
    for (const n of ['A0', 'C1', 'D#1', 'F#1', 'A1', 'C2', 'D#2', 'F#2', 'A2', 'C3', 'D#3', 'F#3', 'A3', 'C4', 'D#4',
      'F#4', 'A4', 'C5', 'D#5', 'F#5', 'A5', 'C6', 'D#6', 'F#6', 'A6', 'C7', 'D#7', 'F#7', 'A7', 'C8'])
      urls[n] = n.replace('#', 's') + '.mp3';
    this.sampler = new Tone.Sampler({ urls, baseUrl: SAMPLES, release: 1, onload: () => (this.ready = true) }).connect(this.out);
    this.held = new Map();
    this.tick = new Tone.Synth({
      oscillator: { type: 'square' }, envelope: { attack: 0.001, decay: 0.04, sustain: 0, release: 0.02 }, volume: -14,
    }).toDestination();
  }
  /** The audio clock right now (no look-ahead). */
  now() { return this.Tone.immediate ? this.Tone.immediate() : this.Tone.now(); }
  click(down) { try { this.tick.triggerAttackRelease(down ? 'C6' : 'G5', 0.03, this.now()); } catch {} }
  async start() { await this.Tone.start(); }
  get voice() { return this.ready ? this.sampler : this.synth; }
  /** Play a note for a fixed time (computer-played notes). */
  play(p, dur, vel = 0.7) {
    try { this.voice.triggerAttackRelease(freq(p), Math.max(0.05, dur), this.now(), vel); } catch {}
  }
  /** Key down/up from the player's own keyboard. */
  down(p, vel = 0.7) { try { this.voice.triggerAttack(freq(p), this.now(), vel); this.held.set(p, this.voice); } catch {} }
  up(p) { try { (this.held.get(p) || this.voice).triggerRelease(freq(p), this.now()); this.held.delete(p); } catch {} }
  stopAll() { try { this.sampler.releaseAll(); this.synth.releaseAll(); } catch {} this.held.clear(); }
  set volume(db) { this.out.volume.value = db; }
}
export { noteName };
