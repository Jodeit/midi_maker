// Backing tracks: the song's own audio playing in time with the falling notes. midi_maker's
// tracks all start at the same 0 s as its MIDI.
//
// A song can come with mixes (vocals, the band without the piano, the whole recording) and with
// the six separated parts (vocals, drums, bass, guitar, piano, other). The mixer gives each part a
// level and a mute. The parts are decoded once (mono, 32 kHz, 16-bit) and mixed into ONE track at the
// mixer's levels, which plays through a single <audio> element: six elements playing at once
// stuttered on iPad. Moving a fader re-mixes (a moment later) and swaps the track in place.
//
// Playback is Web Audio once the parts are decoded: the mix becomes one AudioBuffer played by an
// AudioBufferSourceNode, on the audio thread, so a busy page can't make it stutter. Its clock is exact,
// and the notes (and the lyrics) are locked to it. Other speeds play a time-stretched copy of the mix
// (WSOLA, pitch kept), made in the background; until it's ready the old copy plays at the new rate.
// Another key (setShift) is the same stretch by a different amount, played back faster or slower by the
// same ratio: the length comes back to what it was and the pitch moves.
// A fader move or a speed change cross-fades to the new buffer at the same spot.
//
// Before the parts are decoded (or without Web Audio), an <audio> element plays the whole recording.
// It keeps the pitch when slowed down, its volume goes through Web Audio (iPad ignores an element's own
// volume), and the note clock is nudged toward it every frame.

export const MIXES = { vocals: 'Vocals', band: 'Band (no piano)', song: 'Whole song' };
export const PARTS = { vocals: 'Vocals', drums: 'Drums', bass: 'Bass', guitar: 'Guitar', piano: 'Piano', other: 'Other' };
/** Every track name a song may bring, mixes first (vocals is both). */
export const TRACKS = { ...MIXES, ...PARTS };
/** Mixer levels a song starts with: everything but the piano, which is yours to play. */
export const DEFAULT_MIX = { vocals: 1, drums: 0.8, bass: 0.9, guitar: 0.9, piano: 0, other: 0.9 };
import { normCuts, cutSamples, toCut, fromCut } from './trim.js';

export const RATE = 32000;
const DECODE_AT_ONCE = 3;

/** Mono 16-bit samples -> a WAV file. */
export function wav(samples, rate = RATE) {
  const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, samples.length * 2, true);
  new Int16Array(buf, 44).set(samples);
  return new Blob([buf], { type: 'audio/wav' });
}

/** Sum parts ({ name: Int16Array }) at levels ({ name: 0..1 }) -> Int16Array. */
export function mixParts(parts, levels) {
  const names = Object.keys(parts).filter((n) => levels[n] > 0);
  const len = Math.max(0, ...names.map((n) => parts[n].length));
  const acc = new Float32Array(len);
  for (let i = 0; i < len; i += CHUNK) mixChunk(parts, names, levels, acc, i, Math.min(len, i + CHUNK));
  return clip(acc);
}

const CHUNK = 1 << 18; // samples mixed per slice (about 8 s of audio), so a re-mix never blocks a frame for long

function mixChunk(parts, names, levels, acc, a, b) {
  for (const n of names) {
    const x = parts[n], g = levels[n], e = Math.min(b, x.length);
    for (let i = a; i < e; i++) acc[i] += x[i] * g;
  }
}

function clip(acc) {
  const out = new Int16Array(acc.length);
  for (let i = 0; i < acc.length; i++) { const s = acc[i]; out[i] = s > 32767 ? 32767 : s < -32768 ? -32768 : s; }
  return out;
}

/** mixParts in slices, yielding to the page between them (the notes keep moving while it mixes). */
export async function mixPartsAsync(parts, levels, cancelled = () => false) {
  const names = Object.keys(parts).filter((n) => levels[n] > 0);
  const len = Math.max(0, ...names.map((n) => parts[n].length));
  const acc = new Float32Array(len);
  for (let i = 0; i < len; i += CHUNK) {
    mixChunk(parts, names, levels, acc, i, Math.min(len, i + CHUNK));
    await new Promise((r) => setTimeout(r, 0));
    if (cancelled()) return null;
  }
  return clip(acc);
}

/**
 * Time-stretch mono samples (Float32Array) by `speed` without changing the pitch (WSOLA): the result is
 * length / speed long. Each output frame is taken from near its nominal input spot, nudged (within `tol`)
 * to where it best continues the previous frame, and overlap-added with a Hann window.
 */
export async function stretch(x, speed, { N = 1024, tol = 256, cancelled = () => false } = {}) {
  if (Math.abs(speed - 1) < 1e-3) return x;
  const Hs = N >> 1, outLen = Math.floor(x.length / speed);
  const y = new Float32Array(outLen + N), win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N); // periodic Hann: halves sum to 1
  const L = Hs, last = x.length - N - 1;
  let pos = 0;
  for (let out = 0, k = 0; out < outLen; out += Hs, k++) {
    const nominal = Math.min(last, Math.round(out * speed));
    let best = Math.max(0, nominal);
    if (out > 0 && nominal > tol && nominal + tol < last) {
      const nat = pos + Hs; // where the previous frame would naturally go on
      let bestC = -Infinity;
      for (let d = -tol; d <= tol; d += 2) {
        const c0 = nominal + d;
        let c = 0;
        for (let i = 0; i < L; i += 4) c += x[nat + i] * x[c0 + i];
        if (c > bestC) { bestC = c; best = c0; }
      }
    }
    if (best < 0 || best > last) break;
    for (let i = 0; i < N; i++) y[out + i] += x[best + i] * win[i];
    pos = best;
    if ((k & 511) === 511) { await new Promise((r) => setTimeout(r, 0)); if (cancelled()) return null; }
  }
  return y.subarray(0, outLen);
}

/** A compressed track (URL) -> mono 16-bit samples at RATE, through Web Audio. */
async function decodeMono(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('backing track HTTP ' + r.status);
  const ab = await r.arrayBuffer();
  const OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const ctx = new OAC(1, 1, RATE);
  const b = await new Promise((ok, bad) => { const p = ctx.decodeAudioData(ab, ok, bad); if (p?.catch) p.catch(bad); });
  const n = b.length, out = new Int16Array(n), chans = [];
  for (let c = 0; c < b.numberOfChannels; c++) chans.push(b.getChannelData(c));
  const k = 32767 / chans.length;
  for (let a = 0; a < n; a += CHUNK) { // in slices, so the notes keep moving while the parts decode
    const e = Math.min(n, a + CHUNK);
    for (let i = a; i < e; i++) {
      let s = 0;
      for (const ch of chans) s += ch[i];
      s *= k;
      out[i] = s > 32767 ? 32767 : s < -32768 ? -32768 : s;
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  return out;
}

export class Backing {
  constructor({ decode = decodeMono, remixDelay = 250 } = {}) {
    this.urls = {};           // track -> object URL or http URL
    this.choice = 'mix';      // 'mix' (the mixer), 'off', or a single mix name
    this.levels = { ...DEFAULT_MIX };  // mixer level of each part, 0..1
    this.muted = {};          // part -> true
    this.master = 0.8;
    this.decode = decode;
    this.remixDelay = remixDelay;
    this.parts = null;        // decoded parts, once ready
    this.src = null;          // what the element plays: a mix (blob URL) or a track's URL
    this.status = '';         // '' | 'decoding' | 'mixing' (for the Mix button)
    // Two elements: `el` plays, and a new mix loads into `spare` while `el` keeps going. Once the spare
    // has buffered, it starts at the same spot and takes over, so a fader move doesn't leave a gap.
    this.el = this.makeElement();
    this.spare = this.makeElement();
    this.pending = null;      // { url, target, since, started } while the spare gets ready
    this.starting = false;    // play() asked, audio not moving yet: hold the notes
    this.startAt = 0;
    this.lastCT = -1; this.lastCTWall = 0;
    this.onchange = () => {};
    this.mixing = null;       // promise of the re-mix in progress
    // Web Audio playback (once the parts are decoded)
    this.mixSamples = null;   // Int16 mix at the current levels, at normal speed
    this.abuf = null;         // { buffer, speed, shift }: what plays (the mix, stretched for `speed` and `shift`)
    this.node = null;         // the playing source: { src, g, startCtx, at (song s), rate (song s per s) }
    this.stretching = null;   // speed being stretched for
    this.stretchTok = 0;
    this.revokeTimers = new Map();
    this.shift = 0;           // semitones the recording moves (another key); needs Web Audio
    this.onshift = () => {};  // the copy in the new key is ready
    this.cuts = [];           // measures cut out of the song (trim.js): the buffer leaves them out, the element skips them
    this.cutsKey = '';
  }

  /** Leave these parts of the recording out ([{ a, b }] in song seconds; trim.js). Song time after a cut is
   *  earlier by its length, like the notes. Until the cut copy is ready the old buffer plays. */
  setCuts(list) {
    const cuts = normCuts(list), key = JSON.stringify(cuts);
    if (key === this.cutsKey) return;
    this.cuts = cuts; this.cutsKey = key;
    if (this.node) this.stopNode(); // its times are the old ones: follow() starts it again in the right spot
    if (!this.mixSamples) return;
    const gen = this.gen, mix = this.mixSamples, speed = this.lastSpeed ?? 1;
    this.rebuild(speed, () => gen !== this.gen || mix !== this.mixSamples || this.cutsKey !== key || (this.lastSpeed ?? 1) !== speed);
  }
  /** Song (trimmed) time <-> where that is in the recording the element plays. */
  toAudio(t) { return this.cuts.length ? fromCut(t, this.cuts) : t; }
  fromAudio(t) { return this.cuts.length ? toCut(t, this.cuts) : t; }

  /** Move the recording by n semitones (the song in another key). Until the moved copy is ready the old one
   *  plays; the <audio> element can't move pitch, so with a shift it stays quiet until the buffer is ready. */
  setShift(n) {
    n = Math.max(-12, Math.min(12, Math.round(+n || 0)));
    if (n === this.shift) return;
    this.shift = n;
    if (!this.mixSamples) return;
    const gen = this.gen, mix = this.mixSamples, speed = this.lastSpeed ?? 1;
    this.rebuild(speed, () => gen !== this.gen || mix !== this.mixSamples || this.shift !== n || (this.lastSpeed ?? 1) !== speed);
  }

  makeElement() {
    const el = new Audio();
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    el.preservesPitch = el.webkitPreservesPitch = el.mozPreservesPitch = true;
    el.addEventListener('error', () => {
      if (el !== this.el && !(this.pending && el === this.spare)) return;
      if (this.pending && el === this.spare) { this.pending = null; return; } // keep playing the old mix
      // a track that can't load (e.g. the server restarted and dropped the job) leaves the list
      const bad = Object.keys(this.urls).find((k) => this.urls[k] === this.src);
      if (!bad) return;
      console.warn('backing track unavailable:', bad);
      delete this.urls[bad];
      this.src = null; this.starting = false;
      this.update(true);
      this.onchange();
    });
    return el;
  }

  get tracks() { return Object.keys(this.urls); }
  /** The song has the separated parts (at least two besides vocals), so the mixer can be offered. */
  get canMix() { return Object.keys(PARTS).filter((p) => p !== 'vocals' && this.urls[p]).length >= 2; }
  /** The mixer's rows: the separated parts, or for songs made before them, the whole recording (else any mix). */
  get rows() {
    if (this.canMix) return Object.keys(PARTS).filter((p) => this.urls[p]);
    const mixes = Object.keys(MIXES).filter((m) => this.urls[m]);
    return mixes.includes('song') ? ['song'] : mixes.slice(0, 1);
  }
  /** The rows that sound now. */
  get playing() {
    if (this.choice === 'mix') return this.rows.filter((p) => !this.muted[p] && (this.levels[p] ?? 1) > 0);
    return this.choice !== 'off' && this.urls[this.choice] ? [this.choice] : [];
  }
  get active() { return this.playing.length > 0 && (!!this.src || !!this.abuf); }
  /** Web Audio plays the mix (the parts are decoded and there is an AudioContext). */
  get buffered() { return !!this.abuf; }

  /** tracks: { name: Blob | http(s) URL | base64 m4a } for any names in TRACKS. Replaces any earlier set. */
  async set(tracks = {}) {
    this.clear();
    const gen = this.gen;
    for (const [name, v] of Object.entries(tracks)) {
      if (!Object.hasOwn(TRACKS, name) || !v) continue;
      if (v instanceof Blob) this.urls[name] = URL.createObjectURL(v);
      else if (/^(https?:|blob:)/.test(v)) this.urls[name] = v;
      else {
        const r = await fetch('data:audio/mp4;base64,' + v);
        if (gen !== this.gen) return;
        const blob = await r.blob();
        if (gen !== this.gen) return;
        this.urls[name] = URL.createObjectURL(blob);
      }
    }
    if (gen !== this.gen) return;
    this.update(true);
    this.onchange();
    if (this.canMix || (this.rows.length && this.hasWebAudio())) return this.prepare();
  }

  hasWebAudio() { return !!(globalThis.AudioContext || globalThis.webkitAudioContext); }

  /** Decode the parts (in the background); until then the whole recording plays, if the song has it. */
  async prepare() {
    const gen = this.gen;
    this.status = 'decoding'; this.onchange();
    const parts = {};
    const todo = (this.canMix ? Object.keys(PARTS) : this.rows).filter((p) => this.urls[p]);
    // a few at a time: each decode runs on its own thread, so the parts are ready about twice as soon,
    // without holding every part's full-size audio in memory at once
    const worker = async () => {
      while (todo.length && gen === this.gen) {
        const p = todo.shift();
        try { parts[p] = await this.decode(this.urls[p]); }
        catch (e) { console.warn('mixer: could not decode ' + p, e); }
      }
    };
    await Promise.allSettled(Array.from({ length: DECODE_AT_ONCE }, worker));
    if (gen !== this.gen) return; // another song came in meanwhile
    if (!Object.keys(parts).length) {
      console.warn('mixer: could not decode the parts, playing the whole recording');
      this.status = ''; this.onchange();
      return;
    }
    this.parts = parts;
    this.status = '';
    await this.update(true);
    this.onchange();
  }

  clear() {
    this.gen = (this.gen || 0) + 1;
    clearTimeout(this.remixTimer);
    for (const [id, url] of this.revokeTimers) { clearTimeout(id); URL.revokeObjectURL(url); }
    this.revokeTimers.clear();
    this.pending = null;
    for (const el of [this.el, this.spare]) { el.pause(); el.removeAttribute('src'); }
    for (const u of Object.values(this.urls)) if (u.startsWith('blob:')) URL.revokeObjectURL(u);
    if (this.mixURL) URL.revokeObjectURL(this.mixURL);
    this.urls = {}; this.parts = null; this.src = null; this.mixURL = null; this.status = '';
    this.starting = false;
    this.stopNode(); this.abuf = null; this.mixSamples = null; this.stretching = null;
    this.onchange();
  }

  /** 'off', a mix name or 'mix'. */
  select(name) {
    this.choice = name;
    this.update(true);
    this.onchange();
  }

  /** Mixer: a part's level (0..1) and mute. Re-mixes a moment later. */
  setLevel(part, v) { this.levels[part] = Math.max(0, Math.min(1, +v)); return this.update(); }
  setMuted(part, m) { this.muted[part] = !!m; return this.update(); }
  /** Only this part sounds (again to undo). */
  solo(part) {
    const others = this.rows.filter((p) => p !== part);
    const soloed = !this.muted[part] && others.every((p) => this.muted[p]);
    for (const p of others) this.muted[p] = !soloed;
    this.muted[part] = false;
    return this.update();
  }
  reset() { this.choice = 'mix'; this.levels = { ...DEFAULT_MIX }; this.muted = {}; return this.update(true); }

  set volume(v) { this.master = Math.max(0, Math.min(1, v)); this.applyGain(); }
  applyGain() {
    if (this.gain) this.gain.gain.value = this.master;
    else for (const el of [this.el, this.spare]) el.volume = this.master;
  }

  /** Pick what the element should play: the mix (re-made after `remixDelay`, or now), a single track, or nothing. */
  update(now = false) {
    clearTimeout(this.remixTimer);
    const on = this.playing;
    let want = null;
    if (on.length && this.choice === 'mix' && (this.canMix || this.parts)) {
      if (this.parts) {
        this.status = 'mixing';
        if (now || !this.remixDelay) return this.remix();
        this.remixTimer = setTimeout(() => { this.remix().then(() => this.onchange()); }, this.remixDelay);
        return Promise.resolve();
      }
      want = this.urls.song || null; // parts still decoding: the whole recording meanwhile
    } else if (on.length) want = this.urls[on[0]];
    this.mixGen = (this.mixGen || 0) + 1; // drop a re-mix in progress
    this.status = this.status === 'mixing' ? '' : this.status;
    if (!on.length) { this.stopNode(); this.abuf = null; this.mixSamples = null; }
    this.swap(want);
    return Promise.resolve();
  }

  remix() {
    const gen = this.mixGen = (this.mixGen || 0) + 1;
    const on = new Set(this.playing);
    const levels = Object.fromEntries(Object.keys(this.parts).map((p) => [p, on.has(p) ? this.levels[p] ?? 1 : 0]));
    const songGen = this.gen;
    const stale = () => gen !== this.mixGen || songGen !== this.gen;
    this.mixing = (async () => {
      const samples = on.size ? await mixPartsAsync(this.parts, levels, stale) : null;
      if (stale()) return;
      if (samples && this.context()) {
        // Web Audio: the element stops, the buffer takes over (cross-faded if already playing)
        this.mixSamples = samples;
        await this.rebuild(this.lastSpeed ?? 1, stale);
        if (stale()) return;
        this.status = '';
        this.swap(null);
        return;
      }
      const old = this.mixURL;
      this.mixURL = samples ? URL.createObjectURL(wav(samples)) : null;
      this.status = '';
      this.swap(this.mixURL, true);
      if (old) {
        const id = setTimeout(() => { this.revokeTimers.delete(id); URL.revokeObjectURL(old); }, 10000);
        id.unref?.();
        this.revokeTimers.set(id, old);
      }
    })();
    return this.mixing;
  }

  /**
   * Point the audio at another source. follow() starts it at the notes' time on the next frame.
   * seamless: if audio is playing, load the new source into the spare element and hand over once it's ready.
   */
  swap(url, seamless = false) {
    if (url === this.src) { this.pending = null; return; }
    this.src = url;
    if (seamless && url && !this.el.paused && !this.starting && this.el.readyState >= 2) {
      this.spare.pause();
      this.spare.src = url;
      this.spare.playbackRate = this.el.playbackRate;
      this.pending = { url, target: null, since: performance.now(), started: false };
      return;
    }
    this.pending = null;
    this.el.pause();
    if (url) this.el.src = url; else this.el.removeAttribute('src');
    this.starting = false;
  }

  /** The spare is ready: it becomes the playing element. */
  promote() {
    const old = this.el;
    this.el = this.spare; this.spare = old;
    old.pause();
    old.removeAttribute('src');
    this.pending = null;
    this.lastCT = -1;
  }

  /** Keep the hand-over going (from follow). Returns true while the old element should keep the clock. */
  handOver(engine) {
    const p = this.pending, sp = this.spare;
    if (!p) return false;
    if (!this.want || performance.now() - p.since > 4000) { // stopped, or the spare is too slow: swap the plain way
      const url = p.url; this.pending = null; this.src = null; this.swap(url); return false;
    }
    if (p.started) return true;
    if (p.target === null) {
      if (sp.readyState < 1) return true;
      // aim a little ahead so the seek and buffering finish before the old element gets there
      p.target = Math.max(0, this.el.currentTime + 0.4 * this.el.playbackRate);
      try { sp.currentTime = p.target; } catch {}
      return true;
    }
    if (sp.seeking || sp.readyState < 3 && performance.now() - p.since < 2500) return true;
    if (this.el.currentTime < p.target - 0.02) return true;
    if (this.el.currentTime > p.target + 0.3) { p.target = null; return true; } // overshot: aim again
    p.started = true;
    sp.playbackRate = this.el.playbackRate;
    const go = sp.play();
    const done = () => { if (this.pending === p && p.started) this.promote(); };
    if (go && go.then) go.then(done, () => { if (this.pending === p) { this.pending = null; this.src = null; this.swap(p.url); } });
    else done();
    return true;
  }

  /** Call from a tap or click: Safari only lets audio start that way the first time. */
  unlock() {
    const ctx = this.context();
    if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {}); // 'interrupted' too (iPad)
    if (this.unlocked || !this.active) return;
    for (const el of [this.el, this.spare]) {
      if (!el.src && el !== this.el) continue;
      const p = el.play();
      if (p) p.then(() => { if (!this.want || el !== this.el) el.pause(); }).catch(() => {});
    }
    this.unlocked = true;
  }

  /** Web Audio for the volume (made on first use, from a tap). */
  context() {
    if (this.ctx !== undefined) return this.ctx;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    try {
      this.ctx = AC ? new AC() : null;
      if (this.ctx) {
        this.gain = this.ctx.createGain();
        this.gain.connect(this.ctx.destination);
        for (const el of [this.el, this.spare]) this.ctx.createMediaElementSource(el).connect(this.gain);
        this.applyGain();
      }
    } catch { this.ctx = null; this.gain = null; }
    return this.ctx;
  }

  /**
   * Where the audio is now. Safari's currentTime moves in small steps, so between steps it's carried forward
   * by the wall clock; that keeps the notes from shuddering when they're pulled toward it.
   */
  audioTime() {
    const now = performance.now(), ct = this.el.currentTime;
    if (ct !== this.lastCT) { this.lastCT = ct; this.lastCTWall = now; return ct; }
    if (this.el.paused) return ct;
    return ct + Math.min(0.25, (now - this.lastCTWall) / 1000) * this.el.playbackRate;
  }

  /**
   * Before engine.tick: the wall-clock seconds the notes should move this frame.
   * dt unchanged when no backing is playing; 0 while the audio is starting; otherwise dt plus
   * a gentle pull toward the audio's position (none within 15 ms, and never more than half a frame).
   */
  clock(engine, dt) {
    if (this.abuf) {
      if (!this.node || !this.playing.length) return dt;
      const err = this.nodeTime() - engine.time;
      if (Math.abs(err) > 0.3) return dt; // a jump: follow() restarts the audio there
      return Math.max(0, err / engine.speed); // locked to the audio clock
    }
    if (!this.active || this.el.paused) return dt;
    if (this.starting) {
      // hold the notes until the audio moves (give up after 1.5 s, e.g. still buffering)
      if (this.el.currentTime > this.startAt + 0.01 || performance.now() - this.startWall > 1500) { this.starting = false; this.lastCT = -1; }
      else return 0;
    }
    const err = this.fromAudio(this.audioTime()) - engine.time;
    if (Math.abs(err) > 0.3) return dt;   // a jump: follow() re-seeks the audio
    if (Math.abs(err) < 0.015) return dt;
    const pull = (err * 0.15) / engine.speed;
    return Math.max(dt * 0.5, Math.min(dt * 1.5, dt + pull));
  }

  /** After engine.tick: start, stop or re-seek the audio to match the notes. */
  follow(engine) {
    if (this.abuf) return this.followBuffer(engine);
    if (!this.active) { if (!this.el.paused) this.el.pause(); this.starting = false; this.pending = null; return; }
    const dur = this.fromAudio(this.el.duration || Infinity);
    this.want = engine.playing && !engine.waiting && engine.time >= 0 && engine.time < dur && !this.shift;
    const rate = Math.max(0.25, Math.min(4, engine.speed));
    if (this.el.playbackRate !== rate) this.el.playbackRate = rate;
    if (this.handOver(engine)) {
      if (Math.abs(this.el.currentTime - this.toAudio(engine.time)) > 0.3) { this.pending = null; const u = this.src; this.src = null; this.swap(u); }
      return;
    }
    if (!this.want) {
      if (!this.el.paused) this.el.pause();
      this.starting = false;
      return;
    }
    if (this.el.readyState === 0) return; // a new mix still loading: start it once it can seek
    const at = this.toAudio(engine.time);
    if (this.el.paused) return this.begin(at);
    if (Math.abs(this.el.currentTime - at) > 0.3) this.begin(at); // loop, seek, drift or a cut
  }

  begin(t) {
    try { this.el.currentTime = t; } catch {}
    this.startAt = t;
    this.startWall = performance.now();
    this.starting = true;
    this.lastCT = -1;
    const p = this.el.play();
    if (p) p.catch((e) => { this.starting = false; if (e.name === 'NotAllowedError') this.unlocked = false; });
  }

  stop() { this.el.pause(); this.spare.pause(); this.pending = null; this.starting = false; this.stopNode(); }

  // ---------- Web Audio playback ----------

  /** Make the buffer that plays at `speed` from the current mix (stretched in the background). */
  async rebuild(speed, stale = () => false) {
    const ctx = this.context();
    if (!ctx || !this.mixSamples) return;
    const src = this.mixSamples, shift = this.shift, cutsKey = this.cutsKey;
    const cut = cutSamples(src, this.cuts, RATE), f = new Float32Array(cut.length);
    for (let i = 0; i < cut.length; i++) f[i] = cut[i] / 32768;
    this.stretching = speed;
    const tok = ++this.stretchTok;
    // another key: stretch by speed / r and play r times as fast (r = the frequency ratio)
    const r = 2 ** (shift / 12);
    const gone = () => stale() || this.mixSamples !== src || this.shift !== shift || this.cutsKey !== cutsKey;
    let y;
    try {
      y = await stretch(f, speed / r, { cancelled: gone });
    } finally {
      if (this.stretchTok === tok && this.stretching === speed) this.stretching = null;
    }
    if (!y || gone()) return;
    const buffer = ctx.createBuffer(1, Math.max(1, y.length), RATE);
    if (buffer.copyToChannel) buffer.copyToChannel(y, 0); else buffer.getChannelData(0).set(y);
    const was = this.node ? this.nodeTime() : null;
    this.abuf = { buffer, speed, shift, r, per: speed / r, cutsKey }; // per: song seconds in one second of buffer
    if (was != null) this.startNode(was); // cross-fade to the new mix at the same spot
    if (shift) this.onshift();
  }

  /** Song time the listener hears now (the output latency taken off). */
  nodeTime() {
    const n = this.node, ctx = this.ctx;
    if (!n || !ctx) return 0;
    // the time of the sample being heard now: getOutputTimestamp carries it forward smoothly between the
    // audio thread's updates (and includes the output latency); otherwise currentTime minus the latency
    let now = ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
    const ts = ctx.getOutputTimestamp?.();
    if (ts && ts.performanceTime > 0 && ctx.state === 'running') {
      const est = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
      if (Math.abs(est - now) < 0.25) now = est;
    }
    return n.at + Math.max(0, now - n.startCtx) * n.rate;
  }

  /** Play the buffer from song time t (a short fade in; the old source fades out). */
  startNode(t) {
    const ctx = this.context(), ab = this.abuf;
    if (!ctx || !ab) return;
    const when = ctx.currentTime + 0.03, fade = 0.02;
    this.stopNode(when, fade);
    const off = Math.max(0, t / ab.per);
    if (off >= ab.buffer.duration) return;
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = ab.buffer;
    // r: up or down to the key; times lastSpeed / speed until the copy stretched for this speed is ready
    const rate = ab.r * (this.lastSpeed ? this.lastSpeed / ab.speed : 1);
    src.playbackRate.value = rate;
    src.connect(g); g.connect(this.gain || ctx.destination);
    g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(1, when + fade);
    src.onended = () => { try { src.disconnect?.(); g.disconnect?.(); } catch {} };
    src.start(when, off);
    this.node = { src, g, startCtx: when, at: Math.max(0, t), rate: ab.per * rate }; // nodeTime() takes the latency off `now`
  }

  stopNode(when, fade = 0.02) {
    const n = this.node;
    if (!n) return;
    this.node = null;
    const cleanup = () => { try { n.src.disconnect?.(); n.g.disconnect?.(); } catch {} };
    n.src.onended = cleanup;
    try {
      const ctx = this.ctx, at = when ?? ctx.currentTime;
      if (at < n.startCtx) {
        // stopped before the scheduled start: keep silent and stop at startCtx so stop() never precedes start()
        n.g.gain.cancelScheduledValues(0);
        n.g.gain.setValueAtTime(0, at);
        n.src.stop(n.startCtx);
      } else {
        n.g.gain.cancelScheduledValues(at);
        n.g.gain.setValueAtTime(n.g.gain.value, at);
        n.g.gain.linearRampToValueAtTime(0, at + fade);
        n.src.stop(at + fade + 0.01);
      }
    } catch { try { n.src.stop(); } catch {} cleanup(); }
  }

  followBuffer(engine) {
    if (!this.el.paused) this.el.pause(); // the element only plays before the buffer is ready
    const dur = this.abuf.buffer.duration * this.abuf.per;
    // a buffer made before the cuts changed has the wrong music at these times: quiet until the new one is ready
    const want = this.playing.length > 0 && engine.playing && !engine.waiting && engine.time >= 0 && engine.time < dur
      && (this.abuf.cutsKey ?? '') === this.cutsKey;
    this.want = want;
    const speed = Math.max(0.25, Math.min(4, engine.speed));
    if (speed !== this.lastSpeed) {
      this.lastSpeed = speed;
      if (Math.abs(this.abuf.speed - speed) > 1e-3 && this.stretching !== speed) {
        const gen = this.gen, mix = this.mixSamples;
        this.rebuild(speed, () => gen !== this.gen || mix !== this.mixSamples || this.lastSpeed !== speed);
      }
      if (this.node && want) { this.startNode(engine.time); return; } // the new rate, from here
    }
    if (!want) { this.stopNode(); return; }
    if (!this.node) { this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed' && this.ctx.resume().catch(() => {}); this.startNode(engine.time); return; }
    if (Math.abs(this.nodeTime() - engine.time) > 0.3) this.startNode(engine.time); // loop, seek or drag
  }
}
