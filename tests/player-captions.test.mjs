// Lyrics for a song without a chord sheet (docs/player/lyrics.js): YouTube's captions, or the words heard.
import assert from 'node:assert/strict';
import { captionLines, heardLines, heardWell, placeCaptions, refineLyrics, spreadWords, vocalEnvelope } from '../docs/player/lyrics.js';

const ev = (t, d, ...segs) => ({ tStartMs: t * 1000, dDurationMs: d * 1000, segs: segs.map((s) => (Array.isArray(s) ? { utf8: s[0], tOffsetMs: s[1] * 1000 } : { utf8: s })) });

// people's captions: sound notes, music signs and speaker names go; a two-row caption is one line
const human = { kind: 'human', events: [
  ev(0, 3, '[Music]'), ev(1, 2, '(upbeat music)'), { tStartMs: 0, wpWinPosId: 1 },
  ev(12, 3, '♪ paper boats are drifting\nslowly down ♪'), ev(12.1, 3, 'paper boats are drifting slowly down'),
  ev(20, 2, 'SINGER: past the harbour (oh yeah)'), ev(30, 4, '- until the morning'),
] };
const h = captionLines(human);
assert.deepEqual(h.map((l) => l.text), ['paper boats are drifting slowly down', 'past the harbour (oh yeah)', 'until the morning']);
assert.equal(h[0].t, 12); assert.equal(h[0].end, 15); assert.ok(h[0].note);
// words stay inside their caption, not spread until the next line
const sp = spreadWords(h);
assert.ok(sp[0].parts.every((p) => p.t >= 12 && p.t < 15));
const RATE = 8000, x = new Int16Array(40 * RATE);
for (let i = 12 * RATE; i < 36 * RATE; i++) x[i] = 8000 * Math.sin(i * 0.3);
assert.ok(refineLyrics(h, vocalEnvelope(x, RATE))[0].parts.every((p) => p.t < 15.3), 'refined words stay in the caption');
// captions typed in capitals, with markup and more sound notes
const caps = captionLines({ kind: 'human', events: [ev(1, 2, "PAPER BOATS<br>AND I'M DRIFTING"), ev(4, 2, '(door creaking)'), ev(5, 1, '(lock clicking) (fabric rustling)'), ev(6, 2, ': WHERE AM I GOING NOW')] });
assert.deepEqual(caps.map((l) => l.text), ["Paper boats and I'm drifting", 'Where am I going now']);
// heard words place the words of a line, but never drag a line away from its caption
{
  const w = (t, s) => s.split(' ').map((x, i) => ({ w: x, t: t + i * 0.5, end: t + i * 0.5 + 0.3 }));
  const near = placeCaptions(h, null, w(12.3, 'paper boats are drifting slowly down'));
  assert.equal(near[0].t, 12.3); assert.equal(near[0].parts[2].t, 13.3); assert.equal(near[1].t, 20); assert.equal(near[2].t, 30);
  const far = placeCaptions(h, null, w(24, 'paper boats are drifting slowly down'));
  assert.deepEqual(far.map((l) => l.t), [12, 20, 30]);
}
// LRCLIB synced lyrics use the same human caption format with source: 'lrclib'
const lrc = captionLines({ source: 'lrclib', kind: 'human', events: [
  ev(12.52, 3.05, "That's life (that's life)"),
  ev(15.57, 4.04, "That's what all the people say"),
  ev(19.61, 5.72, "You're riding high in April, shot down in May"),
] });
assert.equal(lrc[0].note, 'Synced lyrics');
assert.equal(lrc[0].t, 12.52);

// the intro the song lost
const c = captionLines(human, 15);
assert.equal(c[0].text, 'past the harbour (oh yeah)'); assert.equal(c[0].t, 5);

// automatic captions: each word at its own time
const a = captionLines({ kind: 'auto', events: [ev(1, 4, '[Music]'), ev(5, 3, 'paper', [' boats', 0.4], [' are', 0.9], [' drifting', 1.2]), { tStartMs: 6000, segs: [{ utf8: '\n' }] },
  ev(9, 3, 'slowly', [' down', 0.5], [' the', 1], [' river', 1.3])] });
assert.equal(a.length, 2); assert.ok(a[0].fixed);
assert.deepEqual(a[0].parts.map((p) => p.t), [5, 5.4, 5.9, 6.2]);
assert.equal(captionLines({ kind: 'human', events: [ev(1, 2, 'Subscribe!')] }), null, 'too little to be lyrics');
assert.equal(captionLines({}), null); assert.equal(captionLines(null), null);

// heard words: a line per phrase, long runs split at the widest gap, unsure words marked
const say = (t0, text, p = 0.9) => text.split(' ').map((w, i) => ({ w, t: t0 + i * 0.4, end: t0 + i * 0.4 + 0.35, p }));
const words = [...say(5, 'paper boats are drifting'), ...say(10, 'slowly down the river', 0.2), ...say(15, 'one two three four five six'), ...say(17.6, 'seven eight nine ten eleven twelve')];
const L = heardLines(words);
assert.deepEqual(L.map((l) => l.text), ['paper boats are drifting', 'slowly down the river', 'one two three four five six', 'seven eight nine ten eleven twelve']);
assert.ok(L[1].parts.every((p) => p.unsure) && !L[0].parts[0].unsure);
// words where nobody sings are dropped; guesses and strays aren't lyrics; the older recognizer (no p) isn't trusted
const quiet = vocalEnvelope(x, RATE);
assert.ok(!heardLines([...words, ...say(1, 'ghost words')], quiet).some((l) => /ghost/.test(l.text)));
assert.equal(heardLines(say(5, 'a b c d e f g h i j', 0.1)), null);
assert.equal(heardLines(say(5, 'just a few')), null);
const old = words.map(({ p, ...w }) => w);
assert.equal(heardWell(old), false); assert.equal(heardLines(old), null);
console.log('captions + heard lyrics ok');
