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
    // MIDI out: the song's notes can play on the keyboard's own sound instead of (or as well as) the iPad
    this.port = null;          // a Web MIDI output (or the app's CoreMIDI one)
    this.route = 'ipad';       // 'ipad' | 'keyboard' | 'both'
    this.sounding = new Map(); // pitch -> { gen, timer } for notes sent to the keyboard
    this.sentAt = new Map();   // pitch -> performance.now() of the last note-on sent (to spot a keyboard echoing it back)
    this.gen = 0;
    this.tick = new Tone.Synth({
      oscillator: { type: 'square' }, envelope: { attack: 0.001, decay: 0.04, sustain: 0, release: 0.02 }, volume: -14,
    }).toDestination();
  }
  /** The audio clock right now (no look-ahead). */
  now() { return this.Tone.immediate ? this.Tone.immediate() : this.Tone.now(); }
  click(down) { try { this.tick.triggerAttackRelease(down ? 'C6' : 'G5', 0.03, this.now()); } catch {} }
  async start() { await this.Tone.start(); }
  get voice() { return this.ready ? this.sampler : this.synth; }
  get toKeyboard() { return !!this.port && this.route !== 'ipad'; }
  get onIpad() { return !this.port || this.route !== 'keyboard'; }
  send(bytes) { try { this.port.send(bytes); } catch {} }
  noteOn(p, vel) {
    const v = Math.max(1, Math.min(127, Math.round(vel * 127)));
    if (this.sounding.has(p)) this.noteOff(p); // same key again before it ended: restart it
    this.send([0x90, p, v]);
    this.sentAt.set(p, performance.now());
    const entry = { gen: ++this.gen, timer: 0 };
    this.sounding.set(p, entry);
    return entry;
  }
  noteOff(p) {
    const e = this.sounding.get(p);
    if (!e) return;
    clearTimeout(e.timer);
    this.sounding.delete(p);
    this.send([0x80, p, 0]);
  }
  /** True when a note-on from the keyboard is just the keyboard echoing a note we sent it (MIDI thru). */
  isEcho(p) { const t = this.sentAt.get(p); return t != null && performance.now() - t < 60; }
  /** Play a note for a fixed time (computer-played notes). */
  play(p, dur, vel = 0.7) {
    if (this.onIpad) try { this.voice.triggerAttackRelease(freq(p), Math.max(0.05, dur), this.now(), vel); } catch {}
    if (this.toKeyboard) {
      const e = this.noteOn(p, vel);
      e.timer = setTimeout(() => { if (this.sounding.get(p) === e) this.noteOff(p); }, Math.max(50, dur * 1000));
    }
  }
  /** Key down/up from the player's own keyboard. fromKeyboard: it came from the MIDI keyboard, which sounds it itself
   *  when the song plays there too, so the iPad stays quiet and nothing is sent back. */
  down(p, vel = 0.7, fromKeyboard = false) {
    const ipad = fromKeyboard ? !this.toKeyboard : this.onIpad;
    if (ipad) try { this.voice.triggerAttack(freq(p), this.now(), vel); this.held.set(p, this.voice); } catch {}
    if (!fromKeyboard && this.toKeyboard) this.noteOn(p, vel);
  }
  up(p) {
    try { const v = this.held.get(p); if (v) v.triggerRelease(freq(p), this.now()); this.held.delete(p); } catch {}
    if (this.sounding.has(p) && !this.sounding.get(p).timer) this.noteOff(p);
  }
  stopAll() {
    try { this.sampler.releaseAll(); this.synth.releaseAll(); } catch {}
    this.held.clear();
    for (const p of [...this.sounding.keys()]) this.noteOff(p);
    if (this.port) { this.send([0xb0, 64, 0]); this.send([0xb0, 123, 0]); } // sustain up, all notes off
  }
  /** Choose where the song sounds. Notes still ringing on the old output are stopped. */
  setOutput(port, route) {
    if (this.port && (port !== this.port || route === 'ipad')) this.stopAll();
    this.port = port;
    this.route = route;
  }
  set volume(db) { this.out.volume.value = db; }
}
export { noteName };
