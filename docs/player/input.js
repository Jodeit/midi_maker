// Web MIDI keyboard input (Chrome, Edge, Firefox; not Safari or iPad).
export class MidiInput {
  constructor({ onDown, onUp, onChange }) {
    Object.assign(this, { onDown, onUp, onChange });
    this.inputs = [];
    this.supported = !!navigator.requestMIDIAccess;
  }
  async connect() {
    if (!this.supported) return [];
    const access = await navigator.requestMIDIAccess();
    const bind = () => {
      this.inputs = [...access.inputs.values()];
      for (const inp of this.inputs) inp.onmidimessage = (e) => this.handle(e.data);
      this.onChange?.(this.inputs.map((i) => i.name));
    };
    access.onstatechange = bind;
    bind();
    return this.inputs.map((i) => i.name);
  }
  handle([status, p, vel]) {
    const cmd = status & 0xf0;
    if (cmd === 0x90 && vel > 0) this.onDown(p, vel / 127);
    else if (cmd === 0x80 || (cmd === 0x90 && vel === 0)) this.onUp(p);
  }
}
