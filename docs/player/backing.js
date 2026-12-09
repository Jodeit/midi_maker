// Backing tracks: the song's own audio playing in time with the falling notes. midi_maker's
// tracks all start at the same 0 s as its MIDI.
//
// A song can come with mixes (vocals, the band without the piano, the whole recording) and with
// the six separated parts (vocals, drums, bass, guitar, piano, other). Pick one mix, or 'mix' to
// play the separated parts together through a mixer: a level and a mute for each part.
//
// Each playing track is an <audio> element, which keeps the pitch when the speed slider slows it
// down. Its volume goes through Web Audio (iPad ignores an element's own volume). The first
// playing track leads: the note clock is nudged toward it every frame, held while it is starting
// up, and paused while Wait for me waits and re-seeked after a loop or a jump. The other tracks
// follow the leader at the same rate, re-seeked now and then if they drift.

export const MIXES = { vocals: 'Vocals', band: 'Band (no piano)', song: 'Whole song' };
export const PARTS = { vocals: 'Vocals', drums: 'Drums', bass: 'Bass', guitar: 'Guitar', piano: 'Piano', other: 'Other' };
/** Every track name a song may bring, mixes first (vocals is both). */
export const TRACKS = { ...MIXES, ...PARTS };
/** Mixer levels a song starts with: everything but the piano, which is yours to play. */
export const DEFAULT_MIX = { vocals: 1, drums: 0.8, bass: 0.9, guitar: 0.9, piano: 0, other: 0.9 };

export class Backing {
  constructor() {
    this.urls = {};           // track -> object URL or http URL
    this.choice = 'mix';      // 'mix' (the mixer), 'off', or a single mix name
    this.levels = { ...DEFAULT_MIX };  // mixer level of each part, 0..1
    this.muted = {};          // part -> true
    this.master = 0.8;
    this.voices = {};         // track -> { el, gain }
    this.starting = false;    // play() asked, the leader not moving yet: hold the notes
    this.startAt = 0;
    this.onchange = () => {};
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
  /** The tracks that should sound now, in order (the first one leads). */
  get playing() {
    if (this.choice === 'mix') return this.rows.filter((p) => !this.muted[p] && (this.levels[p] ?? 1) > 0);
    return this.choice !== 'off' && this.urls[this.choice] ? [this.choice] : [];
  }
  get active() { return this.playing.length > 0; }
  get leader() { const n = this.playing[0]; return n ? this.voice(n).el : null; }

  /** tracks: { name: Blob | http(s) URL | base64 m4a } for any names in TRACKS. Replaces any earlier set. */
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
    for (const v of Object.values(this.voices)) { v.el.pause(); v.el.removeAttribute('src'); try { v.node?.disconnect(); } catch {} }
    this.voices = {};
    for (const u of Object.values(this.urls)) if (u.startsWith('blob:')) URL.revokeObjectURL(u);
    this.urls = {};
    this.starting = false;
    this.onchange();
  }

  /** 'off', a mix name or 'mix'. Keeps the choice even if this song lacks the track. */
  select(name) {
    this.choice = name;
    this.pauseAll();
    this.starting = false;
    this.applyGains();
    this.onchange();
  }

  /** Mixer: a part's level (0..1) and mute. */
  setLevel(part, v) { this.levels[part] = Math.max(0, Math.min(1, +v)); this.applyGains(); }
  setMuted(part, m) { this.muted[part] = !!m; this.applyGains(); }
  /** Only this part sounds (again to undo). */
  solo(part) {
    const others = this.rows.filter((p) => p !== part);
    const soloed = !this.muted[part] && others.every((p) => this.muted[p]);
    for (const p of others) this.muted[p] = !soloed;
    this.muted[part] = false;
    this.applyGains();
  }

  set volume(v) { this.master = Math.max(0, Math.min(1, v)); this.applyGains(); }

  gainOf(name) { return this.master * (this.choice === 'mix' ? (this.muted[name] ? 0 : this.levels[name] ?? 1) : 1); }

  applyGains() {
    for (const [name, v] of Object.entries(this.voices)) {
      const g = this.gainOf(name);
      if (v.gain) v.gain.gain.value = g; else v.el.volume = g;
    }
  }

  /** The <audio> element for a track, made on first use and routed through its own gain. */
  voice(name) {
    let v = this.voices[name];
    if (!v) {
      const el = new Audio();
      el.preload = 'auto';
      el.preservesPitch = el.webkitPreservesPitch = el.mozPreservesPitch = true;
      v = this.voices[name] = { el, url: null };
      const ctx = this.context();
      if (ctx) {
        try {
          if (/^https?:/.test(this.urls[name] || '')) el.crossOrigin = 'anonymous'; // the server sends CORS headers
          v.node = ctx.createMediaElementSource(el);
          v.gain = ctx.createGain();
          v.node.connect(v.gain).connect(ctx.destination);
        } catch { v.node = v.gain = null; }
      }
      // a track that can't load (e.g. the server restarted and dropped the job) leaves the list
      el.addEventListener('error', () => {
        if (!v.url || this.urls[name] !== v.url) return;
        console.warn('backing track unavailable:', name);
        delete this.urls[name];
        v.url = null;
        this.starting = false;
        this.onchange();
      });
      this.applyGains();
    }
    const u = this.urls[name];
    if (u && v.url !== u) { v.el.src = u; v.url = u; }
    return v;
  }

  context() {
    if (this.ctx !== undefined) return this.ctx;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    try { this.ctx = AC ? new AC() : null; } catch { this.ctx = null; }
    return this.ctx;
  }

  pauseAll() { for (const v of Object.values(this.voices)) if (!v.el.paused) v.el.pause(); }

  /** Call from a tap or click: Safari only lets audio start that way the first time. */
  unlock() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    if (this.unlocked || !this.active) return;
    for (const name of this.playing) {
      const el = this.voice(name).el;
      const p = el.play();
      if (p) p.then(() => { if (!this.want) el.pause(); }).catch(() => {});
    }
    this.unlocked = true;
  }

  /**
   * Before engine.tick: the wall-clock seconds the notes should move this frame.
   * dt unchanged when no backing is playing; 0 while the audio is starting; otherwise dt plus
   * a small pull toward the leading track's position.
   */
  clock(engine, dt) {
    const el = this.leader;
    if (!el || el.paused) return dt;
    if (this.starting) {
      // hold the notes until the audio moves (give up after 1.5 s, e.g. still buffering)
      if (el.currentTime > this.startAt + 0.01 || performance.now() - this.startWall > 1500) this.starting = false;
      else return 0;
    }
    const err = el.currentTime - engine.time;
    if (Math.abs(err) > 0.3) return dt;   // a jump: follow() re-seeks the audio
    return Math.max(0, dt + (err * 0.2) / engine.speed);
  }

  /** After engine.tick: start, stop or re-seek the audio to match the notes. */
  follow(engine) {
    const on = this.playing;
    for (const [name, v] of Object.entries(this.voices)) if (!on.includes(name) && !v.el.paused) v.el.pause();
    if (!on.length) { this.starting = false; return; }
    const lead = this.voice(on[0]).el;
    const dur = lead.duration || Infinity;
    this.want = engine.playing && !engine.waiting && engine.time >= 0 && engine.time < dur;
    const rate = Math.max(0.25, Math.min(4, engine.speed));
    if (!this.want) {
      for (const n of on) { const el = this.voice(n).el; if (!el.paused) el.pause(); }
      this.starting = false;
      return;
    }
    if (lead.playbackRate !== rate) lead.playbackRate = rate;
    if (lead.paused || Math.abs(lead.currentTime - engine.time) > 0.3) { // start, loop, seek or drift
      this.begin(on, engine.time);
      return;
    }
    if (this.starting) return;
    // The others follow the leader. They run at the same rate and are only checked once a second; one that has drifted
    // more than 80 ms is re-seeked (at most every 2 s). Nudging their playbackRate every frame made iPad stutter.
    const now = performance.now();
    for (const n of on.slice(1)) {
      const v = this.voice(n), el = v.el;
      if (el.paused) { this.start(el, lead.currentTime, rate); v.seekedAt = now; continue; }
      if (el.playbackRate !== rate) el.playbackRate = rate;
      if (now - (v.checkedAt || 0) < 1000) continue;
      v.checkedAt = now;
      const err = el.currentTime - lead.currentTime;
      if (Math.abs(err) > 0.08 && now - (v.seekedAt || 0) > 2000) {
        try { el.currentTime = lead.currentTime + 0.02; } catch {}
        v.seekedAt = now;
      }
    }
  }

  begin(names, t) {
    this.startAt = t;
    this.startWall = performance.now();
    this.starting = true;
    for (const n of names) this.start(this.voice(n).el, t, Math.max(0.25, Math.min(4, +this.voice(names[0]).el.playbackRate || 1)), n === names[0]);
  }

  start(el, t, rate, lead = false) {
    try { el.currentTime = t; } catch {}
    el.playbackRate = rate;
    const p = el.play();
    if (p) p.catch((e) => { if (lead) this.starting = false; if (e.name === 'NotAllowedError') this.unlocked = false; });
  }

  stop() { this.pauseAll(); this.starting = false; }
}
