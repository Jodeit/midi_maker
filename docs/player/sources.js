// Which instrument each note of a song came from. A song made from a recording is one piano arrangement of the
// whole band, so the notes carry no instrument. Once the mixer has decoded the separated parts, each note is
// matched to the part that is loudest at its pitch (and the pitch's first overtones, and an octave either side,
// since an arrangement moves lines by octaves) while the note sounds. Drums are left out: they have no pitches.

export const SOURCES = ['vocals', 'guitar', 'piano', 'bass', 'other'];
export const SOURCE_LETTER = { vocals: 'V', guitar: 'G', piano: 'P', bass: 'B', other: 'O' };

const freq = (p) => 440 * 2 ** ((p - 69) / 12);

/** Energy of one frequency in x[a..b) (Goertzel), per sample. */
function tone(x, a, b, f, rate) {
  const w = (2 * Math.PI * f) / rate, c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = a; i < b; i++) { const s0 = x[i] + c * s1 - s2; s2 = s1; s1 = s0; }
  return (s1 * s1 + s2 * s2 - c * s1 * s2) / ((b - a) * (b - a));
}

/** How strongly a part plays pitch p over x[a..b). */
export function pitchStrength(x, a, b, p, rate) {
  const f = freq(p), nyq = rate / 2 - 200;
  let e = 0;
  for (const [mult, wgt] of [[1, 1], [2, 0.5], [3, 0.33], [0.5, 0.4]]) {
    const g = f * mult;
    if (g > 25 && g < nyq) e += wgt * tone(x, a, b, g, rate);
  }
  return e;
}

/** Sets n.src on each note (a key of SOURCES) from the decoded parts { part: Int16Array } at `rate`.
 *  Works in slices so the page stays responsive; stops (returning false) when gone() turns true. */
export async function attributeSources(notes, parts, rate, gone = () => false) {
  const have = SOURCES.filter((s) => parts[s] && parts[s].length);
  if (!have.length) return false;
  let t0 = performance.now();
  for (const n of notes) {
    const len = Math.min(0.25, Math.max(0.1, n.d)); // long enough to tell low pitches apart, short enough to stay on the note
    const a = Math.max(0, Math.round((n.t + 0.01) * rate)), b = a + Math.round(len * rate);
    let best = null, top = 0;
    for (const s of have) {
      const x = parts[s];
      if (b > x.length) continue;
      const e = pitchStrength(x, a, b, n.p, rate);
      if (e > top) { top = e; best = s; }
    }
    n.src = best || undefined;
    if (performance.now() - t0 > 12) {
      await new Promise((r) => setTimeout(r, 0));
      if (gone()) return false;
      t0 = performance.now();
    }
  }
  return true;
}

/** Counts of notes per source. */
export function sourceCounts(notes) {
  const c = {};
  for (const n of notes) if (n.src) c[n.src] = (c[n.src] || 0) + 1;
  return c;
}
