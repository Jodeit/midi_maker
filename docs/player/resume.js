// "Continue where you left off": where you were in each song (and part), with your loop and speed.
// Pure helpers; app.js saves while you practise and offers to jump back when the song opens again.

const PREFIX = 'player.resume:';
const MAX_SONGS = 60; // oldest are forgotten

/** The spot worth coming back to, or null (near the start or the end there's nothing to resume). */
export function spot(engine) {
  const t = Math.max(0, engine.time), dur = engine.score.duration;
  const loop = engine.loop ? { a: +engine.loop.a.toFixed(2), b: +engine.loop.b.toFixed(2) } : null;
  if (!loop && (t < 15 || t > dur - 10)) return null;
  return { t: +(loop ? loop.a : t).toFixed(2), loop, speed: Math.round(engine.speed * 100), at: Date.now() };
}

export function save(store, key, s) {
  const k = PREFIX + key;
  try {
    if (!s) { delete store[k]; return; }
    store[k] = JSON.stringify(s);
    const all = Object.keys(store).filter((x) => x.startsWith(PREFIX));
    if (all.length > MAX_SONGS) {
      const age = (x) => { try { return JSON.parse(store[x]).at || 0; } catch { return 0; } };
      all.sort((a, b) => age(a) - age(b)).slice(0, all.length - MAX_SONGS).forEach((x) => delete store[x]);
    }
  } catch {}
}

export function load(store, key, duration) {
  try {
    const s = JSON.parse(store[PREFIX + key] || 'null');
    if (!s || !(s.t >= 0) || s.t > duration) return null;
    if (s.loop && !(s.loop.b > s.loop.a && s.loop.b <= duration + 1)) s.loop = null;
    return s;
  } catch { return null; }
}

/** "Continue from bar 24 · loop bars 24–28 · 70%" */
export function label(s, bars) {
  const bar = (t) => {
    if (!bars?.length) return null;
    let n = bars[0].n;
    for (const b of bars) { if (b.t > t + 0.05) break; n = b.n; }
    return n;
  };
  const mmss = (t) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
  const at = (t) => (bar(t) != null ? 'bar ' + bar(t) : mmss(t));
  const parts = [];
  if (s.loop) {
    const a = bar(s.loop.a), b = bar(Math.max(s.loop.a, s.loop.b - 0.1));
    parts.push(a != null ? (a === b ? `Loop bar ${a}` : `Loop bars ${a}–${b}`) : `Loop ${mmss(s.loop.a)}–${mmss(s.loop.b)}`);
  } else parts.push('Continue from ' + at(s.t));
  if (s.speed && s.speed !== 100) parts.push(s.speed + '%');
  return parts.join(' · ');
}
