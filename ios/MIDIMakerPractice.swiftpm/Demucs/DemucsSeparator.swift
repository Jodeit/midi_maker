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
    private let inv: vDSP.DiscreteFourierTransform<Float>

    public init(model: MLModel) throws {
        self.model = model
        let n = Self.nfft
        // torch.hann_window is periodic.
        window = (0..<n).map { 0.5 - 0.5 * cos(2 * Float.pi * Float($0) / Float(n)) }
        fwd = try vDSP.DiscreteFourierTransform(count: n, direction: .forward, transformType: .complexComplex, ofType: Float.self)
        inv = try vDSP.DiscreteFourierTransform(count: n, direction: .inverse, transformType: .complexComplex, ofType: Float.self)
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
    public func separate(left: [Float], right: [Float], keep: [Int],
                         progress: (Double) -> Void = { _ in }) throws -> (stems: [[[Float]]], timing: Timing) {
        try separate(left: left, right: right, groups: keep.map { [$0] }, progress: progress)
    }

    /// Like `separate(keep:)`, but each output is the sum of a group of sources (indices into `sources`),
    /// so a mix such as "everything but the piano" costs one buffer instead of five.
    public func separate(left: [Float], right: [Float], groups: [[Int]],
                         progress: (Double) -> Void = { _ in }) throws -> (stems: [[[Float]]], timing: Timing) {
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
        let scale = 1 / max(refStd, 1e-8)
        let wav = [left, right].map { ch -> [Float] in
            var out = ch
            Self.affine(&out, scale, -refMean * scale)
            return out
        }

        let seg = Self.segment
        let stride = Int(0.75 * Double(seg))
        let half = seg / 2
        let weight: [Float] = (0..<seg).map { i in
            Float(i < half ? i + 1 : seg - i) / Float(half)
        }
        var out = groups.map { _ in [[Float]](repeating: [Float](repeating: 0, count: length), count: 2) }
        var sumWeight = [Float](repeating: 0, count: length)

        let offsets = Array(Swift.stride(from: 0, to: length, by: stride))
        for (ci, offset) in offsets.enumerated() {
            try Task.checkCancellation()  // Cancel in Songs
            let chunkLen = min(seg, length - offset)
            // TensorChunk.padded: centre the chunk, take real context from neighbours, zeros past the ends.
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
            // each prediction hands back ~100 MB of autoreleased Core ML arrays: drain them every chunk, or a
            // 5-minute song piles up gigabytes and iPadOS kills the app
            let res = try autoreleasepool { try runChunk(chunk, keep: keep, timing: &timing) }
            // center_trim back to chunkLen, then weighted overlap-add.
            let trim = delta / 2
            for (g, group) in groups.enumerated() {
                for s in group {
                    for c in 0..<2 {
                        res[slot[s]!][c].withUnsafeBufferPointer { r in
                            out[g][c].withUnsafeMutableBufferPointer { o in
                                for i in 0..<chunkLen { o[offset + i] += weight[i] * r[trim + i] }
                            }
                        }
                    }
                }
            }
            for i in 0..<chunkLen { sumWeight[offset + i] += weight[i] }
            timing.chunks += 1
            progress(Double(ci + 1) / Double(offsets.count))
        }
        for k in out.indices {
            for c in 0..<2 {
                var y = vDSP.divide(out[k][c], sumWeight)
                Self.affine(&y, refStd, refMean)
                out[k][c] = y
            }
        }
        return (out, timing)
    }

    // MARK: - One 7.8 s chunk

    private func runChunk(_ chunk: [[Float]], keep: [Int], timing: inout Timing) throws -> [[[Float]]] {
        let seg = Self.segment, F = Self.bins, T = Self.frames
        var t0 = CFAbsoluteTimeGetCurrent()
        let spec = try MLMultiArray(shape: [1, 4, NSNumber(value: F), NSNumber(value: T)], dataType: .float32)
        let specPtr = spec.dataPointer.bindMemory(to: Float.self, capacity: 4 * F * T)
        for c in 0..<2 {
            stft(chunk[c], re: specPtr + (2 * c) * F * T, im: specPtr + (2 * c + 1) * F * T)
        }
        let wave = try MLMultiArray(shape: [1, 2, NSNumber(value: seg)], dataType: .float32)
        let wavePtr = wave.dataPointer.bindMemory(to: Float.self, capacity: 2 * seg)
        for c in 0..<2 {
            chunk[c].withUnsafeBufferPointer { (wavePtr + c * seg).update(from: $0.baseAddress!, count: seg) }
        }
        timing.dspSeconds += CFAbsoluteTimeGetCurrent() - t0

        t0 = CFAbsoluteTimeGetCurrent()
        let input = try MLDictionaryFeatureProvider(dictionary: [
            "spec": MLFeatureValue(multiArray: spec),
            "wave": MLFeatureValue(multiArray: wave),
        ])
        let result = try model.prediction(from: input)
        guard let freqOut = result.featureValue(for: "freq_out")?.multiArrayValue,
              let timeOut = result.featureValue(for: "time_out")?.multiArrayValue else {
            throw NSError(domain: "Demucs", code: 1, userInfo: [NSLocalizedDescriptionKey: "Model returned no output"])
        }
        timing.modelSeconds += CFAbsoluteTimeGetCurrent() - t0

        t0 = CFAbsoluteTimeGetCurrent()
        let freq = Self.floats(freqOut)   // [24, F, T]: source s, channel c -> rows s*4 + c*2 + (re, im)
        let time = Self.floats(timeOut)   // [12, seg]
        var stems: [[[Float]]] = []
        for s in keep {
            var chans: [[Float]] = []
            for c in 0..<2 {
                let base = (s * 4 + c * 2) * F * T
                var x = freq.withUnsafeBufferPointer { istft(re: $0.baseAddress! + base, im: $0.baseAddress! + base + F * T) }
                time.withUnsafeBufferPointer { tp in
                    x.withUnsafeMutableBufferPointer { xp in
                        vDSP_vadd(xp.baseAddress!, 1, tp.baseAddress! + (s * 2 + c) * seg, 1, xp.baseAddress!, 1, vDSP_Length(seg))
                    }
                }
                chans.append(x)
            }
            stems.append(chans)
        }
        timing.dspSeconds += CFAbsoluteTimeGetCurrent() - t0
        return stems
    }

    // MARK: - STFT, matching HTDemucs._spec (normalized, centred, reflect padding)

    private func stft(_ x: [Float], re: UnsafeMutablePointer<Float>, im: UnsafeMutablePointer<Float>) {
        let n = Self.nfft, hop = Self.hop, F = Self.bins, T = Self.frames
        let pad = hop / 2 * 3
        // demucs pad: (pad, pad + T*hop - len) reflect; then torch.stft centre pad n/2 reflect.
        let xp = Self.reflectPad(x, left: pad, right: pad + T * hop - x.count)
        let xc = Self.reflectPad(xp, left: n / 2, right: n / 2)
        let norm = 1 / Float(n).squareRoot()
        var inRe = [Float](repeating: 0, count: n), inIm = [Float](repeating: 0, count: n)
        var outRe = [Float](repeating: 0, count: n), outIm = [Float](repeating: 0, count: n)
        xc.withUnsafeBufferPointer { src in
            for t in 0..<T {
                let frameStart = (t + 2) * hop   // demucs keeps frames [2, 2 + T)
                vDSP_vmul(src.baseAddress! + frameStart, 1, window, 1, &inRe, 1, vDSP_Length(n))
                fwd.transform(inputReal: inRe, inputImaginary: inIm, outputReal: &outRe, outputImaginary: &outIm)
                for f in 0..<F {
                    re[f * T + t] = outRe[f] * norm
                    im[f * T + t] = outIm[f] * norm
                }
            }
        }
    }

    // MARK: - iSTFT, matching HTDemucs._ispec (+2 zero frames each side, torch.istft centre=True)

    private func istft(re: UnsafePointer<Float>, im: UnsafePointer<Float>) -> [Float] {
        let n = Self.nfft, hop = Self.hop, F = Self.bins, T = Self.frames, seg = Self.segment
        let allFrames = T + 4
        let olaLen = n + hop * (allFrames - 1)
        var ola = [Float](repeating: 0, count: olaLen)
        var env = [Float](repeating: 0, count: olaLen)
        let w2 = vDSP.multiply(window, window)
        for j in 0..<allFrames {
            env.withUnsafeMutableBufferPointer { e in
                let p = e.baseAddress! + j * hop
                vDSP_vadd(p, 1, w2, 1, p, 1, vDSP_Length(n))
            }
        }
        let norm = 1 / Float(n).squareRoot()   // irfft's 1/n times normalized's sqrt(n)
        var specRe = [Float](repeating: 0, count: n), specIm = [Float](repeating: 0, count: n)
        var outRe = [Float](repeating: 0, count: n), outIm = [Float](repeating: 0, count: n)
        var frame = [Float](repeating: 0, count: n)
        for t in 0..<T {
            // Hermitian spectrum; bin F (Nyquist) is the zero bin demucs appends.
            specRe[0] = re[t]; specIm[0] = 0
            specRe[F] = 0; specIm[F] = 0
            for f in 1..<F {
                let r = re[f * T + t], i = im[f * T + t]
                specRe[f] = r; specIm[f] = i
                specRe[n - f] = r; specIm[n - f] = -i
            }
            inv.transform(inputReal: specRe, inputImaginary: specIm, outputReal: &outRe, outputImaginary: &outIm)
            vDSP.multiply(outRe, window, result: &frame)
            ola.withUnsafeMutableBufferPointer { o in
                let p = o.baseAddress! + (t + 2) * hop
                var s = norm
                vDSP_vsma(frame, 1, &s, p, 1, p, 1, vDSP_Length(n))
            }
        }
        // torch.istft drops n/2, then demucs drops pad = hop/2*3.
        let start = n / 2 + hop / 2 * 3
        var out = [Float](repeating: 0, count: seg)
        for i in 0..<seg {
            let e = env[start + i]
            out[i] = e > 1e-11 ? ola[start + i] / e : 0
        }
        return out
    }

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
        var a = a, b = b
        let n = vDSP_Length(x.count)
        x.withUnsafeMutableBufferPointer { p in
            vDSP_vsmsa(p.baseAddress!, 1, &a, &b, p.baseAddress!, 1, n)
        }
    }

    static func std(_ x: [Float], mean: Float) -> Float {
        let ss = vDSP.sumOfSquares(vDSP.add(-mean, x))
        return (ss / Float(max(x.count - 1, 1))).squareRoot()
    }

    /// Copies an MLMultiArray (float32 or float16, any strides) into a dense row-major Float array.
    static func floats(_ a: MLMultiArray) -> [Float] {
        let shape = a.shape.map(\.intValue), strides = a.strides.map(\.intValue)
        let count = shape.reduce(1, *)
        var out = [Float](repeating: 0, count: count)
        var dense = true
        var expect = 1
        for d in stride(from: shape.count - 1, through: 0, by: -1) {
            if shape[d] > 1 && strides[d] != expect { dense = false }
            expect *= shape[d]
        }
        func index(_ flat: Int) -> Int {
            var rem = flat, off = 0
            for d in stride(from: shape.count - 1, through: 0, by: -1) {
                off += (rem % shape[d]) * strides[d]; rem /= shape[d]
            }
            return off
        }
        switch a.dataType {
        case .float16:
            let p = a.dataPointer.bindMemory(to: UInt16.self, capacity: count)
            if dense {
                out.withUnsafeMutableBufferPointer { dst in
                    var src = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: p), height: 1, width: vImagePixelCount(count), rowBytes: count * 2)
                    var d = vImage_Buffer(data: dst.baseAddress!, height: 1, width: vImagePixelCount(count), rowBytes: count * 4)
                    vImageConvert_Planar16FtoPlanarF(&src, &d, 0)
                }
            } else {
                for i in 0..<count { out[i] = Float(Float16(bitPattern: p[index(i)])) }
            }
        default:
            let p = a.dataPointer.bindMemory(to: Float.self, capacity: count)
            if dense {
                out.withUnsafeMutableBufferPointer { $0.baseAddress!.update(from: p, count: count) }
            } else {
                for i in 0..<count { out[i] = p[index(i)] }
            }
        }
        return out
    }
}
