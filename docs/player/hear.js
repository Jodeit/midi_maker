// Hearing an acoustic piano through a microphone: audio in, key presses out (like a MIDI keyboard's).
// No DOM or Web Audio here, so it can be tested on its own with recorded or synthetic piano sound.
//
// How it works: a short window (about 21 ms) watches for the jump in sound a hammer makes (spectral flux).
// A moment after each jump (about 45 ms, so a long window holds enough of the new sound), a long window's
// spectrum is compared with the one from just before the jump; what got louder is the new notes. Those are
// found one at a time by adding up each key's harmonics (strongest first), taking each one's harmonics away
// before looking for the next, so a C's G and E overtones aren't mistaken for keys of their own.
// Keys the song expects you to play next are easier to hear (expected()), and keys the iPad itself just
// played are ignored (ignore()), so the song coming out of the speaker isn't taken for you playing.

const LO = 21, HI = 108; // A0 .. C8
const hz = (p) => 440 * 2 ** ((p - 69) / 12);

/** In-place radix-2 complex FFT (re, im of length n, a power of two). */
function makeFFT(n) {
  const rev = new Uint32Array(n), bits = Math.log2(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  return (re, im) => {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2, step = n / size;
      for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half;
        const tr = re[b] * cos[k] - im[b] * sin[k], ti = re[b] * sin[k] + im[b] * cos[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  };
}

/** Magnitude spectrum of the n samples of ring buffer `buf` that end just before sample `end`. */
class Spectrum {
  constructor(n) {
    this.n = n; this.fft = makeFFT(n);
    this.win = new Float64Array(n); for (let i = 0; i < n; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    this.re = new Float64Array(n); this.im = new Float64Array(n); this.mag = new Float32Array(n / 2);
  }
  of(ring, end) {
    const { n, re, im, win, mag } = this;
    const buf = ring.buf, L = buf.length;
    for (let i = 0; i < n; i++) { re[i] = buf[((end - n + i) % L + L) % L] * win[i]; im[i] = 0; }
    this.fft(re, im);
    for (let k = 0; k < n / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
    return mag;
  }
}

export class NoteListener {
  /**
   * sr: sample rate. onDown(p, velocity 0..1, info), onUp(p).
   * expected(): Set of keys the song wants next (or null). ignore(p, expected): true for keys the iPad itself just
   * sounded (they come out of its speaker into the mic).
   */
  constructor(sr, { onDown = () => {}, onUp = () => {}, expected = () => null, ignore = () => false, sensitivity = 1 } = {}) {
    Object.assign(this, { sr, onDown, onUp, expected, ignore, sensitivity });
    this.hop = Math.round(sr * 0.0053);           // ~5 ms
    const pow2 = (s) => 2 ** Math.round(Math.log2(s * sr));
    this.short = new Spectrum(pow2(0.023));       // 1024 at 44.1/48 kHz: when
    this.long = new Spectrum(pow2(0.093));        // 4096: which keys
    this.wait = Math.round(sr * 0.08);            // how long after a hammer strike the keys are worked out
    this.ring = { buf: new Float32Array(this.long.n * 4), pos: 0 }; // pos = samples written so far
    this.pending = 0;                             // samples not yet analysed
    this.prevLog = null; this.prevLog2 = null;
    this.flux = [];                               // recent flux values (for the threshold and peak picking)
    this.lastOnset = -1e9;
    this.queue = [];                              // onsets waiting for their long window: { at, from }
    this.held = new Map();                        // p -> { at, ref, peak }
    this.recent = new Map();                      // p -> sample index it was last heard starting
    this.level = 0;                               // input level (RMS, smoothed) for a meter
    this.floor = null;                            // the quiet room's level (RMS): follows quiet moments, rises only slowly
    // bins of each key's harmonics, for the long window
    const n = this.long.n, binHz = sr / n;
    this.binHz = binHz;
    this.harm = []; // p -> [{ h, f, tol, w }]: where each harmonic should be, how far off it may be, its weight
    for (let p = LO; p <= HI; p++) {
      const f0 = hz(p), B = 0.0004 * 2 ** ((p - 60) / 24); // piano strings are a little sharp up the series
      const hs = [];
      for (let h = 1; h <= 20; h++) {
        const f = h * f0 * Math.sqrt(1 + B * h * h);
        if (f > Math.min(sr / 2 - 200, 7000)) break;
        hs.push({ h, f, tol: Math.max(binHz * 0.6, f * 0.017), w: 1 / Math.sqrt(h) }); // +-30 cents
      }
      this.harm[p] = hs;
    }
    this.shortBins = Math.min(this.short.n / 2, Math.ceil(6000 / (sr / this.short.n)));
  }

  /** Feed microphone samples (any length). Calls onDown/onUp as keys are heard. */
  push(samples) {
    const { buf } = this.ring, L = buf.length;
    let e = 0;
    for (let i = 0; i < samples.length; i++) { const s = samples[i]; buf[(this.ring.pos + i) % L] = s; e += s * s; }
    this.ring.pos += samples.length;
    const rms = Math.sqrt(e / Math.max(1, samples.length));
    this.level = Math.max(rms, this.level * 0.95);
    this.pending += samples.length;
    while (this.pending >= this.hop) { this.pending -= this.hop; this.step(this.ring.pos - this.pending); }
  }

  /** One hop ending at sample `at`. */
  step(at) {
    if (at < this.long.n) return;
    // ---- hammer strikes: rise in the short window's log spectrum
    const mag = this.short.of(this.ring, at), K = this.shortBins;
    const lg = new Float32Array(K);
    let energy = 0, sum = 0;
    for (let k = 1; k < K; k++) { energy += mag[k] * mag[k]; sum += mag[k]; }
    // the room's own level, followed down quickly and up slowly: rises are measured above it, so a quiet
    // mic (or a far-away piano) is heard as well as a loud one
    const mean = sum / K;
    this.floorMag = this.floorMag == null ? mean : mean < this.floorMag ? this.floorMag * 0.8 + mean * 0.2 : this.floorMag * 0.99995 + mean * 0.00005;
    const eps = this.floorMag * 4 + 1e-9;
    for (let k = 1; k < K; k++) lg[k] = Math.log(mag[k] + eps);
    let flux = 0;
    if (this.prevLog2) for (let k = 1; k < K; k++) {
      const before = Math.max(this.prevLog[k], this.prevLog2[k], k > 1 ? this.prevLog[k - 1] : 0, k + 1 < K ? this.prevLog[k + 1] : 0);
      const d = lg[k] - before;
      if (d > 0) flux += d;
    }
    this.prevLog2 = this.prevLog; this.prevLog = lg;
    let e2 = 0; const buf = this.ring.buf, L = buf.length;
    for (let i = at - this.hop; i < at; i++) { const x = buf[(i % L + L) % L]; e2 += x * x; }
    const rms = Math.sqrt(e2 / this.hop) + 1e-7;
    this.floor = this.floor == null ? rms : rms < this.floor ? this.floor * 0.7 + rms * 0.3 : this.floor * 0.99998 + rms * 0.00002;
    const F = this.flux;
    F.push(flux); if (F.length > 120) F.shift();
    if (F.length >= 3) {
      const [a, b, c] = F.slice(-3); // b is a peak when it beats its neighbours and the recent norm
      const sorted = [...F].sort((x, y) => x - y), med = sorted[Math.floor(sorted.length / 2)];
      const thr = Math.max(med * 2, 2.2) / this.sensitivity;
      if (b > thr && b >= a && b >= c && at - this.lastOnset > this.sr * 0.035) {
        this.lastOnset = at - this.hop;
        this.queue.push({ at: this.lastOnset + this.wait, from: this.lastOnset - this.short.n, onset: this.lastOnset, strength: b / thr });
      }
    }
    // ---- which keys: once an onset's long window is full
    while (this.queue.length && this.queue[0].at <= at) this.keys(this.queue.shift());
    // ---- key releases: every ~20 ms, see whether held keys have faded
    if (this.held.size && (at / this.hop) % 4 < 1) this.fade(at);
  }

  /** Peaks of spectrum S: [{ f (Hz), a (height) }], strongest first, those above `min`. */
  peaks(S, min) {
    const out = [], bz = this.binHz;
    for (let k = 2; k < S.length - 1; k++) {
      const y = S[k];
      if (y <= min || y < S[k - 1] || y < S[k + 1]) continue;
      const d = (S[k - 1] - S[k + 1]) / (2 * (S[k - 1] - 2 * y + S[k + 1]) || 1); // parabolic: where the peak really is
      out.push({ f: (k + Math.max(-0.5, Math.min(0.5, d))) * bz, a: y });
    }
    return out.sort((x, y) => y.a - x.a);
  }

  /** For each harmonic of key p, the biggest peak near it (index into pk, or -1). */
  match(pk, p) {
    return this.harm[p].map(({ f, tol }) => {
      let best = -1;
      for (let i = 0; i < pk.length; i++) if (pk[i].a > 0 && Math.abs(pk[i].f - f) <= tol && (best < 0 || pk[i].a > pk[best].a)) best = i;
      return best;
    });
  }

  /**
   * How much the peaks look like key p: its harmonics' peaks added up, times how many of its first harmonics are
   * really there (a ghost an octave or a twelfth below a real note has only every second or third), and less
   * when its fundamental is missing.
   */
  score(pk, p) {
    const hs = this.harm[p], idx = this.match(pk, p), m = Math.min(8, hs.length);
    let s = 0, max = 0;
    const amp = idx.map((i) => (i < 0 ? 0 : pk[i].a));
    amp.forEach((v, i) => { s += hs[i].w * v; if (i < m && v > max) max = v; });
    if (max <= 0) return { s: 0, idx };
    let have = 0; for (let i = 0; i < m; i++) if (amp[i] > 0.05 * max) have++;
    s *= (have / m) ** 2;
    // a low note is quiet between its harmonics; a hammer's thud or room noise isn't (only for low keys, whose
    // harmonics are close together: higher up, the gaps hold the other notes of a chord)
    if (p < 55) {
      let on = 0, off = 0;
      for (let i = 0; i < m; i++) {
        const f = hs[i].f, g = (i + 1 < hs.length ? hs[i + 1].f : f + hs[0].f) - f;
        let mid = 0;
        for (const q of pk) if (q.f > f + 0.3 * g && q.f < f + 0.7 * g && q.a > mid) mid = q.a;
        on += amp[i]; off += mid;
      }
      s *= (on / (on + off + 1e-12)) ** 2;
    }
    if (p >= 45 && amp[0] < 0.1 * max) s *= 0.3;
    // the octave-below ghost: its odd harmonics are missing (they'd be between the real note's)
    if (m >= 6) {
      let odd = 0, even = 0;
      for (let i = 0; i < m; i++) if (i % 2 === 0) odd += amp[i]; else even += amp[i];
      const r = odd / (even + 1e-12);
      if (r < 0.5) s *= (r / 0.5) ** 2;
    }
    return { s, idx };
  }

  keys({ at, from, strength, onset }) {
    const n = this.long.n;
    const after = this.long.of(this.ring, at).slice();
    const before = this.long.of(this.ring, from).slice();
    // which keys are sounding now (the long window after the strike), strongest first; then keep the ones
    // that just got louder. (Working on "after minus before" instead goes wrong when a key that still rings
    // is struck again: the two waves partly cancel and the difference has a hole where the note is.)
    let top = 0;
    for (let k = 1; k < n / 2; k++) if (after[k] > top) top = after[k];
    const noise = this.floor * Math.sqrt(0.375 * n) * 3; // a peak a few times the room's hiss (Hann window)
    if (top < noise / this.sensitivity) return;
    const pk = this.peaks(after, Math.max(top * 0.005, noise));
    if (!pk.length) return;
    const pk0 = pk.map((q) => q.a); // heights before any are taken away
    const exp = this.expected() || new Set();
    const found = [];
    let first = 0;
    for (let round = 0; round < 8; round++) {
      let best = -1, bs = 0, bidx = null;
      // candidates: keys with one of their first three harmonics on one of the strongest peaks
      const cand = new Set(exp);
      for (const q of pk.slice(0, 16)) if (q.a > 0) for (let h = 1; h <= 3; h++) {
        const p = Math.round(69 + 12 * Math.log2(q.f / h / 440));
        if (p >= LO && p <= HI) { cand.add(p); cand.add(p - 1); cand.add(p + 1); }
      }
      for (const p of cand) {
        if (p < LO || p > HI || found.includes(p)) continue;
        let { s, idx } = this.score(pk, p);
        if (exp.has(p)) s *= 1.6;
        if (s > bs) { bs = s; best = p; bidx = idx; }
      }
      if (best < 0) break;
      const need = round === 0 ? 0 : first * (exp.has(best) ? 0.06 : 0.25);
      const tallest = Math.max(...bidx.map((i) => (i < 0 ? 0 : pk0[i])));
      if (bs < need || tallest < noise / this.sensitivity) break;
      if (tallest < top * (exp.has(best) ? 0.03 : 0.06)) break; // only crumbs left
      if (!round) first = bs;
      found.push(best);
      // take this key's harmonics away, down to the level of its neighbouring harmonics, so a harmonic it
      // shares with another key keeps that key's part
      const amp = bidx.map((i) => (i < 0 ? 0 : pk[i].a));
      bidx.forEach((i, h) => {
        if (i < 0) return;
        const nb = [amp[h - 1], amp[h + 1]].filter((x) => x);
        const cut = nb.length ? Math.min(amp[h], 1.3 * Math.max(...nb)) : amp[h];
        pk[i] = { f: pk[i].f, a: Math.max(0, pk[i].a - cut) };
      });
    }
    const lowest = exp.size ? Math.min(...exp) : null;
    for (const p of found) {
      const isExp = exp.has(p);
      if (this.ignore(p, isExp)) continue;
      // practising: a stray low note well under everything the song wants is most likely a hammer's thud
      if (!isExp && lowest != null && p < lowest - 12) continue;
      // struck just now? its first harmonics got clearly louder
      const rise = this.level1(after, p) / (this.level1(before, p) + noise);
      if (rise < (isExp ? 1.18 : 1.6)) continue;
      const last = this.recent.get(p);
      if (last != null && at - last < this.sr * 0.09) continue; // the same strike seen twice
      this.recent.set(p, at);
      if (this.held.has(p)) this.onUp(p);
      this.held.set(p, { at, peak: this.level1(after, p) });
      const vel = Math.max(0.15, Math.min(1, 0.35 + 0.15 * Math.log2(Math.max(0.25, strength))));
      // ago: how long since the key went down (the strike was in the middle of the short window)
      this.onDown(p, vel, { at, expected: isExp, ago: (this.ring.pos - (onset - this.short.n / 2)) / this.sr });
    }
  }

  /** Loudness of key p's first harmonics in spectrum S (to see it fade). */
  level1(S, p) {
    let s = 0;
    for (const { f, tol } of this.harm[p].slice(0, 4)) {
      const lo = Math.max(1, Math.floor((f - tol) / this.binHz)), hi = Math.min(S.length - 1, Math.ceil((f + tol) / this.binHz));
      let m = 0; for (let k = lo; k <= hi; k++) if (S[k] > m) m = S[k];
      s += m * m;
    }
    return Math.sqrt(s);
  }

  fade(at) {
    const S = this.long.of(this.ring, at);
    for (const [p, h] of this.held) {
      const s = this.level1(S, p);
      if (s > h.peak) h.peak = s;
      if (s < h.peak * 0.12 || at - h.at > this.sr * 4) { this.held.delete(p); this.onUp(p); }
    }
  }

  /** Let go of everything (mic turned off). */
  reset() {
    for (const p of this.held.keys()) this.onUp(p);
    this.held.clear(); this.recent.clear();
    this.queue = []; this.flux = []; this.prevLog = this.prevLog2 = null;
    this.lastOnset = -1e9; this.level = 0; this.floor = null; this.floorMag = null;
  }
}
