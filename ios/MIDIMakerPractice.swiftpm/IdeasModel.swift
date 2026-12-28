import SwiftUI

/// The suggestions in Add song: based on the songs in Keys, or on a playlist whose link was pasted.
/// Shared, so opening Add song again shows the same list straight away.
@MainActor
final class IdeasModel: ObservableObject {
    static let shared = IdeasModel()

    @Published private(set) var ideas: [SongIdea] = []
    @Published private(set) var loading = false
    @Published private(set) var error: String?
    /// The pasted playlist (its link and name), kept until going back to your songs. "" = your songs.
    @Published private(set) var playlistLink = UserDefaults.standard.string(forKey: "ideasPlaylist") ?? ""
    @Published private(set) var playlistName = UserDefaults.standard.string(forKey: "ideasPlaylistName") ?? ""

    private var playlist: SongIdeas.Playlist?
    private var task: Task<Void, Never>?
    private var loadedAt = Date.distantPast
    /// Suggested already since the app started, so "More ideas" brings new ones.
    private var shown = Set<String>()

    /// There is something to base suggestions on (no songs of your own yet = none).
    @Published private(set) var hasSource = false

    private static func mySongs() -> [Song] {
        // songs still called by their video id have no name to go by
        SongLibrary.all().filter { !$0.isDemo && $0.title.range(of: "^[A-Za-z0-9_-]{11}$", options: .regularExpression) == nil }
    }

    /// When Add song opens: only asks YouTube again after a few hours.
    func loadIfNeeded() {
        hasSource = !playlistLink.isEmpty || !Self.mySongs().isEmpty
        guard !loading else { return }
        if ideas.isEmpty || Date().timeIntervalSince(loadedAt) > 6 * 3600 { load() } else {
            // leave out what has been made since
            let have = Set(SongLibrary.all().map { SongIdeas.plain($0.songTitle) })
            ideas.removeAll { have.contains(SongIdeas.plain($0.video.title)) }
        }
    }

    func use(playlist link: String) {
        playlist = nil; playlistLink = link.trimmingCharacters(in: .whitespacesAndNewlines); playlistName = ""
        remember(); ideas = []
        load()
    }

    func useMySongs() {
        playlist = nil; playlistLink = ""; playlistName = ""
        remember(); ideas = []
        load()
    }

    private func remember() {
        UserDefaults.standard.set(playlistLink, forKey: "ideasPlaylist")
        UserDefaults.standard.set(playlistName, forKey: "ideasPlaylistName")
    }

    func load() {
        task?.cancel()
        error = nil
        let link = playlistLink, mine = Self.mySongs()
        hasSource = !link.isEmpty || !mine.isEmpty
        guard !link.isEmpty || !mine.isEmpty else { ideas = []; loading = false; return }
        loading = true
        task = Task {
            do {
                var seeds: [IdeaSeed]
                if link.isEmpty {
                    // half from what you've played or made lately, half from anywhere in Songs
                    let all = mine.map { IdeaSeed(title: $0.songTitle, artist: $0.artist) }
                    seeds = Array(all.prefix(12).shuffled().prefix(4))
                    let used = Set(seeds)
                    seeds += all.filter { !used.contains($0) }.shuffled().prefix(8 - seeds.count)
                } else {
                    if playlist == nil {
                        let p = try await SongIdeas.playlist(link)
                        guard !Task.isCancelled else { return }
                        playlist = p; playlistName = p.name; remember()
                    }
                    seeds = Array((playlist?.songs ?? []).shuffled().prefix(8))
                }
                let owned = SongLibrary.all().map(\.title) + (playlist?.songs.map { "\($0.title) - \($0.artist)" } ?? [])
                let found = try await SongIdeas.suggest(from: seeds, owned: owned, count: 60)
                guard !Task.isCancelled else { return }
                var fresh = found.filter { !shown.contains($0.id) }
                if fresh.count < 8 { shown = []; fresh = found }
                ideas = Array(fresh.prefix(20))
                shown.formUnion(ideas.map(\.id))
                loadedAt = Date(); loading = false
                if ideas.isEmpty { error = "No suggestions this time. Try More ideas." }
            } catch {
                guard !Task.isCancelled else { return }
                loading = false
                self.error = (error as? URLError) != nil ? "Couldn't reach YouTube for suggestions. Check the internet connection." : error.localizedDescription
            }
        }
    }
}
