package com.jodeit.keysquest

/** Cuts a stream of MIDI bytes into messages [status, data1, data2]. Handles running status, and skips clock and sysex. */
class MidiBytes(private val onMessage: (Int, Int, Int) -> Unit) {
  private var status = 0
  private var first = -1
  private var sysex = false

  fun feed(data: ByteArray, offset: Int, count: Int) {
    for (i in offset until offset + count) {
      val b = data[i].toInt() and 0xff
      when {
        b >= 0xf8 -> {} // clock, active sensing: may come in the middle of anything
        b >= 0xf0 -> { sysex = b == 0xf0; status = 0; first = -1 }
        b >= 0x80 -> { sysex = false; status = b; first = -1 }
        sysex || status == 0 -> {}
        status and 0xf0 == 0xc0 || status and 0xf0 == 0xd0 -> onMessage(status, b, 0)
        first < 0 -> first = b
        else -> { val a = first; first = -1; onMessage(status, a, b) }
      }
    }
  }
}
