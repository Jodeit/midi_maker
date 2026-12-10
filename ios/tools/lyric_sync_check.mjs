// Check how well a song's tab lyrics line up with its vocal track, the way the player does it (old: warped
// chord by chord; new: one offset, then onto the singer). Run on the Mac with a song copied off the iPad:
//   npm i @tonejs/midi   (once, in the folder you run from)
//   node ios/tools/lyric_sync_check.mjs song.mid song.ug.json vocals.m4a
// Prints offsets and how far the syllables land from the singer's onsets. No song text is printed.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { ugSheet } from '../../docs/player/import-ug.js';
import { alignChords, bestOffset } from '../../docs/player/align.js';
import { vocalEnvelope, refineLyrics, lyricOffset } from '../../docs/player/lyrics.js';

const [midiPath, tabPath, vocPath] = process.argv.slice(2);
const { Midi } = createRequire(process.cwd() + '/')('@tonejs/midi');
const m = new Midi(readFileSync(midiPath));
const notes = m.tracks.flatMap((t) => t.notes.map((n) => ({ t: n.time, d: n.duration, p: n.midi, v: n.velocity })));
let trimmed = 0;
for (const e of m.header.meta || []) { const k = /midi_maker:trimmed=([\d.]+)/.exec(e.text || ''); if (k) trimmed = +k[1]; }
const ug = ugSheet(readFileSync(tabPath, 'utf8'));
if (!ug?.timed || !ug.lyrics) { console.log('tab has no timed lyrics (not an Official tab)'); process.exit(0); }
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

const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', vocPath, '-ac', '1', '-ar', '32000', '-f', 's16le', '-'], { maxBuffer: 1 << 30 });
const env = vocalEnvelope(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1), 32000);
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
