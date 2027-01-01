// The web song library: sorting picked files into songs, and what comes along from the app's saved state.
import assert from 'node:assert/strict';
import { groupFiles, songState } from '../docs/player/weblib.js';

// web library: files into songs
const f = (name) => ({ name });
const g = groupFiles(['A - B.mid', 'A - B.vocals.m4a', 'A - B.ug.json', 'Cafe\u0301.mid', 'Café.captions.json', 'lost.song.m4a', 'iPad-204A1B8B.json', '.DS_Store', 'x.musicxml'].map(f));
assert.deepEqual(g.songs.map((x) => [x.name, Object.keys(x.tracks).join(), !!x.tab, !!x.captions]), [['A - B', 'vocals', true, false], ['Café', '', false, true]]);
assert.equal(g.states.length, 1); assert.deepEqual(g.rest.map((x) => x.name), ['x.musicxml']);
// … and from the app's saved state only what belongs to a song, the newest of each
assert.deepEqual(songState([{ keys: { 'player.edits:x': { v: '1', t: 1 }, accessKey: { v: 'secret', t: 9 }, 'player.settings': { v: '{}', t: 9 } } },
  { keys: { 'player.edits:x': { v: '2', t: 2 }, 'player.cuts:y': { t: 3 } } }]), { 'player.edits:x': '2' });
