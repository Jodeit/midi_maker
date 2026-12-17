// Built-in 5-minute coffee-shop demo: Beethoven's "Für Elise" (WoO 59, public domain) in A minor.
// Instantly recognizable from the first three notes, compact right-hand range (C4–F5) tailor-made for
// zoomed-in one-hand iPad touchscreen practice, with authentic left-hand arpeggios underneath.
import { buildScore, gridFromTempo } from './score.js';

export const DEMO_TITLE = 'Für Elise – Beethoven (Demo)';

/** Build Beethoven's Für Elise (A + B + A' sections) in 3/4 at 126 BPM (1 bar = 3 beats = 6 eighth notes). */
export function makeDemo() {
  const bpm = 126;
  const beat = 60 / bpm;
  const at = (b) => +(b * beat).toFixed(4);
  const R = [], L = [];
  const push = (arr, startBeat, durBeats, pitches, v = 0.74) => {
    const list = Array.isArray(pitches) ? pitches : [pitches];
    const t = at(startBeat), d = +(durBeats * beat * 0.9).toFixed(4);
    for (const p of list) arr.push({ t, d, p, v });
  };
  const seq = (arr, startBeat, events, v = 0.74) => {
    let b = startBeat;
    for (const [p, dur, vel] of events) {
      if (p != null) push(arr, b, dur, p, vel ?? v);
      b += dur;
    }
  };
  // Authentic left-hand arpeggio motifs (beats 0, 0.5, 1.0 of a 3-beat bar)
  const lh = (barBeat, [a, b, c], lastDur = 0.55) => {
    push(L, barBeat, 0.55, a, 0.56);
    push(L, barBeat + 0.5, 0.55, b, 0.52);
    push(L, barBeat + 1.0, lastDur, c, 0.54);
  };

  // --- Chunk 1: The Hook (Bars 1–5, beats 0..15) ---
  seq(R, 0, [
    [null, 2.0], [76, 0.5, 0.72], [75, 0.5, 0.68],                                                // Bar 1 (pickup): E5 D#5
    [76, 0.5, 0.76], [75, 0.5, 0.68], [76, 0.5, 0.76], [71, 0.5, 0.72], [74, 0.5, 0.74], [72, 0.5, 0.70], // Bar 2: E5 D#5 E5 B4 D5 C5
    [69, 1.0, 0.78], [null, 0.5], [60, 0.5, 0.66], [64, 0.5, 0.70], [69, 0.5, 0.74],              // Bar 3 (Am): A4 - C4 E4 A4
    [71, 1.0, 0.78], [null, 0.5], [64, 0.5, 0.66], [68, 0.5, 0.70], [71, 0.5, 0.74],              // Bar 4 (E):  B4 - E4 G#4 B4
    [72, 1.0, 0.80], [null, 0.5], [64, 0.5, 0.66], [76, 0.5, 0.74], [75, 0.5, 0.70],              // Bar 5 (Am): C5 - E4 E5 D#5
  ]);
  lh(6, [45, 52, 57]);  // Bar 3: A2 E3 A3
  lh(9, [40, 52, 56]);  // Bar 4: E2 E3 G#3
  lh(12, [45, 52, 57]); // Bar 5: A2 E3 A3

  // --- Chunk 2: The Answer (Bars 6–9, beats 15..27) ---
  seq(R, 15, [
    [76, 0.5, 0.76], [75, 0.5, 0.68], [76, 0.5, 0.76], [71, 0.5, 0.72], [74, 0.5, 0.74], [72, 0.5, 0.70], // Bar 6: E5 D#5 E5 B4 D5 C5
    [69, 1.0, 0.78], [null, 0.5], [60, 0.5, 0.66], [64, 0.5, 0.70], [69, 0.5, 0.74],              // Bar 7 (Am): A4 - C4 E4 A4
    [71, 1.0, 0.78], [null, 0.5], [64, 0.5, 0.68], [72, 0.5, 0.76], [71, 0.5, 0.72],              // Bar 8 (E):  B4 - E4 C5 B4
    [69, 1.0, 0.80], [null, 0.5], [71, 0.5, 0.72], [72, 0.5, 0.74], [74, 0.5, 0.76],              // Bar 9 (Am): A4 - B4 C5 D5
  ]);
  lh(18, [45, 52, 57]); // Bar 7: A2 E3 A3
  lh(21, [40, 52, 56]); // Bar 8: E2 E3 G#3
  lh(24, [45, 52, 57]); // Bar 9: A2 E3 A3

  // --- Chunk 3: The Bright Turn (Bars 10–13, beats 27..39) ---
  seq(R, 27, [
    [76, 1.5, 0.82], [67, 0.5, 0.68], [77, 0.5, 0.80], [76, 0.5, 0.76],                           // Bar 10 (C):  E5. G4 F5 E5
    [74, 1.5, 0.80], [65, 0.5, 0.66], [76, 0.5, 0.78], [74, 0.5, 0.74],                           // Bar 11 (G):  D5. F4 E5 D5
    [72, 1.5, 0.78], [64, 0.5, 0.66], [74, 0.5, 0.76], [72, 0.5, 0.72],                           // Bar 12 (Am): C5. E4 D5 C5
    [71, 1.0, 0.78], [null, 0.5], [64, 0.5, 0.68], [76, 0.5, 0.74], [75, 0.5, 0.70],              // Bar 13 (E):  B4 - E4 E5 D#5
  ]);
  lh(27, [48, 55, 60]); // Bar 10: C3 G3 C4
  lh(30, [43, 55, 59]); // Bar 11: G2 G3 B3
  lh(33, [45, 52, 57]); // Bar 12: A2 E3 A3
  lh(36, [40, 52, 64]); // Bar 13: E2 E3 E4

  // --- Chunk 4: The Return (Bars 14–17, beats 39..51) ---
  seq(R, 39, [
    [76, 0.5, 0.76], [75, 0.5, 0.68], [76, 0.5, 0.76], [71, 0.5, 0.72], [74, 0.5, 0.74], [72, 0.5, 0.70], // Bar 14: E5 D#5 E5 B4 D5 C5
    [69, 1.0, 0.78], [null, 0.5], [60, 0.5, 0.66], [64, 0.5, 0.70], [69, 0.5, 0.74],              // Bar 15 (Am): A4 - C4 E4 A4
    [71, 1.0, 0.78], [null, 0.5], [64, 0.5, 0.68], [72, 0.5, 0.76], [71, 0.5, 0.72],              // Bar 16 (E):  B4 - E4 C5 B4
    [69, 2.5, 0.84],                                                                              // Bar 17 (Am): A4 (resolved)
  ]);
  lh(42, [45, 52, 57]);      // Bar 15: A2 E3 A3
  lh(45, [40, 52, 56]);      // Bar 16: E2 E3 G#3
  lh(48, [45, 52, 57], 2.0); // Bar 17: A2 E3 A3 (held)

  const duration = 51 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], DEMO_TITLE,
    gridFromTempo(bpm, 3, duration));
  sc.demo = true;
  sc.sheet = { key: 'Am', demo: true };
  const chordBars = [
    [6, 3, 'Am'], [9, 3, 'E'], [12, 3, 'Am'],
    [18, 3, 'Am'], [21, 3, 'E'], [24, 3, 'Am'],
    [27, 3, 'C'], [30, 3, 'G'], [33, 3, 'Am'], [36, 3, 'E'],
    [42, 3, 'Am'], [45, 3, 'E'], [48, 3, 'Am'],
  ];
  sc.chords = chordBars.map(([b, d, name]) => ({ t: at(b), d: +(d * beat).toFixed(4), name }));
  sc.sections = [
    { t: at(0), name: 'The Hook' },
    { t: at(15), name: 'The Answer' },
    { t: at(27), name: 'The Bright Turn' },
    { t: at(39), name: 'The Return' },
  ];
  return sc;
}
