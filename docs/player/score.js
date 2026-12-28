// Score model shared by every importer: a flat, time-sorted list of notes in seconds.
// note = { t: start s, d: duration s, p: MIDI pitch, v: velocity 0..1, hand: 'R' | 'L' }

const RIGHT = /\b(right|rh|treble|upper|r\.?\s*h\.?)\b/i;
const LEFT = /\b(left|lh|bass|lower|l\.?\s*h\.?)\b/i;

/** Hand implied by a track/part/staff name, or null when the name says nothing. */
export function handFromName(name = '') {
  if (RIGHT.test(name)) return 'R';
  if (LEFT.test(name)) return 'L';
  return null;
}

/**
 * Build a score from tracks ({ name, notes: [{t,d,p,v}] }).
 * Hands come from track names when they say so (midi_maker writes "Right Hand"/"Left Hand"),
 * otherwise the lowest-sounding of two tracks is the left hand, and a single track is split
 * near middle C with a little continuity so a melody dipping below C4 stays in one hand.
 */
export function buildScore(tracks, title = 'Untitled', timing = null) {
  tracks = tracks.filter((t) => t.notes.length);
  if (!tracks.length) throw new Error('No playable notes found in this file.');
  const named = tracks.map((t) => handFromName(t.name));
  const notes = [];
  if (named.every(Boolean)) {
    tracks.forEach((t, i) => t.notes.forEach((n) => notes.push({ ...n, hand: named[i] })));
  } else if (tracks.length === 1) {
    notes.push(...splitByPitch(tracks[0].notes));
  } else {
    const avg = tracks.map((t) => t.notes.reduce((s, n) => s + n.p, 0) / t.notes.length);
    const cut = [...avg].sort((a, b) => a - b);
    // Lower half of the tracks (by average pitch) go to the left hand.
    const median = (cut[Math.floor((cut.length - 1) / 2)] + cut[Math.ceil((cut.length - 1) / 2)]) / 2;
    tracks.forEach((t, i) => {
      const h = named[i] || (tracks.length === 2 ? (avg[i] === Math.min(...avg) ? 'L' : 'R') : avg[i] < median ? 'L' : 'R');
      t.notes.forEach((n) => notes.push({ ...n, hand: h }));
    });
  }
  notes.sort((a, b) => a.t - b.t || a.p - b.p);
  const duration = notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);
  let lo = Infinity, hi = -Infinity;
  for (const n of notes) { if (n.p < lo) lo = n.p; if (n.p > hi) hi = n.p; }
  const { bars, beats } = timing || gridFromTempo(120, 4, duration);
  return { title, notes, duration, lo, hi, bars, beats };
}

/** Bar and beat times for a steady tempo (used when a file carries no usable timing). */
export function gridFromTempo(bpm, perBar, duration) {
  const bars = [], beats = [];
  const beat = 60 / bpm;
  for (let i = 0, t = 0; t <= duration + beat; i++, t = i * beat) {
    beats.push({ t, down: i % perBar === 0 });
    if (i % perBar === 0) bars.push({ t, n: i / perBar + 1 });
  }
  return { bars, beats };
}

/** Index of the bar containing time t (bars sorted by t). */
export function barAt(bars, t) {
  let lo = 0, hi = bars.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m].t <= t) lo = m; else hi = m - 1; }
  return bars[lo];
}

/** One-track split: middle C with hysteresis, so each hand's line stays continuous. */
export function splitByPitch(notes, split = 60) {
  let lastR = 67, lastL = 48;
  return [...notes].sort((a, b) => a.t - b.t).map((n) => {
    let hand;
    if (n.p >= split + 4) hand = 'R';
    else if (n.p < split - 4) hand = 'L';
    else hand = Math.abs(n.p - lastR) <= Math.abs(n.p - lastL) ? 'R' : 'L';
    if (hand === 'R') lastR = n.p; else lastL = n.p;
    return { ...n, hand };
  });
}

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export const noteName = (p) => NAMES[p % 12] + (Math.floor(p / 12) - 1);
export const isBlack = (p) => [1, 3, 6, 8, 10].includes(p % 12);

/**
 * Clean Demucs/Transkun transcription ghost notes (2-frame <55 ms bleed blips, pre-echoes,
 * quiet zero-gap vibrato re-trigger chains, and ultra-quiet bleed) while preserving real passages.
 */
export function cleanGhostNotes(notes) {
  if (!notes || notes.length < 12) return notes || [];
  const vels = notes.map((n) => Math.round((n.v ?? 0.7) * 127)).sort((a, b) => a - b);
  const medV = vels[vels.length >> 1];
  const quietCut = Math.min(30, Math.floor(medV * 0.48));
  const loudBlip = Math.max(72, medV + 14);
  const stutterVel = Math.max(42, Math.floor(medV * 0.68));

  const byPitch = new Map();
  for (const n of notes) {
    if (!byPitch.has(n.p)) byPitch.set(n.p, []);
    byPitch.get(n.p).push({ ...n, _vel: Math.round((n.v ?? 0.7) * 127), _lastT: n.t });
  }
  const merged = [];
  for (const list of byPitch.values()) {
    list.sort((a, b) => a.t - b.t);
    const out = [];
    for (const cur of list) {
      if (out.length) {
        const prev = out[out.length - 1];
        const gap = cur.t - (prev.t + prev.d);
        const dt = cur.t - prev._lastT;
        if (prev.d < 0.09 && dt < 0.12 && cur._vel >= prev._vel - 4) {
          out[out.length - 1] = cur;
          continue;
        }
        if (gap < 0.045 && dt < 0.19 && cur._vel < stutterVel && cur._vel <= prev._vel + 6) {
          prev.d = Math.max(prev.d, cur.t + cur.d - prev.t);
          prev._vel = Math.max(prev._vel, cur._vel);
          prev.v = Math.max(prev.v ?? 0.7, cur.v ?? 0.7);
          prev._lastT = cur.t;
          continue;
        }
      }
      out.push(cur);
    }
    merged.push(...out);
  }
  const kept = [];
  for (const n of merged) {
    if (n.d < 0.04) continue;
    if (n.d < 0.055 && n._vel < loudBlip) continue;
    if (n._vel < quietCut) continue;
    if (n._vel < quietCut + 4 && n.d < 0.18) continue;
    const { _vel, _lastT, ...rest } = n;
    kept.push(rest);
  }
  return kept.sort((a, b) => a.t - b.t || a.p - b.p);
}
