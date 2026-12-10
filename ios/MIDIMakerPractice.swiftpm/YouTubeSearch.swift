import SwiftUI

/// A YouTube video from the Mac's /api/search, best match for "the song itself" first.
struct YTResult: Identifiable, Decodable, Equatable {
    let id: String
    let title: String
    let channel: String
    let views: Int?
    let duration: Double?
    let thumb: String
    let official: Bool

    var link: String { "https://www.youtube.com/watch?v=\(id)" }

    var details: String {
        var parts: [String] = []
        if !channel.isEmpty { parts.append(channel) }
        if let v = views { parts.append(Self.short(v) + " views") }
        if let d = duration, d > 0 { parts.append(String(format: "%d:%02d", Int(d) / 60, Int(d) % 60)) }
        return parts.joined(separator: " · ")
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

/// Search and type-ahead from the Mac server (it runs yt-dlp and YouTube's autocomplete; no API key).
enum YouTubeSearchAPI {
    private static func get(_ path: String, q: String, backend: String, key: String, timeout: TimeInterval) async throws -> Data {
        let base = backend.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard var comps = URLComponents(string: base + path) else { throw MacBackend.Failure(errorDescription: "The backend address isn't valid.") }
        comps.queryItems = [URLQueryItem(name: "q", value: q), URLQueryItem(name: "key", value: key)]
        var r = URLRequest(url: comps.url!, timeoutInterval: timeout)
        r.setValue(key, forHTTPHeaderField: "X-Key")
        let (d, resp) = try await URLSession.shared.data(for: r)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 404 { throw MacBackend.Failure(errorDescription: "Your Mac's server is out of date. Update it to search YouTube.") }
        if code != 200 {
            let msg = (try? JSONSerialization.jsonObject(with: d) as? [String: Any])?["error"] as? String
            throw MacBackend.Failure(errorDescription: msg ?? "Search failed (\(code)).")
        }
        return d
    }

    static func suggest(_ q: String, backend: String, key: String) async -> [String] {
        struct R: Decodable { let suggestions: [String] }
        guard let d = try? await get("/api/suggest", q: q, backend: backend, key: key, timeout: 5) else { return [] }
        return (try? JSONDecoder().decode(R.self, from: d).suggestions) ?? []
    }

    static func search(_ q: String, backend: String, key: String) async throws -> [YTResult] {
        struct R: Decodable { let results: [YTResult] }
        let d = try await get("/api/search", q: q, backend: backend, key: key, timeout: 60)
        return try JSONDecoder().decode(R.self, from: d).results
    }
}

/// One search result row: thumbnail, title, channel · views · length.
struct YTResultRow: View {
    let video: YTResult
    var body: some View {
        HStack(spacing: 12) {
            AsyncImage(url: URL(string: video.thumb)) { img in img.resizable().scaledToFill() } placeholder: {
                Rectangle().fill(.secondary.opacity(0.2))
            }
            .frame(width: 112, height: 63)
            .clipShape(RoundedRectangle(cornerRadius: 6))
            VStack(alignment: .leading, spacing: 3) {
                Text(video.title).lineLimit(2).foregroundStyle(.primary)
                HStack(spacing: 4) {
                    if video.official { Image(systemName: "checkmark.seal.fill").foregroundStyle(Color(red: 0.18, green: 0.9, blue: 0.77)) }
                    Text(video.details).lineLimit(1)
                }
                .font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }
}
