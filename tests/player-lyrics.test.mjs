// Lyrics timing (docs/player/lyrics.js) on a synthetic vocal track.
import assert from 'node:assert/strict';
import { vocalEnvelope, refineLyrics, spreadWords } from '../docs/player/lyrics.js';

const RATE = 8000;
/** Voice bursts: [[start, end], ...] in s, as 16-bit samples with silence between. */
function voice(spans, len = 20) {
  const x = new Int16Array(len * RATE);
  for (const [a, b] of spans) for (let i = Math.round(a * RATE); i < b * RATE; i++) x[i] = Math.round(8000 * Math.sin(i * 0.3));
  return x;
}

// spreading words over a line
const s = spreadWords([{ t: 1, text: 'hello there world' }, { t: 4, text: 'next' }]);
assert.equal(s[0].parts.length, 3);
assert.equal(s[0].parts[0].t, 1);
assert.ok(s[0].parts[2].t < 4 && s[0].parts[2].t > s[0].parts[1].t);
assert.equal(s[0].parts.map((p) => p.text).join(''), 'hello there world');

// timed syllables 0.4 s late: shifted back onto the voice
const syl = [2, 2.5, 3, 6, 6.5, 7, 10, 10.5].map((t) => [t, t + 0.3]);
const env = vocalEnvelope(voice(syl), RATE);
const late = [
  { t: 2.4, text: 'a b c', parts: [{ t: 2.4, text: 'a ' }, { t: 2.9, text: 'b ' }, { t: 3.4, text: 'c' }] },
  { t: 6.4, text: 'd e f', parts: [{ t: 6.4, text: 'd ' }, { t: 6.9, text: 'e ' }, { t: 7.4, text: 'f' }] },
  { t: 10.4, text: 'g h', parts: [{ t: 10.4, text: 'g ' }, { t: 10.9, text: 'h' }] },
];
const fixed = refineLyrics(late, env);
assert.ok(Math.abs(fixed[0].parts[0].t - 2) < 0.04, 'shifted ' + fixed[0].parts[0].t);
assert.ok(Math.abs(fixed[2].parts[1].t - 10.5) < 0.04);

// chord-timed lines (no syllables) keep their chords' times (snapping to phrases measured worse on real songs);
// their words are spread over the singing. placeLines (phrase snapping) is kept and tested on its own.
const env2 = vocalEnvelope(voice([[3.2, 5], [8.1, 9.5]]), RATE);
const lines = refineLyrics([{ t: 2.5, text: 'first line here' }, { t: 7.5, text: 'second one' }], env2);
assert.equal(lines[0].t, 2.5); assert.equal(lines[1].t, 7.5);
assert.ok(lines[0].parts.length === 3 && lines[0].parts[2].t < 5);
// a tab whose timing drifts: the whole-song shift fits most lines, and the late line moves on its own
{
  const sylD = [2, 2.5, 3, 6, 6.5, 7, 10.2, 10.7, 14, 14.5].map((t) => [t, t + 0.3]);
  const envD = vocalEnvelope(voice(sylD), RATE);
  const tab = [
    { t: 2, text: 'a b c', parts: [{ t: 2, text: 'a ' }, { t: 2.5, text: 'b ' }, { t: 3, text: 'c' }] },
    { t: 6, text: 'd e f', parts: [{ t: 6, text: 'd ' }, { t: 6.5, text: 'e ' }, { t: 7, text: 'f' }] },
    { t: 10, text: 'g h', parts: [{ t: 10, text: 'g ' }, { t: 10.5, text: 'h' }] },
    { t: 14, text: 'i j', parts: [{ t: 14, text: 'i ' }, { t: 14.5, text: 'j' }] },
  ];
  const r = refineLyrics(tab, envD);
  assert.ok(Math.abs(r[0].parts[0].t - 2) < 0.03, 'line 1 stays ' + r[0].parts[0].t);
  assert.ok(Math.abs(r[2].parts[0].t - 10.2) < 0.04, 'drifted line moves ' + r[2].parts[0].t);
  assert.ok(Math.abs(r[3].parts[0].t - 14) < 0.03, 'line 4 stays ' + r[3].parts[0].t);
}

// chord-timed line: words land on the syllables the singer starts
{
  const envW = vocalEnvelope(voice([[3, 3.3], [3.5, 3.7], [4.4, 4.9]]), RATE);
  const r = refineLyrics([{ t: 3, text: 'one two three' }, { t: 9, text: 'x' }], envW);
  const ts = r[0].parts.map((p) => p.t);
  assert.ok(Math.abs(ts[0] - 3) < 0.03, 'word 1 ' + ts);
  assert.ok(Math.abs(ts[1] - 3.5) < 0.05, 'word 2 on its onset ' + ts);
  assert.ok(Math.abs(ts[2] - 4.4) < 0.05, 'word 3 on its onset ' + ts);
}
console.log('lyrics tests passed');

// a tab timed to a video with a different lead-in: the words are found 5 s later, not just within ±1 s
{
  const { lyricOffset, refineLyrics } = await import('../docs/player/lyrics.js');
  const syl = []; for (let i = 0; i < 40; i++) syl.push(10 + i * 0.7 + ((i * 7) % 5) * 0.09);
  const frames = 9000, onset = new Float32Array(frames), db = new Float32Array(frames).fill(-60);
  for (const t of syl) { const f = Math.round((t + 5) / 0.01); onset[f] = 10; for (let k = f; k < f + 30; k++) db[k] = -5; }
  const near = (t) => { const f = Math.round(t / 0.01); let m = 0; for (let k = f - 2; k <= f + 2; k++) if (onset[k] > m) m = onset[k]; return m; };
  assert.ok(Math.abs(lyricOffset(syl, near) - 5) < 0.02, 'found the 5 s shift');
  const lines = [0, 10, 20, 30].map((i) => ({ t: syl[i], text: 'x', parts: syl.slice(i, i + 10).map((t) => ({ t, text: 'la ' })) }));
  const out = refineLyrics(lines, { hop: 0.01, db, onset });
  assert.ok(Math.abs(out[1].parts[3].t - (syl[13] + 5)) < 0.02);
  // nothing to go on: left alone
  assert.equal(lyricOffset(syl, () => 0), 0);
}
console.log('lyric offset ok');

// a chord sheet lined up a couple of bars off: every line 4 s early. The lines still find their phrases, in order.
{
  const sung = [[10, 12.5], [13.5, 16.2], [18.2, 20.4], [21, 24], [26.3, 28.6], [29.4, 31.5]];
  const envS = vocalEnvelope(voice(sung, 34), RATE);
  const sheet = sung.map(([a], i) => ({ t: a - 4, text: 'line number ' + i }));
  const { placeLines } = await import('../docs/player/lyrics.js');
  const r = placeLines(sheet, envS);
  r.forEach((l, i) => assert.ok(Math.abs(l.t - sung[i][0]) < 0.05, `line ${i} at ${l.t}`));
  // an extra phrase the sheet doesn't have (an ad-lib) is skipped
  const envA = vocalEnvelope(voice([[10, 12.5], [13.2, 13.8], [16, 18], [20, 22]], 24), RATE);
  const r2 = placeLines([{ t: 9.6, text: 'one two three' }, { t: 15.5, text: 'four five' }, { t: 19.7, text: 'six seven' }], envA);
  assert.deepEqual(r2.map((l) => Math.round(l.t * 10) / 10), [10, 16, 20]);
}
console.log('sheet lines ok');

// lyrics matched to the words speech recognition heard
{
  const { alignToWords } = await import('../docs/player/lyrics.js');
  const sheet = [{ t: 5, text: 'walking down the river road' }, { t: 9, text: 'nothing here but me' }, { t: 13, text: 'walking down the river road' }];
  const heard = [['yeah', 6.1], ['walkin', 7.0], ['down', 7.4], ['the', 7.6], ['river', 7.9], ['road', 8.5],
    ['nothing', 11.2], ['here', 11.6], ['me', 12.4], ['walking', 16], ['down', 16.3], ['the', 16.5], ['river', 16.8], ['road', 17.3]]
    .map(([w, t]) => ({ w, t, end: t + 0.3 }));
  const { lyrics: r, matched } = alignToWords(sheet, heard);
  assert.equal(matched, 3);
  assert.equal(r[0].t, 7.0); assert.equal(r[0].parts[4].t, 8.5);
  assert.equal(r[1].t, 11.2); assert.ok(r[1].parts[2].t > 11.6 && r[1].parts[2].t < 12.4, 'unheard "but" in between');
  assert.equal(r[2].t, 16, 'the repeat goes to the second time it is sung');
  assert.deepEqual(alignToWords(sheet, []).lyrics, sheet);
}
console.log('heard words ok');

// 25s intro offset + unmatched middle line interpolated smoothly between matched anchors
{
  const { alignToWords, shiftLyrics, tickerX } = await import('../docs/player/lyrics.js');
  const sheet = [
    { t: 5, text: 'golden sunrise over mountains' },
    { t: 10, text: 'whispers in the quiet breeze' }, // imagine speech recognition misses this line
    { t: 15, text: 'midnight river shining brightly' },
  ];
  const heard = [
    ['golden', 30.0], ['sunrise', 30.5], ['over', 31.0], ['mountains', 31.4],
    ['midnight', 40.0], ['river', 40.5], ['shining', 41.0], ['brightly', 41.5],
  ].map(([w, t]) => ({ w, t, end: t + 0.3 }));
  const { lyrics: r, matched } = alignToWords(sheet, heard);
  assert.equal(matched, 2);
  assert.equal(r[0].t, 30.0);
  assert.equal(r[2].t, 40.0);
  assert.ok(Math.abs(r[1].t - 35.0) < 0.1, 'unmatched middle line interpolated at 35s, got ' + r[1].t);

  // shiftLyrics shifts lines and word parts
  const sh = shiftLyrics(r, -0.5);
  assert.equal(sh[0].t, 29.5);
  assert.equal(sh[0].parts[1].t, 30.0);

  // tickerX maps timestamps to real rendered x positions (no drift when wide words push right)
  const items = [{ t: 1.0, x: 150 }, { t: 1.2, x: 260 }, { t: 2.0, x: 400 }];
  assert.equal(tickerX(items, 1.0, 150), 150);
  assert.ok(Math.abs(tickerX(items, 1.1, 150) - 205) < 1e-6);
  assert.equal(tickerX(items, 1.2, 150), 260);
  assert.ok(Math.abs(tickerX(items, 1.6, 150) - 330) < 1e-6);
}
console.log('lyrics anchor interpolation + ticker ok');

// Stationary 2-line phrase bar: upcoming lyrics always visible ahead of time (intro, active, instrumental break)
{
  const { buildPhrases, phraseState } = await import('../docs/player/lyrics.js');
  const raw = [
    {
      t: 12.5, end: 15.2, text: "That's life", section: 'Verse 1', note: 'Synced lyrics',
      parts: [{ t: 12.5, text: "That's " }, { t: 13.6, text: 'life' }],
    },
    {
      t: 15.5, end: 19.2, text: "That's what all the people say",
      parts: [
        { t: 15.5, text: "That's " }, { t: 16.0, text: 'what ' }, { t: 16.5, text: 'all ' },
        { t: 17.0, text: 'the ' }, { t: 17.6, text: 'people ' }, { t: 18.4, text: 'say' },
      ],
    },
    {
      t: 26.0, end: 29.0, text: 'Riding high in April', section: 'Chorus',
      // Deliberately out-of-order word timestamp to verify monotonic clamping
      parts: [{ t: 26.0, text: 'Riding ' }, { t: 25.8, text: 'high ' }, { t: 27.0, text: 'in ' }, { t: 27.6, text: 'April' }],
    },
    {
      t: 29.5, end: 32.0, text: 'Shot down in May',
      parts: [{ t: 29.5, text: 'Shot ' }, { t: 30.2, text: 'down ' }, { t: 30.8, text: 'in ' }, { t: 31.3, text: 'May' }],
    },
  ];
  const P = buildPhrases(raw);
  assert.equal(P.length, 4);
  assert.ok(P[2].words[1].t > P[2].words[0].t, 'clamped out-of-order word monotonically');

  // Intro: line 0 queued on top, line 1 previewed below, countdown positive
  const intro = phraseState(P, 5.0);
  assert.equal(intro.mode, 'wait');
  assert.equal(intro.curIdx, 0);
  assert.equal(intro.nextIdx, 1);
  assert.equal(intro.wordIdx, -1);
  assert.ok(Math.abs(intro.countdown - 7.5) < 0.01);

  // Active on line 0: lights up in place 0.18s early, line 1 previewed below
  const start0 = phraseState(P, 12.35);
  assert.equal(start0.mode, 'active');
  assert.equal(start0.curIdx, 0);
  assert.equal(start0.nextIdx, 1);

  const mid0 = phraseState(P, 13.7);
  assert.equal(mid0.wordIdx, 1);
  assert.equal(mid0.sungIdx, 1);

  // Approaching line 1: bottom preview cues soon
  const soon1 = phraseState(P, 15.1);
  assert.equal(soon1.curIdx, 0);
  assert.equal(soon1.nextIdx, 1);
  assert.equal(soon1.soon, true);

  // Active on line 1 (short 0.3s gap -> no wait flash)
  const mid1 = phraseState(P, 17.7);
  assert.equal(mid1.mode, 'active');
  assert.equal(mid1.curIdx, 1);
  assert.equal(mid1.nextIdx, 2);
  assert.equal(mid1.wordIdx, 4);

  // Long instrumental break (19.2 -> 26.0): pre-promotes Chorus (line 2) to top row and previews line 3 below
  const brk = phraseState(P, 21.0);
  assert.equal(brk.mode, 'wait');
  assert.equal(brk.curIdx, 2);
  assert.equal(brk.nextIdx, 3);
  assert.equal(brk.wordIdx, -1);
  assert.ok(Math.abs(brk.countdown - 5.0) < 0.01);

  // Chorus enters in place with zero vertical shift
  const ch = phraseState(P, 25.9);
  assert.equal(ch.mode, 'active');
  assert.equal(ch.curIdx, 2);
  assert.equal(ch.nextIdx, 3);

  // After final line finishes: done, no word stuck active
  const end = phraseState(P, 35.0);
  assert.equal(end.mode, 'done');
  assert.equal(end.curIdx, 3);
  assert.equal(end.nextIdx, -1);
  assert.equal(end.wordIdx, -1);
}
console.log('stationary phrase bar tests ok');
