import Accelerate
import AVFoundation
import CoreML
import Foundation

/// Which note-writer a song gets.
enum NoteStyle: String, Codable {
    /// Guitar when the guitar carries the song, piano otherwise.
    case auto
    case guitar, piano

    /// Does the guitar carry the song? `energy`: mean square level of each separated part. Fingerpicked and strummed
    /// songs only: Transkun knows pianos and leaves out most strums, while the guitar model writes far too much for a
    /// full band. Blackbird and Lost In The Light are guitar songs by this rule; Nice To Each Other (guitar in front,
    /// but over a louder bass), Man In The Mirror and I'm Not The Only One are not.
    static func guitarLeads(_ energy: [String: Double]) -> Bool {
        let g = energy["guitar"] ?? 0, rest = (energy["piano"] ?? 0) + (energy["other"] ?? 0)
        return g > 1e-6 && g >= 0.6 * (g + rest) && g > (energy["bass"] ?? 0)
    }
}

/// On-device guitar transcription: the "guitar-fl" model of Riley, Edwards and Dixon (MIT), a high-resolution CRNN
/// trained on guitar recordings. Core ML holds the network; this file does the log-mel front end (16 kHz, 10 ms frames),
/// stitches 10 s windows together and turns the onset / offset / frame curves into notes (a port of
/// piano_transcription_inference's RegressionPostProcessor).
final class GuitarTranscriber {
    static let fs = 16_000.0, hop = 160, win = 2048, nBins = 1025, nMels = 229, nKeys = 88
    static let window = 160_000, step = 80_000            // samples: 10 s windows, every 5 s
    static let frames = 1001                              // per window
    static let onsetThreshold: Float = 0.4, offsetThreshold: Float = 0.3, frameThreshold: Float = 0.1

    private let model: MLModel
    private let hann: [Float], mel: [Float]               // [2048], [1025, 229]
    private let dft: vDSP.DiscreteFourierTransform<Float>

    init(model: MLModel, auxURL: URL) throws {
        self.model = model
        let all = try Data(contentsOf: auxURL).withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        guard all.count == Self.win + Self.nBins * Self.nMels else {
            throw NSError(domain: "Guitar", code: 1, userInfo: [NSLocalizedDescriptionKey: "Guitar_aux.f32 has the wrong size"])
        }
        hann = Array(all[..<Self.win]); mel = Array(all[Self.win...])
        dft = try vDSP.DiscreteFourierTransform(count: Self.win, direction: .forward, transformType: .complexComplex, ofType: Float.self)
    }

    func transcribe(count: Int, left: UnsafePointer<Float>, right: UnsafePointer<Float>,
                    progress: (Double) -> Void = { _ in }) throws -> [TranscribedNote] {
        let x = try Self.mono16k(count: count, left: left, right: right)
        guard !x.isEmpty else { return [] }
        let total = x.count / Self.hop + 1, K = Self.nKeys
        let windows = (x.count + Self.step - 1) / Self.step
        // [frame, key] for the whole song
        var curves = [[Float]](repeating: [Float](repeating: 0, count: total * K), count: 4)
        let names = ["onset", "offset", "frame", "velocity"]
        for w in 0..<windows {
            try Task.checkCancellation()
            try autoreleasepool {
                let input = try frontEnd(x, from: w * Self.step)
                let out = try model.prediction(from: MLDictionaryFeatureProvider(dictionary: ["logmel": MLFeatureValue(multiArray: input)]))
                // each window's middle; the first also keeps its start and the last its end
                let lo = w == 0 ? 0 : 250, hi = w == windows - 1 ? 1000 : 750
                let at = w * 500 + lo, n = min(hi - lo, total - at)
                guard n > 0 else { return }
                for (c, name) in names.enumerated() {
                    guard let a = out.featureValue(for: name)?.multiArrayValue else {
                        throw NSError(domain: "Guitar", code: 2, userInfo: [NSLocalizedDescriptionKey: "Model output \(name) missing"])
                    }
                    DemucsSeparator.withFloats(a) { p in
                        curves[c].withUnsafeMutableBufferPointer { $0.baseAddress!.advanced(by: at * K).update(from: p + lo * K, count: n * K) }
                    }
                }
            }
            progress(Double(w + 1) / Double(windows))
        }
        return Self.notes(onset: curves[0], offset: curves[1], frame: curves[2], velocity: curves[3], frames: total)
    }

    // MARK: - Front end

    static func mono16k(count: Int, left: UnsafePointer<Float>, right: UnsafePointer<Float>) throws -> [Float] {
        guard count > 0 else { return [] }
        let from = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 44_100, channels: 1, interleaved: false)!
        let to = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: fs, channels: 1, interleaved: false)!
        let chunk = 1 << 16
        guard let conv = AVAudioConverter(from: from, to: to),
              let inBuf = AVAudioPCMBuffer(pcmFormat: from, frameCapacity: AVAudioFrameCount(chunk)),
              let outBuf = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: AVAudioFrameCount(chunk)) else {
            throw NSError(domain: "Guitar", code: 3, userInfo: [NSLocalizedDescriptionKey: "Can't resample this song"])
        }
        conv.sampleRateConverterQuality = AVAudioQuality.max.rawValue
        var x: [Float] = []
        x.reserveCapacity(Int(Double(count) * fs / 44_100) + 1)
        var pos = 0
        while true {
            outBuf.frameLength = 0
            var err: NSError?
            let status = conv.convert(to: outBuf, error: &err) { _, st in
                let n = min(chunk, count - pos)
                if n <= 0 { st.pointee = .endOfStream; return nil }
                var half: Float = 0.5
                vDSP_vasm(left + pos, 1, right + pos, 1, &half, inBuf.floatChannelData![0], 1, vDSP_Length(n))
                inBuf.frameLength = AVAudioFrameCount(n)
                pos += n
                st.pointee = .haveData
                return inBuf
            }
            if let err { throw err }
            x.append(contentsOf: UnsafeBufferPointer(start: outBuf.floatChannelData![0], count: Int(outBuf.frameLength)))
            if status == .endOfStream || status == .error || (outBuf.frameLength == 0 && pos >= count) { break }
        }
        return x
    }

    /// 10 log10 of the mel power spectrum of the 10 s from sample `from` (zeros past the end), as [1, 1, 1001, 229].
    private func frontEnd(_ x: [Float], from: Int) throws -> MLMultiArray {
        let half = Self.win / 2, W = Self.window
        // torch's centred STFT: half a window of mirrored samples on each side
        var padded = [Float](repeating: 0, count: W + Self.win)
        let n = min(W, x.count - from)
        for i in 0..<n { padded[half + i] = x[from + i] }
        for i in 1...half {
            padded[half - i] = padded[half + i]
            padded[half + W - 1 + i] = padded[half + W - 1 - i]
        }
        var power = [Float](repeating: 0, count: Self.frames * Self.nBins)
        let zeros = [Float](repeating: 0, count: Self.win)
        var re = zeros, im = zeros, framed = zeros
        for f in 0..<Self.frames {
            padded.withUnsafeBufferPointer { p in
                vDSP_vmul(p.baseAddress! + f * Self.hop, 1, hann, 1, &framed, 1, vDSP_Length(Self.win))
            }
            dft.transform(inputReal: framed, inputImaginary: zeros, outputReal: &re, outputImaginary: &im)
            power.withUnsafeMutableBufferPointer { d in
                let row = d.baseAddress! + f * Self.nBins
                vDSP_vsq(re, 1, row, 1, vDSP_Length(Self.nBins))
                vDSP_vma(im, 1, im, 1, row, 1, row, 1, vDSP_Length(Self.nBins))
            }
        }
        let out = try MLMultiArray(shape: [1, 1, NSNumber(value: Self.frames), NSNumber(value: Self.nMels)], dataType: .float32)
        let dst = out.dataPointer.bindMemory(to: Float.self, capacity: out.count)
        cblas_sgemm(CblasRowMajor, CblasNoTrans, CblasNoTrans, Int32(Self.frames), Int32(Self.nMels), Int32(Self.nBins), 1,
                    power, Int32(Self.nBins), mel, Int32(Self.nMels), 0, dst, Int32(Self.nMels))
        for i in 0..<out.count { dst[i] = 10 * log10f(max(dst[i], 1e-10)) }
        return out
    }

    // MARK: - Curves to notes

    static func notes(onset: [Float], offset: [Float], frame: [Float], velocity: [Float], frames T: Int) -> [TranscribedNote] {
        /// A peak above `threshold` that falls away on both sides for `reach` frames: how far between frames it sits.
        func peak(_ a: [Float], _ k: Int, _ i: Int, _ threshold: Float, _ reach: Int) -> Float? {
            guard i >= reach, i < T - reach, a[i * nKeys + k] > threshold else { return nil }
            func v(_ j: Int) -> Float { a[j * nKeys + k] }
            for j in 0..<reach where v(i - j) < v(i - j - 1) || v(i + j) < v(i + j + 1) { return nil }
            let before = v(i - 1), after = v(i + 1), low = before > after ? after : before
            return v(i) > low ? (after - before) / (v(i) - low) / 2 : 0
        }
        var out: [TranscribedNote] = []
        for k in 0..<nKeys {
            var start: (i: Int, shift: Float)?
            var gone: Int?, off: (i: Int, shift: Float)?
            func end(_ i: Int, _ shift: Float) {
                guard let s = start else { return }
                let a = Double(Float(s.i) + s.shift) / 100, b = Double(Float(i) + shift) / 100
                if b > a {
                    out.append(TranscribedNote(start: max(0, a), end: b, pitch: k + 21,
                                               velocity: max(1, min(127, Int(velocity[s.i * nKeys + k] * 128)))))
                }
                start = nil; gone = nil; off = nil
            }
            for i in 0..<T {
                if let shift = peak(onset, k, i, onsetThreshold, 2) {
                    end(i - 1, 0)  // struck again while it still rang
                    start = (i, shift)
                    continue
                }
                guard let s = start else { continue }
                let offPeak = peak(offset, k, i, offsetThreshold, 4)
                if frame[i * nKeys + k] <= frameThreshold { gone = i }
                if off == nil, let offPeak { off = (i, offPeak) }
                if let g = gone {
                    if let o = off, o.i - s.i > g - o.i { end(o.i, o.shift) } else { end(g, offPeak ?? 0) }
                } else if i - s.i >= 600 || i == T - 1 {
                    end(i, offPeak ?? 0)
                }
            }
        }
        return out.sorted { ($0.start, $0.pitch) < ($1.start, $1.pitch) }
    }
}
