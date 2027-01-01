package com.jodeit.keysquest

import android.media.midi.MidiDeviceService
import android.media.midi.MidiReceiver

class TestPiano : MidiDeviceService() {
  override fun onCreate() { super.onCreate(); TestKeys.send = { b -> outputPortReceivers[0].send(b, 0, b.size) } }
  override fun onDestroy() { TestKeys.send = null; super.onDestroy() }
  override fun onGetInputPortReceivers(): Array<MidiReceiver> = emptyArray()
}
