import CoreML
import Foundation
import UIKit

/// Song file -> Demucs (each part, and the mix of bass + other + guitar + piano) -> Transkun -> hand split ->
/// two-hand MIDI, all on the device.
///
/// Options.together runs Demucs (GPU) and Transkun (CPU) at the same time, Transkun following Demucs through the
/// song (MixStream). It is off: on the iPad Air 4 that made both slower, not the whole faster.
enum Pipeline {
    struct Output {
        var song: Song
        var report: String
        var notes: [TranscribedNote] = []
    }

    /// What runs where. The speed test (Bench) can change it; songs use `standard`.
    struct Options {
        var demucs: SplitParts.Engine
        /// Transkun builds to try in order, until one finds notes.
        var transkun: [(model: String, units: MLComputeUnits)]
        /// Transkun alongside Demucs. Off: on the iPad Air 4 both networks ran ~2.5x slower side by side (they
        /// share the chip's memory), so the total was no better than one after the other (speed test, Dec 14).
        var together = false
        /// false: leave the made song in the work folder (the speed test).
        var saveToSongs = true

        static func standard(fast: Bool) -> Options {
            // Transkun fp16 on the GPU (fp32 on the GPU trips an MPSGraph assertion), fp32 on the CPU if that fails
            // or finds nothing.
            let gpuThenCPU: [(model: String, units: MLComputeUnits)] = [("Transkun_fp16", .cpuAndGPU), ("Transkun_fp32", .cpuOnly)]
            if fast {
                // fp16 on the Neural Engine came back with no notes on Tom's iPad Air 4 (A14): after that happens
                // once, this iPad skips it.
                let skip = UserDefaults.standard.bool(forKey: fp16EmptyKey)
                return Options(demucs: .fast, transkun: (skip ? [] : [("Transkun_fp16", .all)]) + gpuThenCPU)
            }
            // fp16 on the GPU for both: on the iPad Air 4 the Nocturne took 148 s instead of 212 s with fp32
            // (Demucs GPU, Transkun CPU), peak memory 1.7 GB instead of 2.2 GB, and 1409 of 1409 notes the same
            // (onsets within 7 ms, velocities within 3) plus one extra (speed test, Dec 14).
            return Options(demucs: .full, transkun: gpuThenCPU)
        }
    }
    static let fp16EmptyKey = "transkunFP16Empty"

    /// Makes the song in `workDir` (its audio is the file named input.*) and saves it in Songs as `title`.
    /// After the split into parts it saves a checkpoint (mix.f32 and the backing tracks), so a run that gets cut
    /// short (the app left the screen, or iPadOS stopped it) starts again at the notes, not from the top.
    static func run(workDir dir: URL, title: String, fast: Bool, options: Options? = nil,
                    update: @escaping (String, Double) -> Void) async -> Result<Output, Error> {
        let opt = options ?? .standard(fast: fast)
        let peak = PeakMemory()
        let sampler = Task.detached { while !Task.isCancelled { peak.sample(); try? await Task.sleep(nanoseconds: 200_000_000) } }
        defer { sampler.cancel() }
        let f = { (x: Double) in String(format: "%.1f", x) }
        do {
            let fm = FileManager.default
            let t0 = CFAbsoluteTimeGetCurrent()
            // the finished files are put together here, then moved into Songs in one go
            let staged = Song(midiURL: dir.appendingPathComponent("out.mid"))
            let mixURL = dir.appendingPathComponent("mix.f32")
            var lines: [String] = []
            let stream: MixStream
            let found: Transcribed

            if let saved = readMix(mixURL), ["vocals", "song"].allSatisfy({ fm.fileExists(atPath: staged.backingURL($0).path) }) {
                stream = MixStream(left: saved.0, right: saved.1)
                lines.append("Demucs: done before the app was closed (carried on from there)")
                let steps = Steps(together: false, update: update)
                steps.demucs(1)
                found = try transcribeAll(stream, opt, steps)
            } else {
                guard let file = try fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
                    .first(where: { $0.lastPathComponent.hasPrefix("input.") }) else {
                    throw NSError(domain: "Pipeline", code: 3, userInfo: [NSLocalizedDescriptionKey: "The song's file is gone. Pick it again."])
                }
                update("Reading the song", 0)
                var t = CFAbsoluteTimeGetCurrent()
                let (l, r) = try AudioIO.load(file)
                lines.append("Reading the song \(f(CFAbsoluteTimeGetCurrent() - t)) s")
                stream = MixStream(count: l.count)
                // the whole recording, for the player: encoded on the CPU while the GPU splits it
                let songM4A = Task.detached(priority: .utility) { [l, r] in
                    try AudioIO.writeM4A(staged.backingURL("song"), left: l, right: r)
                }
                let steps = Steps(together: opt.together, update: update)
                steps.demucs(0)
                t = CFAbsoluteTimeGetCurrent()
                let split: SplitParts.Result
                var demucsSec = 0.0
                if opt.together {
                    async let notes = transcribeAll(stream, opt, steps)
                    do {
                        split = try await SplitParts.run(left: consume l, right: consume r, into: staged, engine: opt.demucs,
                                                         mix: stream) { steps.demucs($0) }
                        demucsSec = CFAbsoluteTimeGetCurrent() - t
                        try await songM4A.value
                        try writeMix(mixURL, stream)
                    } catch {
                        stream.fail(error)   // Transkun stops waiting for the rest of the song
                        throw error
                    }
                    found = try await notes
                } else {
                    split = try await SplitParts.run(left: consume l, right: consume r, into: staged, engine: opt.demucs,
                                                     mix: stream) { steps.demucs($0) }
                    demucsSec = CFAbsoluteTimeGetCurrent() - t
                    try await songM4A.value
                    try writeMix(mixURL, stream)
                    found = try transcribeAll(stream, opt, steps)
                }
                let tm = split.timing
                lines.append("Demucs \(f(demucsSec)) s (network \(f(tm.modelSeconds)), STFT \(f(tm.dspSeconds)), \(tm.chunks) chunks, "
                             + "saving parts \(f(split.writeSeconds))) [\(opt.demucs.model), \(unitsName(opt.demucs.units))"
                             + (opt.demucs.lowPrecisionGPU ? ", low-precision GPU" : "") + "]")
            }
            let songSec = Double(stream.count) / 44_100
            let tk = found.timing
            lines.append("Transkun \(f(found.seconds)) s (front end \(f(tk.frontEnd)), network \(f(tk.model)), decode \(f(tk.decode)), "
                         + "\(tk.segments) segments) [\(found.model), \(unitsName(found.units))]"
                         + (opt.together ? ", alongside Demucs" : ""))
            try Task.checkCancellation()

            // 3. Hands + MIDI
            update("Splitting hands", 1)
            let notes = found.notes
            let (rh, lh) = Hands.split(notes.filter { $0.pitch > 0 })
            try MIDIFile.write(right: rh, left: lh).write(to: staged.midiURL)

            var song = staged
            if opt.saveToSongs {
                // into Songs (replacing a song of the same name)
                song = Song(midiURL: SongLibrary.url(for: title + ".mid"))
                for track in Song.tracks {
                    try? fm.removeItem(at: song.backingURL(track))
                    if fm.fileExists(atPath: staged.backingURL(track).path) { try fm.moveItem(at: staged.backingURL(track), to: song.backingURL(track)) }
                }
                try? fm.removeItem(at: song.midiURL)
                try fm.moveItem(at: staged.midiURL, to: song.midiURL)
            }

            let total = CFAbsoluteTimeGetCurrent() - t0
            let report = (["\(fast ? "Faster, rougher" : "Full quality") on \(UIDevice.current.model), iPadOS \(UIDevice.current.systemVersion)",
                           "Song \(f(songSec)) s -> \(rh.count) right + \(lh.count) left hand notes",
                           "Total \(f(total)) s (\(String(format: "%.2f", total / songSec))x song length)"]
                          + lines + ["Peak memory \(Int(peak.value)) MB"]).joined(separator: "\n")
            return .success(Output(song: song, report: report, notes: notes))
        } catch {
            return .failure(error)
        }
    }

    struct Transcribed {
        var notes: [TranscribedNote]
        var timing: Transkun.Timing
        var model: String
        var units: MLComputeUnits
        var seconds: Double
    }

    /// Runs Transkun over the mix as it arrives, trying each build in `opt.transkun` until one finds notes.
    private static func transcribeAll(_ mix: MixStream, _ opt: Options, _ steps: Steps) throws -> Transcribed {
        guard let aux = Bundle.main.url(forResource: "Transkun_aux", withExtension: "f32", subdirectory: "Models") else {
            throw NSError(domain: "Pipeline", code: 1, userInfo: [NSLocalizedDescriptionKey: "Transkun_aux.f32 isn't in this build."])
        }
        let t = CFAbsoluteTimeGetCurrent()
        for (i, engine) in opt.transkun.enumerated() {
            let last = i == opt.transkun.count - 1
            do {
                let model = try ModelStore.loadSync(engine.model, units: engine.units)
                let (notes, timing) = try Transkun(model: model, auxURL: aux).transcribe(
                    count: mix.count, left: mix.left, right: mix.right,
                    waitFor: { try mix.wait(for: $0) }, progress: { steps.transkun($0) })
                if !notes.isEmpty {
                    return Transcribed(notes: notes, timing: timing, model: engine.model, units: engine.units,
                                       seconds: CFAbsoluteTimeGetCurrent() - t)
                }
                if engine.model.hasSuffix("fp16") && engine.units == .all { UserDefaults.standard.set(true, forKey: fp16EmptyKey) }
            } catch {
                if error is CancellationError || last { throw error }
                // a build that fails here: try the next one
            }
        }
        throw NSError(domain: "Pipeline", code: 4, userInfo: [NSLocalizedDescriptionKey: "No notes were found in this song."])
    }

    /// One progress bar for both models. Together, Demucs sets the pace (Transkun follows it through the song).
    final class Steps: @unchecked Sendable {
        private let lock = NSLock()
        private var d = 0.0, t = 0.0
        private let together: Bool
        private let update: (String, Double) -> Void
        init(together: Bool, update: @escaping (String, Double) -> Void) { self.together = together; self.update = update }

        func demucs(_ p: Double) { lock.lock(); d = p; emit(transkun: false); lock.unlock() }
        func transkun(_ p: Double) { lock.lock(); t = p; emit(transkun: true); lock.unlock() }

        private func emit(transkun: Bool) {
            if together {
                // JobCenter.overall shows these two as they are
                let stage = d < 1 ? "Splitting the song into parts and writing down the notes" : "Finishing the notes"
                update(stage, min(0.85 * d + 0.13 * t, 0.98))
            } else if transkun {
                update("Writing down the notes", t)
            } else {
                update("Splitting the song into parts", d)
            }
        }
    }

    static func unitsName(_ u: MLComputeUnits) -> String {
        switch u {
        case .cpuOnly: return "CPU"
        case .cpuAndGPU: return "GPU"
        case .cpuAndNeuralEngine: return "Neural Engine"
        default: return "all units"
        }
    }

    /// The checkpoint: the mix Transkun hears, left then right, as raw floats.
    private static func writeMix(_ url: URL, _ mix: MixStream) throws {
        let tmp = url.appendingPathExtension("tmp")
        FileManager.default.createFile(atPath: tmp.path, contents: nil)
        let h = try FileHandle(forWritingTo: tmp)
        for p in [mix.left, mix.right] {
            try h.write(contentsOf: Data(bytesNoCopy: UnsafeMutableRawPointer(p), count: mix.count * 4, deallocator: .none))
        }
        try h.close()
        try? FileManager.default.removeItem(at: url)
        try FileManager.default.moveItem(at: tmp, to: url)
    }
    private static func readMix(_ url: URL) -> ([Float], [Float])? {
        guard let d = try? Data(contentsOf: url), d.count >= 8, d.count % 8 == 0 else { return nil }
        let all: [Float] = d.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        let n = all.count / 2
        return (Array(all[..<n]), Array(all[n...]))
    }
}

/// Compiles bundled .mlpackage models once and caches them in Application Support.
enum ModelStore {
    static func load(_ name: String, units: MLComputeUnits, lowPrecisionGPU: Bool = false) async throws -> MLModel {
        try loadSync(name, units: units, lowPrecisionGPU: lowPrecisionGPU)
    }

    static func loadSync(_ name: String, units: MLComputeUnits, lowPrecisionGPU: Bool = false) throws -> MLModel {
        let fm = FileManager.default
        let dir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        guard let pkg = Bundle.main.url(forResource: name, withExtension: "mlpackage", subdirectory: "Models") else {
            throw NSError(domain: "Models", code: 2, userInfo: [NSLocalizedDescriptionKey: "\(name).mlpackage isn't in this build."])
        }
        // key the cache on the weights' size so a rebuilt model gets recompiled
        let weights = pkg.appendingPathComponent("Data/com.apple.CoreML/weights/weight.bin")
        let size = (try? fm.attributesOfItem(atPath: weights.path)[.size] as? Int) ?? 0
        let compiled = dir.appendingPathComponent("\(name)-\(size).mlmodelc")
        // two models can be loaded at once now (Demucs and Transkun): one compile at a time
        lock.lock(); defer { lock.unlock() }
        if !fm.fileExists(atPath: compiled.path) {
            let tmp = try MLModel.compileModel(at: pkg)
            try? fm.removeItem(at: compiled)
            try fm.moveItem(at: tmp, to: compiled)
        }
        let config = MLModelConfiguration()
        config.computeUnits = units
        config.allowLowPrecisionAccumulationOnGPU = lowPrecisionGPU
        return try MLModel(contentsOf: compiled, configuration: config)
    }
    private static let lock = NSLock()
}
