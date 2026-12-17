// Built-in 5-minute coffee-shop demos (100% public domain, instantly recognizable, single-note right-hand friendly
// for zoomed-in iPad practice). Also exported as standard MIDI files for the iOS Song Library (docs/demos/*.mid).
//   - prelude (default): Bach's Prelude in C Major (BWV 846) — 100% single-note rolling arpeggios, timeless showcase
//   - arabesque:         Debussy's Arabesque No. 1 (from Deux Arabesques, L. 66) — dreamy E major waves & melody
//   - minuet:            Schubert's Minuet in A Major (D. 334) — graceful 3/4 Classical minuet & Trio in E
//   - rising:            House of the Rising Sun (Traditional — iconic rock/folk arpeggio riff + melody)
//   - canon:             Pachelbel's Canon in C major (great backup & duet, all white keys)
//   - gymnopedie:        Erik Satie's Gymnopédie No. 1 (chill coffee-shop vibe, iPad-friendly left hand)
import { buildScore, gridFromTempo } from './score.js';

export const DEMOS = [
  { id: 'prelude', title: 'Prelude in C - Bach', subtitle: 'BWV 846 · hypnotic 5-min arpeggios' },
  { id: 'arabesque', title: 'Arabesque No. 1 - Debussy', subtitle: 'Deux Arabesques (L. 66) · dreamy E major waves' },
  { id: 'minuet', title: 'Minuet in A Major - Schubert', subtitle: 'D. 334 · graceful 3/4 classical dance' },
  { id: 'rising', title: 'House of the Rising Sun', subtitle: 'Traditional · rolling riff & melody' },
  { id: 'canon', title: 'Canon in C - Pachelbel', subtitle: 'All white keys · fun for duets' },
  { id: 'gymnopedie', title: 'Gymnopédie No. 1 - Satie', subtitle: 'Slow coffee-shop classic' },
];
export const DEMO_TITLE = DEMOS[0].title;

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

/** Default demo: J.S. Bach — Prelude in C Major, BWV 846 (complete 35 bars, 4/4 at 76 BPM).
 *  Each bar is two halves of [LH1, LH2 | RH1, RH2, RH3, RH1, RH2, RH3] — 100% single notes in the right hand! */
export function makePreludeInC() {
  const bpm = 76, { beat, at, push } = helpers(bpm);
  const R = [], L = [];
  // Bars 1–32: [chord, lh1, lh2, rh1, rh2, rh3]
  const bars = [
    ['C',       60, 64, 67, 72, 76], // 1
    ['Dm7/C',   60, 62, 69, 74, 77], // 2
    ['G7/B',    59, 62, 67, 74, 77], // 3
    ['C',       60, 64, 67, 72, 76], // 4
    ['Am/C',    60, 64, 69, 76, 81], // 5
    ['D7/C',    60, 62, 66, 69, 74], // 6
    ['G/B',     59, 62, 67, 74, 79], // 7
    ['Cmaj7/B', 59, 60, 64, 67, 72], // 8
    ['Am7',     57, 60, 64, 67, 72], // 9
    ['D7',      50, 57, 62, 66, 72], // 10
    ['G',       55, 59, 62, 67, 71], // 11
    ['C#dim7',  55, 58, 64, 67, 73], // 12
    ['Dm/F',    53, 57, 62, 69, 74], // 13
    ['Bdim7',   53, 56, 62, 65, 71], // 14
    ['C/E',     52, 55, 60, 67, 72], // 15
    ['Fmaj7/E', 52, 53, 57, 60, 65], // 16
    ['Dm7',     50, 53, 57, 60, 65], // 17
    ['G7',      43, 50, 55, 59, 65], // 18
    ['C',       48, 52, 55, 60, 64], // 19
    ['C7',      48, 55, 58, 60, 64], // 20
    ['Fmaj7',   41, 53, 57, 60, 64], // 21
    ['F#dim7',  42, 48, 57, 60, 63], // 22
    ['Abdim7',  44, 53, 59, 60, 62], // 23
    ['G7',      43, 53, 55, 59, 62], // 24
    ['C/G',     43, 52, 55, 60, 64], // 25
    ['G7sus4',  43, 50, 55, 60, 65], // 26
    ['G7',      43, 50, 55, 59, 65], // 27
    ['F#dim7',  43, 51, 57, 60, 66], // 28
    ['C/G',     43, 52, 55, 60, 67], // 29
    ['G7sus4',  43, 50, 55, 60, 65], // 30
    ['G7',      43, 50, 55, 59, 65], // 31
    ['C7',      36, 48, 55, 58, 64], // 32
  ];
  bars.forEach(([, l1, l2, r1, r2, r3], idx) => {
    for (const half of [0, 2]) {
      const b = idx * 4 + half;
      push(L, b, 1.95, l1, 0.56);
      push(L, b + 0.25, 1.70, l2, 0.52);
      push(R, b + 0.50, 0.30, r1, 0.68);
      push(R, b + 0.75, 0.30, r2, 0.72);
      push(R, b + 1.00, 0.30, r3, 0.76);
      push(R, b + 1.25, 0.30, r1, 0.66);
      push(R, b + 1.50, 0.30, r2, 0.70);
      push(R, b + 1.75, 0.30, r3, 0.74);
    }
  });
  // Bar 33 (F/C -> Dm7/C): sustained low C pedal + descending 16th-note ripple
  {
    const b = 32 * 4;
    push(L, b, 3.9, 36, 0.60);
    push(L, b + 0.25, 3.65, 48, 0.54);
    const run33 = [53, 57, 60, 65, 60, 57, 60, 57, 53, 57, 53, 50, 53, 50];
    run33.forEach((p, k) => push(R, b + 0.5 + k * 0.25, 0.28, p, 0.72));
  }
  // Bar 34 (G7/C): soaring cadenza over low C-B pedal
  {
    const b = 33 * 4;
    push(L, b, 3.9, 36, 0.60);
    push(L, b + 0.25, 3.65, 47, 0.54);
    const run34 = [67, 71, 74, 77, 74, 71, 74, 71, 67, 71, 62, 65, 64, 62];
    run34.forEach((p, k) => push(R, b + 0.5 + k * 0.25, 0.28, p, 0.76));
  }
  // Bar 35 (C): final resonant C major resolution
  {
    const b = 34 * 4;
    push(L, b, 4.0, [36, 48], 0.64);
    push(R, b, 4.0, [64, 67, 72], 0.80);
  }

  const duration = 35 * 4 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], DEMOS[0].title,
    gridFromTempo(bpm, 4, duration));
  sc.demo = true;
  sc.bpm = bpm; sc.bpb = 4;
  sc.sheet = { key: 'C', demo: true };
  sc.chords = [
    ...bars.map(([name], i) => ({ t: at(i * 4), d: +(4 * beat).toFixed(4), name })),
    { t: at(32 * 4), d: +(4 * beat).toFixed(4), name: 'F/C' },
    { t: at(33 * 4), d: +(4 * beat).toFixed(4), name: 'G7/C' },
    { t: at(34 * 4), d: +(4 * beat).toFixed(4), name: 'C' },
  ];
  sc.sections = [
    { t: at(0), name: 'Opening' },
    { t: at(4 * 4), name: 'To G Major' },
    { t: at(11 * 4), name: 'The Descent' },
    { t: at(19 * 4), name: 'The Tension' },
    { t: at(27 * 4), name: 'The Resolution' },
  ];
  return sc;
}

/** House of the Rising Sun (Traditional, A minor, 3/4 rolling 6/8 sway at 132 BPM, 32 bars). */
export function makeRisingSun() {
  const bpm = 132, { beat, at, push, seq } = helpers(bpm);
  const R = [], L = [];

  // Rolling 6-eighth-note arpeggio bar (beats 0, 0.5, 1, 1.5, 2, 2.5) — 100% single notes!
  const arp = (bar, [a, b, c, d], bass) => {
    const b0 = bar * 3;
    seq(R, b0, [
      [a, 0.5, 0.76], [b, 0.5, 0.70], [c, 0.5, 0.74], [d, 0.5, 0.80], [c, 0.5, 0.70], [b, 0.5, 0.66],
    ]);
    push(L, b0, 2.8, bass, 0.58);
  };
  const AM = [57, 60, 64, 69], C = [60, 64, 67, 72], D = [62, 66, 69, 74], F = [60, 65, 69, 72], E = [59, 64, 68, 71];

  // --- Chunk 1: The Riff (Bars 1–8, beats 0..24) — the legendary intro arpeggio (A3..D5, single notes!) ---
  arp(0, AM, [45, 52]); // Am
  arp(1, C,  [48, 55]); // C
  arp(2, D,  [50, 57]); // D
  arp(3, F,  [41, 48]); // F
  arp(4, AM, [45, 52]); // Am
  arp(5, E,  [40, 47]); // E
  arp(6, AM, [45, 52]); // Am
  arp(7, E,  [40, 47]); // E

  // Left-hand rolling bass sway for the vocal verse & climb
  const sway = (bar, [r, f, o]) => {
    const b0 = bar * 3;
    push(L, b0, 1.0, r, 0.58);
    push(L, b0 + 1.0, 0.5, f, 0.50);
    push(L, b0 + 1.5, 1.0, o, 0.54);
    push(L, b0 + 2.5, 0.5, f, 0.48);
  };

  // --- Chunk 2: The Verse (Bars 9–16, beats 24..48) — "There is a house in New Orleans..." ---
  seq(R, 24, [
    [69, 1.0, 0.78], [71, 0.5, 0.72], [72, 1.0, 0.80], [72, 0.5, 0.74], // Bar 9  (Am): A4 B4 C5 C5
    [76, 1.0, 0.82], [74, 0.5, 0.74], [72, 1.5, 0.78],                  // Bar 10 (C):  E5 D5 C5
    [74, 1.5, 0.80], [69, 0.5, 0.70], [69, 1.0, 0.74],                  // Bar 11 (D):  D5 A4 A4
    [72, 1.5, 0.80], [69, 0.5, 0.70], [69, 1.0, 0.74],                  // Bar 12 (F):  C5 A4 A4
    [69, 1.0, 0.78], [71, 0.5, 0.72], [72, 1.0, 0.80], [72, 0.5, 0.74], // Bar 13 (Am): A4 B4 C5 C5
    [76, 1.0, 0.82], [74, 0.5, 0.74], [72, 1.5, 0.78],                  // Bar 14 (C):  E5 D5 C5
    [71, 1.5, 0.80], [68, 0.5, 0.72], [71, 1.0, 0.78],                  // Bar 15 (E):  B4 G#4 B4
    [71, 2.5, 0.76], [null, 0.5],                                       // Bar 16 (E):  B4
  ]);
  sway(8,  [45, 52, 57]); // Am
  sway(9,  [48, 55, 60]); // C
  sway(10, [50, 57, 62]); // D
  sway(11, [41, 48, 53]); // F
  sway(12, [45, 52, 57]); // Am
  sway(13, [48, 55, 60]); // C
  sway(14, [40, 47, 52]); // E
  sway(15, [40, 47, 56]); // E

  // --- Chunk 3: The Climb (Bars 17–24, beats 48..72) — dramatic soaring second half ---
  seq(R, 48, [
    [76, 1.5, 0.84], [76, 0.5, 0.76], [76, 1.0, 0.82],                  // Bar 17 (Am): E5 E5 E5
    [79, 1.0, 0.86], [76, 0.5, 0.76], [76, 1.5, 0.80],                  // Bar 18 (C):  G5 E5 E5
    [74, 1.5, 0.82], [74, 0.5, 0.74], [74, 1.0, 0.78],                  // Bar 19 (D):  D5 D5 D5
    [72, 1.0, 0.80], [69, 0.5, 0.72], [69, 1.5, 0.76],                  // Bar 20 (F):  C5 A4 A4
    [69, 1.0, 0.78], [72, 0.5, 0.74], [76, 1.0, 0.82], [72, 0.5, 0.74], // Bar 21 (Am): A4 C5 E5 C5
    [71, 1.5, 0.80], [68, 0.5, 0.72], [64, 1.0, 0.74],                  // Bar 22 (E):  B4 G#4 E4
    [69, 1.5, 0.82], [72, 0.5, 0.74], [69, 1.0, 0.76],                  // Bar 23 (Am): A4 C5 A4
    [71, 2.5, 0.78], [null, 0.5],                                       // Bar 24 (E):  B4
  ]);
  sway(16, [45, 52, 57]); // Am
  sway(17, [48, 55, 60]); // C
  sway(18, [50, 57, 62]); // D
  sway(19, [41, 48, 53]); // F
  sway(20, [45, 52, 57]); // Am
  sway(21, [40, 47, 56]); // E
  sway(22, [45, 52, 57]); // Am
  sway(23, [40, 47, 56]); // E

  // --- Chunk 4: The Outro Riff (Bars 25–32, beats 72..96) — brings the iconic riff home ---
  arp(24, AM, [45, 52]); // Am
  arp(25, C,  [48, 55]); // C
  arp(26, D,  [50, 57]); // D
  arp(27, F,  [41, 48]); // F
  arp(28, AM, [45, 52]); // Am
  arp(29, E,  [40, 47]); // E
  arp(30, AM, [45, 52]); // Am
  seq(R, 93, [[57, 0.5, 0.74], [60, 0.5, 0.76], [64, 0.5, 0.78], [69, 1.5, 0.84]]); // Bar 32: final Am roll
  push(L, 93, 3.0, [45, 52], 0.62);

  const duration = 96 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], 'House of the Rising Sun',
    gridFromTempo(bpm, 3, duration));
  sc.demo = true;
  sc.bpm = bpm; sc.bpb = 3;
  sc.sheet = { key: 'Am', demo: true };
  const prog = [
    'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E',
    'Am', 'C', 'D', 'F', 'Am', 'C', 'E', 'E',
    'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E',
    'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'Am',
  ];
  sc.chords = prog.map((name, i) => ({ t: at(i * 3), d: +(3 * beat).toFixed(4), name }));
  sc.sections = [
    { t: at(0), name: 'The Riff' },
    { t: at(24), name: 'The Verse' },
    { t: at(48), name: 'The Climb' },
    { t: at(72), name: 'The Outro Riff' },
  ];
  return sc;
}

/** Pachelbel's Canon in C major (100% white keys, 4/4 at 76 BPM, 17 bars — fun backup & duet). */
export function makeCanon() {
  const bpm = 76, { beat, at, push, seq } = helpers(bpm);
  const R = [], L = [];
  const bassCycle = (bar0, style) => {
    const chords = [
      [48, 55, 60], [43, 50, 55],
      [45, 52, 57], [40, 47, 52],
      [41, 48, 53], [48, 55, 60],
      [41, 48, 53], [43, 50, 55],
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
  seq(R, 0, [
    [76, 2, 0.78], [74, 2, 0.74], [72, 2, 0.76], [71, 2, 0.72],
    [69, 2, 0.74], [67, 2, 0.70], [69, 2, 0.74], [71, 2, 0.76],
  ]);
  bassCycle(0, 'half');
  seq(R, 16, [
    [72, 1, 0.76], [76, 1, 0.78], [79, 1, 0.80], [74, 1, 0.74],
    [76, 1, 0.78], [72, 1, 0.74], [71, 1, 0.74], [67, 1, 0.70],
    [69, 1, 0.74], [72, 1, 0.76], [67, 1, 0.72], [76, 1, 0.78],
    [77, 1, 0.78], [72, 1, 0.74], [74, 1, 0.76], [71, 1, 0.74],
  ]);
  bassCycle(16, 'arp');
  const step4 = (b, [a, x, y, z]) => seq(R, b, [[a, 0.5, 0.78], [x, 0.5, 0.68], [y, 0.5, 0.72], [z, 0.5, 0.76]]);
  step4(32, [76, 72, 74, 76]); step4(34, [74, 71, 72, 74]);
  step4(36, [72, 69, 71, 72]); step4(38, [71, 67, 69, 71]);
  step4(40, [69, 65, 67, 69]); step4(42, [67, 64, 65, 67]);
  step4(44, [69, 65, 67, 69]); step4(46, [71, 67, 69, 71]);
  bassCycle(32, 'arp');
  seq(R, 48, [
    [[72, 76], 2, 0.80], [[71, 74], 2, 0.76],
    [[69, 72], 2, 0.78], [[67, 71], 2, 0.74],
    [[65, 69], 2, 0.76], [[64, 67], 2, 0.74],
    [[65, 69], 2, 0.78], [[67, 71], 2, 0.80],
    [[72, 76], 4, 0.84],
  ]);
  bassCycle(48, 'arp');
  push(L, 64, 4, [48, 55, 60], 0.62);

  const duration = 68 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], 'Canon in C - Pachelbel',
    gridFromTempo(bpm, 4, duration));
  sc.demo = true;
  sc.bpm = bpm; sc.bpb = 4;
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

/** Erik Satie's Gymnopédie No. 1 (iPad-friendly arrangement: single-note right hand + 2-note left-hand sway). */
export function makeGymnopedie() {
  const bpm = 74, { beat, at, push, seq } = helpers(bpm);
  const R = [], L = [];
  // Gentle 2-note left-hand waltz (playable on iPad touchscreen, no 4-note stretches!)
  const waltz = (bar, bass, dyad) => {
    const b = bar * 3;
    push(L, b, 2.8, bass, 0.50);
    push(L, b + 1, 1.9, dyad, 0.44);
  };
  const G7 = [59, 66], D7 = [57, 61];
  for (let bar = 0; bar < 16; bar++) {
    if (bar === 12) waltz(bar, 42, [57, 61]);      // F#m7
    else if (bar === 13) waltz(bar, 47, [59, 66]); // Bm
    else if (bar === 14) waltz(bar, 40, [59, 64]); // Em
    else if (bar === 15) waltz(bar, 45, [57, 64]); // A7
    else waltz(bar, bar % 2 === 0 ? 43 : 38, bar % 2 === 0 ? G7 : D7);
  }
  waltz(16, 38, D7);
  seq(R, 12, [
    [null, 1], [78, 1, 0.72], [81, 1, 0.76],
    [79, 1, 0.74], [78, 1, 0.72], [73, 1, 0.70],
    [71, 1, 0.70], [73, 1, 0.72], [74, 1, 0.74],
    [69, 3, 0.74],
    [66, 3, 0.72], [66, 3, 0.70], [66, 3, 0.68], [66, 3, 0.70],
    [null, 1], [78, 1, 0.74], [81, 1, 0.78],
    [79, 1, 0.76], [78, 1, 0.74], [73, 1, 0.72],
    [71, 1, 0.72], [73, 1, 0.74], [74, 1, 0.76],
    [69, 3, 0.74], [73, 3, 0.76],
  ]);

  const duration = 51 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], 'Gymnopédie No. 1 - Satie',
    gridFromTempo(bpm, 3, duration));
  sc.demo = true;
  sc.bpm = bpm; sc.bpb = 3;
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

/** Claude Debussy — Première Arabesque (Deux Arabesques, L. 66 No. 1, E major, 4/4 at 68 BPM, 19 bars).
 *  Authentic Urtext opening section: shimmering triplet waves, iconic E-pentatonic theme, rising climb & return. */
export function makeArabesque() {
  const bpm = 68, { beat, at, push, seq } = helpers(bpm);
  const R = [], L = [];
  const T = 1 / 3;
  const trip = (arr, startBeat, notes, v = 0.72) => {
    notes.forEach((p, k) => { if (p != null) push(arr, startBeat + k * T, T * 0.96, p, v); });
  };
  const eighths = (arr, startBeat, notes, v = 0.56) => {
    notes.forEach((p, k) => { if (p != null) push(arr, startBeat + k * 0.5, 0.48, p, v); });
  };

  // --- Chunk 1: Opening Waves (Bars 1–5, beats 0..20) ---
  // Bar 1: shimmering A6/C# -> E cascade
  trip(L, 0, [61, 64, 69], 0.58);
  trip(R, 1, [73, 76, 78], 0.72);
  trip(R, 2, [80, 75, 71], 0.74);
  trip(L, 3, [68, 63, 59], 0.56);
  // Bar 2: F#m7 -> E cascade
  trip(L, 4, [57, 61, 66], 0.56);
  trip(R, 5, [69, 73, 75], 0.70);
  trip(R, 6, [76, 71, 68], 0.72);
  trip(L, 7, [64, 59, 56], 0.54);
  // Bar 3: F#m7 -> A/E with singing C#5 - F#5 - C#5 line
  push(L, 8, 1.9, 54, 0.56); trip(L, 8, [54, 57, 61], 0.52); trip(L, 9, [66, 69, 61], 0.50);
  push(L, 10, 1.9, 52, 0.54); trip(L, 10, [52, 57, 61], 0.50); trip(L, 11, [66, 69, 61], 0.48);
  seq(R, 8, [[null, 1], [73, 1, 0.74], [78, 1, 0.78], [73, 1.95, 0.74]]);
  // Bar 4: D#m7b5 -> C#m7 rising to A5
  push(L, 12, 1.9, 51, 0.54); trip(L, 12, [51, 57, 61], 0.50); trip(L, 13, [66, 69, 61], 0.48);
  push(L, 14, 1.9, 49, 0.54); trip(L, 14, [49, 57, 64], 0.50); trip(L, 15, [69, 73, 64], 0.48);
  seq(R, 13, [[73, 1, 0.76], [78, 1, 0.80], [81, 1.95, 0.82]]);
  // Bar 5: sweeping B9 arpeggio cresting into G#5 - F#5
  trip(L, 16, [47, 54, 57, 61, 63, 66, 69, 73, 75, 73, 71, 69], 0.54);
  seq(R, 17, [[81, 2 + T, 0.78], [80, T, 0.74], [78, T, 0.72]]);

  // --- Chunk 2: Main Theme (Bars 6–9, beats 20..36) — iconic E-pentatonic triplets over flowing 8ths ---
  // Bar 6 (E)
  eighths(L, 20, [40, 47, 52, 56, 59, 56, 52, 47], 0.54);
  trip(R, 21, [76, 78, 73, 76, 71, 73, 68, 71, 66], 0.74);
  // Bar 7 (C#m7/E)
  eighths(L, 24, [40, 49, 52, 56, 61, 56, 52, 47], 0.54);
  trip(R, 24, [68, 64, 68], 0.72);
  seq(R, 25, [[63, 2, 0.74], [61, 1, 0.70]]);
  // Bar 8 (E)
  eighths(L, 28, [40, 47, 52, 56, 59, 56, 52, 47], 0.54);
  push(R, 28, 0.5, 59, 0.68);
  trip(R, 29, [76, 78, 73, 76, 71, 73, 68, 71, 66], 0.76);
  // Bar 9 (C#m7/E)
  eighths(L, 32, [40, 49, 52, 56, 61, 56, 52, 47], 0.54);
  trip(R, 32, [68, 64, 68], 0.72);
  seq(R, 33, [[63, 2, 0.74], [61, 1, 0.70]]);

  // --- Chunk 3: Rising Glow (Bars 10–13, beats 36..52) ---
  // Bar 10 (F#m7)
  eighths(L, 36, [42, 49, 52, 54, 57, 54, 52, 49], 0.56);
  trip(R, 36, [59, 57, 59], 0.72);
  seq(R, 37, [[61, 1.5, 0.76], [64, 0.5, 0.74], [63, 0.5, 0.72], [64, 0.5, 0.74]]);
  // Bar 11 (C#m7/G#)
  eighths(L, 40, [44, 49, 52, 56, 59, 56, 52, 49], 0.56);
  seq(R, 40, [[61, 1, 0.72], [68, 2, 0.78], [64, 1, 0.74]]);
  // Bar 12 (Amaj7)
  eighths(L, 44, [45, 52, 54, 57, 61, 57, 54, 52], 0.58);
  trip(R, 44, [63, 61, 63], 0.74);
  seq(R, 45, [[64, 1.5, 0.78], [68, 0.5, 0.76], [66, 0.5, 0.74], [68, 0.5, 0.76]]);
  // Bar 13 (F#7/A#)
  eighths(L, 48, [46, 52, 56, 61, 49, 54, 58, 64], 0.58);
  seq(R, 48, [[64, 1, 0.76], [73, 2, 0.80]]);
  trip(R, 51, [70, 73, 70], 0.76);

  // --- Chunk 4: Climax & Return (Bars 14–19, beats 52..76) ---
  // Bar 14 (F#7/E)
  eighths(L, 52, [52, 58, 61, 68, 54, 61, 64, 70], 0.60);
  seq(R, 52, [[68, 1, 0.78], [76, 2, 0.84]]);
  trip(R, 55, [73, 76, 73], 0.80);
  // Bar 15 (F#9/A#)
  eighths(L, 56, [58, 64, 68, 73, 61, 66, 70, 76], 0.60);
  seq(R, 56, [[80, 1.5, 0.86], [78, 0.5, 0.80], [80, 1.5, 0.86], [78, 0.5, 0.80]]);
  // Bar 16 (F#9/A# -> ritardando)
  eighths(L, 60, [58, 64, 68, 73, 61, 66, 70, 76], 0.58);
  seq(R, 60, [[80, 1.5, 0.84], [78, 0.5, 0.78], [80, 0.5, 0.82], [78, 1.0, 0.78], [80, 0.5, 0.80]]);
  // Bar 17: serene return of the opening cascade (A6/C# -> E)
  trip(L, 64, [61, 64, 69], 0.56);
  trip(R, 65, [73, 76, 78], 0.72);
  trip(R, 66, [80, 75, 71], 0.74);
  trip(L, 67, [68, 63, 59], 0.54);
  // Bar 18: F#m7 -> E cascade
  trip(L, 68, [57, 61, 66], 0.54);
  trip(R, 69, [69, 73, 75], 0.70);
  trip(R, 70, [76, 71, 68], 0.72);
  trip(L, 71, [64, 59, 56], 0.52);
  // Bar 19: luminous E major resolution
  push(L, 72, 4.0, [40, 47, 52], 0.58);
  seq(R, 72, [[64, 0.5, 0.70], [68, 0.5, 0.72], [71, 0.5, 0.74], [76, 2.5, 0.80]]);

  const duration = 19 * 4 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], 'Arabesque No. 1 - Debussy',
    gridFromTempo(bpm, 4, duration));
  sc.demo = true;
  sc.bpm = bpm; sc.bpb = 4;
  sc.sheet = { key: 'E', demo: true };
  const chords = [
    'C#m7/A', 'F#m7', 'F#m7', 'D#m7b5', 'B9',
    'E', 'C#m7/E', 'E', 'C#m7/E',
    'F#m7', 'C#m7/G#', 'Amaj7', 'F#7/A#',
    'F#7/E', 'F#9', 'F#9', 'C#m7/A', 'F#m7', 'E',
  ];
  sc.chords = chords.map((name, i) => ({ t: at(i * 4), d: +(4 * beat).toFixed(4), name }));
  sc.sections = [
    { t: at(0), name: 'Opening Waves' },
    { t: at(5 * 4), name: 'Main Theme' },
    { t: at(9 * 4), name: 'Rising Glow' },
    { t: at(13 * 4), name: 'Climax & Return' },
  ];
  return sc;
}

/** Franz Schubert — Minuet in A Major (D. 334, 3/4 at 108 BPM, 32 bars: Minuet in A major + Trio in E major + Da Capo).
 *  100% single-note right-hand melody with crisp 2-note Classical left-hand accompaniment for iPad playability. */
export function makeMinuetA() {
  const bpm = 108, { beat, at, push, seq } = helpers(bpm);
  const R = [], L = [];
  const waltz = (bar, bass, dyad, holdLast = false) => {
    const b = bar * 3;
    push(L, b, 1.0, bass, 0.56);
    if (holdLast) push(L, b + 1, 2.0, dyad, 0.48);
    else { push(L, b + 1, 0.9, dyad, 0.48); push(L, b + 2, 0.9, dyad, 0.44); }
  };
  const arp3 = (bar, [a, b, c]) => {
    const b0 = bar * 3;
    push(L, b0, 1.0, a, 0.54);
    push(L, b0 + 1, 1.0, b, 0.48);
    push(L, b0 + 2, 1.0, c, 0.46);
  };

  // --- Chunk 1: Minuet A (Bars 1–8, beats 0..24) ---
  seq(R, 0, [
    [73, 1, 0.78], [71, 1, 0.74], [69, 1, 0.76], // Bar 1 (A): C#5 B4 A4
    [73, 1, 0.78], [76, 1, 0.82], [74, 1, 0.76], // Bar 2 (D/A): C#5 E5 D5
    [73, 1, 0.78], [71, 1, 0.74], [69, 1, 0.76], // Bar 3 (A): C#5 B4 A4
    [68, 1, 0.74], [71, 1, 0.76], [64, 1, 0.70], // Bar 4 (E): G#4 B4 E4
    [73, 1, 0.78], [71, 1, 0.74], [69, 1, 0.76], // Bar 5 (A): C#5 B4 A4
    [73, 1, 0.78], [76, 1, 0.82], [78, 1, 0.84], // Bar 6 (D): C#5 E5 F#5
    [76, 1, 0.80], [74, 1, 0.76], [73, 1, 0.76], // Bar 7 (E7): E5 D5 C#5
    [71, 2, 0.78], [76, 1, 0.76],                // Bar 8 (E): B4 E5
  ]);
  waltz(0, 45, [52, 57]);
  waltz(1, 45, [54, 57]);
  waltz(2, 45, [52, 57]);
  waltz(3, 40, [52, 56]);
  waltz(4, 45, [52, 57]);
  waltz(5, 50, [54, 57]);
  waltz(6, 52, [56, 59]);
  waltz(7, 40, [52, 56], true);

  // --- Chunk 2: Minuet B (Bars 9–16, beats 24..48) ---
  seq(R, 24, [
    [80, 1, 0.82], [78, 1, 0.78], [76, 1, 0.78], // Bar 9  (E): G#5 F#5 E5
    [74, 1, 0.76], [73, 1, 0.74], [71, 1, 0.74], // Bar 10 (Bm): D5 C#5 B4
    [73, 1, 0.76], [74, 1, 0.78], [76, 1, 0.80], // Bar 11 (A/C#): C#5 D5 E5
    [78, 1, 0.82], [76, 1, 0.78], [75, 1, 0.76], // Bar 12 (B7): F#5 E5 D#5
    [73, 1, 0.78], [71, 1, 0.74], [69, 1, 0.76], // Bar 13 (A): C#5 B4 A4
    [73, 1, 0.78], [76, 1, 0.82], [74, 1, 0.76], // Bar 14 (D): C#5 E5 D5
    [73, 1, 0.76], [71, 1, 0.74], [68, 1, 0.74], // Bar 15 (E7): C#5 B4 G#4
    [69, 3, 0.80],                               // Bar 16 (A): A4
  ]);
  waltz(8,  52, [56, 59]);
  waltz(9,  47, [54, 59]);
  waltz(10, 49, [52, 57]);
  waltz(11, 47, [54, 57]);
  waltz(12, 45, [52, 57]);
  waltz(13, 50, [54, 57]);
  waltz(14, 40, [50, 56]);
  waltz(15, 45, [52, 57], true);

  // --- Chunk 3: Trio in E (Bars 17–24, beats 48..72) — lyrical contrast in E major ---
  seq(R, 48, [
    [68, 1, 0.74], [71, 1, 0.76], [76, 1, 0.80], // Bar 17 (E): G#4 B4 E5
    [75, 1, 0.78], [73, 1, 0.74], [71, 1, 0.74], // Bar 18 (B7): D#5 C#5 B4
    [68, 1, 0.74], [71, 1, 0.76], [76, 1, 0.80], // Bar 19 (E): G#4 B4 E5
    [78, 1, 0.82], [76, 1, 0.78], [75, 1, 0.76], // Bar 20 (B7): F#5 E5 D#5
    [76, 1, 0.80], [80, 1, 0.84], [78, 1, 0.80], // Bar 21 (E): E5 G#5 F#5
    [76, 1, 0.78], [73, 1, 0.76], [69, 1, 0.74], // Bar 22 (A): E5 C#5 A4
    [71, 1, 0.76], [68, 1, 0.74], [66, 1, 0.72], // Bar 23 (E/B -> B7): B4 G#4 F#4
    [64, 2, 0.76], [71, 1, 0.74],                // Bar 24 (E -> E7): E4 B4
  ]);
  arp3(16, [40, 47, 52]);
  arp3(17, [47, 51, 54]);
  arp3(18, [40, 47, 52]);
  arp3(19, [47, 51, 54]);
  arp3(20, [40, 47, 56]);
  arp3(21, [45, 52, 57]);
  arp3(22, [47, 52, 51]);
  waltz(23, 40, [47, 52], true);

  // --- Chunk 4: Minuet Da Capo (Bars 25–32, beats 72..96) ---
  seq(R, 72, [
    [73, 1, 0.78], [71, 1, 0.74], [69, 1, 0.76], // Bar 25 (A)
    [73, 1, 0.78], [76, 1, 0.82], [74, 1, 0.76], // Bar 26 (D/A)
    [73, 1, 0.78], [71, 1, 0.74], [69, 1, 0.76], // Bar 27 (A)
    [68, 1, 0.74], [71, 1, 0.76], [76, 1, 0.80], // Bar 28 (E)
    [73, 1, 0.78], [76, 1, 0.82], [78, 1, 0.84], // Bar 29 (D)
    [76, 1, 0.80], [73, 1, 0.76], [69, 1, 0.76], // Bar 30 (A/E)
    [71, 1, 0.76], [74, 1, 0.78], [68, 1, 0.76], // Bar 31 (E7)
    [69, 3, 0.84],                               // Bar 32 (A)
  ]);
  waltz(24, 45, [52, 57]);
  waltz(25, 45, [54, 57]);
  waltz(26, 45, [52, 57]);
  waltz(27, 40, [52, 56]);
  waltz(28, 50, [54, 57]);
  waltz(29, 52, [57, 61]);
  waltz(30, 40, [50, 56]);
  waltz(31, 45, [52, 57], true);

  const duration = 96 * beat;
  const sc = buildScore([{ name: 'Right hand', notes: R }, { name: 'Left hand', notes: L }], 'Minuet in A Major - Schubert',
    gridFromTempo(bpm, 3, duration));
  sc.demo = true;
  sc.bpm = bpm; sc.bpb = 3;
  sc.sheet = { key: 'A', demo: true };
  const chords = [
    'A', 'D/A', 'A', 'E', 'A', 'D', 'E7', 'E',
    'E', 'Bm', 'A/C#', 'B7', 'A', 'D', 'E7', 'A',
    'E', 'B7', 'E', 'B7', 'E', 'A', 'B7', 'E',
    'A', 'D/A', 'A', 'E', 'D', 'A/E', 'E7', 'A',
  ];
  sc.chords = chords.map((name, i) => ({ t: at(i * 3), d: +(3 * beat).toFixed(4), name }));
  sc.sections = [
    { t: at(0), name: 'Minuet A' },
    { t: at(24), name: 'Minuet B' },
    { t: at(48), name: 'Trio in E' },
    { t: at(72), name: 'Minuet Da Capo' },
  ];
  return sc;
}

export function makeDemo(id = 'prelude') {
  if (id === 'arabesque') return makeArabesque();
  if (id === 'minuet') return makeMinuetA();
  if (id === 'rising') return makeRisingSun();
  if (id === 'canon') return makeCanon();
  if (id === 'gymnopedie') return makeGymnopedie();
  return makePreludeInC();
}

/** Encode a demo score as a Standard MIDI File (Type 1: meta track + Right Hand + Left Hand). */
export function scoreToMidi(score) {
  const ppq = 480;
  const bpm = score.bpm || 120;
  const bpb = score.bpb || 4;
  const usPerBeat = Math.round(60_000_000 / bpm);
  const toTick = (s) => Math.max(0, Math.round((s * bpm / 60) * ppq));
  const enc = new TextEncoder();
  const vlq = (v) => {
    let n = Math.max(0, v | 0);
    const out = [n & 0x7f];
    while ((n >>= 7) > 0) out.push((n & 0x7f) | 0x80);
    return out.reverse();
  };
  const metaText = (type, str) => {
    const b = Array.from(enc.encode(str));
    return [0xff, type, ...vlq(b.length), ...b];
  };
  const trackChunk = (events) => {
    events.sort((a, b) => a.tick - b.tick || a.ord - b.ord);
    const body = [];
    let last = 0;
    for (const e of events) {
      body.push(...vlq(Math.max(0, e.tick - last)), ...e.bytes);
      last = Math.max(last, e.tick);
    }
    body.push(0x00, 0xff, 0x2f, 0x00);
    const len = body.length;
    return [0x4d, 0x54, 0x72, 0x6b, (len >> 24) & 255, (len >> 16) & 255, (len >> 8) & 255, len & 255, ...body];
  };

  const meta = [
    { tick: 0, ord: 0, bytes: metaText(0x03, score.title || 'Demo') },
    { tick: 0, ord: 1, bytes: [0xff, 0x51, 0x03, (usPerBeat >> 16) & 255, (usPerBeat >> 8) & 255, usPerBeat & 255] },
    { tick: 0, ord: 2, bytes: [0xff, 0x58, 0x04, bpb, 2, 24, 8] },
  ];
  if (score.sheet?.key) meta.push({ tick: 0, ord: 3, bytes: metaText(0x01, `midi_maker:key=${score.sheet.key}`) });
  for (const s of score.sections || []) {
    meta.push({ tick: 0, ord: 4, bytes: metaText(0x01, `midi_maker:section=${s.t.toFixed(3)}:${s.name}`) });
  }
  for (const c of score.chords || []) {
    meta.push({ tick: 0, ord: 5, bytes: metaText(0x01, `midi_maker:chord=${c.t.toFixed(3)}:${c.d.toFixed(3)}:${c.name}`) });
  }

  const handTrack = (name, ch, hand) => {
    const ev = [{ tick: 0, ord: 0, bytes: metaText(0x03, name) }];
    for (const n of score.notes) {
      if (n.hand !== hand) continue;
      const t0 = toTick(n.t), t1 = Math.max(t0 + 1, toTick(n.t + n.d));
      const p = Math.max(0, Math.min(127, Math.round(n.p)));
      const vel = Math.max(1, Math.min(127, Math.round((n.v ?? 0.72) * 127)));
      ev.push({ tick: t0, ord: 2, bytes: [0x90 | ch, p, vel] });
      ev.push({ tick: t1, ord: 1, bytes: [0x80 | ch, p, 0] });
    }
    return trackChunk(ev);
  };

  const tracks = [trackChunk(meta), handTrack('Right Hand', 0, 'R'), handTrack('Left Hand', 1, 'L')];
  const hdr = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks.length, (ppq >> 8) & 255, ppq & 255];
  return new Uint8Array([...hdr, ...tracks.flat()]);
}
