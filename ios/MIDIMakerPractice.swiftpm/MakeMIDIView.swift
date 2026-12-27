import CoreML
import Security
import SwiftUI
import UniformTypeIdentifiers

/// Stores the Mac backend access key in the iOS Keychain, migrating any legacy value from UserDefaults once.
enum KeychainHelper {
    private static let service = "io.github.jodeit.midimaker.practice"
    private static let account = "backendKey"
    private static let legacyDefaultsKey = "backendKey"

    static var backendKey: String {
        get {
            if let value = read() { return value }
            if let legacy = UserDefaults.standard.string(forKey: legacyDefaultsKey), !legacy.isEmpty {
                save(legacy)
                UserDefaults.standard.removeObject(forKey: legacyDefaultsKey)
                return legacy
            }
            return ""
        }
        set {
            UserDefaults.standard.removeObject(forKey: legacyDefaultsKey)
            if newValue.isEmpty {
                delete()
            } else {
                save(newValue)
            }
        }
    }

    private static func baseQuery() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    private static func read() -> String? {
        var q = baseQuery()
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func save(_ value: String) {
        guard let data = value.data(using: .utf8) else { return }
        let q = baseQuery()
        let attrs: [String: Any] = [kSecValueData as String: data,
                                    kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status = SecItemUpdate(q as CFDictionary, attrs as CFDictionary)
        if status == errSecItemNotFound {
            var add = q
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(add as CFDictionary, nil)
        }
    }

    private static func delete() {
        SecItemDelete(baseQuery() as CFDictionary)
    }
}

/// Song file -> Demucs (drop vocals + drums) -> Transkun -> hand split -> two-hand MIDI, all on the device.
/// The vocals and band stems are kept too, so the player can play them along with the falling notes.
struct MakeMIDIView: View {
    var onOpen: (Song) -> Void
    /// A tab picked in the Ultimate Guitar browser: its page data, for the player's Chords dialog.
    var onUseTab: (String) -> Void = { _ in }
    /// Shown in the app's Songs drawer: closes it (else this is a sheet and closes itself).
    var onClose: (() -> Void)? = nil
    @Environment(\.dismiss) private var envDismiss
    private func dismiss() { if let onClose { onClose() } else { envDismiss() } }
    @AppStorage("fastModels") private var fastModels = false
    @AppStorage("source") private var source = "file"
    @AppStorage("backend") private var savedBackend = ""
    @AppStorage(MacLink.key) private var useMac = false
    /// The Mac's address, or "" while Keys is iPad-only (see MacLink).
    private var backend: String { useMac ? savedBackend : "" }
    @State private var backendKey = KeychainHelper.backendKey
    @State private var link = ""
    @State private var song: URL?
    @State private var showImporter = false
    @State private var showPicker = false
    @State private var error: String?
    @State private var added: String?
    @ObservedObject private var center = JobCenter.shared
    @State private var showTabs = false
    @AppStorage("lastReport") private var report = ""
    @State private var library: [Song] = []
    @State private var ugLibrary: [UGTab] = []
    @State private var macStatus: Bool?  // nil while checking
    @State private var suggestions: [String] = []
    @State private var results: [YTResult] = []
    @State private var preview: YTResult?
    @State private var renaming: Song?
    @State private var newName = ""
    @State private var renameError: String?
    @State private var resultsFor = ""
    @State private var searchingNow = false
    @State private var searchError: String?
    @State private var suggestTask: Task<Void, Never>?
    @State private var searchTask: Task<Void, Never>?
    @State private var filter = ""
    @State private var showAll = false
    @State private var missingDemos: [DemoItem] = []
    @State private var downloadingDemo: String?
    /// A song read from a pasted Spotify link, while its YouTube recording is picked.
    @State private var spotify: SpotifyTrack?
    @State private var readingSpotify = false

    /// Songs listed before "Show all"; a search box shows from this many on.
    static let shortList = 8

    /// Your songs as listed: the ones matching the search, else the latest few (or all).
    private var shownSongs: [Song] {
        let q = filter.trimmingCharacters(in: .whitespaces)
        if !q.isEmpty { return library.filter { $0.title.localizedCaseInsensitiveContains(q) } }
        return showAll ? library : Array(library.prefix(Self.shortList))
    }

    /// "Played today · Vocals · 6 parts · Tab"
    static func details(_ song: Song) -> String {
        if song.isDemo {
            var bits: [String] = []
            if let sub = DemoCatalog.subtitle(for: song.title) { bits.append(sub) }
            let secs = SongLibrary.practiced(song)
            if secs >= 60 { bits.append(SongLibrary.minutes(secs) + " practiced") }
            return bits.isEmpty ? SongLibrary.when(song) : bits.joined(separator: " \u{00B7} ")
        }
        let b = song.backing
        var bits = [SongLibrary.when(song)]
        let parts = ["drums", "bass", "guitar", "piano", "other"].filter { b[$0] != nil }.count
        if parts >= 2 { bits.append("\(parts + (b["vocals"] != nil ? 1 : 0)) parts to mix") }
        else if b["vocals"] != nil { bits.append("Vocals") }
        else if b["song"] != nil { bits.append("Recording") }
        if song.hasTab { bits.append("Tab") }
        let secs = SongLibrary.practiced(song)
        if secs >= 60 { bits.append(SongLibrary.minutes(secs) + " practiced") }
        return bits.joined(separator: " \u{00B7} ")
    }

    /// What's typed is a link (make MIDI from it) rather than words to search YouTube for.
    private var isLink: Bool {
        let t = link.trimmingCharacters(in: .whitespaces).lowercased()
        return t.hasPrefix("http://") || t.hasPrefix("https://") || t.hasPrefix("www.") || t.hasPrefix("youtu.be/")
            || t.hasPrefix("youtube.com/") || t.hasPrefix("m.youtube.com/") || t.hasPrefix("music.youtube.com/")
    }

    /// Typing: fetch YouTube's suggestions after a short pause.
    private func typed() {
        suggestTask?.cancel()
        let q = link.trimmingCharacters(in: .whitespaces)
        if isLink || q.isEmpty || q == resultsFor || backend.isEmpty { suggestions = []; return }
        let base = backend, key = backendKey
        suggestTask = Task {
            try? await Task.sleep(nanoseconds: 250_000_000)
            if Task.isCancelled { return }
            let s = await YouTubeSearchAPI.suggest(q, backend: base, key: key)
            if Task.isCancelled { return }
            await MainActor.run { if link.trimmingCharacters(in: .whitespaces) == q { suggestions = s } }
        }
    }

    private func runSearch() {
        let q = link.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty, !isLink, !backend.isEmpty else { return }
        suggestTask?.cancel(); searchTask?.cancel()
        suggestions = []; results = []; searchError = nil; resultsFor = q; searchingNow = true
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        let base = backend, key = backendKey
        searchTask = Task {
            do {
                let r = try await YouTubeSearchAPI.search(q, backend: base, key: key)
                await MainActor.run {
                    guard resultsFor == q else { return }
                    results = r; searchingNow = false
                    if r.isEmpty { searchError = "No videos found." }
                }
            } catch {
                await MainActor.run {
                    guard resultsFor == q, !(error is CancellationError) else { return }
                    searchingNow = false; searchError = error.localizedDescription
                }
            }
        }
    }

    var body: some View {
        ScrollViewReader { proxy in
        NavigationStack {
            Form { Group {
                JobsSection()
                if !library.isEmpty {
                    // each song opens with its backing tracks (vocals, band, song) when it has them
                    Section {
                        if library.count > Self.shortList {
                            HStack {
                                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                                TextField("Find a song", text: $filter)
                                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                                if !filter.isEmpty {
                                    Button { filter = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                                        .buttonStyle(.borderless)
                                }
                            }
                        }
                        ForEach(shownSongs) { song in
                            HStack {
                                // Two buttons in one Form row: without .borderless, a tap anywhere fires both
                                // (the share sheet flashes up, then the dismiss closes it and nothing opens).
                                Button { onOpen(song); dismiss() } label: {
                                    HStack {
                                        VStack(alignment: .leading, spacing: 2) {
                                            // plain colours: inside a borderless button .primary/.secondary would take the teal tint
                                            HStack(spacing: 6) {
                                                Text(song.title).foregroundStyle(Color.primary)
                                                if song.isDemo {
                                                    Text("Demo")
                                                        .font(.caption2.weight(.semibold))
                                                        .padding(.horizontal, 6).padding(.vertical, 2)
                                                        .background(Color.accentColor.opacity(0.16), in: Capsule())
                                                        .foregroundStyle(Color.accentColor)
                                                }
                                            }
                                            Text(Self.details(song)).font(.caption).foregroundStyle(Color.secondary)
                                        }
                                        Spacer()
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.borderless)
                                Button { renaming = song; newName = song.title; renameError = nil } label: { Image(systemName: "pencil") }
                                    .buttonStyle(.borderless)
                                ShareLink(item: song.midiURL) { Image(systemName: "square.and.arrow.up") }
                                    .buttonStyle(.borderless)
                            }
                            .contextMenu {
                                Button { renaming = song; newName = song.title; renameError = nil } label: { Label("Rename", systemImage: "pencil") }
                                if Pipeline.canRewrite(song) {
                                    Menu {
                                        Button("Let Keys choose") { JobCenter.shared.rewriteNotes(of: song, style: .auto) }
                                        Button("For guitar songs") { JobCenter.shared.rewriteNotes(of: song, style: .guitar) }
                                        Button("For piano and full bands") { JobCenter.shared.rewriteNotes(of: song, style: .piano) }
                                    } label: { Label("Write the notes again", systemImage: "arrow.clockwise") }
                                }
                                Button(role: .destructive) { SongLibrary.delete(song); refreshLibrary() } label: { Label("Delete", systemImage: "trash") }
                            }
                        }
                        .onDelete { idx in
                            let shown = shownSongs
                            for i in idx { SongLibrary.delete(shown[i]) }
                            refreshLibrary()
                        }
                        if filter.isEmpty && library.count > Self.shortList {
                            Button(showAll ? "Show fewer" : "Show all \(library.count) songs") { withAnimation { showAll.toggle() } }
                        } else if !filter.isEmpty && shownSongs.isEmpty {
                            Text("No song called \u{201C}\(filter)\u{201D}.").foregroundStyle(.secondary)
                        }
                    } header: { Text("Your songs") } footer: {
                        VStack(alignment: .leading, spacing: 4) {
                            if let week = SongLibrary.weekLine { Text(week).foregroundStyle(Color.accentColor) }
                            if library.count > 1 { Text("Most recently played or made first.") }
                        }
                    }
                }
                if !missingDemos.isEmpty {
                    Section {
                        ForEach(missingDemos) { item in
                            Button {
                                redownloadDemo(item)
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 6) {
                                            Text(item.title).foregroundStyle(Color.primary)
                                            Text("Demo")
                                                .font(.caption2.weight(.semibold))
                                                .padding(.horizontal, 6).padding(.vertical, 2)
                                                .background(Color.accentColor.opacity(0.16), in: Capsule())
                                                .foregroundStyle(Color.accentColor)
                                        }
                                        Text(item.subtitle).font(.caption).foregroundStyle(Color.secondary)
                                    }
                                    Spacer()
                                    if downloadingDemo == item.id {
                                        ProgressView()
                                    } else {
                                        Image(systemName: "icloud.and.arrow.down").foregroundStyle(Color.accentColor)
                                    }
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.borderless)
                            .disabled(downloadingDemo != nil)
                        }
                    } header: { Text("Deleted demos") } footer: {
                        Text("Tap any demo to re-download it to your song library.")
                    }
                }
                Section {
                    Button { showTabs = true } label: {
                        HStack {
                            Label(ugLibrary.isEmpty ? "Find a tab" : "Find a tab or pick from My Tabs (\(ugLibrary.count))", systemImage: "guitars")
                            Spacer()
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                        }
                        .contentShape(Rectangle())
                    }
                    .foregroundStyle(.primary)
                } header: { Text("Ultimate Guitar") } footer: {
                    Text("Search Ultimate Guitar or pick from your saved tabs, tap one, then tap Make this song. The song is made with the tab's chords and lyrics lined up. Part in the player switches between Chords, Chords + fills and Full song.")
                }
                Section("Make a new one") {
                    Picker("From", selection: $source) {
                        Text("Song file").tag("file")
                        Text("YouTube").tag("ipad")
                        if useMac { Text("YouTube via Mac").tag("link") }
                    }
                    .pickerStyle(.segmented)
                }
                if source == "file" {
                    Section {
                        Button(song == nil ? "Pick a song from Files" : song!.lastPathComponent) { showImporter = true }
                        Button("Make MIDI") { start() }
                            .disabled(song == nil)
                        if let added { Label(added, systemImage: "checkmark.circle").foregroundStyle(.secondary) }
                    } footer: {
                        Text("Everything runs on this \(thisDevice), about half as long as the song. You can keep using the app meanwhile. If you leave the app it pauses, and carries on when you come back.")
                    }
                } else if source == "ipad" {
                    Section {
                        if let added { Label(added, systemImage: "checkmark.circle").foregroundStyle(.secondary) }
                        HStack {
                            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                            TextField("Search YouTube or paste a link", text: $link)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .submitLabel(isLink ? .go : .search)
                                .onSubmit { isSpotify ? findSpotify() : isLink ? makeHere() : (showPicker = true) }
                            if !link.isEmpty {
                                Button { link = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                                    .buttonStyle(.borderless)
                            }
                            Button("Paste") { if let s = UIPasteboard.general.string { link = s.trimmingCharacters(in: .whitespacesAndNewlines) } }
                                .buttonStyle(.borderless)
                        }
                        if isSpotify {
                            Button { findSpotify() } label: {
                                HStack {
                                    Label("Find this Spotify song on YouTube", systemImage: "music.note")
                                    if readingSpotify { Spacer(); ProgressView() }
                                }
                            }
                            .disabled(readingSpotify)
                        } else if isLink {
                            Button("Make this song") { makeHere() }
                        } else {
                            Button(link.isEmpty ? "Browse YouTube" : "Search YouTube") { showPicker = true }
                        }
                    } footer: {
                        Text("The song is downloaded and made on this \(thisDevice), a few minutes for a 4 minute song (it pauses if you leave the app). Paste a link from the YouTube app's Share > Copy link, or search here. A Spotify song link works too: Spotify doesn't share its audio, so the same song is looked up on YouTube for you to pick.")
                    }
                    Section {
                        DisclosureGroup("Backup way, if YouTube stops working: a-Shell") {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("If downloads fail one day, YouTube changed something. It's usually fixed online within a day or two, without updating the app. Until then, the free a-Shell app can get the audio instead:")
                                Text("1. Get the free a-Shell app from the App Store.")
                                Link("Open a-Shell in the App Store", destination: URL(string: "https://apps.apple.com/app/a-shell/id1473805438")!)
                                Text("2. Copy the setup lines, open a-Shell, paste them and press return. It takes a minute.")
                                Button("Copy setup lines") { UIPasteboard.general.string = Self.aShellSetup; error = nil; added = "Setup lines copied. Paste them in a-Shell." }
                                    .buttonStyle(.borderless)
                                Text("3. In the Shortcuts app, make a new shortcut called \u{201C}\(Self.shortcutName)\u{201D} with these actions:")
                                Text("\u{2022} Receive URLs and Text from Share Sheet; if there's no input: Get Clipboard\n\u{2022} URL Encode [Shortcut Input]\n\u{2022} a-Shell: Execute Command  cd ~/Documents/undercover-keys && python3 ukget.py -- [URL Encoded Text] && open shortcuts://\n\u{2022} Wait to Return\n\u{2022} a-Shell: Get File  undercover-keys/song.m4a\n\u{2022} Open File in Undercover Keys")
                                    .font(.system(.footnote, design: .monospaced))
                                    .textSelection(.enabled)
                                Text("4. Paste the link above, then tap Use a-Shell. To update a-Shell's downloader later, run the setup lines again.")
                                Button("Use a-Shell for this link") { runShortcut() }
                                    .buttonStyle(.borderless)
                                    .disabled(!isLink)
                            }
                            .font(.footnote)
                            .padding(.vertical, 4)
                        }
                    }
                } else if source == "link" {
                    Section {
                        if let added { Label(added, systemImage: "checkmark.circle").foregroundStyle(.secondary) }
                        HStack {
                            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                            TextField("Search YouTube or paste a link", text: $link)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .submitLabel(isLink ? .go : .search)
                                .onSubmit { isSpotify ? findSpotify() : isLink ? startLink() : runSearch() }
                            if !link.isEmpty {
                                Button { link = ""; results = []; suggestions = []; searchError = nil } label: {
                                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                                }
                                .buttonStyle(.borderless)
                            }
                            Button("Paste") { if let s = UIPasteboard.general.string { link = s.trimmingCharacters(in: .whitespacesAndNewlines) } }
                                .buttonStyle(.borderless)
                        }
                        if isSpotify {
                            Button("Find this Spotify song on YouTube") { findSpotify() }
                                .disabled(readingSpotify)
                        } else if isLink {
                            Button("Make MIDI") { startLink() }
                                .disabled(backend.isEmpty)
                        } else if !suggestions.isEmpty {
                            // YouTube's own type-ahead: what people search for most
                            ForEach(suggestions, id: \.self) { s in
                                Button { link = s; runSearch() } label: {
                                    Label(s, systemImage: "magnifyingglass").foregroundStyle(.primary)
                                }
                            }
                        }
                    } footer: {
                        Text("Type a song name and pick it from the list, or paste a link. Your Mac does the work: it needs to be on, and on the same Wi-Fi (or Tailscale) as this \(thisDevice).")
                    }
                    .onChange(of: link) { typed() }
                    if searchingNow || !results.isEmpty || searchError != nil {
                        Section {
                            if searchingNow { HStack { ProgressView(); Text("Searching YouTube…") } }
                            if let searchError { Text(searchError).foregroundStyle(.orange) }
                            ForEach(results) { v in
                                Button { preview = v } label: {
                                    HStack {
                                        YTResultRow(video: v)
                                        Image(systemName: "play.circle").font(.title2).foregroundStyle(.secondary)
                                    }
                                }
                            }
                        } header: { Text(resultsFor.isEmpty ? "Results" : "Results for \u{201C}\(resultsFor)\u{201D}") } footer: {
                            if !results.isEmpty { Text("Official music videos and the most watched come first. Tap one to preview it, then tap Make this song.") }
                        }
                    }
                    Section {
                        if backend.isEmpty {
                            Button("Paste setup link") { pasteSetupLink() }
                        } else {
                            HStack {
                                switch macStatus {
                                case .none: ProgressView(); Text("Checking your Mac…")
                                case .some(true): Image(systemName: "checkmark.circle.fill").foregroundStyle(.green); Text("Your Mac is ready")
                                case .some(false): Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange); Text("Mac not reachable")
                                }
                                Spacer()
                                Button("Check again") { checkMac() }.buttonStyle(.borderless)
                            }
                        }
                        DisclosureGroup("Connection details") {
                            Button("Paste setup link") { pasteSetupLink() }.buttonStyle(.borderless)
                            TextField("Backend address", text: $savedBackend)
                                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            SecureField("Access key", text: $backendKey)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                    } header: { Text("Your Mac") } footer: {
                        if macStatus == false {
                            Text("Check that your Mac is on and awake, and on the same Wi-Fi as this \(thisDevice) (or that Tailscale is on on both).")
                        } else if backend.isEmpty {
                            Text("One time only: on your Mac run ./mac-service.sh install, copy the link it prints, then tap Paste setup link.")
                        }
                    }
                    .onAppear { backendKey = KeychainHelper.backendKey; checkMac() }
                    .onChange(of: backend) { checkMac() }
                    .onChange(of: backendKey) { KeychainHelper.backendKey = backendKey; checkMac() }
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                if !report.isEmpty {
                    Section {
                        DisclosureGroup("Timings of the last song made on this \(thisDevice)") {
                            Text(report).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                            Button("Copy details") { UIPasteboard.general.string = report }
                        }
                    }
                }
            }.keysRows() }
            .keysFormStyle()
            .onAppear {
                if source == "link" && !useMac { source = "ipad" }
                backendKey = KeychainHelper.backendKey
                DemoCatalog.seedIfNeeded()
                refreshLibrary(); ugLibrary = UGLibrary.load(); renameIDSongs()
                // Songs opened because a song was just started (a tab, a shared file): show it at the top
                if center.scrollToJob != nil { jumpToNewSong(proxy, delay: 0.45) }
            }
            // a song was just started: jump back to the top, where it shows with its progress bar
            .onChange(of: center.scrollToJob) {
                if center.scrollToJob != nil { jumpToNewSong(proxy, delay: 0.25) }
            }
            // a song that just got made shows up in the list
            .onChange(of: center.justFinished?.id) { refreshLibrary(); CloudSync.shared.kick() }
            // songs that arrived from (or were deleted on) another iPad or iPhone
            .onReceive(NotificationCenter.default.publisher(for: CloudSync.changed)) { _ in refreshLibrary() }
            .navigationDestination(isPresented: $showTabs) {
                UGLibraryView(onUseTab: onUseTab, onOpenSong: openSong)
            }
            // a song was just started from a tab: come back here, where it shows under Making now
            .onChange(of: center.showSongsRequest) {
                guard center.showSongsRequest != nil else { return }
                center.showSongsRequest = nil
                showTabs = false
                library = SongLibrary.all()
            }
            .navigationTitle("Songs")
            // in the drawer its own header has the title and the close button
            .toolbar(onClose == nil ? .automatic : .hidden, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Label("Player", systemImage: "chevron.backward") }.labelStyle(.titleAndIcon)
                }
            }
            .alert("Rename song", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
                TextField("Song - Artist", text: $newName)
                Button("Save") { rename() }
                Button("Cancel", role: .cancel) { renaming = nil }
            } message: {
                if let renameError { Text(renameError) }
            }
            .sheet(isPresented: $showPicker, onDismiss: { spotify = nil }) {
                if let sp = spotify {
                    // a Spotify song: its YouTube search, then the song is saved under Spotify's name
                    YouTubePicker(query: sp.query, title: "Tap \u{201C}\(sp.title)\u{201D}" + (sp.length.map { " (\($0))" } ?? "")) { picked in
                        center.makeOnDevice(youtube: picked, fast: fastModels, title: SongLibrary.safeName(sp.songName), keepName: true)
                        link = ""; error = nil; spotify = nil
                        added = "Added \u{201C}\(sp.songName)\u{201D}. It's being downloaded and made under Making now at the top."
                    }
                } else {
                    YouTubePicker(query: isLink ? "" : link.trimmingCharacters(in: .whitespaces), title: "Tap the song") { picked in
                        link = picked
                        makeHere()
                    }
                }
            }
            .sheet(item: $preview) { v in
                YTPreviewSheet(video: v) { link = v.link; results = []; startLink() }
            }
            .fileImporter(isPresented: $showImporter, allowedContentTypes: [.audio]) { r in
                guard case .success(let url) = r else { return }
                let ok = url.startAccessingSecurityScopedResource()
                defer { if ok { url.stopAccessingSecurityScopedResource() } }
                let dst = FileManager.default.temporaryDirectory.appendingPathComponent(url.lastPathComponent)
                try? FileManager.default.removeItem(at: dst)
                do { try FileManager.default.copyItem(at: url, to: dst); song = dst; error = nil; added = nil }
                catch { self.error = "Couldn't open that file: \(error.localizedDescription)" }
            }
        }
        }
    }

    /// Scrolls Songs to the top, where the song just started is the first row under Making now. Waits for a
    /// picker sheet or the drawer to finish moving, and for the new row to be in the list.
    private func jumpToNewSong(_ proxy: ScrollViewProxy, delay: Double) {
        guard let id = center.scrollToJob else { return }
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        suggestions = []
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            guard center.scrollToJob == id else { return }
            center.scrollToJob = nil
            withAnimation(.easeInOut(duration: 0.3)) { proxy.scrollTo(id, anchor: UnitPoint(x: 0.5, y: 0.2)) }
        }
    }

    private func openSong(_ s: Song) { onOpen(s); dismiss() }

    private func refreshLibrary() {
        library = SongLibrary.all()
        missingDemos = DemoCatalog.missing()
    }

    private func redownloadDemo(_ item: DemoItem) {
        downloadingDemo = item.id
        error = nil
        Task {
            do {
                _ = try await DemoCatalog.redownload(item)
                await MainActor.run {
                    downloadingDemo = nil
                    refreshLibrary()
                }
            } catch {
                await MainActor.run {
                    downloadingDemo = nil
                    self.error = error.localizedDescription
                }
            }
        }
    }

    /// Reads the link run.sh prints (…/midi_maker/?backend=…&key=…) from the clipboard.
    private func pasteSetupLink() {
        guard let text = UIPasteboard.general.string, let comps = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            error = "Copy the setup link from ./mac-service.sh link first."; return
        }
        let items = comps.queryItems ?? []
        if let b = items.first(where: { $0.name == "backend" })?.value { savedBackend = b }
        if let k = items.first(where: { $0.name == "key" })?.value { backendKey = k; KeychainHelper.backendKey = k }
        if items.contains(where: { $0.name == "backend" }) { error = nil } else { error = "That isn't the setup link from your Mac." }
    }

    /// Asks the Mac's server for /api/ping, which also checks the key.
    private func rename() {
        guard let s = renaming else { return }
        renaming = nil
        let n = SongLibrary.safeName(newName)
        guard n != s.title else { return }
        if SongLibrary.rename(s, to: n) {
            renameError = nil
            library = SongLibrary.all()
        } else {
            renameError = "There's already a song called \u{201C}\(n)\u{201D}."
            newName = n
            DispatchQueue.main.async { renaming = s }
        }
    }

    /// Songs made from a link before names were kept are called by their video id: ask the Mac for "Song - Artist".
    private func renameIDSongs() {
        let base = backend, key = backendKey
        let old = library.filter { $0.title.range(of: "^[A-Za-z0-9_-]{11}$", options: .regularExpression) != nil }
        guard !base.isEmpty, !old.isEmpty else { return }
        Task {
            var changed = false
            for s in old {
                guard let n = await MacBackend.name(for: "https://www.youtube.com/watch?v=\(s.title)", backend: base, key: key) else { continue }
                let renamed = await MainActor.run { () -> Bool? in
                    guard JobCenter.shared.active.isEmpty else { return nil }  // don't move files under a running job
                    return SongLibrary.rename(s, to: SongLibrary.safeName(n))
                }
                guard let renamed else { break }
                if renamed { changed = true }
            }
            if changed { await MainActor.run { library = SongLibrary.all() } }
        }
    }

    private func checkMac() {
        guard !backend.isEmpty else { macStatus = nil; return }
        macStatus = nil
        let base = backend, key = backendKey
        Task {
            let ok = await MacBackend.ping(backend: base, key: key)
            if base == backend && key == backendKey { macStatus = ok }
        }
    }

    /// Hands the link to your Mac and comes straight back: the song shows under Making now until it's ready.
    private func startLink() {
        guard isLink else { return }
        var url = link.trimmingCharacters(in: .whitespaces)
        if !url.lowercased().hasPrefix("http") { url = "https://" + url }
        let title = (MacBackend.fileName(for: url) as NSString).deletingPathExtension
        center.makeOnMac(link: url, title: title, nameFromMac: true, backend: backend, key: backendKey)
        link = ""; results = []; suggestions = []; error = nil
        added = "Added. Your Mac is making it (see Making now at the top). Search for another, or go and play."
    }

    static let shortcutName = "Undercover Keys YouTube"
    /// Pasted into a-Shell once (and again to update yt-dlp when YouTube changes): the helper script and yt-dlp.
    static let aShellSetup = """
    mkdir -p ~/Documents/undercover-keys && curl -sL https://raw.githubusercontent.com/jodeit/midi_maker/main/ios/ashell/ukget.py -o ~/Documents/undercover-keys/ukget.py && pip install --no-deps --upgrade yt-dlp mutagen && echo Undercover Keys is set up
    """

    /// Runs the "Undercover Keys YouTube" shortcut with the link: a-Shell downloads the audio with yt-dlp, and the
    /// shortcut opens the file in this app, which starts making it (PracticeApp.swift openedFile).
    private func runShortcut() {
        guard isLink else { return }
        var url = link.trimmingCharacters(in: .whitespaces)
        if !url.lowercased().hasPrefix("http") { url = "https://" + url }
        let enc = { (v: String) in v.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? v }
        guard let run = URL(string: "shortcuts://run-shortcut?name=\(enc(Self.shortcutName))&input=text&text=\(enc(url))") else { return }
        UIApplication.shared.open(run) { ok in
            if !ok { error = "Couldn't open Shortcuts." }
        }
        link = ""; error = nil
        added = "Getting it with a-Shell. You'll be brought back here, and it shows under Making now."
    }

    private var isSpotify: Bool { SpotifyLink.isSpotify(link) }

    /// A Spotify link: read the song's name and artist from Spotify, then find its recording on YouTube.
    /// On this iPad the YouTube search opens to tap the right video; with the Mac, its search list fills in.
    private func findSpotify() {
        guard !readingSpotify else { return }
        readingSpotify = true; error = nil; added = nil
        let text = link, onMac = source == "link"
        Task {
            do {
                let t = try await SpotifyLink.lookup(text)
                await MainActor.run {
                    readingSpotify = false
                    if onMac { link = t.query; runSearch() } else { spotify = t; showPicker = true }
                }
            } catch {
                await MainActor.run { readingSpotify = false; self.error = error.localizedDescription }
            }
        }
    }

    /// Downloads the video's audio on this iPad (YouTubeDirect) and makes the song, under Making now.
    private func makeHere() {
        guard isLink else { return }
        guard YouTubeDirect.videoID(link) != nil else { error = "That doesn't look like a YouTube video link."; return }
        center.makeOnDevice(youtube: link.trimmingCharacters(in: .whitespacesAndNewlines), fast: fastModels)
        link = ""; error = nil
        added = "Added. It's being downloaded and made under Making now at the top. Pick another, or go and play."
    }

    private func start() {
        guard let song else { return }
        center.makeOnDevice(file: song, fast: fastModels)
        self.song = nil; error = nil
        added = "Added. It's being made under Making now at the top. Pick another song, or go and play."
    }
}

/// Client for the Mac server's job API (server/app.py): POST /api/jobs, poll, then fetch the MIDI.
enum MacBackend {
    struct Failure: LocalizedError { var errorDescription: String?; var unknownJob = false }

    static func fileName(for link: String) -> String {
        let comps = URLComponents(string: link)
        let id = comps?.queryItems?.first(where: { $0.name == "v" })?.value
            ?? comps?.path.split(separator: "/").last.map(String.init) ?? "two_hands"
        return id + ".mid"
    }

    /// "Song - Artist" for a YouTube link, from the Mac (nil if it can't say).
    static func name(for link: String, backend: String, key: String) async -> String? {
        let base = backend.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard var comps = URLComponents(string: base + "/api/name") else { return nil }
        comps.queryItems = [URLQueryItem(name: "url", value: link)]
        guard let url = comps.url else { return nil }
        var r = URLRequest(url: url, timeoutInterval: 60)
        r.setValue(key, forHTTPHeaderField: "X-Key")
        guard let (d, resp) = try? await URLSession.shared.data(for: r), (resp as? HTTPURLResponse)?.statusCode == 200,
              let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any], let n = j["name"] as? String,
              !n.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        return n
    }

    static func ping(backend: String, key: String) async -> Bool {
        let base = backend.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: base + "/api/ping") else { return false }
        var r = URLRequest(url: url, timeoutInterval: 6)
        r.setValue(key, forHTTPHeaderField: "X-Key")
        guard let (_, resp) = try? await URLSession.shared.data(for: r) else { return false }
        return (resp as? HTTPURLResponse)?.statusCode == 200
    }

    struct JobStatus { var status: String; var step: String; var error: String?; var name: String? }

    private static func request(_ path: String, backend: String, key: String, method: String = "GET",
                                body: [String: String]? = nil, timeout: TimeInterval = 30) throws -> URLRequest {
        let base = backend.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let comps = URLComponents(string: base + path), let url = comps.url else {
            throw Failure(errorDescription: "The backend address isn't valid.")
        }
        var r = URLRequest(url: url, timeoutInterval: timeout)
        r.httpMethod = method
        r.setValue(key, forHTTPHeaderField: "X-Key")
        if let body {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return r
    }
    private static func json(_ data: Data) -> [String: Any] { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:] }
    private static let unreachable = Failure(errorDescription: "Mac not reachable. Check that it's on and awake, and on the same Wi-Fi as this \(thisDevice).")

    /// Hands the link to the Mac; returns its job id. The Mac works on it whatever the iPad does next.
    /// trim: let the Mac cut a music video's lead-in (talking, sound effects) before the music starts.
    static func submit(link: String, trim: Bool, backend: String, key: String) async throws -> String {
        let d: Data, resp: URLResponse
        do {
            (d, resp) = try await URLSession.shared.data(for: request("/api/jobs", backend: backend, key: key,
                                                                      body: ["url": link, "trim": trim ? "true" : "false"]))
        } catch is URLError { throw unreachable }
        let j = json(d)
        guard (resp as? HTTPURLResponse)?.statusCode == 200, let id = j["id"] as? String else {
            throw Failure(errorDescription: (j["error"] as? String) ?? "Your Mac didn't accept the job. Check the access key under Connection details.")
        }
        return id
    }

    static func status(_ id: String, backend: String, key: String) async -> Result<JobStatus, Error> {
        do {
            let (d, resp) = try await URLSession.shared.data(for: request("/api/jobs/\(id)", backend: backend, key: key, timeout: 10))
            let j = json(d)
            if (resp as? HTTPURLResponse)?.statusCode == 404 { return .failure(Failure(errorDescription: "Unknown job", unknownJob: true)) }
            guard let st = j["status"] as? String else { return .failure(Failure(errorDescription: (j["error"] as? String) ?? "No answer from your Mac.")) }
            var step = (j["step"] as? String) ?? "Working"
            if st == "running" { step += " on your Mac" }
            return .success(JobStatus(status: st, step: step, error: j["error"] as? String, name: j["name"] as? String))
        } catch {
            return .failure(error)
        }
    }

    static func cancel(_ id: String, backend: String, key: String) async {
        _ = try? await URLSession.shared.data(for: request("/api/jobs/\(id)", backend: backend, key: key, method: "DELETE", timeout: 10))
    }

    /// Fetches a finished job: the MIDI into `song.midiURL` and, from servers that keep them, the backing tracks next to it.
    static func fetch(_ id: String, into song: Song, backend: String, key: String, update: @escaping (String) -> Void) async -> Result<Song, Error> {
        do {
            let (midi, mresp) = try await URLSession.shared.data(for: request("/api/jobs/\(id)/midi", backend: backend, key: key))
            guard (mresp as? HTTPURLResponse)?.statusCode == 200 else { throw Failure(errorDescription: "Couldn't fetch the MIDI from your Mac.") }
            // tracks first into a side folder, so a song you're playing isn't changed under you half way
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("fetch-\(id)")
            try? FileManager.default.removeItem(at: tmp)
            try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: tmp) }
            var got: [String: URL] = [:]
            for track in Song.tracks {
                update("Fetching the \(track) track")
                // older servers don't keep the stems: then the song just has no backing tracks
                guard let (d, r) = try? await URLSession.shared.data(for: request("/api/jobs/\(id)/audio/\(track)", backend: backend, key: key, timeout: 60)),
                      (r as? HTTPURLResponse)?.statusCode == 200 else { continue }
                let u = tmp.appendingPathComponent(track + ".m4a")
                try d.write(to: u)
                got[track] = u
            }
            for track in Song.tracks {
                try? FileManager.default.removeItem(at: song.backingURL(track))
                if let u = got[track] { try FileManager.default.moveItem(at: u, to: song.backingURL(track)) }
            }
            try midi.write(to: song.midiURL)
            return .success(song)
        } catch {
            if (error as? URLError) != nil { return .failure(unreachable) }
            return .failure(error)
        }
    }
}
