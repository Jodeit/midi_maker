import { buildScore } from './score.js';

/** Standard MIDI file bytes -> score. Uses the @tonejs/midi global (loaded by player.html). */
export function importMidi(bytes, title) {
  const m = new window.Midi(bytes);
  const tracks = m.tracks
    .filter((t) => t.channel !== 9 && !t.instrument?.percussion)
    .map((t) => ({
      name: t.name || t.instrument?.name || '',
      notes: t.notes.map((n) => ({ t: n.time, d: n.duration, p: n.midi, v: n.velocity })),
    }));
  let end = 1;
  for (const t of tracks) for (const n of t.notes) if (n.t + n.d > end) end = n.t + n.d;
  const score = buildScore(tracks, title || m.header.name || 'Untitled MIDI', midiGrid(m.header, end));
  // what the file's own grid is worth (beats.js gridKind): written music sits on it, a transcription doesn't
  const ppq = m.header.ppq || 480, q = ppq / 4, tol = ppq / 48;
  const ticks = m.tracks.flatMap((t) => t.notes.map((n) => n.ticks)).filter((x) => x != null);
  const on = ticks.filter((x) => { const r = x % q; return r <= tol || q - r <= tol; }).length;
  score.midi = {
    sigs: (m.header.timeSignatures || []).map((s) => s.timeSignature.join('/')),
    tempos: (m.header.tempos || []).length,
    onGrid: ticks.length ? on / ticks.length : 0,
  };
  // midi_maker notes how much of the video's lead-in it cut (server/pipeline.py), for chord sheets timed to the video
  for (const e of m.header.meta || []) {
    const k = /midi_maker:trimmed=([\d.]+)/.exec(e.text || '');
    if (k) score.trimmed = +k[1];
  }
  return score;
}

/** Bars and beats from the file's tempo and time-signature events. */
function midiGrid(header, end) {
  const ppq = header.ppq || 480;
  const sigs = (header.timeSignatures || []).map((s) => ({ ticks: s.ticks, num: s.timeSignature[0], den: s.timeSignature[1] }));
  if (!sigs.length || sigs[0].ticks > 0) sigs.unshift({ ticks: 0, num: 4, den: 4 });
  const bars = [], beats = [];
  let tick = 0, si = 0, inBar = 0, n = 1;
  for (let guard = 0; guard < 200000; guard++) {
    while (si + 1 < sigs.length && sigs[si + 1].ticks <= tick + 1e-6) { si++; inBar = 0; }
    const { num, den } = sigs[si];
    const t = header.ticksToSeconds(tick);
    if (t > end + 0.01) break;
    beats.push({ t, down: inBar === 0 });
    if (inBar === 0) bars.push({ t, n: n++ });
    inBar = (inBar + 1) % num;
    tick += (ppq * 4) / den;
  }
  return { bars, beats };
}
