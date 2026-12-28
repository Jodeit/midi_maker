import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLeadSheet, activeLeadPos } from '../docs/player/leadsheet.js';
import { detectKey } from '../docs/player/learn.js';

const keyG = { pc: 7, minor: false, name: 'G major', sig: 1, flats: false };

test('buildLeadSheet renders instrumental intro bars and anchors chords over exact lyric words', () => {
  const chords = [
    { name: 'G', t: 0, d: 4 },
    { name: 'Am', t: 4, d: 4 },
    { name: 'G', t: 8, d: 4 },
    { name: 'Bm7', t: 12.4, d: 3.2 },
    { name: 'B7', t: 15.6, d: 4.0 },
    { name: 'Em', t: 19.6, d: 4.0 },
  ];
  const lyrics = [
    {
      t: 12.5, end: 15.5, text: "That's life (that's life)",
      parts: [
        { t: 12.5, text: "That's " },
        { t: 13.1, text: 'life ' },
        { t: 14.0, text: "(that's " },
        { t: 14.7, text: 'life)' },
      ],
    },
    {
      t: 15.6, end: 19.4, text: "That's what all the people say",
      parts: [
        { t: 15.6, text: "That's " },
        { t: 16.2, text: 'what ' },
        { t: 16.8, text: 'all ' },
        { t: 17.4, text: 'the ' },
        { t: 18.0, text: 'people ' },
        { t: 18.8, text: 'say' },
      ],
    },
    { t: 19.6, end: 23.0, text: "You're riding high in April" },
  ];
  const sections = [
    { a: 0, b: 12, name: 'Intro', order: 1, level: 0, done: false, idx: 0 },
    { a: 12, b: 24, name: 'Verse 1', order: 2, level: 1, done: false, idx: 1 },
  ];

  const sheet = buildLeadSheet({ chords, lyrics, sections, duration: 24, key: keyG, chordNums: true });
  assert.equal(sheet.hasLyrics, true);
  assert.equal(sheet.hasChords, true);
  assert.equal(sheet.sections.length, 2);

  // Intro section has an instrumental chord bar row with 3 chords (G, Am, G) and chord numbers.
  const intro = sheet.sections[0];
  assert.equal(intro.name, 'Intro');
  assert.equal(intro.rows.length, 1);
  assert.equal(intro.rows[0].kind, 'bars');
  assert.deepEqual(intro.rows[0].chords.map((c) => c.label), ['G', 'Am', 'G']);
  assert.deepEqual(intro.rows[0].chords.map((c) => c.num), ['1', '2m', '1']);

  // Verse 1 has 3 lyric rows, with pickup Bm7 anchored onto "That's", B7 on line 2, Em on line 3.
  const verse = sheet.sections[1];
  assert.equal(verse.name, 'Verse 1');
  assert.equal(verse.rows.length, 3);
  assert.equal(verse.rows[0].kind, 'line');
  assert.deepEqual(verse.rows[0].words[0].chords.map((c) => c.label), ['Bm7']);
  assert.equal(verse.rows[0].words[0].chords[0].num, '3m');
  assert.deepEqual(verse.rows[1].words[0].chords.map((c) => c.label), ['B7']);
  assert.deepEqual(verse.rows[2].words[0].chords.map((c) => c.label), ['Em']);
  assert.equal(verse.rows[2].words[0].chords[0].num, '6m');

  // activeLeadPos tracks intro chord, verse line, chord, and word cleanly.
  const pIntro = activeLeadPos(sheet, 5.2);
  assert.equal(pIntro.rowId, intro.rows[0].id);
  assert.equal(pIntro.chordIdx, 1); // Am
  assert.equal(pIntro.wordId, -1);

  const pVerse = activeLeadPos(sheet, 13.3);
  assert.equal(pVerse.rowId, verse.rows[0].id);
  assert.equal(pVerse.chordIdx, 3); // Bm7
  assert.equal(pVerse.wordId, verse.rows[0].words[1].id); // "life "
});

test('buildLeadSheet handles instrumental-only songs cleanly in 4-chord rows and respects chordNums=false', () => {
  const chords = ['C', 'G', 'Am', 'F', 'Dm', 'G7'].map((name, i) => ({ name, t: i * 2, d: 2 }));
  const keyC = detectKey([{ p: 60, t: 0, d: 1 }, { p: 64, t: 0, d: 1 }, { p: 67, t: 0, d: 1 }], 'C');
  const sheet = buildLeadSheet({ chords, lyrics: [], sections: [], duration: 12, key: keyC, chordNums: false });
  assert.equal(sheet.hasLyrics, false);
  assert.equal(sheet.hasChords, true);
  assert.equal(sheet.rows.length, 2); // 4 chords + 2 chords
  assert.equal(sheet.rows[0].chords.length, 4);
  assert.equal(sheet.rows[1].chords.length, 2);
  assert.ok(sheet.chords.every((c) => c.num === ''));
});
