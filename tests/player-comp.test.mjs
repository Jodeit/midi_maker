// "Follow the song" chord parts (comp.js): the chord part hits where the recording hits, block chords where the
// song plays chords, broken chords only where the song picks out chord tones.
import assert from 'node:assert/strict';
import { analyzeGroove, onsetEnvelope } from '../docs/player/comp.js';
import { arrangeTimed, arrange, parseSheet, transposeName } from '../docs/player/import-chords.js';

// 4/4 at 120 bpm, 16 bars; bar k starts at 2k s
const beats = []; for (let i = 0; i < 64; i++) beats.push({ t: i * 0.5, down: i % 4 === 0 });
const chords = []; for (let k = 0; k < 16; k++) chords.push({ name: ['C', 'G', 'Am', 'F'][k % 4], t: k * 2, d: 2 });
const offsets = (notes) => [...new Set(notes.map((n) => +(((n.t % 2) / 0.125).toFixed(0))))].sort((a, b) => a - b);

// a song strumming on 1, the "and" of 2, and 4 (sixteenth slots 0, 6, 12), with a bass on 1 and 3
const strum = [];
for (let k = 0; k < 16; k++) {
  for (const o of [0, 6, 12]) for (const p of [60, 64, 67]) strum.push({ t: k * 2 + o * 0.125, d: 0.3, p, v: 0.7 });
  for (const o of [0, 8]) strum.push({ t: k * 2 + o * 0.125, d: 0.5, p: 36, v: 0.8 });
}
let g = analyzeGroove(strum, beats);
let a = arrangeTimed(chords, { style: 'song', groove: g });
const R = a.tracks[0].notes, L = a.tracks[1].notes;
assert.deepEqual(offsets(R), [0, 6, 12], 'right hand hits where the song strums');
assert.deepEqual(offsets(L), [0, 8], 'bass where the song\'s bass plays');
// every hit is a whole chord (block), held until the next one
const at = (t) => R.filter((n) => Math.abs(n.t - t) < 1e-6);
assert.equal(at(2.75).length, 3);
assert.ok(at(2)[0].d > 0.6 && at(2)[0].d < 0.75, 'held to the next hit');

// a song picking out chord tones in eighths (an arpeggio): broken chords following its shape
const pick = [];
for (let k = 0; k < 16; k++) [48, 55, 64, 67, 72, 67, 64, 55].forEach((p, i) => pick.push({ t: k * 2 + i * 0.25, d: 0.25, p, v: 0.6 }));
g = analyzeGroove(pick, beats);
a = arrangeTimed(chords, { style: 'song', groove: g });
const RB = a.tracks[0].notes.filter((n) => n.t >= 4 && n.t < 6);
assert.ok(RB.length >= 6, 'many single notes');
assert.ok(new Set(RB.map((n) => n.t)).size === RB.length, 'one note at a time');

// no groove (no song): falls back to a plain pattern instead of failing
assert.ok(arrangeTimed(chords, { style: 'song' }).tracks[0].notes.length > 0);

// the onset envelope peaks at clicks
const rate = 32000, x = new Int16Array(rate * 2);
for (const t of [0.5, 1.0, 1.5]) for (let i = 0; i < 200; i++) x[Math.round(t * rate) + i] = Math.round(20000 * Math.sin(i * 0.7) * (1 - i / 200));
const e = onsetEnvelope(x, rate);
const peak = (t) => Math.max(...e.env.slice(Math.round(t / e.hop) - 3, Math.round(t / e.hop) + 3));
assert.ok(peak(1.0) > 0.5 && peak(0.75) < 0.1, 'onset at the click, quiet between');
// chord names: the tab's own (label) next to what the piano plays with the capo (name)
assert.equal(transposeName('C/E', 2), 'D/F#');
assert.equal(transposeName('Am7', 0), 'Am7');
const capo = arrange(parseSheet('Capo: 2\nG  D  Em  C\nla la la'), {});
assert.deepEqual(capo.chords.map((c) => c.label + '/' + c.name), ['G/A', 'D/E', 'Em/F#m', 'C/D']);
const lab = arrangeTimed([{ name: 'G', t: 0, d: 2 }], { capo: 2, useCapo: true });
assert.equal(lab.chords[0].label, 'G'); assert.equal(lab.chords[0].name, 'A');
console.log('player-comp ok');
