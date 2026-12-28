import Accelerate
import CoreML
import Foundation

/// On-device htdemucs_6s. The Core ML model holds only the network; this file does what
/// demucs does around it in Python: normalisation, 7.8 s chunks with 25 % overlap and
/// triangular cross-fades, and the STFT / iSTFT (n_fft 4096, hop 1024) with Accelerate.
/// Mirrors demucs.apply.apply_model(shifts=0) and HTDemucs._spec/_ispec/_mask.
public final class DemucsSeparator {
    public static let sources = ["drums", "bass", "other", "vocals", "guitar", "piano"]
    public static let sampleRate = 44_100.0
    static let segment = 343_980          // int(7.8 * 44100)
    static let nfft = 4096
    static let hop = 1024
    static let bins = 2048                // nfft / 2, last bin dropped like demucs
    static let frames = 336               // ceil(segment / hop)

    public struct Timing {
        public var chunks = 0
        public var modelSeconds = 0.0
        public var dspSeconds = 0.0
    }

    private let model: MLModel
    private let window: [Float]
    private let fwd: vDSP.DiscreteFourierTransform<Float>
    private let invs: [vDSP.DiscreteFourierTransform<Float>]

    public init(model: MLModel) throws {
        self.model = model
        let n = Self.nfft
        // torch.hann_window is periodic.
        window = (0..<n).map { 0.5 - 0.5 * cos(2 * Float.pi * Float($0) / Float(n)) }
        fwd = try vDSP.DiscreteFourierTransform(count: n, direction: .forward, transformType: .complexComplex, ofType: Float.self)
        // one inverse DFT handle per possible source so 6-stem iSTFT runs safely in parallel across CPU cores
        invs = try (0..<Self.sources.count).map { _ in
            try vDSP.DiscreteFourierTransform(count: n, direction: .inverse, transformType: .complexComplex, ofType: Float.self)
        }
    }

    /// Loads a .mlpackage or .mlmodelc, compiling the package if needed.
    public static func loadModel(at url: URL, computeUnits: MLComputeUnits) async throws -> MLModel {
        let config = MLModelConfiguration()
        config.computeUnits = computeUnits
        var compiled = url
        if url.pathExtension == "mlpackage" {
            compiled = try await MLModel.compileModel(at: url)
        }
        return try MLModel(contentsOf: compiled, configuration: config)
    }

    /// Separates stereo audio (two channels of equal length, 44.1 kHz).
    /// Returns stems[source][channel][sample] for the sources in `keep` (indices into `sources`).
    public func separate(left: consuming [Float], right: consuming [Float], keep: [Int],
                         overlap: Double = 0.25,
                         progress: (Double) -> Void = { _ in },
                         onFinal: ((Range<Int>, [[[Float]]]) throws -> Void)? = nil) throws -> (stems: [[[Float]]], timing: Timing) {
        try separate(left: consume left, right: consume right, groups: keep.map { [$0] }, overlap: overlap, progress: progress, onFinal: onFinal)
    }

    /// Like `separate(keep:)`, but each output is the sum of a group of sources (indices into `sources`),
    /// so a mix such as "everything but the piano" costs one buffer instead of five.
    ///
    /// The input is consumed (normalised in place) so a long song isn't held twice. `onFinal` is called after each
    /// chunk with the samples that no later chunk touches, already finished in `stems`: the caller can use them
    /// (Transkun starts writing notes, or AAC encoders stream out tracks) while the rest of the song is still being split.
    ///
    /// CPU DSP (STFT of the next chunk + parallel 6-stem iSTFT & overlap-add of the previous chunk) overlaps with
    /// GPU inference of the current chunk while keeping overlap-add strictly sequential and deterministic.
    public func separate(left: consuming [Float], right: consuming [Float], groups: [[Int]],
                         overlap: Double = 0.25,
                         progress: (Double) -> Void = { _ in },
                         onFinal: ((Range<Int>, [[[Float]]]) throws -> Void)? = nil) throws -> (stems: [[[Float]]], timing: Timing) {
        let keep = Array(Set(groups.flatMap { $0 })).sorted()
        let slot = Dictionary(uniqueKeysWithValues: keep.enumerated().map { ($1, $0) })
        let length = left.count
        precondition(right.count == length)
        var timing = Timing()

        // separate.py: normalise by the mono reference's mean / std.
        var mono = vDSP.add(left, right)
        Self.affine(&mono, 0.5, 0)
        let refMean = vDSP.mean(mono)
        let refStd = Self.std(mono, mean: refMean)
        mono = []
        let scale = 1 / max(refStd, 1e-8)
        var wavL = consume left, wavR = consume right
        Self.affine(&wavL, scale, -refMean * scale)
        Self.affine(&wavR, scale, -refMean * scale)
        let wav = [consume wavL, consume wavR]

        // ensure invEnv is initialized once before concurrent iSTFT calls
        _ = self.invEnv

        let seg = Self.segment
        let clampedOverlap = min(max(overlap, 0.02), 0.5)
        let stride = Int((1.0 - clampedOverlap) * Double(seg))
        let half = seg / 2
        let weight: [Float] = (0..<seg).map { i in
            Float(i < half ? i + 1 : seg - i) / Float(half)
        }
        var out = groups.map { _ in [[Float]](repeating: [Float](repeating: 0, count: length), count: 2) }
        var sumWeight = [Float](repeating: 0, count: length)
        var finished = 0

        let offsets = Array(Swift.stride(from: 0, to: length, by: stride))
        guard !offsets.isEmpty else { return (out, timing) }

        let onFinalFn: (Range<Int>, [[[Float]]]) throws -> Void = onFinal ?? { _, _ in }
        try withoutActuallyEscaping(onFinalFn) { escapingOnFinal in
        func buildInput(for ci: Int) throws -> (provider: MLDictionaryFeatureProvider, dspSec: Double) {
            let t0 = CFAbsoluteTimeGetCurrent()
            let offset = offsets[ci]
            let chunkLen = min(seg, length - offset)
            let delta = seg - chunkLen
            let start = offset - delta / 2
            var chunk = [[Float]](repeating: [Float](repeating: 0, count: seg), count: 2)
            let lo = max(0, start), hi = min(length, start + seg)
            for c in 0..<2 where hi > lo {
                chunk[c].withUnsafeMutableBufferPointer { dst in
                    wav[c].withUnsafeBufferPointer { src in
                        (dst.baseAddress! + (lo - start)).update(from: src.baseAddress! + lo, count: hi - lo)
                    }
                }
            }
            let input = try prepareChunkInput(chunk)
            return (input, CFAbsoluteTimeGetCurrent() - t0)
        }

        func finishChunk(_ ci: Int, freqOut: MLMultiArray, timeOut: MLMultiArray) throws -> Double {
            let t0 = CFAbsoluteTimeGetCurrent()
            let res = decodeChunkOutputs(freqOut: freqOut, timeOut: timeOut, keep: keep)
            let offset = offsets[ci]
            let chunkLen = min(seg, length - offset)
            let trim = (seg - chunkLen) / 2
            for (g, group) in groups.enumerated() {
                for s in group {
                    for c in 0..<2 {
                        res[slot[s]!][c].withUnsafeBufferPointer { r in
                            out[g][c].withUnsafeMutableBufferPointer { o in
                                vDSP_vma(weight, 1, r.baseAddress! + trim, 1, o.baseAddress! + offset, 1,
                                         o.baseAddress! + offset, 1, vDSP_Length(chunkLen))
                            }
                        }
                    }
                }
            }
            sumWeight.withUnsafeMutableBufferPointer { sw in
                vDSP_vadd(sw.baseAddress! + offset, 1, weight, 1, sw.baseAddress! + offset, 1, vDSP_Length(chunkLen))
            }
            let doneUpTo = ci + 1 < offsets.count ? offsets[ci + 1] : length
            if doneUpTo > finished {
                let n = vDSP_Length(doneUpTo - finished)
                var a = refStd, b = refMean
                for k in out.indices {
                    for c in 0..<2 {
                        out[k][c].withUnsafeMutableBufferPointer { o in
                            sumWeight.withUnsafeBufferPointer { sw in
                                let p = o.baseAddress! + finished
                                vDSP_vdiv(sw.baseAddress! + finished, 1, p, 1, p, 1, n)
                                vDSP_vsmsa(p, 1, &a, &b, p, 1, n)
                            }
                        }
                    }
                }
                try escapingOnFinal(finished..<doneUpTo, out)
                finished = doneUpTo
            }
            return CFAbsoluteTimeGetCurrent() - t0
        }

        // Prime chunk 0 STFT synchronously, then pipeline CPU (finish(ci-1) + buildInput(ci+1)) with GPU (predict(ci)).
        var cur = try buildInput(for: 0)
        timing.dspSeconds += cur.dspSec
        var prevOut: (ci: Int, freq: MLMultiArray, time: MLMultiArray)?
        let cpuQueue = DispatchQueue(label: "keys.demucs.cpu", qos: .userInitiated, attributes: .concurrent)

        for ci in offsets.indices {
            try Task.checkCancellation()  // Cancel in Songs
            let group = DispatchGroup()
            var prevErr: Error?
            var prevDspSec = 0.0
            var nextBuilt: (provider: MLDictionaryFeatureProvider, dspSec: Double)?
            var nextErr: Error?

            if let prev = prevOut {
                prevOut = nil
                group.enter()
                cpuQueue.async {
                    defer { group.leave() }
                    do {
                        prevDspSec = try autoreleasepool { try finishChunk(prev.ci, freqOut: prev.freq, timeOut: prev.time) }
                    } catch {
                        prevErr = error
                    }
                }
            }
            if ci + 1 < offsets.count {
                group.enter()
                cpuQueue.async {
                    defer { group.leave() }
                    do {
                        nextBuilt = try autoreleasepool { try buildInput(for: ci + 1) }
                    } catch {
                        nextErr = error
                    }
                }
            }

            // Run GPU prediction for chunk `ci` on the current thread while CPU handles prev iSTFT + next STFT.
            let t0 = CFAbsoluteTimeGetCurrent()
            let (freqOut, timeOut): (MLMultiArray, MLMultiArray) = try autoreleasepool {
                let result = try model.prediction(from: cur.provider)
                guard let freqOut = result.featureValue(for: "freq_out")?.multiArrayValue,
                      let timeOut = result.featureValue(for: "time_out")?.multiArrayValue else {
                    throw NSError(domain: "Demucs", code: 1, userInfo: [NSLocalizedDescriptionKey: "Model returned no output"])
                }
                return (freqOut, timeOut)
            }
            timing.modelSeconds += CFAbsoluteTimeGetCurrent() - t0

            group.wait()
            if let prevErr { throw prevErr }
            if let nextErr { throw nextErr }
            timing.dspSeconds += prevDspSec
            if let nextBuilt {
                timing.dspSeconds += nextBuilt.dspSec
                cur = nextBuilt
            }
            prevOut = (ci, freqOut, timeOut)
            timing.chunks += 1
            progress(Double(ci + 1) / Double(offsets.count))
        }

        if let prev = prevOut {
            prevOut = nil
            timing.dspSeconds += try autoreleasepool { try finishChunk(prev.ci, freqOut: prev.freq, timeOut: prev.time) }
        }
        } // withoutActuallyEscaping
        return (out, timing)
    }

    // MARK: - One 7.8 s chunk

    private func prepareChunkInput(_ chunk: [[Float]]) throws -> MLDictionaryFeatureProvider {
        let seg = Self.segment, F = Self.bins, T = Self.frames
        let spec = try MLMultiArray(shape: [1, 4, NSNumber(value: F), NSNumber(value: T)], dataType: .float32)
        let specPtr = spec.dataPointer.bindMemory(to: Float.self, capacity: 4 * F * T)
        // rows: left re, left im, right re, right im
        stft(chunk[0], chunk[1], reL: specPtr, imL: specPtr + F * T, reR: specPtr + 2 * F * T, imR: specPtr + 3 * F * T)
        let wave = try MLMultiArray(shape: [1, 2, NSNumber(value: seg)], dataType: .float32)
        let wavePtr = wave.dataPointer.bindMemory(to: Float.self, capacity: 2 * seg)
        for c in 0..<2 {
            chunk[c].withUnsafeBufferPointer { (wavePtr + c * seg).update(from: $0.baseAddress!, count: seg) }
        }
        return try MLDictionaryFeatureProvider(dictionary: [
            "spec": MLFeatureValue(multiArray: spec),
            "wave": MLFeatureValue(multiArray: wave),
        ])
    }

    private func decodeChunkOutputs(freqOut: MLMultiArray, timeOut: MLMultiArray, keep: [Int]) -> [[[Float]]] {
        let seg = Self.segment, F = Self.bins, T = Self.frames
        // freq [24, F, T]: source s, channel c -> rows s*4 + c*2 + (re, im); time [12, seg]
        var stems = [[[Float]]](repeating: [], count: keep.count)
        Self.withFloats(freqOut) { freq in
            Self.withFloats(timeOut) { time in
                stems.withUnsafeMutableBufferPointer { stemsBuf in
                    DispatchQueue.concurrentPerform(iterations: keep.count) { idx in
                        let s = keep[idx]
                        let base = s * 4 * F * T
                        var (l, r) = self.istft(reL: freq + base, imL: freq + base + F * T,
                                                reR: freq + base + 2 * F * T, imR: freq + base + 3 * F * T,
                                                inv: self.invs[s])
                        l.withUnsafeMutableBufferPointer { p in
                            vDSP_vadd(p.baseAddress!, 1, time + (s * 2) * seg, 1, p.baseAddress!, 1, vDSP_Length(seg))
                        }
                        r.withUnsafeMutableBufferPointer { p in
                            vDSP_vadd(p.baseAddress!, 1, time + (s * 2 + 1) * seg, 1, p.baseAddress!, 1, vDSP_Length(seg))
                        }
                        stemsBuf[idx] = [l, r]
                    }
                }
            }
        }
        return stems
    }

    // MARK: - STFT, matching HTDemucs._spec (normalized, centred, reflect padding)

    /// Both channels in one complex FFT (left in the real part, right in the imaginary part), then split apart:
    /// L[k] = (Z[k] + conj Z[n-k]) / 2, R[k] = (Z[k] - conj Z[n-k]) / 2i. Half the FFTs of one per channel.
    private func stft(_ xl: [Float], _ xr: [Float], reL: UnsafeMutablePointer<Float>, imL: UnsafeMutablePointer<Float>,
                      reR: UnsafeMutablePointer<Float>, imR: UnsafeMutablePointer<Float>) {
        let n = Self.nfft, hop = Self.hop, F = Self.bins, T = Self.frames
        let pad = hop / 2 * 3
        // demucs pad: (pad, pad + T*hop - len) reflect; then torch.stft centre pad n/2 reflect.
        let pl = Self.reflectPad(Self.reflectPad(xl, left: pad, right: pad + T * hop - xl.count), left: n / 2, right: n / 2)
        let pr = Self.reflectPad(Self.reflectPad(xr, left: pad, right: pad + T * hop - xr.count), left: n / 2, right: n / 2)
        let half = 0.5 / Float(n).squareRoot()
        var inRe = [Float](repeating: 0, count: n), inIm = [Float](repeating: 0, count: n)
        var outRe = [Float](repeating: 0, count: n), outIm = [Float](repeating: 0, count: n)
        pl.withUnsafeBufferPointer { sl in
            pr.withUnsafeBufferPointer { sr in
                for t in 0..<T {
                    let frameStart = (t + 2) * hop   // demucs keeps frames [2, 2 + T)
                    vDSP_vmul(sl.baseAddress! + frameStart, 1, window, 1, &inRe, 1, vDSP_Length(n))
                    vDSP_vmul(sr.baseAddress! + frameStart, 1, window, 1, &inIm, 1, vDSP_Length(n))
                    fwd.transform(inputReal: inRe, inputImaginary: inIm, outputReal: &outRe, outputImaginary: &outIm)
                    for f in 0..<F {
                        let m = f == 0 ? 0 : n - f
                        let a = outRe[f], b = outIm[f], c = outRe[m], d = outIm[m]
                        reL[f * T + t] = (a + c) * half
                        imL[f * T + t] = (b - d) * half
                        reR[f * T + t] = (b + d) * half
                        imR[f * T + t] = (c - a) * half
                    }
                }
            }
        }
    }

    // MARK: - iSTFT, matching HTDemucs._ispec (+2 zero frames each side, torch.istft centre=True)

    /// Both channels in one inverse FFT: both are real signals, so the spectrum L + iR comes back as l + ir.
    private func istft(reL: UnsafePointer<Float>, imL: UnsafePointer<Float>,
                       reR: UnsafePointer<Float>, imR: UnsafePointer<Float>,
                       inv: vDSP.DiscreteFourierTransform<Float>) -> ([Float], [Float]) {
        let n = Self.nfft, hop = Self.hop, F = Self.bins, T = Self.frames, seg = Self.segment
        let allFrames = T + 4
        let olaLen = n + hop * (allFrames - 1)
        var olaL = [Float](repeating: 0, count: olaLen), olaR = [Float](repeating: 0, count: olaLen)
        var norm = 1 / Float(n).squareRoot()   // irfft's 1/n times normalized's sqrt(n)
        var specRe = [Float](repeating: 0, count: n), specIm = [Float](repeating: 0, count: n)
        var outRe = [Float](repeating: 0, count: n), outIm = [Float](repeating: 0, count: n)
        var frame = [Float](repeating: 0, count: n)
        for t in 0..<T {
            // Hermitian spectra; bin F (Nyquist) is the zero bin demucs appends. Y = L + iR.
            specRe[0] = reL[t]; specIm[0] = reR[t]
            specRe[F] = 0; specIm[F] = 0
            for f in 1..<F {
                let lr = reL[f * T + t], li = imL[f * T + t], rr = reR[f * T + t], ri = imR[f * T + t]
                specRe[f] = lr - ri; specIm[f] = li + rr
                specRe[n - f] = lr + ri; specIm[n - f] = rr - li
            }
            inv.transform(inputReal: specRe, inputImaginary: specIm, outputReal: &outRe, outputImaginary: &outIm)
            let at = (t + 2) * hop
            vDSP.multiply(outRe, window, result: &frame)
            olaL.withUnsafeMutableBufferPointer { o in
                let p = o.baseAddress! + at
                vDSP_vsma(frame, 1, &norm, p, 1, p, 1, vDSP_Length(n))
            }
            vDSP.multiply(outIm, window, result: &frame)
            olaR.withUnsafeMutableBufferPointer { o in
                let p = o.baseAddress! + at
                vDSP_vsma(frame, 1, &norm, p, 1, p, 1, vDSP_Length(n))
            }
        }
        // torch.istft drops n/2, then demucs drops pad = hop/2*3; divide by the window envelope.
        let start = n / 2 + hop / 2 * 3
        var outL = [Float](repeating: 0, count: seg), outR = [Float](repeating: 0, count: seg)
        olaL.withUnsafeBufferPointer { vDSP_vmul($0.baseAddress! + start, 1, invEnv, 1, &outL, 1, vDSP_Length(seg)) }
        olaR.withUnsafeBufferPointer { vDSP_vmul($0.baseAddress! + start, 1, invEnv, 1, &outR, 1, vDSP_Length(seg)) }
        return (outL, outR)
    }

    /// 1 / (sum of squared windows) over the samples iSTFT keeps (0 where that is ~0), the same for every chunk.
    private lazy var invEnv: [Float] = {
        let n = Self.nfft, hop = Self.hop, T = Self.frames, seg = Self.segment
        let allFrames = T + 4
        var env = [Float](repeating: 0, count: n + hop * (allFrames - 1))
        let w2 = vDSP.multiply(window, window)
        for j in 0..<allFrames {
            env.withUnsafeMutableBufferPointer { e in
                let p = e.baseAddress! + j * hop
                vDSP_vadd(p, 1, w2, 1, p, 1, vDSP_Length(n))
            }
        }
        let start = n / 2 + hop / 2 * 3
        return (0..<seg).map { i in env[start + i] > 1e-11 ? 1 / env[start + i] : 0 }
    }()

    // MARK: - Helpers

    static func reflectPad(_ x: [Float], left: Int, right: Int) -> [Float] {
        let n = x.count
        var out = [Float](repeating: 0, count: n + left + right)
        for i in 0..<left { out[i] = x[left - i] }
        for i in 0..<n { out[left + i] = x[i] }
        for i in 0..<right { out[left + n + i] = x[n - 2 - i] }
        return out
    }

    /// x = x * a + b, in place.
    static func affine(_ x: inout [Float], _ a: Float, _ b: Float) {
        guard !x.isEmpty else { return }
        var a = a, b = b
        let n = vDSP_Length(x.count)
        x.withUnsafeMutableBufferPointer { p in
            guard let base = p.baseAddress else { return }
            vDSP_vsmsa(base, 1, &a, &b, base, 1, n)
        }
    }

    static func std(_ x: [Float], mean: Float) -> Float {
        let ss = vDSP.sumOfSquares(vDSP.add(-mean, x))
        return (ss / Float(max(x.count - 1, 1))).squareRoot()
    }

    /// Hands `body` the array's values as dense row-major floats: straight from Core ML's buffer when it already
    /// is one (no 60 MB copy per chunk), else through `floats`.
    static func withFloats<R>(_ a: MLMultiArray, _ body: (UnsafePointer<Float>) throws -> R) rethrows -> R {
        if a.dataType == .float32 && isDense(a) {
            return try a.withUnsafeBytes { raw in
                guard let base = raw.baseAddress else {
                    var zero: Float = 0
                    return try withUnsafePointer(to: &zero, body)
                }
                return try body(base.assumingMemoryBound(to: Float.self))
            }
        }
        let copy = floats(a)
        return try copy.withUnsafeBufferPointer { buf in
            guard let base = buf.baseAddress else {
                var zero: Float = 0
                return try withUnsafePointer(to: &zero, body)
            }
            return try body(base)
        }
    }

    static func isDense(_ a: MLMultiArray) -> Bool {
        let shape = a.shape.map(\.intValue), strides = a.strides.map(\.intValue)
        var expect = 1
        for d in stride(from: shape.count - 1, through: 0, by: -1) {
            if shape[d] > 1 && strides[d] != expect { return false }
            expect *= shape[d]
        }
        return true
    }

    /// Copies an MLMultiArray (float32 or float16, any strides) into a dense row-major Float array.
    /// Uses SIMD vImageConvert_Planar16FtoPlanarF for both dense and row-strided float16 buffers (Metal/Core ML
    /// frequently pads row strides to 16/32 bytes; handling row strides avoids a scalar per-element loop).
    static func floats(_ a: MLMultiArray) -> [Float] {
        let shape = a.shape.map(\.intValue), strides = a.strides.map(\.intValue)
        let count = shape.reduce(1, *)
        guard count > 0 else { return [] }
        var out = [Float](repeating: 0, count: count)
        let dense = isDense(a)
        let rank = shape.count
        let lastContig = rank >= 1 && strides[rank - 1] == 1 && shape[rank - 1] > 0
        func index(_ flat: Int) -> Int {
            var rem = flat, off = 0
            for d in stride(from: rank - 1, through: 0, by: -1) {
                off += (rem % shape[d]) * strides[d]; rem /= shape[d]
            }
            return off
        }
        a.withUnsafeBytes { raw in
            guard let rawBase = raw.baseAddress else { return }
            switch a.dataType {
            case .float16:
                let p = rawBase.assumingMemoryBound(to: UInt16.self)
                if dense {
                    out.withUnsafeMutableBufferPointer { dst in
                        guard let dstBase = dst.baseAddress else { return }
                        var src = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: p), height: 1, width: vImagePixelCount(count), rowBytes: count * 2)
                        var d = vImage_Buffer(data: dstBase, height: 1, width: vImagePixelCount(count), rowBytes: count * 4)
                        vImageConvert_Planar16FtoPlanarF(&src, &d, 0)
                    }
                } else if lastContig && rank >= 2 {
                    let rowWidth = shape[rank - 1]
                    let nRows = count / rowWidth
                    // Check if all outer dims are dense wrt rowStride = strides[rank - 2] (single 2D vImage call!)
                    var uniform2D = shape[rank - 2] > 1
                    let rowStride = strides[rank - 2]
                    if uniform2D {
                        var expected = shape[rank - 2] * rowStride
                        for d in stride(from: rank - 3, through: 0, by: -1) {
                            if shape[d] > 1 && strides[d] != expected { uniform2D = false; break }
                            expected *= shape[d]
                        }
                    }
                    out.withUnsafeMutableBufferPointer { dst in
                        guard let dstBase = dst.baseAddress else { return }
                        if uniform2D {
                            var src = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: p),
                                                    height: vImagePixelCount(nRows), width: vImagePixelCount(rowWidth),
                                                    rowBytes: rowStride * 2)
                            var d = vImage_Buffer(data: dstBase,
                                                  height: vImagePixelCount(nRows), width: vImagePixelCount(rowWidth),
                                                  rowBytes: rowWidth * 4)
                            vImageConvert_Planar16FtoPlanarF(&src, &d, 0)
                        } else {
                            for r in 0..<nRows {
                                var rem = r, off = 0
                                for dim in stride(from: rank - 2, through: 0, by: -1) {
                                    off += (rem % shape[dim]) * strides[dim]; rem /= shape[dim]
                                }
                                var src = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: p + off),
                                                        height: 1, width: vImagePixelCount(rowWidth), rowBytes: rowWidth * 2)
                                var d = vImage_Buffer(data: dstBase + r * rowWidth,
                                                      height: 1, width: vImagePixelCount(rowWidth), rowBytes: rowWidth * 4)
                                vImageConvert_Planar16FtoPlanarF(&src, &d, 0)
                            }
                        }
                    }
                } else {
                    for i in 0..<count { out[i] = Float(Float16(bitPattern: p[index(i)])) }
                }
            default:
                let p = rawBase.assumingMemoryBound(to: Float.self)
                if dense {
                    out.withUnsafeMutableBufferPointer { dst in
                        guard let dstBase = dst.baseAddress else { return }
                        dstBase.update(from: p, count: count)
                    }
                } else if lastContig && rank >= 2 {
                    let rowWidth = shape[rank - 1]
                    let nRows = count / rowWidth
                    out.withUnsafeMutableBufferPointer { dst in
                        guard let dstBase = dst.baseAddress else { return }
                        for r in 0..<nRows {
                            var rem = r, off = 0
                            for dim in stride(from: rank - 2, through: 0, by: -1) {
                                off += (rem % shape[dim]) * strides[dim]; rem /= shape[dim]
                            }
                            (dstBase + r * rowWidth).update(from: p + off, count: rowWidth)
                        }
                    }
                } else {
                    for i in 0..<count { out[i] = p[index(i)] }
                }
            }
        }
        return out
    }
}
