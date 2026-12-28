import Accelerate
import CoreML
import Foundation
import UIKit

/// Song file -> Demucs (each part, and the mix of bass + other + guitar + piano) -> Transkun, or the guitar model when
/// the guitar carries the song (NoteStyle) -> hand split ->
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
        /// Who writes the notes down: Transkun (piano), or the guitar model when the guitar carries the song.
        var style = NoteStyle.auto
        /// Step between 16 s Transkun windows (8.0 = 50% overlap, 12.0 = 25% overlap).
        var transkunStep = Transkun.stepSeconds

        /// `fast` (the old "Faster, rougher" switch, now gone from the app) gets the same: with fp16 on the GPU
        /// for both models full quality became the fastest. Demucs on the Neural Engine took 2.5x as long.
        static func standard(fast: Bool = false) -> Options {
            // fp16 on the GPU for both: on the iPad Air 4 the Nocturne took 132 s instead of 212 s with fp32
            // (Demucs GPU, Transkun CPU), and Scandal Of Grace 124 s instead of 176 s; peak memory ~1.6 GB instead
            // of ~2.1 GB; notes: Nocturne 1409 of 1409 the same plus one, Scandal 99% within 50 ms (speed test,
            // Dec 14). Transkun falls back to fp32 on the CPU (fp32 on the GPU trips an MPSGraph assertion) if fp16
            // fails or finds nothing.
            // iOS 26 and later go straight to the CPU: on Tom's iPhone 16 Pro (iOS 27.3) Metal aborts the whole app
            // while it prepares Transkun_fp16 for the GPU (MPSGraph applyOptimizationPasses, Dec 27), and an abort
            // can't be caught, so the fallback never got its turn. Demucs is fine on that GPU.
            if #available(iOS 26.0, *) {
                return Options(demucs: .full, transkun: [("Transkun_fp32", .cpuOnly)])
            }
            return Options(demucs: .full, transkun: [("Transkun_fp16", .cpuAndGPU), ("Transkun_fp32", .cpuOnly)])
        }
    }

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

            if ["vocals", "song"].allSatisfy({ fm.fileExists(atPath: staged.backingURL($0).path) }), let saved = readMix(mixURL) {
                stream = saved
                lines.append("Demucs: done before the app was closed (carried on from there)")
                let steps = Steps(together: false, update: update)
                steps.demucs(1)
                found = try writeNotes(stream, opt, parts: staged, progress: steps.transkun)
            } else {
                guard let file = try fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
                    .first(where: { $0.lastPathComponent.hasPrefix("input.") }) else {
                    throw NSError(domain: "Pipeline", code: 3, userInfo: [NSLocalizedDescriptionKey: "The song's file is gone. Pick it again."])
                }
                update("Reading the song", 0)
                var t = CFAbsoluteTimeGetCurrent()
                let (l, r) = try AudioIO.load(file)
                lines.append("Reading the song \(f(CFAbsoluteTimeGetCurrent() - t)) s")
                // Encode song.m4a before Demucs so l and r aren't retained alongside the neural network.
                try AudioIO.writeM4A(staged.backingURL("song"), left: l, right: r)
                stream = MixStream(count: l.count)
                let steps = Steps(together: opt.together, update: update)
                steps.demucs(0)
                t = CFAbsoluteTimeGetCurrent()
                let split: SplitParts.Result
                var demucsSec = 0.0
                if opt.together {
                    async let notes = transcribeAll(stream, opt, progress: steps.transkun)
                    do {
                        split = try await SplitParts.run(left: consume l, right: consume r, into: staged, engine: opt.demucs,
                                                         mix: stream) { steps.demucs($0) }
                        demucsSec = CFAbsoluteTimeGetCurrent() - t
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
                    // Write mix.f32 checkpoint asynchronously while Transkun loads its model and runs (both only read stream).
                    let mixCheckpoint = Task.detached(priority: .utility) { try? writeMix(mixURL, stream) }
                    found = try writeNotes(stream, opt, parts: staged, precomputedLevels: split.partLevels, progress: steps.transkun)
                    _ = await mixCheckpoint.value
                }
                let tm = split.timing
                lines.append("Demucs \(f(demucsSec)) s (network \(f(tm.modelSeconds)), STFT \(f(tm.dspSeconds)), \(tm.chunks) chunks, "
                             + "saving parts \(f(split.writeSeconds))) [\(opt.demucs.model), \(unitsName(opt.demucs.units))"
                             + (opt.demucs.lowPrecisionGPU ? ", low-precision GPU" : "") + "]")
            }
            let songSec = Double(stream.count) / 44_100
            lines.append(found.line + (opt.together ? ", alongside Demucs" : ""))
            try Task.checkCancellation()

            // 3. Hands + MIDI
            update("Splitting hands", 1)
            let notes = Transkun.cleanGhostNotes(found.notes)
            let (rh, lh) = Hands.split(notes.filter { $0.pitch > 0 })
            try MIDIFile.write(right: rh, left: lh).write(to: staged.midiURL)

            var song = staged
            if opt.saveToSongs {
                try Task.checkCancellation()
                // into Songs (replacing a song of the same name safely without deleting before replacement succeeds)
                song = Song(midiURL: SongLibrary.url(for: title + ".mid"))
                let commitFile: (URL, URL) throws -> Void = { src, dst in
                    if fm.fileExists(atPath: dst.path) {
                        _ = try fm.replaceItemAt(dst, withItemAt: src)
                    } else {
                        try fm.moveItem(at: src, to: dst)
                    }
                }
                var replacedTracks = Set<String>()
                for track in Song.tracks where fm.fileExists(atPath: staged.backingURL(track).path) {
                    try commitFile(staged.backingURL(track), song.backingURL(track))
                    replacedTracks.insert(track)
                }
                try commitFile(staged.midiURL, song.midiURL)
                for track in Song.tracks where !replacedTracks.contains(track) {
                    try? fm.removeItem(at: song.backingURL(track))
                }
                CloudSync.shared.clearDeleted(song.title)
            }

            let total = CFAbsoluteTimeGetCurrent() - t0
            let ratio = songSec > 0 ? String(format: "%.2f", total / songSec) : "0.00"
            let (model, osVersion) = await MainActor.run { (UIDevice.current.model, UIDevice.current.systemVersion) }
            let report = (["\(opt.demucs.model == "HTDemucs6s_fp32" ? "fp32" : "fp16 GPU") on \(model), iPadOS \(osVersion)",
                           "Song \(f(songSec)) s -> \(rh.count) right + \(lh.count) left hand notes",
                           "Total \(f(total)) s (\(ratio)x song length)"]
                          + lines + ["Peak memory \(Int(peak.value)) MB"]).joined(separator: "\n")
            return .success(Output(song: song, report: report, notes: notes))
        } catch {
            return .failure(error)
        }
    }

    struct Transcribed {
        var notes: [TranscribedNote]
        var timing: Transkun.Timing?          // Transkun only
        var model: String
        var units: MLComputeUnits
        var seconds: Double

        /// For the timing report.
        var line: String {
            let f = { (x: Double) in String(format: "%.1f", x) }
            let where_ = "[\(model), \(Pipeline.unitsName(units))]"
            guard let timing else { return "Guitar notes \(f(seconds)) s \(where_)" }
            return "Transkun \(f(seconds)) s (front end \(f(timing.frontEnd)), network \(f(timing.model)), decode \(f(timing.decode)), "
                + "\(timing.segments) segments) \(where_)"
        }
    }

    /// Writes a saved song's notes down again from its separated parts, and replaces its MIDI file. The recording,
    /// the parts and the tab stay as they are. Needs the parts (SplitParts makes them for shorter songs).
    static func rewrite(_ song: Song, style: NoteStyle, workDir dir: URL,
                        update: @escaping (String, Double) -> Void) async -> Result<Output, Error> {
        do {
            let t0 = CFAbsoluteTimeGetCurrent()
            let stage = "Writing the notes again"
            update(stage, 0)
            guard canRewrite(song) else {
                throw NSError(domain: "Pipeline", code: 5, userInfo: [NSLocalizedDescriptionKey: "This song's separate parts are gone, so its notes can't be written again."])
            }
            let mix = try mixOfParts(song)
            var opt = Options.standard()
            opt.style = style
            let found = try writeNotes(mix, opt, parts: song) { update(stage, $0) }
            try Task.checkCancellation()
            let cleaned = Transkun.cleanGhostNotes(found.notes)
            let (rh, lh) = Hands.split(cleaned.filter { $0.pitch > 0 })
            let new = dir.appendingPathComponent("out.mid")
            try MIDIFile.write(right: rh, left: lh).write(to: new)
            _ = try FileManager.default.replaceItemAt(song.midiURL, withItemAt: new)
            // a new file for Songs' order and for iCloud
            try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: song.midiURL.path)
            let report = ["Notes written again: \(rh.count) right + \(lh.count) left hand notes",
                          String(format: "Total %.1f s", CFAbsoluteTimeGetCurrent() - t0), found.line].joined(separator: "\n")
            return .success(Output(song: song, report: report, notes: found.notes))
        } catch {
            return .failure(error)
        }
    }

    private static let mixParts = ["bass", "other", "guitar", "piano"]
    static func canRewrite(_ song: Song) -> Bool {
        mixParts.allSatisfy { FileManager.default.fileExists(atPath: song.backingURL($0).path) }
    }

    /// The mix the note-writers hear, put back together from the saved parts.
    private static func mixOfParts(_ song: Song) throws -> MixStream {
        var mix: MixStream?
        for part in mixParts {
            try Task.checkCancellation()
            let (l, r) = try AudioIO.load(song.backingURL(part))
            let m = mix ?? MixStream(count: l.count)
            mix = m
            let n = vDSP_Length(min(m.count, l.count, r.count))
            vDSP_vadd(m.left, 1, l, 1, m.left, 1, n)
            vDSP_vadd(m.right, 1, r, 1, m.right, 1, n)
        }
        guard let mix, mix.count > 0 else {
            throw NSError(domain: "Pipeline", code: 4, userInfo: [NSLocalizedDescriptionKey: "No notes were found in this song."])
        }
        mix.publish(upTo: mix.count)
        return mix
    }

    /// Mean square level of each separated part (songs too long for separate parts have none).
    private static func partLevels(_ song: Song) -> [String: Double] {
        var out: [String: Double] = [:]
        for part in mixParts {
            guard FileManager.default.fileExists(atPath: song.backingURL(part).path),
                  let (l, r) = try? AudioIO.load(song.backingURL(part)), !l.isEmpty else { continue }
            out[part] = Double(vDSP.meanSquare(l) + vDSP.meanSquare(r)) / 2
        }
        return out
    }

    /// The guitar model when the guitar carries the song (or was asked for), Transkun otherwise. If the guitar model
    /// can't run or finds nothing, Transkun gets the song after all.
    private static func writeNotes(_ mix: MixStream, _ opt: Options, parts: Song,
                                   precomputedLevels: [String: Double]? = nil,
                                   progress: @escaping (Double) -> Void) throws -> Transcribed {
        let levels = (precomputedLevels?.isEmpty == false) ? precomputedLevels! : partLevels(parts)
        let guitar = opt.style == .guitar || (opt.style == .auto && NoteStyle.guitarLeads(levels))
        if guitar, let aux = Bundle.main.url(forResource: "Guitar_aux", withExtension: "f32", subdirectory: "Models") {
            let t = CFAbsoluteTimeGetCurrent()
            do {
                // on the CPU (fp16: a third faster than fp32 on a Mac, notes 99.5% the same): it works with the app off the screen, and no chip compiler can close the app
                let model = try ModelStore.loadSync("Guitar_fp16", units: .cpuOnly)
                let notes = try GuitarTranscriber(model: model, auxURL: aux)
                    .transcribe(count: mix.count, left: mix.left, right: mix.right, progress: progress)
                if !notes.isEmpty {
                    return Transcribed(notes: notes, timing: nil, model: "Guitar_fp16", units: .cpuOnly,
                                       seconds: CFAbsoluteTimeGetCurrent() - t)
                }
            } catch {
                if error is CancellationError { throw error }
            }
        }
        return try transcribeAll(mix, opt, progress: progress)
    }

    /// Runs Transkun over the mix as it arrives, trying each build in `opt.transkun` until one finds notes.
    private static func transcribeAll(_ mix: MixStream, _ opt: Options, progress: @escaping (Double) -> Void) throws -> Transcribed {
        guard let aux = Bundle.main.url(forResource: "Transkun_aux", withExtension: "f32", subdirectory: "Models") else {
            throw NSError(domain: "Pipeline", code: 1, userInfo: [NSLocalizedDescriptionKey: "Transkun_aux.f32 isn't in this build."])
        }
        let t = CFAbsoluteTimeGetCurrent()
        for (i, engine) in opt.transkun.enumerated() {
            let last = i == opt.transkun.count - 1
            // a build that closed the app here last time is skipped; the last one always gets its turn
            let guarded = engine.units != .cpuOnly && !last
            let trial = "\(engine.model) \(unitsName(engine.units))"
            if guarded && ModelTrial.crashed(trial) { continue }
            if guarded { ModelTrial.begin(trial) }
            defer { if guarded { ModelTrial.end(trial) } }  // it came back, with notes or an ordinary error
            do {
                let model = try ModelStore.loadSync(engine.model, units: engine.units)
                let (notes, timing) = try Transkun(model: model, auxURL: aux).transcribe(
                    count: mix.count, left: mix.left, right: mix.right,
                    stepSeconds: opt.transkunStep,
                    waitFor: { try mix.wait(for: $0) }, progress: { p in
                        // the first stretch is through: the chip takes this model, and being closed later isn't its fault
                        if guarded { ModelTrial.end(trial) }
                        progress(p)
                    })
                if !notes.isEmpty {
                    return Transcribed(notes: notes, timing: timing, model: engine.model, units: engine.units,
                                       seconds: CFAbsoluteTimeGetCurrent() - t)
                }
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
        let fm = FileManager.default
        let tmp = url.appendingPathExtension("tmp")
        var moved = false
        defer { if !moved { try? fm.removeItem(at: tmp) } }
        fm.createFile(atPath: tmp.path, contents: nil)
        let h = try FileHandle(forWritingTo: tmp)
        do {
            for p in [mix.left, mix.right] {
                try h.write(contentsOf: Data(bytesNoCopy: UnsafeMutableRawPointer(p), count: mix.count * 4, deallocator: .none))
            }
            try h.close()
        } catch {
            try? h.close()
            throw error
        }
        if fm.fileExists(atPath: url.path) {
            _ = try fm.replaceItemAt(url, withItemAt: tmp)
        } else {
            try fm.moveItem(at: tmp, to: url)
        }
        moved = true
    }
    private static func readMix(_ url: URL) -> MixStream? {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
              let byteCount = (attrs[.size] as? NSNumber)?.intValue,
              byteCount >= 8, byteCount % 8 == 0,
              let h = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? h.close() }
        let n = byteCount / 8
        let channelBytes = n * 4
        let stream = MixStream(count: n)
        let chunkSize = 1 << 20
        for dst in [UnsafeMutableRawPointer(stream.left), UnsafeMutableRawPointer(stream.right)] {
            var offset = 0
            while offset < channelBytes {
                let want = min(chunkSize, channelBytes - offset)
                guard let chunk = try? h.read(upToCount: want), !chunk.isEmpty else { return nil }
                chunk.withUnsafeBytes { src in
                    if let base = src.baseAddress {
                        dst.advanced(by: offset).copyMemory(from: base, byteCount: chunk.count)
                    }
                }
                offset += chunk.count
            }
        }
        stream.publish(upTo: n)
        return stream
    }
}

/// Remembers which model was being tried on the GPU or Neural Engine when the app closed. Those chips' compilers can
/// abort the app, which no `catch` sees; the note left on disk lets the next start use the fallback instead of
/// closing again. The note counts for one app build on one iOS version, so an update gets a fresh try.
enum ModelTrial {
    private static func note(_ trial: String) -> URL {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("trying \(trial) \(appBuild) \(v.majorVersion).\(v.minorVersion).\(v.patchVersion)")
    }
    static func crashed(_ trial: String) -> Bool { FileManager.default.fileExists(atPath: note(trial).path) }
    static func begin(_ trial: String) {
        let url = note(trial)
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? Data().write(to: url)
    }
    static func end(_ trial: String) { try? FileManager.default.removeItem(at: note(trial)) }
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
            // older builds of this model go; compare names, as the listing's folder URLs end in "/" and never equal `compiled`
            let prefix = "\(name)-"
            for item in (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [] {
                let fileName = item.lastPathComponent
                if fileName.hasPrefix(prefix) && fileName.hasSuffix(".mlmodelc") && fileName != compiled.lastPathComponent {
                    try? fm.removeItem(at: item)
                }
            }
        }
        let config = MLModelConfiguration()
        config.computeUnits = units
        config.allowLowPrecisionAccumulationOnGPU = lowPrecisionGPU
        return try MLModel(contentsOf: compiled, configuration: config)
    }
    private static let lock = NSLock()
}
