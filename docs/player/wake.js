// Keeps the page's sound on.
//
// On the iPad, WebKit puts an AudioContext into the "interrupted" state (or "suspended") whenever the app's audio
// session is interrupted: making a song on the iPad (the heavy model work, or the page's process being reloaded
// after iPadOS ran short of memory), a YouTube preview playing and closing, another app taking the sound, the app
// going to the background. A context in that state stays silent until something calls resume(), and the old code
// only did that for "suspended", so after making a song the piano and the song could stay silent for good.
//
// keepAudioAlive() resumes every context that isn't running: on any tap or key (Safari allows it then), when the
// page comes back into view, when a context changes state, and when the app asks (window.__resumeAudio).

/** True when a context is stopped but can be started again. */
export const needsResume = (ctx) => !!ctx && ctx.state !== 'running' && ctx.state !== 'closed';

/** Resume each context that needs it. Returns how many it tried. */
export function resumeAll(contexts) {
  let n = 0;
  for (const ctx of contexts) {
    if (!needsResume(ctx)) continue;
    n++;
    try { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); } catch {}
  }
  return n;
}

/**
 * `contexts`: a function returning the page's AudioContexts (some may not exist yet).
 * `target`: where to listen (the window; a stand-in in tests).
 */
export function keepAudioAlive(contexts, target = globalThis) {
  const list = () => { try { return contexts().filter(Boolean); } catch { return []; } };
  const watched = new WeakSet();
  const resume = () => {
    const all = list();
    // a context made since last time: hear about its state changes too
    for (const ctx of all) {
      if (watched.has(ctx) || !ctx.addEventListener) continue;
      watched.add(ctx);
      ctx.addEventListener('statechange', () => {
        // WebKit sometimes leaves "interrupted" for "suspended" and stays there: try again shortly
        if (needsResume(ctx) && !hidden()) setTimeout(() => resumeAll([ctx]), 300);
      });
    }
    return resumeAll(all);
  };
  const hidden = () => target.document?.visibilityState === 'hidden';
  for (const ev of ['pointerdown', 'touchend', 'keydown']) target.addEventListener?.(ev, resume, { capture: true, passive: true });
  for (const ev of ['pageshow', 'focus']) target.addEventListener?.(ev, resume);
  target.document?.addEventListener?.('visibilitychange', () => { if (!hidden()) resume(); });
  target.__resumeAudio = resume;
  return resume;
}
