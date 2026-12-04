// "Fix section": send the looped section to the midi_maker server, which re-runs the models
// on that stretch of the recording and returns candidate replacements. Tap one to hear it in
// place (optionally with the original song), then keep it or cancel. Undo and Save live here too.
import { notesIn, splice, History, toMidiBytes } from './edit.js';

const $ = (id) => document.getElementById(id);
const backend = () => (localStorage.backend || '').replace(/\/$/, '');
const url = (path) => backend() + path + (path.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(localStorage.key || '');
const fmt = (t) => Math.floor(t / 60) + ':' + (t % 60).toFixed(1).padStart(4, '0');
const KIND = { current: 'Now', cleanup: 'Clean-up', hands: 'Hands', transcribe: 'Re-run', cover: 'New take' };

export class Fixer {
  /** opts: { engine: () => Engine, piano, changed: () => void, say: (text, isError) => void } */
  constructor({ engine, piano, changed, say }) {
    Object.assign(this, { eng: engine, piano, changed, say });
    this.history = new History();
    this.open = false;
    this.listening = false;
    $('fix').onclick = () => this.start();
    $('fxCancel').onclick = $('fxClose').onclick = () => this.cancel();
    $('fxUse').onclick = () => this.use();
    $('fxListen').onclick = () => (this.listening ? this.stopListen() : this.listen());
    $('fxHear').onchange = () => { localStorage['player.fixHear'] = $('fxHear').value; if (this.listening) this.applyHear(); };
    $('fxHear').value = localStorage['player.fixHear'] || 'both';
    $('undo').onclick = () => this.undo();
    $('save').onclick = () => this.save();
    this.sync();
  }

  get score() { return this.eng()?.score; }

  /** A different song was opened: its edits start fresh. */
  reset() {
    if (this.open) this.cancel();
    this.history = new History();
    this.edited = false;
    this.sync();
  }

  /** Header buttons follow the state (called after any change). */
  sync() {
    $('undo').hidden = !this.history.size || this.open;
    $('save').hidden = !this.edited;
    $('fix').disabled = this.open;
  }

  async start() {
    const e = this.eng(), s = this.score;
    if (!e || this.open) return;
    if (!s.songId) return this.say('Only MIDI made by your midi_maker server can be fixed (it remembers the song). Make it again on the Make MIDI page.', 1);
    if (!backend()) return this.say('Set your server address on the Make MIDI page first.', 1);
    if (!e.loop) return this.say('First loop the part to fix: press Loop at its start, then again at its end.', 1);
    e.playing = false; this.piano.stopAll();
    this.a = e.loop.a; this.b = e.loop.b;
    this.history.push(s);               // cancel = undo back to this
    this.open = true; this.cands = []; this.pick = 0; this.song = null;
    $('fixPanel').hidden = false;
    $('fxTitle').textContent = `Fix ${fmt(this.a)} – ${fmt(this.b)}`;
    $('fxList').replaceChildren();
    for (const id of ['fxListen', 'fxUse']) $(id).disabled = true;
    this.sync();
    const t0 = Date.now();
    const tick = setInterval(() => { $('fxStatus').textContent = `Re-running the models… ${Math.round((Date.now() - t0) / 1000)} s (usually under a minute)`; }, 500);
    try {
      const r = await fetch(url(`/api/songs/${s.songId}/fix`), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start: this.a, end: this.b, notes: notesIn(s, this.a, this.b) }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'The server answered HTTP ' + r.status);
      if (!this.open) return;            // cancelled while waiting
      this.a = j.start; this.b = j.end;  // the server snaps the ends to beats
      e.loop = { a: this.a, b: this.b };
      $('fxTitle').textContent = `Fix ${fmt(this.a)} – ${fmt(this.b)}`;
      this.cands = [{ kind: 'current', label: 'What you have now', note: '', notes: notesIn(s, this.a, this.b) }, ...j.candidates];
      $('fxStatus').textContent = j.candidates.length
        ? 'Tap a version to try it in place, then Listen.'
        : 'No different versions came back for this part.';
      this.render();
      this.select(0);
      for (const id of ['fxListen', 'fxUse']) $(id).disabled = false;
      this.loadSong(s.songId);
    } catch (err) {
      if (this.open) $('fxStatus').textContent = 'Could not fix this section: ' + (err.message === 'Failed to fetch' ? 'the server did not answer. Is it running?' : err.message);
    } finally { clearInterval(tick); }
  }

  render() {
    $('fxList').replaceChildren(...this.cands.map((c, i) => {
      const b = document.createElement('button');
      b.className = 'fx-c';
      b.innerHTML = `<small>${KIND[c.kind] || c.kind}</small><b></b><span></span>`;
      b.querySelector('b').textContent = c.label;
      b.querySelector('span').textContent = `${c.notes.length} notes` + (c.note ? ' · ' + c.note : '');
      b.onclick = () => this.select(i);
      return b;
    }));
  }

  /** Put candidate i into the score in place of the section. */
  select(i) {
    const e = this.eng();
    this.pick = i;
    splice(e.score, this.a, this.b, this.cands[i].notes);
    e.reset(e.time);
    this.changed();
    [...$('fxList').children].forEach((b, k) => b.classList.toggle('on', k === i));
  }

  use() {
    this.stopListen();
    this.close();
    if (this.pick === 0) { this.history.undo(this.score); this.changed(); this.sync(); return; } // nothing changed
    this.edited = true;
    this.sync();
    this.say(`Section replaced with "${this.cands[this.pick].label}". Undo puts it back; Save keeps it.`);
    setTimeout(() => this.say(''), 4000);
  }

  cancel() {
    if (!this.open) return;
    this.stopListen();
    this.history.undo(this.score);
    this.eng().reset(this.eng().time);
    this.changed();
    this.close();
  }

  close() { this.open = false; $('fixPanel').hidden = true; this.sync(); }

  undo() {
    if (this.open || !this.history.undo(this.score)) return;
    this.eng().reset(this.eng().time);
    this.edited = true;
    this.changed();
    this.sync();
  }

  /** Download the edited MIDI and keep it as the song the Practice button opens. */
  save() {
    const s = this.score, bytes = toMidiBytes(s);
    let bin = '';
    for (const x of bytes) bin += String.fromCharCode(x);
    const name = (s.title || 'song').replace(/[\\/:*?"<>|]+/g, ' ').trim() + ' (edited).mid';
    try { localStorage['midimaker.last'] = btoa(bin); localStorage['midimaker.lastName'] = name; } catch {}
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'audio/midi' }));
    a.download = name;
    document.body.append(a); a.click(); a.remove();
    this.edited = false;
    this.sync();
    this.say('Saved. The edited version also opens from Practice next time.');
    setTimeout(() => this.say(''), 4000);
  }

  // ---------- listening: both hands played by the computer, optionally with the recording ----------

  async loadSong(id) {
    try {
      const r = await fetch(url(`/api/songs/${id}/audio?start=${this.a}&end=${this.b}`));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = await r.arrayBuffer();
      this.song = await new Promise((ok, fail) => this.piano.context.decodeAudioData(buf, ok, fail));
    } catch (err) {
      console.warn('original audio unavailable', err);
      this.song = null;
    }
  }

  listen() {
    const e = this.eng();
    this.saved = { hands: { ...e.hands }, wait: e.wait, speed: e.speed, countIn: e.countIn, metronome: e.metronome };
    Object.assign(e, { hands: { R: 'auto', L: 'auto' }, wait: false, speed: 1, countIn: false, metronome: false });
    e.loop = { a: this.a, b: this.b };
    this.piano.start();
    e.seek(this.a);
    e.playing = true;
    this.listening = true;
    this.last = e.time;
    this.applyHear();
    $('fxListen').textContent = '■ Stop';
  }

  stopListen() {
    if (!this.listening) return;
    const e = this.eng();
    this.listening = false;
    e.playing = false;
    Object.assign(e, this.saved);
    this.piano.stopAll();
    this.piano.muted = false;
    this.stopSong();
    $('fxListen').textContent = '▶ Listen';
  }

  applyHear() {
    const hear = $('fxHear').value;
    this.piano.muted = hear === 'song';
    this.stopSong();
    if (hear !== 'midi') this.playSong(this.eng().time - this.a);
  }

  playSong(offset) {
    if (!this.song) return;
    const ctx = this.piano.context;
    this.src = ctx.createBufferSource();
    this.src.buffer = this.song;
    this.src.connect(ctx.destination);
    // Tone schedules notes a little ahead; start the recording with the same delay so they line up
    const ahead = this.piano.Tone.getContext().lookAhead || 0;
    this.src.start(ctx.currentTime + ahead, Math.max(0, offset));
  }

  stopSong() { try { this.src?.stop(); } catch {} this.src = null; }

  /** Called every frame: restart the recording when the loop wraps, stop when playback stops. */
  tick() {
    if (!this.listening) return;
    const e = this.eng();
    if (!e.playing) return this.stopListen();
    if (e.time < this.last - 0.2 && $('fxHear').value !== 'midi') { this.stopSong(); this.playSong(e.time - this.a); }
    this.last = e.time;
  }
}
