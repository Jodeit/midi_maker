// Built-in 5-minute coffee-shop demos (all 100% public domain, instantly recognizable, arranged for
// zoomed-in one-hand iPad practice):
//   - canon (default): Pachelbel's Canon in C major (all white keys, zero pickups, builds from lush theme to cascade)
//   - gymnopedie:      Erik Satie's Gymnopédie No. 1 (chill coffee-shop classic)
//   - furelise:        Beethoven's Für Elise (classic opening + theme + bright turn)
import { buildScore, gridFromTempo } from './score.js';

export const DEMOS = [
  { id: 'canon', label: 'Canon in C – Pachelbel' },
  { id: 'gymnopedie', label: 'Gymnopédie No. 1 – Satie' },
  { id: 'furelise', label: 'Für Elise – Beethoven' },
];
export const DEMO_TITLE = 'Canon in C – Pachelbel (Demo)';

function helpers(bpm) {
  const beat = 60 / bpm;
  const at = (b) => +(b * beat).toFixed(4);
  const push = (arr, startBeat, durBeats, pitches, v = 0.74) => {
    const list = Array.isArray(pitches) ? pitches : [pitches];
    const t = at(startBeat), d = +(durBeats * beat * 0.92).toFixed(4);
    for (const p of list) arr.push({ t, d, p, v });
  };
  const seq = (arr, startBeat, events, v = 0.74) => {
    let b = startBeat;
    for (const [p, dur, vel] of events) {
      if (p != null) push(arr, b, dur, p, vel ?? v);
      b += dur;
    }
  };
  return { beat, at, push, seq };
}

/** Default demo: Pachelbel's Canon in C major (100% white keys, 4/4 at 76 BPM, 17 bars). */
export function makeCanon() {
  const bpm = 76, { beat, at, push, seq } = helpers(bpm);
  const R = [], L = [];

  // Lush rolling bass pattern over the iconic 8-chord progression: C G | Am Em | F C | F G
  const bassCycle = (bar0, style) => {
    const chords = [
      [48, 55, 60], [43, 50, 55], // Bar 1: C, G
      [45, 52, 57], [40, 47, 52], // Bar 2: Am, Em
      [41, 48, 53], [48, 55, 60], // Bar 3: F, C
      [41, 48, 53], [43, 50, 55], // Bar 4: F, G
    ];
    chords.forEach(([r, f, o], idx) => {
      const b = bar0 + idx * 2;
      if (style === 'half') {
        push(L, b, 1.0, r, 0.56);
        push(L, b + 1.0, 1.0, f, 0.50);
      } else {
        push(L, b, 0.5, r, 0.56);
        push(L, b + 0.5, 0.5, f, 0.50);
        push(L, b + 1.0, 0.5, o, 0.52);
        push(L, b + 1.5, 0.5, f, 0.48);
      }
    });
  };

  // --- Chunk 1: The Theme (Bars 1–4, beats 0..16) — iconic singing half notes (G4..E5, 6 white keys) ---
  seq(R, 0, [
    [76, 2, 0.78], [74, 2, 0.74], // E5 D5
    [72, 2, 0.76], [71, 2, 0.72], // C5 B4
    [69, 2, 0.74], [67, 2, 0.70], // A4 G4
    [69, 2, 0.74], [71, 2, 0.76], // A4 B4
  ]);
  bassCycle(0, 'half');

  // --- Chunk 2: The Flow (Bars 5–8, beats 16..32) — expressive quarter-note countermelody (G4..G5) ---
  seq(R, 16, [
    [72, 1, 0.76], [76, 1, 0.78], [79, 1, 0.80], [74, 1, 0.74], // C: C5 E5 | G: G5 D5
    [76, 1, 0.78], [72, 1, 0.74], [71, 1, 0.74], [67, 1, 0.70], // Am: E5 C5 | Em: B4 G4
    [69, 1, 0.74], [72, 1, 0.76], [67, 1, 0.72], [76, 1, 0.78], // F: A4 C5 | C: G4 E5
    [77, 1, 0.78], [72, 1, 0.74], [74, 1, 0.76], [71, 1, 0.74], // F: F5 C5 | G: D5 B4
  ]);
  bassCycle(16, 'arp');

  // --- Chunk 3: The Cascade (Bars 9–12, beats 32..48) — the famous 8th-note party-piano run (E4..E5) ---
  const step4 = (b, [a, x, y, z]) => seq(R, b, [[a, 0.5, 0.78], [x, 0.5, 0.68], [y, 0.5, 0.72], [z, 0.5, 0.76]]);
  step4(32, [76, 72, 74, 76]); // C:  E5 C5 D5 E5
  step4(34, [74, 71, 72, 74]); // G:  D5 B4 C5 D5
  step4(36, [72, 69, 71, 72]); // Am: C5 A4 B4 C5
  step4(38, [71, 67, 69, 71]); // Em: B4 G4 A4 B4
  step4(40, [69, 65, 67, 69]); // F:  A4 F4 G4 A4
  step4(42, [67, 64, 65, 67]); // C:  G4 E4 F4 G4
  step4(44, [69, 65, 67, 69]); // F:  A4 F4 G4 A4
  step4(46, [71, 67, 69, 71]); // G:  B4 G4 A4 B4
  bassCycle(32, 'arp');

  // --- Chunk 4: The Finale (Bars 13–17, beats 48..68) — harmonized theme resolving to a glowing C chord ---
  seq(R, 48, [
    [[72, 76], 2, 0.80], [[71, 74], 2, 0.76], // C -> G
    [[69, 72], 2, 0.78], [[67, 71], 2, 0.74], // Am -> Em
    [[65, 69], 2, 0.76], [[64, 67], 2, 0.74], // F -> C
    [[65, 69], 2, 0.78], [[67, 71], 2, 0.80], // F -> G
    [[72, 76], 4, 0.84],                      // Bar 17: C major resolution
  ]);
  bassCycle(48, 'arp');
  push(L, 64, 4, [48, 55, 60], 0.62);

  const duration = 68 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], DEMO_TITLE,
    gridFromTempo(bpm, 4, duration));
  sc.demo = true;
  sc.sheet = { key: 'C', demo: true };
  const names = ['C', 'G', 'Am', 'Em', 'F', 'C', 'F', 'G'];
  sc.chords = [];
  for (let cyc = 0; cyc < 4; cyc++) {
    names.forEach((name, idx) => sc.chords.push({ t: at(cyc * 16 + idx * 2), d: +(2 * beat).toFixed(4), name }));
  }
  sc.chords.push({ t: at(64), d: +(4 * beat).toFixed(4), name: 'C' });
  sc.sections = [
    { t: at(0), name: 'The Theme' },
    { t: at(16), name: 'The Flow' },
    { t: at(32), name: 'The Cascade' },
    { t: at(48), name: 'The Finale' },
  ];
  return sc;
}

/** Erik Satie's Gymnopédie No. 1 (opening 20 bars, D major, 3/4 at 74 BPM — ultimate coffee-shop vibe). */
export function makeGymnopedie() {
  const bpm = 74, { beat, at, push, seq } = helpers(bpm);
  const R = [], L = [];
  // Iconic swaying left-hand waltz: Gmaj7 (G2 -> B3+D4+F#4) <-> Dmaj7 (D2 -> A3+C#4+F#4)
  const waltz = (bar, bass, chord) => {
    const b = bar * 3;
    push(L, b, 2.8, bass, 0.50);
    push(L, b + 1, 1.9, chord, 0.44);
  };
  const G7 = [59, 62, 66], D7 = [57, 61, 66];
  // Bars 0–3: hypnotic 4-bar accompaniment intro; Bars 4–19: the iconic floating melody
  for (let bar = 0; bar < 16; bar++) {
    if (bar === 12) waltz(bar, 42, [57, 61, 66]);      // F#m7
    else if (bar === 13) waltz(bar, 47, [59, 62, 66]); // Bm
    else if (bar === 14) waltz(bar, 40, [59, 64, 67]); // Em
    else if (bar === 15) waltz(bar, 45, [57, 61, 64]); // A7
    else waltz(bar, bar % 2 === 0 ? 43 : 38, bar % 2 === 0 ? G7 : D7);
  }
  waltz(16, 38, D7);
  // Melody starts at Bar 5 (beat 12): F#5 A5 G5 F#5 C#5 B4 C#5 D5 A4...
  seq(R, 12, [
    [null, 1], [78, 1, 0.72], [81, 1, 0.76], // Bar 5: - F#5 A5
    [79, 1, 0.74], [78, 1, 0.72], [73, 1, 0.70], // Bar 6: G5 F#5 C#5
    [71, 1, 0.70], [73, 1, 0.72], [74, 1, 0.74], // Bar 7: B4 C#5 D5
    [69, 3, 0.74],                               // Bar 8: A4 (held)
    [66, 3, 0.72],                               // Bar 9: F#4 (held)
    [66, 3, 0.70],                               // Bar 10: F#4
    [66, 3, 0.68],                               // Bar 11: F#4
    [66, 3, 0.70],                               // Bar 12: F#4
    [null, 1], [78, 1, 0.74], [81, 1, 0.78],     // Bar 13: - F#5 A5
    [79, 1, 0.76], [78, 1, 0.74], [73, 1, 0.72], // Bar 14: G5 F#5 C#5
    [71, 1, 0.72], [73, 1, 0.74], [74, 1, 0.76], // Bar 15: B4 C#5 D5
    [69, 3, 0.74],                               // Bar 16: A4
    [73, 3, 0.76],                               // Bar 17: C#5
  ]);

  const duration = 51 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], 'Gymnopédie No. 1 – Satie (Demo)',
    gridFromTempo(bpm, 3, duration));
  sc.demo = true;
  sc.sheet = { key: 'D', demo: true };
  sc.chords = [
    [0, 3, 'Gmaj7'], [3, 3, 'Dmaj7'], [6, 3, 'Gmaj7'], [9, 3, 'Dmaj7'],
    [12, 3, 'Gmaj7'], [15, 3, 'Dmaj7'], [18, 3, 'Gmaj7'], [21, 3, 'Dmaj7'],
    [24, 3, 'Gmaj7'], [27, 3, 'Dmaj7'], [30, 3, 'Gmaj7'], [33, 3, 'Dmaj7'],
    [36, 3, 'F#m7'], [39, 3, 'Bm'], [42, 3, 'Em'], [45, 3, 'A7'], [48, 3, 'Dmaj7'],
  ].map(([b, d, name]) => ({ t: at(b), d: +(d * beat).toFixed(4), name }));
  sc.sections = [
    { t: at(0), name: 'Intro Sway' },
    { t: at(12), name: 'First Melody' },
    { t: at(24), name: 'Floating Hold' },
    { t: at(36), name: 'Second Melody' },
  ];
  return sc;
}

/** Beethoven's Für Elise (WoO 59, A minor, 3/4 at 126 BPM). */
export function makeFurElise() {
  const bpm = 126, { beat, at, push, seq } = helpers(bpm);
  const R = [], L = [];
  const lh = (barBeat, [a, b, c], lastDur = 0.55) => {
    push(L, barBeat, 0.55, a, 0.56);
    push(L, barBeat + 0.5, 0.55, b, 0.52);
    push(L, barBeat + 1.0, lastDur, c, 0.54);
  };
  seq(R, 0, [
    [null, 2.0], [76, 0.5, 0.72], [75, 0.5, 0.68],
    [76, 0.5, 0.76], [75, 0.5, 0.68], [76, 0.5, 0.76], [71, 0.5, 0.72], [74, 0.5, 0.74], [72, 0.5, 0.70],
    [69, 1.0, 0.78], [null, 0.5], [60, 0.5, 0.66], [64, 0.5, 0.70], [69, 0.5, 0.74],
    [71, 1.0, 0.78], [null, 0.5], [64, 0.5, 0.66], [68, 0.5, 0.70], [71, 0.5, 0.74],
    [72, 1.0, 0.80], [null, 0.5], [64, 0.5, 0.66], [76, 0.5, 0.74], [75, 0.5, 0.70],
  ]);
  lh(6, [45, 52, 57]); lh(9, [40, 52, 56]); lh(12, [45, 52, 57]);
  seq(R, 15, [
    [76, 0.5, 0.76], [75, 0.5, 0.68], [76, 0.5, 0.76], [71, 0.5, 0.72], [74, 0.5, 0.74], [72, 0.5, 0.70],
    [69, 1.0, 0.78], [null, 0.5], [60, 0.5, 0.66], [64, 0.5, 0.70], [69, 0.5, 0.74],
    [71, 1.0, 0.78], [null, 0.5], [64, 0.5, 0.68], [72, 0.5, 0.76], [71, 0.5, 0.72],
    [69, 1.0, 0.80], [null, 0.5], [71, 0.5, 0.72], [72, 0.5, 0.74], [74, 0.5, 0.76],
  ]);
  lh(18, [45, 52, 57]); lh(21, [40, 52, 56]); lh(24, [45, 52, 57]);
  seq(R, 27, [
    [76, 1.5, 0.82], [67, 0.5, 0.68], [77, 0.5, 0.80], [76, 0.5, 0.76],
    [74, 1.5, 0.80], [65, 0.5, 0.66], [76, 0.5, 0.78], [74, 0.5, 0.74],
    [72, 1.5, 0.78], [64, 0.5, 0.66], [74, 0.5, 0.76], [72, 0.5, 0.72],
    [71, 1.0, 0.78], [null, 0.5], [64, 0.5, 0.68], [76, 0.5, 0.74], [75, 0.5, 0.70],
  ]);
  lh(27, [48, 55, 60]); lh(30, [43, 55, 59]); lh(33, [45, 52, 57]); lh(36, [40, 52, 64]);
  seq(R, 39, [
    [76, 0.5, 0.76], [75, 0.5, 0.68], [76, 0.5, 0.76], [71, 0.5, 0.72], [74, 0.5, 0.74], [72, 0.5, 0.70],
    [69, 1.0, 0.78], [null, 0.5], [60, 0.5, 0.66], [64, 0.5, 0.70], [69, 0.5, 0.74],
    [71, 1.0, 0.78], [null, 0.5], [64, 0.5, 0.68], [72, 0.5, 0.76], [71, 0.5, 0.72],
    [69, 2.5, 0.84],
  ]);
  lh(42, [45, 52, 57]); lh(45, [40, 52, 56]); lh(48, [45, 52, 57], 2.0);
  const duration = 51 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], 'Für Elise – Beethoven (Demo)',
    gridFromTempo(bpm, 3, duration));
  sc.demo = true;
  sc.sheet = { key: 'Am', demo: true };
  sc.chords = [
    [6, 3, 'Am'], [9, 3, 'E'], [12, 3, 'Am'],
    [18, 3, 'Am'], [21, 3, 'E'], [24, 3, 'Am'],
    [27, 3, 'C'], [30, 3, 'G'], [33, 3, 'Am'], [36, 3, 'E'],
    [42, 3, 'Am'], [45, 3, 'E'], [48, 3, 'Am'],
  ].map(([b, d, name]) => ({ t: at(b), d: +(d * beat).toFixed(4), name }));
  sc.sections = [
    { t: at(0), name: 'The Hook' },
    { t: at(15), name: 'The Answer' },
    { t: at(27), name: 'The Bright Turn' },
    { t: at(39), name: 'The Return' },
  ];
  return sc;
}

export function makeDemo(id = 'canon') {
  if (id === 'gymnopedie') return makeGymnopedie();
  if (id === 'furelise') return makeFurElise();
  return makeCanon();
}
