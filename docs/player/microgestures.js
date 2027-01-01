// Quest Browser exposes thumb microgestures as extra buttons on each hand's
// emulated gamepad (oculus-hand profile): 5 swipe-left, 6 swipe-right,
// 7 swipe-forward, 8 swipe-backward, 9 tap-thumb. Button 0 is the pinch, 4 the menu.
// Only the pinch fires events, so the others are polled each frame.
// No DOM or WebXR here, so it can be tested without a headset.

export const MICROGESTURE_BUTTONS = {
  5: 'swipe-left',
  6: 'swipe-right',
  7: 'swipe-forward',
  8: 'swipe-backward',
  9: 'tap-thumb',
};

// What each gesture does. The right hand runs the music, the left hand picks what you practise.
export const GESTURE_ACTIONS = {
  right: {
    'tap-thumb': 'toggle-play',
    'swipe-left': 'seek-back',
    'swipe-right': 'seek-forward',
    'swipe-forward': 'speed-up',
    'swipe-backward': 'speed-down',
  },
  left: {
    'tap-thumb': 'loop',
    'swipe-left': 'part-back',
    'swipe-right': 'part-forward',
    'swipe-forward': 'hands',
    'swipe-backward': 'songs',
  },
};
// While the song list is open, either hand moves through it.
export const MENU_ACTIONS = {
  'tap-thumb': 'menu-open',
  'swipe-left': 'menu-close',
  'swipe-right': 'menu-open',
  'swipe-forward': 'menu-up',
  'swipe-backward': 'menu-down',
};
export const actionFor = (gesture, hand, menu = false) =>
  (menu ? MENU_ACTIONS : GESTURE_ACTIONS[hand] || GESTURE_ACTIONS.right)[gesture];

/**
 * Edge detector: feed it the pressed-state of one hand's gamepad buttons each
 * frame; it returns the gesture names that *started* this frame.
 */
export class MicrogestureEdges {
  constructor() { this.was = new Set(); }
  /** buttons: array-like of {pressed} (GamepadButton) or booleans. */
  update(buttons) {
    const now = new Set();
    const fired = [];
    for (const [index, name] of Object.entries(MICROGESTURE_BUTTONS)) {
      const b = buttons?.[index];
      const pressed = typeof b === 'boolean' ? b : !!b?.pressed;
      if (!pressed) continue;
      now.add(name);
      if (!this.was.has(name)) fired.push(name);
    }
    this.was = now;
    return fired;
  }
  reset() { this.was.clear(); }
}

/** Is this WebXR input source a hand that might carry microgestures? */
export function isHandSource(source) {
  return !!source && (source.hand != null ||
    (source.profiles || []).some((p) => p.includes('hand')));
}

// A thumb passing under the fingers looks a lot like a tap or a swipe. So a gesture doesn't count this soon after a
// key went down (only known with a MIDI keyboard or the mic).
export const QUIET_MS = 700;
export const playingKeys = (now, lastKeyAt, quiet = QUIET_MS) => now - lastKeyAt < quiet;

/**
 * Runs another window's requestAnimationFrame callbacks. The browser may stop a page's own frames while it shows a
 * WebXR session, and the player draws (and keeps time) in its own: in a session, call run() from the session's frames.
 * The callbacks get that window's own clock, not the session's.
 */
export class FramePump {
  constructor(win) {
    this.win = win; this.queue = new Map(); this.id = 0; this.driven = false; this.asked = false; this.turn = 0;
    this.native = win.requestAnimationFrame.bind(win);
    win.requestAnimationFrame = (cb) => { this.queue.set(++this.id, cb); this.ask(); return this.id; };
    win.cancelAnimationFrame = (id) => { this.queue.delete(id); };
  }
  ask() {
    if (this.driven || this.asked || !this.queue.size) return;
    this.asked = true;
    const turn = this.turn; // (a frame asked for before a session and delivered after it must not run a second loop)
    this.native(() => { if (turn === this.turn) { this.asked = false; this.run(); } });
  }
  /** driven: true while someone else calls run() (a session), false to use the window's own frames again. */
  drive(on) { this.driven = on; this.turn++; this.asked = false; this.ask(); }
  run() {
    const q = this.queue; this.queue = new Map();
    const now = this.win.performance.now();
    for (const cb of q.values()) try { cb(now); } catch (e) { console.error(e); }
  }
}
