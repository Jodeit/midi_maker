// Which instrument each note of a song came from. A song made from a recording is one piano arrangement of the
// whole band, so the notes carry no instrument. Once the mixer has decoded the separated parts, each note is
// matched to the part that is loudest at its pitch (and the pitch's first overtones, and an octave either side,
// since an arrangement moves lines by octaves) while the note sounds. Drums are left out: they have no pitches.

export const SOURCES = ['vocals', 'guitar', 'piano', 'bass', 'other'];
export const SOURCE_LETTER = { vocals: 'V', guitar: 'G', piano: 'P', bass: 'B', other: 'O' };
export const SOURCE_NAME = { piano: 'Piano', guitar: 'Guitar', bass: 'Bass', other: 'Other', vocals: 'Vocals' };
export const SOURCE_COLORS = {
  dark: { piano: '#2ee6c5', guitar: '#ffc94d', bass: '#6ea8ff', other: '#b88cff', vocals: '#ff6fa5' },
  darkDim: { piano: '#1b947f', guitar: '#a6822d', bass: '#4268a6', other: '#7454a8', vocals: '#a6476d' },
  light: { piano: '#0c9e84', guitar: '#c78200', bass: '#2b6be0', other: '#7d4be0', vocals: '#d63674' },
  lightDim: { piano: '#79cfc0', guitar: '#e6c27a', bass: '#92b5f0', other: '#bca0f0', vocals: '#e89cb8' },
};

const freq = (p) => 440 * 2 ** ((p - 69) / 12);

const HARMONICS = [[1, 1], [2, 0.5], [3, 0.33], [0.5, 0.4]];

/** How strongly a part plays pitch p over x[a..b): its fundamental, first overtones and the octave below, all
 *  measured in one pass over the samples (four Goertzel filters side by side). */
export function pitchStrength(x, a, b, p, rate) {
  const f = freq(p), nyq = rate / 2 - 200;
  const c = [0, 0, 0, 0], w = [0, 0, 0, 0];
  let n = 0;
  for (const [mult, wgt] of HARMONICS) {
    const g = f * mult;
    if (g > 25 && g < nyq) { c[n] = 2 * Math.cos((2 * Math.PI * g) / rate); w[n] = wgt; n++; }
  }
  const [c0, c1, c2, c3] = c;
  let a1 = 0, a2 = 0, b1 = 0, b2 = 0, d1 = 0, d2 = 0, e1 = 0, e2 = 0;
  for (let i = a; i < b; i++) {
    const v = x[i];
    let t = v + c0 * a1 - a2; a2 = a1; a1 = t;
    t = v + c1 * b1 - b2; b2 = b1; b1 = t;
    t = v + c2 * d1 - d2; d2 = d1; d1 = t;
    t = v + c3 * e1 - e2; e2 = e1; e1 = t;
  }
  const len2 = (b - a) * (b - a);
  const pow = (s1, s2, k) => (s1 * s1 + s2 * s2 - k * s1 * s2) / len2;
  const st = [[a1, a2], [b1, b2], [d1, d2], [e1, e2]];
  let e = 0;
  for (let k = 0; k < n; k++) e += w[k] * pow(st[k][0], st[k][1], c[k]);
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
