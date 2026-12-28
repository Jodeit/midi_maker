import AVFoundation
import Foundation

/// Gets a YouTube video's audio straight from YouTube, on this iPad: no Mac, no a-Shell.
///
/// It does what yt-dlp does when it has no JavaScript runtime: ask YouTube's player API ("innertube") as one of
/// YouTube's own apps (the visionOS app today), which hands back plain audio links, then download the m4a audio
/// (itag 140) in 10 MB pieces. When YouTube changes, the part that usually needs updating is the list of apps to
/// pretend to be and their versions. That list is youtube-clients.json on the player's site (docs/ on GitHub
/// Pages), read each time, so it can be fixed by editing that file (copy the values from yt-dlp's
/// yt_dlp/extractor/youtube/_base.py INNERTUBE_CLIENTS), without a new build of the app.
enum YouTubeDirect {
    struct Client: Codable {
        var name: String
        var clientName: String
        var clientVersion: String
        /// INNERTUBE_CONTEXT_CLIENT_NAME (the number)
        var clientNameID: Int
        var userAgent: String
        var deviceMake: String?
        var deviceModel: String?
        var osName: String?
        var osVersion: String?
        var androidSdkVersion: Int?
    }

    struct Config: Codable {
        var clients: [Client]
        /// audio formats to take, best first (140 = m4a AAC 128k)
        var itags: [Int]?
        var chunkSize: Int?
        /// fetch the watch page first for a visitor id (yt-dlp does)
        var visitorData: Bool?
    }

    /// Built in, for when the online list can't be read. Values from yt-dlp 2026.12.06.
    static let builtIn = Config(clients: [
        Client(name: "ios_producer", clientName: "IOS_PRODUCER", clientVersion: "0.147.945", clientNameID: 92,
               userAgent: "com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
               deviceMake: "Apple", deviceModel: "iPhone16,2", osName: "iPhone", osVersion: "18.3.2.22D82"),
        Client(name: "visionos", clientName: "VISIONOS", clientVersion: "1.02", clientNameID: 101,
               userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
               deviceMake: "Apple", deviceModel: "RealityDevice17,1", osName: "visionOS", osVersion: "26.5.23O471"),
    ], itags: [140, 139], chunkSize: 10_485_760, visitorData: true)

    static var configURL: URL {
        // next to the player page, so a player address pointed at the Mac (or a fork) brings its own list
        let player = UserDefaults.standard.string(forKey: "playerURL") ?? "https://jodeit.github.io/midi_maker/player.html"
        return URL(string: "youtube-clients.json", relativeTo: URL(string: player))?.absoluteURL
            ?? URL(string: "https://jodeit.github.io/midi_maker/youtube-clients.json")!
    }

    static func config() async -> Config {
        var req = URLRequest(url: configURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        if let (data, resp) = try? await URLSession.shared.data(for: req),
           (resp as? HTTPURLResponse)?.statusCode == 200,
           let c = try? JSONDecoder().decode(Config.self, from: data), !c.clients.isEmpty {
            return c
        }
        return builtIn
    }

    struct Failure: LocalizedError {
        var message: String
        var noRetry = false
        var errorDescription: String? { message }
    }

    /// The 11-character video id in a YouTube link (watch, youtu.be, shorts, music, embed, live), or nil.
    static func videoID(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let patterns = [#"(?:v=|vi=)([A-Za-z0-9_-]{11})"#, #"youtu\.be/([A-Za-z0-9_-]{11})"#,
                        #"/(?:shorts|embed|live|v)/([A-Za-z0-9_-]{11})"#]
        for p in patterns {
            if let r = t.range(of: p, options: .regularExpression) {
                let m = String(t[r])
                return String(m.suffix(11))
            }
        }
        return t.range(of: #"^[A-Za-z0-9_-]{11}$"#, options: .regularExpression) != nil ? t : nil
    }

    struct Audio {
        var url: URL
        var length: Int?
        var itag: Int
        var userAgent: String
        var title: String
        var author: String
        var seconds: Double?
    }

    struct PreviewStream {
        var url: URL
        var userAgent: String
        var isVideo: Bool
    }

    /// Direct playback stream for the in-app Preview sheet: prefers YouTube's native HLS video+audio
    /// manifest (plays in AVPlayer on iPadOS with no ads and no Error 152-4 embed blocks on VEVO/label
    /// audio), falling back to plain m4a audio if no HLS manifest is present.
    static func previewStream(for id: String) async throws -> PreviewStream {
        let c = await config()
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        let visitor = (c.visitorData ?? true) ? await visitorData(id, session: session) : nil
        let itags = c.itags ?? [140, 139]
        var problems: [String] = []
        for client in c.clients {
            if Task.isCancelled { throw CancellationError() }
            do {
                let json = try await info(id, client: client, visitor: visitor, session: session)
                let sd = json["streamingData"] as? [String: Any] ?? [:]
                if let hls = sd["hlsManifestUrl"] as? String, let url = URL(string: hls) {
                    return PreviewStream(url: url, userAgent: client.userAgent, isVideo: true)
                }
                let formats = (sd["adaptiveFormats"] as? [[String: Any]]) ?? []
                for itag in itags {
                    if let f = formats.first(where: { ($0["itag"] as? Int) == itag }),
                       let s = f["url"] as? String, let url = URL(string: s) {
                        return PreviewStream(url: url, userAgent: client.userAgent, isVideo: false)
                    }
                }
                problems.append("\(client.name): no playable stream")
            } catch {
                problems.append("\(client.name): \(error.localizedDescription)")
            }
        }
        throw Failure(message: "Preview unavailable (" + problems.joined(separator: "; ") + ").")
    }

    /// Asks YouTube's player API for the video, as each client in turn, until one gives a plain audio link.
    static func audio(for id: String, config c: Config) async throws -> Audio {
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        let visitor = (c.visitorData ?? true) ? await visitorData(id, session: session) : nil
        var problems: [String] = []
        for client in c.clients {
            do {
                if let a = try await player(id, client: client, visitor: visitor, itags: c.itags ?? [140, 139], session: session) { return a }
                problems.append("\(client.name): no plain audio link")
            } catch {
                problems.append("\(client.name): \(error.localizedDescription)")
            }
        }
        throw Failure(message: "YouTube didn't give the audio (" + problems.joined(separator: "; ") + ").")
    }

    private static func visitorData(_ id: String, session: URLSession) async -> String? {
        var req = URLRequest(url: URL(string: "https://www.youtube.com/watch?v=\(id)&bpctr=9999999999&has_verified=1")!, timeoutInterval: 15)
        req.setValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
                     forHTTPHeaderField: "User-Agent")
        req.setValue("en-US,en;q=0.9", forHTTPHeaderField: "Accept-Language")
        guard let (data, _) = try? await session.data(for: req), let page = String(data: data, encoding: .utf8),
              let r = page.range(of: #""VISITOR_DATA":"[^"]+""#, options: .regularExpression) else { return nil }
        let s = page[r].dropFirst(#""VISITOR_DATA":""#.count).dropLast()
        return String(s)
    }

    /// The player API's answer about a video, asked as one client.
    private static func info(_ id: String, client: Client, visitor: String?, session: URLSession) async throws -> [String: Any] {
        var ctx: [String: Any] = ["clientName": client.clientName, "clientVersion": client.clientVersion,
                                  "userAgent": client.userAgent, "hl": "en", "gl": "US", "timeZone": "UTC", "utcOffsetMinutes": 0]
        if let v = client.deviceMake { ctx["deviceMake"] = v }
        if let v = client.deviceModel { ctx["deviceModel"] = v }
        if let v = client.osName { ctx["osName"] = v }
        if let v = client.osVersion { ctx["osVersion"] = v }
        if let v = client.androidSdkVersion { ctx["androidSdkVersion"] = v }
        if let visitor { ctx["visitorData"] = visitor }
        let body: [String: Any] = [
            "context": ["client": ctx],
            "videoId": id,
            "playbackContext": ["contentPlaybackContext": ["html5Preference": "HTML5_PREF_WANTS"]],
            "contentCheckOk": true, "racyCheckOk": true,
        ]
        var req = URLRequest(url: URL(string: "https://www.youtube.com/youtubei/v1/player?prettyPrint=false")!, timeoutInterval: 20)
        req.httpMethod = "POST"
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(client.userAgent, forHTTPHeaderField: "User-Agent")
        req.setValue(String(client.clientNameID), forHTTPHeaderField: "X-YouTube-Client-Name")
        req.setValue(client.clientVersion, forHTTPHeaderField: "X-YouTube-Client-Version")
        req.setValue("https://www.youtube.com", forHTTPHeaderField: "Origin")
        if let visitor { req.setValue(visitor, forHTTPHeaderField: "X-Goog-Visitor-Id") }
        let (data, resp) = try await session.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200, let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw Failure(message: "player API said \(code)")
        }
        if let status = json["playabilityStatus"] as? [String: Any], let s = status["status"] as? String, s != "OK" {
            throw Failure(message: (status["reason"] as? String) ?? s)
        }
        return json
    }

    private static func player(_ id: String, client: Client, visitor: String?, itags: [Int], session: URLSession) async throws -> Audio? {
        let json = try await info(id, client: client, visitor: visitor, session: session)
        let details = json["videoDetails"] as? [String: Any] ?? [:]
        let formats = ((json["streamingData"] as? [String: Any])?["adaptiveFormats"] as? [[String: Any]]) ?? []
        for itag in itags {
            guard let f = formats.first(where: { ($0["itag"] as? Int) == itag }),
                  let s = f["url"] as? String, let url = URL(string: s) else { continue }
            return Audio(url: url, length: (f["contentLength"] as? String).flatMap(Int.init), itag: itag,
                         userAgent: client.userAgent,
                         title: details["title"] as? String ?? id, author: details["author"] as? String ?? "",
                         seconds: (details["lengthSeconds"] as? String).flatMap(Double.init))
        }
        return nil
    }

    // MARK: captions

    static let captionsFile = "captions.json"

    /// Saves the video's captions in `dir` as captions.json, for the song's lyrics: {video, kind: human|auto, lang, events}
    /// with YouTube's own json3 events (docs/player/lyrics.js captionLines reads them). People's captions first, then
    /// YouTube's automatic ones. Many videos have none (label audio never does), and a song is fine without: no error.
    /// Not every client lists captions (Dec 27: visionos does, ios_producer never), so each is asked until one does.
    static func captions(_ id: String, config c: Config, to dir: URL) async {
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        let visitor = (c.visitorData ?? true) ? await visitorData(id, session: session) : nil
        for client in c.clients.reversed() {
            if Task.isCancelled { return }
            guard let json = try? await info(id, client: client, visitor: visitor, session: session),
                  let list = (json["captions"] as? [String: Any])?["playerCaptionsTracklistRenderer"] as? [String: Any],
                  let tracks = list["captionTracks"] as? [[String: Any]],
                  let track = pickCaptions(tracks, title: (json["videoDetails"] as? [String: Any])?["title"] as? String ?? ""),
                  let base = track["baseUrl"] as? String,
                  var u = URLComponents(string: base) else { continue }
            u.percentEncodedQueryItems = (u.percentEncodedQueryItems ?? []).filter { $0.name != "fmt" } + [URLQueryItem(name: "fmt", value: "json3")]
            guard let url = u.url else { continue }
            var req = URLRequest(url: url, timeoutInterval: 15)
            req.setValue(client.userAgent, forHTTPHeaderField: "User-Agent")
            guard let (data, resp) = try? await session.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200,
                  let got = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let events = got["events"] as? [[String: Any]], !events.isEmpty else { continue }
            let out: [String: Any] = ["video": id, "kind": isAutomatic(track) ? "auto" : "human",
                                      "lang": track["languageCode"] as? String ?? "", "events": events]
            if let d = try? JSONSerialization.data(withJSONObject: out) {
                try? d.write(to: dir.appendingPathComponent(captionsFile), options: .atomic)
            }
            return
        }
    }

    private static func isAutomatic(_ track: [String: Any]) -> Bool { (track["kind"] as? String) == "asr" }

    private static let nonLatinLangs: Set<String> = [
        "ja", "zh", "ko", "ar", "he", "iw", "ru", "uk", "bg", "sr", "el", "th", "hi", "bn", "fa", "ur", "ta", "te", "kn", "ml", "my", "km", "ka", "hy",
    ]

    /// True when a caption track is in a non-Latin script (e.g. Japanese translation uploaded by Sony Japan on
    /// English VEVO tracks) while the song's title is pure ASCII/Latin script.
    static func isScriptMismatch(lang: String, title: String) -> Bool {
        let code = String(lang.prefix { $0 != "-" }).lowercased()
        guard nonLatinLangs.contains(code) else { return false }
        let letters = title.unicodeScalars.filter { $0.properties.isAlphabetic }
        return !letters.isEmpty && letters.allSatisfy { $0.isASCII }
    }

    /// True if a saved captions.json file is a mismatched foreign-script translation for this song title.
    static func captionsMismatchTitle(_ jsonText: String, title: String) -> Bool {
        guard !jsonText.isEmpty,
              let data = jsonText.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let lang = obj["lang"] as? String else { return false }
        return isScriptMismatch(lang: lang, title: title)
    }

    /// The words as sung, not a translation: people's captions in the language YouTube heard (its automatic track says
    /// which), else in English, else the only ones there are; skipping foreign-script translations on Latin-titled
    /// songs so LRCLIB can provide the real synced lyrics.
    static func pickCaptions(_ tracks: [[String: Any]], title: String = "") -> [String: Any]? {
        let lang = { (t: [String: Any]) in String((t["languageCode"] as? String ?? "").prefix { $0 != "-" }).lowercased() }
        let usable = tracks.filter { !isScriptMismatch(lang: lang($0), title: title) }
        let auto = usable.first(where: isAutomatic), human = usable.filter { !isAutomatic($0) }
        if let auto { return human.first { lang($0) == lang(auto) } ?? auto }
        return human.first { lang($0) == "en" } ?? (human.count == 1 ? human[0] : nil)
    }

    // MARK: LRCLIB synced-lyrics fallback (for label / Topic audio with no YouTube captions)

    /// Looks up line-timed LRC lyrics on lrclib.net and saves them in the same captions.json format as YouTube
    /// captions (kind: "human", source: "lrclib") so the player's vocal-track alignment places every word.
    @discardableResult
    static func lrclibCaptions(title: String, author: String = "", seconds: Double? = nil, to dir: URL) async -> URL? {
        let outURL = dir.appendingPathComponent(captionsFile)
        guard let data = await fetchLRCLIB(title: title, author: author, seconds: seconds) else { return nil }
        do {
            try data.write(to: outURL, options: .atomic)
            return outURL
        } catch {
            return nil
        }
    }

    /// Fetches synced lyrics from lrclib.net and returns JSON bytes matching captions.json, or nil.
    static func fetchLRCLIB(title: String, author: String = "", seconds: Double? = nil) async -> Data? {
        let cleaned = songName(title: title, author: author)
        let (track, artist): (String, String) = {
            if let r = cleaned.range(of: " - ") {
                return (String(cleaned[..<r.lowerBound]).trimmingCharacters(in: .whitespaces),
                        String(cleaned[r.upperBound...]).trimmingCharacters(in: .whitespaces))
            }
            return (cleaned, cleanArtist(author))
        }()
        guard !track.isEmpty else { return nil }

        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }

        func query(_ items: [URLQueryItem]) async -> [[String: Any]] {
            var comps = URLComponents(string: "https://lrclib.net/api/search")!
            comps.queryItems = items
            guard let url = comps.url else { return [] }
            var req = URLRequest(url: url, timeoutInterval: 10)
            req.setValue("Keys/1.0 (https://github.com/Jodeit/midi_maker)", forHTTPHeaderField: "User-Agent")
            guard let (data, resp) = try? await session.data(for: req),
                  (resp as? HTTPURLResponse)?.statusCode == 200,
                  let arr = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else { return [] }
            return arr
        }

        var results: [[String: Any]] = []
        if !artist.isEmpty {
            results = await query([URLQueryItem(name: "track_name", value: track),
                                   URLQueryItem(name: "artist_name", value: artist)])
        }
        if results.isEmpty {
            let q = artist.isEmpty ? track : "\(track) \(artist)"
            results = await query([URLQueryItem(name: "q", value: q)])
        }

        let normText: (String) -> String = { s in
            s.lowercased().replacingOccurrences(of: #"[^a-z0-9]+"#, with: " ", options: .regularExpression)
                .trimmingCharacters(in: .whitespaces)
        }
        let wantTrack = normText(track)
        let wantArtist = normText(artist)

        let candidates = results.filter { item in
            guard (item["instrumental"] as? Bool) != true,
                  let lrc = item["syncedLyrics"] as? String, !lrc.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return false
            }
            if let sec = seconds, sec > 0, let dur = item["duration"] as? Double, dur > 0 {
                if abs(dur - sec) > 25 { return false }
            }
            return true
        }
        guard !candidates.isEmpty else { return nil }

        // Score candidates: prefer exact track/artist match and closest duration.
        let picked = candidates.min { a, b in
            func score(_ item: [String: Any]) -> Double {
                var s = 0.0
                let tn = normText(item["trackName"] as? String ?? "")
                let an = normText(item["artistName"] as? String ?? "")
                if tn == wantTrack { s -= 10 } else if tn.contains(wantTrack) || wantTrack.contains(tn) { s -= 4 }
                if !wantArtist.isEmpty {
                    if an == wantArtist || an.contains(wantArtist) || wantArtist.contains(an) { s -= 10 }
                }
                if let sec = seconds, sec > 0, let dur = item["duration"] as? Double, dur > 0 {
                    s += abs(dur - sec) * 0.5
                }
                return s
            }
            return score(a) < score(b)
        }
        guard let picked, let lrc = picked["syncedLyrics"] as? String else { return nil }
        let events = parseLRC(lrc)
        guard events.count >= 4 else { return nil }
        let out: [String: Any] = ["source": "lrclib", "kind": "human", "lang": "", "events": events]
        return try? JSONSerialization.data(withJSONObject: out)
    }

    /// Parses "[mm:ss.xx] line" LRC text into YouTube json3-style caption events: [{tStartMs, dDurationMs, segs: [{utf8}]}].
    static func parseLRC(_ text: String) -> [[String: Any]] {
        let pattern = #"\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]"#
        guard let rx = try? NSRegularExpression(pattern: pattern) else { return [] }
        var timed: [(ms: Int, line: String)] = []
        for rawLine in text.components(separatedBy: .newlines) {
            let ns = rawLine as NSString
            let matches = rx.matches(in: rawLine, range: NSRange(location: 0, length: ns.length))
            guard !matches.isEmpty else { continue }
            let lastEnd = matches.last!.range.location + matches.last!.range.length
            let lyric = ns.substring(from: lastEnd).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !lyric.isEmpty else { continue }
            for m in matches {
                let mins = Int(ns.substring(with: m.range(at: 1))) ?? 0
                let secs = Int(ns.substring(with: m.range(at: 2))) ?? 0
                var ms = (mins * 60 + secs) * 1000
                if m.range(at: 3).location != NSNotFound {
                    let frac = ns.substring(with: m.range(at: 3))
                    if frac.count == 1 { ms += (Int(frac) ?? 0) * 100 }
                    else if frac.count == 2 { ms += (Int(frac) ?? 0) * 10 }
                    else { ms += Int(frac.prefix(3)) ?? 0 }
                }
                timed.append((ms, lyric))
            }
        }
        timed.sort { $0.ms < $1.ms }
        var events: [[String: Any]] = []
        events.reserveCapacity(timed.count)
        for i in timed.indices {
            let start = timed[i].ms
            let dur = i + 1 < timed.count ? max(500, min(10_000, timed[i + 1].ms - start)) : 4_000
            events.append(["tStartMs": start, "dDurationMs": dur, "segs": [["utf8": timed[i].line]]])
        }
        return events
    }

    private static func fetchStream(_ a: Audio, to raw: URL, chunk: Int, session: URLSession,
                                    progress: @escaping (Double) -> Void) async throws {
        let fm = FileManager.default
        try? fm.removeItem(at: raw)
        fm.createFile(atPath: raw.path, contents: nil)
        let out = try FileHandle(forWritingTo: raw)
        defer { try? out.close() }
        // in pieces: YouTube slows down one long request to playback speed
        var got = 0
        while true {
            try Task.checkCancellation()
            let end = a.length.map { min(got + chunk, $0) - 1 } ?? (got + chunk - 1)
            var req = URLRequest(url: a.url, timeoutInterval: 30)
            req.setValue(a.userAgent, forHTTPHeaderField: "User-Agent")
            req.setValue("bytes=\(got)-\(end)", forHTTPHeaderField: "Range")
            var data = Data()
            var tries = 0
            while true {
                do {
                    let (d, resp) = try await session.data(for: req)
                    let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                    if code == 416 { break }  // past the end (no length known)
                    if got == 0 && (code == 401 || code == 403 || code == 410) {
                        throw Failure(message: "YouTube refused the download (\(code)).", noRetry: true)
                    }
                    guard code == 200 || code == 206 else { throw Failure(message: "YouTube refused the download (\(code)).") }
                    data = d
                    break
                } catch {
                    tries += 1
                    // a 401/403/410 on the first chunk is client-level (e.g. GVS experiment); try the next client right away
                    if tries >= 3 || (error as? Failure)?.noRetry == true || error is CancellationError { throw error }
                    try await Task.sleep(nanoseconds: 1_000_000_000)
                }
            }
            if data.isEmpty { break }
            try out.write(contentsOf: data)
            got += data.count
            if let len = a.length {
                progress(Double(got) / Double(len))
                if got >= len { break }
            } else if data.count < chunk { break }
        }
        try out.close()
        guard got > 10_000 else { throw Failure(message: "The download came back empty. Try again in a minute.") }
    }

    /// Downloads the audio of `link` into `dir` as "<Song - Artist>.m4a". `progress` gets 0...1.
    static func download(link: String, to dir: URL, progress: @escaping (Double) -> Void) async throws -> URL {
        guard let id = videoID(link) else { throw Failure(message: "That doesn't look like a YouTube link.") }
        let c = await config()
        let raw = dir.appendingPathComponent("download.m4a")
        let fm = FileManager.default
        let chunk = c.chunkSize ?? 10_485_760
        let itags = c.itags ?? [140, 139]
        var problems: [String] = []
        var downloaded: Audio?
        // Try each client end-to-end with a fresh ephemeral session: a client can return a URL from the player API
        // whose download gets 403 (e.g. YouTube's GVS rollout experiments), and URLSession.shared would otherwise
        // persist YouTube's visitor/rollout cookies and stay stuck in a 403 bucket across future downloads.
        for client in c.clients {
            try Task.checkCancellation()
            let session = URLSession(configuration: .ephemeral)
            defer { session.finishTasksAndInvalidate() }
            let visitor = (c.visitorData ?? true) ? await visitorData(id, session: session) : nil
            do {
                guard let a = try await player(id, client: client, visitor: visitor, itags: itags, session: session) else {
                    problems.append("\(client.name): no plain audio link")
                    continue
                }
                try await fetchStream(a, to: raw, chunk: chunk, session: session, progress: progress)
                downloaded = a
                break
            } catch is CancellationError {
                try? fm.removeItem(at: raw)
                throw CancellationError()
            } catch {
                try? fm.removeItem(at: raw)
                problems.append("\(client.name): \(error.localizedDescription)")
            }
        }
        guard let a = downloaded else {
            throw Failure(message: "YouTube didn't give the audio (" + problems.joined(separator: "; ") + ").")
        }
        await captions(id, config: c, to: dir)
        if !fm.fileExists(atPath: dir.appendingPathComponent(captionsFile).path) {
            await lrclibCaptions(title: a.title, author: a.author, seconds: a.seconds, to: dir)
        }
        let name = songName(title: a.title, author: a.author)
        let dst = dir.appendingPathComponent(name + ".m4a")
        try? fm.removeItem(at: dst)
        // YouTube's audio is a streaming (fragmented) m4a. Use it as it is if it opens, otherwise rewrap it.
        if (try? AVAudioFile(forReading: raw)).map({ $0.length > 0 }) == true {
            try fm.moveItem(at: raw, to: dst)
        } else {
            try await rewrap(raw, to: dst)
            try? fm.removeItem(at: raw)
        }
        return dst
    }

    private static func rewrap(_ src: URL, to dst: URL) async throws {
        let asset = AVURLAsset(url: src)
        guard let s = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) else {
            throw Failure(message: "Couldn't read the downloaded audio.")
        }
        s.outputURL = dst
        s.outputFileType = .m4a
        await s.export()
        if s.status != .completed { throw Failure(message: "Couldn't read the downloaded audio: \(s.error?.localizedDescription ?? "unknown")") }
    }

    // MARK: names (same rules as the Mac server's search.song_name)

    static func songName(title: String, author: String) -> String {
        var t = title.replacingOccurrences(
            of: #"\s*[\(\[\{][^\)\]\}]*(?i:official|video|audio|lyric|visuali[sz]er|hd|4k|remaster|mv|m/v|clip|live at|explicit)[^\)\]\}]*[\)\]\}]"#,
            with: "", options: .regularExpression)
        if let r = t.range(of: #"\s+[|｜]\s+"#, options: .regularExpression) { t = String(t[..<r.lowerBound]) }
        t = t.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: " -–—"))
        let quotes = CharacterSet(charactersIn: " \"“”")
        var name: String
        if let r = t.range(of: #"\s+[-–—]\s+"#, options: .regularExpression) {
            let a = t[..<r.lowerBound].trimmingCharacters(in: .whitespaces)
            let s = t[r.upperBound...].trimmingCharacters(in: quotes)
            name = "\(s) - \(a)"
        } else if let m = t.range(of: #"^.+?,?\s+["“].+["”]$"#, options: .regularExpression), m.lowerBound == t.startIndex,
                  let q = t.firstIndex(where: { $0 == "\"" || $0 == "“" }) {
            let a = t[..<q].trimmingCharacters(in: CharacterSet(charactersIn: " ,"))
            let s = t[t.index(after: q)...].trimmingCharacters(in: quotes)
            name = "\(s) - \(a)"
        } else {
            let a = cleanArtist(author)
            let s = t.trimmingCharacters(in: quotes).isEmpty ? title : t.trimmingCharacters(in: quotes)
            name = (!a.isEmpty && !s.lowercased().contains(a.lowercased())) ? "\(s) - \(a)" : s
        }
        let bad = CharacterSet(charactersIn: "/\\:?%*|\"<>\n\r\t")
        name = name.components(separatedBy: bad).joined(separator: " ")
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: " ."))
        return name.isEmpty ? "song" : String(name.prefix(80))
    }

    private static func cleanArtist(_ a: String) -> String {
        a.replacingOccurrences(of: #"(?i)\s*-\s*topic$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"(?i)vevo$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"(?i)\s*(official( channel)?|music)$"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }
}
