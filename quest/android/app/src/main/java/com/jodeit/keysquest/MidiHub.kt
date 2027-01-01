package com.jodeit.keysquest

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.hardware.usb.UsbManager
import android.media.midi.MidiDevice
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiManager
import android.media.midi.MidiReceiver
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.util.Log

/** The pianos: USB ones by themselves, Bluetooth ones once found (Android lists those only after an app opens them). */
class MidiHub(private val context: Context, private val virtual: Boolean = false) {
  /* virtual: also listen to pretend pianos, for a test */
  /** Any thread. */
  var onMessage: (Int, Int, Int) -> Unit = { _, _, _ -> }
  /** Main thread: the names of the connected keyboards, and what is going on. */
  var onChange: () -> Unit = {}
  var news = ""; private set

  private val main = Handler(Looper.getMainLooper())
  private val midi: MidiManager? = context.getSystemService(MidiManager::class.java)
  private val bluetooth get() = context.getSystemService(BluetoothManager::class.java)?.adapter
  private val prefs = context.getSharedPreferences("keys", Context.MODE_PRIVATE)
  private val open = LinkedHashMap<Int, MidiDevice>()
  private val names = HashMap<Int, String>()
  private val opening = HashSet<String>()
  private var scanning = false

  val keyboards: List<String> get() = open.keys.map { names[it] ?: "Piano" }

  private val watcher = object : MidiManager.DeviceCallback() {
    override fun onDeviceAdded(info: MidiDeviceInfo) = add(info)
    override fun onDeviceRemoved(info: MidiDeviceInfo) {
      Log.i(TAG, "gone: ${name(info)}")
      open.remove(info.id)?.close(); names.remove(info.id); say("")
    }
  }

  fun start() {
    if (midi == null) return say("This headset has no MIDI")
    Log.i(TAG, "MIDI devices: ${list()}   USB: ${usb()}")
    midi.registerDeviceCallback(MidiManager.TRANSPORT_MIDI_BYTE_STREAM, context.mainExecutor, watcher)
    midi.getDevicesForTransport(MidiManager.TRANSPORT_MIDI_BYTE_STREAM).forEach(::add)
  }

  fun stop() {
    stopScan(); midi?.unregisterDeviceCallback(watcher)
    open.values.forEach { runCatching { it.close() } }; open.clear()
  }

  fun list() = midi?.getDevicesForTransport(MidiManager.TRANSPORT_MIDI_BYTE_STREAM)?.map { "${name(it)} type=${it.type} out=${it.outputPortCount} in=${it.inputPortCount}" } ?: emptyList()
  /** Everything on the USB port, MIDI or not: tells a piano Android doesn't take from a cable that carries no data. */
  fun usb() = context.getSystemService(UsbManager::class.java)?.deviceList?.values?.map { d ->
    "${d.productName} (${(0 until d.interfaceCount).joinToString { d.getInterface(it).run { "$interfaceClass/$interfaceSubclass" } }})"
  } ?: emptyList()

  private fun name(i: MidiDeviceInfo) = i.properties.getString(MidiDeviceInfo.PROPERTY_NAME) ?: i.properties.getString(MidiDeviceInfo.PROPERTY_PRODUCT) ?: "Piano"

  private fun add(info: MidiDeviceInfo) {
    Log.i(TAG, "found: ${name(info)} type=${info.type} out=${info.outputPortCount}")
    // an output port is what the keyboard sends; Bluetooth ones are opened by address, below
    if (info.type == MidiDeviceInfo.TYPE_VIRTUAL && !virtual) return // (other apps' pretend pianos)
    if (info.outputPortCount == 0 || info.type == MidiDeviceInfo.TYPE_BLUETOOTH || info.id in open || !opening.add("${info.id}")) return
    midi?.openDevice(info, { d -> opening.remove("${info.id}"); opened(d) }, main)
  }

  private fun opened(d: MidiDevice?) {
    if (d == null) return say("The piano was found but did not open")
    if (d.info.id in open) return
    open[d.info.id] = d; names[d.info.id] = name(d.info)
    for (port in 0 until d.info.outputPortCount) {
      val cut = MidiBytes { s, a, b -> onMessage(s, a, b) }
      val from = d.openOutputPort(port)
      if (from == null) { Log.w(TAG, "port $port is in use"); continue }
      from.connect(object : MidiReceiver() {
        override fun onSend(msg: ByteArray, offset: Int, count: Int, timestamp: Long) = cut.feed(msg, offset, count)
      })
    }
    Log.i(TAG, "open: ${name(d.info)}"); say("")
  }

  // ---------- Bluetooth ----------
  private val found = object : ScanCallback() {
    @SuppressLint("MissingPermission")
    override fun onScanResult(type: Int, r: ScanResult) { stopScan(); connect(r.device) }
    override fun onScanFailed(code: Int) { scanning = false; say("Bluetooth search failed ($code)") }
  }
  private val giveUp = Runnable { if (scanning) { stopScan(); say("No Bluetooth piano found. Is its Bluetooth on, and not connected to something else?") } }

  /** Ask for the Bluetooth permissions first. */
  @SuppressLint("MissingPermission")
  fun findBluetooth() {
    val scanner = bluetooth?.takeIf { it.isEnabled }?.bluetoothLeScanner ?: return say("Bluetooth is off")
    if (scanning) return
    scanning = true; say("Looking for a Bluetooth piano…")
    scanner.startScan(listOf(ScanFilter.Builder().setServiceUuid(SERVICE).build()),
      ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), found)
    main.postDelayed(giveUp, 20_000)
  }

  /** The Bluetooth piano from last time, if there was one. */
  @SuppressLint("MissingPermission")
  fun reconnect() {
    val address = prefs.getString("bluetoothPiano", null) ?: return
    runCatching { bluetooth?.getRemoteDevice(address)?.let(::connect) }.onFailure { Log.w(TAG, "reconnect", it) }
  }

  @SuppressLint("MissingPermission")
  private fun stopScan() {
    if (!scanning) return
    scanning = false; main.removeCallbacks(giveUp)
    runCatching { bluetooth?.bluetoothLeScanner?.stopScan(found) }
  }

  @SuppressLint("MissingPermission")
  private fun connect(d: BluetoothDevice) {
    if (!opening.add(d.address)) return
    say("Connecting to ${d.name ?: "the piano"}…")
    midi?.openBluetoothDevice(d, { m ->
      opening.remove(d.address)
      if (m != null) prefs.edit().putString("bluetoothPiano", d.address).apply()
      opened(m)
    }, main)
  }

  private fun say(t: String) { news = t; if (t.isNotEmpty()) Log.i(TAG, t); main.post { onChange() } }

  companion object {
    const val TAG = "Keys"
    private val SERVICE = ParcelUuid.fromString("03b80e5a-ede8-4b33-a751-6ce34ec4c700")
  }
}
