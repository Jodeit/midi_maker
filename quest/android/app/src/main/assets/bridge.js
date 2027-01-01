// Runs in the player's page inside the Quest app, before the page's own code. It gives the page the piano (as Web MIDI)
// and tells the app what is playing, so the app can draw the notes over the real keys.
(() => {
  // ---------- the piano ----------
  const access = { inputs: new Map(), outputs: new Map(), sysexEnabled: false, onstatechange: null, addEventListener() {}, removeEventListener() {} };
  navigator.requestMIDIAccess = async () => access;
  const ask = navigator.permissions?.query?.bind(navigator.permissions);
  if (ask) navigator.permissions.query = (d) => (d?.name === 'midi' ? Promise.resolve({ state: 'granted', onchange: null }) : ask(d));
  const Q = window.KeysQuest = {
    keyboards(names) {
      access.inputs.clear();
      names.forEach((name, i) => access.inputs.set(String(i), { id: String(i), name, type: 'input', state: 'connected', connection: 'open', onmidimessage: null }));
      access.onstatechange?.({ port: null });
    },
    midi(batch) { const to = access.inputs.values().next().value; for (const m of batch) to?.onmidimessage?.({ data: m, target: to }); },
  };

  // ---------- what is playing ----------
  const P = () => window.__player, R = () => P()?.remote;
  let score = null, count = -1, stateAt = 0, ready = false;
  /** Bits: 1 you play the right hand, 2 the left, 4 the song waits for you. */
  const flags = (e) => (e.hands.R === 'you' ? 1 : 0) | (e.hands.L === 'you' ? 2 : 0) | (e.playing && e.waiting ? 4 : 0);
  function tick(now) {
    requestAnimationFrame(tick);
    const e = P()?.engine;
    if (!R()) return;
    if (!ready) { ready = true; R().enter(); KeysHost.ready(); }
    if (!e) return;
    if (e.score !== score || e.score.notes.length !== count) {
      score = e.score; count = score.notes.length;
      KeysHost.notes(JSON.stringify(score.notes.map((n) => [+n.t.toFixed(4), +n.d.toFixed(4), n.p, n.hand === 'L' ? 1 : 0])));
    }
    KeysHost.frame(e.time, e.playing && !e.waiting ? e.speed : 0, flags(e));
    if (now - stateAt > 200) { stateAt = now; KeysHost.state(JSON.stringify(R().state())); }
  }
  requestAnimationFrame(tick);

  // ---------- what the thumbs do ----------
  Q.act = async (what) => {
    const r = R(), was = r?.state();
    if (!was) return;
    const say = (t) => KeysHost.say(t);
    switch (what) {
      case 'toggle-play': await r.togglePlay(); say(r.state().playing ? '▶ Play' : 'Paused'); break;
      case 'seek-back': r.seekBy(-5); say('◀◀ 5 seconds'); break;
      case 'seek-forward': r.seekBy(5); say('5 seconds ▶▶'); break;
      case 'speed-up': case 'speed-down': r.speedBy(what === 'speed-up' ? 5 : -5); say('Speed ' + r.state().speed + '%'); break;
      case 'loop': r.loop(); say({ on: 'Loop on', start: 'Loop starts here. Tap again at its end', off: 'Loop off' }[r.state().loop]); break;
      case 'part-back': case 'part-forward': {
        const on = what === 'part-forward';
        say(!was.parts ? 'This song has no parts' : !r.part(on ? 1 : -1) ? (on ? 'That was the last part' : 'Whole song') : r.state().part || 'Whole song'); break;
      }
      case 'hands': r.hands(); say(r.state().hands); break;
      case 'wait': r.wait(); say(r.state().wait ? 'Waits for you' : 'Plays along'); break;
      case 'pause': r.pause(); break;
    }
  };

  // ---------- songs: the ones in the app's Songs folder, in this page, and built in ----------
  let list = [];
  Q.songs = async () => {
    R().pause();
    const have = await R().songs(), names = new Set(have.map((s) => s.name.normalize('NFC')));
    const copied = await fetch('/songs/').then((r) => r.json()).catch(() => []);
    list = [...copied.filter((s) => !names.has(s.name.normalize('NFC'))).map((s) => ({ name: s.name, sub: s.files.length > 1 ? 'with the recording' : 'notes only', open: () => bring(s) })), ...have];
    KeysHost.songs(JSON.stringify(list.map(({ name, sub }) => ({ name, sub }))));
  };
  async function bring(s) {
    const files = [];
    for (const name of s.files) {
      const r = await fetch('/songs/' + encodeURIComponent(name));
      if (!r.ok) throw new Error('Could not read ' + name);
      files.push(new File([await r.blob()], name));
    }
    await R().addFiles(files);
  }
  Q.open = async (i) => {
    const s = list[i];
    if (!s) return;
    KeysHost.say('Opening ' + s.name + '…');
    try { await s.open(); KeysHost.say(s.name); } catch (e) { console.error(e); KeysHost.say('That song did not open: ' + e.message); }
  };
})();
