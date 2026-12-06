/**
 * Thin out a dense transcription so it is playable, from 0 (every note) to 100 (melody + bass line).
 * Per hand, notes that start within 60 ms form a chord. As the level rises we:
 *  - cap the chord size (keeping the right hand's top note and the left hand's bottom note),
 *  - drop the quietest notes and very short ones,
 *  - drop chords that come too soon after the previous one in the same hand.
 * The top of the right hand (melody) and bottom of the left hand (bass) are dropped last.
 */
export function simplify(score, level) {
  if (!level) return score;
  const s = Math.min(1, Math.max(0, level / 100));
  const maxChord = Math.max(1, Math.round(6 - 5 * s));            // 6 notes -> 1 note
  const minDur = 0.12 * s;                                         // seconds
  const minGap = 0.25 * s * s;                                     // seconds between chords in one hand
  const vels = score.notes.map((n) => n.v ?? 0.7).sort((a, b) => a - b);
  const vCut = vels[Math.floor(Math.min(0.6 * s, 0.95) * (vels.length - 1))] ?? 0;

  const keep = [];
  for (const hand of ['R', 'L']) {
    const notes = score.notes.filter((n) => n.hand === hand).sort((a, b) => a.t - b.t || a.p - b.p);
    let i = 0, lastT = -1e9;
    while (i < notes.length) {
      const chord = [notes[i]];
      while (i + chord.length < notes.length && notes[i + chord.length].t - notes[i].t < 0.06) chord.push(notes[i + chord.length]);
      i += chord.length;
      // the note that carries the line: highest in the right hand, lowest in the left
      const lead = hand === 'R' ? chord.reduce((a, b) => (b.p > a.p ? b : a)) : chord.reduce((a, b) => (b.p < a.p ? b : a));
      const loud = Math.max(...chord.map((n) => n.v ?? 0.7));
      if (chord[0].t - lastT < minGap && loud < 0.9) continue;     // too soon after the last chord, unless accented
      const rest = chord.filter((n) => n !== lead && (n.v ?? 0.7) >= vCut && n.d >= minDur)
        .sort((a, b) => (b.v ?? 0.7) - (a.v ?? 0.7))
        .slice(0, maxChord - 1);
      const leadOk = lead.d >= minDur * 0.5 && (lead.v ?? 0.7) >= vCut * 0.5;
      const picked = leadOk ? [lead, ...rest] : rest;
      if (!picked.length) continue;
      keep.push(...picked);
      lastT = chord[0].t;
    }
  }
  // notes of other hands (if any) pass through untouched
  keep.push(...score.notes.filter((n) => n.hand !== 'R' && n.hand !== 'L'));
  keep.sort((a, b) => a.t - b.t || a.p - b.p);
  return { ...score, notes: keep };
}
