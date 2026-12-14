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
        var writeSeconds = 0.0             // saving the tracks as m4a
    }

    /// Which Core ML build of htdemucs_6s, and where it runs.
    struct Engine {
        var model = "HTDemucs6s_fp32"   // the default is fp32 on the GPU; songs use `full`
        var units: MLComputeUnits = .cpuAndGPU
        /// Core ML's allowLowPrecisionAccumulationOnGPU (fp16 sums on the GPU).
        var lowPrecisionGPU = false
        /// fp16 on the GPU: about 1.5x faster than fp32 on the iPad Air 4, and the notes made from it match.
        static let full = Engine(model: "HTDemucs6s_fp16", units: .cpuAndGPU)
        static let fp32 = Engine()
        /// fp16 on the Neural Engine (2.5x slower than `full` on the iPad Air 4; kept for the Demucs test screen)
        static let ane = Engine(model: "HTDemucs6s_fp16", units: .all)
    }

    /// Separates the stereo audio and writes the tracks to `song`'s backing files. With `mix`, the mix Transkun
    /// hears (bass + other + guitar + piano) goes into it as each stretch of the song is finished.
    static func run(left: consuming [Float], right: consuming [Float], into song: Song, engine: Engine,
                    mix: MixStream? = nil, progress: @escaping (Double) -> Void) async throws -> Result {
        let model = try await ModelStore.load(engine.model, units: engine.units, lowPrecisionGPU: engine.lowPrecisionGPU)
        let sep = try DemucsSeparator(model: model)
        // sources: drums 0, bass 1, other 2, vocals 3, guitar 4, piano 5
        let long = Double(left.count) / DemucsSeparator.sampleRate > maxSeconds
        let groups = long ? [[1, 2, 4, 5], [3], [0, 1, 2, 3, 4]] : [[0], [1], [2], [3], [4], [5]]
        let mixOf = long ? [0] : [1, 2, 4, 5]
        var (out, timing) = try sep.separate(left: consume left, right: consume right, groups: groups, progress: progress) { range, out in
            guard let mix else { return }
            for (c, dst) in [mix.left, mix.right].enumerated() {
                let d = dst + range.lowerBound, n = vDSP_Length(range.count)
                out[mixOf[0]][c].withUnsafeBufferPointer { (d).update(from: $0.baseAddress! + range.lowerBound, count: range.count) }
                for g in mixOf.dropFirst() {
                    out[g][c].withUnsafeBufferPointer { vDSP_vadd(d, 1, $0.baseAddress! + range.lowerBound, 1, d, 1, n) }
                }
            }
            mix.publish(upTo: range.upperBound)
        }
        let t = CFAbsoluteTimeGetCurrent()
        let names = long ? ["", "vocals", "band"] : DemucsSeparator.sources
        // the parts are encoded side by side (AAC is CPU work; Demucs is done with the GPU by now)
        try await withThrowingTaskGroup(of: Void.self) { group in
            for (g, name) in names.enumerated() where !name.isEmpty {
                let track = out[g]
                out[g] = []  // only the encoder holds it now, and lets it go when done
                group.addTask { try AudioIO.writeM4A(song.backingURL(name), left: track[0], right: track[1]) }
            }
            try await group.waitForAll()
        }
        if !long {
            // a lighter "band" track isn't needed once each part is there
            try? FileManager.default.removeItem(at: song.backingURL("band"))
        }
        return Result(timing: timing, parts: !long, writeSeconds: CFAbsoluteTimeGetCurrent() - t)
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
