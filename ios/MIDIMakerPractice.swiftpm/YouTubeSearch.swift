import AVFoundation
import AVKit
import SwiftUI
import WebKit

/// Search from the Mac server (it runs yt-dlp; no API key). Type-ahead is YouTubeSuggest, on this device.
enum YouTubeSearchAPI {
    private static func get(_ path: String, q: String, backend: String, key: String, timeout: TimeInterval) async throws -> Data {
        let base = backend.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard var comps = URLComponents(string: base + path) else { throw MacBackend.Failure(errorDescription: "The backend address isn't valid.") }
        comps.queryItems = [URLQueryItem(name: "q", value: q)]
        guard let url = comps.url else { throw MacBackend.Failure(errorDescription: "The backend address isn't valid.") }
        var r = URLRequest(url: url, timeoutInterval: timeout)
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

    static func search(_ q: String, backend: String, key: String) async throws -> [YTResult] {
        struct R: Decodable { let results: [YTResult] }
        let d = try await get("/api/search", q: q, backend: backend, key: key, timeout: 60)
        return try JSONDecoder().decode(R.self, from: d).results
    }
}

/// One type-ahead row: round picture for an artist, square cover for a song, magnifying glass for plain words.
struct YTSuggestionRow: View {
    let suggestion: YTSuggestion

    var body: some View {
        HStack(spacing: 12) {
            if suggestion.kind == .words {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary).frame(width: 40)
            } else {
                AsyncImage(url: suggestion.thumb) { img in img.resizable().scaledToFill() } placeholder: {
                    Image(systemName: suggestion.kind == .artist ? "person.fill" : "music.note")
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(.secondary.opacity(0.2))
                }
                .frame(width: 40, height: 40)
                .clipShape(RoundedRectangle(cornerRadius: suggestion.kind == .artist ? 20 : 6))
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(suggestion.title).lineLimit(1).foregroundStyle(.primary)
                if suggestion.kind != .words {
                    Text(suggestion.kind == .artist ? "Artist" : suggestion.artist.isEmpty ? "Song" : "Song · \(suggestion.artist)")
                        .font(.caption).lineLimit(1).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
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

/// Plays one search result's sound in the list itself, so songs can be tried without leaving it.
@MainActor
final class ListPreview: ObservableObject {
    enum Phase: Equatable { case loading, playing, paused, failed }
    @Published private(set) var id: String?
    @Published private(set) var phase = Phase.paused
    @Published var time = 0.0
    @Published private(set) var length = 0.0
    /// True while the slider is held, so playback doesn't pull it back.
    var scrubbing = false

    private var player: AVPlayer?
    private var ticker: Any?
    private var status: NSKeyValueObservation?
    private var ended: NSObjectProtocol?
    private var task: Task<Void, Never>?

    /// Play, or pause and carry on if this one is already up.
    func toggle(_ v: YTResult) {
        if id == v.id, let player {
            if phase == .playing { player.pause(); phase = .paused } else {
                if length > 0 && time >= length - 0.5 { seek(to: 0) }
                AudioWake.activateSession(); player.play(); phase = .playing
            }
            return
        }
        if id == v.id && phase == .loading { stop(); return }
        clear()
        id = v.id; phase = .loading; time = 0; length = v.duration ?? 0
        task = Task {
            do {
                let stream = try await YouTubeDirect.previewStream(for: v.id)
                guard !Task.isCancelled, id == v.id else { return }
                start(stream.url, userAgent: stream.userAgent)
            } catch {
                guard !Task.isCancelled, id == v.id else { return }
                phase = .failed
            }
        }
    }

    private func start(_ url: URL, userAgent: String) {
        AudioWake.activateSession()
        let item = AVPlayerItem(asset: AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": ["User-Agent": userAgent]]))
        item.preferredPeakBitRate = 600_000  // only the sound is used, so take the smallest picture
        let p = AVPlayer(playerItem: item)
        status = item.observe(\.status, options: [.new]) { [weak self] item, _ in
            let failed = item.status == .failed, ready = item.status == .readyToPlay
            Task { @MainActor in
                guard let self, self.player?.currentItem === item else { return }
                if failed { self.clear(); self.phase = .failed } else if ready && self.phase == .loading { self.phase = .playing }
            }
        }
        ended = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.phase = .paused }
        }
        ticker = p.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 2), queue: .main) { [weak self] t in
            Task { @MainActor in
                guard let self, !self.scrubbing, self.player != nil else { return }
                self.time = max(0, t.seconds.isFinite ? t.seconds : 0)
            }
        }
        player = p
        p.play()
    }

    func seek(to t: Double) {
        time = t
        player?.seek(to: CMTime(seconds: t, preferredTimescale: 600))
    }

    /// Stops and forgets the song (the screen closed, or a new search).
    func stop() {
        let was = id != nil
        clear()
        id = nil; phase = .paused; time = 0; length = 0
        if was { AudioWake.wake() }
    }

    private func clear() {
        task?.cancel(); task = nil
        status?.invalidate(); status = nil
        if let ended { NotificationCenter.default.removeObserver(ended) }
        ended = nil
        if let ticker { player?.removeTimeObserver(ticker) }
        ticker = nil
        player?.pause(); player?.replaceCurrentItem(with: nil); player = nil
        scrubbing = false
    }
}

/// A search result you can listen to and make right in the list: tap it to play, drag the slider to skip ahead, Make to add it.
struct YTSongRow: View {
    let video: YTResult
    @ObservedObject var preview: ListPreview
    let made: Bool
    /// Why a suggested song is here ("Like Clocks"), under its artist.
    var note: String? = nil
    var onMake: () -> Void
    var onWatch: () -> Void
    @AppStorage(KeysTheme.lightKey) private var light = false

    private var mine: Bool { preview.id == video.id }

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 12) {
                Button { preview.toggle(video) } label: {
                    HStack(spacing: 12) {
                        AsyncImage(url: URL(string: video.thumb)) { img in img.resizable().scaledToFill() } placeholder: {
                            Rectangle().fill(.secondary.opacity(0.2))
                        }
                        .frame(width: 96, height: 54)
                        .overlay(Color.black.opacity(mine ? 0.45 : 0.15))
                        .overlay { playMark }
                        .overlay(alignment: .bottomTrailing) {
                            if let l = video.length {
                                Text(l).font(.caption2.monospacedDigit()).foregroundStyle(.white)
                                    .padding(.horizontal, 4).padding(.vertical, 1)
                                    .background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 3)).padding(3)
                            }
                        }
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                        VStack(alignment: .leading, spacing: 3) {
                            Text(video.title).font(.subheadline).lineLimit(2).foregroundStyle(.primary)
                            HStack(spacing: 4) {
                                if video.official { Image(systemName: "checkmark.seal.fill").foregroundStyle(KeysTheme.accent(light)) }
                                Text(video.listDetails).lineLimit(1)
                            }
                            .font(.caption).foregroundStyle(.secondary)
                            if let note { Text(note).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel((mine && preview.phase == .playing ? "Pause " : "Play ") + video.title)
                if made {
                    Label("Added", systemImage: "checkmark").font(.subheadline.weight(.semibold))
                        .foregroundStyle(KeysTheme.accent(light))
                } else {
                    Button(action: onMake) { Text("Make").font(.subheadline.weight(.semibold)) }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.capsule)
                        .tint(KeysTheme.accent(light))
                        .foregroundStyle(Color(red: 0.04, green: 0.06, blue: 0.13))
                        .accessibilityLabel("Make " + video.title)
                }
            }
            if mine {
                HStack(spacing: 10) {
                    if preview.phase == .failed {
                        Text("This one won't play here.").font(.caption).foregroundStyle(.secondary)
                        Spacer()
                    } else {
                        Text(Self.clock(preview.time)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                        Slider(value: $preview.time, in: 0...max(preview.length, 1)) { held in
                            preview.scrubbing = held
                            if !held { preview.seek(to: preview.time) }
                        }
                        .disabled(preview.phase == .loading || preview.length <= 0)
                        .accessibilityLabel("Position")
                    }
                    Button("Watch", action: onWatch).font(.caption.weight(.semibold)).buttonStyle(.borderless)
                }
            }
        }
        .padding(.vertical, 2)
        .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }  // else the line starts under "Added"
    }

    @ViewBuilder private var playMark: some View {
        if mine && preview.phase == .loading { ProgressView().tint(.white) } else {
            Image(systemName: mine && preview.phase == .playing ? "pause.fill" : "play.fill")
                .font(.title3).foregroundStyle(.white).shadow(radius: 3)
        }
    }

    private static func clock(_ t: Double) -> String { String(format: "%d:%02d", Int(t) / 60, Int(t) % 60) }
}

/// Watch a search result before building it: YouTube's embedded player, plus "Make this song".
struct YTPreviewSheet: View {
    let video: YTResult
    var action = "Make this song"
    var onMake: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            YTPreviewContent(video: video, action: action) {
                dismiss()
                // start once the sheet is gone
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { onMake() }
            }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
    }
}

/// The preview itself: the video playing, its title and channel, and one big button to use it.
struct YTPreviewContent: View {
    let video: YTResult
    var action = "Make this song"
    var onUse: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            YouTubePreviewPlayer(id: video.id, thumb: video.thumb)
                .aspectRatio(16 / 9, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 10))
            Text(video.title.isEmpty ? " " : video.title).font(.headline)
            HStack(spacing: 4) {
                if video.official { Image(systemName: "checkmark.seal.fill").foregroundStyle(Color(red: 0.18, green: 0.9, blue: 0.77)) }
                Text(video.details)
            }
            .font(.subheadline).foregroundStyle(.secondary)
            .opacity(video.details.isEmpty && !video.official ? 0 : 1)
            Button(action: onUse) {
                Label(action, systemImage: "pianokeys").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .tint(Color(red: 0.18, green: 0.9, blue: 0.77))
            .foregroundStyle(Color(red: 0.04, green: 0.06, blue: 0.13))
            Spacer()
        }
        .padding()
        .navigationTitle("Preview")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Native AVPlayer preview backed by YouTubeDirect's HLS video+audio stream (with direct m4a audio fallback
/// and YouTube embed last-resort fallback). Avoids YouTube's Error 152-4 / 150 embed restrictions on VEVO
/// and Official Audio videos and plays without ads.
struct YouTubePreviewPlayer: View {
    let id: String
    let thumb: String

    @State private var player: AVPlayer?
    @State private var isVideo = true
    @State private var fallbackEmbed = false
    @State private var loading = true
    @State private var statusObserver: NSKeyValueObservation?

    private var thumbURL: URL? {
        URL(string: "https://i.ytimg.com/vi/\(id)/hqdefault.jpg") ?? URL(string: thumb)
    }

    var body: some View {
        ZStack {
            Color.black
            if fallbackEmbed {
                YouTubeEmbed(id: id)
            } else if let player {
                if !isVideo {
                    AsyncImage(url: thumbURL) { img in img.resizable().scaledToFill() } placeholder: { Color.black }
                }
                VideoPlayer(player: player)
                    .opacity(isVideo ? 1 : 0.92)
            } else {
                AsyncImage(url: thumbURL) { img in img.resizable().scaledToFill() } placeholder: { Color.black }
                    .overlay(Color.black.opacity(0.35))
                if loading {
                    ProgressView("Loading preview…")
                        .tint(.white)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
                }
            }
        }
        .task(id: id) {
            await startPreview()
        }
        .onDisappear {
            stopPreview()
            AudioWake.wake()
        }
    }

    @MainActor
    private func startPreview() async {
        stopPreview()
        fallbackEmbed = false
        loading = true
        guard YouTubeEmbed.isValidVideoID(id) else {
            loading = false
            fallbackEmbed = true
            return
        }
        do {
            let stream = try await YouTubeDirect.previewStream(for: id)
            if Task.isCancelled { return }
            AudioWake.activateSession()
            let asset = AVURLAsset(url: stream.url, options: [
                "AVURLAssetHTTPHeaderFieldsKey": ["User-Agent": stream.userAgent]
            ])
            let item = AVPlayerItem(asset: asset)
            let p = AVPlayer(playerItem: item)
            p.automaticallyWaitsToMinimizeStalling = true
            statusObserver = item.observe(\.status, options: [.new]) { item, _ in
                if item.status == .failed {
                    DispatchQueue.main.async {
                        self.stopPreview()
                        self.fallbackEmbed = true
                    }
                }
            }
            isVideo = stream.isVideo
            player = p
            loading = false
            p.play()
        } catch is CancellationError {
            return
        } catch {
            if Task.isCancelled { return }
            loading = false
            fallbackEmbed = true
        }
    }

    @MainActor
    private func stopPreview() {
        statusObserver?.invalidate()
        statusObserver = nil
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        player = nil
    }
}

/// A video's title and channel from YouTube's oEmbed (no key needed), for videos picked in the YouTube browser.
enum YouTubeOEmbed {
    static func fetch(_ id: String) async -> YTResult {
        let blank = YTResult(id: id, title: "", channel: "", views: nil, duration: nil,
                             thumb: "https://i.ytimg.com/vi/\(id)/mqdefault.jpg", official: false)
        struct R: Decodable { let title: String?; let author_name: String? }
        guard var c = URLComponents(string: "https://www.youtube.com/oembed") else { return blank }
        c.queryItems = [URLQueryItem(name: "url", value: blank.link), URLQueryItem(name: "format", value: "json")]
        guard let url = c.url,
              let (d, _) = try? await URLSession.shared.data(from: url),
              let r = try? JSONDecoder().decode(R.self, from: d) else { return blank }
        return YTResult(id: id, title: r.title ?? "", channel: r.author_name ?? "", views: nil, duration: nil,
                        thumb: blank.thumb, official: false)
    }
}

/// YouTube's embed player for one video. Plays inline; links inside it open nothing (no surprise navigation).
struct YouTubeEmbed: UIViewRepresentable {
    let id: String

    func makeCoordinator() -> Coordinator { Coordinator() }

    static func isValidVideoID(_ id: String) -> Bool {
        guard id.count == 11 else { return false }
        return id.unicodeScalars.allSatisfy { s in
            (s >= "A" && s <= "Z") || (s >= "a" && s <= "z") || (s >= "0" && s <= "9") || s == "_" || s == "-"
        }
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = .black
        web.scrollView.isScrollEnabled = false
        web.navigationDelegate = context.coordinator
        guard Self.isValidVideoID(id) else { return web }
        // YouTube rejects embeds without a valid non-youtube referrer/origin (errors 152-4 / 153)
        let origin = "https://jodeit.github.io"
        let html = """
        <!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>html,body{margin:0;height:100%;background:#000}iframe{border:0;width:100%;height:100%}</style></head>
        <body><iframe src="https://www.youtube.com/embed/\(id)?playsinline=1&autoplay=1&rel=0&modestbranding=1&origin=\(origin)"
        referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></body></html>
        """
        web.loadHTMLString(html, baseURL: URL(string: origin + "/"))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.loadHTMLString("", baseURL: nil)  // stop the sound when the sheet closes
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            // the page itself and the iframe load; taps on "Watch on YouTube" etc. don't leave the preview
            decisionHandler(action.navigationType == .linkActivated && action.targetFrame?.isMainFrame != false ? .cancel : .allow)
        }
    }
}
