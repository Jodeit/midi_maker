// The song's own beat and time signature (beats.js): synthetic "transcriptions" with a drifting tempo and sloppy
// timing, in 4/4 and in 3/4, must come back with the right beats, beats per bar and bar 1.
import assert from 'node:assert/strict';
import { onsetCurve, tempoOf, trackBeats, detectMeter, barGrid, regrid, gridKind, withMeter, barLengthOf } from '../docs/player/beats.js';

// a seeded random, so the test always sees the same song
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const jit = (ms) => (rnd() - 0.5) * 2 * ms / 1000;

/** A song: true beat times (tempo drifting), and notes with timing slop. */
function song({ bpm, bpb, bars, pickup = 0, style }) {
  const beats = [];
  let t = 0.8;
  const total = bars * bpb + pickup;
  for (let i = 0; i < total; i++) {
    beats.push(t);
    const drift = 1 + 0.04 * Math.sin(i / 9); // ±4 %
    t += (60 / bpm) * drift;
  }
  const notes = [];
  const add = (t0, d, p, v) => notes.push({ t: Math.max(0, t0 + jit(20)), d, p, v, hand: p < 60 ? 'L' : 'R' });
  const prog = [[48, 52, 55], [53, 57, 60], [55, 59, 62], [45, 48, 52]]; // C F G Am
  for (let i = 0; i < total; i++) {
    const k = i - pickup; // beat in the bar (pickup beats are negative)
    const bar = Math.floor(k / bpb), inBar = ((k % bpb) + bpb) % bpb;
    const ch = prog[((bar % 4) + 4) % 4];
    const len = (beats[i + 1] ?? beats[i] + 0.6) - beats[i];
    if (style === 'waltz') {
      if (inBar === 0 && k >= 0) add(beats[i], len * 0.9, ch[0] - 12, 0.85);
      else if (k >= 0) for (const p of ch) add(beats[i], len * 0.5, p + 12, 0.45);
    } else {
      if (k >= 0 && (inBar === 0 || inBar === 2)) add(beats[i], len * 1.8, ch[0] - 12, inBar ? 0.6 : 0.8);
      if (k >= 0) for (const p of ch) add(beats[i], len * 0.4, p + 12, 0.45);
    }
    // a tune in eighths, same loudness everywhere
    add(beats[i], len / 2, 72 + ((i * 3) % 7), 0.6);
    if (rnd() < 0.6) add(beats[i] + len / 2, len / 2, 74 + ((i * 5) % 5), 0.55);
  }
  notes.sort((a, b) => a.t - b.t);
  const duration = beats[beats.length - 1] + 1.5;
  return { beats, notes, duration };
}

/** Share of true beats with a found beat within 70 ms. */
function hitRate(truth, found) {
  let hit = 0;
  for (const t of truth) if (found.some((f) => Math.abs(f - t) < 0.07)) hit++;
  return hit / truth.length;
}

// 4/4 pop at 96 bpm
{
  const s = song({ bpm: 96, bpb: 4, bars: 32, style: 'pop' });
  const env = onsetCurve(s.notes, s.duration);
  const per = tempoOf(env);
  assert.ok(Math.abs(60 * 50 / per - 96) < 6, `tempo ${60 * 50 / per}`);
  const found = trackBeats(env, per);
  assert.ok(hitRate(s.beats, found) > 0.9, `4/4 beats hit ${hitRate(s.beats, found)}`);
  const m = detectMeter(s.notes, s.beats);
  assert.equal(m.bpb, 4, `4/4: three ${m.three} four ${m.four}`);
  assert.equal(m.phase, 0);
}

// 3/4 waltz at 132 bpm, with a one-beat pickup: bar 1 starts on the 2nd beat
{
  const s = song({ bpm: 132, bpb: 3, bars: 32, pickup: 1, style: 'waltz' });
  const env = onsetCurve(s.notes, s.duration);
  const found = trackBeats(env, tempoOf(env));
  assert.ok(hitRate(s.beats, found) > 0.9, `3/4 beats hit ${hitRate(s.beats, found)}`);
  const m = detectMeter(s.notes, s.beats);
  assert.equal(m.bpb, 3, `3/4: three ${m.three} four ${m.four}`);
  assert.equal(m.phase, 1, 'bar 1 after the pickup');
}

// regrid: a made-up steady grid (one tempo, 4/4, notes off its grid) is replaced
{
  const s = song({ bpm: 132, bpb: 3, bars: 24, style: 'waltz' });
  const fake = barGrid(Array.from({ length: 200 }, (_, i) => i * 60 / 90), 4, 0);
  const score = { title: 'w', notes: s.notes, duration: s.duration, ...fake, midi: { sigs: ['4/4'], tempos: 1, onGrid: 0.2 } };
  assert.equal(gridKind(score), 'none');
  const r = regrid(score);
  assert.equal(r.meter.bpb, 3);
  assert.equal(barLengthOf(r), 3);
  assert.ok(hitRate(s.beats, r.beats.map((b) => b.t)) > 0.9);
  // bars sit on the waltz's downbeats (the bass notes)
  const downs = r.bars.map((b) => b.t).filter((t) => t > 1 && t < s.duration - 2);
  const bassAt = s.notes.filter((n) => n.p < 48).map((n) => n.t);
  const onBass = downs.filter((t) => bassAt.some((b) => Math.abs(b - t) < 0.08)).length;
  assert.ok(onBass / downs.length > 0.85, `bars on the bass ${onBass}/${downs.length}`);
  // the grid covers the song from the start
  assert.ok(r.beats[0].t < 0.6 && r.beats[r.beats.length - 1].t >= s.duration - 0.5);

  // your own time signature on top: 4 to a bar, moved by a beat
  const o = withMeter(r, { bpb: 4, shift: 1 });
  assert.equal(barLengthOf(o), 4);
  assert.equal(o.beats.length, r.beats.length);
  const first = r.beats.findIndex((b) => b.down);
  assert.ok(o.beats[first + 1].down);
}

// grids that are kept
assert.equal(gridKind({ sheet: {}, notes: [] }), 'kept');
assert.equal(gridKind({ notes: [], midi: { sigs: ['3/4'], tempos: 1, onGrid: 0 } }), 'kept');
assert.equal(gridKind({ notes: [], midi: { sigs: ['4/4'], tempos: 1, onGrid: 0.97 } }), 'kept', 'written music');
assert.equal(gridKind({ notes: [], midi: { sigs: [], tempos: 300, onGrid: 0.1 } }), 'beats', 'Mac-made: beats from the recording');
console.log('beats ok');
