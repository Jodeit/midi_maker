// Hearing an acoustic piano through a microphone: audio in, key presses out (like a MIDI keyboard's).
// No DOM or Web Audio here, so it can be tested on its own with recorded or synthetic piano sound.
//
// How it works:
//  1. A short window (~21 ms) watches for the sudden jump in sound a piano hammer makes (log-spectral flux).
//  2. ~80 ms after each jump, a zero-padded long window (4096 samples in an 8192-point FFT -> ~5.9 Hz bins)
//     identifies candidate keys by summing their harmonics, subtracting each found key's harmonic peaks cleanly.
//  3. To prevent false positives from room noise, knocks, claps, speech, and metronome clicks, every onset and
//     candidate key must pass physical piano-string checks:
//       - Minimum physical energy & tail persistence (rejects quiet-room hiss, knocks, claps, short clicks)
//       - Spectral tonality & local harmonic shoulder SNR across ALL pitches (rejects broadband noise/rustles)
//       - Two-frame pitch stability between early (+44 ms) and late (+80 ms) windows (rejects gliding speech!)
//       - Tuning consistency across harmonics & harmonic-ghost veto (accepts ±25 cent flat uprights while rejecting
//         octave/12th/subharmonic/bass-smudge ghosts).

import { BloodNoteListener, bloodCoreLoaded, bloodCoreReady } from './blood-core.js';

export { bloodCoreReady, bloodCoreLoaded };

const LO = 21, HI = 108; // A0 .. C8
const hz = (p) => 440 * 2 ** ((p - 69) / 12);
const centsDiff = (f1, f2) => (f1 > 0 && f2 > 0 ? 1200 * Math.log2(f1 / f2) : 999);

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

/** Magnitude spectrum of `winN` Hann-windowed samples ending just before `end`, zero-padded to `fftN`. */
class Spectrum {
  constructor(winN, fftN = winN) {
    this.n = winN; this.fftN = fftN; this.fft = makeFFT(fftN);
    this.win = new Float64Array(winN);
    for (let i = 0; i < winN; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / winN);
    this.re = new Float64Array(fftN); this.im = new Float64Array(fftN); this.mag = new Float32Array(fftN / 2);
  }
  of(ring, end) {
    const { n, fftN, re, im, win, mag } = this;
    const buf = ring.buf, L = buf.length;
    for (let i = 0; i < n; i++) { re[i] = buf[((end - n + i) % L + L) % L] * win[i]; im[i] = 0; }
    for (let i = n; i < fftN; i++) { re[i] = 0; im[i] = 0; }
    this.fft(re, im);
    for (let k = 0; k < fftN / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
    return mag;
  }
}

export class NoteListener {
  /**
   * sr: sample rate. onDown(p, velocity 0..1, info), onUp(p).
   * expected(): Set of keys the song wants next (or null). ignore(p, expected, rise): true for keys the iPad itself
   * just sounded (they come out of its speaker into the mic).
   */
  constructor(sr, opts = {}) {
    const { onDown = () => {}, onUp = () => {}, expected = () => null, ignore = () => false, sensitivity = 1, engine = 'auto' } = opts;
    if (engine !== 'js' && bloodCoreLoaded()) {
      return new BloodNoteListener(sr, { onDown, onUp, expected, ignore: opts.ignore || null, sensitivity });
    }
    Object.assign(this, { sr, onDown, onUp, expected, ignore, sensitivity });
    this.hop = Math.round(sr * 0.0053);                  // ~5.3 ms
    const pow2 = (s) => 2 ** Math.round(Math.log2(s * sr));
    this.short = new Spectrum(pow2(0.023));              // 1024 at 44.1/48 kHz (~21 ms): onset flux
    const longWin = pow2(0.093);                         // 4096 (~85 ms)
    this.long = new Spectrum(longWin, longWin * 2);      // zero-padded to 8192 -> ~5.86 Hz bins, 0 extra latency
    const stabWin = pow2(0.045);                         // 2048 (~43 ms)
    this.stab = new Spectrum(stabWin, stabWin * 2);      // zero-padded to 4096 -> ~11.7 Hz bins for early/late stability
    this.wait = Math.round(sr * 0.082);                  // ~82 ms after onset
    this.ring = { buf: new Float32Array(longWin * 4), pos: 0 };
    this.pending = 0;
    this.prevLog = null; this.prevLog2 = null;
    this.flux = [];
    this.lastOnset = -1e9;
    this.queue = [];
    this.held = new Map();
    this.recent = new Map();
    this.level = 0;
    this.floor = null;
    this.floorMag = null;

    const binHz = sr / this.long.fftN;
    this.binHz = binHz;
    this.stabBinHz = sr / this.stab.fftN;
    this.harm = []; // p -> [{ h, f, tol, w }]
    for (let p = LO; p <= HI; p++) {
      const f0 = hz(p), B = 0.00025 * 2 ** ((p - 60) / 24);
      const hs = [];
      for (let h = 1; h <= 16; h++) {
        const f = h * f0 * Math.sqrt(1 + B * h * h);
        if (f > Math.min(sr / 2 - 200, 6800)) break;
        // ±34 cents tolerance so acoustic uprights tuned ~20–25 cents flat still lock cleanly
        hs.push({ h, f, tol: Math.max(binHz * 1.15, f * 0.020), w: 1 / Math.sqrt(h) });
      }
      this.harm[p] = hs;
    }
    this.shortBins = Math.min(this.short.fftN / 2, Math.ceil(6000 / (sr / this.short.fftN)));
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

  /** RMS over samples [a, b) in the ring buffer. */
  rmsRange(a, b) {
    const buf = this.ring.buf, L = buf.length, n = Math.max(1, b - a);
    let e = 0;
    for (let i = a; i < b; i++) { const x = buf[((i % L) + L) % L]; e += x * x; }
    return Math.sqrt(e / n);
  }

  /** One hop ending at sample `at`. */
  step(at) {
    if (at < this.long.n) return;
    // ---- hammer strikes: rise in the short window's log spectrum
    const mag = this.short.of(this.ring, at), K = this.shortBins;
    const lg = new Float32Array(K);
    let sum = 0;
    for (let k = 1; k < K; k++) sum += mag[k];
    const mean = sum / K;
    this.floorMag = this.floorMag == null ? mean : mean < this.floorMag ? this.floorMag * 0.8 + mean * 0.2 : this.floorMag * 0.99995 + mean * 0.00005;
    // Tiny digital-silence floor so quiet iPad mics (-24 dB, AGC off) still trigger onsets cleanly
    const minMag = 0.00004 * Math.sqrt(this.short.n) / this.sensitivity;
    const eps = Math.max(this.floorMag * 4.2, minMag) + 1e-9;
    for (let k = 1; k < K; k++) lg[k] = Math.log(mag[k] + eps);
    let flux = 0;
    if (this.prevLog2) for (let k = 1; k < K; k++) {
      const before = Math.max(this.prevLog[k], this.prevLog2[k], k > 1 ? this.prevLog[k - 1] : 0, k + 1 < K ? this.prevLog[k + 1] : 0);
      const d = lg[k] - before;
      if (d > 0) flux += d;
    }
    this.prevLog2 = this.prevLog; this.prevLog = lg;
    const rms = this.rmsRange(at - this.hop, at) + 1e-7;
    this.floor = this.floor == null ? rms : rms < this.floor ? this.floor * 0.7 + rms * 0.3 : this.floor * 0.99998 + rms * 0.00002;
    const F = this.flux;
    F.push(flux); if (F.length > 120) F.shift();
    if (F.length >= 3) {
      const [a, b, c] = F.slice(-3);
      const sorted = [...F].sort((x, y) => x - y), med = sorted[Math.floor(sorted.length / 2)];
      const thr = Math.max(med * 2.1, 2.2) / this.sensitivity;
      if (b > thr && b >= a && b >= c && at - this.lastOnset > this.sr * 0.035) {
        this.lastOnset = at - this.hop;
        this.queue.push({ at: this.lastOnset + this.wait, from: this.lastOnset - this.short.n, onset: this.lastOnset, strength: b / thr });
      }
    }
    while (this.queue.length && this.queue[0].at <= at) this.keys(this.queue.shift());
    if (this.held.size && (at / this.hop) % 4 < 1) this.fade(at);
  }

  /** Peaks of spectrum S: [{ f (Hz), a (height), k (bin) }], strongest first, those above `min`. */
  peaks(S, min) {
    const out = [], bz = this.binHz;
    for (let k = 2; k < S.length - 1; k++) {
      const y = S[k];
      if (y <= min || y < S[k - 1] || y < S[k + 1]) continue;
      const d = (S[k - 1] - S[k + 1]) / (2 * (S[k - 1] - 2 * y + S[k + 1]) || 1);
      out.push({ f: (k + Math.max(-0.5, Math.min(0.5, d))) * bz, a: y, k });
    }
    return out.sort((x, y) => y.a - x.a);
  }

  /** Strongest parabolic peak frequency and amplitude in spectrum S within [f - tol, f + tol]. */
  peakNear(S, binHz, f, tol) {
    const lo = Math.max(2, Math.floor((f - tol) / binHz));
    const hi = Math.min(S.length - 2, Math.ceil((f + tol) / binHz));
    let bk = -1, ba = 0;
    for (let k = lo; k <= hi; k++) {
      if (S[k] > ba) { ba = S[k]; bk = k; }
    }
    if (bk < 0 || ba <= 0) return { f: 0, a: 0, k: -1 };
    const y0 = S[bk - 1], y1 = S[bk], y2 = S[bk + 1];
    const d = (y1 >= y0 && y1 >= y2) ? (y0 - y2) / (2 * (y0 - 2 * y1 + y2) || 1) : 0;
    return { f: (bk + Math.max(-0.5, Math.min(0.5, d))) * binHz, a: ba, k: bk };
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
   * Local harmonic-to-shoulder SNR for candidate key p in spectrum S.
   * For each matched harmonic peak at bin k, compares peak height against min(leftShoulder, rightShoulder)
   * right outside the Hann mainlobe (±3..±5 bins in the 2x zero-padded FFT). Taking min(L, R) protects dense
   * chords (another chord tone can sit on one side) while rejecting broadband noise, knocks, claps, and speech hiss.
   */
  harmonicSNR(S, pk, idx, p) {
    const hs = this.harm[p], lim = Math.min(6, hs.length);
    let sig = 0, bg = 0, sharpSig = 0, sharpRim = 0;
    for (let h = 0; h < lim; h++) {
      const i = idx[h];
      if (i < 0) continue;
      const k = pk[i].k, a = S[k];
      if (a <= 0 || k < 6 || k >= S.length - 6) continue;
      const w = hs[h].w;
      let lSum = 0, rSum = 0;
      for (let d = 3; d <= 5; d++) { lSum += S[k - d]; rSum += S[k + d]; }
      sig += w * a;
      bg += w * (Math.min(lSum, rSum) / 3);
      // Peak narrowness (min of ±2 bins protects adjacent chord tones while rejecting smeared speech/noise)
      sharpSig += w * a;
      sharpRim += w * Math.min(S[k - 2], S[k + 2]);
    }
    return {
      snr: bg > 0 ? sig / bg : sig > 0 ? 99 : 0,
      sharp: sharpRim > 0 ? sharpSig / sharpRim : 0,
    };
  }

  /**
   * Two-frame pitch stability check between early (~onset+43 ms) and late (~onset+82 ms) windows:
   *  - A struck piano string rings steadily at a fixed pitch (even inside a dense chord, at least one strong
   *    harmonic is un-beaten and drifts <= ~14 cents).
   *  - In a human-rolled chord, a finger landing 25–45 ms after the onset starts is absent in `earlyS` and enters
   *    in `lateS` (`lLvl > eLvl * 1.7`): we verify stability between `midS` and `lateS` instead of comparing
   *    against pre-arrival noise!
   *  - Knocks/claps/metronome clicks die before the late window; human speech glides ALL harmonics together.
   */
  isSteadyString(earlyS, midS, lateS, p, snr = 0) {
    const hs = this.harm[p].slice(0, 6), bz = this.stabBinHz;
    let ePow = 0, lPow = 0;
    const pairs = [];
    for (const h of hs) {
      const tol = Math.max(bz * 1.15, h.f * 0.024);
      const ep = this.peakNear(earlyS, bz, h.f, tol);
      const lp = this.peakNear(lateS, bz, h.f, tol);
      ePow += ep.a * ep.a;
      lPow += lp.a * lp.a;
      const prod = Math.min(ep.a, lp.a);
      if (prod > 0) pairs.push({ f: h.f, prod, drift: Math.abs(centsDiff(ep.f, lp.f)) });
    }
    const eLvl = Math.sqrt(ePow), lLvl = Math.sqrt(lPow);
    if (lLvl <= 0 || (eLvl > 0 && lLvl < eLvl * 0.24)) return false; // decayed too fast (knock/clap/click)
    // Late-arriving note inside a human-rolled chord (entered after earlyS): compare midS vs lateS instead
    if (lLvl > eLvl * 1.7 && midS) {
      const mPairs = [];
      for (const h of hs) {
        const tol = Math.max(bz * 1.15, h.f * 0.024);
        const mp = this.peakNear(midS, bz, h.f, tol);
        const lp = this.peakNear(lateS, bz, h.f, tol);
        const prod = Math.min(mp.a, lp.a);
        if (prod > 0) mPairs.push({ f: h.f, prod, drift: Math.abs(centsDiff(mp.f, lp.f)) });
      }
      if (!mPairs.length) return snr >= 10;
      const hiM = mPairs.filter((x) => x.f >= 320);
      const poolM = (hiM.length ? hiM : mPairs).sort((a, b) => b.prod - a.prod);
      const maxM = poolM[0].prod;
      const strongM = poolM.filter((x) => x.prod >= maxM * 0.25).slice(0, 3);
      return Math.min(...strongM.map((x) => x.drift)) <= (p >= 84 ? 10 : 16);
    }
    if (!pairs.length) return false;
    const hiPairs = pairs.filter((x) => x.f >= 320);
    const pool = (hiPairs.length ? hiPairs : pairs).sort((a, b) => b.prod - a.prod);
    const maxProd = pool[0].prod;
    const strong = pool.filter((x) => x.prod >= maxProd * 0.25).slice(0, 3);
    const minDrift = Math.min(...strong.map((x) => x.drift));
    const maxDrift = p >= 84 ? 10 : 15;
    if (minDrift > maxDrift) return false;
    return true;
  }

  /** How much the peaks look like key p: harmonic comb score with octave/subharmonic & tuning-consistency checks. */
  score(pk, p) {
    const hs = this.harm[p], idx = this.match(pk, p), m = Math.min(8, hs.length);
    let s = 0, max = 0;
    const amp = idx.map((i) => (i < 0 ? 0 : pk[i].a));
    amp.forEach((v, i) => { s += hs[i].w * v; if (i < m && v > max) max = v; });
    if (max <= 0) return { s: 0, idx, amp };
    let have = 0; for (let i = 0; i < m; i++) if (amp[i] > 0.06 * max) have++;
    s *= (have / m) ** 2;
    // Extreme-bass notes (< C2): guard against rumble filling the tiny gaps between harmonics
    if (p < 36) {
      let on = 0, off = 0;
      for (let i = 0; i < m; i++) {
        const f = hs[i].f, g = (i + 1 < hs.length ? hs[i + 1].f : f + hs[0].f) - f;
        let mid = 0;
        for (const q of pk) if (q.f > f + 0.3 * g && q.f < f + 0.7 * g && q.a > mid) mid = q.a;
        on += amp[i]; off += mid;
      }
      s *= on / (on + off + 1e-12);
    }
    // Missing fundamental penalty (also catches extreme-bass subharmonic ghosts < 45 that lack h1+h2!)
    if (p >= 45 && amp[0] < 0.1 * max) s *= 0.25;
    if (p < 45 && Math.max(amp[0], amp[1] || 0) < 0.12 * max) s *= 0.2;
    // Octave-below ghost: its odd harmonics are missing (they fall between the real note's harmonics)
    if (m >= 6) {
      let odd = 0, even = 0;
      for (let i = 0; i < m; i++) if (i % 2 === 0) odd += amp[i]; else even += amp[i];
      const r = odd / (even + 1e-12);
      if (r < 0.55) s *= (r / 0.55) ** 2;
    }
    // Tuning consistency across the strongest matched harmonics: a real string (even 20 cents flat) has coherent
    // cents offsets across h1..h4, whereas random noise peaks scatter across the tolerance window
    const offsets = [];
    for (let i = 0; i < Math.min(5, hs.length); i++) {
      if (idx[i] >= 0 && amp[i] > 0.15 * max) offsets.push(centsDiff(pk[idx[i]].f, hs[i].f));
    }
    if (offsets.length >= 2) {
      offsets.sort((a, b) => a - b);
      const spread = offsets[offsets.length - 1] - offsets[0];
      if (spread > 34) s *= Math.max(0.15, (34 / spread) ** 2);
    }
    return { s, idx, amp };
  }

  keys({ at, from, strength, onset, followUp = false }) {
    // 1. Gain-invariant energy & transient-decay gate:
    //    - Uses a tiny digital floor (0.00045) + relative room floor (1.8x) so quiet iPad mics (-24 dB, AGC off)
    //      work as well as close mics, while still ignoring quiet room hiss.
    //    - Rejects percussive impacts that already died out (tailRms < 0.26x earlyRms: knocks, claps, short clicks).
    //    - Note: do NOT reject tailRms > 1.28 * earlyRms globally — human-rolled chords naturally build up over
    //      20–80 ms! Slow-swelling vocal syllables are instead filtered below after inspecting the detected notes.
    const mid = Math.round((onset + at) / 2);
    const earlyRms = this.rmsRange(onset, mid);
    const tailRms = this.rmsRange(mid, at);
    const minTail = Math.max(this.floor * 1.8, 0.00045) / this.sensitivity;
    if (tailRms < minTail) return;
    if (!followUp && earlyRms > 0 && tailRms < earlyRms * 0.26) return;
    const swellRatio = earlyRms > 0 ? tailRms / earlyRms : 1;

    const after = this.long.of(this.ring, at).slice();
    const before = this.long.of(this.ring, from).slice();
    const halfN = after.length;
    let top = 0;
    for (let k = 2; k < halfN; k++) if (after[k] > top) top = after[k];
    const noise = Math.max(this.floor, 0.00025) * Math.sqrt(0.375 * this.long.n) * 3.0;
    if (top < noise / this.sensitivity) return;

    // 2. Global spectral tonality (peak-to-median bin ratio in 80..4500 Hz): kills broadband noise & rustles
    const loBin = Math.max(2, Math.floor(80 / this.binHz));
    const hiBin = Math.min(halfN - 1, Math.ceil(4500 / this.binHz));
    const sample = [];
    const stride = Math.max(1, Math.floor((hiBin - loBin) / 160));
    for (let k = loBin; k < hiBin; k += stride) sample.push(after[k]);
    sample.sort((a, b) => a - b);
    const medBin = sample[Math.floor(sample.length / 2)] || 1e-9;
    if (top < medBin * (10 / this.sensitivity)) return;

    const pk = this.peaks(after, Math.max(top * 0.006, noise));
    if (!pk.length) return;
    const pk0 = pk.map((q) => q.a);
    const exp = this.expected() || new Set();

    // Early, mid & late sub-windows for two-frame pitch stability (handles both simultaneous & rolled chords!)
    const earlyEnd = Math.min(at, onset + this.stab.n);
    const earlyS = this.stab.of(this.ring, earlyEnd).slice();
    const midS = this.stab.of(this.ring, Math.round((earlyEnd + at) / 2)).slice();
    const lateS = this.stab.of(this.ring, at).slice();

    const found = []; // [{ p, bs, tallest, idx, amp }]
    let first = 0;
    for (let round = 0; round < 7; round++) {
      let best = -1, bs = 0, bidx = null, bamp = null;
      const cand = new Set(exp);
      for (const q of pk.slice(0, 18)) if (q.a > 0) for (let h = 1; h <= 3; h++) {
        const p = Math.round(69 + 12 * Math.log2(q.f / h / 440));
        if (p >= LO && p <= HI) { cand.add(p); cand.add(p - 1); cand.add(p + 1); }
      }
      for (const p of cand) {
        if (p < LO || p > HI || found.some((x) => x.p === p)) continue;
        let { s, idx, amp } = this.score(pk, p);
        if (exp.has(p)) s *= 1.35;
        if (s > bs) { bs = s; best = p; bidx = idx; bamp = amp; }
      }
      if (best < 0) break;
      const isExp = exp.has(best);
      // Generous secondary-note threshold so 3–4 note acoustic chords (both expected & free play) come through cleanly
      const need = round === 0 ? 0 : first * (isExp ? 0.055 : 0.14);
      const tallest = Math.max(...bidx.map((i) => (i < 0 ? 0 : pk0[i])));
      if (bs < need || tallest < noise / this.sensitivity) break;
      if (tallest < top * (isExp ? 0.04 : 0.065)) break;

      // Subtract all peaks belonging to this key's harmonics (including slightly wider shoulder peaks so
      // inharmonic residuals don't spawn phantom octaves, twelfths, or adjacent bass smudges)
      const hs = this.harm[best];
      const amp = bidx.map((i) => (i < 0 ? 0 : pk[i].a));
      bidx.forEach((i, h) => {
        if (i < 0) return;
        const nb = [amp[h - 1], amp[h + 1]].filter((x) => x);
        const cut = nb.length ? Math.min(amp[h], 1.3 * Math.max(...nb)) : amp[h];
        pk[i] = { ...pk[i], a: Math.max(0, pk[i].a - cut) };
        const hf = hs[h].f, htol = hs[h].tol * 1.15;
        for (let j = 0; j < pk.length; j++) {
          if (j !== i && pk[j].a > 0 && Math.abs(pk[j].f - hf) <= htol) {
            pk[j] = { ...pk[j], a: Math.max(0, pk[j].a - cut * 0.85) };
          }
        }
      });

      // Harmonic purity (local SNR + sharpness) & two-frame pitch stability check
      const { snr, sharp } = this.harmonicSNR(after, pk, bidx, best);
      // Very high keys (>= C6) have <= 4 harmonics, so require a pure bell-like spectral peak (rejects /s/ & rustle)
      const highNote = best >= 84;
      const veryHigh = best >= 88;
      const minSnr = (veryHigh ? (isExp ? 7.5 : 11.5) : highNote ? (isExp ? 6.5 : 9.0) : (isExp ? 4.0 : 4.8)) / this.sensitivity;
      const minSharp = veryHigh ? 1.80 : highNote ? 1.60 : (isExp ? 1.15 : 1.26);
      if (snr < minSnr || sharp < minSharp) continue;
      if (!this.isSteadyString(earlyS, midS, lateS, best, snr)) continue;

      if (!found.length) first = bs;
      found.push({ p: best, bs, tallest, idx: bidx, amp: bamp, isExp, snr });
    }

    // Reject slow-swelling vocal/speech syllables (real single strikes decay; human rolled chords have expected
    // tones or >= 2 mid-register notes, whereas speech rarely has multiple steady piano-register notes)
    const hasExp = found.some((x) => x.isExp);
    if (!followUp && swellRatio > 1.32 && !hasExp && found.every((x) => x.p >= 84 || found.length === 1)) return;
    if (!followUp && swellRatio > 1.55 && found.length === 1) return;

    const lowest = exp.size ? Math.min(...exp) : null;
    // Pre-filter rise & ignore, then resolve pairwise harmonic ghosts (so a bass note's 3rd harmonic like C2->G3
    // can't survive even when the 3rd harmonic scored slightly higher in round 0)
    const pre = [];
    for (const item of found) {
      const { p, isExp } = item;
      const beforeLvl = this.level1(before, p);
      const afterLvl = this.level1(after, p);
      const rise = afterLvl / (beforeLvl + noise * 0.85);
      if (this.ignore(p, isExp, rise)) continue;
      if (!isExp && lowest != null && p < lowest - 12) continue;
      if (rise < (isExp ? 1.16 : 1.70)) continue;
      pre.push({ ...item, afterLvl, rise });
    }
    const accepted = [];
    for (const item of pre) {
      const { p, bs, tallest, amp, isExp, rise } = item;
      if (!isExp && pre.length > 1) {
        let ghost = false;
        for (const a of pre) {
          if (a === item) continue;
          const diff = p - a.p;
          // Adjacent bass semitone smudge (e.g. D2/D#2 next to C2)
          if (p < 50 && Math.abs(diff) <= 2 && bs < a.bs * 0.65) { ghost = true; break; }
          // Upper overtone ghost (+12, +19, +24, +28) of a lower real note on the same strike
          if ((diff === 12 || diff === 19 || diff === 24 || diff === 28) && (tallest < a.tallest * 0.9 || rise < 2.8)) { ghost = true; break; }
          // Subharmonic ghost (-12, -19, -24, -28) below a stronger upper note without a strong fundamental
          if ((diff === -12 || diff === -19 || diff === -24 || diff === -28) && ((amp[0] || 0) < tallest * 0.35 || bs < a.bs * 0.85)) { ghost = true; break; }
        }
        if (ghost) continue;
      }
      // Harmonic-bloom ghost: bass strings' 2nd/3rd harmonics bloom 40–180 ms after the strike on a real piano
      if (!isExp && rise < 3.8) {
        let bloom = false;
        for (const [hp, h] of this.held) {
          if (at - h.at > this.sr * 0.28) continue;
          const diff = p - hp;
          if ((diff === 12 || diff === 19 || diff === 24) && item.afterLvl < h.peak * 0.65) { bloom = true; break; }
        }
        if (bloom) continue;
      }

      const last = this.recent.get(p);
      // In a follow-up chord-completion check, skip notes already emitted on this chord strike (within 250 ms)
      const dedupWin = followUp ? 0.25 : 0.09;
      if (last != null && at - last < this.sr * dedupWin) continue;
      this.recent.set(p, at);
      if (this.held.has(p)) this.onUp(p);
      this.held.set(p, { at, peak: item.afterLvl });
      accepted.push(item);
      const vel = Math.max(0.15, Math.min(1, 0.35 + 0.15 * Math.log2(Math.max(0.25, strength))));
      this.onDown(p, vel, { at, expected: isExp, ago: (this.ring.pos - (onset - this.short.n / 2)) / this.sr });
    }

    // Rolled-chord follow-up: when the song expects a chord (>= 2 notes) and we just heard part of it,
    // check once more ~65 ms later (against the same pre-chord `from` baseline) to catch late-landing fingers
    // or quieter inner voices that emerged after the initial hammer transient!
    if (!followUp && exp.size >= 2 && accepted.some((x) => x.isExp)) {
      const missing = [...exp].some((p) => !accepted.some((x) => x.p === p));
      if (missing) {
        this.queue.push({ at: at + Math.round(this.sr * 0.065), from, onset, strength, followUp: true });
      }
    }
  }

  /** Loudness of key p's first harmonics in spectrum S (to see it rise and fade). */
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
