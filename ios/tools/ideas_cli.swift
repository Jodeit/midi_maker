// Checks the app's song suggestions on a Mac:
//   swiftc -parse-as-library -o /tmp/ideas ios/tools/ideas_cli.swift ios/MIDIMakerPractice.swiftpm/SongIdeas.swift ios/MIDIMakerPractice.swiftpm/YouTubeFinder.swift
//   /tmp/ideas "Don't Know Why - Norah Jones" "Clocks - Coldplay"      songs, as named in Keys
//   /tmp/ideas https://open.spotify.com/playlist/...                   a Spotify or YouTube playlist
import Foundation

@main struct IdeasCLI {
    static func main() async {
        let args = Array(CommandLine.arguments.dropFirst())
        let t = Date()
        do {
            var seeds: [IdeaSeed]
            if let link = args.first, SongIdeas.isPlaylist(link) {
                let p = try await SongIdeas.playlist(link)
                print("playlist \(p.name): \(p.songs.count) songs")
                seeds = Array(p.songs.prefix(5))
            } else {
                seeds = args.map { a in
                    let p = a.components(separatedBy: " - ")
                    return p.count > 1 ? IdeaSeed(title: p.dropLast().joined(separator: " - "), artist: p.last!) : IdeaSeed(title: a, artist: "")
                }
            }
            // asks YouTube about 2 questions a song the first time (IdeaCache keeps the answers); too many and it blocks the network
            for s in seeds { print("seed \(s.title) - \(s.artist)") }
            let t2 = Date()
            let ideas = try await SongIdeas.suggest(from: seeds, owned: args)
            print("\(ideas.count) ideas in \(String(format: "%.1f", Date().timeIntervalSince(t2))) s (total \(String(format: "%.1f", Date().timeIntervalSince(t))) s)")
            for i in ideas { print("  \(i.video.id) \(i.songName) (\(i.video.length ?? "?"))  <- \(i.because.joined(separator: ", "))") }
        } catch { print("FAILED: \(error.localizedDescription)") }
    }
}
