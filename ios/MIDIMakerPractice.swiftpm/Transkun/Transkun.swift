import Accelerate
import CoreML
import Foundation

/// A transcribed note (or pedal, when pitch is -64 sustain / -67 soft), in seconds.
public struct TranscribedNote {
    public var start: Double
    public var end: Double
    public var pitch: Int
    public var velocity: Int
    var hasOnset = true
    var hasOffset = true
}

/// On-device Transkun V2 piano transcription. The Core ML model holds the transformer backbone and
/// the scorer's projection; this file does the rest of transkun.ModelTransformer.transcribe:
/// 16 s segments every 8 s, framing + gain normalisation + 6-window spectra + mel (the front end),
/// the fp32 interval scores, the semi-CRF Viterbi decode (viterbiBackward), the velocity / onset-offset
/// heads, and stitching segments together.
public final class Transkun {
    static let fs = 44_100.0
    static let hop = 1024
    static let win = 4096
    static let nBins = 2049
    static let nMels = 229
    static let nWins = 6
    static let dim = 256
    static let pitches: [Int] = [-64, -67] + Array(21...108)
    public static let segSeconds = 16.0, stepSeconds = 8.0

    public struct Timing {
        public var segments = 0
        public var frontEnd = 0.0, model = 0.0, decode = 0.0
    }

    private let model: MLModel
    // aux weights
    private let windows: [Float]      // [6, 4096]
    private let mel: [Float]          // [2049, 229]
    private let velW1: [Float], velB1: [Float], velW2: [Float], velB2: [Float]
    private let ofW1: [Float], ofB1: [Float], ofW2: [Float], ofB2: [Float]
    private let dft: vDSP.DiscreteFourierTransform<Float>

    public init(model: MLModel, auxURL: URL) throws {
        self.model = model
        let data = try Data(contentsOf: auxURL)
        let all = data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        var o = 0
        func take(_ n: Int) throws -> [Float] {
            guard o + n <= all.count else {
                throw NSError(domain: "Transkun", code: 1, userInfo: [NSLocalizedDescriptionKey: "Transkun_aux.f32 has the wrong size"])
            }
            defer { o += n }
            return Array(all[o..<o + n])
        }
        windows = try take(6 * 4096); mel = try take(2049 * 229)
        velW1 = try take(512 * 768); velB1 = try take(512); velW2 = try take(128 * 512); velB2 = try take(128)
        ofW1 = try take(512 * 768); ofB1 = try take(512); ofW2 = try take(4 * 512); ofB2 = try take(4)
        guard o == all.count else {
            throw NSError(domain: "Transkun", code: 1, userInfo: [NSLocalizedDescriptionKey: "Transkun_aux.f32 has the wrong size"])
        }
        dft = try vDSP.DiscreteFourierTransform(count: Self.win, direction: .forward, transformType: .complexComplex, ofType: Float.self)
    }

    // MARK: - Whole song

    public func transcribe(left: [Float], right: [Float], stepSeconds: Double = Transkun.stepSeconds,
                           progress: (Double) -> Void = { _ in }) throws -> (notes: [TranscribedNote], timing: Timing) {
        let n = min(left.count, right.count)
        guard n > 0 else { return ([], Timing()) }
        return try left.withUnsafeBufferPointer { l in
            try right.withUnsafeBufferPointer { r in
                guard let lb = l.baseAddress, let rb = r.baseAddress else { return ([], Timing()) }
                return try transcribe(count: n, left: lb, right: rb, stepSeconds: stepSeconds, progress: progress)
            }
        }
    }

    /// `waitFor(n)` returns once the first n samples of `left` / `right` are there (they can still be arriving
    /// from Demucs while the start of the song is transcribed), or throws to stop.
    ///
    /// CPU front-end (segment si+1) and multi-core semi-CRF decode (segment si-1) overlap with GPU inference
    /// (segment si) while keeping `startPos` propagation strictly sequential and deterministic.
    public func transcribe(count n: Int, left: UnsafePointer<Float>, right: UnsafePointer<Float>,
                           stepSeconds: Double = Transkun.stepSeconds,
                           waitFor: (Int) throws -> Void = { _ in },
                           progress: (Double) -> Void = { _ in }) throws -> (notes: [TranscribedNote], timing: Timing) {
        var timing = Timing()
        let stepSec = min(max(stepSeconds, 4.0), Self.segSeconds - 2.0)
        let padBegin = Self.segSeconds - stepSec
        let padN = Int((padBegin * Self.fs).rounded(.up))
        let nSample = n + 2 * padN
        let stepSize = Int((stepSec * Self.fs / Double(Self.hop)).rounded(.up)) * Self.hop
        let segmentSize = Int((Self.segSeconds * Self.fs).rounded(.up))
        let lastFrameIdx = Int((Double(segmentSize) / Double(Self.hop)).rounded())
        var startPos = [Int](repeating: Int((padBegin * Self.fs / Double(Self.hop)).rounded(.down)), count: Self.pitches.count)

        var byPitch: [Int: [TranscribedNote]] = [:]
        var pitchOrder: [Int] = []
        let starts = Array(stride(from: 0, to: nSample, by: stepSize))
        guard !starts.isEmpty else { return ([], timing) }

        try withoutActuallyEscaping(waitFor) { escapingWaitFor in
        func buildFrontEnd(for si: Int) throws -> (features: MLMultiArray, T: Int, beginTime: Double, sec: Double) {
            let i = starts[si]
            var seg = [[Float]](repeating: [Float](repeating: 0, count: segmentSize), count: 2)
            let lo = max(i, padN), hi = min(i + segmentSize, padN + n)
            if hi > lo {
                try escapingWaitFor(hi - padN)
                for (c, src) in [left, right].enumerated() {
                    seg[c].withUnsafeMutableBufferPointer { d in
                        (d.baseAddress! + (lo - i)).update(from: src + (lo - padN), count: hi - lo)
                    }
                }
            }
            let t0 = CFAbsoluteTimeGetCurrent()
            let (features, T) = try frontEnd(seg)
            let sec = CFAbsoluteTimeGetCurrent() - t0
            return (features, T, Double(i) / Self.fs - padBegin, sec)
        }

        func commitEvents(_ events: [TranscribedNote], beginTime: Double, lastP: [Int]) {
            startPos = lastP.map { max($0 - stepSize / Self.hop, 0) }
            for var e in events {
                e.start += beginTime; e.end += beginTime
                e.start = max(e.start, 0); e.end = max(e.end, e.start)
                if var list = byPitch[e.pitch], let last = list.last {
                    if e.start < last.end {
                        if e.hasOnset {
                            list[list.count - 1] = e
                        } else {
                            list[list.count - 1].hasOffset = e.hasOffset
                            list[list.count - 1].end = max(e.end, last.end)
                        }
                        byPitch[e.pitch] = list
                        continue
                    }
                }
                if e.hasOnset {
                    if byPitch[e.pitch] == nil { byPitch[e.pitch] = []; pitchOrder.append(e.pitch) }
                    byPitch[e.pitch]!.append(e)
                }
            }
        }

        struct RawSegment {
            let ctx: MLMultiArray, q: MLMultiArray, k: MLMultiArray, diag: MLMultiArray
            let T: Int, beginTime: Double
        }

        var cur = try buildFrontEnd(for: 0)
        timing.frontEnd += cur.sec
        var prevRaw: RawSegment?
        let cpuQueue = DispatchQueue(label: "keys.transkun.cpu", qos: .userInitiated, attributes: .concurrent)

        for si in starts.indices {
            try Task.checkCancellation()  // Cancel in Songs
            let group = DispatchGroup()
            var decoded: (events: [TranscribedNote], lastP: [Int], beginTime: Double, sec: Double)?
            var decodeErr: Error?
            var nextFE: (features: MLMultiArray, T: Int, beginTime: Double, sec: Double)?
            var nextErr: Error?

            if let prev = prevRaw {
                prevRaw = nil
                let forced = startPos
                group.enter()
                cpuQueue.async {
                    defer { group.leave() }
                    do {
                        let t0 = CFAbsoluteTimeGetCurrent()
                        let (events, lastP) = try autoreleasepool {
                            try self.decodeSegment(ctxA: prev.ctx, qA: prev.q, kA: prev.k, diagA: prev.diag,
                                                   T: prev.T, forcedStart: forced, lastFrameIdx: lastFrameIdx)
                        }
                        decoded = (events, lastP, prev.beginTime, CFAbsoluteTimeGetCurrent() - t0)
                    } catch {
                        decodeErr = error
                    }
                }
            }
            if si + 1 < starts.count {
                group.enter()
                cpuQueue.async {
                    defer { group.leave() }
                    do {
                        nextFE = try autoreleasepool { try buildFrontEnd(for: si + 1) }
                    } catch {
                        nextErr = error
                    }
                }
            }

            // Run GPU prediction for segment `si` on the current thread while CPU handles prev decode + next frontEnd.
            let t0 = CFAbsoluteTimeGetCurrent()
            let raw: RawSegment = try autoreleasepool {
                let (ctxA, qA, kA, diagA) = try predictSegment(cur.features)
                return RawSegment(ctx: ctxA, q: qA, k: kA, diag: diagA, T: cur.T, beginTime: cur.beginTime)
            }
            timing.model += CFAbsoluteTimeGetCurrent() - t0

            group.wait()
            if let decodeErr { throw decodeErr }
            if let nextErr { throw nextErr }
            if let d = decoded {
                timing.decode += d.sec
                commitEvents(d.events, beginTime: d.beginTime, lastP: d.lastP)
            }
            if let nextFE {
                timing.frontEnd += nextFE.sec
                cur = nextFE
            }
            prevRaw = raw
            timing.segments += 1
            progress(Double(si + 1) / Double(starts.count))
        }

        if let prev = prevRaw {
            prevRaw = nil
            let t0 = CFAbsoluteTimeGetCurrent()
            let (events, lastP) = try autoreleasepool {
                try decodeSegment(ctxA: prev.ctx, qA: prev.q, kA: prev.k, diagA: prev.diag,
                                  T: prev.T, forcedStart: startPos, lastFrameIdx: lastFrameIdx)
            }
            timing.decode += CFAbsoluteTimeGetCurrent() - t0
            commitEvents(events, beginTime: prev.beginTime, lastP: lastP)
        }
        } // withoutActuallyEscaping

        for p in pitchOrder where !(byPitch[p]?.isEmpty ?? true) {
            byPitch[p]![byPitch[p]!.count - 1].hasOffset = true
        }
        let all = pitchOrder.flatMap { byPitch[$0] ?? [] }.filter { $0.hasOffset }
        return (Self.resolveOverlapping(all), timing)
    }

    static func sortKey(_ a: TranscribedNote, _ b: TranscribedNote) -> Bool {
        (a.start, a.end, a.pitch) < (b.start, b.end, b.pitch)
    }

    static func resolveOverlapping(_ input: [TranscribedNote]) -> [TranscribedNote] {
        var notes = input.sorted(by: sortKey)
        var lastIdx: [Int: Int] = [:]
        for idx in notes.indices {
            let p = notes[idx].pitch
            if let j = lastIdx[p], notes[j].end > notes[idx].start { notes[j].end = notes[idx].start }
            lastIdx[p] = idx
        }
        return notes.sorted(by: sortKey).filter { $0.start < $0.end }
    }

    /// Removes common Demucs/Transkun transcription ghost notes while preserving real musical passages:
    /// 1) Pre-echo blips immediately preceding a louder strike of the same pitch,
    /// 2) Quiet zero-gap vibrato/bleed stutter chains on the same pitch (merged into one held note),
    /// 3) Sub-55 ms 1-2 frame bleed blips (unless accented) and ultra-quiet background bleed.
    static func cleanGhostNotes(_ input: [TranscribedNote]) -> [TranscribedNote] {
        let pedals = input.filter { $0.pitch <= 0 }
        let raw = input.filter { $0.pitch > 0 }
        guard raw.count >= 12 else { return input }
        let vels = raw.map(\.velocity).sorted()
        let medV = vels[vels.count / 2]
        let quietCut = min(30, Int(Double(medV) * 0.48))
        let loudBlip = max(72, medV + 14)
        let stutterVel = max(42, Int(Double(medV) * 0.68))

        var byPitch: [Int: [TranscribedNote]] = [:]
        for n in raw { byPitch[n.pitch, default: []].append(n) }

        var merged: [TranscribedNote] = []
        merged.reserveCapacity(raw.count)
        for (_, list) in byPitch {
            let sorted = list.sorted(by: sortKey)
            var out: [(note: TranscribedNote, lastStart: Double)] = []
            for cur in sorted {
                if !out.isEmpty {
                    let prev = out[out.count - 1].note
                    let prevDur = prev.end - prev.start
                    let gap = cur.start - prev.end
                    let dt = cur.start - out[out.count - 1].lastStart
                    // Pre-echo blip immediately before the real strike of the same pitch
                    if prevDur < 0.09 && dt < 0.12 && cur.velocity >= prev.velocity - 4 {
                        out[out.count - 1] = (cur, cur.start)
                        continue
                    }
                    // Quiet zero-gap vibrato/bleed re-trigger chain -> merge into one held note
                    if gap < 0.045 && dt < 0.19 && cur.velocity < stutterVel && cur.velocity <= prev.velocity + 6 {
                        out[out.count - 1].note.end = max(prev.end, cur.end)
                        out[out.count - 1].note.velocity = max(prev.velocity, cur.velocity)
                        out[out.count - 1].lastStart = cur.start
                        continue
                    }
                }
                out.append((cur, cur.start))
            }
            for item in out { merged.append(item.note) }
        }

        let kept = merged.filter { n in
            let dur = n.end - n.start
            if dur < 0.04 { return false }
            if dur < 0.055 && n.velocity < loudBlip { return false }
            if n.velocity < quietCut { return false }
            if n.velocity < quietCut + 4 && dur < 0.18 { return false }
            return true
        }
        return (pedals + kept).sorted(by: sortKey)
    }

    // MARK: - One 16 s segment

    private func predictSegment(_ features: MLMultiArray) throws -> (MLMultiArray, MLMultiArray, MLMultiArray, MLMultiArray) {
        let input = try MLDictionaryFeatureProvider(dictionary: ["features": MLFeatureValue(multiArray: features)])
        let out = try model.prediction(from: input)
        func arr(_ name: String) throws -> MLMultiArray {
            guard let a = out.featureValue(for: name)?.multiArrayValue else {
                throw NSError(domain: "Transkun", code: 2, userInfo: [NSLocalizedDescriptionKey: "Model output \(name) missing"])
            }
            return a
        }
        return (try arr("ctx"), try arr("q"), try arr("k"), try arr("diag"))
    }

    private func decodeSegment(ctxA: MLMultiArray, qA: MLMultiArray, kA: MLMultiArray, diagA: MLMultiArray,
                               T: Int, forcedStart: [Int], lastFrameIdx: Int) throws -> ([TranscribedNote], [Int]) {
        let D = Self.dim, nSym = Self.pitches.count
        var intervals = [[(Int, Int)]](repeating: [], count: nSym)
        // |e - b| for row b of S is ramp[T - 1 - b ..< 2T - 1 - b]
        let ramp = (0..<(2 * T - 1)).map { Float(abs($0 - (T - 1))) }
        let workers = max(1, min(4, ProcessInfo.processInfo.activeProcessorCount))
        // Core ML's own buffers when they are dense fp32 (no ~190 MB of copies per segment)
        try DemucsSeparator.withFloats(qA) { q in
            try DemucsSeparator.withFloats(kA) { k in
                try DemucsSeparator.withFloats(diagA) { diag in
                    let errLock = NSLock()
                    var cancelErr: Error?
                    intervals.withUnsafeMutableBufferPointer { ivBuf in
                        ramp.withUnsafeBufferPointer { rp in
                            let rBase = rp.baseAddress!
                            DispatchQueue.concurrentPerform(iterations: workers) { w in
                                let lo = w * nSym / workers
                                let hi = (w + 1) * nSym / workers
                                guard lo < hi else { return }
                                var S = [Float](repeating: 0, count: T * T)
                                for s in lo..<hi {
                                    if Task.isCancelled {
                                        errLock.lock()
                                        cancelErr = CancellationError()
                                        errLock.unlock()
                                        return
                                    }
                                    // S[b][e] = (k_b . q_e) * |e - b| + diag_e on the diagonal, in fp32 (begin-major, so the
                                    // decode below reads rows)
                                    S.withUnsafeMutableBufferPointer { sp in
                                        let sb = sp.baseAddress!
                                        cblas_sgemm(CblasRowMajor, CblasNoTrans, CblasTrans, Int32(T), Int32(T), Int32(D), 1,
                                                    k + s * T * D, Int32(D), q + s * T * D, Int32(D), 0, sb, Int32(T))
                                        for b in 0..<T {
                                            vDSP_vmul(sb + b * T, 1, rBase + (T - 1 - b), 1, sb + b * T, 1, vDSP_Length(T))
                                            sb[b * T + b] += diag[s * T + b]
                                        }
                                    }
                                    ivBuf[s] = Self.viterbiBackward(S, T: T, forcedStart: forcedStart[s])
                                }
                            }
                        }
                    }
                    if let cancelErr { throw cancelErr }
                }
            }
        }
        // attribute heads on every decoded interval
        var attrs: [Float] = []
        DemucsSeparator.withFloats(ctxA) { ctx in
            for (s, list) in intervals.enumerated() {
                for (b, e) in list {
                    let a = UnsafeBufferPointer(start: ctx + (s * T + b) * D, count: D)
                    let c = UnsafeBufferPointer(start: ctx + (s * T + e) * D, count: D)
                    attrs += a; attrs += c; attrs += vDSP.multiply(a, c)
                }
            }
        }
        let nI = attrs.count / (3 * D)
        var notes: [TranscribedNote] = []
        var lastP = [Int](repeating: 0, count: nSym)
        if nI > 0 {
            let vel = Self.mlp(attrs, n: nI, w1: velW1, b1: velB1, w2: velW2, b2: velB2, out: 128)
            let of = Self.mlp(attrs, n: nI, w1: ofW1, b1: ofB1, w2: ofW2, b2: ofB2, out: 4)
            let frameDur = Double(Self.hop) / Self.fs
            var count = 0
            for (s, list) in intervals.enumerated() {
                var lastEnd = 0.0
                for (b, e) in list {
                    let v = vel[count * 128 ..< (count + 1) * 128]
                    let velocity = v.indices.max { v[$0] < v[$1] || (v[$0] == v[$1] && $0 > $1) }! - count * 128
                    let o0 = Self.cbOffset(of[count * 4]), o1 = Self.cbOffset(of[count * 4 + 1])
                    let p0 = of[count * 4 + 2] > 0, p1 = of[count * 4 + 3] > 0
                    var start = (Double(b) + o0) * frameDur
                    var end = (Double(e) + o1) * frameDur
                    let hasOnset = b > 0 || p0
                    let hasOffset = e < lastFrameIdx || p1
                    start = max(start, lastEnd)
                    end = max(end, start + 1e-8)
                    lastEnd = end
                    notes.append(TranscribedNote(start: start, end: end, pitch: Self.pitches[s], velocity: velocity,
                                                 hasOnset: hasOnset, hasOffset: hasOffset))
                    if hasOffset { lastP[s] = e }
                    count += 1
                }
            }
            notes.sort(by: Self.sortKey)
        }
        return (notes, lastP)
    }

    /// (ContinuousBernoulli(logits).mean - 0.5) / 0.99, clamped to +-0.5
    static func cbOffset(_ logit: Float) -> Double {
        let p = 1 / (1 + exp(-Double(logit)))
        let mean: Double
        if p <= 0.499 || p > 0.501 {
            mean = p / (2 * p - 1) + 1 / (log1p(-p) - log(p))
        } else {
            let x = p - 0.5
            mean = 0.5 + (1.0 / 3.0 + 16.0 / 45.0 * x * x) * x
        }
        return min(max((mean - 0.5) / 0.99, -0.5), 0.5)
    }

    /// Linear(768,512) -> GELU -> Linear(512,out), rows of x are [n, 768].
    static func mlp(_ x: [Float], n: Int, w1: [Float], b1: [Float], w2: [Float], b2: [Float], out: Int) -> [Float] {
        var h = [Float](repeating: 0, count: n * 512)
        for r in 0..<n { for j in 0..<512 { h[r * 512 + j] = b1[j] } }
        cblas_sgemm(CblasRowMajor, CblasNoTrans, CblasTrans, Int32(n), 512, 768, 1, x, 768, w1, 768, 1, &h, 512)
        for i in h.indices { let v = h[i]; h[i] = 0.5 * v * (1 + erff(v / 2.0.squareRoot().float)) }
        var y = [Float](repeating: 0, count: n * out)
        for r in 0..<n { for j in 0..<out { y[r * out + j] = b2[j] } }
        cblas_sgemm(CblasRowMajor, CblasNoTrans, CblasTrans, Int32(n), Int32(out), 512, 1, h, 512, w2, 512, 1, &y, Int32(out))
        return y
    }

    /// transkun.CRF.viterbiBackward for one symbol. score is [begin][end], noise scores are zero.
    static func viterbiBackward(_ score: [Float], T: Int, forcedStart: Int) -> [(Int, Int)] {
        var q = [Float](repeating: 0, count: T)
        var ptr = [Int](repeating: -1, count: T)   // ptr[j]: -1 skip, else end index
        var tmp = [Float](repeating: 0, count: T)
        let dT = score[(T - 1) * T + (T - 1)]
        q[T - 1] = dT > 0 ? dT : 0
        score.withUnsafeBufferPointer { sp in
            q.withUnsafeMutableBufferPointer { qp in
                for j in stride(from: T - 2, through: 0, by: -1) {
                    // best end e > j: q[e] + score[j][e], the first one on ties (vDSP_maxvi gives the lowest index)
                    let m = vDSP_Length(T - 1 - j)
                    vDSP_vadd(qp.baseAddress! + j + 1, 1, sp.baseAddress! + j * T + j + 1, 1, &tmp, 1, m)
                    var mx: Float = 0, at: vDSP_Length = 0
                    vDSP_maxvi(tmp, 1, &mx, &at, m)
                    var best = qp[j + 1]   // skip (noise score 0)
                    var sel = -1
                    if mx > best { best = mx; sel = j + 1 + Int(at) }
                    ptr[j] = sel
                    let d = sp[j * T + j]
                    qp[j] = best + (d > 0 ? d : 0)
                }
            }
        }
        var result: [(Int, Int)] = []
        var j = forcedStart
        while j < T - 1 {
            if score[j * T + j] > 0 { result.append((j, j)) }
            let sel = ptr[j]
            if sel < 0 {
                j += 1
            } else {
                result.append((j, sel)); j = sel
            }
        }
        if dT > 0 { result.append((T - 1, T - 1)) }
        return result
    }

    // MARK: - Front end (makeFrame + gain normalisation + MelSpectrum)

    private func frontEnd(_ seg: [[Float]]) throws -> (MLMultiArray, Int) {
        let hop = Self.hop, n = Self.win, len = seg[0].count
        let T = Int((Double(len) / Double(hop)).rounded(.up)) + 1
        let padded = (T - 1) * hop + n
        // zero-padded signals with n/2 on the left
        let p = seg.map { ch -> [Float] in
            var out = [Float](repeating: 0, count: padded)
            if len > 0 {
                out.withUnsafeMutableBufferPointer { d in
                    ch.withUnsafeBufferPointer { s in
                        if let db = d.baseAddress, let sb = s.baseAddress {
                            (db + n / 2).update(from: sb, count: len)
                        }
                    }
                }
            }
            return out
        }
        // mean / std over the frames tensor [2, T, n]: each sample counts once per frame it is in
        var sum = 0.0, sumSq = 0.0
        for m in 0..<padded {
            let firstT = max(0, (m - n + hop) / hop), lastT = min(T - 1, m / hop)
            let cnt = lastT >= firstT ? Double(lastT - firstT + 1) : 0
            if cnt == 0 { continue }
            for c in 0..<2 { let v = Double(p[c][m]); sum += cnt * v; sumSq += cnt * v * v }
        }
        let N = Double(2 * T * n)
        let mean = sum / N
        let std = max(0, (sumSq - N * mean * mean) / max(1, N - 1)).squareRoot()
        let a = Float(1 / (std + 1e-8)), b = Float(-mean / (std + 1e-8))

        // power spectra, averaged over the 2 channels: power[(t*6 + w) * 2049 + k]. Both channels go through one
        // complex FFT (left real, right imaginary); for real signals |L[k]|^2 + |R[k]|^2 = (|Z[k]|^2 + |Z[n-k]|^2) / 2.
        var power = [Float](repeating: 0, count: T * Self.nWins * Self.nBins)
        var frameL = [Float](repeating: 0, count: n), frameR = frameL, inRe = frameL, inIm = frameL
        var outRe = frameL, outIm = frameL, mags = frameL
        let scale = 1 / Float(n)   // ortho norm squared
        var quarter = 0.25 * scale  // channel mean 0.5 times the 0.5 above
        let half = Self.nBins - 1   // n / 2
        p[0].withUnsafeBufferPointer { srcL in
            p[1].withUnsafeBufferPointer { srcR in
                windows.withUnsafeBufferPointer { wp in
                    power.withUnsafeMutableBufferPointer { pw in
                        for t in 0..<T {
                            var aa = a, bb = b
                            vDSP_vsmsa(srcL.baseAddress! + t * hop, 1, &aa, &bb, &frameL, 1, vDSP_Length(n))
                            vDSP_vsmsa(srcR.baseAddress! + t * hop, 1, &aa, &bb, &frameR, 1, vDSP_Length(n))
                            for w in 0..<Self.nWins {
                                vDSP_vmul(frameL, 1, wp.baseAddress! + w * n, 1, &inRe, 1, vDSP_Length(n))
                                vDSP_vmul(frameR, 1, wp.baseAddress! + w * n, 1, &inIm, 1, vDSP_Length(n))
                                dft.transform(inputReal: inRe, inputImaginary: inIm, outputReal: &outRe, outputImaginary: &outIm)
                                outRe.withUnsafeMutableBufferPointer { re in
                                    outIm.withUnsafeMutableBufferPointer { im in
                                        var z = DSPSplitComplex(realp: re.baseAddress!, imagp: im.baseAddress!)
                                        vDSP_zvmags(&z, 1, &mags, 1, vDSP_Length(n))
                                    }
                                }
                                let dst = pw.baseAddress! + (t * Self.nWins + w) * Self.nBins
                                mags.withUnsafeBufferPointer { mg in
                                    let m = mg.baseAddress!
                                    dst[0] = 2 * quarter * m[0]
                                    // k = 1...n/2 with n - k = n-1 down to n/2
                                    vDSP_vadd(m + 1, 1, m + n - 1, -1, dst + 1, 1, vDSP_Length(half))
                                    vDSP_vsmul(dst + 1, 1, &quarter, dst + 1, 1, vDSP_Length(half))
                                }
                            }
                        }
                    }
                }
            }
        }
        // mel: [T*6, 2049] x [2049, 229]
        var melOut = [Float](repeating: 0, count: T * Self.nWins * Self.nMels)
        cblas_sgemm(CblasRowMajor, CblasNoTrans, CblasNoTrans, Int32(T * Self.nWins), Int32(Self.nMels), Int32(Self.nBins), 1,
                    power, Int32(Self.nBins), mel, Int32(Self.nMels), 0, &melOut, Int32(Self.nMels))
        let eps: Float = 1e-5, logEps = log(eps)
        var count = Int32(melOut.count)
        melOut = vDSP.add(eps, melOut)
        melOut.withUnsafeMutableBufferPointer { vvlogf($0.baseAddress!, $0.baseAddress!, &count) }
        let features = try MLMultiArray(shape: [1, NSNumber(value: T), NSNumber(value: Self.nMels), NSNumber(value: Self.nWins)], dataType: .float32)
        let fp = features.dataPointer.bindMemory(to: Float.self, capacity: T * Self.nMels * Self.nWins)
        melOut.withUnsafeBufferPointer { lg in
            for t in 0..<T {
                for w in 0..<Self.nWins {
                    for m in 0..<Self.nMels {
                        fp[(t * Self.nMels + m) * Self.nWins + w] = (lg[(t * Self.nWins + w) * Self.nMels + m] - logEps) / -logEps
                    }
                }
            }
        }
        return (features, T)
    }
}

private extension Double { var float: Float { Float(self) } }
