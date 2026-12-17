import Foundation

/// Port of server/hands.py: assign notes to left/right hand with a small beam search over chords.
enum Hands {
    static let groupWindow = 0.06, lhHome = 48.0, rhHome = 70.0, beamWidth = 16, forget = 2.5

    static func spanCost(_ ps: ArraySlice<Int>) -> Double {
        guard ps.count >= 2 else { return 0 }
        let s = Double(ps.max()! - ps.min()!)
        return max(0, s - 9) + max(0, s - 14) * 5 + Double(max(0, ps.count - 5)) * 10
    }

    static func handCost(_ ps: ArraySlice<Int>, home: Double, prev: Double?, prevOther: Double?, otherIsHigher: Bool) -> Double {
        guard !ps.isEmpty else { return 0 }
        let mean = Double(ps.reduce(0, +)) / Double(ps.count)
        var c = spanCost(ps) + 0.08 * abs(mean - home)
        if let prev { c += 0.15 * min(abs(mean - prev), 24) }
        if let po = prevOther {
            if otherIsHigher && mean > po + 2 { c += 3 }
            if !otherIsHigher && mean < po - 2 { c += 3 }
        }
        return c
    }

    /// Returns (right, left).
    static func split(_ input: [TranscribedNote]) -> ([TranscribedNote], [TranscribedNote]) {
        let notes = input.sorted { ($0.start, $0.pitch) < ($1.start, $1.pitch) }
        var groups: [[TranscribedNote]] = [], cur: [TranscribedNote] = []
        for n in notes {
            if let first = cur.first, n.start - first.start > groupWindow { groups.append(cur); cur = [] }
            cur.append(n)
        }
        if !cur.isEmpty { groups.append(cur) }
        groups = groups.map { $0.sorted { $0.pitch < $1.pitch } }   // stable, like Python's sort

        struct State { var cost: Double; var lp: Double?; var rp: Double?; var lt: Double; var assign: [Int] }
        var beam = [State(cost: 0, lp: nil, rp: nil, lt: -1e9, assign: [])]
        for g in groups {
            let ps = g.map(\.pitch)
            let t = g[0].start
            var next: [State] = []
            for st in beam {
                var lp = st.lp, rp = st.rp
                if t - st.lt > forget { lp = nil; rp = nil }
                for k in 0...ps.count {
                    let left = ps[..<k], right = ps[k...]
                    let c = st.cost + handCost(left, home: lhHome, prev: lp, prevOther: rp, otherIsHigher: true)
                        + handCost(right, home: rhHome, prev: rp, prevOther: lp, otherIsHigher: false)
                    let nlp = left.isEmpty ? lp : Double(left.reduce(0, +)) / Double(left.count)
                    let nrp = right.isEmpty ? rp : Double(right.reduce(0, +)) / Double(right.count)
                    next.append(State(cost: c, lp: nlp, rp: nrp, lt: t, assign: st.assign + [k]))
                }
            }
            // Python's sort is stable: keep insertion order on equal costs
            beam = Array(next.enumerated().sorted { ($0.element.cost, $0.offset) < ($1.element.cost, $1.offset) }
                .prefix(beamWidth).map(\.element))
        }
        var rh: [TranscribedNote] = [], lh: [TranscribedNote] = []
        for (g, k) in zip(groups, beam[0].assign) { lh += g[..<k]; rh += g[k...] }
        return (rh.sorted { $0.start < $1.start }, lh.sorted { $0.start < $1.start })
    }
}

/// Minimal Standard MIDI File writer: format 1, tempo track + one track per hand, like pipeline.py.
enum MIDIFile {
    static func write(right: [TranscribedNote], left: [TranscribedNote], tempo: Double = 90, ppq: Int = 480) -> Data {
        func vlq(_ v: Int) -> [UInt8] {
            var v = max(0, v), bytes = [UInt8(v & 0x7F)]
            v >>= 7
            while v > 0 { bytes.insert(UInt8(v & 0x7F) | 0x80, at: 0); v >>= 7 }
            return bytes
        }
        func chunk(_ type: String, _ body: [UInt8]) -> [UInt8] {
            let n = body.count
            return Array(type.utf8) + [UInt8(n >> 24 & 0xFF), UInt8(n >> 16 & 0xFF), UInt8(n >> 8 & 0xFF), UInt8(n & 0xFF)] + body
        }
        let usPerBeat = Int(60_000_000 / tempo)
        let ticksPerSec = Double(ppq) * tempo / 60
        var tempoTrack: [UInt8] = [0, 0xFF, 0x51, 3, UInt8(usPerBeat >> 16 & 0xFF), UInt8(usPerBeat >> 8 & 0xFF), UInt8(usPerBeat & 0xFF)]
        tempoTrack += [0, 0xFF, 0x58, 4, 4, 2, 24, 8]   // 4/4
        tempoTrack += [0, 0xFF, 0x2F, 0]
        func track(_ name: String, _ notes: [TranscribedNote]) -> [UInt8] {
            var events: [(tick: Int, order: Int, bytes: [UInt8])] = []
            for n in notes where n.pitch > 0 {
                let pitch = UInt8(max(0, min(127, n.pitch)))
                let on = max(0, Int((n.start * ticksPerSec).rounded()))
                let off = max(on + 1, Int((n.end * ticksPerSec).rounded()))
                events.append((on, 1, [0x90, pitch, UInt8(max(1, min(127, n.velocity)))]))
                events.append((off, 0, [0x80, pitch, 0]))
            }
            events.sort { ($0.tick, $0.order) < ($1.tick, $1.order) }
            var body: [UInt8] = [0, 0xFF, 0x03] + vlq(name.utf8.count) + Array(name.utf8)
            var last = 0
            for e in events { body += vlq(max(0, e.tick - last)) + e.bytes; last = max(last, e.tick) }
            body += [0, 0xFF, 0x2F, 0]
            return chunk("MTrk", body)
        }
        let header = chunk("MThd", [0, 1, 0, 3, UInt8(ppq >> 8), UInt8(ppq & 0xFF)])
        return Data(header + chunk("MTrk", tempoTrack) + track("Right Hand", right) + track("Left Hand", left))
    }
}
