// Checks the app's YouTube type-ahead on a Mac:
//   swiftc -parse-as-library -o /tmp/ytsuggest ios/tools/ytsuggest_cli.swift ios/MIDIMakerPractice.swiftpm/YouTubeSuggest.swift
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
        }
    }
}
