// Mac test for the app's in-app YouTube download (YouTubeDirect.swift):
//   swiftc -parse-as-library MIDIMakerPractice.swiftpm/YouTubeDirect.swift tools/ytdirect_cli.swift -o /tmp/ytdirect
//   /tmp/ytdirect 'https://www.youtube.com/watch?v=yKNxeF4KMsY' /tmp/out
import AVFoundation
import Foundation

@main
struct YTDirectCLI {
    static func main() async {
        let args = CommandLine.arguments
        guard args.count >= 2 else { print("usage: ytdirect <link> [out dir]"); exit(2) }
        let dir = URL(fileURLWithPath: args.count > 2 ? args[2] : FileManager.default.currentDirectoryPath)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let t = Date()
        do {
            let c = await YouTubeDirect.config()
            print("clients:", c.clients.map(\.name).joined(separator: ", "), "from", YouTubeDirect.configURL)
            var lastPct = -1
            let f = try await YouTubeDirect.download(link: args[1], to: dir) { p in
                let pct = Int(p * 100)
                if pct / 10 != lastPct / 10 { print("  \(pct)%"); lastPct = pct }
            }
            let file = try AVAudioFile(forReading: f)
            let secs = Double(file.length) / file.processingFormat.sampleRate
            let size = (try? FileManager.default.attributesOfItem(atPath: f.path)[.size] as? Int) ?? 0
            print(String(format: "OK %@  %.1f s audio, %d bytes, %.1f s to get", f.lastPathComponent, secs, size, Date().timeIntervalSince(t)))
            let caps = (try? Data(contentsOf: dir.appendingPathComponent(YouTubeDirect.captionsFile)))
                .flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            print("captions:", caps.map { "\($0["kind"] ?? "") \($0["lang"] ?? ""), \(($0["events"] as? [Any])?.count ?? 0) events" } ?? "none")
        } catch {
            print("FAILED:", error.localizedDescription)
            exit(1)
        }
    }
}
