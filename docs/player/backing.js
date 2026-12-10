// Backing tracks: the song's own audio playing in time with the falling notes. midi_maker's
// tracks all start at the same 0 s as its MIDI.
//
// A song can come with mixes (vocals, the band without the piano, the whole recording) and with
// the six separated parts (vocals, drums, bass, guitar, piano, other). The mixer gives each part a
// level and a mute. The parts are decoded once (mono, 32 kHz, 16-bit) and mixed into ONE track at the
// mixer's levels, which plays through a single <audio> element: six elements playing at once
// stuttered on iPad. Moving a fader re-mixes (a moment later) and swaps the track in place.
//
// The <audio> element keeps the pitch when the speed slider slows it down. Its volume goes through
// Web Audio (iPad ignores an element's own volume). The audio clock leads: the note clock is nudged
// toward it every frame, held while the audio is starting up, and the audio is paused while Wait for
// me waits and re-seeked after a loop or a jump.

export const MIXES = { vocals: 'Vocals', band: 'Band (no piano)', song: 'Whole song' };
export const PARTS = { vocals: 'Vocals', drums: 'Drums', bass: 'Bass', guitar: 'Guitar', piano: 'Piano', other: 'Other' };
/** Every track name a song may bring, mixes first (vocals is both). */
export const TRACKS = { ...MIXES, ...PARTS };
/** Mixer levels a song starts with: everything but the piano, which is yours to play. */
export const DEFAULT_MIX = { vocals: 1, drums: 0.8, bass: 0.9, guitar: 0.9, piano: 0, other: 0.9 };
export const RATE = 32000;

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

/** A compressed track (URL) -> mono 16-bit samples at RATE, through Web Audio. */
async function decodeMono(url) {
  const ab = await (await fetch(url)).arrayBuffer();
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
  }

  makeElement() {
    const el = new Audio();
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
  get active() { return !!this.src && this.playing.length > 0; }

  /** tracks: { name: Blob | http(s) URL | base64 m4a } for any names in TRACKS. Replaces any earlier set. */
  async set(tracks = {}) {
    this.clear();
    for (const [name, v] of Object.entries(tracks)) {
      if (!TRACKS[name] || !v) continue;
      if (v instanceof Blob) this.urls[name] = URL.createObjectURL(v);
      else if (/^(https?:|blob:)/.test(v)) this.urls[name] = v;
      else this.urls[name] = URL.createObjectURL(await (await fetch('data:audio/mp4;base64,' + v)).blob());
    }
    this.update(true);
    this.onchange();
    if (this.canMix) return this.prepare();
  }

  /** Decode the parts (in the background); until then the whole recording plays, if the song has it. */
  async prepare() {
    const gen = this.gen;
    this.status = 'decoding'; this.onchange();
    const parts = {};
    try {
      for (const p of Object.keys(PARTS)) {
        if (!this.urls[p]) continue;
        parts[p] = await this.decode(this.urls[p]);
        if (gen !== this.gen) return; // another song came in meanwhile
      }
    } catch (e) {
      console.warn('mixer: could not decode the parts, playing the whole recording', e);
      if (gen === this.gen) { this.status = ''; this.onchange(); }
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
    this.pending = null;
    for (const el of [this.el, this.spare]) { el.pause(); el.removeAttribute('src'); }
    for (const u of Object.values(this.urls)) if (u.startsWith('blob:')) URL.revokeObjectURL(u);
    if (this.mixURL) URL.revokeObjectURL(this.mixURL);
    this.urls = {}; this.parts = null; this.src = null; this.mixURL = null; this.status = '';
    this.starting = false;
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
  reset() { this.levels = { ...DEFAULT_MIX }; this.muted = {}; return this.update(); }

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
    if (on.length && this.choice === 'mix' && this.canMix) {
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
      const old = this.mixURL;
      this.mixURL = samples ? URL.createObjectURL(wav(samples)) : null;
      this.status = '';
      this.swap(this.mixURL, true);
      if (old) setTimeout(() => URL.revokeObjectURL(old), 10000);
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
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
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
    if (!this.active || this.el.paused) return dt;
    if (this.starting) {
      // hold the notes until the audio moves (give up after 1.5 s, e.g. still buffering)
      if (this.el.currentTime > this.startAt + 0.01 || performance.now() - this.startWall > 1500) { this.starting = false; this.lastCT = -1; }
      else return 0;
    }
    const err = this.audioTime() - engine.time;
    if (Math.abs(err) > 0.3) return dt;   // a jump: follow() re-seeks the audio
    if (Math.abs(err) < 0.015) return dt;
    const pull = (err * 0.15) / engine.speed;
    return Math.max(dt * 0.5, Math.min(dt * 1.5, dt + pull));
  }

  /** After engine.tick: start, stop or re-seek the audio to match the notes. */
  follow(engine) {
    if (!this.active) { if (!this.el.paused) this.el.pause(); this.starting = false; this.pending = null; return; }
    const dur = this.el.duration || Infinity;
    this.want = engine.playing && !engine.waiting && engine.time >= 0 && engine.time < dur;
    const rate = Math.max(0.25, Math.min(4, engine.speed));
    if (this.el.playbackRate !== rate) this.el.playbackRate = rate;
    if (this.handOver(engine)) {
      if (Math.abs(this.el.currentTime - engine.time) > 0.3) { this.pending = null; const u = this.src; this.src = null; this.swap(u); }
      return;
    }
    if (!this.want) {
      if (!this.el.paused) this.el.pause();
      this.starting = false;
      return;
    }
    if (this.el.readyState === 0) return; // a new mix still loading: start it once it can seek
    if (this.el.paused) return this.begin(engine.time);
    if (Math.abs(this.el.currentTime - engine.time) > 0.3) this.begin(engine.time); // loop, seek or drift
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

  stop() { this.el.pause(); this.spare.pause(); this.pending = null; this.starting = false; }
}
