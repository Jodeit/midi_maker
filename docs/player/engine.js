// Practice engine: song clock, computer-played hands, wait mode, hit/miss judging, loop.
// No DOM here, so it can be tested on its own.

export class Engine {
  constructor(score, { play, click = () => {} }) {
    this.play = play;          // (pitch, durationSec, velocity) -> sound for computer-played notes
    this.click = click;        // (downbeat) -> metronome tick
    this.metronome = false;
    this.countIn = true;       // one bar of clicks before the first note
    this.hands = { R: 'you', L: 'you' }; // 'you' | 'auto' | 'hide'
    this.speed = 1;
    this.wait = true;          // stop at each of your notes until you play it
    this.window = 0.18;        // seconds (wall clock) a press may be early or late
    this.grace = 0.2;          // wait mode: seconds (wall clock) the song keeps going past a note before it stops for it,
                               // so a press that's just a little late doesn't pause (and stutter) the song
    this.early = 0.6;          // wait mode: seconds (wall clock) a key of your next chord may come early
    this.chordTol = 0.05;      // song seconds: notes this close together are one chord (transcribed chords are a bit ragged)
    this.loop = null;          // { a, b } in song seconds
    this.onLoop = null;        // ({ total, hit, miss, wrong }) -> called each time the loop goes round
    this.onEnd = null;         // ({ total, hit, miss, wrong }) -> called when the song plays to its end
    this.wrong = 0;            // keys pressed that weren't in the song, since the last seek or loop
    this.streak = 0;           // your notes played in a row (a miss or a wrong key ends it)
    this.best = 0;             // longest streak since the song was loaded
    this.waitAt = null;        // wait mode: the time of the chord the song is holding for, else null
    this.load(score);
  }
  load(score) {
    this.score = score;
    const b = score.bars || [];
    this.barLen = b.length > 1 ? Math.min(4, Math.max(1, b[1].t - b[0].t)) : 2;
    const first = (score.beats || []).filter((x) => x.t < (b[1]?.t ?? 2) - 1e-6);
    const step = first.length ? this.barLen / first.length : 0.5;
    this.countBeats = first.map((x, i) => ({ t: -this.barLen + i * step, down: i === 0, count: true }));
    this.time = this.start;
    this.playing = false;
    this.waiting = false;
    this.waitAt = null;
    this.streak = 0; this.best = 0;
    this.runFrom = this.time;  // where this run started (the start, or the last seek)
    this.reset();
  }
  get start() { return this.countIn ? -this.barLen : -0.3; }
  reset(from = -Infinity) {
    for (const n of this.score.notes) {
      n.loose = false;
      if (n.t >= from - 1e-6) { n.hit = false; n.miss = false; n.sounded = false; n.off = null; }
    }
    this.next = this.score.notes.findIndex((n) => n.t >= Math.max(from, this.time) - 1e-6);
    if (this.next < 0) this.next = this.score.notes.length;
    this.beats = [...this.countBeats, ...(this.score.beats || [])];
    this.bi = this.beats.findIndex((b) => b.t >= this.time - 1e-6);
    if (this.bi < 0) this.bi = this.beats.length;
  }
  get stats() {
    let hit = 0, miss = 0;
    for (const n of this.score.notes) { if (n.hit) hit++; else if (n.miss) miss++; }
    return { hit, miss, acc: hit + miss ? Math.round((100 * hit) / (hit + miss)) : null };
  }
  mine(n) { return this.hands[n.hand] === 'you'; }
  seek(t) {
    this.time = Math.max(this.start, Math.min(t, this.score.duration));
    this.waiting = false;
    this.waitAt = null;
    this.wrong = 0;
    this.streak = 0;
    this.runFrom = this.time;
    this.reset(this.time);
  }
  /** How the pass through [a, b) went for your notes. */
  pass(a, b) {
    let total = 0, hit = 0, miss = 0;
    for (const n of this.score.notes) {
      if (n.t >= b) break;
      if (n.t < a - 1e-6 || !this.mine(n)) continue;
      total++; if (n.hit) hit++; else miss++;
    }
    return { total, hit, miss, wrong: this.wrong };
  }

  /** Advance by dt wall-clock seconds. */
  tick(dt) {
    if (!this.playing) return;
    const notes = this.score.notes;
    const win = this.window * this.speed;
    let target = this.time + dt * this.speed;

    if (this.wait) {
      // the first chord of yours that is due and not yet played holds the clock, a moment after its time
      const grace = this.grace * this.speed;
      const due = notes.find((n) => this.mine(n) && !n.hit && !n.miss && n.t >= this.time - win - grace && n.t + grace <= target);
      if (due && notes.some((n) => this.mine(n) && !n.hit && Math.abs(n.t - due.t) < this.chordTol && n.t + grace <= target)) {
        target = Math.max(this.time, due.t + grace);
        this.waiting = true;
        this.waitAt = due.t;
      } else { this.waiting = false; this.waitAt = null; }
    }

    // sound computer-played notes the clock passes
    while (this.next < notes.length && notes[this.next].t <= target) {
      const n = notes[this.next++];
      if (this.hands[n.hand] === 'auto' && !n.sounded) { n.sounded = true; this.play(n.p, n.d / this.speed, n.v, n.hand); }
    }
    // without wait mode, your notes that went by unplayed count as misses
    if (!this.wait) for (const n of notes) {
      if (n.t > target - win) break;
      if (this.mine(n) && !n.hit && !n.miss) { n.miss = true; this.streak = 0; }
    }
    // metronome (always during the count-in)
    while (this.bi < this.beats.length && this.beats[this.bi].t <= target) {
      const b = this.beats[this.bi++];
      if (b.t >= this.time - 1e-6 && (this.metronome || (b.count && this.countIn))) this.click(b.down);
    }
    this.time = target;

    if (this.loop && this.time >= this.loop.b) {
      const p = this.pass(this.loop.a, this.loop.b);
      this.seek(this.loop.a); this.time = this.loop.a;
      this.onLoop?.(p);
    }
    else if (this.time >= this.score.duration + 0.5) {
      this.playing = false; this.waiting = false; this.waitAt = null;
      this.onEnd?.(this.pass(this.runFrom, Infinity));
    }
  }

  /**
   * A key went down on the player's keyboard. Returns 'hit' or 'miss'. ago: wall-clock seconds since the key really
   * went down, for presses that arrive late (a piano heard through the mic is recognised about 0.1 s after).
   */
  press(p, ago = 0) {
    const now = this.waiting ? this.time : this.time - Math.max(0, ago) * this.speed; // (a held clock stood still)
    const win = this.window * this.speed + (this.wait ? this.grace * this.speed : 0) + (this.waiting ? 0.05 : 0);
    // Wait for me never gives up on a late note (the song stops for it), so be as easy on an early one:
    // a key of your next chord counts up to `early` seconds (wall clock) before it's due
    let ahead = win;
    if (this.wait) {
      const next = this.score.notes.find((n) => this.mine(n) && !n.hit && !n.miss && n.t >= now - win);
      if (next) ahead = Math.max(win, Math.min(next.t + 0.03 - now, this.early * this.speed));
    }
    let best = null;
    for (const n of this.score.notes) {
      if (n.t > now + ahead) break;
      if (n.p !== p || !this.mine(n) || n.hit || n.miss || n.t < now - win) continue;
      // waiting: the oldest note of that key first (a late press is for the note the song stopped on,
      // not a repeat of it just after); otherwise the nearest
      if (!best || (this.wait ? n.t < best.t : Math.abs(n.t - now) < Math.abs(best.t - now))) best = n;
    }
    if (best) {
      best.hit = true;
      best.off = now - best.t; // how early (<0) or late (>0) you were, in song seconds
      this.lastHit = best;
      this.best = Math.max(this.best, ++this.streak);
      // Wait for me wants whole chords: a key only counts for good once every key of its chord is down together.
      // Until then it's loose, and letting go of it takes it back (release()).
      if (this.wait) {
        const chord = this.chordOf(best);
        if (chord.every((n) => n.hit)) for (const n of chord) n.loose = false;
        else best.loose = true;
      }
      return 'hit';
    }
    if (this.hands.R === 'you' || this.hands.L === 'you') { this.wrong++; this.streak = 0; }
    return 'miss';
  }

  /** Your notes played together with n (n included). */
  chordOf(n) {
    const notes = this.score.notes, out = [];
    let i = notes.indexOf(n);
    while (i > 0 && notes[i - 1].t > n.t - this.chordTol) i--;
    for (; i < notes.length && notes[i].t < n.t + this.chordTol; i++) if (this.mine(notes[i]) && !notes[i].miss) out.push(notes[i]);
    return out;
  }

  /**
   * A key came up. In Wait for me, a key let go before the rest of its chord was down doesn't count any more:
   * the song keeps waiting until the whole chord is held at once. Returns true if it took a note back.
   */
  release(p) {
    if (!this.wait) return false;
    let back = false;
    for (const n of this.score.notes) {
      if (n.p !== p || !n.loose) continue;
      n.hit = false; n.loose = false; n.off = null;
      this.streak = Math.max(0, this.streak - 1);
      back = true;
    }
    return back;
  }
  /** Wait for me: some keys of the chord the song is waiting for are down, but not all of them yet. */
  get partChord() {
    if (!this.waiting) return false;
    return this.score.notes.some((n) => n.loose && Math.abs(n.t - this.waitAt) < this.chordTol);
  }

  /** Notes sounding now (for lighting keys): pitch -> hand. */
  active() {
    const m = new Map();
    for (const n of this.score.notes) {
      if (n.t > this.time) break;
      if (n.t + n.d > this.time && this.hands[n.hand] !== 'hide') m.set(n.p, { hand: n.hand, t: n.t }); // latest onset wins
    }
    return m;
  }
}
