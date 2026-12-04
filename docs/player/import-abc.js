import { importMidi } from './import-midi.js';
import { need } from './lib.js';

/** ABC notation -> score, by having abcjs render it to MIDI (one track per voice). */
export async function importAbc(text, title) {
  const ABCJS = await need('ABCJS', 'https://cdn.jsdelivr.net/npm/abcjs@6.4.4/dist/abcjs-basic-min.js');
  const bin = ABCJS.synth.getMidiFile(text, { midiOutputType: 'binary', chordsOff: true });
  const bytes = Array.isArray(bin) ? bin[0] : bin;
  const t = title || (text.match(/^T:\s*(.+)$/m) || [])[1];
  return importMidi(bytes, t || 'Untitled ABC');
}
