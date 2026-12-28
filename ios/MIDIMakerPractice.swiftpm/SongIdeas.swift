import Foundation

/// A song to base suggestions on: one from Songs, or from a playlist.
struct IdeaSeed: Hashable {
    let title: String
    let artist: String
    /// Known already for songs in a YouTube playlist; the others are looked up.
    var videoID: String? = nil
}

/// A suggested song, and the seed songs that led to it.
struct SongIdea: Identifiable, Codable, Hashable {
    let video: YTResult
    let because: [String]
    var id: String { video.id }
    /// "Song - Artist", the name it's saved under.
    var songName: String { video.channel.isEmpty ? video.title : "\(video.title) - \(video.channel)" }
}

/// What YouTube Music already told us, kept on disk so the same question isn't asked twice. Too many questions in a
/// short time and Google answers 403 to the whole home network for a while (seen Dec 28 after ~150 in a few minutes).
actor IdeaCache {
    static let shared = IdeaCache()
    private struct Radio: Codable { let at: Date; let songs: [YTResult] }
    private struct Store: Codable {
        var ids: [String: String] = [:]
        var radios: [String: Radio] = [:]
        var pausedUntil: Date?
    }
    private let file = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("keys-ideas.json")
    private var store: Store

    init() { store = (try? JSONDecoder().decode(Store.self, from: Data(contentsOf: file))) ?? Store() }

    func id(_ name: String) -> String? { store.ids[name] }
    /// A radio is good for two weeks.
    func radio(_ id: String) -> [YTResult]? {
        store.radios[id].flatMap { Date().timeIntervalSince($0.at) < 14 * 86400 ? $0.songs : nil }
    }
    func keep(id: String, for name: String) { store.ids[name] = id; save() }
    func keep(radio: [YTResult], for id: String) {
        store.radios[id] = Radio(at: Date(), songs: radio)
        store.radios = store.radios.filter { Date().timeIntervalSince($0.value.at) < 14 * 86400 }
        save()
    }
    var paused: Bool { (store.pausedUntil ?? .distantPast) > Date() }
    func pause() { store.pausedUntil = Date().addingTimeInterval(3600); save() }
    private func save() { if let d = try? JSONEncoder().encode(store) { try? d.write(to: file, options: .atomic) } }
}

/// Song suggestions from YouTube Music's radio (the songs it would play after a given one), straight from this device:
/// no account, no API key, and nothing sent anywhere but YouTube. One radio per seed song, merged so that songs
/// several seeds agree on come first. Foundation only, so ios/tools/ideas_cli.swift can run it on a Mac.
enum SongIdeas {
    struct Failure: LocalizedError { var errorDescription: String? }

    /// owned: names of songs already in Keys, which are never suggested.
    static func suggest(from seeds: [IdeaSeed], owned: [String], count: Int = 20) async throws -> [SongIdea] {
        guard !seeds.isEmpty else { return [] }
        var radios: [(IdeaSeed, [YTResult])] = []
        var failure: Error?
        await withTaskGroup(of: (Int, Result<[YTResult], Error>).self) { group in
            for (i, s) in seeds.enumerated() {
                group.addTask {
                    do {
                        let cache = IdeaCache.shared, name = "\(s.title)|\(s.artist)"
                        var id = s.videoID
                        if id == nil { id = await cache.id(name) }
                        let known = id != nil
                        if id == nil { id = try await find(s)?.id }
                        // an old video's name can be the other way round, "Artist - Song"
                        if id == nil, !s.artist.isEmpty { id = try await find(IdeaSeed(title: s.artist, artist: ""))?.id }
                        guard let id else { return (i, .success([])) }
                        if !known { await cache.keep(id: id, for: name) }
                        if let had = await cache.radio(id) { return (i, .success(had)) }
                        let list = try await radio(id)
                        if !list.isEmpty { await cache.keep(radio: list, for: id) }
                        return (i, .success(list))
                    } catch { return (i, .failure(error)) }
                }
            }
            var got: [Int: [YTResult]] = [:]
            for await (i, r) in group {
                switch r {
                case .success(let list): got[i] = list
                case .failure(let e): failure = e
                }
            }
            radios = seeds.enumerated().compactMap { i, s in got[i].map { (s, $0) } }
        }
        try Task.checkCancellation()
        if radios.isEmpty, let failure { throw failure }
        return merge(radios, owned: owned + seeds.map { "\($0.title) - \($0.artist)" }, count: count)
    }

    static func merge(_ radios: [(IdeaSeed, [YTResult])], owned: [String], count: Int) -> [SongIdea] {
        var have = Set<String>()
        for name in owned {
            // names can be "Song - Artist" or, from old videos, "Artist - Song"
            for part in [name] + name.components(separatedBy: " - ") { have.insert(plain(part)) }
        }
        have.remove("")
        let haveOpus = Set(owned.compactMap(opus))
        var score: [String: Double] = [:], first: [String: YTResult] = [:], because: [String: [String]] = [:], order: [String] = []
        for (seed, list) in radios {
            var seen = Set<String>()
            for (rank, v) in list.prefix(50).enumerated() where !v.isLong {
                let key = plain(v.title)
                guard !key.isEmpty, !have.contains(key), !isOther(v.title),
                      opus(v.title).map({ !haveOpus.contains($0) }) ?? true else { continue }
                let full = key + "|" + plain(v.channel.components(separatedBy: CharacterSet(charactersIn: ",&")).first ?? "")
                guard seen.insert(full).inserted else { continue }
                if first[full] == nil { first[full] = v; order.append(full) }
                score[full, default: 0] += 1 / Double(10 + rank)
                because[full, default: []].append(short(seed.title))
            }
        }
        let ranked = order.enumerated().sorted { a, b in
            let x = score[a.element] ?? 0, y = score[b.element] ?? 0
            return x == y ? a.offset < b.offset : x > y
        }.map(\.element)
        var perArtist: [String: Int] = [:], out: [SongIdea] = []
        for k in ranked where out.count < count {
            guard let v = first[k] else { continue }
            let artist = k.components(separatedBy: "|").last ?? ""
            if !artist.isEmpty {
                guard perArtist[artist, default: 0] < 2 else { continue }
                perArtist[artist, default: 0] += 1
            }
            out.append(SongIdea(video: v, because: because[k] ?? []))
        }
        return out
    }

    /// Not the song itself: these make poor piano parts, or aren't what was asked for.
    private static func isOther(_ title: String) -> Bool {
        title.range(of: #"\b(karaoke|tutorial|sped up|slowed|nightcore|8d audio|remix|instrumental version)\b"#,
                    options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// "Don't Know Why (Remastered 2012) [feat. X]" -> "dont know why", to compare names.
    static func plain(_ s: String) -> String {
        var t = s.folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US"))
        t = t.replacingOccurrences(of: #"\([^)]*\)|\[[^\]]*\]"#, with: " ", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\s(feat\.?|ft\.?)\s.*$"#, with: " ", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\s-\s.*(remaster|version|live|edit).*$"#, with: " ", options: .regularExpression)
        t = t.replacingOccurrences(of: #"['’]"#, with: "", options: .regularExpression)
        return t.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// The title without what's in brackets: "Your Song (Top Of The Pops 1971)" -> "Your Song".
    static func short(_ title: String) -> String {
        let t = title.replacingOccurrences(of: #"\s*(\([^)]*\)|\[[^\]]*\])"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        return t.isEmpty ? title : t
    }

    /// "op 9 no 2" from a classical title, however it's written: those pieces go by many names.
    static func opus(_ title: String) -> String? {
        let t = title.lowercased()
        guard let r = t.range(of: #"\bop(us|\.)?\s*\d+\W+(no\.?|number|n°)\s*\d+"#, options: .regularExpression) else { return nil }
        let n = t[r].components(separatedBy: CharacterSet.decimalDigits.inverted).filter { !$0.isEmpty }
        return n.count == 2 ? "op \(n[0]) no \(n[1])" : nil
    }

    // MARK: YouTube Music

    private static let slowDown = Failure(errorDescription: "YouTube wants a break from suggestions. Try again in an hour. Searching still works.")

    private static func post(_ path: String, _ body: [String: Any]) async throws -> Any {
        if await IdeaCache.shared.paused { throw slowDown }
        var r = URLRequest(url: URL(string: "https://music.youtube.com/youtubei/v1/\(path)?prettyPrint=false")!, timeoutInterval: 12)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue("https://music.youtube.com", forHTTPHeaderField: "Origin")
        r.setValue("Mozilla/5.0", forHTTPHeaderField: "User-Agent")
        var b = body
        b["context"] = ["client": ["clientName": "WEB_REMIX", "clientVersion": "1.20261201.01.00", "hl": "en", "gl": "US"]]
        r.httpBody = try JSONSerialization.data(withJSONObject: b)
        let (d, resp) = try await URLSession.shared.data(for: r)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 403 || code == 429 { await IdeaCache.shared.pause(); throw slowDown }
        guard code == 200 else { throw Failure(errorDescription: "YouTube didn't answer (\(code)).") }
        return try JSONSerialization.jsonObject(with: d)
    }

    /// The song on YouTube Music, or nil if what it finds has another name.
    static func find(_ s: IdeaSeed) async throws -> YTResult? {
        // params: songs only
        let root = try await post("search", ["query": "\(short(s.title)) \(s.artist)".trimmingCharacters(in: .whitespaces),
                                             "params": "EgWKAQIIAWoKEAkQBRAKEAMQBA=="])
        let want = Set(plain(s.title).split(separator: " ")), by = Set(plain(s.artist).split(separator: " ")).subtracting(["the", "and", "of", "a"])
        for m in all("musicResponsiveListItemRenderer", in: root).prefix(5) {
            guard let id = (m["playlistItemData"] as? [String: Any])?["videoId"] as? String else { continue }
            let columns = (m["flexColumns"] as? [[String: Any]] ?? []).map {
                runs(($0["musicResponsiveListItemFlexColumnRenderer"] as? [String: Any])?["text"]).joined()
            }
            guard let title = columns.first else { continue }
            let got = Set(plain(title).split(separator: " "))
            guard want.isEmpty || Double(want.intersection(got).count) >= Double(min(want.count, got.count)) * 0.6, !got.isEmpty else { continue }
            let artist = columns.count > 1 ? columns[1].components(separatedBy: " • ").first ?? "" : ""
            // same name by someone else is another song. A composer can be in the title instead.
            guard by.isEmpty || !by.isDisjoint(with: plain(artist + " " + title.replacingOccurrences(of: #"[()\[\]]"#, with: " ", options: .regularExpression))
                .split(separator: " ")) else { continue }
            return YTResult(id: id, title: title, channel: artist, views: nil, duration: nil, thumb: "", official: false)
        }
        return nil
    }

    /// What YouTube Music would play after this song, best match first.
    static func radio(_ id: String) async throws -> [YTResult] {
        try await queue(["videoId": id, "playlistId": "RDAMVM" + id]).filter { $0.id != id }
    }

    private static func queue(_ what: [String: Any]) async throws -> [YTResult] {
        var body = what
        body["isAudioOnly"] = true
        body["enablePersistentPlaylistPanel"] = true
        return parseQueue(try await post("next", body))
    }

    static func parseQueue(_ root: Any) -> [YTResult] {
        var seen = Set<String>()
        return all("playlistPanelVideoRenderer", in: root).compactMap { v in
            guard let id = v["videoId"] as? String, seen.insert(id).inserted else { return nil }
            let title = runs(v["title"]).joined()
            guard !title.isEmpty else { return nil }
            // "Artist • Album • Year", or "Artist • 12M views • 100K likes" for a video
            let artist = runs(v["longBylineText"] ?? v["shortBylineText"]).joined().components(separatedBy: " • ").first ?? ""
            let parts = runs(v["lengthText"]).joined().split(separator: ":").compactMap { Double($0) }
            return YTResult(id: id, title: title, channel: artist, views: nil,
                            duration: parts.count > 1 ? parts.reduce(0) { $0 * 60 + $1 } : nil,
                            thumb: "https://i.ytimg.com/vi/\(id)/mqdefault.jpg", official: false)
        }
    }

    /// Every renderer of this kind in the answer, in order, wherever YouTube nests them.
    private static func all(_ name: String, in node: Any) -> [[String: Any]] {
        if let list = node as? [Any] { return list.flatMap { all(name, in: $0) } }
        guard let dict = node as? [String: Any] else { return [] }
        if let v = dict[name] as? [String: Any] { return [v] }
        return dict.values.flatMap { all(name, in: $0) }
    }

    private static func runs(_ text: Any?) -> [String] {
        ((text as? [String: Any])?["runs"] as? [[String: Any]] ?? []).compactMap { $0["text"] as? String }
    }

    // MARK: Playlists

    struct Playlist { let name: String; let songs: [IdeaSeed] }

    /// A YouTube or YouTube Music playlist's id, or nil. A link to one video inside a playlist is that video.
    static func youTubePlaylistID(_ text: String) -> String? {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.lowercased().hasPrefix("http") { s = "https://" + s }
        guard let c = URLComponents(string: s), let host = c.host?.lowercased(),
              host == "youtube.com" || host.hasSuffix(".youtube.com"), c.path == "/playlist",
              let id = c.queryItems?.first(where: { $0.name == "list" })?.value, !id.isEmpty else { return nil }
        return id
    }

    static func spotifyPlaylistID(_ text: String) -> String? {
        let pattern = #"(?:spotify:playlist:|open\.spotify\.com/(?:[a-z-]+/)?playlist/)([A-Za-z0-9]{22})"#
        guard let r = text.range(of: pattern, options: .regularExpression) else { return nil }
        return String(text[r].suffix(22))
    }

    static func isPlaylist(_ text: String) -> Bool { youTubePlaylistID(text) != nil || spotifyPlaylistID(text) != nil }

    static func playlist(_ link: String) async throws -> Playlist {
        if let id = youTubePlaylistID(link) {
            let songs = try await queue(["playlistId": id]).map { IdeaSeed(title: $0.title, artist: $0.channel, videoID: $0.id) }
            guard !songs.isEmpty else {
                throw Failure(errorDescription: "Couldn't read that YouTube playlist. If it's private, change it to Unlisted in YouTube and try again.")
            }
            return Playlist(name: "YouTube playlist", songs: songs)
        }
        guard let id = spotifyPlaylistID(link) else { throw Failure(errorDescription: "That isn't a YouTube or Spotify playlist link.") }
        var r = URLRequest(url: URL(string: "https://open.spotify.com/embed/playlist/\(id)")!, timeoutInterval: 15)
        r.setValue("Mozilla/5.0", forHTTPHeaderField: "User-Agent")
        let (d, _) = try await URLSession.shared.data(for: r)
        guard let p = parseSpotify(String(decoding: d, as: UTF8.self)), !p.songs.isEmpty else {
            throw Failure(errorDescription: "Couldn't read that Spotify playlist. If it's private, make it public in Spotify and try again.")
        }
        return p
    }

    /// The public embed page carries the playlist as JSON: its name, and each song's title and artist ("subtitle").
    static func parseSpotify(_ html: String) -> Playlist? {
        guard let start = html.range(of: #"<script id="__NEXT_DATA__" type="application/json">"#),
              let end = html.range(of: "</script>", range: start.upperBound..<html.endIndex),
              let json = (try? JSONSerialization.jsonObject(with: Data(html[start.upperBound..<end.lowerBound].utf8))) as? [String: Any],
              let props = json["props"] as? [String: Any], let page = props["pageProps"] as? [String: Any],
              let state = page["state"] as? [String: Any], let data = state["data"] as? [String: Any],
              let e = data["entity"] as? [String: Any] else { return nil }
        let songs = (e["trackList"] as? [[String: Any]] ?? []).compactMap { t -> IdeaSeed? in
            guard let title = t["title"] as? String, !title.isEmpty else { return nil }
            return IdeaSeed(title: title, artist: (t["subtitle"] as? String ?? "").replacingOccurrences(of: "\u{00A0}", with: " "))
        }
        return Playlist(name: (e["name"] ?? e["title"]) as? String ?? "Spotify playlist", songs: songs)
    }
}
