package com.jodeit.keysquest

/** How a debug build's pretend piano (src/debug) is played; null in a release, or while nothing has opened it. */
object TestKeys { @Volatile var send: ((ByteArray) -> Unit)? = null }
