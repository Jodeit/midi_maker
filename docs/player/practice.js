// Practice time: seconds played per day and per song, for "Your practice" in the ⓘ Song card and the app's
// Songs list. Kept in one localStorage entry: { days: { 'YYYY-MM-DD': secs }, songs: { title: { secs, days: [dates] } } }.

const KEY = 'player.practice';
const dayOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function loadLog(store) {
  try {
    const o = JSON.parse(store[KEY] || 'null');
    if (o?.days && o?.songs && typeof o.days === 'object' && typeof o.songs === 'object') {
      return {
        days: Object.assign(Object.create(null), o.days),
        songs: Object.assign(Object.create(null), o.songs),
      };
    }
  } catch {}
  return { days: Object.create(null), songs: Object.create(null) };
}

/** Add `secs` of practice on `title` at `now`. */
export function record(store, title, secs, now = new Date()) {
  if (!(secs > 0)) return loadLog(store);
  const log = loadLog(store), day = dayOf(now);
  log.days[day] = (Object.hasOwn(log.days, day) ? log.days[day] : 0) + secs;
  const s = Object.hasOwn(log.songs, title) ? log.songs[title] : (log.songs[title] = { secs: 0, days: [] });
  s.secs += secs;
  if (s.days[s.days.length - 1] !== day) s.days.push(day);
  if (s.days.length > 60) s.days.splice(0, s.days.length - 60);
  const days = Object.keys(log.days).sort(); // keep a year
  if (days.length > 366) for (const d of days.slice(0, days.length - 366)) delete log.days[d];
  try { store[KEY] = JSON.stringify(log); } catch {}
  return log;
}

/** { today, week (last 7 days), streak (days in a row up to today or yesterday), song: { secs, days } } in seconds. */
export function summary(log, title, now = new Date()) {
  const back = (n) => { const d = new Date(now); d.setDate(d.getDate() - n); return dayOf(d); };
  const daySecs = (k) => (log?.days && Object.hasOwn(log.days, k) ? log.days[k] : 0);
  let week = 0;
  for (let i = 0; i < 7; i++) week += daySecs(back(i));
  let streak = 0, i = daySecs(back(0)) >= 60 ? 0 : 1; // today counts once you've played a minute
  while (daySecs(back(i)) >= 60) { streak++; i++; }
  const s = title && log?.songs && Object.hasOwn(log.songs, title) ? log.songs[title] : null;
  return { today: daySecs(back(0)), week, streak, song: s ? { secs: s.secs, days: s.days.length } : null };
}

/** 75 -> "1 min", 4000 -> "1 h 7 min" */
export function mins(secs) {
  const m = Math.round(secs / 60);
  if (m < 1) return 'under a minute';
  return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
}
