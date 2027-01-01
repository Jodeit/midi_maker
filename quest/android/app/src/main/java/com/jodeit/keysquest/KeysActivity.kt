package com.jodeit.keysquest

import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import com.meta.spatial.core.Entity
import com.meta.spatial.core.Pose
import com.meta.spatial.core.Quaternion
import com.meta.spatial.core.SpatialFeature
import com.meta.spatial.core.SpatialSDKExperimentalAPI
import com.meta.spatial.core.Vector3
import com.meta.spatial.runtime.BodyTrackingFidelity
import com.meta.spatial.runtime.ControllerPose
import com.meta.spatial.runtime.JointSet
import com.meta.spatial.runtime.JointType
import com.meta.spatial.runtime.MicrogestureBits
import com.meta.spatial.runtime.ReferenceSpace
import com.meta.spatial.runtime.SkeletonJoint
import com.meta.spatial.toolkit.AppSystemActivity
import com.meta.spatial.toolkit.AvatarSystem
import com.meta.spatial.toolkit.DpDisplayOptions
import com.meta.spatial.toolkit.Grabbable
import com.meta.spatial.toolkit.GrabbableType
import com.meta.spatial.toolkit.MicrogesturesSystem
import com.meta.spatial.toolkit.Panel
import com.meta.spatial.toolkit.PanelRegistration
import com.meta.spatial.toolkit.PanelStyleOptions
import com.meta.spatial.toolkit.QuadShapeOptions
import com.meta.spatial.toolkit.SceneObjectSystem
import com.meta.spatial.toolkit.Transform
import com.meta.spatial.toolkit.UIPanelSettings
import com.meta.spatial.toolkit.ViewPanelRegistration
import com.meta.spatial.vr.LocomotionSystem
import com.meta.spatial.vr.VRFeature
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.cos
import kotlin.math.sin

/** Keys on a Quest: your room, your piano, and the song's notes falling onto its keys. */
@OptIn(SpatialSDKExperimentalAPI::class)
class KeysActivity : AppSystemActivity() {
  private val song = Song()
  private lateinit var midi: MidiHub
  private val prefs by lazy { getSharedPreferences("keys", MODE_PRIVATE) }
  private var panel: PlayerPanel? = null
  private var panelEntity: Entity? = null
  private var field: NoteField? = null

  override fun registerRequiredOpenXRExtensions() = listOf("XR_META_body_tracking_full_body", "XR_META_body_tracking_fidelity")
  override fun registerFeatures(): List<SpatialFeature> = listOf(VRFeature(this))

  override fun registerPanels(): List<PanelRegistration> = listOf(
    ViewPanelRegistration(
      R.id.player_panel,
      { _, context ->
        PlayerPanel(context, song, ::lineUp, ::bluetooth).also { panel = it; it.busy = ::playing; it.keyboards(midi.keyboards) }
      },
      {
        UIPanelSettings(
          shape = QuadShapeOptions(width = PANEL_W, height = PANEL_H), style = PanelStyleOptions(R.style.Panel),
          display = DpDisplayOptions(width = PANEL_W * 1000, height = PANEL_H * 1000),
        )
      },
    ),
  )

  override fun onCreate(savedInstanceState: Bundle?) {
    midi = MidiHub(this, virtual = testing(intent))
    super.onCreate(savedInstanceState)
    midi.onMessage = ::heard
    midi.onChange = { panel?.keyboards(midi.keyboards); if (midi.news.isNotEmpty()) panel?.tell(midi.news, 6000) }
    midi.start()
    // (Bluetooth is only asked for when you press its button: a USB piano needs no permission)
    val want = listOf(HANDS, BODY).filter { !granted(it) }
    if (BLUETOOTH.all(::granted)) midi.reconnect()
    if (want.isNotEmpty() && !testing(intent)) requestPermissions(want.toTypedArray(), ASK_START)
  }

  override fun onDestroy() {
    midi.stop()
    runCatching { scene.releaseBodyTrackingBuffers() }
    super.onDestroy()
  }

  private fun granted(p: String) = checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED
  override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
    super.onRequestPermissionsResult(code, permissions, results)
    Log.i(TAG, "permissions: " + permissions.zip(results.toList()).joinToString { "${it.first.substringAfterLast('.')}=${it.second == 0}" })
    if (code == ASK_BLUETOOTH) if (BLUETOOTH.all(::granted)) midi.findBluetooth() else panel?.tell("Keys needs the Bluetooth permission to find your piano", 6000)
  }
  private fun bluetooth() { if (BLUETOOTH.all(::granted)) midi.findBluetooth() else requestPermissions(BLUETOOTH, ASK_BLUETOOTH) }

  // ---------- trying it without wearing it (debug builds) ----------
  // adb shell am start -n com.jodeit.keysquest/.KeysActivity --ez test true [--es place x,y,z,yaw|ahead] [--es act toggle-play]
  //   [--ei open 0] [--ez songs true] [--es midi 144,60,90]
  // "test" also leaves out the permission question at the start.
  private fun testing(i: Intent?) = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 && i?.getBooleanExtra("test", false) == true
  override fun onNewIntent(i: Intent) { super.onNewIntent(i); tryOut(i) }
  private fun tryOut(i: Intent) {
    if (!testing(i)) return
    i.getStringExtra("place")?.let { t ->
      val p = if (t == "ahead") scene.getViewerPose().run { val f = forward(); Place(this.t.x + f.x * .6f, this.t.y - .45f, this.t.z + f.z * .6f, kotlin.math.atan2(f.x, f.z)) } else Place.parse(t)
      if (p != null) { finding = false; settle(p); Log.i(TAG, "test place $p") }
    }
    i.getStringExtra("act")?.let { panel?.act(it) }
    if (i.getBooleanExtra("songs", false)) panel?.songs()
    if (i.hasExtra("open")) panel?.openAt(i.getIntExtra("open", 0))
    i.getStringExtra("midi")?.split(",")?.mapNotNull { it.toIntOrNull()?.toByte() }?.let { b ->
      TestKeys.send?.invoke(b.toByteArray()) ?: Log.w(TAG, "the test piano is not open")
    }
  }

  // ---------- the scene ----------
  override fun onSceneReady() {
    super.onSceneReady()
    scene.setReferenceSpace(ReferenceSpace.STAGE) // (holding the Meta button doesn't move the notes off the keys)
    scene.enablePassthrough(true)
    systemManager.findSystem<AvatarSystem>().run { setShowHands(false); setShowControllers(false) } // you see your own hands
    runCatching { systemManager.findSystem<LocomotionSystem>().enableLocomotion(false) }.onFailure { Log.w(TAG, "locomotion", it) }
    scene.setBodyTrackingJointSet(JointSet.DEFAULT)
    scene.setBodyTrackingFidelity(BodyTrackingFidelity.HIGH)
    field = NoteField(scene, systemManager.findSystem())
    panelEntity = Entity.create(Panel(R.id.player_panel), Transform(Pose(Vector3(0f, 1.2f, 1.2f))), Grabbable(true, GrabbableType.PIVOT_Y))
    val gestures = systemManager.tryFindSystem<MicrogesturesSystem>() ?: MicrogesturesSystem().also { systemManager.registerSystem(it) }
    gestures.addListener { bit, down -> if (down) gesture(bit) }
    place = Place.parse(prefs.getString("place", null))
    place?.let(::settle)
    Log.i(TAG, "scene ready; piano ${place ?: "not found yet"}")
  }

  // ---------- where the piano is ----------
  @Volatile private var place: Place? = null
  private var finding = false
  private val finder = Finder()
  private val nudge = Nudge()
  private var ticksTill = 0L
  private var panelPlaced = false
  private val joints = mutableListOf<ControllerPose>()
  private val skeleton = mutableListOf<SkeletonJoint>()
  private var tips: List<FloatArray> = emptyList()

  private fun lineUp() { finding = true; finder.reset(); nudge.reset(); panel?.act("pause") }

  private fun settle(p: Place) {
    place = p
    field?.place(p)
    // over the notes, leaning back a little, so you look from it straight down to the keys
    val at = p.toRoom(0f, 0.88f, 0.55f)
    panelEntity?.setComponent(Transform(Pose(Vector3(at[0], at[1], at[2]), facing(p.yaw))))
    panelPlaced = true
  }
  private fun facing(yaw: Float) = Quaternion.lookRotation(Vector3(sin(yaw), 0.15f, cos(yaw)), Vector3(0f, 1f, 0f))

  private fun tip(j: JointType): FloatArray? = joints.getOrNull(j.index)?.takeIf { it.flags and ControllerPose.ValidBits == ControllerPose.ValidBits }?.pose?.t?.run { floatArrayOf(x, y, z) }

  private var lastLog = 0L
  override fun onSceneTick() {
    super.onSceneTick()
    val now = SystemClock.uptimeMillis()
    val head = scene.getViewerPose()
    val seen = scene.updateBodyTrackingBuffersAtTime(joints, skeleton)
    tips = if (seen) TIPS.mapNotNull(::tip) else emptyList()
    if (now - lastLog > 10_000) { lastLog = now; Log.i(TAG, "head ${head.t}  fingertips seen ${tips.size}  song ${song.now(System.nanoTime())}  midi ${midi.keyboards} held ${held.keys}") }
    if (!panelPlaced && head.t.length() > 0.01f) {
      panelPlaced = true
      val f = head.forward()
      panelEntity?.setComponent(Transform(Pose(head.t + Vector3(f.x, 0f, f.z).normalize() * 1.1f - Vector3(0f, 0.1f, 0f), facing(kotlin.math.atan2(f.x, f.z)))))
      if (place == null) lineUp()
    }
    if (finding) find(now, head.t) else if (panel?.task?.isNotEmpty() == true) panel?.task = ""
    while (true) moves.poll()?.let { m -> nudge.pressed(m, tips.mapNotNull { t -> place?.toPiano(t) }).takeIf { it != 0f }?.let(::shift) } ?: break
    field?.draw(if (place != null && !finding) song else null, System.nanoTime(), held.keys, now < ticksTill || song.clock.rate == 0f)
  }

  private fun find(now: Long, head: Vector3) {
    val a = tip(JointType.LEFT_HAND_INDEX_TIP); val b = tip(JointType.RIGHT_HAND_INDEX_TIP)
    when (val s = finder.see(now, a, b, floatArrayOf(head.x, head.y, head.z))) {
      is Finder.Say -> panel?.task = s.text
      is Finder.Holding -> panel?.task = "Hold still… ${(s.part * 100).toInt()}%"
      is Finder.Found -> {
        finding = false
        settle(s.place); save(s.place)
        ticksTill = now + 8000
        panel?.task = ""; panel?.tell("Found your piano. The yellow lines should fall between the keys", 8000)
      }
    }
  }
  private fun shift(m: Float) {
    val p = place?.movedRight(m) ?: return
    Log.i(TAG, "moved the keys ${m * 1000} mm")
    place = p; field?.place(p); save(p)
  }
  private fun save(p: Place) = prefs.edit().putString("place", p.toString()).apply()

  // ---------- the piano's keys ----------
  private val held = ConcurrentHashMap<Int, Boolean>()
  private val moves = java.util.concurrent.ConcurrentLinkedQueue<Int>()
  private val waiting = ArrayList<IntArray>()
  @Volatile private var lastKeyAt = 0L

  /** A MIDI message, on the MIDI thread. */
  private fun heard(status: Int, a: Int, b: Int) {
    val kind = status and 0xf0
    if (kind == 0x90 && b > 0) { held[a] = true; lastKeyAt = SystemClock.uptimeMillis(); moves.add(a) }
    else if (kind == 0x80 || kind == 0x90) held.remove(a)
    else if (kind != 0xb0) return
    Log.d(TAG, "midi $status $a $b")
    // what came together goes to the page together
    val first = synchronized(waiting) { waiting.add(intArrayOf(status, a, b)); waiting.size == 1 }
    if (first) runOnUiThread { val batch = synchronized(waiting) { waiting.toList().also { waiting.clear() } }; panel?.midi(batch) }
  }
  /** A thumb passing under the fingers looks like a gesture, and a hand on the keys like a pinch. */
  private fun playing() = SystemClock.uptimeMillis() - lastKeyAt < QUIET_MS

  // ---------- thumb microgestures ----------
  private fun gesture(bit: Int) {
    val name = Gestures.name(bit) ?: return
    Log.i(TAG, "gesture $name${if (playing()) " (ignored: playing)" else ""}")
    if (playing() || finding) return
    runOnUiThread {
      val p = panel ?: return@runOnUiThread
      when (val what = Gestures.action(name, p.menuOpen)) {
        "songs" -> p.songs()
        "menu-open" -> p.openPicked()
        "menu-close" -> p.closeSongs()
        "menu-up" -> p.movePick(-1)
        "menu-down" -> p.movePick(1)
        null -> {}
        else -> p.act(what)
      }
    }
  }

  companion object {
    private const val TAG = MidiHub.TAG
    private const val PANEL_W = 1.1f
    private const val PANEL_H = 0.68f
    private const val QUIET_MS = 700
    private const val ASK_START = 1
    private const val ASK_BLUETOOTH = 2
    private const val HANDS = "com.oculus.permission.HAND_TRACKING"
    private const val BODY = "com.oculus.permission.BODY_TRACKING"
    private val BLUETOOTH = arrayOf("android.permission.BLUETOOTH_SCAN", "android.permission.BLUETOOTH_CONNECT")
    private val TIPS = JointType.entries.filter { it.name.endsWith("_TIP") && "HAND" in it.name }
  }
}

/** The same gestures as the WebXR page (docs/player/microgestures.js). */
object Gestures {
  fun name(bit: Int): String? = MicrogestureBits.run {
    when (bit) {
      RightMicrogestureTapThumb -> "right tap"; RightMicrogestureSwipeLeft -> "right left"; RightMicrogestureSwipeRight -> "right right"
      RightMicrogestureSwipeForward -> "right forward"; RightMicrogestureSwipeBack -> "right back"
      LeftMicrogestureTapThumb -> "left tap"; LeftMicrogestureSwipeLeft -> "left left"; LeftMicrogestureSwipeRight -> "left right"
      LeftMicrogestureSwipeForward -> "left forward"; LeftMicrogestureSwipeBack -> "left back"
      else -> null
    }
  }
  private val PLAYER = mapOf(
    "right tap" to "toggle-play", "right left" to "seek-back", "right right" to "seek-forward", "right forward" to "speed-up", "right back" to "speed-down",
    "left tap" to "loop", "left left" to "part-back", "left right" to "part-forward", "left forward" to "hands", "left back" to "songs",
  )
  private val MENU = mapOf("tap" to "menu-open", "left" to "menu-close", "right" to "menu-open", "forward" to "menu-up", "back" to "menu-down")
  fun action(name: String, menu: Boolean) = if (menu) MENU[name.substringAfter(' ')] else PLAYER[name]
}
