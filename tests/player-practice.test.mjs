import test from 'node:test';
import assert from 'node:assert/strict';
import { record, summary, loadLog, mins } from '../docs/player/practice.js';

test('practice log: minutes per day and song, streak', () => {
  const store = {};
  const day = (d, h = 20) => new Date(2026, 11, d, h);
  record(store, 'Song A', 600, day(12));
  record(store, 'Song A', 300, day(13));
  record(store, 'Song B', 30, day(13));
  record(store, 'Song A', 1200, day(14));
  let s = summary(loadLog(store), 'Song A', day(14, 22));
  assert.equal(s.today, 1200); assert.equal(s.week, 2130); assert.equal(s.streak, 3);
  assert.deepEqual(s.song, { secs: 2100, days: 3 });
  s = summary(loadLog(store), 'Song A', day(15, 8));
  assert.equal(s.streak, 3, 'a streak lasts until the end of the next day');
  assert.equal(s.today, 0);
  s = summary(loadLog(store), 'Nope', day(17));
  assert.equal(s.streak, 0); assert.equal(s.song, null);
  assert.equal(mins(20), 'under a minute'); assert.equal(mins(75), '1 min'); assert.equal(mins(4000), '1 h 7 min'); assert.equal(mins(3600), '1 h');
});

test('practice log: prototype-safe song titles like constructor and toString', () => {
  const store = {};
  const day = new Date(2026, 11, 14, 20);
  record(store, 'constructor', 120, day);
  record(store, 'toString', 60, day);
  const log = loadLog(store);
  assert.deepEqual(summary(log, 'constructor', day).song, { secs: 120, days: 1 });
  assert.deepEqual(summary(log, 'toString', day).song, { secs: 60, days: 1 });
  assert.equal(summary(log, 'valueOf', day).song, null);
});
