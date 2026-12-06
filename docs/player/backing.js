// Backing track: the song's vocals (or the band without the piano, or the whole recording)
// playing in time with the falling notes. midi_maker's stems start at the same 0 s as its MIDI.
//
// It plays through an <audio> element, which keeps the pitch when the speed slider slows it
// down. The audio clock leads: the note clock is nudged toward it every frame, held while the
// audio is starting up, and the audio is paused while Wait for me waits and re-seeked after a
// loop or a jump.

export const TRACKS = { vocals: 'Vocals', band: 'Band (no piano)', song: 'Whole song' };

export class Backing {
  constructor() {
    this.urls = {};           // track -> object URL or http URL
    this.choice = 'off';
    this.el = new Audio();
    this.el.preload = 'auto';
    this.el.preservesPitch = true;
    this.el.webkitPreservesPitch = true;
    this.el.mozPreservesPitch = true;
    this.starting = false;    // play() asked, audio not moving yet: hold the notes
    this.startAt = 0;
    this.onchange = () => {};
    // a track that can't load (e.g. the server restarted and dropped the job) leaves the list
    this.el.addEventListener('error', () => {
      const bad = Object.keys(this.urls).find((k) => this.urls[k] === this.loaded);
      if (!bad) return;
      console.warn('backing track unavailable:', bad);
      delete this.urls[bad];
      this.loaded = null;
      this.starting = false;
      this.onchange();
    });
  }

  get tracks() { return Object.keys(this.urls); }
  get active() { return this.choice !== 'off' && !!this.urls[this.choice]; }

  /** tracks: { vocals?, band?, song? } each a Blob, an http(s) URL or base64 m4a. Replaces any earlier set. */
  async set(tracks = {}) {
    this.clear();
    for (const [name, v] of Object.entries(tracks)) {
      if (!TRACKS[name] || !v) continue;
      if (v instanceof Blob) this.urls[name] = URL.createObjectURL(v);
      else if (/^(https?:|blob:)/.test(v)) this.urls[name] = v;
      else this.urls[name] = URL.createObjectURL(await (await fetch('data:audio/mp4;base64,' + v)).blob());
    }
    this.onchange();
  }

  clear() {
    this.el.pause();
    for (const u of Object.values(this.urls)) if (u.startsWith('blob:')) URL.revokeObjectURL(u);
    this.urls = {};
    this.el.removeAttribute('src');
    this.loaded = null;
    this.starting = false;
    this.onchange();
  }

  /** 'off' or a track name. Keeps the choice even if this song lacks the track. */
  select(name) {
    this.choice = name;
    this.el.pause();
    this.starting = false;
    this.onchange();
  }

  set volume(v) { this.el.volume = Math.max(0, Math.min(1, v)); }

  /** Call from a tap or click: Safari only lets audio start that way the first time. */
  unlock() {
    if (this.unlocked || !this.active) return;
    this.ensureSrc();
    const p = this.el.play();
    if (p) p.then(() => { if (!this.want) this.el.pause(); }).catch(() => {});
    this.unlocked = true;
  }

  ensureSrc() {
    const u = this.urls[this.choice];
    if (u && this.loaded !== u) { this.el.src = u; this.loaded = u; }
  }

  /**
   * Before engine.tick: the wall-clock seconds the notes should move this frame.
   * dt unchanged when no backing is playing; 0 while the audio is starting; otherwise dt plus
   * a small pull toward the audio's position.
   */
  clock(engine, dt) {
    if (!this.active || this.el.paused) return dt;
    if (this.starting) {
      // hold the notes until the audio moves (give up after 1.5 s, e.g. still buffering)
      if (this.el.currentTime > this.startAt + 0.01 || performance.now() - this.startWall > 1500) this.starting = false;
      else return 0;
    }
    const err = this.el.currentTime - engine.time;
    if (Math.abs(err) > 0.3) return dt;   // a jump: follow() re-seeks the audio
    return Math.max(0, dt + (err * 0.2) / engine.speed);
  }

  /** After engine.tick: start, stop or re-seek the audio to match the notes. */
  follow(engine) {
    if (!this.active) { if (!this.el.paused) this.el.pause(); return; }
    this.ensureSrc();
    const dur = this.el.duration || Infinity;
    this.want = engine.playing && !engine.waiting && engine.time >= 0 && engine.time < dur;
    const rate = Math.max(0.25, Math.min(4, engine.speed));
    if (this.el.playbackRate !== rate) this.el.playbackRate = rate;
    if (!this.want) {
      if (!this.el.paused) this.el.pause();
      this.starting = false;
      return;
    }
    if (this.el.paused) return this.begin(engine.time);
    if (Math.abs(this.el.currentTime - engine.time) > 0.3) this.begin(engine.time); // loop, seek or drift
  }

  begin(t) {
    try { this.el.currentTime = t; } catch {}
    this.startAt = t;
    this.startWall = performance.now();
    this.starting = true;
    const p = this.el.play();
    if (p) p.catch((e) => { this.starting = false; if (e.name === 'NotAllowedError') this.unlocked = false; });
  }

  stop() { this.el.pause(); this.starting = false; }
}
