import AVFoundation
import SwiftUI
import WebKit

/// The web player in a WKWebView, with Web MIDI supplied by CoreMIDI (see MIDIBridge and webMIDIShim).
/// This app build, shown in the player's header. Bump it with every change to the app.
let appBuild = "2026.12.28-16"

struct PlayerWebView: UIViewRepresentable {
    let url: URL
    let reloadToken: UUID
    /// A song made on the device, to open in the player with its backing tracks. Changing the UUID opens it.
    var song: (id: UUID, song: Song, autoResume: Bool)? = nil
    /// A tab from the Ultimate Guitar browser (its page data). Changing the UUID opens the player's Chords dialog with it.
    var ugTab: (id: UUID, data: String)? = nil
    var onBluetoothRequest: () -> Void
    /// The page's own "Make MIDI" link opens the app's Make MIDI sheet instead of the web form.
    var onMakeMIDI: () -> Void = {}
    /// The header's Songs button: where it is on screen (window coordinates), for the drawer's close button.
    var onSongsButton: (CGRect) -> Void = { _ in }
    /// The app's settings sheet: only for an older player page (newer ones show App settings in their own drawer).
    var onSettings: () -> Void = {}
    /// App settings in the player's drawer: "reload" (Reload the player) and "spike" (Test on-device stem split).
    var onAppAction: (String) -> Void = { _ in }
    /// Called with false when the page loaded is an older player without the title/gear buttons (so the app
    /// shows its own), true once the page says it has them.
    var onPageUI: (Bool) -> Void = { _ in }
    /// The player page couldn't load (no internet, …): the reason, or nil once it has loaded.
    var onLoadFailed: (String?) -> Void = { _ in }
    /// The First-Look preview asked to search Ultimate Guitar for a chord tab for the open song.
    var onFindTab: (String) -> Void = { _ in }

    func makeCoordinator() -> Coordinator {
        Coordinator(onBluetoothRequest: onBluetoothRequest, onMakeMIDI: onMakeMIDI, onSettings: onSettings, onPageUI: onPageUI,
                    onLoadFailed: onLoadFailed, onAppAction: onAppAction,
                    onSongsButton: onSongsButton, onFindTab: onFindTab)
    }

    /// Allows only http(s) URLs with a non-empty host (rejects javascript:, file:, data:, etc.).
    static func isValidPlayerURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              let host = url.host, !host.isEmpty else { return false }
        return true
    }

    static func validatedURL(_ url: URL) -> URL {
        isValidPlayerURL(url) ? url : URL(string: defaultPlayerURL)!
    }

    /// Always the current player: clear the player site's cached scripts on every load (launch and Reload), not just
    /// the page, so a player update on GitHub Pages arrives without restarting the app. Only the player's own site:
    /// Tone.js and the MIDI reader come from fixed-version CDN addresses that never change, so they stay cached and
    /// the player opens without downloading them again.
    static func load(_ webView: WKWebView, _ url: URL) {
        let safeURL = validatedURL(url)
        let go: () -> Void = { _ = webView.load(URLRequest(url: safeURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)) }
        let store = WKWebsiteDataStore.default(), types: Set<String> = [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache]
        let host = safeURL.host ?? ""
        store.fetchDataRecords(ofTypes: types) { records in
            // if no record looks like the player's site (WebKit names them by domain), clear them all, as before
            let mine = records.filter { host == $0.displayName || host.hasSuffix("." + $0.displayName) }
            store.removeData(ofTypes: types, for: mine.isEmpty ? records : mine, completionHandler: go)
        }
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let scripts = config.userContentController
        scripts.addUserScript(WKUserScript(source: webMIDIShim, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // the player shows this next to its own version, so you can tell which build is installed
        let willOpen = SongLibrary.lastOpenedSong() != nil
        let macReady = MacLink.on && !(UserDefaults.standard.string(forKey: "backend") ?? "").trimmingCharacters(in: .whitespaces).isEmpty
        let hearsWell = SungWords.good || macReady
        scripts.addUserScript(WKUserScript(source: "window.__appBuild = '\(appBuild)'; window.__appCanSplit = true; window.__appCanMic = true; window.__appHearsWell = \(hearsWell); window.__appCanFreePlay = true; window.__nativePiano = \(NativePiano.shared.on); window.__appDevice = '\(thisDevice)'; window.__appWillOpenSong = \(willOpen);", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        scripts.add(context.coordinator, name: "midi")

        let webView = WKWebView(frame: .zero, configuration: config)
        #if DEBUG
        webView.isInspectable = true // Safari > Develop on a Mac can debug the page
        #endif
        webView.allowsLinkPreview = false // long press is the note editor, not a preview
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        // no pinch or double-tap zoom: taps on the keys must stay taps
        webView.scrollView.minimumZoomScale = 1
        webView.scrollView.maximumZoomScale = 1
        webView.scrollView.pinchGestureRecognizer?.isEnabled = false
        webView.scrollView.delegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator // lets the player hear an acoustic piano through the mic without asking every time
        context.coordinator.webView = webView
        context.coordinator.connectSync()
        let safeURL = Self.validatedURL(url)
        context.coordinator.loaded = (safeURL, reloadToken)
        Self.load(webView, safeURL)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if let song, context.coordinator.songID != song.id {
            context.coordinator.songID = song.id
            context.coordinator.open(song.song, autoResume: song.autoResume)
        }
        if let ugTab, context.coordinator.ugID != ugTab.id {
            context.coordinator.ugID = ugTab.id
            context.coordinator.openUG(ugTab.data)
        }
        let safeURL = Self.validatedURL(url)
        guard context.coordinator.loaded?.0 != safeURL || context.coordinator.loaded?.1 != reloadToken else { return }
        context.coordinator.loaded = (safeURL, reloadToken)
        context.coordinator.reopenAfterLoad = context.coordinator.current != nil
        Self.load(webView, safeURL)
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "midi")
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.scrollView.delegate = nil
        coordinator.cleanup()
    }

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, UIScrollViewDelegate {
        private func isTrustedOrigin(_ origin: WKSecurityOrigin) -> Bool {
            guard let expected = loaded?.0 ?? URL(string: defaultPlayerURL),
                  let expectedHost = expected.host?.lowercased(),
                  let expectedScheme = expected.scheme?.lowercased(),
                  expectedScheme == "https" || expectedScheme == "http" else { return false }
            guard origin.protocol.lowercased() == expectedScheme,
                  origin.host.lowercased() == expectedHost else { return false }
            let defaultPort = expectedScheme == "https" ? 443 : 80
            let expectedPort = expected.port ?? defaultPort
            let originPort = origin.port == 0 ? defaultPort : origin.port
            return originPort == expectedPort
        }

        /// "Listen with mic" in the player (hearing an acoustic piano): iOS asks once for the microphone (the app's
        /// NSMicrophoneUsageDescription); the page itself doesn't need to ask again on every launch.
        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                     type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            if type == .microphone && frame.isMainFrame && isTrustedOrigin(origin) {
                decisionHandler(.grant)
            } else {
                decisionHandler(.deny)
            }
        }

        weak var webView: WKWebView?
        var loaded: (URL, UUID)?
        var songID: UUID?
        var ugID: UUID?
        let bridge = MIDIBridge()
        let onBluetoothRequest: () -> Void
        let onMakeMIDI: () -> Void
        let onSettings: () -> Void
        let onPageUI: (Bool) -> Void
        let onLoadFailed: (String?) -> Void
        let onAppAction: (String) -> Void
        let onSongsButton: (CGRect) -> Void
        let onFindTab: (String) -> Void
        var pageHasUI = false
        private var wakeObserver: NSObjectProtocol?
        private var pianoObserver: UUID?

        init(onBluetoothRequest: @escaping () -> Void, onMakeMIDI: @escaping () -> Void, onSettings: @escaping () -> Void,
             onPageUI: @escaping (Bool) -> Void, onLoadFailed: @escaping (String?) -> Void, onAppAction: @escaping (String) -> Void,
             onSongsButton: @escaping (CGRect) -> Void, onFindTab: @escaping (String) -> Void) {
            self.onAppAction = onAppAction
            self.onSongsButton = onSongsButton
            self.onFindTab = onFindTab
            self.onPageUI = onPageUI
            self.onLoadFailed = onLoadFailed
            self.onBluetoothRequest = onBluetoothRequest
            self.onMakeMIDI = onMakeMIDI
            self.onSettings = onSettings
            super.init()
            bridge.onSources = { [weak self] sources in
                guard let data = try? JSONSerialization.data(withJSONObject: sources),
                      let json = String(data: data, encoding: .utf8) else { return }
                self?.webView?.evaluateJavaScript("window.__nativeMIDI && window.__nativeMIDI.sources(\(json))")
            }
            bridge.onDestinations = { [weak self] list in
                guard let data = try? JSONSerialization.data(withJSONObject: list),
                      let json = String(data: data, encoding: .utf8) else { return }
                self?.webView?.evaluateJavaScript("window.__nativeMIDI && window.__nativeMIDI.destinations && window.__nativeMIDI.destinations(\(json))")
            }
            bridge.onMessages = { [weak self] batch in
                // Free play with Keys in the background: the app sounds the notes (NativePiano); the page only hears
                // keys let go, so none stays lit when you come back
                var batch = batch
                if UIApplication.shared.applicationState == .background {
                    batch = batch.filter { !($0.1.count > 2 && $0.1[0] & 0xF0 == 0x90 && $0.1[2] > 0) }
                    if batch.isEmpty { return }
                }
                // one JavaScript call per CoreMIDI callback (a chord arrives together), not one per note
                let calls = batch.map { source, bytes in
                    "m.receive(\(source),[\(bytes.map(String.init).joined(separator: ","))]);"
                }.joined()
                self?.webView?.evaluateJavaScript("(m=>{if(m){\(calls)}})(window.__nativeMIDI)", completionHandler: nil)
            }
            // the sound was turned back on (AudioWake): the page resumes its audio contexts
            wakeObserver = NotificationCenter.default.addObserver(forName: AudioWake.note, object: nil, queue: .main) { [weak self] _ in
                self?.webView?.evaluateJavaScript("window.__resumeAudio && window.__resumeAudio()", completionHandler: nil)
            }
            // Free play turned on or off (the player's switch or the app's pill): the page keeps quiet for keyboard notes
            pianoObserver = NativePiano.shared.addChangeObserver { [weak self] on in
                if on { self?.bridge.start() }
                self?.sendAppState()
            }
        }

        func cleanup() {
            if let obs = wakeObserver {
                NotificationCenter.default.removeObserver(obs)
                wakeObserver = nil
            }
            if let id = pianoObserver {
                NativePiano.shared.removeChangeObserver(id)
                pianoObserver = nil
            }
        }

        deinit {
            cleanup()
        }

        var current: Song?
        var splitting: Song?

        /// iCloud sync reads and writes the page's localStorage (settings, edits, progress) through this web view.
        func connectSync() {
            let sync = CloudSync.shared
            sync.readPage = { [weak self] done in
                // only the real player's storage (a player address pointing at the Mac has its own, mostly empty, storage)
                guard let wv = self?.webView, self?.pageHasUI == true, wv.url?.host == URL(string: defaultPlayerURL)?.host else { return done(nil) }
                wv.callAsyncJavaScript("return JSON.stringify(Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])))",
                                       arguments: [:], in: nil, in: .page) { result in
                    guard case .success(let v) = result, let str = v as? String, let data = str.data(using: .utf8),
                          let dict = try? JSONSerialization.jsonObject(with: data) as? [String: String] else { return done(nil) }
                    done(dict)
                }
            }
            sync.writePage = { [weak self] set, done in
                guard let wv = self?.webView, wv.url?.host == URL(string: defaultPlayerURL)?.host else { return done(false) }
                let args: [String: Any] = ["set": set.mapValues { $0 as Any? ?? NSNull() }]
                wv.callAsyncJavaScript("for (const [k, v] of Object.entries(set)) { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } return true",
                                       arguments: args, in: nil, in: .page) { result in
                    if case .success = result { done(true) } else { done(false) }
                }
            }
            sync.reloadPage = { [weak self] in
                guard let self, let wv = self.webView, let url = self.loaded?.0 else { return }
                PlayerWebView.load(wv, url)
            }
            sync.songOpen = { [weak self] in self?.current != nil }
            sync.onStatus = { [weak self] in self?.sendAppState() }
        }

        nonisolated static func backingTracks(_ song: Song) -> [String: String] {
            var tracks: [String: String] = [:]
            for (name, url) in song.backing { tracks[name] = (try? Data(contentsOf: url))?.base64EncodedString() }
            return tracks
        }

        /// The player's "Split into instruments" (Mix, on a song that only has the whole recording): Demucs splits the
        /// saved recording into vocals, drums, bass, guitar, piano and other here, then the mixer gets them. The notes
        /// stay as they are.
        func split(title: String) {
            guard splitting == nil, let song = current, song.title == title, SplitParts.canSplit(song) else { return }
            splitting = song
            let fast = UserDefaults.standard.bool(forKey: "fastModels")
            let report = { [weak self] (js: String) in DispatchQueue.main.async { self?.webView?.evaluateJavaScript(js) } }
            let titleJS = (try? String(data: JSONSerialization.data(withJSONObject: [title]), encoding: .utf8)) ?? "[\"\"]"
            Task.detached(priority: .userInitiated) { [weak self] in
                var last = -1
                do {
                    let parts = try await SplitParts.split(song, fast: fast) { p in
                        let pct = Int(p * 100)
                        if pct != last { last = pct; report("window.__splitProgress && window.__splitProgress(\(titleJS)[0], \(p))") }
                    }
                    let tracks = parts ? Self.backingTracks(song) : [:]
                    await MainActor.run { [weak self] in
                        guard let self else { return }
                        self.splitting = nil
                        guard parts else { report("window.__splitDone && window.__splitDone(\(titleJS)[0], 'This song is too long to split on the \(thisDevice).')"); return }
                        guard self.current?.id == song.id else { return }
                        self.webView?.callAsyncJavaScript("if (window.__player.setBacking) await window.__player.setBacking(tracks); window.__splitDone && window.__splitDone(title, '')",
                                                          arguments: ["tracks": tracks, "title": title], in: nil, in: .page) { _ in }
                    }
                } catch {
                    await MainActor.run { [weak self] in self?.splitting = nil }
                    let msg = (try? String(data: JSONSerialization.data(withJSONObject: [error.localizedDescription]), encoding: .utf8)) ?? "[\"\"]"
                    report("window.__splitDone && window.__splitDone(\(titleJS)[0], \(msg)[0])")
                }
            }
        }

        /// Hands the MIDI bytes to the page's own file loader (window.__player in docs/player/app.js),
        /// then the backing tracks (vocals, band, song and the separated parts) as base64 m4a. Pages from before backing
        /// tracks existed have no setBacking and just get the MIDI.
        var lrclibTried: Set<String> = []

        func open(_ song: Song, autoResume: Bool = false) {
            current = song
            CloudSync.shared.kick()
            SongLibrary.markPlayed(song)
            // reading and encoding the recordings (tens of MB for a song split into parts) happens off the main
            // thread, so the Songs sheet closes and the app stays responsive meanwhile
            Task.detached(priority: .userInitiated) { [weak self] in
                guard let midi = try? Data(contentsOf: song.midiURL) else { return }
                let tracks = Self.backingTracks(song)
                let tab = (try? String(contentsOf: song.tabURL, encoding: .utf8)) ?? ""
                var captions = (try? String(contentsOf: song.captionsURL, encoding: .utf8)) ?? ""
                if YouTubeDirect.captionsMismatchTitle(captions, title: song.title) {
                    captions = ""
                    try? FileManager.default.removeItem(at: song.captionsURL)
                }
                await MainActor.run { [weak self] in
                    guard let self, self.current?.id == song.id else { return } // another song was picked meanwhile
                    self.send(song, midi: midi, tracks: tracks, tab: tab, captions: captions, autoResume: autoResume)
                    if tab.isEmpty && captions.isEmpty && tracks["vocals"] != nil {
                        self.backfillLRCLIB(for: song)
                    }
                }
            }
        }

        private func backfillLRCLIB(for song: Song) {
            guard !lrclibTried.contains(song.name) else { return }
            lrclibTried.insert(song.name)
            let songURL = song.backingURL("song")
            Task.detached(priority: .utility) { [weak self] in
                var duration: Double?
                if let file = try? AVAudioFile(forReading: songURL), file.processingFormat.sampleRate > 0 {
                    duration = Double(file.length) / file.processingFormat.sampleRate
                }
                guard let data = await YouTubeDirect.fetchLRCLIB(title: song.title, seconds: duration),
                      let text = String(data: data, encoding: .utf8) else { return }
                try? data.write(to: song.captionsURL, options: .atomic)
                await MainActor.run {
                    guard let self, self.current?.name == song.name else { return }
                    self.webView?.callAsyncJavaScript(
                        "if (window.__player && window.__player.setCaptions) window.__player.setCaptions(captions);",
                        arguments: ["captions": text], in: nil, in: .page) { _ in }
                }
            }
        }

        private func send(_ song: Song, midi: Data, tracks: [String: String], tab: String, captions: String, autoResume: Bool) {
            let canRewrite = Pipeline.canRewrite(song)
            let js = """
            for (let i = 0; !window.__player && i < 100; i++) await new Promise((ok) => setTimeout(ok, 100)); // page still starting
            window.__appCanRewrite = !!canRewrite;
            const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            await window.__player.show(await window.__player.openFile(name, bytes), { autoResume });
            if (captions && window.__player.setCaptions) window.__player.setCaptions(captions);
            if (window.__player.setBacking) await window.__player.setBacking(tracks);
            if (tab && window.__player.setSheet) window.__player.setSheet(tab, { keep: true });
            """
            webView?.callAsyncJavaScript(js, arguments: ["b64": midi.base64EncodedString(), "name": song.name, "tracks": tracks, "tab": tab, "captions": captions, "autoResume": autoResume, "canRewrite": canRewrite],
                                         in: nil, in: .page) { result in
                if case .failure(let e) = result { print("player open failed:", e) }
            }
        }

        /// Hands an Ultimate Guitar tab to the player's Chords dialog (window.__player.openUG in docs/player/app.js).
        func openUG(_ data: String) {
            let js = """
            if (!window.__player || !window.__player.openUG) throw new Error('Reload the player to get Ultimate Guitar support.');
            return JSON.stringify(window.__player.openUG(data));
            """
            webView?.callAsyncJavaScript(js, arguments: ["data": data], in: nil, in: .page) { result in
                if case .failure(let e) = result { print("player openUG failed:", e) }
            }
        }

        /// Keeps the web view on the player: a tap on a link to the site's web Make MIDI page
        /// (…/midi_maker/ or index.html, same host as the player) opens the native sheet instead.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard action.navigationType == .linkActivated, action.targetFrame?.isMainFrame ?? true,
                  let url = action.request.url, url.host == webView.url?.host,
                  url.path.hasSuffix("/") || url.path.hasSuffix("/index.html") else {
                return decisionHandler(.allow)
            }
            decisionHandler(.cancel)
            onMakeMIDI()
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { nil }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            failed(error)
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
        private func failed(_ error: Error) {
            let e = error as NSError
            if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return } // a newer load took over
            onLoadFailed(e.localizedDescription)
        }

        /// The page's process can be killed when the iPad runs short of memory (seen in its jetsam reports while a song
        /// was being made): load it again and reopen the song that was showing, so the player comes back by itself
        /// (its "Continue where you left off" pill then offers the spot you were at).
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            reopenAfterLoad = current != nil
            AudioWake.activateSession() // the page's audio went with its process: make sure the new one can play
            if let url = loaded?.0 { PlayerWebView.load(webView, url) }
        }
        var reopenAfterLoad = false

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { pageHasUI = false }

        /// An older player page never says "appUI": then the app shows its own Songs and settings buttons.
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            onLoadFailed(nil)
            sendAppState()
            if reopenAfterLoad, let song = current {
                reopenAfterLoad = false
                if FileManager.default.fileExists(atPath: song.midiURL.path) { open(song, autoResume: true) }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
                guard let self, !self.pageHasUI else { return }
                self.onPageUI(false)
            }
        }

        /// The App section of the player's settings drawer shows these.
        func sendAppState() {
            let d = UserDefaults.standard
            let st: [String: Any] = ["useMac": d.bool(forKey: MacLink.key), "playerURL": d.string(forKey: "playerURL") ?? defaultPlayerURL,
                                     "icloud": CloudSync.enabled, "icloudState": CloudSync.shared.status,
                                     "freePlay": NativePiano.shared.on]
            guard let data = try? JSONSerialization.data(withJSONObject: st), let json = String(data: data, encoding: .utf8) else { return }
            webView?.evaluateJavaScript("window.__appState && window.__appState(\(json))")
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, isTrustedOrigin(message.frameInfo.securityOrigin) else { return }
            if let m = message.body as? [String: Any], m["type"] as? String == "out" {
                // [[destination id, [bytes…]], …] gathered by the page in one go (a chord is one hop)
                for item in m["batch"] as? [[Any]] ?? [] {
                    guard item.count == 2, let id = (item[0] as? NSNumber)?.intValue,
                          let bytes = (item[1] as? [NSNumber])?.map({ UInt8(truncatingIfNeeded: $0.intValue) }) else { continue }
                    bridge.send(to: id, bytes: bytes)
                }
                return
            }
            if let m = message.body as? [String: Any], m["type"] as? String == "theme" {
                UserDefaults.standard.set((m["light"] as? Bool) ?? false, forKey: KeysTheme.lightKey)
                return
            }
            if let m = message.body as? [String: Any], m["type"] as? String == "findTab" {
                let q = (m["title"] as? String) ?? current?.title ?? ""
                DispatchQueue.main.async { self.onFindTab(q) }
                return
            }
            if let m = message.body as? [String: Any], m["type"] as? String == "rewrite" {
                guard let song = current, Pipeline.canRewrite(song) else { return }
                let style: NoteStyle = (m["style"] as? String) == "guitar" ? .guitar : .piano
                Task { @MainActor in JobCenter.shared.rewriteNotes(of: song, style: style) }
                return
            }
            if let m = message.body as? [String: Any], m["type"] as? String == "songs" {
                let r = (m["rect"] as? [NSNumber])?.map { CGFloat($0.doubleValue) } ?? []
                if r.count == 4, let webView {
                    onSongsButton(webView.convert(CGRect(x: r[0], y: r[1], width: r[2], height: r[3]), to: nil))
                } else { onMakeMIDI() }
                return
            }
            if let m = message.body as? [String: Any], m["type"] as? String == "app" {
                // a switch or the player address changed in the drawer's App section
                let d = UserDefaults.standard
                switch m["set"] as? String {
                case "useMac":
                    let on = (m["on"] as? Bool) ?? false
                    d.set(on, forKey: MacLink.key)
                    let macReady = on && !(d.string(forKey: "backend") ?? "").trimmingCharacters(in: .whitespaces).isEmpty
                    let hw = SungWords.good || macReady
                    webView?.evaluateJavaScript("window.__appHearsWell = \(hw);", completionHandler: nil)
                case "icloud": CloudSync.shared.setEnabled((m["on"] as? Bool) ?? true)
                case "freePlay": NativePiano.shared.set((m["on"] as? Bool) ?? false)
                case "pedal": PianoVoices.shared.usePedal = (m["on"] as? Bool) ?? true
                case "playerURL":
                    let u = (m["url"] as? String ?? "").trimmingCharacters(in: .whitespaces)
                    let valid = URL(string: u).map(PlayerWebView.isValidPlayerURL) ?? false
                    d.set(valid ? u : defaultPlayerURL, forKey: "playerURL")
                    onAppAction("reload")
                default: break
                }
                sendAppState()
                return
            }
            if let m = message.body as? [String: Any], m["type"] as? String == "split" {
                split(title: m["title"] as? String ?? "")
                return
            }
            if let m = message.body as? [String: Any], m["type"] as? String == "lastSong" {
                if let title = m["title"] as? String, !title.isEmpty {
                    SongLibrary.lastOpenedTitle = title
                }
                return
            }
            if let m = message.body as? [String: Any], m["type"] as? String == "practice" {
                SongLibrary.notePractice(title: m["title"] as? String ?? "", songSecs: (m["song"] as? NSNumber)?.doubleValue ?? 0,
                                         weekSecs: (m["week"] as? NSNumber)?.doubleValue ?? 0, streak: (m["streak"] as? NSNumber)?.intValue ?? 0)
                return
            }
            if let m = message.body as? [String: Any], m["type"] as? String == "words" {
                sungWords(title: m["title"] as? String ?? "", wavBase64: m["wav"] as? String ?? "")
                return
            }
            switch message.body as? String {
            case "start": bridge.start()
            case "bluetooth": onBluetoothRequest()
            case "songs": onMakeMIDI()      // tap on the song title
            case "settings": onSettings()   // older player pages: their App settings… button
            case "reload", "spike": onAppAction(message.body as! String)
            case "appUI": pageHasUI = true; onPageUI(true); CloudSync.shared.kick()
            default: break
            }
        }

        /// The player sends the song's vocal track; speech recognition hears the words and the player lines the
        /// lyrics up with them. On iPadOS 26 the iPad hears them itself (SungWords, about a second), then the Mac.
        /// Before iPadOS 26 the Mac's whisper goes first (the Mac address and key of Make MIDI's Link mode), and
        /// the iPad's older recognizer only when the Mac can't be reached, so songs made away from home still line up.
        func sungWords(title: String, wavBase64: String) {
            guard SungWords.available, let audio = Data(base64Encoded: wavBase64) else {
                macWords(title: title, wavBase64: wavBase64); return
            }
            if SungWords.good {
                onIPad(title: title, audio: audio) { [weak self] in self?.macWords(title: title, wavBase64: wavBase64) }
            } else {
                macWords(title: title, wavBase64: wavBase64) { [weak self] in
                    self?.onIPad(title: title, audio: audio) { [weak self] in
                        self?.heardReply(title, "{\"error\":\"Mac not reachable and nothing heard on the iPad\"}")
                    }
                }
            }
        }

        private func heardReply(_ title: String, _ json: String) {
            DispatchQueue.main.async { [weak self] in
                let js = """
                if (window.__heardWords) {
                    let parsed;
                    try { parsed = JSON.parse(json); } catch (e) { parsed = { error: 'Invalid response' }; }
                    window.__heardWords(title, parsed);
                }
                """
                self?.webView?.callAsyncJavaScript(js, arguments: ["title": title, "json": json], in: nil, in: .page) { _ in }
            }
        }

        private func onIPad(title: String, audio: Data, otherwise: @escaping () -> Void) {
            Task { [weak self] in
                do {
                    let words = try await SungWords.words(wav: audio)
                    guard !words.isEmpty, let data = try? JSONSerialization.data(withJSONObject: ["words": words, "by": "ipad"]),
                          let json = String(data: data, encoding: .utf8) else { throw SungWords.Failure.unavailable }
                    self?.heardReply(title, json)
                } catch {
                    DispatchQueue.main.async { otherwise() }
                }
            }
        }

        /// `failed`, if given, runs instead of reporting that the Mac couldn't be reached.
        func macWords(title: String, wavBase64: String, failed: (() -> Void)? = nil) {
            let d = UserDefaults.standard
            let backend = (MacLink.on ? d.string(forKey: "backend") ?? "" : "").trimmingCharacters(in: .whitespaces)
                .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let key = KeychainHelper.backendKey
            let reply: (String) -> Void = { [weak self] json in
                self?.heardReply(title, json)
            }
            guard !backend.isEmpty, let url = URL(string: backend + "/api/words"),
                  let audio = Data(base64Encoded: wavBase64) else {
                if let failed { DispatchQueue.main.async(execute: failed) } else { reply("{\"error\":\"no Mac set up\"}") }
                return
            }
            var r = URLRequest(url: url, timeoutInterval: 900)
            r.httpMethod = "POST"
            r.setValue(key, forHTTPHeaderField: "X-Key")
            r.setValue("audio/wav", forHTTPHeaderField: "Content-Type")
            r.httpBody = audio
            URLSession.shared.dataTask(with: r) { data, resp, err in
                if let data, (resp as? HTTPURLResponse)?.statusCode == 200, let s = String(data: data, encoding: .utf8) { reply(s) }
                else if let failed { DispatchQueue.main.async(execute: failed) }
                else if let data, let s = String(data: data, encoding: .utf8), s.hasPrefix("{") { reply(s) }
                else { reply("{\"error\":\"Mac not reachable\"}") }
            }.resume()
        }
    }
}

/// Injected before the page's own scripts: a minimal navigator.requestMIDIAccess backed by the app.
let webMIDIShim = """
(() => {
  if (navigator.requestMIDIAccess) return;
  const inputs = new Map();
  let access = null;
  class NativeInput {
    constructor(id, name) {
      Object.assign(this, { id, name, manufacturer: '', type: 'input', state: 'connected', connection: 'open',
        onmidimessage: null, _listeners: new Set() });
    }
    addEventListener(type, fn) { if (type === 'midimessage') this._listeners.add(fn); }
    removeEventListener(type, fn) { this._listeners.delete(fn); }
    open() { return Promise.resolve(this); }
    close() { return Promise.resolve(this); }
  }
  const outputs = new Map();
  let pending = null;
  class NativeOutput {
    constructor(id, name) {
      Object.assign(this, { id, name, manufacturer: '', type: 'output', state: 'connected', connection: 'open' });
    }
    // timestamps are ignored: everything goes out now (the player times note-offs itself)
    send(data) {
      if (!pending) {
        pending = [];
        queueMicrotask(() => { const batch = pending; pending = null; window.webkit.messageHandlers.midi.postMessage({ type: 'out', batch }); });
      }
      pending.push([Number(this.id), Array.from(data)]);
    }
    clear() {}
    open() { return Promise.resolve(this); }
    close() { return Promise.resolve(this); }
  }
  window.__nativeMIDI = {
    destinations(list) {
      const ids = new Set(list.map((s) => String(s.id)));
      for (const id of [...outputs.keys()]) if (!ids.has(id)) outputs.delete(id);
      for (const s of list) if (!outputs.has(String(s.id))) outputs.set(String(s.id), new NativeOutput(String(s.id), s.name));
    },
    sources(list) {
      const ids = new Set(list.map((s) => String(s.id)));
      for (const id of [...inputs.keys()]) if (!ids.has(id)) inputs.delete(id);
      for (const s of list) if (!inputs.has(String(s.id))) inputs.set(String(s.id), new NativeInput(String(s.id), s.name));
      if (access && access.onstatechange) access.onstatechange({ port: null });
    },
    receive(id, bytes) {
      const input = inputs.get(String(id));
      if (!input) return;
      const ev = { data: new Uint8Array(bytes), timeStamp: performance.now(), target: input };
      if (input.onmidimessage) input.onmidimessage(ev);
      input._listeners.forEach((fn) => fn(ev));
    },
    pairBluetooth() { window.webkit.messageHandlers.midi.postMessage('bluetooth'); },
  };
  navigator.requestMIDIAccess = () => {
    access = access || { inputs, outputs, sysexEnabled: false, onstatechange: null,
      addEventListener() {}, removeEventListener() {} };
    window.webkit.messageHandlers.midi.postMessage('start');
    return Promise.resolve(access);
  };
})();
"""
