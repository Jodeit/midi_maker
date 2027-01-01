// Quest Browser exposes thumb microgestures as extra buttons on each hand's
// emulated gamepad (oculus-hand profile): 5 swipe-left, 6 swipe-right,
// 7 swipe-forward, 8 swipe-backward, 9 tap-thumb. Button 0 is the pinch.
// Pure mapping + edge detection, so it can be unit-tested without a headset.

export const MICROGESTURE_BUTTONS = {
  5: 'swipe-left',
  6: 'swipe-right',
  7: 'swipe-forward',
  8: 'swipe-backward',
  9: 'tap-thumb',
};

// What each gesture does in the practice player. Kept as data so the Quest
// page, docs and tests all agree.
export const GESTURE_ACTIONS = {
  'tap-thumb': 'toggle-play',
  'swipe-left': 'seek-back',
  'swipe-right': 'seek-forward',
  'swipe-forward': 'speed-up',
  'swipe-backward': 'speed-down',
};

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
