// Reading drill: random rounds and their score.
import assert from 'node:assert/strict';
import { makeDrill, DrillScore, LEVELS } from '../docs/player/drill.js';
import { engrave } from '../docs/player/staff.js';

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (const lv of LEVELS) {
  const sc = makeDrill(lv.id, { rnd });
  assert.equal(sc.drill, lv.id);
  assert.ok(sc.notes.length >= 32, `level ${lv.id} has a round of notes`);
  for (const n of sc.notes) {
    const [lo, hi] = lv[n.hand];
    assert.ok(n.p >= lo && n.p <= hi, `level ${lv.id}: ${n.p} in ${n.hand} range`);
  }
  if (!lv.R) assert.ok(sc.notes.every((n) => n.hand === 'L'));
  if (!lv.L) assert.ok(sc.notes.every((n) => n.hand === 'R'));
  if (!lv.keys) assert.ok(sc.notes.every((n) => [0, 2, 4, 5, 7, 9, 11].includes(n.p % 12)), 'white keys only');
  // quarter notes on the beat, no note repeated three times running
  const e = engrave(sc, null, 4);
  for (const st of Object.values(e.staves)) for (const it of st) if (it.kind === 'chord') assert.equal(it.val, 1);
  const r = sc.notes.filter((n) => n.hand === 'R').map((n) => n.p);
  for (let i = 2; i < r.length; i++) assert.ok(!(r[i] === r[i - 1] && r[i] === r[i - 2]));
}
// alternating levels use both clefs in every bar
const alt = makeDrill(3, { rnd });
assert.ok(alt.notes.some((n) => n.hand === 'R') && alt.notes.some((n) => n.hand === 'L'));

const s = new DrillScore(4);
s.press('hit', 1000); s.press('miss', 1500); s.press('hit', 2000); s.press('hit', 3000); s.press('hit', 4000);
assert.equal(s.right, 4); assert.equal(s.firstTry, 3); assert.equal(s.pct, 75);
assert.equal(s.perMinute, 60);
assert.match(s.text(), /4 of 4 · 75% first try · 60 a minute/);
console.log('player-drill ok');
