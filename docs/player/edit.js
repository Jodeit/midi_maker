// Editing a loaded score: swap the notes of one section, undo, and write the result back to MIDI.
// No DOM here, so it can be tested on its own.

const EPS = 1e-6;
const clean = (n) => ({ t: n.t, d: n.d, p: n.p, v: n.v, hand: n.hand === 'L' ? 'L' : 'R' });

/** Notes that start inside [a, b). */
export function notesIn(score, a, b) {
  return score.notes.filter((n) => n.t >= a - EPS && n.t < b - EPS).map(clean);
}

/** Replace the notes that start inside [a, b) with `repl`. Changes the score in place. */
export function splice(score, a, b, repl) {
  const keep = score.notes.filter((n) => !(n.t >= a - EPS && n.t < b - EPS));
  score.notes = [...keep, ...repl.map(clean)].sort((x, y) => x.t - y.t || x.p - y.p);
  refresh(score);
  return score;
}

/** Recompute the score's length and pitch range after its notes changed. */
export function refresh(score) {
  const ns = score.notes;
  score.duration = ns.reduce((m, n) => Math.max(m, n.t + n.d), 0);
  if (ns.length) {
    score.lo = Math.min(...ns.map((n) => n.p));
    score.hi = Math.max(...ns.map((n) => n.p));
  }
}

/** Undo stack of whole-note-list snapshots (a song is a few thousand notes, so this is cheap). */
export class History {
  constructor() { this.stack = []; }
  get size() { return this.stack.length; }
  push(score) { this.stack.push(score.notes.map(clean)); if (this.stack.length > 50) this.stack.shift(); }
  undo(score) {
    if (!this.stack.length) return false;
    score.notes = this.stack.pop();
    refresh(score);
    return true;
  }
}

/** Score -> standard MIDI file bytes, two tracks named the way midi_maker names them. */
export function toMidiBytes(score) {
  const m = new window.Midi();
  m.header.setTempo(score.tempo || 120);
  m.header.name = score.title || '';
  if (score.songId) m.header.meta.push({ type: 'text', text: 'midimaker-song:' + score.songId, ticks: 0 });
  for (const [hand, name] of [['R', 'Right Hand'], ['L', 'Left Hand']]) {
    const tr = m.addTrack();
    tr.name = name;
    for (const n of score.notes) if (n.hand === hand) tr.addNote({ midi: n.p, time: n.t, duration: n.d, velocity: n.v });
  }
  return m.toArray();
}

/** The song id midi_maker writes into its MIDI files ("midimaker-song:<id>" text event), or null. */
export function songIdFrom(meta = []) {
  for (const e of meta) {
    const hit = /^midimaker-song:([0-9a-f]{10})$/.exec((e.text || '').trim());
    if (hit) return hit[1];
  }
  return null;
}
