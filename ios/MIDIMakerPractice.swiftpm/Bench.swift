import Foundation
import UIKit

/// A speed test of on-device song making, started from a Mac with
///   xcrun devicectl device process launch --device <id> --terminate-existing io.github.jodeit.midimaker.practice \
///       -KEYS_BENCH song.m4a -KEYS_BENCH_VARIANTS full
/// The song is Documents/Bench/song.m4a; each variant writes Documents/Bench/<variant>.txt (the timing report) and
/// .mid, and status.txt says how far it got. The iPad has to stay unlocked with Keys on screen.
enum Bench {
    static var folder: URL { SongLibrary.folder.appendingPathComponent("Bench") }

    static func setting(_ key: String) -> String? {
        UserDefaults.standard.string(forKey: key) ?? ProcessInfo.processInfo.environment[key]
    }

    @MainActor static func startIfAsked() {
        guard let name = setting("KEYS_BENCH"), !name.isEmpty, !running else { return }
        running = true
        let variants = (setting("KEYS_BENCH_VARIANTS") ?? "full").split(separator: ",").map(String.init)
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
            status("start \(v)")
            let dir = fm.temporaryDirectory.appendingPathComponent("bench-\(v)")
            try? fm.removeItem(at: dir)
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            try? fm.copyItem(at: song, to: dir.appendingPathComponent("input." + song.pathExtension))
            var lastP = -1.0
            let title = "zz-bench-\(v)"
            let r = await Pipeline.run(workDir: dir, title: title, fast: v == "fast") { stage, p in
                if abs(p - lastP) >= 0.1 || p >= 1 { lastP = p; status("\(v): \(stage) \(Int(p * 100))%") }
            }
            switch r {
            case .success(let out):
                try? ("variant \(v)\n" + out.report + "\n").write(to: folder.appendingPathComponent("\(v).txt"), atomically: true, encoding: .utf8)
                try? fm.removeItem(at: folder.appendingPathComponent("\(v).mid"))
                try? fm.copyItem(at: out.song.midiURL, to: folder.appendingPathComponent("\(v).mid"))
                // keep Songs clean: this one was only a test
                try? fm.removeItem(at: out.song.midiURL)
                for t in Song.tracks { try? fm.removeItem(at: out.song.backingURL(t)) }
                status("done \(v)")
            case .failure(let e):
                status("failed \(v): \(e.localizedDescription)")
            }
            try? fm.removeItem(at: dir)
        }
        status("all done")
    }
}
