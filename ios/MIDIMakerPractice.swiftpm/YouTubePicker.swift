import SwiftUI
import WebKit

/// "Find it on YouTube": a YouTube search for the song in a browser sheet. Tapping a video opens a preview of it
/// (it plays, with its title); "Use this video" sends its link back to the caller and closes the sheet, Back
/// returns to the results to pick another. Used when the tab page didn't give us any videos.
struct YouTubePicker: View {
    let query: String
    var title = "Tap the recording"
    var action = "Make this song"
    var onPick: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var preview: YTResult?

    private var start: URL {
        if query.isEmpty { return URL(string: "https://m.youtube.com/")! }
        var c = URLComponents(string: "https://m.youtube.com/results")!
        c.queryItems = [URLQueryItem(name: "search_query", value: query)]
        return c.url!
    }

    var body: some View {
        NavigationStack {
            YouTubeWebView(start: start) { id in
                guard preview == nil else { return }
                preview = YTResult(id: id, title: "", channel: "", views: nil, duration: nil, thumb: "", official: false)
                Task {
                    let v = await YouTubeOEmbed.fetch(id)
                    await MainActor.run { if preview?.id == id { preview = v } }
                }
            }
            .ignoresSafeArea(edges: .bottom)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .navigationDestination(item: $preview) { v in
                YTPreviewContent(video: v, action: action) {
                    onPick(v.link)
                    dismiss()
                }
            }
        }
    }
}

/// The video id in a YouTube watch or shorts address, or nil.
func youTubeID(_ url: URL?) -> String? {
    guard let url, let host = url.host?.lowercased(),
          host == "youtube.com" || host.hasSuffix(".youtube.com") || host == "youtu.be" else { return nil }
    if host == "youtu.be" {
        let id = String(url.path.dropFirst().prefix(while: { $0 != "/" }))
        return YouTubeEmbed.isValidVideoID(id) ? id : nil
    }
    if url.path == "/watch" {
        let id = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "v" }?.value
        return id.flatMap { YouTubeEmbed.isValidVideoID($0) ? $0 : nil }
    }
    if url.path.hasPrefix("/shorts/") {
        let id = String(url.path.dropFirst(8).prefix(11))
        return YouTubeEmbed.isValidVideoID(id) ? id : nil
    }
    return nil
}

struct YouTubeWebView: UIViewRepresentable {
    let start: URL
    var onVideo: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onVideo: onVideo) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .all
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        // YouTube changes pages without a navigation, so watch the address itself
        context.coordinator.watch = web.observe(\.url, options: [.new]) { [weak coord = context.coordinator] w, _ in
            DispatchQueue.main.async { coord?.check(w) }
        }
        web.load(URLRequest(url: start))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.watch?.invalidate()
        coordinator.watch = nil
        web.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        let onVideo: (String) -> Void
        var watch: NSKeyValueObservation?
        private var last: (id: String, at: Date)?
        init(onVideo: @escaping (String) -> Void) { self.onVideo = onVideo }

        /// A video was tapped. The same tap can arrive twice (navigation and address change), so skip repeats.
        func picked(_ id: String) {
            if let l = last, l.id == id, Date().timeIntervalSince(l.at) < 1.5 { return }
            last = (id, Date())
            onVideo(id)
        }

        func check(_ web: WKWebView) {
            guard let id = youTubeID(web.url) else { return }
            // YouTube moved to the watch page in place: go back to the results so they're there after the preview
            if web.canGoBack { web.goBack() }
            picked(id)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if let id = youTubeID(action.request.url) {
                decisionHandler(.cancel)
                picked(id)
                return
            }
            decisionHandler(.allow)
        }
    }
}
