import Foundation

/// A song shared from Spotify. Spotify never gives out the audio, so a Spotify link is only used for the song's
/// name, artist and length; the recording itself is then found on YouTube.
struct SpotifyTrack: Equatable {
    let id: String
    let title: String
    let artists: [String]
    /// Seconds, or nil if Spotify didn't say.
    let duration: Double?

    var artist: String { artists.joined(separator: ", ") }
    /// What to search YouTube for: the main artist and the title.
    var query: String { [artists.first ?? "", title].filter { !$0.isEmpty }.joined(separator: " ") }
    /// "Song - Artist", the name songs are saved under.
    var songName: String { artist.isEmpty ? title : "\(title) - \(artist)" }
    var length: String? { duration.map { String(format: "%d:%02d", Int($0) / 60, Int($0) % 60) } }
}

enum SpotifyLink {
    struct Failure: LocalizedError { var errorDescription: String? }

    /// Spotify addresses we read: open.spotify.com/track/…, open.spotify.com/intl-de/track/…, spotify:track:…,
    /// and the short spotify.link/… links the Spotify app's Share > Copy link sometimes makes.
    static func isSpotify(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return t.hasPrefix("spotify:") || ["open.spotify.com/", "spotify.link/", "spotify.app.link/"].contains {
            t.hasPrefix($0) || t.hasPrefix("https://" + $0) || t.hasPrefix("http://" + $0)
        }
    }

    /// The 22 character track id in a Spotify link, or nil (an album, playlist or short link).
    static func trackID(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let pattern = #"(?:spotify:track:|open\.spotify\.com/(?:[a-z-]+/)?track/)([A-Za-z0-9]{22})"#
        guard let re = try? NSRegularExpression(pattern: pattern),
              let m = re.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)),
              let r = Range(m.range(at: 1), in: t) else { return nil }
        return String(t[r])
    }

    /// The track's name, artists and length, from Spotify's public embed page (no account or key needed).
    static func lookup(_ text: String) async throws -> SpotifyTrack {
        var id = trackID(text)
        if id == nil, text.lowercased().contains(".link/") { id = await resolveShort(text) }
        guard let id else {
            throw Failure(errorDescription: "That Spotify link isn't a song. Open the song itself in Spotify, then Share > Copy Song Link.")
        }
        if let t = try? await fromEmbed(id) { return t }
        if let t = try? await fromOEmbed(id) { return t }
        throw Failure(errorDescription: "Couldn't read the song from Spotify. Check the internet connection, or type the song's name instead.")
    }

    /// A spotify.link short link: follow it to the open.spotify.com address it stands for.
    private static func resolveShort(_ text: String) async -> String? {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.lowercased().hasPrefix("http") { s = "https://" + s }
        guard let url = URL(string: s) else { return nil }
        var r = URLRequest(url: url, timeoutInterval: 15)
        r.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        guard let (d, resp) = try? await URLSession.shared.data(for: r) else { return nil }
        if let final = resp.url?.absoluteString, let id = trackID(final) { return id }
        return trackID(String(decoding: d, as: UTF8.self))
    }

    private static let userAgent = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"

    /// open.spotify.com/embed/track/<id> carries the track as JSON in its __NEXT_DATA__ script.
    static func fromEmbed(_ id: String) async throws -> SpotifyTrack {
        var r = URLRequest(url: URL(string: "https://open.spotify.com/embed/track/\(id)")!, timeoutInterval: 15)
        r.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        let (d, _) = try await URLSession.shared.data(for: r)
        guard let t = parseEmbed(String(decoding: d, as: UTF8.self), id: id) else { throw Failure(errorDescription: "No song data") }
        return t
    }

    static func parseEmbed(_ html: String, id: String) -> SpotifyTrack? {
        guard let start = html.range(of: #"<script id="__NEXT_DATA__" type="application/json">"#),
              let end = html.range(of: "</script>", range: start.upperBound..<html.endIndex),
              let json = try? JSONSerialization.jsonObject(with: Data(html[start.upperBound..<end.lowerBound].utf8)) as? [String: Any],
              let props = json["props"] as? [String: Any], let page = props["pageProps"] as? [String: Any],
              let state = page["state"] as? [String: Any], let data = state["data"] as? [String: Any],
              let e = data["entity"] as? [String: Any] else { return nil }
        let title = ((e["name"] ?? e["title"]) as? String ?? "").trimmingCharacters(in: .whitespaces)
        guard !title.isEmpty else { return nil }
        let artists = (e["artists"] as? [[String: Any]] ?? []).compactMap { $0["name"] as? String }
        let ms = (e["duration"] as? NSNumber)?.doubleValue
        return SpotifyTrack(id: id, title: title, artists: artists, duration: ms.map { $0 / 1000 })
    }

    /// Fallback: oEmbed gives the title only.
    private static func fromOEmbed(_ id: String) async throws -> SpotifyTrack {
        var c = URLComponents(string: "https://open.spotify.com/oembed")!
        c.queryItems = [URLQueryItem(name: "url", value: "https://open.spotify.com/track/\(id)")]
        let (d, _) = try await URLSession.shared.data(from: c.url!)
        struct R: Decodable { let title: String }
        let title = try JSONDecoder().decode(R.self, from: d).title
        return SpotifyTrack(id: id, title: title, artists: [], duration: nil)
    }
}
