import Foundation

/// One type-ahead row for the YouTube search box: an artist, a song, or plain words people search for.
struct YTSuggestion: Identifiable, Hashable {
    enum Kind: String { case artist, song, words }
    let kind: Kind
    /// The artist's name, the song's title, or the words.
    let title: String
    /// The song's artist ("" for the others, or when YouTube didn't say).
    let artist: String
    let thumb: URL?

    var id: String { [kind.rawValue, title, artist].joined(separator: "\u{1F}") }
    /// What to search YouTube for when the row is tapped.
    var query: String { artist.isEmpty ? title : "\(title) \(artist)" }
}

/// Type-ahead for the YouTube search box, straight from this device (no Mac, no API key). YouTube Music's suggestions
/// name real artists and songs; YouTube's plain autocomplete is the backup if Music doesn't answer or changes shape.
/// Foundation only, so ios/tools/ytsuggest_cli.swift can run it on a Mac.
enum YouTubeSuggest {
    static func fetch(_ text: String) async -> [YTSuggestion] {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return [] }
        let music = await fromMusic(q)
        if !music.isEmpty || Task.isCancelled { return music }
        return await plain(q)
    }

    static func fromMusic(_ q: String) async -> [YTSuggestion] {
        var r = URLRequest(url: URL(string: "https://music.youtube.com/youtubei/v1/music/get_search_suggestions?prettyPrint=false")!,
                           timeoutInterval: 4)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue("https://music.youtube.com", forHTTPHeaderField: "Origin")
        r.setValue("Mozilla/5.0", forHTTPHeaderField: "User-Agent")
        let client = ["clientName": "WEB_REMIX", "clientVersion": "1.20261201.01.00", "hl": "en"]
        r.httpBody = try? JSONSerialization.data(withJSONObject: ["input": q, "context": ["client": client]])
        guard let (d, resp) = try? await URLSession.shared.data(for: r),
              (resp as? HTTPURLResponse)?.statusCode == 200 else { return [] }
        return parseMusic(d)
    }

    static func plain(_ q: String) async -> [YTSuggestion] {
        var c = URLComponents(string: "https://suggestqueries.google.com/complete/search")!
        c.queryItems = [("client", "firefox"), ("ds", "yt"), ("hl", "en"), ("oe", "utf-8"), ("q", q)]
            .map { URLQueryItem(name: $0.0, value: $0.1) }
        // URLComponents leaves "+" alone, and the server would read it as a space
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = c.url,
              let (d, _) = try? await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 4)) else { return [] }
        return parsePlain(d)
    }

    static func parsePlain(_ d: Data) -> [YTSuggestion] {
        guard let a = (try? JSONSerialization.jsonObject(with: d)) as? [Any], a.count > 1,
              let words = a[1] as? [Any] else { return [] }
        return unique(words.compactMap { $0 as? String }.prefix(8).map { YTSuggestion(kind: .words, title: $0, artist: "", thumb: nil) })
    }

    /// Artists and songs first, then words. Albums, playlists and episodes are left out: they can't be made into a song.
    static func parseMusic(_ d: Data) -> [YTSuggestion] {
        guard let root = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              let top = root["contents"] as? [[String: Any]] else { return [] }
        // about 1 answer in 7 comes in a second layout, with the same rows inside sectionListRenderer > musicShelfRenderer
        let sections = top.flatMap { ($0["sectionListRenderer"] as? [String: Any])?["contents"] as? [[String: Any]] ?? [$0] }
        var named: [YTSuggestion] = [], words: [YTSuggestion] = []
        for section in sections {
            let box = (section["searchSuggestionsSectionRenderer"] ?? section["musicShelfRenderer"]) as? [String: Any]
            let items = box?["contents"] as? [[String: Any]] ?? []
            for item in items {
                if let s = item["searchSuggestionRenderer"] as? [String: Any] {
                    let t = runs(s["suggestion"]).joined()
                    if !t.isEmpty { words.append(YTSuggestion(kind: .words, title: t, artist: "", thumb: nil)) }
                } else if let m = item["musicResponsiveListItemRenderer"] as? [String: Any], let s = entity(m) {
                    named.append(s)
                }
            }
        }
        return unique(Array(named.prefix(4)) + words.prefix(6))
    }

    /// A row with a picture: "Name / 40M monthly audience" (an artist page) or "Title / Song • Artist • 2B plays".
    private static func entity(_ m: [String: Any]) -> YTSuggestion? {
        let columns = (m["flexColumns"] as? [[String: Any]] ?? []).map {
            runs(($0["musicResponsiveListItemFlexColumnRenderer"] as? [String: Any])?["text"])
        }
        guard let title = columns.first?.joined(), !title.isEmpty, columns.count > 1 else { return nil }
        let details = columns[1].joined().components(separatedBy: " • ").map { $0.trimmingCharacters(in: .whitespaces) }
        let pics = (((m["thumbnail"] as? [String: Any])?["musicThumbnailRenderer"] as? [String: Any])?["thumbnail"]
                    as? [String: Any])?["thumbnails"] as? [[String: Any]]
        let thumb = (pics?.last?["url"] as? String).flatMap { URL(string: $0) }
        let browse = (m["navigationEndpoint"] as? [String: Any])?["browseEndpoint"] as? [String: Any]
        let page = ((browse?["browseEndpointContextSupportedConfigs"] as? [String: Any])?["browseEndpointContextMusicConfig"]
                    as? [String: Any])?["pageType"] as? String
        if page == "MUSIC_PAGE_TYPE_ARTIST" { return YTSuggestion(kind: .artist, title: title, artist: "", thumb: thumb) }
        switch details.first {
        case "Artist": return YTSuggestion(kind: .artist, title: title, artist: "", thumb: thumb)
        case "Song", "Video":
            // some videos name no artist: "Video • 42K views"
            let second = details.count > 1 ? details[1] : ""
            let isCount = second.range(of: #"^[\d.,]+[KMB]? (views?|plays?)$"#, options: .regularExpression) != nil
            return YTSuggestion(kind: .song, title: title, artist: isCount ? "" : second, thumb: thumb)
        default: return nil
        }
    }

    private static func runs(_ text: Any?) -> [String] {
        ((text as? [String: Any])?["runs"] as? [[String: Any]] ?? []).compactMap { $0["text"] as? String }
    }

    private static func unique(_ list: [YTSuggestion]) -> [YTSuggestion] {
        var seen = Set<String>()
        return list.filter { seen.insert($0.id.lowercased()).inserted }
    }
}
