// Learning path: the order most piano methods and exam boards (ABRSM, RCM, Faber, Alfred) teach in.
// First reading: middle C, the bass clef, both clefs, ledger lines. Then one key at a time around the circle
// of fifths, each adding one sharp or flat: C, G, F, D, B♭, A, E♭, E, A♭, B, D♭, F♯. For each key: its scale
// with the usual fingering (right hand, left hand, then together), its three main chords, the six chords most
// songs use, three ways to play them, moving them around the keyboard, then reading in it.
// Once your hand knows a scale, a key signature is no longer a list to remember: your fingers already sit on
// the right black keys.
import { buildScore, gridFromTempo } from './score.js';
import { makeDrill } from './drill.js';
import { spell } from './learn.js';

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
// standard one-octave fingerings, going up (going down is the same, backwards)
const C_TYPE = { R: [1, 2, 3, 1, 2, 3, 4, 5], L: [5, 4, 3, 2, 1, 3, 2, 1] };
const FLAT_TYPE_L = [3, 2, 1, 4, 3, 2, 1, 3];
export const KEYS = [
  { id: 'C', pc: 0, sig: 0, name: 'C major', fing: C_TYPE },
  { id: 'G', pc: 7, sig: 1, name: 'G major', fing: C_TYPE },
  { id: 'F', pc: 5, sig: -1, name: 'F major', fing: { R: [1, 2, 3, 4, 1, 2, 3, 4], L: C_TYPE.L } },
  { id: 'D', pc: 2, sig: 2, name: 'D major', fing: C_TYPE },
  { id: 'Bb', pc: 10, sig: -2, name: 'B♭ major', fing: { R: [4, 1, 2, 3, 1, 2, 3, 4], L: FLAT_TYPE_L } },
  { id: 'A', pc: 9, sig: 3, name: 'A major', fing: C_TYPE },
  { id: 'Eb', pc: 3, sig: -3, name: 'E♭ major', fing: { R: [3, 1, 2, 3, 4, 1, 2, 3], L: FLAT_TYPE_L } },
  { id: 'E', pc: 4, sig: 4, name: 'E major', fing: C_TYPE },
  { id: 'Ab', pc: 8, sig: -4, name: 'A♭ major', fing: { R: [3, 4, 1, 2, 3, 1, 2, 3], L: FLAT_TYPE_L } },
  { id: 'B', pc: 11, sig: 5, name: 'B major', fing: { R: C_TYPE.R, L: [4, 3, 2, 1, 4, 3, 2, 1] } },
  { id: 'Db', pc: 1, sig: -5, name: 'D♭ major', fing: { R: [2, 3, 1, 2, 3, 4, 1, 2], L: FLAT_TYPE_L } },
  { id: 'Fs', pc: 6, sig: 6, name: 'F♯ major', fing: { R: [2, 3, 4, 1, 2, 3, 1, 2], L: [4, 3, 2, 1, 3, 2, 1, 4] } },
];
const SHARPS = ['F♯', 'C♯', 'G♯', 'D♯', 'A♯', 'E♯'], FLATS = ['B♭', 'E♭', 'A♭', 'D♭', 'G♭', 'C♭'];
// minor keys share a signature with the major key a minor third up (A minor = C major)
const MINOR_OF = { C: 'A', G: 'E', F: 'D', D: 'B', Bb: 'G', A: 'F♯', Eb: 'C', E: 'C♯', Ab: 'F', B: 'G♯', Db: 'B♭', Fs: 'D♯' };

/** The sharps or flats of a key, e.g. ['B♭', 'E♭']. */
export const accidentals = (k) => (k.sig > 0 ? SHARPS.slice(0, k.sig) : FLATS.slice(0, -k.sig));

/** How to know (and remember) this key's signature, in a few sentences. */
export function keyLesson(k) {
  const acc = accidentals(k), n = acc.length;
  if (!n) return 'No sharps or flats: all white keys. Every scale and key after this one adds one sharp or one flat.';
  const what = `${n} ${k.sig > 0 ? 'sharp' : 'flat'}${n > 1 ? 's' : ''}: ${acc.join(' ')}.`;
  const letters = acc.map((a) => a[0]);
  const every = `Every ${letters.join(', every ')} you see is played ${k.sig > 0 ? 'sharp' : 'flat'} (the black key${n > 1 ? 's' : ''} next to it), in every octave, unless a ♮ in that bar says otherwise.`;
  let rule;
  if (k.sig > 0) rule = `How to tell the key from the sharps: the last sharp (${acc[n - 1]}) is one key below the key's name, ${k.name.split(' ')[0]}.`;
  else if (n === 1) rule = 'One flat (B♭) is always F major: just remember that one.';
  else rule = `How to tell the key from the flats: the second-to-last flat (${acc[n - 2]}) is the key's name.`;
  const order = k.sig > 0
    ? 'Sharps always come in the same order, F C G D A E B ("Father Charles Goes Down And Ends Battle").'
    : 'Flats always come in the same order, B E A D G C F (the sharps backwards: "BEAD Greatest Common Factor").';
  const extra = k.id === 'Db' ? ' D♭ major uses all five black keys, plus F and C. Rule of thumb: if a black key is next to the note, play the black key.'
    : k.id === 'Fs' ? ' E♯ is the white key F: same key, a different name so every letter appears once.'
    : k.id === 'B' ? ' B major uses all five black keys too (as sharps), plus B and E.' : '';
  const minor = ` ${MINOR_OF[k.id]} minor uses the same signature.`;
  return `${what} ${every} ${rule} ${order}${extra}${minor}`;
}

/** Steps: reading first, then for each key a scale per hand, both hands, its chords and what to do with them, and reading in it. */
const READING = [
  { id: 'read1', title: 'Middle C, right hand', how: 'Notes from middle C up to G on the treble staff. Thumb on middle C, one finger per key.', drill: 1 },
  { id: 'read2', title: 'Bass clef, left hand', how: 'C to G below middle C. Little finger on that C.', drill: 2 },
  { id: 'read3', title: 'Both clefs', how: 'Notes jump between the treble and bass staff.', drill: 3 },
  { id: 'read4', title: 'Ledger lines', how: 'The whole staff and the short lines above and below it.', drill: 4 },
];
const KEY_STEPS = [
  { kind: 'scaleR', title: 'Scale, right hand', how: 'One octave up and down, twice. Follow the finger numbers: the thumb tucks under, the hand crosses over.' },
  { kind: 'scaleL', title: 'Scale, left hand', how: 'Same scale an octave lower. The left hand crosses over going up and the thumb tucks under going down.' },
  { kind: 'scaleB', title: 'Scale, hands together', how: 'Both hands, an octave apart. The thumbs tuck under at different places: go slowly.' },
  { kind: 'chords', title: 'Main chords', how: 'The three chords most songs in this key are built on (I, IV and V), with the right hand moving as little as it can.' },
  { kind: 'six', title: 'The six chords', how: 'Most songs use only these: 1, 4 and 5 (major), 2m, 3m and 6m (minor). Hold each one, listen to it ring, and hear what changes when the next one comes.' },
  { kind: 'ways', title: 'Three ways to play', how: 'The same four chords (1, 5, 6m, 4) three times: all together, one note after another, then back and forth between the thumb and the rest.' },
  { kind: 'travel', title: 'Same chord, new places', how: 'Each chord climbs the keyboard: same three notes, a different one at the bottom each time. Look for the next shape before you move.' },
  { kind: 'read', title: 'Read in this key', how: 'Random notes with this key signature. Say the sharps or flats to yourself before you start.' },
];

export const STEPS = [
  ...READING.map((s) => ({ ...s, group: 'reading' })),
  ...KEYS.flatMap((k) => KEY_STEPS.map((s) => ({ ...s, id: k.id + ':' + s.kind, key: k, group: k.id }))),
];
export const PASS = 90; // % of notes right the first time

/** Your results: step id -> best % right first time. */
export function loadProgress(store) {
  try { return JSON.parse(store['player.path'] || '{}'); } catch { return {}; }
}
export function saveResult(store, id, pct) {
  const p = loadProgress(store);
  if (pct > (p[id] ?? -1)) { p[id] = pct; try { store['player.path'] = JSON.stringify(p); } catch {} }
  return p;
}
export const passed = (p, id) => (p[id] ?? 0) >= PASS;
/** The first step you haven't passed yet (null when you've done them all). */
export const nextStep = (p) => STEPS.find((s) => !passed(p, s.id)) || null;
/** The path's key with this signature (sig from learn.js detectKey), for linking a song to its key's steps. */
export const keyForSig = (sig) => KEYS.find((k) => k.sig === sig) || (sig === -6 ? KEYS.find((k) => k.sig === 6) : null);

/** Pitches of a key's scale, one octave from its tonic in [lo, lo + 11]. */
function octave(k, lo) {
  const t = lo + ((k.pc - lo) % 12 + 12) % 12;
  return MAJOR.map((x) => t + x).concat(t + 12);
}

/** A practice score for one step (Wait for me plays it at your pace). sc.drill = the step id. */
export function makeStep(id, { rnd = Math.random } = {}) {
  const st = STEPS.find((s) => s.id === id);
  if (!st) throw new Error('No such step: ' + id);
  if (st.drill) return tag(makeDrill(st.drill, { rnd }), st);
  const k = st.key;
  if (st.kind === 'read') {
    const lv = { id: st.id, label: k.name, R: [57, 79], L: [41, 62], alternate: true };
    const sc = makeDrill(lv, { rnd, tonic: k.pc });
    return tag(sc, st);
  }
  const bpm = 72, beat = 60 / bpm;
  const R = [], L = [], chords = [];
  let t = 4 * beat; // a bar of room before the first note
  if (st.kind.startsWith('scale')) {
    const up = (lo) => octave(k, lo);
    const twice = (a) => [...a, ...[...a].reverse().slice(1), ...a.slice(1), ...[...a].reverse().slice(1)]; // up, down, up, down
    const run = (ps, f) => { const fs = twice(f); return twice(ps).map((p, i, a) => ({ p, f: fs[i], last: i === a.length - 1 })); };
    const parts = [];
    if (st.kind !== 'scaleL') parts.push(['R', run(up(60), k.fing.R)]);
    if (st.kind !== 'scaleR') parts.push(['L', run(up(48), k.fing.L)]);
    for (const [hand, seq] of parts) {
      const arr = hand === 'R' ? R : L;
      seq.forEach((x, i) => arr.push({ t: t + i * beat, d: (x.last ? 4 : 1) * beat * 0.9, p: x.p, v: 0.7, fix: x.f }));
    }
    t += (parts[0][1].length + 3) * beat;
  } else if (st.kind !== 'chords') {
    t = chordStep(st.kind, k, t, beat, R, L, chords);
  } else { // chords: I IV I V I, the I-IV-I-V-I "cadence" with the right hand barely moving
    const r = 60 + ((k.pc - 60) % 12 + 12) % 12 - (k.pc > 7 ? 12 : 0); // tonic from G3 up to G4
    const lRoot = r - 12;
    const prog = [
      { rh: [r, r + 4, r + 7], f: [1, 3, 5], lh: lRoot, lf: 1 }, // I
      { rh: [r, r + 5, r + 9], f: [1, 4, 5], lh: lRoot - 7, lf: 5 }, // IV, 2nd inversion
      { rh: [r, r + 4, r + 7], f: [1, 3, 5], lh: lRoot, lf: 1 }, // I
      { rh: [r - 1, r + 2, r + 7], f: [1, 2, 5], lh: lRoot - 5, lf: 4 }, // V, 1st inversion
      { rh: [r, r + 4, r + 7], f: [1, 3, 5], lh: lRoot, lf: 1 }, // I
    ];
    for (let rep = 0; rep < 2; rep++) {
      prog.forEach((c, i) => {
        chords.push({ t, d: (i === prog.length - 1 ? 4 : 2) * beat, name: chordName(k, [0, 5, 0, 7, 0][i], false) });
        const d = (i === prog.length - 1 ? 4 : 2) * beat;
        c.rh.forEach((p, j) => R.push({ t, d: d * 0.92, p, v: 0.65, fix: c.f[j] }));
        L.push({ t, d: d * 0.92, p: c.lh, v: 0.6, fix: c.lf });
        t += d;
      });
    }
  }
  const duration = Math.max(...[...R, ...L].map((n) => n.t + n.d));
  const tracks = [];
  if (R.length) tracks.push({ name: 'Right hand', notes: R });
  if (L.length) tracks.push({ name: 'Left hand', notes: L });
  const sc = buildScore(tracks, `${k.name} · ${st.title}`, gridFromTempo(bpm, 4, duration));
  if (chords.length) sc.chords = chords;
  return tag(sc, st);
}
// the six chords: semitones above the key's note, and whether it's minor
const CHORDS = { 1: [0, false], 4: [5, false], 5: [7, false], '2m': [2, true], '3m': [4, true], '6m': [9, true] };
const chordName = (k, up, minor) => spell(k.pc + up, k.sig < 0) + (minor ? 'm' : '');
/** The steps about using chords (six, ways, travel): adds their notes and chord names from t on, returns the end. */
function chordStep(kind, k, t, beat, R, L, chords) {
  const at = (pc, lo) => lo + ((pc - lo) % 12 + 12) % 12; // the note of that name in [lo, lo + 11]
  const hit = (ps, f, beats) => ps.forEach((p, j) => R.push({ t, d: beats * beat * 0.92, p, v: 0.65, fix: f[j] }));
  const begin = (num, beats) => { // the chord's name and its root in the left hand
    const [up, minor] = CHORDS[num];
    chords.push({ t, d: beats * beat, name: chordName(k, up, minor) });
    L.push({ t, d: beats * beat * 0.92, p: at(k.pc + up, 41), v: 0.6 });
  };
  if (kind === 'six') { // a bar each, in the plain shape: root at the bottom, skip a key, skip a key
    const r = at(k.pc, 55);
    for (const num of ['1', '4', '5', '1', '2m', '3m', '6m', '1']) {
      const [up, minor] = CHORDS[num];
      begin(num, 4);
      hit([r + up, r + up + (minor ? 3 : 4), r + up + 7], [1, 3, 5], 4);
      t += 4 * beat;
    }
  } else if (kind === 'ways') { // 1 5 6m 4 with the hand hardly moving: together, broken, back and forth
    const r = at(k.pc, 56);
    const prog = [
      ['1', [r, r + 4, r + 7], [1, 3, 5]],
      ['5', [r - 1, r + 2, r + 7], [1, 2, 5]],
      ['6m', [r, r + 4, r + 9], [1, 2, 5]],
      ['4', [r, r + 5, r + 9], [1, 3, 5]],
    ];
    for (const way of ['block', 'broken', 'back']) for (const [num, ps, f] of prog) {
      begin(num, 4);
      if (way === 'block') { hit(ps, f, 4); t += 4 * beat; continue; }
      const groups = way === 'broken' ? [[0], [1], [2], [1]] : [[0], [1, 2], [0], [1, 2]];
      for (const gr of groups) { hit(gr.map((i) => ps[i]), gr.map((i) => f[i]), 1); t += beat; }
    }
    begin('1', 4); hit(...prog[0].slice(1), 4); t += 4 * beat;
  } else { // travel: root at the bottom, then the next note up, and so on to the same shape an octave higher
    for (const num of ['1', '4', '5', '6m']) {
      const [up, minor] = CHORDS[num], r = at(k.pc + up, 55), tri = [r, r + (minor ? 3 : 4), r + 7];
      begin(num, 8);
      for (let i = 0; i < 4; i++) {
        hit([0, 1, 2].map((j) => tri[(i + j) % 3] + 12 * Math.floor((i + j) / 3)), i === 1 ? [1, 2, 5] : [1, 3, 5], 2);
        t += 2 * beat;
      }
    }
  }
  return t;
}
function tag(sc, st) {
  sc.demo = true; // not a song: no chord sheets, no resume point
  sc.drill = st.id;
  sc.path = st.id;
  if (st.key) { sc.sheet = { key: st.key.name.replace(' major', ''), path: true }; sc.title = `${st.key.name} · ${st.title}`; }
  else sc.title = `Reading · ${st.title}`;
  return sc;
}
