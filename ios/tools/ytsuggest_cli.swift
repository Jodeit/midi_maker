// Checks the app's YouTube type-ahead and search on a Mac:
//   swiftc -parse-as-library -o /tmp/ytsuggest ios/tools/ytsuggest_cli.swift ios/MIDIMakerPractice.swiftpm/YouTubeSuggest.swift ios/MIDIMakerPractice.swiftpm/YouTubeFinder.swift
//   /tmp/ytsuggest "norah jo" "clair de"
import Foundation

@main struct YTSuggestCLI {
    static func main() async {
        for q in CommandLine.arguments.dropFirst() {
            let t = Date()
            let music = await YouTubeSuggest.fromMusic(q)
            print("== \(q): \(music.count) from YouTube Music in \(String(format: "%.2f", Date().timeIntervalSince(t))) s")
            for s in music { print("  [\(s.kind.rawValue)] \(s.title)\(s.artist.isEmpty ? "" : " - " + s.artist)\(s.thumb == nil ? "" : " (picture)")") }
            print("   backup:", await YouTubeSuggest.plain(q).map(\.title).joined(separator: " | "))
            let t2 = Date()
            do {
                let found = try await YouTubeFinder.search(q)
                print("   search: \(found.count) videos in \(String(format: "%.2f", Date().timeIntervalSince(t2))) s")
                for (name, list) in [("most viewed", YouTubeFinder.byViews(found)), ("newest", YouTubeFinder.byNewest(found))] {
                    print("   \(name):")
                    for v in list.prefix(10) { print("    \(v.official ? "✓" : " ") \(v.id) \(v.title) — \(v.listDetails) (\(v.length ?? "?"))") }
                }
            } catch { print("   search FAILED: \(error.localizedDescription)") }
        }
    }
}
