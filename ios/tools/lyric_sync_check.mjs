// Check how well a song's tab lyrics line up with its vocal track, the way the player does it (old: warped
// chord by chord; new: one offset, then onto the singer). Run on the Mac with a song copied off the iPad:
//   npm i @tonejs/midi   (once, in the folder you run from)
//   node ios/tools/lyric_sync_check.mjs song.mid song.ug.json vocals.m4a
// Prints offsets and how far the syllables land from the singer's onsets. No song text is printed.
// Plain chord sheets (no timed lyrics): prints how far each line starts from a phrase the singer starts, and how
// many of the words fall where someone is singing. LYRICS_JS=<path to another lyrics.js> compares a version.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { ugSheet } from '../../docs/player/import-ug.js';
import { alignChords, bestOffset } from '../../docs/player/align.js';
import { parseSheet, arrange } from '../../docs/player/import-chords.js';
const L = await import(process.env.LYRICS_JS ? new URL('file://' + process.env.LYRICS_JS).href : '../../docs/player/lyrics.js');
const { vocalEnvelope, refineLyrics } = L;
const lyricOffset = L.lyricOffset || (() => null);

const [midiPath, tabPath, vocPath, wordsPath] = process.argv.slice(2);
// optional 4th argument: the words speech recognition heard ([{w,t,end}], e.g. from server/words.py); then the
// output also says how far each method's line starts are from where the lines are actually heard
const heardW = wordsPath ? JSON.parse(readFileSync(wordsPath, 'utf8')) : null;
const { Midi } = createRequire(process.cwd() + '/')('@tonejs/midi');
const m = new Midi(readFileSync(midiPath));
const notes = m.tracks.flatMap((t) => t.notes.map((n) => ({ t: n.time, d: n.duration, p: n.midi, v: n.velocity })));
let trimmed = 0;
for (const e of m.header.meta || []) { const k = /midi_maker:trimmed=([\d.]+)/.exec(e.text || ''); if (k) trimmed = +k[1]; }
const tabText = readFileSync(tabPath, 'utf8');
const ug = ugSheet(tabText);
const decode = () => {
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', vocPath, '-ac', '1', '-ar', '32000', '-f', 's16le', '-'], { maxBuffer: 1 << 30 });
  return vocalEnvelope(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1), 32000);
};
if (!ug?.timed || !ug.lyrics) {
  // a plain chord sheet, the way the player lines it up (makeLayer's text path)
  const sheet = parseSheet(ug ? ug.text : tabText);
  const a = arrange(sheet, { style: 'pop', useCapo: true });
  const al = alignChords(a.chords.map((c) => c.name), notes, { minDur: 0.6 });
  if (!al) { console.log('chords could not be lined up'); process.exit(0); }
  const from = a.chords.map((c) => c.t), too = al.map((x) => x.t);
  const map = (t) => { let i = 0; while (i + 1 < from.length && from[i + 1] <= t) i++; const j = Math.min(i + 1, from.length - 1);
    return j === i || from[j] === from[i] ? t - from[i] + too[i] : too[i] + (too[j] - too[i]) * (t - from[i]) / (from[j] - from[i]); };
  const lyr = a.lyrics.map((l) => ({ ...l, t: map(l.t) }));
  const env = decode();
  const starts = []; let quiet = 25;
  for (let f = 0; f < env.db.length; f++) { if (env.db[f] > -30) { if (quiet >= 25) starts.push(f * env.hop); quiet = 0; } else quiet++; }
  const voicedAt = (t) => { const f = Math.round(t / env.hop); return f >= 0 && f < env.db.length && env.db[f] > -30; };
  const stat = (ls) => {
    const lines = ls.filter((l) => l.text && l.t != null);
    const d = lines.map((l) => Math.min(...starts.map((s) => Math.abs(s - l.t)))).sort((x, y) => x - y);
    const ws = lines.flatMap((l) => (l.parts || []).map((p) => p.t));
    return { lines: lines.length, medianLineToPhrase: +(d[d.length >> 1] ?? NaN).toFixed(2), linesOnPhrase: +(d.filter((x) => x < 0.15).length / (d.length || 1)).toFixed(2),
      wordsWhereSinging: ws.length ? +(ws.filter(voicedAt).length / ws.length).toFixed(2) : null };
  };
  const refined = refineLyrics(lyr, env);
  let vsHeard = null;
  if (heardW && L.alignToWords) {
    const { lyrics: truth, matched } = L.alignToWords(refined, heardW);
    const err = (ls) => { const d = ls.map((l, i) => (truth[i].heard && l.text ? Math.abs(l.t - truth[i].t) : null)).filter((x) => x != null).sort((a, b) => a - b);
      return { lines: d.length, median: +(d[d.length >> 1] ?? NaN).toFixed(2), within300ms: +(d.filter((x) => x < 0.3).length / (d.length || 1)).toFixed(2), over2s: d.filter((x) => x > 2).length }; };
    vsHeard = { heardWords: heardW.length, linesMatched: matched, of: truth.filter((l) => l.text).length, asLinedUp: err(lyr), refined: err(refined) };
  }
  console.log(JSON.stringify({ kind: 'chord sheet', vsHeard, trimmed, firstLine: +(lyr.find((l) => l.text)?.t ?? NaN).toFixed(2),
    asLinedUp: stat(lyr), refined: stat(refined), moved: lyr.map((l, i) => l.text ? +(refined[i].t - l.t).toFixed(2) : null).filter((x) => x != null) }));
  process.exit(0);
}
const shift = ug.meta.capo || 0, cut = trimmed;
const ut = ug.timed.map((c) => ({ ...c, t: c.t - cut }));
const ul = ug.lyrics.map((l) => ({ ...l, t: l.t - cut, parts: l.parts && l.parts.map((p) => ({ ...p, t: p.t - cut })) }));
const off = bestOffset(ut, notes, 15, shift);
const al = alignChords(ut.map((c) => c.name), notes, { shift, prior: ut.map((c) => c.t + off.offset) });
const to = ut.map((c, i) => (al ? al[i].t : c.t + off.offset));
const warp = (lyrics, from, too) => lyrics.map((l) => {
  const map = (t) => { let i = 0; while (i + 1 < from.length && from[i + 1] <= t) i++; const j = Math.min(i + 1, from.length - 1);
    return j === i || from[j] === from[i] ? t - from[i] + too[i] : too[i] + (too[j] - too[i]) * (t - from[i]) / (from[j] - from[i]); };
  return { ...l, t: map(l.t), parts: l.parts && l.parts.map((p) => ({ ...p, t: map(p.t) })) };
});
const oldL = warp(ul, ut.map((c) => c.t), to);
const newL = ul.map((l) => ({ ...l, t: l.t + off.offset, parts: l.parts && l.parts.map((p) => ({ ...p, t: p.t + off.offset })) }));

const env = decode();
const peaks = []; for (let f = 1; f < env.onset.length - 1; f++) if (env.onset[f] > 6 && env.onset[f] >= env.onset[f - 1] && env.onset[f] > env.onset[f + 1]) peaks.push(f * env.hop);
const dist = (L) => {
  const ts = L.flatMap((l) => (l.parts || []).map((p) => p.t)); if (!ts.length) return null;
  const ds = ts.map((t) => Math.min(...peaks.map((p) => Math.abs(p - t)))).sort((a, b) => a - b);
  return { syllables: ts.length, median: +ds[ds.length >> 1].toFixed(3), within150ms: +(ds.filter((d) => d < 0.15).length / ds.length).toFixed(2) };
};
const onsetNear = (t) => { const f = Math.round(t / env.hop); let mm = 0; for (let k = f - 2; k <= f + 2; k++) if (k >= 0 && k < env.onset.length && env.onset[k] > mm) mm = env.onset[k]; return mm; };
const raw = ul.flatMap((l) => (l.parts || []).map((p) => p.t));
console.log(JSON.stringify({
  trimmed, chordOffset: off.offset, alignedChords: !!al,
  vocalOffsetFromRawTab: lyricOffset(raw, onsetNear, 30),
  old: { before: dist(oldL), refined: dist(refineLyrics(oldL, env)) },
  new: { before: dist(newL), refined: dist(refineLyrics(newL, env)) },
}, null, 1));
