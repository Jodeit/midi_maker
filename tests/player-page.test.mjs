// The score page (page.js): whole bars to a line, 4 to a line on an iPad, a new line where a part starts, and
// taps that land on the right bar. Also: a pickup before bar 1 is engraved (staff.js), not dropped.
import assert from 'node:assert/strict';
import { engrave } from '../docs/player/staff.js';
import { pageLayout, pageHit, pageLyricWords } from '../docs/player/page.js';
import { barGrid } from '../docs/player/beats.js';

// 3/4 at 120 bpm, a one-beat pickup, then 20 bars of three quarter notes
const bt = Array.from({ length: 64 }, (_, i) => i * 0.5);
const g = barGrid(bt, 3, 1);
const notes = [];
for (let i = 0; i < 61; i++) notes.push({ t: bt[i], d: 0.45, p: 72 + (i % 5), v: 0.6, hand: 'R' }, { t: bt[i], d: 0.45, p: 48, v: 0.6, hand: 'L' });
const score = { title: 't', notes, duration: 31, ...g };
const eng = engrave(score, { pc: 0, minor: false, sig: 0 }, 3);
assert.equal(eng.staves.R[0].b, 0, 'the pickup note is engraved');
assert.equal(eng.staves.R[0].kind, 'chord');

const P = pageLayout(eng, 1180, [8]); // a part starts at bar index 8 (bar 9)
assert.ok(P.bars[0].pickup, 'pickup bar first');
const counts = P.systems.map((s) => P.bars.slice(s.k0, s.k1).filter((b) => !b.pickup).length);
assert.ok(counts.every((c) => c <= 8), 'at most 8 bars to a line: ' + counts);
assert.ok([4, 8].includes(counts[0]), 'phrases line up: ' + counts);
assert.ok(P.systems.some((s) => P.bars[s.k0].i === 8), 'a new line where the part starts');
for (let i = 1; i < P.systems.length; i++) assert.ok(P.systems[i].y >= P.systems[i - 1].y + P.systems[i - 1].h, 'lines do not overlap');
assert.ok(P.systems.every((s) => s.x1 <= 1180 + 1e-6), 'lines fit the page');

// a tap in the middle of the 3rd bar of the first line
const s0 = P.systems[0];
const hit = pageHit(P, s0.xn + (s0.x1 - s0.xn) * (2.5 / (counts[0] + 0.33)), s0.trebleTop + 10);
assert.ok(hit && P.bars[hit.k].n >= 2 && P.bars[hit.k].n <= 3, 'tap lands on bar ' + P.bars[hit?.k]?.n);
assert.equal(pageHit(P, 50, -100), null);

// With lyrics enabled, pageLayout reserves a wider inter-staff lyric lane and pageLyricWords maps beat positions
const PL = pageLayout(eng, 1180, [8], { hasLyrics: true });
assert.ok(PL.systems[0].bassTop - PL.systems[0].trebleTop > P.systems[0].bassTop - P.systems[0].trebleTop, 'lyrics reserve inter-staff lane');
assert.ok(PL.systems[0].lyricY > PL.systems[0].trebleTop + 4 * PL.s && PL.systems[0].lyricY < PL.systems[0].bassTop, 'lyricY sits between treble and bass');
const lyr = [
  { t: 1.0, end: 3.0, text: 'Slow down you crazy child', parts: [{ t: 1.0, text: 'Slow ' }, { t: 1.5, text: 'down ' }, { t: 2.0, text: 'you ' }, { t: 2.4, text: 'crazy ' }, { t: 2.8, text: 'child' }] },
];
const pw = pageLyricWords(lyr, score.beats);
assert.equal(pw.length, 5);
assert.equal(pw[0].text, 'Slow');
assert.ok(Math.abs(pw[0].b - 2.0) < 0.05 && pw[4].b > pw[0].b, 'words mapped to ascending beat positions');
console.log('page ok');
