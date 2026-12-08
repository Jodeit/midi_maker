import SwiftUI
import WebKit

/// One saved tab from your Ultimate Guitar "My Tabs" list.
struct UGTab: Codable, Identifiable, Hashable {
    var title: String
    var artist: String
    var url: String
    var type: String
    var tabID: Int
    var id: String { url }
    enum CodingKeys: String, CodingKey { case title, artist, url, type, tabID = "id" }
}

/// Your imported My Tabs list, kept in the app's Documents folder (ug-library.json). Only names and links:
/// the tabs themselves are opened in the browser below when you pick one.
enum UGLibrary {
    static var file: URL { SongLibrary.folder.appendingPathComponent("ug-library.json") }
    static func load() -> [UGTab] {
        guard let data = try? Data(contentsOf: file) else { return [] }
        return (try? JSONDecoder().decode([UGTab].self, from: data)) ?? []
    }
    static func save(_ tabs: [UGTab]) {
        try? JSONEncoder().encode(tabs).write(to: file, options: .atomic)
    }
}

let ugHome = URL(string: "https://www.ultimate-guitar.com/")!
let ugMyTabs = URL(string: "https://www.ultimate-guitar.com/user/mytabs")!

/// Ultimate Guitar in a browser inside the app. You sign in here yourself; the sign-in stays in this app's
/// web storage on the iPad and nothing about it is sent anywhere else.
///  - "Use this tab" hands the page's own chord data to the player (Chords dialog), timed when it's an Official tab.
///  - "Import My Tabs" reads the list on your My Tabs page into the Songs list.
struct UltimateGuitarView: View {
    var start: URL = ugHome
    var onUseTab: (String) -> Void
    @State private var model = UGBrowserModel()
    @State private var note: String?

    var body: some View {
        UGWebView(model: model, start: start)
            .ignoresSafeArea(edges: .bottom)
            .navigationTitle(model.title.isEmpty ? "Ultimate Guitar" : model.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button { model.web?.goBack() } label: { Image(systemName: "chevron.left") }
                        .disabled(!model.canGoBack)
                    Button("Import My Tabs") { importLibrary() }
                    Button {
                        useTab()
                    } label: { Label("Use this tab", systemImage: "pianokeys") }
                        .labelStyle(.titleAndIcon)
                        .buttonStyle(.borderedProminent)
                        .disabled(!model.onTab)
                }
            }
            .overlay(alignment: .bottom) {
                if let note {
                    Text(note).padding(.horizontal, 14).padding(.vertical, 9)
                        .background(.regularMaterial, in: Capsule()).padding(.bottom, 24)
                        .onTapGesture { self.note = nil }
                }
            }
    }

    private func useTab() {
        model.web?.evaluateJavaScript(ugReadTabJS) { result, _ in
            guard let text = result as? String, !text.isEmpty else {
                note = "This page has no chords to use. Open a Chords or Official tab."; return
            }
            onUseTab(text)
        }
    }

    /// Opens My Tabs (if not already there), waits for it to load, then reads its list.
    private func importLibrary() {
        guard let web = model.web else { return }
        note = "Reading My Tabs…"
        let read = {
            web.evaluateJavaScript(ugReadLibraryJS) { result, _ in
                guard let json = result as? String, let data = json.data(using: .utf8),
                      let tabs = try? JSONDecoder().decode([UGTab].self, from: data) else {
                    note = "Couldn't read My Tabs. Sign in to Ultimate Guitar here first, then try again."; return
                }
                if tabs.isEmpty { note = "My Tabs looks empty. Are you signed in?"; return }
                var seen = Set<String>()
                let unique = tabs.filter { seen.insert($0.url).inserted } // a tab can be both a favorite and your own
                UGLibrary.save(unique)
                note = "Imported \(unique.count) tabs. They're under Ultimate Guitar in Songs."
            }
        }
        if web.url?.path.hasPrefix("/user/mytabs") == true { read() }
        else { model.afterLoad = read; web.load(URLRequest(url: ugMyTabs)) }
    }
}

/// Your imported tabs, searchable; a tap opens the tab in the Ultimate Guitar browser.
struct UGLibraryView: View {
    var onUseTab: (String) -> Void
    @State private var tabs = UGLibrary.load()
    @State private var query = ""
    @State private var kind = "All"

    var body: some View {
        let kinds = ["All"] + Array(Set(tabs.map(\.type))).sorted()
        let shown = tabs.filter { t in
            (kind == "All" || t.type == kind) &&
            (query.isEmpty || t.title.localizedCaseInsensitiveContains(query) || t.artist.localizedCaseInsensitiveContains(query))
        }
        List {
            if kinds.count > 2 {
                Picker("Type", selection: $kind) { ForEach(kinds, id: \.self) { Text($0) } }.pickerStyle(.segmented)
            }
            ForEach(shown) { t in
                NavigationLink {
                    UltimateGuitarView(start: URL(string: t.url) ?? ugHome, onUseTab: onUseTab)
                } label: {
                    VStack(alignment: .leading) {
                        Text(t.title)
                        Text("\(t.artist) · \(t.type)").font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .searchable(text: $query, prompt: "Song or artist")
        .navigationTitle("My Tabs (\(tabs.count))")
        .onAppear { tabs = UGLibrary.load() }
    }
}

@Observable final class UGBrowserModel {
    weak var web: WKWebView?
    var title = ""
    var canGoBack = false
    var onTab = false
    var afterLoad: (() -> Void)?
}

struct UGWebView: UIViewRepresentable {
    let model: UGBrowserModel
    let start: URL

    func makeCoordinator() -> Coordinator { Coordinator(model: model) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default() // keeps your UG sign-in between visits, on this iPad only
        config.userContentController.addUserScript(WKUserScript(source: ugCaptureJS, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.isInspectable = true
        web.allowsBackForwardNavigationGestures = true
        web.navigationDelegate = context.coordinator
        model.web = web
        web.load(URLRequest(url: start))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        let model: UGBrowserModel
        init(model: UGBrowserModel) { self.model = model }

        func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
            model.title = web.title ?? ""
            model.canGoBack = web.canGoBack
            model.onTab = web.url?.host?.hasPrefix("tabs.") == true && web.url?.path.hasPrefix("/tab/") == true
            if let next = model.afterLoad { model.afterLoad = nil; DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: next) }
        }
    }
}

/// Runs in the UG page before its own scripts. Official tabs load their chords and timed lyrics with a request to
/// api-web…/v1/tab/pro/meta; this keeps a copy of that answer (the page's own request, nothing extra is fetched).
let ugCaptureJS = """
(() => {
  const keep = (url, text) => { if (/\\/tab\\/pro\\/meta/.test(url) && text && text[0] === '{') window.__ugProMeta = text; };
  const f = window.fetch;
  if (f) window.fetch = function (input, init) {
    return f.apply(this, arguments).then((r) => {
      try { const u = typeof input === 'string' ? input : input.url; if (/\\/tab\\/pro\\/meta/.test(u)) r.clone().text().then((t) => keep(u, t)); } catch (e) {}
      return r;
    });
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.addEventListener('load', () => { try { keep(String(u), this.responseText); } catch (e) {} });
    return open.apply(this, arguments);
  };
})();
"""

/// The tab's chord data: the Official tab's timed JSON when the page loaded one, else the page's js-store JSON.
let ugReadTabJS = """
(() => {
  if (window.__ugProMeta) return window.__ugProMeta;
  const el = document.querySelector('.js-store');
  return el ? el.getAttribute('data-content') : '';
})();
"""

/// My Tabs page -> JSON list of { title, artist, url, type, id }.
let ugReadLibraryJS = """
(() => {
  const el = document.querySelector('.js-store');
  if (!el) return '';
  const d = JSON.parse(el.getAttribute('data-content'));
  const list = (((d.store || {}).page || {}).data || {}).list;
  const items = (list && list.list) || [];
  return JSON.stringify(items.filter((x) => x && x.song_url).map((x) => ({
    title: String(x.song_name || ''), artist: String(x.band_name || ''), url: String(x.song_url), type: String(x.type || ''), id: Number(x.tab_id) || 0 })));
})();
"""
