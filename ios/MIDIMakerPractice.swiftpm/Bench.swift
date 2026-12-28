import CoreML
import Foundation
import UIKit

/// A speed test of on-device song making, started from a Mac with
///   xcrun devicectl device process launch --device <id> --terminate-existing io.github.jodeit.midimaker.practice \
///       -KEYS_BENCH song.m4a -KEYS_BENCH_VARIANTS standard,apart
/// (or the same names as environment variables). The song is Documents/Bench/song.m4a; each variant writes
/// Documents/Bench/<variant>.txt (the timing report), .csv (every note) and .mid, and status.txt says how far it
/// got. Nothing goes into Songs. The iPad has to stay unlocked with Keys on screen (no GPU in the background).
enum Bench {
    static var folder: URL { SongLibrary.folder.appendingPathComponent("Bench") }

    static func setting(_ key: String) -> String? {
        UserDefaults.standard.string(forKey: key) ?? ProcessInfo.processInfo.environment[key]
    }

    /// A variant is "standard" (what songs use), or changes to standard joined with "+":
    /// together (Transkun alongside Demucs), apart (Transkun after Demucs), fp32 (the old full quality), lowprec (Demucs fp32 with fp16 sums on
    /// the GPU), gpu16 (Demucs fp16 on the GPU), tkgpu16 (Transkun fp16 on the GPU), tkcpu32 (Transkun fp32 on the CPU),
    /// guitar or piano (that note-writer whatever the song), tkane16 (Transkun fp16 on the Neural Engine). E.g. gpu16+tkgpu16.
    static func options(_ name: String) -> (Pipeline.Options, fast: Bool)? {
        var o = Pipeline.Options.standard(fast: false)
        o.saveToSongs = false
        for part in name.split(separator: "+") {
            switch part {
            case "standard": break
            case "together": o.together = true
            case "guitar": o.style = .guitar
            case "piano": o.style = .piano
            case "apart": o.together = false
            case "lowprec": o.demucs.lowPrecisionGPU = true
            case "gpu16": o.demucs = .init(model: "HTDemucs6s_fp16", units: .cpuAndGPU)
            case "ov10": o.demucs.overlap = 0.10
            case "ov15": o.demucs.overlap = 0.15
            case "tkgpu16": o.transkun = [("Transkun_fp16", .cpuAndGPU)]
            case "tkcpu32": o.transkun = [("Transkun_fp32", .cpuOnly)]
            case "tkane16": o.transkun = [("Transkun_fp16", .cpuAndNeuralEngine)]
            case "step10": o.transkunStep = 10.0
            case "step12": o.transkunStep = 12.0
            case "fp32":  // full quality before Dec 14: Demucs fp32 on the GPU, Transkun fp32 on the CPU
                o.demucs = .fp32; o.transkun = [("Transkun_fp32", .cpuOnly)]
            default: return nil
            }
        }
        return (o, false)
    }

    @MainActor static func startIfAsked() {
        guard let name = setting("KEYS_BENCH"), !name.isEmpty, !running else { return }
        running = true
        let variants = (setting("KEYS_BENCH_VARIANTS") ?? "standard").split(separator: ",").map(String.init)
        UIApplication.shared.isIdleTimerDisabled = true
        Task.detached(priority: .userInitiated) {
            await run(song: folder.appendingPathComponent(name), variants: variants)
            await MainActor.run { UIApplication.shared.isIdleTimerDisabled = false; running = false }
        }
    }
    @MainActor private static var running = false

    static func run(song: URL, variants: [String]) async {
        let fm = FileManager.default
        try? fm.createDirectory(at: folder, withIntermediateDirectories: true)
        func status(_ s: String) {
            let line = "\(Date()) \(s)\n"
            if let h = try? FileHandle(forWritingTo: folder.appendingPathComponent("status.txt")) {
                h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); try? h.close()
            } else {
                try? line.write(to: folder.appendingPathComponent("status.txt"), atomically: true, encoding: .utf8)
            }
        }
        guard fm.fileExists(atPath: song.path) else { status("no file \(song.lastPathComponent)"); return }
        for v in variants {
            guard let picked = options(v) else { status("unknown variant \(v)"); continue }
            let (opt, fast) = picked
            status("start \(v)")
            let dir = fm.temporaryDirectory.appendingPathComponent("bench-\(v)")
            try? fm.removeItem(at: dir)
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            try? fm.copyItem(at: song, to: dir.appendingPathComponent("input." + song.pathExtension))
            var lastP = -1.0
            let r = await Pipeline.run(workDir: dir, title: "bench", fast: fast, options: opt) { stage, p in
                if p - lastP >= 0.1 || p >= 1 { lastP = p; status("\(v): \(stage) \(Int(p * 100))%") }
            }
            switch r {
            case .success(let out):
                try? ("variant \(v)\n" + out.report + "\n").write(to: folder.appendingPathComponent("\(v).txt"), atomically: true, encoding: .utf8)
                var csv = "start,end,pitch,velocity\n"
                for n in out.notes { csv += String(format: "%.6f,%.6f,%d,%d\n", n.start, n.end, n.pitch, n.velocity) }
                try? csv.write(to: folder.appendingPathComponent("\(v).csv"), atomically: true, encoding: .utf8)
                try? fm.removeItem(at: folder.appendingPathComponent("\(v).mid"))
                try? fm.copyItem(at: out.song.midiURL, to: folder.appendingPathComponent("\(v).mid"))
                status("done \(v)")
            case .failure(let e):
                status("failed \(v): \(e.localizedDescription)")
            }
            try? fm.removeItem(at: dir)
        }
        status("all done")
    }
}
