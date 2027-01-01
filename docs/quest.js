// The practice player in VR (Quest Browser): its notes on a panel in front of you, with your room and your piano
// around it, run by thumb microgestures. The player itself is player.html in an iframe; this page only shows its
// canvas and presses its controls (window.__player.remote in player/app.js).
import * as THREE from 'three';
import { MicrogestureEdges, actionFor, isHandSource, playingKeys, FramePump } from './player/microgestures.js';

const $ = (id) => document.getElementById(id);
const status = (t) => { $('status').textContent = t; };
const frame = $('player');
const win = () => frame.contentWindow;
const remote = () => win()?.__player?.remote;

// The player is laid out at this size in VR (CSS pixels), drawn SHARP times finer.
const VIEW_W = 1200, VIEW_H = 675, SHARP = 1.5;
const PANEL_W = 2.4, PANEL_H = PANEL_W * VIEW_H / VIEW_W; // metres
const HUD_W = 1200, HUD_H = 150;
const C = { bg: '#0b1020', line: '#26345e', text: '#eef2ff', dim: '#9aa8d0', on: '#2dd4bf', btn: '#1b2750', hot: '#33467f' };
const FONT = 'system-ui, sans-serif';

// ---------- scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.domElement.style.display = 'none';
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 50);
const group = new THREE.Group(); // everything you see; it moves as one
scene.add(group);

/** A flat picture of a canvas, w metres wide. The texture is made again when the canvas changes size. */
function board(canvas, w, z = 0) {
  const make = () => {
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter;
    return t;
  };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, w * canvas.height / canvas.width), new THREE.MeshBasicMaterial({ map: make(), toneMapped: false }));
  mesh.position.z = z;
  let size = canvas.width + 'x' + canvas.height;
  mesh.userData.update = () => {
    const now = canvas.width + 'x' + canvas.height;
    if (now !== size) { size = now; mesh.material.map.dispose(); mesh.material.map = make(); }
    mesh.material.map.needsUpdate = true;
  };
  group.add(mesh);
  return mesh;
}
const drawing = (w, h) => {
  const c = document.createElement('canvas'); c.width = w * SHARP; c.height = h * SHARP;
  const g = c.getContext('2d'); g.scale(SHARP, SHARP);
  return { c, g };
};
const hudC = drawing(HUD_W, HUD_H), menuC = drawing(VIEW_W, VIEW_H);
let notes = null; // the player's canvas
const hud = board(hudC.c, PANEL_W);
hud.position.y = PANEL_H / 2 + hud.geometry.parameters.height / 2 + 0.03;
const menuBoard = board(menuC.c, PANEL_W, 0.02);
menuBoard.visible = false;
const dot = new THREE.Mesh(new THREE.CircleGeometry(0.012, 24), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
dot.visible = false; group.add(dot);

// ---------- where the panel is ----------
// Straight ahead of your head, a bit above the piano, kept as you left it (distance, height and size).
const PLACE = 'quest.place';
let place = { d: 2, dy: 0.05, k: 1 };
try { place = { ...place, ...JSON.parse(localStorage[PLACE] || '{}') }; } catch {}
const savePlace = () => { try { localStorage[PLACE] = JSON.stringify(place); } catch {} };
const head = new THREE.Vector3(), look = new THREE.Vector3();
let toPlace = true;
function readHead() {
  const cam = renderer.xr.getCamera();
  cam.getWorldPosition(head); cam.getWorldDirection(look);
}
function putPanel() {
  look.y = 0;
  if (look.lengthSq() < 0.01) look.set(0, 0, -1); // looking straight up or down
  look.normalize();
  group.position.copy(head).addScaledVector(look, place.d);
  group.position.y = head.y + place.dy;
  group.scale.setScalar(place.k);
  group.lookAt(head);
}

// ---------- what you can do ----------
let note = '', noteTill = 0; // what the last gesture did, shown large for a moment
const tell = (t, ms = 1400) => { note = t; noteTill = performance.now() + ms; };
let menu = null; // the open song list: { items, at }
function act(action) {
  const r = remote(), was = r?.state();
  if (!was) return;
  const now = () => r.state();
  switch (action) {
    case 'toggle-play': Promise.resolve(r.togglePlay()).then(() => tell(now().playing ? '▶ Play' : 'Paused')); break;
    case 'seek-back': r.seekBy(-5); tell('◀◀ 5 seconds'); break;
    case 'seek-forward': r.seekBy(5); tell('5 seconds ▶▶'); break;
    case 'speed-up': case 'speed-down': r.speedBy(action === 'speed-up' ? 5 : -5); tell('Speed ' + now().speed + '%'); break;
    case 'loop': r.loop(); tell({ on: 'Loop on', start: 'Loop starts here. Tap again at its end', off: 'Loop off' }[now().loop]); break;
    case 'part-back': case 'part-forward':
      tell(!was.parts ? 'This song has no parts' : !r.part(action === 'part-forward' ? 1 : -1) ? (action === 'part-forward' ? 'That was the last part' : 'Whole song')
        : now().part || 'Whole song'); break;
    case 'hands': r.hands(); tell(now().hands); break;
    case 'wait': r.wait(); tell(now().wait ? 'Wait for me' : 'Play along'); break;
    case 'recenter': toPlace = true; tell('Panel in front of you'); break;
    case 'size': place.k = { 1: 1.25, 1.25: 0.75 }[place.k] || 1; group.scale.setScalar(place.k); savePlace(); tell('Size ' + place.k * 100 + '%'); break;
    case 'exit': renderer.xr.getSession()?.end(); break;
    case 'songs': openMenu(); break;
    case 'menu-close': menu = null; break;
    case 'menu-up': if (menu) menu.at = Math.max(0, menu.at - 1); break;
    case 'menu-down': if (menu) menu.at = Math.min(menu.items.length - 1, menu.at + 1); break;
    case 'menu-open': openSong(); break;
  }
}

// ---------- songs ----------
// Yours in this browser and the built-in ones; and, when this page comes from the Mac (quest/serve.py), the songs there.
let macSongs = [];
const loadMac = async () => {
  try { const r = await fetch('mac-songs.json', { cache: 'no-store' }); macSongs = r.ok ? await r.json() : []; } catch { macSongs = []; }
};
async function openMenu() {
  remote().pause();
  const [have] = await Promise.all([remote().songs(), loadMac()]);
  const names = new Set(have.map((s) => s.name.normalize('NFC')));
  const mac = macSongs.filter((s) => !names.has(s.name.normalize('NFC')))
    .map((s) => ({ name: s.name, sub: s.files.length > 1 ? 'on the Mac, with the recording' : 'on the Mac', open: () => fromMac(s) }));
  const builtIn = have.findIndex((s) => !/^(with the recording|notes only)$/.test(s.sub));
  const cut = builtIn < 0 ? have.length : builtIn;
  const items = [...have.slice(0, cut), ...mac, ...have.slice(cut)];
  const title = remote().state()?.title;
  menu = { items, at: Math.max(0, items.findIndex((s) => s.name === title)) };
}
/** Brings a song over from the Mac into this browser, where it stays, and opens it. */
async function fromMac(s) {
  const files = [];
  for (const [i, name] of s.files.entries()) {
    tell(`Getting ${s.name} from the Mac… ${i + 1} of ${s.files.length}`, 60000);
    const r = await fetch('mac-songs/' + encodeURIComponent(name));
    if (!r.ok) throw new Error('The Mac did not send ' + name);
    files.push(new File([await r.blob()], name));
  }
  await remote().addFiles(files);
}
async function openSong() {
  const s = menu?.items[menu.at];
  if (!s) return;
  menu = null;
  tell('Opening ' + s.name + '…', 60000);
  try { await s.open(); tell(remote().state()?.title || s.name); }
  catch (e) { console.warn(e); tell(e.message || 'That song did not open', 5000); }
}

// ---------- drawing ----------
function rounded(g, x, y, w, h, r, fill, stroke) {
  g.beginPath(); g.roundRect(x, y, w, h, r);
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = 2; g.stroke(); }
}
function text(g, t, x, y, { size = 26, color = C.text, weight = 500, align = 'left', max = 0 } = {}) {
  g.font = `${weight} ${size}px ${FONT}`; g.fillStyle = color; g.textAlign = align; g.textBaseline = 'middle';
  if (max && g.measureText(t).width > max) {
    while (t.length > 1 && g.measureText(t + '…').width > max) t = t.slice(0, -1);
    t += '…';
  }
  g.fillText(t, x, y);
}
// Buttons for a pinch. Only while the music is stopped, so a hand on the keys can't press one.
const buttons = (s) => [
  ['toggle-play', '▶ Play'], ['songs', 'Songs'], ['loop', { on: 'Loop off', start: 'Loop end', off: 'Loop' }[s.loop]],
  ['hands', s.hands], ['wait', s.wait ? 'Waits for me' : 'Play along'], ['size', 'Size'], ['recenter', 'Recenter'], ['exit', 'Exit'],
];
const BTN_Y = 84, BTN_H = 54;
const btnAt = (i, n) => { const gap = 10, w = (HUD_W - 32 - gap * (n - 1)) / n; return { x: 16 + i * (w + gap), w }; };
let hot = null, hudKey = '', menuKey = '';
function drawHud(s) {
  const now = performance.now(), said = now < noteTill ? note : '';
  // the player's own messages, which its page shows over the notes
  const line = said || (s.waiting ? 'Waiting for you…' : '') || s.msg || s.lyric;
  const key = JSON.stringify([s, said, hot, !!menu]);
  if (key === hudKey) return;
  hudKey = key;
  const { g } = hudC;
  g.fillStyle = C.bg; g.fillRect(0, 0, HUD_W, HUD_H);
  const facts = [s.clock, s.speed + '%', s.hands + (s.listen ? '' : s.wait ? ' · waits' : ' · play along'), s.loop === 'on' ? (s.part || 'Loop') : s.loop === 'start' ? 'Loop: set its end' : '',
    s.keyboard ? '🎹' : ''].filter(Boolean).join('   ');
  g.font = `500 22px ${FONT}`;
  const fw = Math.min(760, g.measureText(facts).width);
  g.fillStyle = s.playing ? C.on : C.dim;
  if (s.playing) { g.beginPath(); g.moveTo(22, 26); g.lineTo(42, 38); g.lineTo(22, 50); g.fill(); }
  else { g.fillRect(22, 27, 7, 22); g.fillRect(34, 27, 7, 22); }
  const paused = !s.playing && !menu; // then the buttons have the second line, and news takes the title's place
  text(g, (paused && line) || s.title, 56, 38, { color: paused && line ? C.on : C.text, size: 28, weight: 650, max: HUD_W - 100 - fw });
  text(g, facts, HUD_W - 20, 38, { size: 22, color: C.dim, align: 'right', max: 760 });
  if (!paused) { if (line) text(g, line, HUD_W / 2, 108, { size: 34, weight: 600, color: said ? C.on : C.text, align: 'center', max: HUD_W - 40 }); }
  else buttons(s).forEach(([id, label], i, all) => {
    const { x, w } = btnAt(i, all.length);
    rounded(g, x, BTN_Y, w, BTN_H, 14, hot === id ? C.hot : id === 'toggle-play' ? '#14534c' : C.btn, hot === id ? C.on : C.line);
    text(g, label, x + w / 2, BTN_Y + BTN_H / 2 + 1, { size: 20, weight: 600, align: 'center', max: w - 12 });
  });
  hud.userData.update();
}
const ROWS = 8, ROW_Y = 84, ROW_H = 64;
const menuTop = () => Math.max(0, Math.min(menu.items.length - ROWS, menu.at - (ROWS >> 1)));
function drawMenu() {
  menuBoard.visible = !!menu;
  if (!menu) { menuKey = ''; return; }
  const key = menu.at + '/' + menu.items.length + '/' + hot;
  if (key === menuKey) return;
  menuKey = key;
  const { g } = menuC, top = menuTop();
  g.fillStyle = C.bg; g.fillRect(0, 0, VIEW_W, VIEW_H);
  text(g, 'Songs', 28, 44, { size: 34, weight: 700 });
  text(g, `${menu.at + 1} of ${menu.items.length}`, VIEW_W - 28, 44, { size: 24, color: C.dim, align: 'right' });
  menu.items.slice(top, top + ROWS).forEach((s, i) => {
    const on = top + i === menu.at, y = ROW_Y + i * ROW_H;
    if (on || hot === top + i) rounded(g, 16, y, VIEW_W - 32, ROW_H - 6, 12, on ? '#14534c' : C.btn, on ? C.on : C.line);
    text(g, s.name, 36, y + 30, { size: 27, weight: 600, max: 760 });
    text(g, s.sub, VIEW_W - 36, y + 30, { size: 21, color: on ? C.text : C.dim, align: 'right', max: 350 });
  });
  text(g, 'Thumb ▲ ▼ move · tap opens · ◀ closes, or point and pinch', VIEW_W / 2, VIEW_H - 34, { size: 22, color: C.dim, align: 'center' });
  menuBoard.userData.update();
}

// ---------- pointing and pinching (hands or controllers) ----------
const ray = new THREE.Raycaster(), dir = new THREE.Vector3(), from = new THREE.Vector3();
const aim = (c) => { c.getWorldPosition(from); c.getWorldDirection(dir).negate(); ray.set(from, dir); };
/** What a controller points at: { board, x, y (0..1 from the top left), point }. */
function pointed(c) {
  if (!c.visible) return null;
  aim(c);
  const hit = ray.intersectObjects([menu ? menuBoard : notes, hud].filter(Boolean), false)[0];
  return hit ? { board: hit.object, x: hit.uv.x, y: 1 - hit.uv.y, point: hit.point } : null;
}
/** The button or song row there (an action, or a row's number), or null. */
function target(p) {
  if (!p) return null;
  if (p.board === menuBoard) {
    if (!menu) return null; // (it closed since)
    const i = Math.floor((p.y * VIEW_H - ROW_Y) / ROW_H), n = menuTop() + i;
    return i >= 0 && i < ROWS && n < menu.items.length ? n : null;
  }
  const s = remote()?.state();
  if (p.board !== hud || !s || s.playing || menu) return null;
  const y = p.y * HUD_H, x = p.x * HUD_W;
  if (y < BTN_Y - 8) return null;
  const all = buttons(s);
  const i = all.findIndex((_, k) => { const b = btnAt(k, all.length); return x >= b.x && x <= b.x + b.w; });
  return i < 0 ? null : all[i][0];
}
let grab = null; // the panel, while a pinch moves it
const pointers = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  scene.add(c);
  c.addEventListener('selectstart', () => {
    const p = pointed(c), t = target(p), s = remote()?.state();
    if (!p || !s || s.playing || grab) return;
    c.userData.press = t;
    if (t == null && !menu) grab = { c, far: p.point.distanceTo(from), off: group.position.clone().sub(p.point) };
  });
  c.addEventListener('selectend', () => {
    if (grab?.c === c) {
      place.d = Math.max(0.6, Math.min(5, Math.hypot(group.position.x - head.x, group.position.z - head.z)));
      place.dy = Math.max(-1, Math.min(1.5, group.position.y - head.y));
      savePlace(); grab = null; return;
    }
    const t = c.userData.press; c.userData.press = null;
    if (t == null || target(pointed(c)) !== t) return; // moved off it
    if (typeof t === 'number') { if (menu) { menu.at = t; openSong(); } } else act(t);
  });
  return c;
});
function point() {
  hot = null; dot.visible = false;
  if (grab) {
    aim(grab.c);
    group.position.copy(from).addScaledVector(dir, grab.far).add(grab.off);
    group.lookAt(head);
    return;
  }
  if (remote()?.state()?.playing) return;
  for (const c of pointers) {
    const p = pointed(c);
    if (!p) continue;
    hot ??= target(p);
    dot.visible = true; dot.position.copy(group.worldToLocal(p.point.clone())); dot.position.z += 0.01;
    if (hot != null) break;
  }
}

// ---------- microgestures ----------
const edges = {};
let lastKeyAt = -Infinity, watched = null;
/** Notes when a key was last pressed, so a thumb at work on the keys isn't taken for a gesture. */
function watchKeys() {
  const e = win()?.__player?.engine;
  if (!e || e === watched) return;
  watched = e;
  const press = e.press.bind(e);
  e.press = (...a) => { lastKeyAt = performance.now(); return press(...a); };
}
function gestures(session) {
  for (const source of session.inputSources) {
    if (!isHandSource(source) || !source.gamepad) continue;
    const fired = (edges[source.handedness] ||= new MicrogestureEdges()).update(source.gamepad.buttons);
    if (!fired.length || playingKeys(performance.now(), lastKeyAt)) continue;
    act(actionFor(fired[0], source.handedness, !!menu));
  }
}

// ---------- session ----------
let pump = null;
function playerReady() {
  const w = win();
  if (!w || w === pump?.win && pump.doc === w.document) return;
  pump = new FramePump(w); pump.doc = w.document; ratio = null;
  const st = w.document.createElement('style');
  st.textContent = 'html.xr header, html.xr #lyric, html.xr #keyBar { display:none !important }';
  w.document.head.append(st);
}
/** Lays the player out at the panel's size (true), or back to the page's. */
let ratio = null; // the browser's own devicePixelRatio, to put back
function layout(on) {
  const w = win();
  document.body.classList.toggle('xr', on);
  frame.style.width = on ? VIEW_W + 'px' : ''; frame.style.height = on ? VIEW_H + 'px' : '';
  w.document.documentElement.classList.toggle('xr', on);
  if (on) {
    ratio ||= Object.getOwnPropertyDescriptor(w, 'devicePixelRatio');
    Object.defineProperty(w, 'devicePixelRatio', { configurable: true, get: () => SHARP });
  } else if (ratio) Object.defineProperty(w, 'devicePixelRatio', ratio);
  remote().resize();
}
let perf = null;
renderer.setAnimationLoop((t, xrFrame) => {
  // (an error must not end the loop: in the headset that would freeze everything you see)
  try { step(xrFrame); } catch (e) { if (String(e) !== lastError) { lastError = String(e); console.error(e); } }
});
let lastError = '';
function step(xrFrame) {
  const session = renderer.xr.getSession();
  if (!session || !xrFrame) return;
  const t0 = performance.now();
  watchKeys();
  gestures(session);
  pump.run();
  const s = remote()?.state();
  if (xrFrame.getViewerPose(renderer.xr.getReferenceSpace())) {
    readHead();
    if (toPlace) { toPlace = false; putPanel(); }
  }
  point();
  if (s) drawHud(s);
  drawMenu();
  notes.visible = !menu;
  if (!menu) notes.userData.update();
  renderer.render(scene, camera);
  if (perf) { perf.n++; perf.ms += performance.now() - t0; perf.max = Math.max(perf.max, performance.now() - t0); }
}

let mode = null, entering = false;
async function enter() {
  if (entering || renderer.xr.isPresenting) return;
  if (!remote()?.state()) return status('The player is still loading. Try again in a second.');
  entering = true;
  remote().enter(); // in the click: sound needs one
  try {
    status('Waiting for the headset… press Allow if it asks');
    const session = await navigator.xr.requestSession(mode, { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'] });
    playerReady();
    layout(true);
    notes ||= board(win().document.getElementById('stage'), PANEL_W); // (after layout: it takes the canvas's shape)
    pump.drive(true);
    toPlace = true; menu = null; hudKey = ''; grab = null;
    for (const k in edges) edges[k].reset();
    session.addEventListener('end', () => {
      pump.drive(false); layout(false);
      status('Ready');
    });
    // taken off, or the browser went away: its frames stop, and the recording must not play on without them
    session.addEventListener('visibilitychange', () => { if (session.visibilityState === 'hidden') remote().pause(); });
    await renderer.xr.setSession(session);
    renderer.xr.getReferenceSpace().addEventListener('reset', () => { toPlace = true; }); // you held the Meta button to recenter
    status('In VR');
    tell('Right thumb tap: play. Left thumb ▼: songs', 6000);
  } catch (e) {
    console.warn(e);
    status(e.name === 'NotAllowedError' ? 'The headset did not allow VR for this page. Press Enter VR and choose Allow.' : 'VR did not start: ' + e.message);
  } finally { entering = false; }
}

async function init() {
  // quest.html?emulate on this computer: Meta's WebXR emulator stands in for the headset (tests, and trying things out)
  if (new URLSearchParams(location.search).has('emulate') && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
    const { XRDevice, metaQuest3 } = await import('https://cdn.jsdelivr.net/npm/iwer@2.10.0/build/iwer.module.min.js');
    const device = new XRDevice(metaQuest3);
    device.installRuntime({ forceInstall: true });
    renderer.domElement.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;background:#6b6f76;pointer-events:none;display:none';
    new MutationObserver(() => { renderer.domElement.style.display = document.body.classList.contains('xr') ? 'block' : 'none'; }).observe(document.body, { attributes: true });
    window.__quest = { device, act, get menu() { return menu; }, get perf() { return perf; }, set perf(v) { perf = v; }, group, hudC, menuC, renderer, place, remote };
  } else window.__quest = { get perf() { return perf; }, set perf(v) { perf = v; } };
  if (frame.contentDocument?.readyState === 'complete' && win().__player) playerReady();
  frame.addEventListener('load', playerReady);
  if (!navigator.xr) return status('This browser has no WebXR. Open this page in Quest Browser.');
  const can = (m) => navigator.xr.isSessionSupported(m).catch(() => false);
  mode = await can('immersive-ar') ? 'immersive-ar' : await can('immersive-vr') ? 'immersive-vr' : null; // (your room behind the panel, where it can)
  if (!mode) return status('VR is not available here. Open this page in Quest Browser.');
  status('Ready');
  $('enter').disabled = false;
  $('enter').onclick = enter;
}
init();
