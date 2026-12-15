// Web MIDI keyboard input and output (Chrome, Edge, Firefox; inside the iPad app it comes from CoreMIDI).
export class MidiInput {
  constructor({ onDown, onUp, onChange, onPedal }) {
    Object.assign(this, { onDown, onUp, onChange, onPedal });
    this.inputs = [];
    this.outputs = [];
    this.supported = !!navigator.requestMIDIAccess;
  }
  async connect() {
    if (!this.supported) return [];
    const access = await navigator.requestMIDIAccess();
    const bind = () => {
      this.inputs = [...access.inputs.values()];
      // iPadOS always lists a "Network Session" destination; it's not a keyboard
      this.outputs = [...(access.outputs?.values?.() || [])].filter((o) => !/network session/i.test(o.name || ''));
      for (const inp of this.inputs) inp.onmidimessage = (e) => this.handle(e.data);
      this.onChange?.(this.inputs.map((i) => i.name), this.outputs);
    };
    access.onstatechange = bind;
    bind();
    return this.inputs.map((i) => i.name);
  }
  handle([status, p, vel]) {
    const cmd = status & 0xf0;
    if (cmd === 0x90 && vel > 0) this.onDown(p, vel / 127);
    else if (cmd === 0x80 || (cmd === 0x90 && vel === 0)) this.onUp(p);
    else if (cmd === 0xb0 && p === 64) this.onPedal?.(vel >= 64); // sustain pedal
  }
}
