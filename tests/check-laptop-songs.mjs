// How a folder of songs plays on laptop keys, both hands together:
//   node tests/check-laptop-songs.mjs <Midi.js from @tonejs/midi> <folder of .mid files>
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const M = createRequire(import.meta.url)(path.resolve(process.argv[2]));
globalThis.window = globalThis; globalThis.Midi = M.Midi || M;
const { importMidi } = await import('../docs/player/import-midi.js');
const { assignFingers } = await import('../docs/player/learn.js');
const { mapSong, pressPitches } = await import('../docs/player/laptop.js');
const { Engine } = await import('../docs/player/engine.js');
for (const f of fs.readdirSync(process.argv[3]).filter((x) => x.endsWith('.mid'))) {
  const s = await importMidi(new Uint8Array(fs.readFileSync(path.join(process.argv[3], f))), f);
  assignFingers(s.notes);
  const m = mapSong(s.notes), e = new Engine(s, { play() {} }), pct = (n) => (100 * n / s.notes.length).toFixed(1) + '%';
  e.hands = { R: 'you', L: 'you' }; e.playing = true;
  let bad = 0;
  for (let i = 0; i < 200000 && e.playing; i++) {
    e.tick(0.03);
    if (!e.waiting) continue;
    const n = s.notes.find((x) => !x.hit && Math.abs(x.t - e.waitAt) < 0.05), hits = pressPitches(m, m.keyOf.get(n), e);
    if (!hits.some((h) => h.p === n.p)) { bad++; n.hit = true; }
    for (const h of hits) e.press(h.p);
  }
  // one key wanted again within an eighth of a second, for another note: the hard spots
  const last = new Map(); let fast = 0, thumbs = 0, shared = 0, black = 0;
  for (const n of s.notes) {
    const k = m.keyOf.get(n), l = last.get(k), x = m.slot.get(n);
    if (!(n.f >= 1)) shared++;
    if (x.black && x.f > 1) black++;
    if (l && n.t - l.t > 0.05 && n.t - l.t < 0.125) { if (k === 'Space' && l.hand !== n.hand) thumbs++; else if (l.p !== n.p) fast++; }
    last.set(k, n);
  }
  console.log(`${f}: ${s.notes.length} notes, hit ${s.notes.filter((n) => n.hit).length - bad}, wrong ${e.wrong}, upper row ${pct(black)}, no finger of its own ${pct(shared)}, same finger again <0.125 s ${pct(fast)}, thumbs in turn <0.125 s ${pct(thumbs)}`);
}
