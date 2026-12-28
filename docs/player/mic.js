// "Listen with mic": the microphone's sound goes to NoteListener (hear.js), which turns an acoustic piano's
// notes into key presses. Inside the iPad app the page may use the mic without asking each time (the app
// grants it); in a browser the browser asks.
import { NoteListener, bloodCoreReady } from './hear.js';

// copies the mic's samples out of the audio thread in blocks (an AudioWorklet; ScriptProcessor where there is none)
const TAP = `class KeysMicTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(512); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) {
        const out = this.buf;
        this.buf = new Float32Array(512); this.n = 0;
        this.port.postMessage(out, [out.buffer]);
      }
    }
    return true;
  }
}
registerProcessor('keys-mic-tap', KeysMicTap);`;

export class Mic {
  /** Handlers as for NoteListener. */
  constructor(handlers) {
    this.ctx = null; // its own AudioContext (Tone's is a wrapper that native worklet nodes can't join)
    this.handlers = handlers;
    this.on = false;
    this.listener = null;
    this.gen = 0;
  }
  get supported() { return !!navigator.mediaDevices?.getUserMedia; }
  get level() { return this.listener ? this.listener.level : 0; }
  /** Start listening. cancelEcho: let the system take the iPad's own sound (the song) out of what the mic hears. */
  async start({ cancelEcho = false, sensitivity = 1.2 } = {}) {
    if (this.on) return;
    if (!this.supported) throw new Error('this browser has no microphone access');
    const gen = ++this.gen;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: cancelEcho, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    if (gen !== this.gen) { stream.getTracks().forEach((t) => t.stop()); return; }
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    const ownedCtx = !this.ctx;
    const ctx = this.ctx || new AC();
    if (ctx.state !== 'running') ctx.resume().catch(() => {}); // (not awaited: without a tap it waits for one)
    // opened without a tap (the setting was on when the page loaded): the first touch starts it
    if (ctx.state !== 'running') addEventListener('pointerdown', () => ctx.resume().catch(() => {}), { once: true, capture: true });
    let node = null;
    if (ctx.audioWorklet && globalThis.AudioWorkletNode) try {
      if (!Mic.loaded?.has(ctx)) {
        const url = URL.createObjectURL(new Blob([TAP], { type: 'application/javascript' }));
        try { await ctx.audioWorklet.addModule(url); }
        finally { URL.revokeObjectURL(url); }
        (Mic.loaded ||= new WeakSet()).add(ctx);
      }
      if (gen !== this.gen) {
        stream.getTracks().forEach((t) => t.stop());
        if (ownedCtx) ctx.close?.().catch?.(() => {});
        return;
      }
      node = new AudioWorkletNode(ctx, 'keys-mic-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
      node.port.onmessage = (e) => this.listener?.push(e.data);
    } catch (e) { console.warn('mic worklet:', e); node = null; }
    if (gen !== this.gen) {
      stream.getTracks().forEach((t) => t.stop());
      if (node) { try { node.disconnect(); } catch {} if (node.port) node.port.onmessage = null; }
      if (ownedCtx) ctx.close?.().catch?.(() => {});
      return;
    }
    await bloodCoreReady();
    if (gen !== this.gen) {
      stream.getTracks().forEach((t) => t.stop());
      if (node) { try { node.disconnect(); } catch {} if (node.port) node.port.onmessage = null; }
      if (ownedCtx) ctx.close?.().catch?.(() => {});
      return;
    }
    this.ctx = ctx;
    this.stream = stream;
    this.listener = new NoteListener(ctx.sampleRate, { ...this.handlers, sensitivity });
    this.src = ctx.createMediaStreamSource(stream);
    // nodes only run when something downstream pulls them: a silent gain to the speakers does that
    this.mute = ctx.createGain(); this.mute.gain.value = 0; this.mute.connect(ctx.destination);
    if (!node) { // older browsers
      node = ctx.createScriptProcessor(1024, 1, 1);
      node.onaudioprocess = (e) => this.listener?.push(e.inputBuffer.getChannelData(0).slice());
    }
    this.node = node;
    this.src.connect(node); node.connect(this.mute);
    this.on = true;
    // if the mic goes away (another app takes it, the iPad locks), say so
    stream.getAudioTracks()[0]?.addEventListener('ended', () => { if (this.stream === stream) { this.stop(); this.onEnded?.(); } });
  }
  setSensitivity(v) {
    if (this.listener) this.listener.sensitivity = Math.max(0.5, Math.min(2.5, Number(v) || 1.2));
  }
  stop() {
    this.gen++;
    this.listener?.reset();
    this.listener?.dispose?.();
    try { this.src?.disconnect(); this.node?.disconnect(); this.mute?.disconnect(); } catch {}
    if (this.node) { this.node.onaudioprocess = null; if (this.node.port) this.node.port.onmessage = null; }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = this.src = this.node = this.mute = this.listener = null;
    this.on = false;
  }
}
