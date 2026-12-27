// Chords as numbers: which note of the key's scale a chord starts on, plus m for minor. In G, G is 1, D is 5 and
// Em is 6m. The same song has the same numbers in every key, so what you learn in one key works in all of them.
// Minor keys count from the major key with the same notes (in A minor, Am is 6m), as band charts do.
import { parseChord } from './import-chords.js';

const DEGREE = ['1', '♭2', '2', '♭3', '3', '4', '♭5', '5', '♭6', '6', '♭7', '7'];
/** The six chords most songs are built on. */
export const SIX = ['1', '4', '5', '2m', '3m', '6m'];

/** Chord name + key (from learn.js detectKey) -> its number, e.g. '6m', '5', '♭7'; '' when it isn't a chord. */
export function chordNumber(name, key) {
  const c = key && parseChord(name || '');
  if (!c) return '';
  const major = key.minor ? key.pc + 3 : key.pc;
  const t = new Set([...c.tones].map((x) => x % 12));
  const kind = t.has(4) || !t.has(3) ? '' : t.has(6) && !t.has(7) ? '°' : 'm';
  return DEGREE[(((c.root - major) % 12) + 12) % 12] + kind;
}

/**
 * The chords of a song by how long they sound: [{ num, name, share }], longest first, and `six`: the share of the
 * chord time spent on the six main chords.
 */
export function chordSummary(chords, key) {
  const by = new Map();
  let total = 0, six = 0;
  for (const c of chords || []) {
    const num = chordNumber(c.name, key);
    if (!num || !(c.d > 0)) continue;
    total += c.d;
    if (SIX.includes(num)) six += c.d;
    const e = by.get(num) || by.set(num, { num, names: new Map(), d: 0 }).get(num);
    e.d += c.d;
    e.names.set(c.name, (e.names.get(c.name) || 0) + c.d);
  }
  const list = [...by.values()].sort((a, b) => b.d - a.d)
    .map((e) => ({ num: e.num, name: [...e.names].sort((a, b) => b[1] - a[1])[0][0], share: e.d / total }));
  return { list, six: total ? six / total : 0 };
}
