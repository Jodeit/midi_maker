// Learning path: steps, scale fingerings and progress.
import assert from 'node:assert/strict';
import { STEPS, KEYS, makeStep, keyLesson, loadProgress, saveResult, nextStep, passed, keyForSig, accidentals } from '../docs/player/path.js';
import { assignFingers, detectKey } from '../docs/player/learn.js';
import { engrave } from '../docs/player/staff.js';

let seed = 3;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
assert.equal(KEYS.length, 12);
// one more sharp or flat every key or two, in circle-of-fifths order
assert.deepEqual(KEYS.map((k) => Math.abs(k.sig)), [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6]);
for (const st of STEPS) {
  const sc = makeStep(st.id, { rnd });
  assert.equal(sc.drill, st.id);
  assert.ok(sc.notes.length >= 8, st.id);
  if (!st.key) continue;
  const k = st.key;
  // only the key's own notes
  const pcs = new Set([0, 2, 4, 5, 7, 9, 11].map((x) => (x + k.pc) % 12));
  for (const n of sc.notes) assert.ok(pcs.has(n.p % 12), `${st.id}: ${n.p} in ${k.name}`);
  // the key it says
  const key = detectKey(sc.notes, sc.sheet.key);
  assert.equal(key.sig, k.sig, st.id);
  if (st.kind.startsWith('scale')) {
    for (const h of st.kind === 'scaleR' ? ['R'] : st.kind === 'scaleL' ? ['L'] : ['R', 'L']) {
      const ns = sc.notes.filter((n) => n.hand === h);
      assert.equal(ns.length, 29, `${st.id} ${h}: up, down, up, down`);
      assert.equal(ns[0].p % 12, k.pc);
      assert.equal(ns[7].p - ns[0].p, 12);
      assert.deepEqual(ns.slice(0, 8).map((n) => n.fix), k.fing[h]);
    }
    assignFingers(sc.notes);
    assert.ok(sc.notes.every((n) => n.f === n.fix), 'fixed fingering survives assignFingers');
  }
  if (st.kind === 'chords') assert.equal(sc.notes.filter((n) => n.hand === 'R').length, 30);
  engrave(sc, detectKey(sc.notes, sc.sheet.key), 4); // draws without errors
}
// fingerings use each finger 1-5 sensibly: 8 numbers, thumb once or twice
for (const k of KEYS) for (const h of ['R', 'L']) {
  assert.equal(k.fing[h].length, 8);
  const thumbs = k.fing[h].filter((f) => f === 1).length;
  assert.ok(thumbs === 2 || thumbs === 3 || (thumbs >= 1 && thumbs <= 3), `${k.id} ${h}`);
}
assert.deepEqual(accidentals(KEYS.find((k) => k.id === 'Db')), ['B♭', 'E♭', 'A♭', 'D♭', 'G♭']);
assert.match(keyLesson(KEYS.find((k) => k.id === 'Db')), /second-to-last flat \(D♭\)/);
assert.match(keyLesson(KEYS.find((k) => k.id === 'G')), /last sharp \(F♯\) is one key below the key's name, G/);
assert.equal(keyForSig(-5).id, 'Db');
assert.equal(keyForSig(-6).id, 'Fs');

const store = {};
assert.deepEqual(loadProgress(store), {});
assert.equal(nextStep(loadProgress(store)).id, 'read1');
saveResult(store, 'read1', 95);
saveResult(store, 'read1', 80); // best is kept
assert.equal(loadProgress(store).read1, 95);
assert.ok(passed(loadProgress(store), 'read1'));
assert.equal(nextStep(loadProgress(store)).id, 'read2');
console.log('player path ok');
