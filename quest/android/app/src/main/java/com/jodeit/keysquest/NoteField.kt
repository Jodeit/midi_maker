package com.jodeit.keysquest

import android.graphics.Bitmap
import com.meta.spatial.core.Entity
import com.meta.spatial.core.Quaternion
import com.meta.spatial.core.Vector3
import com.meta.spatial.runtime.AlphaMode
import com.meta.spatial.runtime.BlendMode
import com.meta.spatial.runtime.DepthWrite
import com.meta.spatial.runtime.MaterialSidedness
import com.meta.spatial.runtime.Scene
import com.meta.spatial.runtime.SceneMaterial
import com.meta.spatial.runtime.SceneMesh
import com.meta.spatial.runtime.SceneObject
import com.meta.spatial.runtime.SceneTexture
import com.meta.spatial.runtime.TriangleMesh
import com.meta.spatial.toolkit.SceneObjectSystem
import com.meta.spatial.toolkit.Transform
import com.meta.spatial.core.Pose
import java.util.concurrent.CompletableFuture
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * The falling notes, over the real keys: a slope that rises from the back of the keys, each note in line with its key,
 * and a light on the back of a key while it is its turn. One mesh, filled again every frame.
 */
class NoteField(scene: Scene, objects: SceneObjectSystem) {
  val entity: Entity = Entity.create(Transform(Pose()))
  private val mesh: TriangleMesh
  private val shown: SceneMesh
  private val thing: SceneObject
  private val pos = FloatArray(MAX * 12)
  private val uv = FloatArray(MAX * 8)
  private val normal = FloatArray(MAX * 12) { if (it % 3 == 1) 1f else 0f }
  private val white = IntArray(MAX * 4) { -1 }
  private var quads = 0
  private var drawn = MAX

  init {
    val cell = 8
    val paint = Bitmap.createBitmap(COLORS.size * cell, cell, Bitmap.Config.ARGB_8888)
    COLORS.forEachIndexed { i, c -> for (x in 0 until cell) for (y in 0 until cell) paint.setPixel(i * cell + x, y, c) }
    val material = SceneMaterial(SceneTexture(paint), AlphaMode.TRANSLUCENT, SceneMaterial.UNLIT_SHADER).apply {
      setUnlit(true); setBlendMode(BlendMode.TRANSLUCENT); setSidedness(MaterialSidedness.DOUBLE_SIDED); setDepthWrite(DepthWrite.DISABLE)
    }
    mesh = TriangleMesh(MAX * 4, MAX * 6, intArrayOf(0, MAX * 6), arrayOf(material))
    val corners = intArrayOf(0, 1, 2, 0, 2, 3)
    mesh.updateGeometry(0, pos, normal, uv, white)
    mesh.updatePrimitives(0, IntArray(MAX * 6) { it / 6 * 4 + corners[it % 6] })
    shown = SceneMesh.fromTriangleMesh(mesh, false)
    thing = SceneObject(scene, shown, "notes", entity)
    thing.shouldFrustumCull(false) // (its size is only known after it is filled)
    objects.addSceneObject(entity, CompletableFuture.completedFuture(thing))
  }

  fun place(p: Place) = entity.setComponent(Transform(Pose(Vector3(p.x, p.y, p.z), Quaternion.lookRotation(Vector3(sin(p.yaw), 0f, cos(p.yaw)), Vector3(0f, 1f, 0f)))))

  /** @param ticks show where each white key begins, to check the line-up */
  fun draw(song: Song?, ns: Long, held: Set<Int>, ticks: Boolean) {
    quads = 0
    if (song != null) {
      for (p in Piano.LOW..Piano.HIGH) if (p % 12 == 0 || p == Piano.LOW) slope(Piano.x(p) - Piano.WHITE / 2, 0.0012f, 0f, LENGTH, LINE, 0f)
      if (ticks) for (i in 0..52) flat((i - 26) * Piano.WHITE, 0.0014f, -0.05f, 0f, TICK, 0.002f)
      slope(0f, 52 * Piano.WHITE, 0f, 0.002f, LINE, 0f)
      notes(song, ns)
      for (p in held) if (Piano.has(p)) flat(Piano.x(p), Piano.width(p), -0.03f, 0f, HELD, if (Piano.isBlack(p)) 0.014f else 0.004f)
    }
    val n = max(quads, drawn).coerceAtMost(MAX)
    java.util.Arrays.fill(pos, quads * 12, n * 12, 0f)
    drawn = quads
    mesh.updateGeometry(0, pos, normal, uv, white)
    shown.updateWithTriangleMesh(mesh, false)
  }

  private fun notes(song: Song, ns: Long) {
    val all = song.notes; val now = song.now(ns); val yours = song.clock.yours
    val since = now - song.longest - 0.1f // the first note that can still be sounding
    var i = 0; var end = all.size
    while (i < end) { val m = (i + end) / 2; if (all[m].t < since) i = m + 1 else end = m }
    while (i < all.size) {
      val n = all[i++]
      if (n.t > now + AHEAD) break
      if (!Piano.has(n.p) || n.t + n.d < now) continue
      val mine = yours and (if (n.hand == 0) 1 else 2) != 0
      val color = if (n.hand == 0) (if (mine) RIGHT else RIGHT_DIM) else if (mine) LEFT else LEFT_DIM
      val from = max(0f, (n.t - now) * PER_SECOND); val to = min(LENGTH, max((n.t + n.d - now) * PER_SECOND - 0.003f, from + 0.008f))
      val x = Piano.x(n.p); val w = Piano.width(n.p)
      if (to > from) {
        slope(x, w, from, to, EDGE, 0.001f)
        slope(x, w - 0.003f, from + 0.0015f, to - 0.0015f, color, 0.002f)
      }
      if (n.t <= now + 0.03f) flat(x, w, -0.045f, 0f, if (mine && song.clock.waiting) TICK else color, if (Piano.isBlack(n.p)) 0.013f else 0.003f)
    }
  }

  /** A strip on the slope, from [a] to [b] metres up it. */
  private fun slope(x: Float, w: Float, a: Float, b: Float, color: Int, lift: Float) =
    quad(x, w, a * SIN + lift * COS, a * COS - lift * SIN, b * SIN + lift * COS, b * COS - lift * SIN, color)
  /** A strip lying on the keys, from [a] to [b] away from you; 0 is the back of the keys. */
  private fun flat(x: Float, w: Float, a: Float, b: Float, color: Int, up: Float) = quad(x, w, up, a, up, b, color)

  private fun quad(x: Float, w: Float, y0: Float, z0: Float, y1: Float, z1: Float, color: Int) {
    if (quads == MAX) return
    var i = quads * 12
    fun put(px: Float, y: Float, z: Float) { pos[i++] = px; pos[i++] = y; pos[i++] = z }
    put(x - w / 2, y0, z0); put(x + w / 2, y0, z0); put(x + w / 2, y1, z1); put(x - w / 2, y1, z1)
    val u = (color + 0.5f) / COLORS.size
    for (k in 0 until 4) { uv[quads * 8 + k * 2] = u; uv[quads * 8 + k * 2 + 1] = 0.5f }
    quads++
  }

  companion object {
    private const val MAX = 1600
    const val LENGTH = 0.55f
    private const val AHEAD = 3f // seconds of the song you see coming
    private const val PER_SECOND = LENGTH / AHEAD
    private val SIN = sin(Math.toRadians(62.0)).toFloat()
    private val COS = cos(Math.toRadians(62.0)).toFloat()
    // the player's own colors (docs/player/render.js)
    private val COLORS = intArrayOf(0xf02ee6c5.toInt(), 0xf0ff7a59.toInt(), 0xb01f9988.toInt(), 0xb0b8583f.toInt(), 0xe0101830.toInt(), 0x60b7c4ff, 0xc0ffffff.toInt(), 0xe0ffc94d.toInt())
    private const val RIGHT = 0; private const val LEFT = 1; private const val RIGHT_DIM = 2; private const val LEFT_DIM = 3
    private const val EDGE = 4; private const val LINE = 5; private const val HELD = 6; private const val TICK = 7 // (also a key the song waits for)
  }
}
