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

    /// Songs made from (or attached to) a tab, by the tab's address. The tab saved with a song names its page
    /// ("url" in the reader's bundle); older songs are matched by their "Song - Artist" name.
    static func songsByTab(_ tabs: [UGTab]) -> [String: Song] {
        var out: [String: Song] = [:]
        let songs = SongLibrary.all()
        for s in songs where s.hasTab {
            guard let data = try? Data(contentsOf: s.tabURL),
                  let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let url = o["url"] as? String else { continue }
            out[url.components(separatedBy: "?")[0]] = s
        }
        let byName = Dictionary(songs.map { ($0.title.lowercased(), $0) }, uniquingKeysWith: { a, _ in a })
        for t in tabs where out[t.url] == nil {
            if let s = byName[SongLibrary.safeName("\(t.title) - \(t.artist)").lowercased()] { out[t.url] = s }
        }
        return out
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
    /// Opened from My Tabs to make a song: read the tab as soon as its data is in and open Use this tab.
    var autoUse = false
    @State private var model = UGBrowserModel()
    @State private var note: String?
    @State private var picked: UGPicked?
    @State private var waited = false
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
            .onChange(of: model.loads) {
                // the first time the tab's page is in: wait for its chord data, then open Use this tab
                guard autoUse, !waited, model.onTab, let web = model.web else { return }
                waited = true
                note = "Reading the tab…"
                waitForTab(web, tries: 24)
            }
            .overlay(alignment: .bottom) {
                if let note {
                    Text(note).padding(.horizontal, 14).padding(.vertical, 9)
                        .background(.regularMaterial, in: Capsule()).padding(.bottom, 24)
                        .onTapGesture { self.note = nil }
                }
            }
    }

    /// Polls the page (every half second) until its chords are in: an ordinary tab has them as it loads, an
    /// Official tab once the page has fetched its timed chords. Some pages fetch those only when the tab is in view,
    /// so the page is scrolled a little along the way. Then reads it, chords or not.
    private func waitForTab(_ web: WKWebView, tries: Int) {
        withReader(web) {
            web.evaluateJavaScript("window.__ugReader.status ? window.__ugReader.status() : '{\"ready\":true}'") { result, _ in
                let st = (result as? String).flatMap { $0.data(using: .utf8) }.flatMap { try? JSONDecoder().decode(UGStatus.self, from: $0) }
                let ready = st?.ready ?? false
                // an ordinary tab with no chords at all won't get any: don't wait long for it
                let giveUp = tries <= 1 || (st.map { !$0.official && tries < 20 } ?? false)
                if ready || giveUp { note = nil; useTab(); return }
                if tries == 18 || tries == 12 { web.evaluateJavaScript("window.scrollBy(0, Math.round(innerHeight * 0.6));0") }
                if tries == 6 { web.evaluateJavaScript("window.scrollTo(0, 0);0") }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { waitForTab(web, tries: tries - 1) }
            }
        }
    }

    private func useTab() {
        guard let web = model.web else { return }
        withReader(web) {
            let js = "JSON.stringify({ tab: window.__ugReader.tab(), meta: window.__ugReader.meta ? JSON.parse(window.__ugReader.meta()) : {}, videos: window.__ugReader.videos ? JSON.parse(window.__ugReader.videos()) : [], status: window.__ugReader.status ? JSON.parse(window.__ugReader.status()) : null })"
            web.evaluateJavaScript(js) { result, _ in
                saveDebug(web)
                guard let text = result as? String, let data = text.data(using: .utf8),
                      let r = try? JSONDecoder().decode(UGPicked.Read.self, from: data), !r.tab.isEmpty else {
                    note = "This page has no chords to use. Open a Chords or Official tab."; return
                }
                picked = UGPicked(data: r.tab, title: r.meta.title ?? "", artist: r.meta.artist ?? "", videos: r.videos,
                                  status: r.status, url: web.url?.absoluteString.components(separatedBy: "?")[0] ?? "")
            }
        }
    }

    /// Keeps what the page held when a tab was read (Documents/ug-debug/<tab>.json, newest 20), so a tab that
    /// reads wrong can be looked at later.
    private func saveDebug(_ web: WKWebView) {
        web.evaluateJavaScript("window.__ugReader.debug ? window.__ugReader.debug() : ''") { result, _ in
            guard let text = result as? String, !text.isEmpty else { return }
            let dir = SongLibrary.folder.appendingPathComponent("ug-debug")
            let fm = FileManager.default
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            let name = SongLibrary.safeName(web.url?.lastPathComponent ?? "tab")
            try? text.write(to: dir.appendingPathComponent(name + ".json"), atomically: true, encoding: .utf8)
            let old = ((try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [])
                .sorted { a, b in
                    let d = { (u: URL) in (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
                    return d(a) > d(b)
                }
            for u in old.dropFirst(20) { try? fm.removeItem(at: u) }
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

/// A tab opened from My Tabs: to make a song from it, or just to look at it.
struct UGRoute: Hashable, Identifiable {
    var tab: UGTab
    var make: Bool
    var id: String { tab.url + (make ? "#make" : "") }
}

/// What an open tab has so far (ug-reader.js status()).
struct UGStatus: Decodable, Hashable {
    var official: Bool
    var proMeta: Bool
    var chords: Int
    var syllables: Int
    var lines: Int
    var ready: Bool
}

struct UGLibraryRead: Decodable {
    var tabs: [UGTab]
    var reason: String
    var url: String
    var signedIn: Bool
}

/// Your imported tabs, searchable. A tap makes a song from the tab: the tab opens, the app reads it and offers
/// Make this song (with the recording picked). A tab you've already made a song from opens that song; the
/// eye button just shows the tab.
struct UGLibraryView: View {
    var onUseTab: (String) -> Void
    var onOpenSong: (Song) -> Void = { _ in }
    @State private var tabs = UGLibrary.load()
    @State private var made: [String: Song] = [:]
    @State private var query = ""
    @State private var kind = "All"
    @State private var route: UGRoute?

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
            Section {
                ForEach(shown) { t in
                    Button {
                        if let s = made[t.url] { onOpenSong(s) } else { route = UGRoute(tab: t, make: true) }
                    } label: { row(t, made: made[t.url] != nil) }
                    .contextMenu {
                        Button { route = UGRoute(tab: t, make: true) } label: {
                            Label(made[t.url] == nil ? "Make a song" : "Make the song again", systemImage: "pianokeys")
                        }
                        Button { route = UGRoute(tab: t, make: false) } label: { Label("Just show the tab", systemImage: "eye") }
                    }
                }
            } footer: {
                Text("Tap a tab to make it a song: it opens, the app reads its chords and lyrics, and your Mac makes the song from its recording. Songs you've made have a check and open straight away. Touch and hold a tab for more.")
            }
        }
        .searchable(text: $query, prompt: "Song or artist")
        .navigationTitle("My Tabs (\(tabs.count))")
        .navigationDestination(item: $route) { r in
            UltimateGuitarView(start: URL(string: r.tab.url) ?? ugHome, onUseTab: onUseTab, onOpenSong: onOpenSong, autoUse: r.make)
        }
        .onAppear { tabs = UGLibrary.load(); made = UGLibrary.songsByTab(tabs) }
    }

    private func row(_ t: UGTab, made: Bool) -> some View {
        HStack {
            VStack(alignment: .leading) {
                Text(t.title).foregroundStyle(.primary)
                Text("\(t.artist) · \(t.type)").font(.footnote).foregroundStyle(.secondary)
            }
            Spacer()
            if made {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(Color(red: 0.18, green: 0.9, blue: 0.77))
                    .accessibilityLabel("Song made")
            }
        }
        .contentShape(Rectangle())
    }
}

@Observable final class UGBrowserModel {
    weak var web: WKWebView?
    var title = ""
    var canGoBack = false
    var onTab = false
    var afterLoad: (() -> Void)?
    /// Counts finished page loads (views watch it to act once a page is in).
    var loads = 0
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
            model.loads += 1
            if let next = model.afterLoad { model.afterLoad = nil; DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: next) }
        }
    }
}

/// Runs in the UG page before its own scripts. Official tabs load their chords and timed lyrics with a request to
/// api-web…/v1/tab/pro/meta; this keeps a copy of that answer (the page's own request, nothing extra is fetched).
let ugCaptureJS = """
(() => {
  const keep = (url, text) => {
    // what the page asked UG for (for ug-debug); and an Official tab's timed chords, from pro/meta or any other
    // answer of UG's that carries the same "lyrics" markup (the iPad version of the page may ask differently)
    try { (window.__ugApi = window.__ugApi || []).push(String(url).slice(0, 200) + ' ' + (text ? text.length : 0)); } catch (e) {}
    if (!text || text[0] !== '{') return;
    if (/\\/tab\\/pro\\/meta/.test(url)) window.__ugProMeta = text;
    else if (!window.__ugProMeta && /"lyrics"\\s*:\\s*"/.test(text) && /\\[(ch|syllable)[\\]\\s]/.test(text)) {
      try { const o = JSON.parse(text); const p = o && (typeof o.lyrics === 'string' ? o : o.data || o.tab || null);
        if (p && typeof p.lyrics === 'string') window.__ugProMeta = JSON.stringify(p); } catch (e) {}
    }
    // UG's video panel searches YouTube for this song: keep the answers (the first plain search is the recording)
    if (/\\/tab\\/video\\/youtube/.test(url) && text && text[0] === '{') (window.__ugVideos = window.__ugVideos || []).push({ url, text });
  };
  const f = window.fetch;
  if (f) window.fetch = function (input, init) {
    return f.apply(this, arguments).then((r) => {
      try { const u = typeof input === 'string' ? input : input.url; if (/ultimate-guitar\\.com|^\\//.test(u) && !/\\/static\\//.test(u)) r.clone().text().then((t) => keep(u, t)); } catch (e) {}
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
    this.addEventListener('load', () => { try { if (!this.responseType || this.responseType === 'text') keep(String(u), this.responseText); } catch (e) {} });
    return open.apply(this, arguments);
  };
})();
"""

/// Built-in copy of docs/player/ug-reader.js (used when the player site can't be reached). Keep the two the same.
let ugReaderJS = #"""
// Runs inside Ultimate Guitar pages in the iPad app's UG browser (UltimateGuitarView.swift fetches this file from
// the player's site, so fixes reach the app without reinstalling it; the app keeps a built-in copy as a fallback).
// Defines window.__ugReader = { tab(), status(), meta(), videos(), library(), debug() }; each returns a JSON string.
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
    version: 4,
    /**
     * The open tab's data, as one JSON bundle for the player (docs/player/import-ug.js readUG):
     * { kind: 'ug-bundle', proMeta (an Official tab's timed JSON, captured as the page loaded, or null),
     *   page: { tab, tab_view } (the page's own data, trimmed to what the player reads), url }.
     */
    tab() {
      let pro = null;
      try { pro = window.__ugProMeta ? JSON.parse(window.__ugProMeta) : null; } catch (e) {}
      const d = store();
      const data = dig(d, ['store', 'page', 'data']) || {};
      const tv = data.tab_view || {};
      if (!pro && !data.tab && !tv.wiki_tab) return '';
      const page = { tab: data.tab || null, tab_view: { meta: tv.meta || null, wiki_tab: tv.wiki_tab || null,
        lyrics_lines: tv.lyrics_lines || null, strummings: tv.strummings || null } };
      return JSON.stringify({ kind: 'ug-bundle', proMeta: pro, page, url: location.href });
    },
    /**
     * What the open tab has so far (the app waits on this before reading it):
     * { official, proMeta, wiki, chords (count), lyrics (timed lines), ready }.
     */
    status() {
      let pro = null;
      try { pro = window.__ugProMeta ? JSON.parse(window.__ugProMeta) : null; } catch (e) {}
      const data = dig(store(), ['store', 'page', 'data']) || {};
      const tv = data.tab_view || {};
      const type = String((data.tab || {}).type || '');
      const content = String((pro && pro.lyrics) || (tv.wiki_tab && tv.wiki_tab.content) || '');
      const chords = (content.match(/\[ch[\]\s]/g) || []).length;
      const syl = (content.match(/\[syllable/g) || []).length;
      const lines = ((tv.lyrics_lines || {}).lyrics || []).length;
      return JSON.stringify({ official: /official/i.test(type), type, proMeta: !!pro, wiki: !!(tv.wiki_tab && tv.wiki_tab.content),
        chords, syllables: syl, lines, ready: chords > 0 });
    },
    /** For finding out why a tab reads wrong: what the page asked UG's servers for, and what it shows. */
    debug() {
      const data = dig(store(), ['store', 'page', 'data']) || {};
      const tv = data.tab_view || {};
      const res = (performance.getEntriesByType ? performance.getEntriesByType('resource') : [])
        .map((r) => r.name).filter((u) => /ultimate-guitar\.com\/(?!static)/.test(u)).slice(0, 80);
      return JSON.stringify({ url: location.href, ua: navigator.userAgent, platform: navigator.platform,
        captured: window.__ugApi || [], resources: res, storeKeys: Object.keys(data), tabViewKeys: Object.keys(tv),
        tab: data.tab || null, meta: tv.meta || null, lyricsLines: tv.lyrics_lines || null,
        wikiTab: tv.wiki_tab ? Object.keys(tv.wiki_tab) : null, xtz: data.xtz_player_mode, best_pro_tab_url: data.best_pro_tab_url,
        text: (document.body && document.body.innerText || '').slice(0, 6000) });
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
