// Built-in 5-minute coffee-shop demo: "Midnight Chords (4-Chord Party Trick)" in A minor / C major.
// All white keys (Am - F - C - G), 4 bite-sized 4-bar chunks designed for zoomed-in one-hand iPad practice:
// learn the right hand on screen in 5 minutes, and play it on any real piano at a party.
import { buildScore, gridFromTempo } from './score.js';

export const DEMO_TITLE = 'Midnight Chords (Party Trick)';

/** Build the 16-bar modern pop/cinematic demo score at 96 BPM (4/4, all white keys). */
export function makeDemo() {
  const bpm = 96;
  const beat = 60 / bpm;
  const at = (b) => +(b * beat).toFixed(4);
  const R = [], L = [];
  const push = (arr, startBeat, durBeats, pitches, v = 0.72) => {
    const list = Array.isArray(pitches) ? pitches : [pitches];
    const t = at(startBeat), d = +(durBeats * beat * 0.92).toFixed(4);
    for (const p of list) arr.push({ t, d, p, v });
  };
  const seq = (arr, startBeat, events, v = 0.72) => {
    let b = startBeat;
    for (const [p, dur, vel] of events) {
      if (p != null) push(arr, b, dur, p, vel ?? v);
      b += dur;
    }
  };

  // --- Chunk 1: The Groove (Bars 1-4, beats 0..16) ---
  // Catchy syncopated pop hook in one comfortable hand position (E4..C5, 6 white keys)
  seq(R, 0, [
    [72, 1.5, 0.78], [71, 0.5, 0.66], [69, 1.0, 0.72], [64, 1.0, 0.64], // Bar 1 (Am): C5 B4 A4 E4
    [72, 1.5, 0.78], [71, 0.5, 0.66], [69, 1.0, 0.72], [65, 1.0, 0.64], // Bar 2 (F):  C5 B4 A4 F4
    [67, 1.5, 0.76], [69, 0.5, 0.68], [67, 1.0, 0.72], [64, 1.0, 0.64], // Bar 3 (C):  G4 A4 G4 E4
    [67, 1.5, 0.76], [69, 0.5, 0.68], [71, 1.0, 0.74], [67, 1.0, 0.66], // Bar 4 (G):  G4 A4 B4 G4
  ]);
  seq(L, 0, [
    [45, 2], [52, 2], // Am: A2 E3
    [41, 2], [48, 2], // F:  F2 C3
    [48, 2], [55, 2], // C:  C3 G3
    [43, 2], [50, 2], // G:  G2 D3
  ], 0.56);

  // --- Chunk 2: The Hook (Bars 5-8, beats 16..32) ---
  // Expressive modern chorus lift with warm two-note downbeats (E4..E5, 8 white keys)
  seq(R, 16, [
    [[64, 72], 1.0, 0.8], [76, 0.5, 0.74], [76, 1.0, 0.78], [74, 0.5, 0.68], [72, 1.0, 0.72], // Bar 5 (Am)
    [[65, 72], 1.0, 0.8], [72, 0.5, 0.72], [74, 1.0, 0.76], [72, 0.5, 0.68], [69, 1.0, 0.72], // Bar 6 (F)
    [[64, 67], 1.0, 0.78], [72, 0.5, 0.74], [72, 1.0, 0.76], [71, 0.5, 0.68], [67, 1.0, 0.72], // Bar 7 (C)
    [[67, 71], 1.5, 0.78], [69, 0.5, 0.68], [67, 2.0, 0.72],                                    // Bar 8 (G)
  ]);
  seq(L, 16, [
    [45, 1], [52, 1], [57, 1], [52, 1], // Am rolling fifth-octave
    [41, 1], [48, 1], [53, 1], [48, 1], // F
    [48, 1], [55, 1], [60, 1], [55, 1], // C
    [43, 1], [50, 1], [55, 1], [50, 1], // G
  ], 0.55);

  // --- Chunk 3: The Ripple (Bars 9-12, beats 32..48) ---
  // Cinematic Einaudi/pop rolling 8th-note arpeggios — one easy finger shape (1-2-3-5) that sounds pro
  const arp = (barBeat, [a, b, c, d]) => seq(R, barBeat, [
    [a, 0.5, 0.74], [b, 0.5, 0.66], [c, 0.5, 0.70], [d, 0.5, 0.78],
    [c, 0.5, 0.68], [b, 0.5, 0.64], [c, 0.5, 0.70], [b, 0.5, 0.64],
  ]);
  arp(32, [64, 69, 72, 76]); // Bar 9  (Am): E4 A4 C5 E5
  arp(36, [65, 69, 72, 77]); // Bar 10 (F):  F4 A4 C5 F5
  arp(40, [67, 72, 76, 79]); // Bar 11 (C):  G4 C5 E5 G5
  arp(44, [67, 71, 74, 79]); // Bar 12 (G):  G4 B4 D5 G5
  seq(L, 32, [
    [[45, 52], 4], // Am sustained fifth
    [[41, 48], 4], // F
    [[48, 55], 4], // C
    [[43, 50], 4], // G
  ], 0.58);

  // --- Chunk 4: The Finale (Bars 13-16, beats 48..64) ---
  // Big chorus resolution landing on a shimmering broken Am chord (E4..E5)
  seq(R, 48, [
    [[64, 72], 1.5, 0.82], [74, 0.5, 0.72], [76, 1.0, 0.82], [72, 1.0, 0.74], // Bar 13 (Am)
    [[65, 72], 1.5, 0.80], [71, 0.5, 0.70], [69, 1.0, 0.74], [72, 1.0, 0.74], // Bar 14 (F)
    [[64, 67], 1.0, 0.78], [72, 1.0, 0.78], [[67, 71], 1.0, 0.80], [74, 1.0, 0.80], // Bar 15 (C -> G)
    [64, 0.5, 0.72], [69, 0.5, 0.74], [72, 0.5, 0.78], [76, 2.5, 0.84],       // Bar 16 (Am roll home)
  ]);
  seq(L, 48, [
    [45, 1], [52, 1], [57, 2],          // Am
    [41, 1], [48, 1], [53, 2],          // F
    [48, 1], [55, 1], [43, 1], [50, 1], // C -> G
    [[45, 52, 57], 4],                  // Am finale chord
  ], 0.58);

  const duration = 64 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], DEMO_TITLE,
    gridFromTempo(bpm, 4, duration));
  sc.demo = true; // not a song to line chord sheets up with
  sc.sheet = { key: 'Am', demo: true };
  // Chord symbols shown on the roll and sheet music so learners internalize the Am-F-C-G progression
  const chordBars = [
    [0, 4, 'Am'], [4, 4, 'F'], [8, 4, 'C'], [12, 4, 'G'],
    [16, 4, 'Am'], [20, 4, 'F'], [24, 4, 'C'], [28, 4, 'G'],
    [32, 4, 'Am'], [36, 4, 'F'], [40, 4, 'C'], [44, 4, 'G'],
    [48, 4, 'Am'], [52, 4, 'F'], [56, 2, 'C'], [58, 2, 'G'], [60, 4, 'Am'],
  ];
  sc.chords = chordBars.map(([b, d, name]) => ({ t: at(b), d: +(d * beat).toFixed(4), name }));
  // Named 4-bar chunks for the learning map (editable via split/merge/rename)
  sc.sections = [
    { t: at(0), name: 'The Groove' },
    { t: at(16), name: 'The Hook' },
    { t: at(32), name: 'The Ripple' },
    { t: at(48), name: 'The Finale' },
  ];
  return sc;
}
