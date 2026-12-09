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
    var onOpenSong: (Song) -> Void = { _ in }
    @State private var model = UGBrowserModel()
    @State private var note: String?
    @State private var picked: UGPicked?
    @AppStorage("playerURL") private var playerURL = defaultPlayerURL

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
            .sheet(item: $picked) { p in UseTabSheet(picked: p, onUseTab: onUseTab, onOpenSong: onOpenSong) }
            .overlay(alignment: .bottom) {
                if let note {
                    Text(note).padding(.horizontal, 14).padding(.vertical, 9)
                        .background(.regularMaterial, in: Capsule()).padding(.bottom, 24)
                        .onTapGesture { self.note = nil }
                }
            }
    }

    private func useTab() {
        guard let web = model.web else { return }
        withReader(web) {
            let js = "JSON.stringify({ tab: window.__ugReader.tab(), meta: window.__ugReader.meta ? JSON.parse(window.__ugReader.meta()) : {}, videos: window.__ugReader.videos ? JSON.parse(window.__ugReader.videos()) : [] })"
            web.evaluateJavaScript(js) { result, _ in
                guard let text = result as? String, let data = text.data(using: .utf8),
                      let r = try? JSONDecoder().decode(UGPicked.Read.self, from: data), !r.tab.isEmpty else {
                    note = "This page has no chords to use. Open a Chords or Official tab."; return
                }
                picked = UGPicked(data: r.tab, title: r.meta.title ?? "", artist: r.meta.artist ?? "", videos: r.videos)
            }
        }
    }

    /// Opens My Tabs (if not already there), waits for it to load, then reads its list.
    private func importLibrary() {
        guard let web = model.web else { return }
        note = "Reading My Tabs…"
        if web.url?.path.hasPrefix("/user/mytabs") == true { readLibrary(web, tries: 3) }
        else { model.afterLoad = { readLibrary(web, tries: 4) }; web.load(URLRequest(url: ugMyTabs)) }
    }

    private func readLibrary(_ web: WKWebView, tries: Int) {
        withReader(web) {
            web.evaluateJavaScript("window.__ugReader.library()") { result, error in
                let r = (result as? String).flatMap { $0.data(using: .utf8) }.flatMap { try? JSONDecoder().decode(UGLibraryRead.self, from: $0) }
                guard let r, !r.tabs.isEmpty else {
                    // the list can arrive a moment after the page: try again before giving up
                    if tries > 1 { DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { readLibrary(web, tries: tries - 1) }; return }
                    if let r, !r.signedIn || r.reason == "signed-out" {
                        note = "Sign in to Ultimate Guitar on this page first (top right), then tap Import My Tabs again."
                    } else if let r {
                        note = "Couldn't find your tabs on this page (\(r.reason), \(URL(string: r.url)?.path ?? r.url)). Tell Claude what the page shows."
                    } else {
                        note = "Couldn't read My Tabs (\(error?.localizedDescription ?? "no answer from the page")). Tell Claude this message."
                    }
                    return
                }
                var seen = Set<String>()
                let unique = r.tabs.filter { seen.insert($0.url).inserted } // a tab can be both a favorite and your own
                UGLibrary.save(unique)
                note = r.reason == "links"
                    ? "Imported only the \(unique.count) tabs shown on this page (the full list wasn't there). Tell Claude."
                    : "Imported \(unique.count) tabs. They're under Ultimate Guitar in Songs."
            }
        }
    }

    /// Puts window.__ugReader into the page: the newest copy from the player's site when it can be fetched
    /// (so fixes don't need an app reinstall), else the copy built into the app.
    private func withReader(_ web: WKWebView, then: @escaping () -> Void) {
        let builtIn = { web.evaluateJavaScript(ugReaderJS + "\n;0") { _, _ in then() } }
        // the site's copy wins only if it is at least as new as the one built into this app
        let pickNewest = ugReaderJS + "\n;window.__ugBuiltIn = window.__ugReader;0"
        let keepNewest = "if (!((window.__ugReader || {}).version >= (window.__ugBuiltIn || {}).version)) window.__ugReader = window.__ugBuiltIn;0"
        guard let base = URL(string: playerURL), let url = URL(string: "player/ug-reader.js", relativeTo: base) else { return builtIn() }
        var req = URLRequest(url: url); req.cachePolicy = .reloadIgnoringLocalCacheData; req.timeoutInterval = 6
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            DispatchQueue.main.async {
                guard let data, (resp as? HTTPURLResponse)?.statusCode == 200, let js = String(data: data, encoding: .utf8),
                      js.contains("__ugReader") else { return builtIn() }
                web.evaluateJavaScript(pickNewest) { _, _ in
                    web.evaluateJavaScript(js + "\n;0") { _, err in
                        if err != nil { builtIn() } else { web.evaluateJavaScript(keepNewest) { _, _ in then() } }
                    }
                }
            }
        }.resume()
    }
}

struct UGLibraryRead: Decodable {
    var tabs: [UGTab]
    var reason: String
    var url: String
    var signedIn: Bool
}

/// Your imported tabs, searchable; a tap opens the tab in the Ultimate Guitar browser.
struct UGLibraryView: View {
    var onUseTab: (String) -> Void
    var onOpenSong: (Song) -> Void = { _ in }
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
                    UltimateGuitarView(start: URL(string: t.url) ?? ugHome, onUseTab: onUseTab, onOpenSong: onOpenSong)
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
        config.defaultWebpagePreferences.preferredContentMode = .desktop // the full site, whose pages carry the tab data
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
  const keep = (url, text) => {
    if (/\\/tab\\/pro\\/meta/.test(url) && text && text[0] === '{') window.__ugProMeta = text;
    // UG's video panel searches YouTube for this song: keep the answers (the first plain search is the recording)
    if (/\\/tab\\/video\\/youtube/.test(url) && text && text[0] === '{') (window.__ugVideos = window.__ugVideos || []).push({ url, text });
  };
  const f = window.fetch;
  if (f) window.fetch = function (input, init) {
    return f.apply(this, arguments).then((r) => {
      try { const u = typeof input === 'string' ? input : input.url; if (/\\/tab\\/(pro\\/meta|video\\/youtube)/.test(u)) r.clone().text().then((t) => keep(u, t)); } catch (e) {}
      return r;
    });
  };
  // UG's own scripts read the page data from <div class="js-store" data-content="…"> and then remove it:
  // keep a copy as soon as it appears (this is where the full My Tabs list and ordinary tabs' chords are).
  const grab = () => {
    const el = document.querySelector('.js-store');
    const raw = el && el.getAttribute('data-content');
    if (raw && raw[0] === '{') { window.__ugStore = raw; return true; }
    return false;
  };
  const watch = new MutationObserver(() => { if (grab()) watch.disconnect(); });
  if (!grab()) watch.observe(document, { childList: true, subtree: true });
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.addEventListener('load', () => { try { keep(String(u), this.responseText); } catch (e) {} });
    return open.apply(this, arguments);
  };
})();
"""

/// Built-in copy of docs/player/ug-reader.js (used when the player site can't be reached). Keep the two the same.
let ugReaderJS = #"""
// Runs inside Ultimate Guitar pages in the iPad app's UG browser (UltimateGuitarView.swift fetches this file from
// the player's site, so fixes reach the app without reinstalling it; the app keeps a built-in copy as a fallback).
// Defines window.__ugReader = { tab(), library() }; each returns a JSON string.
window.__ugReader = (() => {
  const store = () => {
    // the page removes its .js-store once its scripts have read it; the app keeps a copy taken as the page loaded
    if (window.__ugStore) { try { return JSON.parse(window.__ugStore); } catch (e) {} }
    for (const el of document.querySelectorAll('.js-store, [data-content]')) {
      const raw = el.getAttribute('data-content');
      if (!raw || raw[0] !== '{') continue;
      try { return JSON.parse(raw); } catch (e) {}
    }
    return null;
  };
  const dig = (o, path) => path.reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o);
  return {
    // bumped whenever a function is added; the app keeps its built-in reader if the site's copy is older
    version: 3,
    /** The open tab's chord data: an Official tab's timed JSON (captured as the page loaded), else the page's store. */
    tab() {
      if (window.__ugProMeta) return window.__ugProMeta;
      const d = store();
      return d ? JSON.stringify(d) : '';
    },
    /** { title, artist } of the open tab. */
    meta() {
      let o = null;
      try { o = window.__ugProMeta ? JSON.parse(window.__ugProMeta) : null; } catch (e) {}
      if (o && o.name) return JSON.stringify({ title: String(o.name), artist: String(o.artist || '') });
      const t = dig(store(), ['store', 'page', 'data', 'tab']) || {};
      return JSON.stringify({ title: String(t.song_name || document.title || ''), artist: String(t.artist_name || '') });
    },
    /**
     * YouTube videos UG found for this song (its video panel searches "<artist> <song>", "... live", "... cover",
     * "... guitar lesson"; the app keeps those answers as the page loads them). The plain search comes first:
     * its top hit is usually the original recording. -> [{ id, title, thumb, plain }]
     */
    videos() {
      const out = [], seen = new Set();
      const lists = (window.__ugVideos || []).map((v) => {
        let q = ''; try { q = new URL(v.url, location.href).searchParams.get('q') || ''; } catch (e) {}
        let items = []; try { items = JSON.parse(v.text).items || []; } catch (e) {}
        return { plain: !/\b(live|cover|lesson|tutorial|acoustic|karaoke)\b/i.test(q), items };
      }).sort((a, b) => b.plain - a.plain);
      for (const l of lists) for (const it of l.items) {
        const id = it && it.id && it.id.videoId;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const sn = it.snippet || {};
        out.push({ id, title: String(sn.title || id), thumb: String(((sn.thumbnails || {}).medium || {}).url || ''), plain: l.plain });
      }
      // a video the page shows right now (an embed with its id in the address) goes first
      for (const f of document.querySelectorAll('iframe[src*="youtube"]')) {
        const m = /\/embed\/([\w-]{11})/.exec(f.src);
        if (m && !seen.has(m[1])) { seen.add(m[1]); out.unshift({ id: m[1], title: 'Video on this page', thumb: '', plain: true }); }
      }
      // ahead of all: the recording the tab itself is synced to. Official tabs name it in their page data
      // (tab_view.lyrics_lines.youtube_id), so it's there without scrolling to UG's video section.
      const own = [], found = new Set();
      const scan = (o, depth) => {
        if (!o || typeof o !== 'object' || depth > 8) return;
        for (const [k, v] of Object.entries(o)) {
          if (/^youtube_ids?$/.test(k)) for (const x of [].concat(v || [])) {
            if (typeof x === 'string' && /^[\w-]{11}$/.test(x) && !found.has(x)) { found.add(x); own.push(x); }
          } else if (v && typeof v === 'object') scan(v, depth + 1);
        }
      };
      scan(dig(store(), ['store', 'page', 'data', 'tab_view']), 0);
      try { scan(window.__ugProMeta ? JSON.parse(window.__ugProMeta) : null, 0); } catch (e) {}
      const t = dig(store(), ['store', 'page', 'data', 'tab']) || {};
      const name = [t.artist_name, t.song_name].filter(Boolean).join(' – ') || 'This song';
      own.reverse().forEach((id, i) => {
        const at = out.findIndex((v) => v.id === id);
        const known = at >= 0 ? out.splice(at, 1)[0] : null;
        out.unshift(known || { id, title: name + (own.length > 1 && i < own.length - 1 ? ' (another version)' : ' (the recording this tab follows)'),
          thumb: 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg', plain: true });
      });
      return JSON.stringify(out.slice(0, 12));
    },
    /** My Tabs -> { tabs: [{ title, artist, url, type, id }], reason, url, signedIn } */
    library() {
      const d = store();
      const signedIn = !!(dig(d, ['store', 'user', 'id']) || dig(d, ['config', 'user', 'id']));
      let items = dig(d, ['store', 'page', 'data', 'list', 'list']);
      if (!Array.isArray(items)) items = dig(d, ['store', 'page', 'data', 'list']);
      let tabs = Array.isArray(items) ? items.filter((x) => x && x.song_url).map((x) => ({
        title: String(x.song_name || ''), artist: String(x.band_name || ''), url: String(x.song_url),
        type: String(x.type || ''), id: Number(x.tab_id) || 0 })) : [];
      let reason = tabs.length ? 'ok' : !d ? 'no-store' : !signedIn ? 'signed-out' : 'no-list';
      if (!tabs.length) { // another page layout: take the tab links on the page
        const seen = new Set();
        for (const a of document.querySelectorAll('a[href*="tabs.ultimate-guitar.com/tab/"]')) {
          const url = a.href.split('?')[0];
          if (seen.has(url) || !/\/tab\/[^/]+\/[^/]+-\d+$/.test(url)) continue;
          seen.add(url);
          const m = /\/tab\/([^/]+)\/(.+)-(chords|tabs|official|ukulele|bass|guitar-pro|power|video|pro|drums)?-?(\d+)$/.exec(url) || [];
          const nice = (s) => (s || '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
          tabs.push({ title: (a.textContent || '').trim() || nice(m[2]), artist: nice(m[1]), url,
            type: m[3] ? nice(m[3]) : '', id: Number(m[4]) || 0 });
        }
        if (tabs.length) reason = 'links';
      }
      return JSON.stringify({ tabs, reason, url: location.href, signedIn });
    },
  };
})();
"""#
