import Accelerate
import CoreML
import Foundation

/// Splits a recording into the player's mixer tracks with Demucs on this iPad, and saves them next to a song:
/// vocals, drums, bass, other, guitar and piano (each its own m4a, like songs made on the Mac).
/// Used by Make MIDI (Pipeline) and by the player's "Split into instruments" for songs that only have the
/// whole recording.
enum SplitParts {
    /// Longer than this, a song keeps the lighter split (vocals + band) so the separation fits in memory:
    /// each separate track of a 10-minute song is about 200 MB while Demucs runs.
    static let maxSeconds = 8.0 * 60

    struct Result {
        var timing: DemucsSeparator.Timing
        var parts: Bool                    // false: too long, saved vocals + band instead of each part
        var writeSeconds = 0.0             // saving the tracks as m4a (streamed during Demucs)
        var partLevels: [String: Double] = [:]
    }

    /// Which Core ML build of htdemucs_6s, and where it runs.
    struct Engine {
        var model = "HTDemucs6s_fp32"   // the default is fp32 on the GPU; songs use `full`
        var units: MLComputeUnits = .cpuAndGPU
        /// Core ML's allowLowPrecisionAccumulationOnGPU (fp16 sums on the GPU).
        var lowPrecisionGPU = false
        /// Overlap fraction between 7.8 s Demucs chunks (0.25 = 25% overlap, 0.10 = 10% overlap).
        var overlap = 0.25
        /// fp16 on the GPU: about 1.5x faster than fp32 on the iPad Air 4, and the notes made from it match.
        static let full = Engine(model: "HTDemucs6s_fp16", units: .cpuAndGPU)
        static let fp32 = Engine()
        /// fp16 on the Neural Engine (2.5x slower than `full` on the iPad Air 4; kept for the Demucs test screen)
        static let ane = Engine(model: "HTDemucs6s_fp16", units: .all)
    }

    /// Separates the stereo audio and writes the tracks to `song`'s backing files. With `mix`, the mix Transkun
    /// hears (bass + other + guitar + piano) goes into it as each stretch of the song is finished.
    /// Streams finalized chunks directly into the AAC writers while Demucs runs (overlapping CPU encoding with
    /// GPU inference) and accumulates per-part RMS energy so Pipeline doesn't have to re-decode M4As from disk.
    static func run(left: consuming [Float], right: consuming [Float], into song: Song, engine: Engine,
                    mix: MixStream? = nil, progress: @escaping (Double) -> Void) async throws -> Result {
        let model = try await ModelStore.load(engine.model, units: engine.units, lowPrecisionGPU: engine.lowPrecisionGPU)
        let sep = try DemucsSeparator(model: model)
        // sources: drums 0, bass 1, other 2, vocals 3, guitar 4, piano 5
        let sampleCount = left.count
        let long = Double(sampleCount) / DemucsSeparator.sampleRate > maxSeconds
        let groups = long ? [[1, 2, 4, 5], [3], [0, 1, 2, 3, 4]] : [[0], [1], [2], [3], [4], [5]]
        let mixOf = long ? [0] : [1, 2, 4, 5]
        let names = long ? ["", "vocals", "band"] : DemucsSeparator.sources

        // Open streaming M4A writers upfront; delete partial files on failure/cancellation.
        var writers: [(groupIdx: Int, url: URL, writer: AudioIO.M4AStreamWriter)] = []
        var completed = false
        defer {
            let urls = writers.map(\.url)
            writers.removeAll()  // closes AVAudioFile handles
            if !completed {
                for u in urls { try? FileManager.default.removeItem(at: u) }
            }
        }
        var openedURLs: [URL] = []
        do {
            for (g, name) in names.enumerated() where !name.isEmpty {
                let url = song.backingURL(name)
                openedURLs.append(url)
                writers.append((g, url, try AudioIO.M4AStreamWriter(url: url)))
            }
        } catch {
            for u in openedURLs { try? FileManager.default.removeItem(at: u) }
            throw error
        }

        var sumSq = [Double](repeating: 0, count: names.count)
        var writeSeconds = 0.0
        let (_, timing) = try sep.separate(left: consume left, right: consume right, groups: groups,
                                           overlap: engine.overlap, progress: progress) { range, out in
            let n = vDSP_Length(range.count)
            if let mix {
                for (c, dst) in [mix.left, mix.right].enumerated() {
                    let d = dst + range.lowerBound
                    out[mixOf[0]][c].withUnsafeBufferPointer { (d).update(from: $0.baseAddress! + range.lowerBound, count: range.count) }
                    for g in mixOf.dropFirst() {
                        out[g][c].withUnsafeBufferPointer { vDSP_vadd(d, 1, $0.baseAddress! + range.lowerBound, 1, d, 1, n) }
                    }
                }
                mix.publish(upTo: range.upperBound)
            }
            if !long {
                for g in names.indices {
                    var sL: Float = 0, sR: Float = 0
                    out[g][0].withUnsafeBufferPointer { vDSP_svesq($0.baseAddress! + range.lowerBound, 1, &sL, n) }
                    out[g][1].withUnsafeBufferPointer { vDSP_svesq($0.baseAddress! + range.lowerBound, 1, &sR, n) }
                    sumSq[g] += Double(sL) + Double(sR)
                }
            }
            let tw = CFAbsoluteTimeGetCurrent()
            let errLock = NSLock()
            var writeErr: Error?
            DispatchQueue.concurrentPerform(iterations: writers.count) { wi in
                let item = writers[wi]
                do {
                    try out[item.groupIdx][0].withUnsafeBufferPointer { lb in
                        try out[item.groupIdx][1].withUnsafeBufferPointer { rb in
                            try item.writer.append(left: lb.baseAddress! + range.lowerBound,
                                                   right: rb.baseAddress! + range.lowerBound,
                                                   count: range.count)
                        }
                    }
                } catch {
                    errLock.lock()
                    if writeErr == nil { writeErr = error }
                    errLock.unlock()
                }
            }
            writeSeconds += CFAbsoluteTimeGetCurrent() - tw
            if let writeErr { throw writeErr }
        }
        // Close writers cleanly so M4A headers/atoms are flushed before returning.
        writers.removeAll()
        completed = true
        if !long {
            // a lighter "band" track isn't needed once each part is there
            try? FileManager.default.removeItem(at: song.backingURL("band"))
        }
        var partLevels: [String: Double] = [:]
        if !long && sampleCount > 0 {
            let denom = Double(sampleCount) * 2.0
            for (g, name) in names.enumerated() where !name.isEmpty {
                partLevels[name] = sumSq[g] / denom
            }
        }
        return Result(timing: timing, parts: !long, writeSeconds: writeSeconds, partLevels: partLevels)
    }

    /// True when the song can be split: it has the whole recording but not the separate parts.
    static func canSplit(_ song: Song) -> Bool {
        let fm = FileManager.default
        return fm.fileExists(atPath: song.backingURL("song").path) && !fm.fileExists(atPath: song.backingURL("drums").path)
    }

    /// Splits a saved song's whole recording into its parts (the notes stay as they are).
    static func split(_ song: Song, fast: Bool, progress: @escaping (Double) -> Void) async throws -> Bool {
        let (l, r) = try AudioIO.load(song.backingURL("song"))
        return try await run(left: l, right: r, into: song, engine: .full, progress: progress).parts
    }
}
