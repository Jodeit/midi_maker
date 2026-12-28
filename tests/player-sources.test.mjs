// Which instrument each note came from (sources.js): each note goes to the separated part loudest at its pitch.
import assert from 'node:assert/strict';
import { attributeSources, sourceCounts, SOURCES, SOURCE_COLORS, SOURCE_NAME } from '../docs/player/sources.js';

const RATE = 32000, LEN = 6 * RATE;
const freq = (p) => 440 * 2 ** ((p - 69) / 12);
// a part that plays pitch p from a to b seconds (with two overtones), silent otherwise
function part(spans) {
  const x = new Int16Array(LEN);
  for (const [p, a, b] of spans) for (let i = a * RATE; i < b * RATE; i++) {
    const t = i / RATE, f = freq(p);
    x[i] += Math.round(6000 * Math.sin(2 * Math.PI * f * t) + 2000 * Math.sin(4 * Math.PI * f * t) + 1000 * Math.sin(6 * Math.PI * f * t));
  }
  return x;
}
const noise = () => Int16Array.from({ length: LEN }, () => Math.round((Math.random() - 0.5) * 300));
const parts = {
  vocals: part([[72, 0, 2], [74, 4, 6]]), // C5, then D5
  guitar: part([[52, 2, 4], [55, 0, 2]]), // E3, under the singing a G3
  bass: part([[36, 0, 6]]),               // C2 throughout
  piano: noise(), other: noise(), drums: noise(),
};
const notes = [
  { t: 0.2, d: 0.5, p: 72 }, { t: 1.0, d: 0.5, p: 55 }, { t: 2.2, d: 0.5, p: 52 },
  { t: 3.0, d: 1.0, p: 36 }, { t: 4.5, d: 0.4, p: 74 }, { t: 5.0, d: 0.4, p: 62 }, // D4: the singer's D5 an octave down
];
assert.equal(await attributeSources(notes, parts, RATE), true);
assert.deepEqual(notes.map((n) => n.src), ['vocals', 'guitar', 'guitar', 'bass', 'vocals', 'vocals']);
assert.deepEqual(sourceCounts(notes), { vocals: 3, guitar: 2, bass: 1 });

// no parts: nothing changes
const plain = [{ t: 0, d: 1, p: 60 }];
assert.equal(await attributeSources(plain, {}, RATE), false);
assert.equal(plain[0].src, undefined);

// Every instrument source has a label and dark/light/dim colors
for (const s of SOURCES) {
  assert.ok(SOURCE_NAME[s], 'name for ' + s);
  for (const k of ['dark', 'darkDim', 'light', 'lightDim']) assert.match(SOURCE_COLORS[k][s], /^#[0-9a-f]{6}$/i, `${k}.${s}`);
}
console.log('sources ok');
