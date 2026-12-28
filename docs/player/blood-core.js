// Blood (anomalyco/blood) WebAssembly core loader & wrappers for Keys.
// Compiles from blood/ -> docs/player/keys-core.wasm (freestanding wasm32-unknown-unknown, zero imports).
// In Node (unit tests & Salamander benchmark) it loads synchronously on import; in browsers/WKWebView it
// streams asynchronously so NoteListener uses Blood Wasm once ready and falls back to JS otherwise.

let wasm = null;
let readyPromise = null;

function initExports(instance) {
  const e = instance.exports;
  if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors();
  wasm = e;
  return e;
}

// Synchronous load in Node.js (tests / CLI benchmarks)
if (typeof process !== 'undefined' && process.versions?.node) {
  try {
    const fs = await import('node:fs');
    const url = new URL('./keys-core.wasm', import.meta.url);
    const bytes = fs.readFileSync(url);
    const mod = new WebAssembly.Module(bytes);
    initExports(new WebAssembly.Instance(mod, {}));
    readyPromise = Promise.resolve(true);
  } catch {
    readyPromise = Promise.resolve(false);
  }
} else if (typeof WebAssembly !== 'undefined' && typeof fetch === 'function') {
  const url = new URL('./keys-core.wasm', import.meta.url);
  readyPromise = (async () => {
    try {
      let res;
      if (typeof WebAssembly.instantiateStreaming === 'function') {
        try {
          res = await WebAssembly.instantiateStreaming(fetch(url), {});
        } catch {
          const buf = await (await fetch(url)).arrayBuffer();
          res = await WebAssembly.instantiate(buf, {});
        }
      } else {
        const buf = await (await fetch(url)).arrayBuffer();
        res = await WebAssembly.instantiate(buf, {});
      }
      initExports(res.instance);
      return true;
    } catch {
      return false;
    }
  })();
} else {
  readyPromise = Promise.resolve(false);
}

export function bloodCoreReady() { return readyPromise; }
export function bloodCoreLoaded() { return wasm != null; }

function alloc(bytes) {
  const p = wasm.blood_alloc(bytes, 16) >>> 0;
  if (!p && bytes > 0) throw new Error('keys-core.wasm allocation failed');
  return p;
}

/** Two-hand beam-search chord splitter in Blood Wasm. Returns Uint8Array (0 = left, 1 = right). */
export function splitHandsBlood(starts, pitches) {
  if (!wasm) return null;
  const n = starts.length;
  if (pitches.length !== n) throw new Error('starts/pitches length mismatch');
  if (n === 0) return new Uint8Array(0);
  const sPtr = alloc(n * 8);
  const pPtr = alloc(n * 4);
  const oPtr = alloc(n);
  try {
    const buf = wasm.memory.buffer;
    new Float64Array(buf, sPtr, n).set(starts);
    new Int32Array(buf, pPtr, n).set(pitches);
    const rc = wasm.keys_split_hands(sPtr, n, pPtr, n, oPtr, n);
    if (rc !== 0) throw new Error(`keys_split_hands failed (${rc})`);
    return new Uint8Array(wasm.memory.buffer, oPtr, n).slice();
  } finally {
    wasm.blood_free(oPtr, n);
    wasm.blood_free(pPtr, n * 4);
    wasm.blood_free(sPtr, n * 8);
  }
}

const MAX_EVENTS = 64;
const MAX_CANDS = 16;
const MAX_EXP = 88;
const MAX_UPS = 88;

/** Acoustic piano NoteListener backed by Blood Wasm (zero-GC hot path). */
export class BloodNoteListener {
  constructor(sr, { onDown = () => {}, onUp = () => {}, expected = () => null, ignore = null, sensitivity = 1 } = {}) {
    if (!wasm) throw new Error('keys-core.wasm not loaded');
    this._e = wasm;
    this.sr = sr;
    this.onDown = onDown;
    this.onUp = onUp;
    this.expected = expected;
    this.ignore = ignore;
    this._hasIgnore = typeof ignore === 'function';
    this._sensitivity = sensitivity;
    this._handle = this._e.keys_hear_new(sr, sensitivity); // BigInt (u64)
    if (!this._handle) throw new Error('keys_hear_new failed');

    this._sampCap = 2048;
    this._sampPtr = alloc(this._sampCap * 4);
    this._expPtr = alloc(MAX_EXP * 4);
    this._evPtr = alloc(MAX_EVENTS * 6 * 8);
    this._candPtr = alloc(MAX_CANDS * 3 * 8);
    this._upsPtr = alloc(MAX_UPS * 4);
    this._disposed = false;

    const self = this;
    this.ring = {
      get pos() { return self._disposed ? 0 : Number(self._e.keys_hear_ring_pos(self._handle)); },
    };
    this.held = {
      get size() { return self._disposed ? 0 : self._e.keys_hear_held_count(self._handle); },
    };
    this.recent = {
      get size() { return self._disposed ? 0 : self._e.keys_hear_recent_count(self._handle); },
    };
  }

  get sensitivity() { return this._sensitivity; }
  set sensitivity(v) {
    this._sensitivity = v;
    if (!this._disposed) this._e.keys_hear_set_sensitivity(this._handle, v);
  }
  get level() { return this._disposed ? 0 : this._e.keys_hear_level(this._handle); }
  get lastOnset() { return this._disposed ? -1e9 : Number(this._e.keys_hear_last_onset(this._handle)); }
  get floor() { return this._disposed || !this._e.keys_hear_has_floor(this._handle) ? null : 1; }
  get floorMag() { return this._disposed || !this._e.keys_hear_has_floor_mag(this._handle) ? null : 1; }

  _ensureSamplesCap(n) {
    if (n <= this._sampCap) return;
    this._e.blood_free(this._sampPtr, this._sampCap * 4);
    let cap = this._sampCap;
    while (cap < n) cap *= 2;
    this._sampCap = cap;
    this._sampPtr = alloc(cap * 4);
  }

  _syncExpected() {
    const exp = this.expected ? this.expected() : null;
    if (!exp || !exp.size) {
      this._e.keys_hear_set_expected(this._handle, this._expPtr, 0);
      return;
    }
    const view = new Int32Array(this._e.memory.buffer, this._expPtr, MAX_EXP);
    let k = 0;
    for (const p of exp) {
      if (k >= MAX_EXP) break;
      view[k++] = p | 0;
    }
    this._e.keys_hear_set_expected(this._handle, this._expPtr, k);
  }

  _emitEvents(cnt) {
    if (cnt <= 0) return;
    const ev = new Float64Array(this._e.memory.buffer, this._evPtr, cnt * 6);
    // Copy before calling user callbacks (which could re-enter or allocate)
    const snap = ev.slice();
    for (let i = 0; i < cnt; i++) {
      const off = i * 6;
      const kind = snap[off];
      const p = snap[off + 1] | 0;
      if (kind === 1) {
        this.onDown(p, snap[off + 2], { at: snap[off + 3], expected: snap[off + 4] !== 0, ago: snap[off + 5] });
      } else if (kind === 2) {
        this.onUp(p);
      }
    }
  }

  push(samples) {
    if (this._disposed || !samples?.length) return;
    const n = samples.length;
    this._ensureSamplesCap(n);
    new Float32Array(this._e.memory.buffer, this._sampPtr, n).set(samples);
    // Match JS NoteListener: expected() sees ring.pos AFTER adding samples.length
    const prevPos = Number(this._e.keys_hear_ring_pos(this._handle));
    const origRing = this.ring;
    this.ring = { pos: prevPos + n };
    try {
      this._syncExpected();
    } finally {
      this.ring = origRing;
    }
    let rc = this._e.keys_hear_push(
      this._handle,
      this._sampPtr, n,
      this._hasIgnore ? 1 : 0,
      this._evPtr, MAX_EVENTS * 6,
      this._candPtr, MAX_CANDS * 3,
    );
    while (rc < 0) {
      const candCount = -rc;
      const cands = new Float64Array(this._e.memory.buffer, this._candPtr, candCount * 3).slice();
      let mask = 0;
      for (let i = 0; i < candCount && i < 32; i++) {
        const p = cands[i * 3] | 0;
        const isExp = cands[i * 3 + 1] !== 0;
        const rise = cands[i * 3 + 2];
        if (this.ignore(p, isExp, rise)) mask |= (1 << i);
      }
      rc = this._e.keys_hear_resume(
        this._handle,
        mask >>> 0,
        this._evPtr, MAX_EVENTS * 6,
        this._candPtr, MAX_CANDS * 3,
      );
    }
    this._emitEvents(rc);
  }

  reset() {
    if (this._disposed) return;
    const n = this._e.keys_hear_reset(this._handle, this._upsPtr, MAX_UPS);
    if (n > 0) {
      const ups = new Int32Array(this._e.memory.buffer, this._upsPtr, Math.min(n, MAX_UPS)).slice();
      for (let i = 0; i < ups.length; i++) this.onUp(ups[i]);
    }
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._e.keys_hear_free(this._handle);
    this._e.blood_free(this._upsPtr, MAX_UPS * 4);
    this._e.blood_free(this._candPtr, MAX_CANDS * 3 * 8);
    this._e.blood_free(this._evPtr, MAX_EVENTS * 6 * 8);
    this._e.blood_free(this._expPtr, MAX_EXP * 4);
    this._e.blood_free(this._sampPtr, this._sampCap * 4);
  }
}
