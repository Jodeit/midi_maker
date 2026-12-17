// Piano sound: Salamander Grand samples (CC-BY 3.0, Alexander Holm) via Tone.js,
// with a plain synth until (or if) the samples load.
import { noteName } from './score.js';

const SAMPLES = 'https://tonejs.github.io/audio/salamander/';
const SAMPLE_CACHE = 'keys-piano-v1';
const SAMPLE_NOTES = ['A0', 'C1', 'D#1', 'F#1', 'A1', 'C2', 'D#2', 'F#2', 'A2', 'C3', 'D#3', 'F#3', 'A3', 'C4', 'D#4',
  'F#4', 'A4', 'C5', 'D#5', 'F#5', 'A5', 'C6', 'D#6', 'F#6', 'A6', 'C7', 'D#7', 'F#7', 'A7', 'C8'];
const freq = (p) => 440 * 2 ** ((p - 69) / 12);

export class Piano {
  constructor() {
    const Tone = window.Tone;
    this.Tone = Tone || null;
    this.out = null;
    this.synth = null;
    this.tick = null;
    this.ready = false;
    this.sampler = null;
    this.held = new Map();
    this.pedalDown = false;     // the keyboard's sustain pedal
    this.pedalOn = true;        // off: the pedal does nothing on the iPad (notes stop when the key comes up)
    this.sustained = new Map(); // pitch -> voice: keys let go while the pedal is down, still ringing
    // MIDI out: the song's notes can play on the keyboard's own sound instead of (or as well as) the iPad
    this.port = null;          // a Web MIDI output (or the app's CoreMIDI one)
    this.route = 'ipad';       // 'ipad' | 'keyboard' | 'both'
    this.sounding = new Map(); // pitch -> { gen, timer } for notes sent to the keyboard
    this.sentAt = new Map();   // pitch -> performance.now() of the last note-on sent (to spot a keyboard echoing it back)
    this.gen = 0;
    this.sounded = new Map();  // pitch -> { at, end } in performance.now() ms (so the mic can ignore the iPad)
    this.lastClickAt = -1e9;   // last metronome tick (short click-suppression window for acoustic mic)
    if (Tone) {
      // Tone.js schedules everything 0.1 s ahead by default (lookAhead), which made every key you play
      // sound a tenth of a second late. Live playing needs "now", so drop the look-ahead.
      try { Tone.getContext().lookAhead = 0; } catch {}
      this.out = new Tone.Volume(-4).toDestination();
      this.synth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: 'triangle' }, envelope: { attack: 0.005, decay: 0.6, sustain: 0.15, release: 0.8 },
      }).connect(this.out);
      this.tick = new Tone.Synth({
        oscillator: { type: 'square' }, envelope: { attack: 0.001, decay: 0.04, sustain: 0, release: 0.02 }, volume: -14,
      }).toDestination();
      this.loadSamples();
    }
  }
  /**
   * The piano samples (about 3 MB), kept in the page's Cache Storage after the first download: the real piano is
   * ready a moment after the page opens, without the network. (The app clears the web view's HTTP cache on every
   * launch so new player code arrives; Cache Storage is not part of that.) Until they're in, the synth plays.
   */
  async loadSamples() {
    const Tone = this.Tone;
    if (!Tone) return;
    const files = {};
    for (const n of SAMPLE_NOTES) files[n] = n.replace('#', 's') + '.mp3';
    let cache = null;
    try { cache = globalThis.caches ? await caches.open(SAMPLE_CACHE) : null; } catch {}
    if (!cache) { // no Cache Storage (e.g. a file:// page): let Tone fetch them
      this.sampler = new Tone.Sampler({ urls: files, baseUrl: SAMPLES, release: 1, onload: () => (this.ready = true) }).connect(this.out);
      return;
    }
    try {
      const buffers = await Promise.all(Object.entries(files).map(async ([n, f]) => {
        const url = SAMPLES + f;
        let r = await cache.match(url);
        if (!r) {
          r = await fetch(url);
          if (!r.ok) throw new Error('piano sample ' + f + ': HTTP ' + r.status);
          try { await cache.put(url, r.clone()); } catch {}
        }
        const data = await r.arrayBuffer();
        return [n, await Tone.getContext().decodeAudioData(data)];
      }));
      this.sampler = new Tone.Sampler({ urls: Object.fromEntries(buffers), release: 1 }).connect(this.out);
      this.ready = true;
    } catch (e) {
      console.warn('piano samples:', e);
    }
  }
  /** The audio clock right now (no look-ahead). */
  now() { if (!this.Tone) return 0; return this.Tone.immediate ? this.Tone.immediate() : this.Tone.now(); }
  click(down) {
    const now = performance.now();
    this.lastClickAt = now;
    this.markSounded(down ? 84 : 79, 0.2);
    try { this.tick?.triggerAttackRelease(down ? 'C6' : 'G5', 0.03, this.now()); } catch {}
  }
  markSounded(p, durSec = 0.6) {
    const now = performance.now();
    const end = now + Math.max(450, Math.min(2200, durSec * 1000 + 350));
    const prev = this.sounded.get(p);
    this.sounded.set(p, { at: now, end: Math.max(end, prev?.end || 0) });
  }
  /** True when the iPad's speaker is sounding key p (or just attacked a note whose overtone p could be, or a click). */
  soundedNear(p, ms = 550) {
    const now = performance.now();
    const same = this.sounded.get(p);
    if (same && (now - same.at < ms || now <= same.end)) return 'same';
    // Overtones only create false onsets during the iPad note's attack window (~320 ms), not while quietly decaying
    for (const q of [p - 12, p - 19, p - 24, p - 28, p + 12]) {
      const e = this.sounded.get(q);
      if (e && now - e.at < 320) return 'overtone';
    }
    if (now - this.lastClickAt < 180) return 'click';
    return null;
  }
  /** The context Tone plays through (the browser's own AudioContext). */
  get rawContext() { try { return this.Tone?.getContext().rawContext || null; } catch { return null; } }
  async start() {
    if (!this.Tone) return;
    // Tone only resumes a 'suspended' context; on the iPad it can also be 'interrupted' (after making a song)
    const raw = this.rawContext;
    if (raw && raw.state !== 'running' && raw.state !== 'closed') raw.resume().catch(() => {});
    await this.Tone.start();
  }
  get voice() { return this.ready ? this.sampler : this.synth; }
  get toKeyboard() { return !!this.port && this.route !== 'ipad'; }
  get onIpad() { return !this.port || this.route !== 'keyboard'; }
  send(bytes) { try { this.port.send(bytes); } catch {} }
  noteOn(p, vel) {
    const v = Math.max(1, Math.min(127, Math.round(vel * 127)));
    if (this.sounding.has(p)) this.noteOff(p); // same key again before it ended: restart it
    this.send([0x90, p, v]);
    this.sentAt.set(p, performance.now());
    this.markSounded(p, 0.8); // the keyboard's speaker plays it: the mic hears that too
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
    if (this.onIpad) this.markSounded(p, dur);
    if (this.onIpad && this.voice) try { this.voice.triggerAttackRelease(freq(p), Math.max(0.05, dur), this.now(), vel); } catch {}
    if (this.toKeyboard) {
      const e = this.noteOn(p, vel);
      e.timer = setTimeout(() => { if (this.sounding.get(p) === e) this.noteOff(p); }, Math.max(50, dur * 1000));
    }
  }
  /** Key down/up from the player's own keyboard. fromKeyboard: it came from the MIDI keyboard, which sounds it itself
   *  when the song plays there too, so the iPad stays quiet and nothing is sent back. */
  down(p, vel = 0.7, fromKeyboard = false) {
    // Free play in the app: the app sounds the keyboard itself (so it keeps playing in the background)
    const ipad = fromKeyboard ? !this.toKeyboard && !(fromKeyboard === true && window.__nativePiano) : this.onIpad;
    if (ipad) this.markSounded(p, 0.8);
    if (ipad && this.voice) try {
      const v = this.voice;
      const prevHeld = this.held.get(p);
      if (prevHeld && prevHeld !== v) prevHeld.triggerRelease(freq(p), this.now());
      const prevSus = this.sustained.get(p);
      if (prevSus && prevSus !== v && prevSus !== prevHeld) prevSus.triggerRelease(freq(p), this.now());
      this.sustained.delete(p); // struck again under the pedal: this key-down's release takes care of it
      v.triggerAttack(freq(p), this.now(), vel); this.held.set(p, v);
    } catch {}
    if (!fromKeyboard && this.toKeyboard) this.noteOn(p, vel);
  }
  up(p) {
    try {
      const v = this.held.get(p);
      this.held.delete(p);
      if (v && this.pedalDown) this.sustained.set(p, v); // the pedal keeps it ringing
      else if (v) v.triggerRelease(freq(p), this.now());
    } catch {}
    if (this.sounding.has(p) && !this.sounding.get(p).timer) this.noteOff(p);
  }
  /** Sustain pedal on the MIDI keyboard: keys let go keep sounding on the iPad until it comes up. */
  pedal(down) {
    this.pedalDown = down && this.pedalOn;
    if (down) return;
    for (const [p, v] of this.sustained) if (!this.held.has(p)) try { v.triggerRelease(freq(p), this.now()); } catch {}
    this.sustained.clear();
  }
  /** Turn the pedal's effect on the iPad's sound on or off (off lets go of anything it holds). */
  set usePedal(on) { this.pedalOn = !!on; if (!on) this.pedal(false); }
  stopAll() {
    try { this.sampler?.releaseAll(); this.synth?.releaseAll(); } catch {}
    this.held.clear();
    this.sustained.clear();
    for (const p of [...this.sounding.keys()]) this.noteOff(p);
    if (this.port) { this.send([0xb0, 64, 0]); this.send([0xb0, 123, 0]); } // sustain up, all notes off
  }
  /** Choose where the song sounds. Notes still ringing on the old output are stopped. */
  setOutput(port, route) {
    if (this.port && (port !== this.port || route === 'ipad')) this.stopAll();
    this.port = port;
    this.route = route;
  }
  set volume(db) { if (this.out) this.out.volume.value = db; }
}
export { noteName };
