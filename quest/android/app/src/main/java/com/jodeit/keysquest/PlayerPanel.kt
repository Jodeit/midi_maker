package com.jodeit.keysquest

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.MotionEvent
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import java.io.ByteArrayInputStream
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/** One note of the song; hand 0 is the right, 1 the left. */
class Note(val t: Float, val d: Float, val p: Int, val hand: Int)

/** What the page said last about the song. Written by the page's thread, read by the drawing one. */
class Song {
  @Volatile var notes: Array<Note> = emptyArray()
  @Volatile var longest = 0f
  /** The clock: the song was at [time] when it was [at] (ns), and moves [rate] times as fast as real time. */
  class Clock(val time: Float, val rate: Float, val at: Long, val yours: Int, val waiting: Boolean)
  @Volatile var clock = Clock(0f, 0f, 0, 3, false)
  fun now(ns: Long): Float = clock.run { time + rate * ((ns - at) / 1e9f).coerceIn(0f, 0.25f) }
}

/** The panel over the piano: the web player, a song list, and a row with what is going on and three buttons. */
@SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
class PlayerPanel(context: Context, private val song: Song, private val onLineUp: () -> Unit, private val onBluetooth: () -> Unit) : LinearLayout(context) {
  private val main = Handler(Looper.getMainLooper())
  private val songsDir = File(context.getExternalFilesDir(null), "Songs").apply { mkdirs() }
  private val line = TextView(context)
  private val songList = ListView(context)
  private val web = WebView(context)
  private var ready = false
  private var keyboards = emptyList<String>()
  private var toldTill = 0L
  /** Kept on the row until it changes: what to do next. Empty shows what the song is doing. */
  var task = ""; set(v) { if (v != field) { field = v; draw() } }
  private var state: JSONObject? = null
  /** True while you play: then a hand over the keys must not press the panel. */
  var busy: () -> Boolean = { false }
  val menuOpen get() = songList.visibility == View.VISIBLE
  private var picked = 0

  init {
    orientation = VERTICAL
    setBackgroundColor(BG)
    val top = FrameLayout(context)
    top.addView(web, FrameLayout.LayoutParams(-1, -1))
    songList.setBackgroundColor(BG); songList.visibility = View.GONE
    songList.choiceMode = ListView.CHOICE_MODE_SINGLE
    songList.setOnItemClickListener { _, _, i, _ -> openSong(i) }
    top.addView(songList, FrameLayout.LayoutParams(-1, -1))
    addView(top, LayoutParams(-1, 0, 1f))
    val row = LinearLayout(context).apply { setPadding(dp(16), dp(8), dp(16), dp(8)); gravity = android.view.Gravity.CENTER_VERTICAL }
    line.apply { setTextColor(Color.WHITE); textSize = 20f; maxLines = 2 }
    row.addView(line, LayoutParams(0, -2, 1f))
    for ((label, run) in listOf("Songs" to { if (menuOpen) closeSongs() else songs() }, "Line up keys" to onLineUp, "Bluetooth piano" to onBluetooth))
      row.addView(Button(context).apply {
        text = label; isAllCaps = false; textSize = 18f; setTextColor(Color.WHITE)
        background = GradientDrawable().apply { setColor(0xff1b2750.toInt()); cornerRadius = dp(14).toFloat() }
        setPadding(dp(18), 0, dp(18), 0); setOnClickListener { run() }
      }, LayoutParams(-2, dp(52)).apply { marginStart = dp(10) })
    addView(row, LayoutParams(-1, dp(72)))
    setUpWeb()
    draw()
  }

  private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

  override fun onInterceptTouchEvent(e: MotionEvent) = busy()
  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(e: MotionEvent) = true

  private fun setUpWeb() {
    val assets = WebViewAssetLoader.AssetsPathHandler(context)
    val loader = WebViewAssetLoader.Builder().setDomain(HOST)
      .addPathHandler("/app/", assets)
      .addPathHandler("/songs/") { name ->
        if (name == "") json(Songs.list(songsDir.list().orEmpty().toList()))
        // only a song's own files, by their exact names: no folders, nothing else
        else if (Songs.isSongFile(name) && name in songsDir.list().orEmpty())
          WebResourceResponse(if (name.endsWith(".m4a", true)) "audio/mp4" else "application/octet-stream", null, File(songsDir, name).inputStream())
        else WebResourceResponse("text/plain", "utf-8", 404, "Not found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
      }.build()
    web.setBackgroundColor(BG)
    web.settings.apply {
      javaScriptEnabled = true; domStorageEnabled = true
      mediaPlaybackRequiresUserGesture = false
      allowFileAccess = false; allowContentAccess = false
    }
    web.webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest) = loader.shouldInterceptRequest(r.url)
      // the app's own pages only: a page from elsewhere must not get at the bridge
      override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest) = r.url.host != HOST
    }
    web.webChromeClient = object : WebChromeClient() {
      override fun onConsoleMessage(m: ConsoleMessage): Boolean { Log.i(MidiHub.TAG, "page ${m.messageLevel()}: ${m.message()} (${m.sourceId().substringAfterLast('/')}:${m.lineNumber()})"); return true }
    }
    web.addJavascriptInterface(Host(), "KeysHost")
    WebViewCompat.addDocumentStartJavaScript(web, context.assets.open("bridge.js").bufferedReader().readText(), setOf("https://$HOST"))
    WebView.setWebContentsDebuggingEnabled(context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0)
    web.loadUrl("https://$HOST/app/web/player.html")
  }

  private fun json(s: String) = WebResourceResponse("application/json", "utf-8", ByteArrayInputStream(s.toByteArray()))
  private fun js(code: String) = web.evaluateJavascript(code, null)

  fun act(what: String) = js("window.KeysQuest?.act('$what')")
  fun midi(batch: List<IntArray>) = js("window.KeysQuest?.midi([${batch.joinToString(",") { "[${it.joinToString(",")}]" }}])")
  fun keyboards(names: List<String>) { keyboards = names; if (ready) js("window.KeysQuest?.keyboards(${JSONArray(names)})"); draw() }

  fun tell(t: String, ms: Long = 1600) {
    line.text = t; toldTill = now() + ms
    main.postDelayed({ if (now() >= toldTill) draw() }, ms + 20)
  }
  private fun now() = android.os.SystemClock.uptimeMillis()

  private fun draw() {
    if (now() < toldTill) return
    val s = state
    line.text = task.ifEmpty {
      if (s == null) "Getting ready…" else listOfNotNull(
        s.optString("clock"), "${s.optInt("speed")}%", s.optString("hands"), if (s.optBoolean("wait")) "waits for you" else "plays along",
        s.optString("part").ifEmpty { null }, if (s.optString("loop") == "on") "loop" else null,
        if (keyboards.isEmpty()) "no piano connected" else "🎹 ${keyboards.joinToString()}").joinToString(" · ")
    }
  }

  // ---------- songs ----------
  fun songs() = js("window.KeysQuest?.songs()")
  fun closeSongs() { songList.visibility = View.GONE }
  fun movePick(by: Int) {
    val n = songList.adapter?.count ?: return
    if (n == 0) return
    picked = (picked + by).coerceIn(0, n - 1)
    songList.setItemChecked(picked, true); songList.smoothScrollToPosition(picked)
  }
  fun openPicked() = openSong(picked)
  fun openAt(i: Int) = openSong(i)
  private fun openSong(i: Int) { closeSongs(); js("window.KeysQuest?.open($i)") }

  private fun showSongs(a: JSONArray) {
    val items = (0 until a.length()).map { a.getJSONObject(it).run { "${getString("name")}   ·   ${getString("sub")}" } }
    songList.adapter = object : ArrayAdapter<String>(context, android.R.layout.simple_list_item_activated_1, items) {
      override fun getView(i: Int, v: View?, p: android.view.ViewGroup) = super.getView(i, v, p).apply {
        (this as TextView).setTextColor(Color.WHITE); textSize = 22f
      }
    }
    songList.visibility = View.VISIBLE; picked = 0; movePick(0)
  }

  /** What the page calls, on its own thread. */
  private inner class Host {
    @JavascriptInterface fun ready() { main.post { ready = true; keyboards(keyboards) } }
    @JavascriptInterface fun notes(s: String) {
      val a = JSONArray(s)
      val n = Array(a.length()) { i -> a.getJSONArray(i).run { Note(getDouble(0).toFloat(), getDouble(1).toFloat(), getInt(2), getInt(3)) } }
      n.sortBy { it.t }
      song.longest = n.maxOfOrNull { it.d } ?: 0f; song.notes = n
      Log.i(MidiHub.TAG, "song: ${n.size} notes")
    }
    @JavascriptInterface fun frame(time: Double, rate: Double, flags: Int) { song.clock = Song.Clock(time.toFloat(), rate.toFloat(), System.nanoTime(), flags and 3, flags and 4 != 0) }
    @JavascriptInterface fun state(s: String) { main.post { state = runCatching { JSONObject(s) }.getOrNull(); draw() } }
    @JavascriptInterface fun say(t: String) { main.post { tell(t) } }
    @JavascriptInterface fun songs(s: String) { main.post { showSongs(JSONArray(s)) } }
  }

  companion object {
    const val HOST = "appassets.androidplatform.net"
    private val BG = 0xff0b1020.toInt()
  }
}
