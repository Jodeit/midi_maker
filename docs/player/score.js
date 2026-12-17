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
