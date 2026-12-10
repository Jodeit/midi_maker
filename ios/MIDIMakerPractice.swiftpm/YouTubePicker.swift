import SwiftUI
import WebKit

/// "Find it on YouTube": a YouTube search for the song in a browser sheet. Tapping a video picks it: its link goes
/// back to the caller and the sheet closes. Used when the tab page didn't give us any videos.
struct YouTubePicker: View {
    let query: String
    var title = "Tap the recording"
    var onPick: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    private var start: URL {
        if query.isEmpty { return URL(string: "https://m.youtube.com/")! }
        var c = URLComponents(string: "https://m.youtube.com/results")!
        c.queryItems = [URLQueryItem(name: "search_query", value: query)]
        return c.url!
    }

    var body: some View {
        NavigationStack {
            YouTubeWebView(start: start) { id in
                onPick("https://www.youtube.com/watch?v=\(id)")
                dismiss()
            }
            .ignoresSafeArea(edges: .bottom)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
    }
}

/// The video id in a YouTube watch or shorts address, or nil.
func youTubeID(_ url: URL?) -> String? {
    guard let url, let host = url.host?.lowercased(), host.contains("youtube.com") || host == "youtu.be" else { return nil }
    if host == "youtu.be" { let id = String(url.path.dropFirst()); return id.count == 11 ? id : nil }
    if url.path == "/watch" {
        let id = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "v" }?.value
        return id?.count == 11 ? id : nil
    }
    if url.path.hasPrefix("/shorts/") { let id = String(url.path.dropFirst(8).prefix(11)); return id.count == 11 ? id : nil }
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
        context.coordinator.watch = web.observe(\.url, options: [.new]) { w, _ in
            DispatchQueue.main.async { context.coordinator.check(w.url) }
        }
        web.load(URLRequest(url: start))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        let onVideo: (String) -> Void
        var watch: NSKeyValueObservation?
        private var done = false
        init(onVideo: @escaping (String) -> Void) { self.onVideo = onVideo }

        func check(_ url: URL?) {
            guard !done, let id = youTubeID(url) else { return }
            done = true
            onVideo(id)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if let id = youTubeID(action.request.url) {
                decisionHandler(.cancel)
                if !done { done = true; onVideo(id) }
                return
            }
            decisionHandler(.allow)
        }
    }
}
