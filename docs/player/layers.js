// Chords first, then the fills: one song seen at three levels.
//   chords: the piano part made from the chord sheet (lined up with the recording)
//   fills:  that chord part plus the notes of the transcription that aren't just the chords again:
//           the tune on top, runs, passing notes
//   full:   the transcription of the recording as it is
// Fill notes are marked n.fill = true so the roll can draw them differently.

/**
 * chordNotes, songNotes: [{ t, d, p, v, hand }]. chordList: [{ t, d, name }] with the pitch classes of each
 * chord in .pcs (Set). Returns notes for the chosen mode, time-sorted.
 */
export function layerNotes(mode, chordNotes, songNotes, chordList) {
  if (mode === 'full') return songNotes.map((n) => ({ ...n }));
  const base = chordNotes.map((n) => ({ ...n })).sort((a, b) => a.t - b.t || a.p - b.p);
  if (mode !== 'fills') return base;
  const fills = songNotes.filter((n) => isFill(n, chordList, base)).map((n) => ({ ...n, fill: true }));
  return [...base, ...fills].sort((a, b) => a.t - b.t || a.p - b.p);
}

/**
 * Is this transcription note a fill? Notes outside the chord sounding then are (passing notes, runs, colour).
 * Chord tones count as fills only above the chord part's right hand (that is the tune riding on top);
 * chord tones in or below it are the accompaniment the chord part already plays.
 */
export function isFill(n, chordList, chordNotes) {
  const c = chordAt(chordList, n.t + 0.01);
  const pc = ((n.p % 12) + 12) % 12;
  if (!c || !c.pcs?.has(pc)) return true;
  let top = -1;
  for (const m of chordNotes) { // chord notes are sorted and few per second
    if (m.t > n.t + 0.12) break;
    if (m.t + m.d > n.t - 0.05 && m.p > top) top = m.p;
  }
  return top >= 0 && n.p > top + 2;
}

function chordAt(list, t) {
  let lo = 0, hi = list.length - 1, best = null;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (list[m].t <= t) { best = list[m]; lo = m + 1; } else hi = m - 1; }
  return best && t < best.t + best.d ? best : null;
}

export const MODES = { chords: 'Chords', fills: 'Chords + fills', full: 'Full song' };
