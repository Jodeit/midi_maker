// Ultimate Guitar tabs, lining chords up with a song, and the Chords / + fills / Full layers.
// The fixture below is made up in UG's format (no real song text).
import assert from 'node:assert/strict';
import { readUG, readUGLibrary, parseUG, fitBars, ugSheet } from '../docs/player/import-ug.js';
import { arrangeTimed } from '../docs/player/import-chords.js';
import { alignChords, bestOffset } from '../docs/player/align.js';
import { layerNotes, isFill } from '../docs/player/layers.js';

// 4/4 at 120 bpm: bar m starts at 1 + 2m seconds. Syllables carry measure, event index and time (ms).
const syl = (m, b, ms, w) => `[syllable data-measure-index="${m}" data-beat-index="${b}" data-time="${ms}"]${w}[/syllable]`;
const ch = (c) => `[ch app="x"]${c}[/ch]`;
const lyrics = [
  '[Intro]', `${ch('C')} ${ch('G')}`, '', '[Verse 1]',
  `[tab]${ch('Am')}           ${ch('F')}`,
  `${syl(1, 0, 3000, 'Walking')} ${syl(1, 1, 3500, 'down')} ${syl(2, 0, 5000, 'the')} ${syl(2, 1, 5500, 'road')}[/tab]`,
  `[tab]${ch('C')}            ${ch('G')}`,
  `${syl(3, 0, 7000, 'Nothing')} ${syl(3, 2, 7900, 'here')} ${syl(4, 0, 9000, 'but')} ${syl(4, 1, 9500, 'me')}[/tab]`,
  `[tab]${ch('Am')}       ${ch('F')}`,
  `${syl(5, 0, 11000, 'Over')} ${syl(5, 1, 11500, 'the')} ${syl(6, 0, 13000, 'hill')} ${syl(6, 1, 13500, 'again')}[/tab]`,
].join('\n');
const meta = { name: 'Test Song', artist: 'Nobody', tempo: 120, meta: { capo: 2, duration: 16000 }, strummingPatterns: [{ bpm: 120 }], lyrics };

const r = readUG(JSON.stringify(meta));
assert.equal(r.title, 'Test Song'); assert.equal(r.capo, 2);
const u = parseUG(r.content);
assert.deepEqual(u.chords.map((c) => c.name), ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F']);
assert.equal(u.chords[2].hint, 3000); // over "Walking"
assert.equal(u.chords[3].hint, 5000); // over "the"
assert.equal(u.lyrics[0].text, 'Walking down the road');
// karaoke: the line cut at each timed syllable, joined back it is the line
assert.deepEqual(u.lyrics[0].parts.map((p) => p.t), [3000, 3500, 5000, 5500]);
assert.equal(u.lyrics[0].parts.map((p) => p.text).join(''), 'Walking down the road');
assert.equal(ugSheet(meta).lyrics[0].parts[1].t, 3.5);

const s = ugSheet(meta);
assert.ok(s.grid && Math.abs(s.grid.bars[1] - 3) < 1e-6 && Math.abs(s.grid.bars[0] - 1) < 1e-6, 'bar 0 at 1 s, 2 s bars');
assert.equal(s.grid.bpb, 4);
const times = s.timed.map((c) => +c.t.toFixed(2));
assert.deepEqual(times, [1, 2, 3, 5, 7, 9, 11, 13], 'intro chords on half bars, the rest on the sung downbeats');
assert.match(s.text, /Walking down the road/);
assert.match(s.text, /Capo: 2/);

// page store (ordinary chords tab) and the My Tabs list
const store = { store: { page: { data: { tab: { song_name: 'X', artist_name: 'Y' }, tab_view: { meta: { capo: 0 }, wiki_tab: { content: `[tab]${ch('G')}  ${ch('D')}\nla la[/tab]` } } } } } };
const html = `<div class="js-store" data-content="${JSON.stringify(store).replace(/"/g, '&quot;')}"></div>`;
assert.equal(readUG(html).title, 'X');
assert.equal(ugSheet(html).timed, null, 'no syllables, no timing');
const lib = readUGLibrary({ store: { page: { data: { list: { list: [{ song_name: 'A', band_name: 'B', song_url: 'https://tabs.ultimate-guitar.com/tab/b/a-chords-1', type: 'Chords', tab_id: 1 }] } } } } });
assert.deepEqual(lib, [{ title: 'A', artist: 'B', url: 'https://tabs.ultimate-guitar.com/tab/b/a-chords-1', type: 'Chords', id: 1 }]);

// a "recording": the same chords 1.5 s later and 4% slower, played by a different pattern, plus a tune on top
const truth = s.timed.map((c) => ({ ...c, t: c.t * 1.04 + 1.5, d: c.d * 1.04 }));
const song = arrangeTimed(truth, { style: 'arpeggio', capo: 2, beatLen: () => 0.52 }).tracks.flatMap((t) => t.notes);
for (let t = 3; t < 15; t += 0.5) song.push({ t, d: 0.3, p: 80 + ((t * 2) % 5), v: 0.7 });
const off = bestOffset(s.timed, song, 4, 2);
assert.ok(off.score > off.base, 'shifting helps');
const al = alignChords(s.timed.map((c) => c.name), song, { shift: 2, prior: s.timed.map((c) => c.t + off.offset) });
al.forEach((a, i) => assert.ok(Math.abs(a.t - truth[i].t) < 0.35, `chord ${i} at ${a.t.toFixed(2)}, expected ${truth[i].t.toFixed(2)}`));
// without any timing (ordinary chord sheet) too
const al2 = alignChords(s.timed.map((c) => c.name), song, { shift: 2 });
al2.slice(2).forEach((a, i) => assert.ok(Math.abs(a.t - truth[i + 2].t) < 0.35, `untimed chord ${i + 2}`));

// layers: the high tune is a fill, the chord tones in the accompaniment are not
const lay = arrangeTimed(al.map((a, i) => ({ ...a, name: s.timed[i].name })), { style: 'block', capo: 2, beatLen: () => 0.52 });
const chordNotes = lay.tracks.flatMap((t, i) => t.notes.map((n) => ({ ...n, hand: i ? 'L' : 'R' }))).sort((a, b) => a.t - b.t);
const fills = layerNotes('fills', chordNotes, song, lay.chords).filter((n) => n.fill);
assert.ok(fills.length >= 20 && fills.every((n) => n.p >= 72), 'fills are the tune: ' + fills.length);
assert.equal(layerNotes('chords', chordNotes, song, lay.chords).length, chordNotes.length);
assert.equal(layerNotes('full', chordNotes, song, lay.chords).length, song.length);
assert.equal(isFill({ t: 5.2, d: 0.2, p: 61 }, [{ t: 5, d: 2, pcs: new Set([0, 4, 7]) }], []), true, 'non-chord tone');
console.log('player-ug tests passed');

// chords heard in a song (no sheet): a pop progression with a tune on top comes back chord for chord
import { detectChords, audioChromaAsync, rephase } from '../docs/player/detect.js';
{
  const seq = ['C', 'Am', 'F', 'G', 'C', 'Am', 'F', 'G', 'Dm', 'G', 'C'];
  const timed = seq.map((name, i) => ({ name, t: 1 + i * 2, d: 2 }));
  const notes = arrangeTimed(timed, { style: 'pop', beatLen: () => 0.5 }).tracks.flatMap((t) => t.notes);
  for (let t = 1; t < 23; t += 0.5) notes.push({ t, d: 0.3, p: [76, 77, 79][(t * 4) % 3], v: 0.6 });
  const beats = []; for (let t = 0; t < 24; t += 0.5) beats.push({ t });
  const heard = detectChords(notes, beats);
  assert.deepEqual(heard.map((c) => c.name), seq, 'heard: ' + heard.map((c) => c.name).join(' '));
  assert.deepEqual(heard.map((c) => c.t), timed.map((c) => c.t));
  // bars re-phased so bar lines fall where the chords change (every 4th beat from 1.0 s)
  const g = rephase(beats, heard, 4);
  assert.ok(g.bars.every((b) => Math.abs(((b.t - 1) / 2) - Math.round((b.t - 1) / 2)) < 1e-9), 'bars on chord changes');
}
// audio-chroma chord detection: sustained organ-like chords with zero MIDI notes come back accurately
{
  const RATE = 32000, DUR = 8, N = RATE * DUR;
  const organ = new Int16Array(N), bass = new Int16Array(N);
  const chordsDef = [
    { name: 'G', t0: 0, t1: 2, notes: [55, 59, 62, 67], b: 43 },
    { name: 'Em', t0: 2, t1: 4, notes: [52, 55, 59, 64], b: 40 },
    { name: 'C', t0: 4, t1: 6, notes: [48, 52, 55, 60], b: 36 },
    { name: 'D', t0: 6, t1: 8, notes: [50, 54, 57, 62], b: 38 },
  ];
  const hz = (m) => 440 * 2 ** ((m - 69) / 12);
  for (const c of chordsDef) {
    for (let i = c.t0 * RATE; i < c.t1 * RATE; i++) {
      const t = i / RATE;
      let v = 0;
      for (const m of c.notes) v += Math.sin(2 * Math.PI * hz(m) * t) + 0.35 * Math.sin(4 * Math.PI * hz(m) * t);
      organ[i] = Math.round(v * 3500);
      bass[i] = Math.round(Math.sin(2 * Math.PI * hz(c.b) * t) * 14000);
    }
  }
  const ch = await audioChromaAsync({ other: organ, bass }, RATE, DUR);
  assert.ok(ch && ch.n >= 75);
  const beats = []; for (let t = 0; t <= DUR; t += 0.5) beats.push({ t });
  const heardAudio = detectChords([], beats, { chroma: ch, duration: DUR, change: 0.28 });
  assert.deepEqual(heardAudio.map((c) => c.name), ['G', 'Em', 'C', 'D'], 'audio chords: ' + heardAudio.map((c) => c.name).join(' '));

  // Regression at 32 kHz (real Demucs stem rate): low D2 (73.4 Hz) and G1/G2 (49/98 Hz) bass notes
  // must resolve cleanly without FFT bin blind spots (e.g. Billy Joel "Just the Way You Are" in D).
  const R32 = 32000, DUR2 = 8.0, N32 = R32 * DUR2;
  const rhodes = new Int16Array(N32), bass32 = new Int16Array(N32);
  const prog2 = [
    { a: 0, b: 2, notes: [62, 66, 69], bass: 38 },      // D (bass D2 = 73.42 Hz)
    { a: 2, b: 4, notes: [62, 67, 71], bass: 43 },      // G (bass G2 = 98.00 Hz)
    { a: 4, b: 6, notes: [62, 67, 70], bass: 43 },      // Gm (bass G2 = 98.00 Hz)
    { a: 6, b: 8, notes: [61, 64, 69, 71], bass: 45 },  // A / A7 (bass A2 = 110 Hz)
  ];
  for (const c of prog2) {
    for (let i = Math.floor(c.a * R32); i < Math.floor(c.b * R32); i++) {
      const t = i / R32;
      let v = 0;
      for (const m of c.notes) v += Math.sin(2 * Math.PI * hz(m) * t) + 0.3 * Math.sin(4 * Math.PI * hz(m) * t);
      rhodes[i] = Math.round((v / c.notes.length) * 11000);
      bass32[i] = Math.round(Math.sin(2 * Math.PI * hz(c.bass) * t) * 14000);
    }
  }
  const ch32 = await audioChromaAsync({ other: rhodes, bass: bass32 }, R32, DUR2);
  const heard32 = detectChords([], beats, { chroma: ch32, duration: DUR2, change: 0.28 });
  assert.deepEqual(heard32.map((c) => c.name.replace(/7$/, '')), ['D', 'G', 'Gm', 'A'], '32 kHz low-bass chords: ' + heard32.map((c) => c.name).join(' '));
}
console.log('detect tests passed');

// The iPad app's bundle (ug-reader.js v4): pro/meta when the page loaded it, plus the page's own data. An Official
// tab read without its pro/meta still has the page's timed lines (tab_view.lyrics_lines, seconds on its video).
{
  const page = { tab: { song_name: 'Test Song', artist_name: 'Nobody', type: 'Official' },
    tab_view: { meta: { capo: 0 }, wiki_tab: { revision_id: 1 }, lyrics_lines: { youtube_id: 'abcdefghijk',
      lyrics: [['Walking down the road', '3.2', '6.0'], ['Nothing here but me', '7.1', '10.0'], ['', '11', '12']] } } };
  const only = ugSheet(JSON.stringify({ kind: 'ug-bundle', proMeta: null, page }));
  assert.equal(only.chordCount, 0, 'no chord names');
  assert.equal(only.timed, null);
  assert.equal(only.meta.youtubeId, 'abcdefghijk');
  assert.deepEqual(only.lyrics.map((l) => [l.t, l.text]), [[3.2, 'Walking down the road'], [7.1, 'Nothing here but me']]);
  // stored with the song (its meta) and read again: same lines
  assert.equal(ugSheet(only.meta).lyrics.length, 2);
  const both = ugSheet(JSON.stringify({ kind: 'ug-bundle', proMeta: meta, page }));
  assert.ok(both.timed.length >= 8 && both.chordCount > 0, 'pro/meta wins when there');
  assert.equal(both.lyrics[0].parts.length, 4, 'syllable-timed karaoke lines');
  assert.equal(both.meta.youtubeId, 'abcdefghijk');
  // an ordinary Chords tab in a bundle
  const wiki = { tab: { song_name: 'X', artist_name: 'Y' }, tab_view: { meta: {}, wiki_tab: { content: '[ch]G[/ch] [ch]C[/ch]\nla la' } } };
  assert.equal(ugSheet(JSON.stringify({ kind: 'ug-bundle', proMeta: null, page: wiki })).chordCount, 1);
  // malformed js-store JSON returns null/[] instead of throwing; hex entities are decoded
  assert.equal(readUG('<div class="js-store" data-content="{not json"></div>'), null);
  assert.deepEqual(readUGLibrary('<div class="js-store" data-content="{not json"></div>'), []);
  const hexStore = `<div class="js-store" data-content="{&quot;store&quot;:{&quot;page&quot;:{&quot;data&quot;:{&quot;tab&quot;:{&quot;song_name&quot;:&quot;Don&#x27;t Stop&quot;},&quot;tab_view&quot;:{&quot;wiki_tab&quot;:{&quot;content&quot;:&quot;[ch]C[/ch]&quot;}}}}}}"></div>`;
  assert.equal(readUG(hexStore).title, "Don't Stop");
  // fitBars returns null when outlier filtering leaves fewer than 2 anchors, and caps huge bar counts
  const outliers = [
    { m: 0, b: 0, t: 0 },
    { m: 1, b: 0, t: 100 },     // 0.1 s (too fast vs median)
    { m: 2, b: 0, t: 2100 },    // 2.0 s -> median = 2.0 s, but from anchor 0: (2.1-0)/2 = 1.05 < 1.2 (dropped!)
    { m: 3, b: 0, t: 2200 },    // from anchor 0: (2.2-0)/3 = 0.73 < 1.2 (dropped!)
  ];
  assert.equal(fitBars(outliers), null, 'fewer than 2 kept anchors -> null');
  const capped = fitBars([{ m: 0, b: 0, t: 0 }, { m: 1, b: 0, t: 2000 }, { m: 2, b: 0, t: 4000 }], { endSec: 50000 });
  assert.ok(capped && capped.bars.length <= 2001, 'huge bar count capped');
}
console.log('bundle tests passed');
