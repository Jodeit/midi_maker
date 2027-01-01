package com.jodeit.keysquest

import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/** Where the 88 keys are, in metres, from the middle of the keyboard. No Android here, so it can be tested. */
object Piano {
  const val LOW = 21 // A0
  const val HIGH = 108 // C8
  const val WHITE = 0.0235f // from one white key to the next, full size
  const val BLACK_W = 0.0115f
  /** From the middle of A0 to the middle of C8: 51 white keys. */
  const val SPAN = 51 * WHITE

  // each key's middle within its octave, in white keys from C's left edge; black ones are not quite between the whites
  private val inOctave = floatArrayOf(.5f, .9f, 1.5f, 2.1f, 2.5f, 3.5f, 3.86f, 4.5f, 5f, 5.5f, 6.14f, 6.5f)

  fun isBlack(p: Int) = p % 12 in intArrayOf(1, 3, 6, 8, 10)
  fun has(p: Int) = p in LOW..HIGH

  /** The middle of a key, left (-) or right (+) of the middle of the keyboard. */
  fun x(p: Int): Float = ((p / 12) * 7 + inOctave[p % 12] - A0) * WHITE - SPAN / 2
  private const val A0 = 1 * 7 + 5.5f

  fun width(p: Int) = if (isBlack(p)) BLACK_W else WHITE * 0.9f
}

/**
 * Where the piano is in the room: the middle of the line along the back of the keys, and which way you face at it.
 * Left-handed like the Spatial SDK: x right, y up, z forward.
 */
data class Place(val x: Float, val y: Float, val z: Float, val yaw: Float) {
  /** A point in the room, as (right, up, away from you) from the middle of the keyboard. */
  fun toPiano(p: FloatArray): FloatArray {
    val dx = p[0] - x; val dz = p[2] - z; val s = sin(yaw); val c = cos(yaw)
    return floatArrayOf(dx * c - dz * s, p[1] - y, dx * s + dz * c)
  }
  fun toRoom(r: Float, u: Float, f: Float): FloatArray {
    val s = sin(yaw); val c = cos(yaw)
    return floatArrayOf(x + r * c + f * s, y + u, z - r * s + f * c)
  }
  fun movedRight(m: Float) = toRoom(m, 0f, 0f).let { Place(it[0], it[1], it[2], yaw) }
  override fun toString() = "$x,$y,$z,$yaw"

  companion object {
    fun parse(s: String?): Place? = s?.split(",")?.mapNotNull { it.toFloatOrNull() }?.takeIf { it.size == 4 && it.all(Float::isFinite) }
      ?.let { Place(it[0], it[1], it[2], it[3]) }
  }
}

/** Finds the piano from two fingertips held still on its lowest and highest key, where they meet the piano. */
class Finder(private val holdMs: Long = 1500) {
  sealed interface Seen
  /** What to tell the person. */
  data class Say(val text: String) : Seen
  data class Holding(val part: Float) : Seen
  data class Found(val place: Place) : Seen

  private class Sample(val at: Long, val a: FloatArray, val b: FloatArray)
  private val seen = ArrayDeque<Sample>()

  fun reset() = seen.clear()

  fun see(now: Long, a: FloatArray?, b: FloatArray?, head: FloatArray): Seen {
    if (a == null || b == null) { reset(); return Say("Put a fingertip on the lowest key and one on the highest key, at the back of the keys") }
    val apart = hypot(a[0] - b[0], a[2] - b[2])
    if (apart < 0.5f) { reset(); return Say("Put a fingertip on the lowest key and one on the highest key, at the back of the keys") }
    if (abs(apart - Piano.SPAN) > 0.07f || abs(a[1] - b[1]) > 0.06f) {
      reset()
      return Say("Lowest key and highest key, at the back. Your fingertips are ${(apart * 100).toInt()} cm apart, a piano has ${(Piano.SPAN * 100).toInt()}")
    }
    val first = seen.firstOrNull()
    if (first != null && (far(first.a, a) > 0.012f || far(first.b, b) > 0.012f)) reset()
    seen.addLast(Sample(now, a.copyOf(), b.copyOf()))
    val held = now - seen.first().at
    if (held < holdMs) return Holding(held / holdMs.toFloat())
    val p = place(mean { it.a }, mean { it.b }, head)
    reset()
    return Found(p)
  }

  private fun mean(of: (Sample) -> FloatArray) = FloatArray(3) { i -> seen.map { of(it)[i] }.average().toFloat() }

  companion object {
    private const val FINGER = 0.006f // the joint is inside the fingertip, this far above the key
    private fun far(a: FloatArray, b: FloatArray) = hypot(hypot(a[0] - b[0], a[1] - b[1]), a[2] - b[2])

    fun place(a: FloatArray, b: FloatArray, head: FloatArray): Place {
      val mx = (a[0] + b[0]) / 2; val mz = (a[2] + b[2]) / 2
      var fx = -(b[2] - a[2]); var fz = b[0] - a[0] // across the line between the fingers...
      if (fx * (mx - head[0]) + fz * (mz - head[2]) < 0) { fx = -fx; fz = -fz } // ...away from you
      return Place(mx, (a[1] + b[1]) / 2 - FINGER, mz, atan2(fx, fz))
    }
  }
}

/** Moves the keyboard sideways little by little when the pressing fingertips are all a bit off to one side. */
class Nudge {
  private val off = ArrayDeque<Float>()
  fun reset() = off.clear()

  /** A key went down; tips are in piano space. Returns how far to move right, mostly 0. */
  fun pressed(p: Int, tips: List<FloatArray>): Float {
    if (!Piano.has(p)) return 0f
    val near = tips.filter { it[1] in -0.03f..0.06f && it[2] in -0.18f..0.03f }.map { it[0] - Piano.x(p) }.minByOrNull { abs(it) } ?: return 0f
    if (abs(near) > 0.03f) return 0f // (not the finger that pressed it)
    off.addLast(near)
    if (off.size > 16) off.removeFirst()
    if (off.size < 10) return 0f
    val mid = off.sorted()[off.size / 2]
    if (abs(mid) < 0.003f) return 0f
    off.clear()
    return mid * 0.5f
  }
}
