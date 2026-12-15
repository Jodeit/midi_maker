// Loop handles: once a loop is set, its start and end can be dragged, on the notes (falling notes or sheet
// music) and on the seek bar. Pure helpers; app.js does the pointer work.

export const MIN_LOOP = 0.25; // seconds: the shortest loop a drag can make

/** The beat time nearest t, if one is within `within` seconds (beats = [{t}] sorted). */
export function nearBeat(beats, t, within = Infinity) {
  if (!beats?.length) return t;
  let lo = 0, hi = beats.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m].t <= t) lo = m; else hi = m; }
  const best = Math.abs(beats[lo].t - t) <= Math.abs(beats[hi].t - t) ? beats[lo].t : beats[hi].t;
  return Math.abs(best - t) <= within ? best : t;
}

/**
 * The loop with one edge ('a' start, 'b' end) moved to time t: snapped to the nearest beat, kept inside the
 * song, and never closer than MIN_LOOP to the other edge (an edge can't be dragged past the other one).
 */
export function moveEdge(loop, edge, t, { duration = Infinity, beats = null, snap = true } = {}) {
  if (snap) t = nearBeat(beats, t);
  t = Math.max(0, Math.min(duration, t));
  if (edge === 'a') return { a: Math.min(t, loop.b - MIN_LOOP), b: loop.b };
  return { a: loop.a, b: Math.max(t, loop.a + MIN_LOOP) };
}

/** Which edge (if any) a touch at pos grabs: edges = { a, b } screen positions on one axis; nearest within tol. */
export function edgeAt(edges, pos, tol = 22) {
  if (!edges) return null;
  const da = edges.a == null ? Infinity : Math.abs(pos - edges.a), db = edges.b == null ? Infinity : Math.abs(pos - edges.b);
  if (Math.min(da, db) > tol) return null;
  return da <= db ? 'a' : 'b';
}

/** x of time t on an <input type=range> of width w (0..max) whose thumb is thumb px wide. */
export function rangeX(t, max, w, thumb = 26) {
  const f = max > 0 ? Math.max(0, Math.min(1, t / max)) : 0;
  return thumb / 2 + f * (w - thumb);
}
/** And back: the time at x. */
export function rangeT(x, max, w, thumb = 26) {
  const f = (x - thumb / 2) / Math.max(1, w - thumb);
  return Math.max(0, Math.min(1, f)) * max;
}
