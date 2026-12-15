// Reading drill: endless short rounds of random notes on the grand staff, to practise reading (not rhythm).
// Every note is a quarter note; the player waits for each one, and a round is scored on notes read right the
// first time and on how many notes a minute you manage.
import { buildScore, gridFromTempo } from './score.js';

const WHITE = [0, 2, 4, 5, 7, 9, 11];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
// keys up to four sharps or flats: tonic pitch class
const KEYS = [0, 7, 2, 9, 4, 5, 10, 3, 8];

export const LEVELS = [
  { id: 1, label: 'Treble: middle C to G', R: [60, 67] },
  { id: 2, label: 'Bass: C to G below middle C', L: [48, 55] },
  { id: 3, label: 'Both clefs around middle C', R: [60, 72], L: [48, 60], alternate: true },
  { id: 4, label: 'Whole staff and ledger lines', R: [57, 84], L: [40, 64], alternate: true },
  { id: 5, label: 'Key signatures', R: [55, 81], L: [36, 62], alternate: true, keys: true },
  { id: 6, label: 'Both hands together', R: [60, 79], L: [43, 60], together: true, keys: true },
];

/** The pitches in [lo, hi] of the major key on tonic pc (C major: the white keys). */
function scale(lo, hi, tonic = 0) {
  const pcs = new Set(MAJOR.map((x) => (x + tonic) % 12));
  const out = [];
  for (let p = lo; p <= hi; p++) if (pcs.has(p % 12)) out.push(p);
  return out;
}

/** A line that moves like a tune: mostly steps and small skips, now and then a leap, never stuck on one note. */
function line(pitches, n, rnd) {
  const out = [];
  let i = Math.floor(rnd() * pitches.length);
  for (let k = 0; k < n; k++) {
    out.push(pitches[i]);
    let j;
    do {
      const r = rnd();
      const step = r < 0.45 ? 1 : r < 0.75 ? 2 : r < 0.92 ? 3 : 4 + Math.floor(rnd() * 3);
      j = i + (rnd() < 0.5 ? -step : step);
      if (j < 0 || j >= pitches.length) j = i - (j - i); // bounce off the ends
      j = Math.max(0, Math.min(pitches.length - 1, j));
    } while (j === i && pitches.length > 1);
    i = j;
  }
  return out;
}

/**
 * One round: `bars` bars of quarter notes at `bpm`. Returns a score the player can open (score.drill = the level).
 * levelId: a level's id, or a level object of your own ({ label, R, L, alternate, together }).
 * rnd: a random function (Math.random by default; tests pass a seeded one). tonic: the key's pitch class.
 */
export function makeDrill(levelId = 1, { bars = 8, bpm = 80, rnd = Math.random, tonic = null } = {}) {
  const lv = typeof levelId === 'object' ? levelId : LEVELS.find((l) => l.id === +levelId) || LEVELS[0];
  if (tonic == null) tonic = lv.keys ? KEYS[Math.floor(rnd() * KEYS.length)] : 0; // tonic: a fixed key (learning path)
  const beat = 60 / bpm, n = bars * 4;
  const R = [], L = [];
  const note = (arr, p, k) => arr.push({ t: (k + 4) * beat, d: beat * 0.9, p, v: 0.7 }); // one bar of count-in room
  const rLine = lv.R ? line(scale(lv.R[0], lv.R[1], tonic), n, rnd) : null;
  const lLine = lv.L ? line(scale(lv.L[0], lv.L[1], tonic), n, rnd) : null;
  let lastHand = 'R';
  for (let k = 0; k < n; k++) {
    if (lv.together) { note(R, rLine[k], k); if (k % 2 === 0) note(L, lLine[k], k); continue; }
    let hand = rLine && lLine ? (rnd() < 0.5 ? 'R' : 'L') : rLine ? 'R' : 'L';
    if (lv.alternate && k % 4 === 0) hand = lastHand === 'R' ? 'L' : 'R'; // both clefs show up every bar
    lastHand = hand;
    if (hand === 'R') note(R, rLine[k], k); else note(L, lLine[k], k);
  }
  const duration = (n + 4) * beat;
  const tracks = [];
  if (R.length) tracks.push({ name: 'Right hand', notes: R });
  if (L.length) tracks.push({ name: 'Left hand', notes: L });
  const sc = buildScore(tracks, 'Reading drill · ' + lv.label, gridFromTempo(bpm, 4, duration));
  sc.demo = true; // not a song: no chord sheets, no resume point
  sc.drill = lv.id;
  return sc;
}

/** Keeps the score of one round: notes read right the first time, wrong keys, notes a minute. */
export class DrillScore {
  constructor(total) { this.total = total; this.right = 0; this.wrong = 0; this.firstTry = 0; this.start = 0; this.end = 0; this.missedThis = false; }
  /** A key went down: r is the engine's 'hit' (a note of the round) or 'miss' (a wrong key). */
  press(r, now = performance.now()) {
    if (r === 'miss') { this.wrong++; this.missedThis = true; return; }
    if (r !== 'hit') return;
    if (!this.start) this.start = now;
    this.end = now;
    this.right++;
    if (!this.missedThis) this.firstTry++;
    this.missedThis = false;
  }
  get pct() { return this.right ? Math.round((100 * this.firstTry) / this.right) : null; }
  /** Notes a minute, from your first note to your last. */
  get perMinute() { return this.right > 1 && this.end > this.start ? Math.round(((this.right - 1) * 60000) / (this.end - this.start)) : null; }
  text() {
    if (!this.right) return `Read and play: 0 of ${this.total}`;
    return `${this.right} of ${this.total} · ${this.pct}% first try` + (this.perMinute ? ` · ${this.perMinute} a minute` : '');
  }
}
