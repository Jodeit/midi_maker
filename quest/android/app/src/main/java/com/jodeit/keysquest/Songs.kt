package com.jodeit.keysquest

/** Which files are a song's (the same rule as docs/player/weblib.js and quest/serve.py), and the songs they make. */
object Songs {
  private val SONG = Regex("""^(.+?)\.(?:(midi?)|(?:vocals|band|song|drums|bass|guitar|piano|other)\.m4a|(?:ug|captions)\.json)$""", RegexOption.IGNORE_CASE)

  fun isSongFile(name: String) = !name.startsWith(".") && '/' !in name && SONG.matches(name)

  /** [{name, files}] as JSON, for every song that has its notes. */
  fun list(files: List<String>): String = files.filter(::isSongFile).sorted().groupBy { SONG.matchEntire(it)!!.groupValues[1] }
    .filter { (_, f) -> f.any { SONG.matchEntire(it)!!.groupValues[2].isNotEmpty() } }
    .map { (name, f) -> "{\"name\":${quote(name)},\"files\":[${f.joinToString(",", transform = ::quote)}]}" }.joinToString(",", "[", "]")

  private fun quote(s: String) = buildString {
    append('"')
    for (c in s) when { c == '"' || c == '\\' -> append('\\').append(c); c < ' ' -> append("\\u%04x".format(c.code)); else -> append(c) }
    append('"')
  }
}
