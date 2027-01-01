package com.jodeit.keysquest

import kotlin.math.PI
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KeysTest {
  private val mm = 0.001f

  @Test fun keysAreWhereAFullSizePianoHasThem() {
    assertEquals(-Piano.SPAN / 2, Piano.x(21), 1e-5f)
    assertEquals(Piano.SPAN / 2, Piano.x(108), 1e-5f)
    assertEquals(1.1985f, Piano.SPAN, 1e-4f)
    assertEquals(7 * Piano.WHITE, Piano.x(72) - Piano.x(60), 1e-5f) // an octave is 164.5 mm
    val all = (21..108).map(Piano::x)
    assertTrue(all.zipWithNext().all { (a, b) -> b - a > 8 * mm })
    assertEquals(36, (21..108).count(Piano::isBlack))
  }

  /** Each way you can face, sitting 60 cm from the keys, with the left hand on A0 or (crossed) on C8. */
  @Test fun twoFingertipsGiveThePlace() {
    for (i in 0 until 8) for (crossed in listOf(false, true)) {
      val real = Place(1.2f, 0.72f, -0.4f, (i * PI / 4 - PI).toFloat() + 0.1f)
      val lift = 0.006f
      var a = real.toRoom(Piano.x(21), lift, 0f); var b = real.toRoom(Piano.x(108), lift, 0f)
      if (crossed) a = b.also { b = a }
      val got = Finder.place(a, b, real.toRoom(0.1f, 0.5f, -0.6f))
      assertArrayEquals(floatArrayOf(Piano.x(60), 0f, 0f), got.toPiano(real.toRoom(Piano.x(60), 0f, 0f)), 1e-4f)
      assertArrayEquals(floatArrayOf(0f, 0f, 0.3f), got.toPiano(real.toRoom(0f, 0f, 0.3f)), 1e-4f)
    }
  }

  @Test fun waitsForStillHandsAsFarApartAsAPiano() {
    val f = Finder(1000); val head = floatArrayOf(0f, 1.2f, -0.6f)
    val a = floatArrayOf(-0.6f, 0.7f, 0f); val b = floatArrayOf(0.6f, 0.7f, 0f)
    assertTrue(f.see(0, null, b, head) is Finder.Say)
    assertTrue(f.see(0, a, floatArrayOf(0.3f, 0.7f, 0f), head) is Finder.Say)
    assertTrue(f.see(0, a, floatArrayOf(0.6f, 0.9f, 0f), head) is Finder.Say)
    assertTrue(f.see(0, a, b, head) is Finder.Holding)
    assertTrue(f.see(900, floatArrayOf(-0.63f, 0.7f, 0f), b, head) is Finder.Holding) // moved: starts again
    assertTrue(f.see(1100, floatArrayOf(-0.63f, 0.7f, 0f), b, head) is Finder.Holding)
    assertTrue(f.see(1900, floatArrayOf(-0.63f, 0.7f, 0f), b, head) is Finder.Found)
  }

  @Test fun nudgesOnlyWhenTheFingersAgree() {
    fun run(off: (Int) -> Float) = Nudge().let { n -> (0 until 16).sumOf { i -> n.pressed(60 + i, listOf(floatArrayOf(Piano.x(60 + i) + off(i), 0.01f, -0.05f))).toDouble() }.toFloat() }
    assertTrue(run { 8 * mm } in 3.9f * mm..8.1f * mm)
    assertEquals(0f, run { if (it % 2 == 0) 2 * mm else -2 * mm }, 0f)
    assertEquals(0f, run { 50 * mm }, 0f) // another finger
  }

  @Test fun placeIsSavedAndRead() {
    val p = Place(1f, 2f, 3f, -0.5f)
    assertEquals(p, Place.parse(p.toString()))
    assertEquals(null, Place.parse("1,2,x,4")); assertEquals(null, Place.parse(null))
  }

  @Test fun midiBytes() {
    val got = mutableListOf<List<Int>>()
    val m = MidiBytes { a, b, c -> got += listOf(a, b, c) }
    fun feed(vararg b: Int) = ByteArray(b.size) { b[it].toByte() }.let { m.feed(it, 0, it.size) }
    feed(0x90, 60, 100, 62, 0xfe, 90) // running status, with active sensing in the middle
    feed(0x80); feed(60); feed(0) // cut in pieces
    feed(0xf0, 1, 2, 3, 0xf7, 5, 6) // sysex, and stray bytes after it
    feed(0xc0, 5, 0xb0, 64, 127)
    assertEquals(listOf(listOf(0x90, 60, 100), listOf(0x90, 62, 90), listOf(0x80, 60, 0), listOf(0xc0, 5, 0), listOf(0xb0, 64, 127)), got)
  }

  @Test fun songFilesOnly() {
    assertTrue(Songs.isSongFile("A - B.mid")); assertTrue(Songs.isSongFile("A - B.vocals.m4a"))
    for (bad in listOf("State.json", "A.state.json", "../x.mid", ".A.mid", "A.m4a")) assertFalse(bad, Songs.isSongFile(bad))
    assertEquals("""[{"name":"A \"q\"","files":["A \"q\".bass.m4a","A \"q\".mid"]}]""", Songs.list(listOf("A \"q\".mid", "A \"q\".bass.m4a", "B.bass.m4a", "State.json")))
  }

  @Test fun everyGestureDoesSomethingOfItsOwn() {
    val names = (0 until 31).mapNotNull { Gestures.name(1 shl it) }
    assertEquals(10, names.toSet().size)
    assertEquals(10, names.mapNotNull { Gestures.action(it, false) }.toSet().size)
    assertTrue(names.all { Gestures.action(it, true) != null })
  }
}
