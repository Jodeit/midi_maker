import Accelerate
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
        var mixL: [Float], mixR: [Float]   // bass + other + guitar + piano: what Transkun hears
        var timing: DemucsSeparator.Timing
        var parts: Bool                    // false: too long, saved vocals + band instead of each part
    }

    /// Separates the stereo audio and writes the tracks to `song`'s backing files.
    static func run(left: [Float], right: [Float], into song: Song, fast: Bool,
                    progress: @escaping (Double) -> Void) async throws -> Result {
        let model = try await ModelStore.load(fast ? "HTDemucs6s_fp16" : "HTDemucs6s_fp32", units: fast ? .all : .cpuAndGPU)
        let sep = try DemucsSeparator(model: model)
        // sources: drums 0, bass 1, other 2, vocals 3, guitar 4, piano 5
        if Double(left.count) / DemucsSeparator.sampleRate > maxSeconds {
            let (out, timing) = try sep.separate(left: left, right: right, groups: [[1, 2, 4, 5], [3], [0, 1, 2, 3, 4]], progress: progress)
            try AudioIO.writeM4A(song.backingURL("vocals"), left: out[1][0], right: out[1][1])
            try AudioIO.writeM4A(song.backingURL("band"), left: out[2][0], right: out[2][1])
            return Result(mixL: out[0][0], mixR: out[0][1], timing: timing, parts: false)
        }
        var (out, timing) = try sep.separate(left: left, right: right, keep: [0, 1, 2, 3, 4, 5], progress: progress)
        var mixL = out[1][0], mixR = out[1][1]
        for s in [2, 4, 5] { mixL = vDSP.add(mixL, out[s][0]); mixR = vDSP.add(mixR, out[s][1]) }
        for (s, name) in DemucsSeparator.sources.enumerated() {
            try AudioIO.writeM4A(song.backingURL(name), left: out[s][0], right: out[s][1])
            out[s] = [] // let it go before the next one
        }
        // a lighter "band" track isn't needed once each part is there
        try? FileManager.default.removeItem(at: song.backingURL("band"))
        return Result(mixL: mixL, mixR: mixR, timing: timing, parts: true)
    }

    /// True when the song can be split: it has the whole recording but not the separate parts.
    static func canSplit(_ song: Song) -> Bool {
        let fm = FileManager.default
        return fm.fileExists(atPath: song.backingURL("song").path) && !fm.fileExists(atPath: song.backingURL("drums").path)
    }

    /// Splits a saved song's whole recording into its parts (the notes stay as they are).
    static func split(_ song: Song, fast: Bool, progress: @escaping (Double) -> Void) async throws -> Bool {
        let (l, r) = try AudioIO.load(song.backingURL("song"))
        return try await run(left: l, right: r, into: song, fast: fast, progress: progress).parts
    }
}
