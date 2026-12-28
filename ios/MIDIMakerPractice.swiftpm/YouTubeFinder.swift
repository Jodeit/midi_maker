import Foundation

/// A YouTube video found by YouTubeFinder (or the Mac's /api/search).
struct YTResult: Identifiable, Codable, Hashable {
    let id: String
    let title: String
    let channel: String
    let views: Int?
    let duration: Double?
    let thumb: String
    let official: Bool
    /// How long ago it went up, as YouTube says it ("11 months ago").
    var published: String? = nil

    var link: String { "https://www.youtube.com/watch?v=\(id)" }

    var details: String {
        var parts: [String] = []
        if !channel.isEmpty { parts.append(channel) }
        if let v = views { parts.append(Self.short(v) + " views") }
        if let d = duration, d > 0 { parts.append(String(format: "%d:%02d", Int(d) / 60, Int(d) % 60)) }
        return parts.joined(separator: " · ")
    }

    /// Over 12 minutes: nearly always a mix, a playlist or a whole album rather than a song.
    var isLong: Bool { (duration ?? 0) > 12 * 60 }

    var length: String? {
        guard let d = duration, d > 0 else { return nil }
        let t = Int(d)
        return t >= 3600 ? String(format: "%d:%02d:%02d", t / 3600, t / 60 % 60, t % 60) : String(format: "%d:%02d", t / 60, t % 60)
    }

    /// "198M views · 11 months ago · Bruno Mars": what the list is sorted by first, so a narrow row doesn't cut it.
    var listDetails: String {
        [views.map { Self.short($0) + " views" }, published, channel.isEmpty ? nil : channel].compactMap { $0 }.joined(separator: " · ")
    }

    /// Roughly how many days ago it went up; nil when YouTube didn't say.
    var ageInDays: Double? {
        guard let words = published?.lowercased().split(separator: " "),
              let i = words.firstIndex(where: { Double($0) != nil }), i + 1 < words.count, let n = Double(words[i]) else { return nil }
        let unit = words[i + 1]
        for (name, days) in [("second", 1 / 86400.0), ("minute", 1 / 1440.0), ("hour", 1 / 24.0), ("day", 1), ("week", 7), ("month", 30.4), ("year", 365)]
        where unit.hasPrefix(name) { return n * days }
        return nil
    }

    static func short(_ n: Int) -> String {
        switch n {
        case 1_000_000_000...: return String(format: "%.1fB", Double(n) / 1e9).replacingOccurrences(of: ".0B", with: "B")
        case 1_000_000...: return String(format: "%.1fM", Double(n) / 1e6).replacingOccurrences(of: ".0M", with: "M")
        case 1_000...: return "\(n / 1000)K"
        default: return "\(n)"
        }
    }
}

/// Searches YouTube straight from this device (no Mac, no API key). Foundation only, so ios/tools/ytsuggest_cli.swift can run it on a Mac.
enum YouTubeFinder {
    struct Failure: LocalizedError { var errorDescription: String? }

    static func search(_ q: String) async throws -> [YTResult] {
        var r = URLRequest(url: URL(string: "https://www.youtube.com/youtubei/v1/search?prettyPrint=false")!, timeoutInterval: 12)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue("https://www.youtube.com", forHTTPHeaderField: "Origin")
        r.setValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
                   forHTTPHeaderField: "User-Agent")
        let client = ["clientName": "WEB", "clientVersion": "2.20261201.01.00", "hl": "en", "gl": "US"]
        // params: videos only
        r.httpBody = try JSONSerialization.data(withJSONObject: ["query": q, "params": "EgIQAfABAQ==", "context": ["client": client]])
        let (d, resp) = try await URLSession.shared.data(for: r)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 403 || code == 429 {
            throw Failure(errorDescription: "YouTube is refusing searches from this network for now. Try again in an hour or so, or paste the song's YouTube link: that still works.")
        }
        guard code == 200 else { throw Failure(errorDescription: "YouTube didn't answer the search (\(code)).") }
        return parse(d)
    }

    static func parse(_ d: Data) -> [YTResult] {
        guard let root = try? JSONSerialization.jsonObject(with: d) else { return [] }
        var found: [[String: Any]] = []
        collect(root, into: &found)
        var seen = Set<String>()
        return found.compactMap(video).filter { seen.insert($0.id).inserted }
    }

    /// Every videoRenderer in the answer, in order, wherever YouTube nests them.
    private static func collect(_ node: Any, into out: inout [[String: Any]]) {
        if let list = node as? [Any] {
            for x in list { collect(x, into: &out) }
        } else if let dict = node as? [String: Any] {
            if let v = dict["videoRenderer"] as? [String: Any] { out.append(v); return }
            for (_, x) in dict where x is [Any] || x is [String: Any] { collect(x, into: &out) }
        }
    }

    private static func video(_ v: [String: Any]) -> YTResult? {
        // no length = a live stream: nothing to make a song from
        guard let id = v["videoId"] as? String, let length = seconds(text(v["lengthText"])) else { return nil }
        let title = text(v["title"]), channel = text(v["ownerText"] ?? v["longBylineText"])
        guard !title.isEmpty else { return nil }
        let styles = (v["ownerBadges"] as? [[String: Any]] ?? []).compactMap { ($0["metadataBadgeRenderer"] as? [String: Any])?["style"] as? String }
        let low = channel.lowercased()
        let official = title.lowercased().contains("official") || low.hasSuffix("vevo") || low.hasSuffix(" - topic")
            || styles.contains { $0.contains("VERIFIED") }
        return YTResult(id: id, title: title, channel: channel, views: Int(text(v["viewCountText"]).filter(\.isNumber)),
                        duration: length, thumb: "https://i.ytimg.com/vi/\(id)/mqdefault.jpg", official: official,
                        published: text(v["publishedTimeText"]).isEmpty ? nil : text(v["publishedTimeText"]))
    }

    private static func text(_ t: Any?) -> String {
        guard let t = t as? [String: Any] else { return "" }
        if let s = t["simpleText"] as? String { return s }
        return (t["runs"] as? [[String: Any]] ?? []).compactMap { $0["text"] as? String }.joined()
    }

    private static func seconds(_ s: String) -> Double? {
        let parts = s.split(separator: ":").map { Double($0) }
        guard parts.count > 1, !parts.contains(nil) else { return nil }
        return parts.reduce(0) { $0 * 60 + ($1 ?? 0) }
    }

    /// Newest first. YouTube only says "2 years ago", so videos of the same age go by views; unknown ages go last.
    static func byNewest(_ list: [YTResult]) -> [YTResult] {
        byViews(list).enumerated().sorted { a, b in
            let x = a.element.ageInDays ?? .infinity, y = b.element.ageInDays ?? .infinity
            return x == y ? a.offset < b.offset : x < y
        }.map(\.element)
    }

    /// Most watched first (Tom's choice). Videos without a count go last, in YouTube's order.
    static func byViews(_ list: [YTResult]) -> [YTResult] {
        list.enumerated().sorted { a, b in
            let x = a.element.views ?? -1, y = b.element.views ?? -1
            return x == y ? a.offset < b.offset : x > y
        }.map(\.element)
    }
}
