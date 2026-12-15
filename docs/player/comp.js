// "Follow the song": a chord part that plays where the recording plays.
// The transcription tells us the song's rhythm: when the accompaniment hits (strums, stabs, comping) and when the
// bass moves. We sort its onsets into sixteenth-note slots of the song's own beat grid, smooth them over the
// neighbouring bars (the groove of that part of the song), and the chord part hits on the slots the song
// stresses. Block chords where the song plays chords; broken chords only where the song itself is picking out
// single notes (and then following the song's own up/down shape). The bass plays where the song's bass plays.

const SLOTS = 4; // per beat (sixteenths)
const CLUSTER = 0.04; // notes starting within 40 ms are one hit (a chord, a strum)

/**
 * Read the song's rhythm. notes: [{t,d,p,v}] (the transcription), beats: [{t, down}] (downbeats marked, as from
 * rephase). audio (optional): { comp, bass } onset envelopes (onsetEnvelope) of the separated parts: the
 * recording itself is a surer guide to when the band hits than the transcription, so when they're there the
 * hits come from them (the notes still say whether the song strums or picks). Returns a groove for
 * compPattern(), or null when there is nothing to go by.
 */
export function analyzeGroove(notes, beats, audio = null) {
  const bt = (beats || []).map((b) => b.t);
  if (bt.length < 8 || !notes?.length) return null;
  const perBar = barLength(beats);
  const first = beats.findIndex((b) => b.down);
  const phase = first < 0 ? 0 : first % perBar;
  const nBeats = bt.length;
  const nSlots = nBeats * SLOTS;
  const comp = new Float32Array(nSlots), bass = new Float32Array(nSlots);
  const multi = new Float32Array(nSlots), single = new Float32Array(nSlots);
  const shape = new Array(nSlots).fill(null); // pitch of a single picked note on this slot (for broken chords)
  const sorted = [...notes].sort((a, b) => a.t - b.t || a.p - b.p);
  // the lowest notes are the bass: under ~D3, or the left hand's lowest note of a hit
  for (let i = 0; i < sorted.length;) {
    let j = i; while (j < sorted.length && sorted[j].t - sorted[i].t < CLUSTER) j++;
    const hit = sorted.slice(i, j); i = j;
    const s = slotOf(bt, hit[0].t);
    if (s < 0 || s >= nSlots) continue;
    const low = hit.filter((n) => n.p < 50);
    const mid = hit.filter((n) => n.p >= 50 && n.p <= 84);
    const vel = (arr) => arr.reduce((m, n) => Math.max(m, n.v ?? 0.7), 0);
    if (low.length) bass[s] += 0.5 + vel(low);
    if (mid.length) {
      // a hit of several notes is a chord (the comping); a lone note may be the tune or a picked note
      comp[s] += Math.min(4, mid.length) * (0.5 + vel(mid)) / 2;
      if (mid.length >= 2) multi[s] += 1; else { single[s] += 1; shape[s] = mid[0].p; }
    }
  }
  if (audio?.comp) fromAudio(comp, audio.comp, bt, nSlots);
  if (audio?.bass) fromAudio(bass, audio.bass, bt, nSlots);
  return { bt, perBar, phase, comp, bass, multi, single, shape, nSlots, audio: !!audio?.comp };
}

/** Slot weights from an onset envelope: the peak near each slot, above the level around it. */
function fromAudio(out, env, bt, nSlots) {
  const { hop, env: e } = env, n = e.length;
  const near = Math.max(1, Math.round(0.025 / hop)), wide = Math.round(0.5 / hop);
  // running mean over a second, for the local level
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + e[i];
  for (let s = 0; s < nSlots; s++) {
    const f = Math.round(slotTime(bt, s) / hop);
    if (f < 0 || f >= n) { out[s] = 0; continue; }
    let m = 0;
    for (let k = Math.max(0, f - near); k <= Math.min(n - 1, f + near); k++) if (e[k] > m) m = e[k];
    const a = Math.max(0, f - wide), b = Math.min(n, f + wide);
    out[s] = Math.max(0, m - (cum[b] - cum[a]) / (b - a)) * 2;
  }
}

/**
 * Onset strength of a part (mono 16-bit samples at `rate`): spectral flux, ~10 ms frames, scaled so a strong
 * hit is about 1. Returns { hop (s), env: Float32Array }.
 */
export function onsetEnvelope(samples, rate) {
  const f = flux(samples, rate);
  f.run(0, f.frames);
  return f.done();
}
/** The same, in slices with a pause between them, so the notes keep moving while it works. */
export async function onsetEnvelopeAsync(samples, rate, cancelled = () => false) {
  const f = flux(samples, rate), STEP = 1500;
  for (let a = 0; a < f.frames; a += STEP) {
    if (cancelled()) return null;
    f.run(a, Math.min(f.frames, a + STEP));
    await new Promise((r) => setTimeout(r, 0));
  }
  return f.done();
}

function flux(samples, rate) {
  const N = 512, hop = Math.round(rate / 100), half = N / 2;
  const top = Math.min(half, Math.round(8000 / rate * N));
  const frames = Math.max(0, Math.floor((samples.length - N) / hop));
  const env = new Float32Array(frames);
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const re = new Float32Array(N), im = new Float32Array(N);
  let prev = new Float32Array(top), cur = new Float32Array(top);
  return {
    frames,
    run(a, b) {
      for (let f = a; f < b; f++) {
        const o = f * hop;
        for (let i = 0; i < N; i++) { re[i] = (samples[o + i] / 32768) * win[i]; im[i] = 0; }
        fft(re, im);
        let sum = 0;
        for (let k = 1; k < top; k++) {
          const m = Math.log1p(100 * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
          cur[k] = m;
          if (m > prev[k]) sum += m - prev[k];
        }
        env[f] = sum;
        const t = prev; prev = cur; cur = t;
      }
    },
    done() {
      const sorted = Float32Array.from(env).sort();
      const scale = sorted[Math.floor(sorted.length * 0.98)] || 1;
      for (let f = 0; f < frames; f++) env[f] /= scale;
      return { hop: hop / rate, env };
    },
  };
}

/** In-place radix-2 FFT (length a power of two). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } // no array swaps: this runs millions of times
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

function barLength(beats) {
  const downs = beats.map((b, i) => (b.down ? i : -1)).filter((i) => i >= 0);
  if (downs.length < 3) return 4;
  const gaps = downs.slice(1).map((d, i) => d - downs[i]);
  const counts = {};
  for (const g of gaps) counts[g] = (counts[g] || 0) + 1;
  const best = +Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  return best >= 2 && best <= 7 ? best : 4;
}

/** Index of the sixteenth slot nearest time t on the beat grid (beyond the grid: extrapolated, may be out of range). */
function slotOf(bt, t) {
  let lo = 0, hi = bt.length - 1;
  if (t < bt[0]) { const len = bt[1] - bt[0]; return Math.round((t - bt[0]) / len * SLOTS); }
  if (t >= bt[hi]) { const len = bt[hi] - bt[hi - 1]; return hi * SLOTS + Math.round((t - bt[hi]) / len * SLOTS); }
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (bt[m] <= t) lo = m; else hi = m; }
  return lo * SLOTS + Math.round((t - bt[lo]) / (bt[hi] - bt[lo]) * SLOTS);
}
/** Time of slot s. */
function slotTime(bt, s) {
  const b = Math.floor(s / SLOTS), f = (s - b * SLOTS) / SLOTS;
  if (b < 0) return bt[0] + (s / SLOTS) * (bt[1] - bt[0]);
  if (b >= bt.length - 1) { const n = bt.length - 1; return bt[n] + (s / SLOTS - n) * (bt[n] - bt[n - 1]); }
  return bt[b] + f * (bt[b + 1] - bt[b]);
}

/**
 * Where to hit in the bar around slot s: the song's pattern for that bar, smoothed with the bars either side.
 * Returns { hits: Set of slot offsets within the bar, broken: bool, start: first slot of the bar }.
 */
function barPattern(g, s) {
  const barSlots = g.perBar * SLOTS;
  const start = Math.floor((s - g.phase * SLOTS) / barSlots) * barSlots + g.phase * SLOTS;
  const cached = g.cache?.get(start);
  if (cached) return cached;
  const W = [[0, 1], [-1, 0.45], [1, 0.45], [-2, 0.2], [2, 0.2]];
  const comp = new Float32Array(barSlots), bass = new Float32Array(barSlots);
  let multi = 0, single = 0, here = 0;
  for (const [k, w] of W) {
    const b0 = start + k * barSlots;
    for (let o = 0; o < barSlots; o++) {
      const i = b0 + o; if (i < 0 || i >= g.nSlots) continue;
      comp[o] += w * g.comp[i]; bass[o] += w * g.bass[i];
      if (Math.abs(k) <= 1) { multi += g.multi[i] * w; single += g.single[i] * w; }
      if (k === 0) here += g.comp[i] + g.bass[i];
    }
  }
  const hits = pick(comp, barSlots, 8);
  const bassHits = pick(bass, barSlots, 6, 0.5);
  const hitsPerBeat = (multi + single) / (1.9 * g.perBar);
  // the song picks out single notes (and doesn't strum) here, leaping between chord tones the way an arpeggio
  // does (a tune moves mostly by steps and repeats): broken chords
  let leaps = 0, steps = 0, last = null;
  for (let i = Math.max(0, start - barSlots); i < Math.min(g.nSlots, start + 2 * barSlots); i++) {
    const p = g.shape[i]; if (p == null) continue;
    if (last != null) { const d = Math.abs(p - last); if (d >= 3 && d <= 12) leaps++; else steps++; }
    last = p;
  }
  const broken = single > 3 * multi && hitsPerBeat >= 1.4 && leaps >= 6 && leaps > 2 * steps;
  const p = { start, hits, bassHits, broken, quiet: here < 0.3 };
  (g.cache ||= new Map()).set(start, p);
  return p;
}

/** Slots whose weight stands out in the bar: on-beat and eighth slots easily, sixteenths only when strong. */
function pick(w, n, max, rel = 0.42) {
  const top = Math.max(...w);
  if (top <= 0.2) return new Set();
  const cand = [];
  for (let o = 0; o < n; o++) {
    const need = o % SLOTS === 0 ? rel * 0.85 : o % 2 === 0 ? rel : rel * 1.6;
    if (w[o] >= need * top) cand.push(o);
  }
  cand.sort((a, b) => w[b] - w[a]);
  return new Set(cand.slice(0, max));
}

/**
 * One chord's notes, played the way the song plays there. ctx: { R, L, rv (right-hand voicing), b (bass), c (the
 * chord: root, bass, tones), t0, t1
 * (seconds), groove }. Pushes {t,d,p,v} into R and L.
 */
export function compPattern({ R, L, rv, b, c, t0, t1, groove: g }) {
  const s0 = slotOf(g.bt, t0), s1 = Math.max(s0 + 1, slotOf(g.bt, t1));
  const rhHits = [], lhHits = [];
  let broken = false, quiet = true;
  for (let s = s0; s < s1;) {
    const p = barPattern(g, s);
    const end = Math.min(s1, p.start + g.perBar * SLOTS);
    for (; s < end; s++) {
      const o = s - p.start;
      if (p.hits.has(o)) rhHits.push(s);
      if (p.bassHits.has(o)) lhHits.push(s);
    }
    broken ||= p.broken; quiet &&= p.quiet;
  }
  // a chord always sounds where it starts; hits a sixteenth apart are too choppy to practise: the one on the
  // stronger beat position stays
  if (rhHits[0] !== s0) rhHits.unshift(s0);
  if (lhHits[0] !== s0) lhHits.unshift(s0);
  thin(rhHits, s0); thin(lhHits, s0);
  const T = (s) => Math.min(t1, slotTime(g.bt, s));
  const ring = (list, i, gap) => Math.max(0.1, Math.min(t1, i + 1 < list.length ? T(list[i + 1]) : t1) - T(list[i]) - gap);
  const accent = (s) => ((s - g.phase * SLOTS) % (g.perBar * SLOTS) === 0 ? 0.08 : s % SLOTS === 0 ? 0.03 : 0);
  if (broken && !quiet) {
    // picked notes: one chord tone per hit, following the song's own line (nearest chord tone to its note)
    const pool = [];
    for (const n of rv) for (const o of [-12, 0, 12]) if (n + o >= 52 && n + o <= 84) pool.push(n + o);
    pool.sort((a, c) => a - c);
    let k = 0;
    rhHits.forEach((s, i) => {
      const want = g.shape[s];
      const p = want != null ? pool.reduce((a, c) => (Math.abs(c - want) < Math.abs(a - want) ? c : a), pool[0]) : rv[k++ % rv.length];
      // let picked notes ring a little, like a guitar's
      R.push({ t: T(s), d: Math.max(0.12, Math.min(t1 - T(s), ring(rhHits, i, 0) * 1.6)), p, v: 0.52 + accent(s) });
    });
  } else {
    rhHits.forEach((s, i) => {
      const d = ring(rhHits, i, 0.04);
      rv.forEach((p) => R.push({ t: T(s), d, p, v: 0.55 + accent(s) }));
    });
  }
  const fifth = b + 7 <= 55 ? b + 7 : b - 5;
  const hasFifth = c && c.bass === c.root && c.tones.includes(7);
  lhHits.forEach((s, i) => {
    // the bass mostly sits on the root; on a later strong beat it may step to the fifth, as bass players do
    const midBar = hasFifth && i > 0 && (s - g.phase * SLOTS) % (g.perBar * SLOTS) === (g.perBar >> 1) * SLOTS && lhHits.length <= 3;
    L.push({ t: T(s), d: ring(lhHits, i, 0.03), p: midBar ? fifth : b, v: 0.62 + accent(s) });
  });
}

/** Drop hits that come a sixteenth after the one before (keeping whichever sits on the stronger position). */
function thin(hits, s0) {
  const weight = (s) => (s % SLOTS === 0 ? 2 : s % 2 === 0 ? 1 : 0);
  for (let i = 1; i < hits.length;) {
    if (hits[i] - hits[i - 1] >= 2) { i++; continue; }
    if (hits[i - 1] === s0 || weight(hits[i - 1]) >= weight(hits[i])) hits.splice(i, 1);
    else hits.splice(i - 1, 1);
  }
}
