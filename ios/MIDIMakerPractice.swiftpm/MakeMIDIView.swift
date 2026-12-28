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
    @AppStorage("backend") private var savedBackend = ""
    @AppStorage(MacLink.key) private var useMac = false
    @AppStorage("songsSort") private var sortMode = "recent"
    @AppStorage("songsGroupArtist") private var groupByArtist = false
    private var backend: String { useMac ? savedBackend : "" }
    @ObservedObject private var center = JobCenter.shared
    @State private var showTabs = false
    @State private var showAdd = false
    @State private var showDemos = false
    @State private var library: [Song] = []
    @State private var ugLibrary: [UGTab] = []
    @State private var renaming: Song?
    @State private var newName = ""
    @State private var renameError: String?
    @State private var filter = ""
    @State private var showAll = false
    @State private var missingDemos: [DemoItem] = []
    @State private var downloadingDemo: String?
    @State private var error: String?

    /// User songs listed before "Show all" in flat view.
    static let shortList = 24

    private var userSongs: [Song] { library.filter { !$0.isDemo } }
    private var demoSongs: [Song] { library.filter { $0.isDemo } }

    private static func sortKey(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        for prefix in ["The ", "A ", "An "] {
            if t.range(of: prefix, options: [.anchored, .caseInsensitive]) != nil {
                return String(t.dropFirst(prefix.count))
            }
        }
        return t
    }

    private func sortedSongs(_ list: [Song]) -> [Song] {
        switch sortMode {
        case "title":
            return list.sorted {
                let a = Self.sortKey($0.songTitle), b = Self.sortKey($1.songTitle)
                let c = a.localizedCaseInsensitiveCompare(b)
                return c == .orderedSame ? $0.artist.localizedCaseInsensitiveCompare($1.artist) == .orderedAscending : c == .orderedAscending
            }
        case "artist":
            return list.sorted {
                let a = Self.sortKey($0.artist), b = Self.sortKey($1.artist)
                if a.isEmpty != b.isEmpty { return !a.isEmpty }
                let c = a.localizedCaseInsensitiveCompare(b)
                return c == .orderedSame
                    ? Self.sortKey($0.songTitle).localizedCaseInsensitiveCompare(Self.sortKey($1.songTitle)) == .orderedAscending
                    : c == .orderedAscending
            }
        default:
            return list // SongLibrary.all() is already sorted by most recently played/made
        }
    }

    /// Filtered & sorted songs for the main area.
    private var mainSongsAll: [Song] {
        let q = filter.trimmingCharacters(in: .whitespaces)
        let base = !q.isEmpty ? library.filter { $0.title.localizedCaseInsensitiveContains(q) } : (userSongs.isEmpty ? library : userSongs)
        return sortedSongs(base)
    }

    private var shownSongs: [Song] {
        let all = mainSongsAll
        if !filter.isEmpty || groupByArtist || showAll { return all }
        return Array(all.prefix(Self.shortList))
    }

    private struct ArtistGroup: Identifiable {
        let name: String
        let songs: [Song]
        var id: String { name }
    }

    private var artistGroups: [ArtistGroup] {
        var byKey: [String: (label: String, songs: [Song])] = [:]
        for s in mainSongsAll {
            let label = s.artist.isEmpty ? "Other" : s.artist
            let key = label.lowercased()
            if var existing = byKey[key] {
                existing.songs.append(s)
                byKey[key] = existing
            } else {
                byKey[key] = (label, [s])
            }
        }
        let sortedKeys = byKey.keys.sorted { k1, k2 in
            if k1 == "other" { return false }
            if k2 == "other" { return true }
            return Self.sortKey(byKey[k1]!.label).localizedCaseInsensitiveCompare(Self.sortKey(byKey[k2]!.label)) == .orderedAscending
        }
        return sortedKeys.map { k in
            let entry = byKey[k]!
            let list = sortMode == "recent" ? entry.songs : entry.songs.sorted {
                Self.sortKey($0.songTitle).localizedCaseInsensitiveCompare(Self.sortKey($1.songTitle)) == .orderedAscending
            }
            return ArtistGroup(name: entry.label, songs: list)
        }
    }

    private var sortLabel: String {
        switch sortMode {
        case "title": return "Title"
        case "artist": return "Artist"
        default: return "Recent"
        }
    }

    /// Concise metadata for the row's ⋯ menu header: "Played today · 6 parts · Tab"
    static func details(_ song: Song) -> String {
        if song.isDemo {
            var bits: [String] = []
            if let sub = DemoCatalog.subtitle(for: song.title) { bits.append(sub) }
            let secs = SongLibrary.practiced(song)
            if secs >= 60 { bits.append(SongLibrary.minutes(secs)) }
            return bits.isEmpty ? SongLibrary.when(song) : bits.joined(separator: " \u{00B7} ")
        }
        let b = song.backing
        var bits = [SongLibrary.when(song)]
        let parts = ["drums", "bass", "guitar", "piano", "other"].filter { b[$0] != nil }.count
        if parts >= 2 { bits.append("\(parts + (b["vocals"] != nil ? 1 : 0)) parts") }
        else if b["vocals"] != nil { bits.append("Vocals") }
        else if b["song"] != nil { bits.append("Audio") }
        if song.hasTab { bits.append("Tab") }
        let secs = SongLibrary.practiced(song)
        if secs >= 60 { bits.append(SongLibrary.minutes(secs)) }
        return bits.joined(separator: " \u{00B7} ")
    }

    @ViewBuilder
    private func songRow(_ song: Song, hideArtist: Bool = false) -> some View {
        HStack(spacing: 6) {
            Button { onOpen(song); dismiss() } label: {
                HStack(spacing: 6) {
                    Text(hideArtist ? song.songTitle : song.songTitle)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Color.primary)
                        .lineLimit(1)
                        .layoutPriority(1)
                    if !hideArtist && !song.artist.isEmpty {
                        Text(song.artist)
                            .font(.caption)
                            .foregroundStyle(Color.secondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    if song.isDemo && !filter.isEmpty {
                        Text("Demo")
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(Color.accentColor.opacity(0.16), in: Capsule())
                            .foregroundStyle(Color.accentColor)
                    } else if song.hasTab {
                        Text("Tab")
                            .font(.caption2.weight(.medium))
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(Color.secondary.opacity(0.15), in: Capsule())
                            .foregroundStyle(Color.secondary)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)

            Menu {
                Section(Self.details(song)) {
                    Button { renaming = song; newName = song.title; renameError = nil } label: {
                        Label("Rename", systemImage: "pencil")
                    }
                    ShareLink(item: song.midiURL) {
                        Label("Share MIDI", systemImage: "square.and.arrow.up")
                    }
                    if Pipeline.canRewrite(song) {
                        Menu {
                            Button("Let Keys choose") { JobCenter.shared.rewriteNotes(of: song, style: .auto) }
                            Button("For guitar songs") { JobCenter.shared.rewriteNotes(of: song, style: .guitar) }
                            Button("For piano and full bands") { JobCenter.shared.rewriteNotes(of: song, style: .piano) }
                        } label: { Label("Write notes again", systemImage: "arrow.clockwise") }
                    }
                }
                Button(role: .destructive) { SongLibrary.delete(song); refreshLibrary() } label: {
                    Label("Delete", systemImage: "trash")
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .frame(width: 26, height: 26)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
        }
        .listRowInsets(EdgeInsets(top: 5, leading: 14, bottom: 5, trailing: 8))
        .contextMenu {
            Button { renaming = song; newName = song.title; renameError = nil } label: { Label("Rename", systemImage: "pencil") }
            ShareLink(item: song.midiURL) { Label("Share MIDI", systemImage: "square.and.arrow.up") }
            if Pipeline.canRewrite(song) {
                Menu {
                    Button("Let Keys choose") { JobCenter.shared.rewriteNotes(of: song, style: .auto) }
                    Button("For guitar songs") { JobCenter.shared.rewriteNotes(of: song, style: .guitar) }
                    Button("For piano and full bands") { JobCenter.shared.rewriteNotes(of: song, style: .piano) }
                } label: { Label("Write notes again", systemImage: "arrow.clockwise") }
            }
            Button(role: .destructive) { SongLibrary.delete(song); refreshLibrary() } label: { Label("Delete", systemImage: "trash") }
        }
    }

    @ViewBuilder
    private var sortGroupMenu: some View {
        Menu {
            Section("Sort by") {
                Button { sortMode = "recent" } label: {
                    Label("Recent", systemImage: sortMode == "recent" ? "checkmark" : "clock")
                }
                Button { sortMode = "title" } label: {
                    Label("Song title", systemImage: sortMode == "title" ? "checkmark" : "textformat.abc")
                }
                Button { sortMode = "artist" } label: {
                    Label("Artist", systemImage: sortMode == "artist" ? "checkmark" : "person")
                }
            }
            Section {
                Button { withAnimation { groupByArtist.toggle() } } label: {
                    Label("Group by artist", systemImage: groupByArtist ? "checkmark" : "rectangle.3.group")
                }
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: groupByArtist ? "rectangle.3.group" : "arrow.up.arrow.down")
                Text(groupByArtist ? "Artist" : sortLabel)
            }
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 5)
            .background(Color.accentColor.opacity(0.14), in: Capsule())
            .foregroundStyle(Color.accentColor)
        }
        .buttonStyle(.borderless)
    }

    var body: some View {
        ScrollViewReader { proxy in
        NavigationStack {
            Form { Group {
                JobsSection()

                // Primary actions right at the top: Add a song (YouTube / File) + Ultimate Guitar My Tabs
                Section {
                    HStack(spacing: 10) {
                        Button { showAdd = true } label: {
                            Label("Add song", systemImage: "plus")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 9)
                                .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 10))
                                .foregroundStyle(Color(red: 0.04, green: 0.06, blue: 0.13))
                        }
                        .buttonStyle(.borderless)

                        Button { showTabs = true } label: {
                            Label(ugLibrary.isEmpty ? "Tabs" : "My Tabs (\(ugLibrary.count))", systemImage: "guitars")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 9)
                                .background(Color.accentColor.opacity(0.14), in: RoundedRectangle(cornerRadius: 10))
                                .foregroundStyle(Color.accentColor)
                        }
                        .buttonStyle(.borderless)
                    }
                    .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 4, trailing: 0))
                    .listRowBackground(Color.clear)
                }

                if !library.isEmpty {
                    // Compact search + sort/group row
                    Section {
                        HStack(spacing: 8) {
                            Image(systemName: "magnifyingglass").font(.caption).foregroundStyle(.secondary)
                            TextField("Find a song", text: $filter)
                                .font(.subheadline)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                            if !filter.isEmpty {
                                Button { filter = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                                    .buttonStyle(.borderless)
                            }
                            sortGroupMenu
                        }
                        .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 10))

                        if !groupByArtist {
                            ForEach(shownSongs) { song in
                                songRow(song)
                            }
                            .onDelete { idx in
                                let shown = shownSongs
                                for i in idx { SongLibrary.delete(shown[i]) }
                                refreshLibrary()
                            }
                            if filter.isEmpty && mainSongsAll.count > Self.shortList {
                                Button(showAll ? "Show fewer" : "Show all \(mainSongsAll.count) songs") { withAnimation { showAll.toggle() } }
                                    .font(.subheadline)
                            } else if !filter.isEmpty && shownSongs.isEmpty {
                                Text("No song matching \u{201C}\(filter)\u{201D}.").font(.subheadline).foregroundStyle(.secondary)
                            }
                        } else if !filter.isEmpty && artistGroups.isEmpty {
                            Text("No song matching \u{201C}\(filter)\u{201D}.").font(.subheadline).foregroundStyle(.secondary)
                        }
                    } header: {
                        HStack {
                            Text(userSongs.isEmpty ? "Starter demos" : "Your songs (\(mainSongsAll.count))")
                            Spacer()
                            if let week = SongLibrary.weekLine {
                                Text(week.replacingOccurrences(of: "This week: ", with: "").replacingOccurrences(of: " practiced", with: " this week"))
                                    .font(.caption)
                                    .textCase(nil)
                                    .foregroundStyle(Color.accentColor)
                            }
                        }
                    }

                    if groupByArtist {
                        ForEach(artistGroups) { group in
                            Section {
                                ForEach(group.songs) { song in
                                    songRow(song, hideArtist: true)
                                }
                                .onDelete { idx in
                                    for i in idx { SongLibrary.delete(group.songs[i]) }
                                    refreshLibrary()
                                }
                            } header: {
                                Text(group.songs.count > 1 ? "\(group.name) (\(group.songs.count))" : group.name)
                            }
                        }
                    }
                }

                // Tuck starter demos (installed + re-downloadable) neatly out of the way once you have your own songs
                if filter.isEmpty && !userSongs.isEmpty && (!demoSongs.isEmpty || !missingDemos.isEmpty) {
                    Section {
                        DisclosureGroup(isExpanded: $showDemos) {
                            ForEach(demoSongs) { song in
                                songRow(song)
                            }
                            .onDelete { idx in
                                for i in idx { SongLibrary.delete(demoSongs[i]) }
                                refreshLibrary()
                            }
                            ForEach(missingDemos) { item in
                                Button { redownloadDemo(item) } label: {
                                    HStack(spacing: 6) {
                                        Text(item.title).font(.subheadline).foregroundStyle(Color.primary).lineLimit(1)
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
                                .listRowInsets(EdgeInsets(top: 5, leading: 14, bottom: 5, trailing: 10))
                            }
                        } label: {
                            HStack(spacing: 6) {
                                Text("Starter demos").font(.subheadline)
                                Text("\(demoSongs.count + missingDemos.count)")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                if let error { Section { Text(error).foregroundStyle(.red) } }
            }.keysRows() }
            .environment(\.defaultMinListRowHeight, 34)
            .keysFormStyle()
            .onAppear {
                DemoCatalog.seedIfNeeded()
                refreshLibrary(); ugLibrary = UGLibrary.load(); renameIDSongs()
                if center.scrollToJob != nil { jumpToNewSong(proxy, delay: 0.45) }
            }
            .onChange(of: center.scrollToJob) {
                if center.scrollToJob != nil { jumpToNewSong(proxy, delay: 0.25) }
            }
            .onChange(of: center.justFinished?.id) { refreshLibrary(); CloudSync.shared.kick() }
            .onReceive(NotificationCenter.default.publisher(for: CloudSync.changed)) { _ in refreshLibrary() }
            .navigationDestination(isPresented: $showTabs) {
                UGLibraryView(onUseTab: onUseTab, onOpenSong: openSong)
            }
            .onChange(of: center.showSongsRequest) {
                guard center.showSongsRequest != nil else { return }
                center.showSongsRequest = nil
                showTabs = false
                showAdd = false
                library = SongLibrary.all()
            }
            .navigationTitle("Songs")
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
            .sheet(isPresented: $showAdd) {
                AddSongSheet()
            }
        }
        }
    }

    /// Scrolls Songs to the top, where the song just started is the first row under Making now. Waits for a
    /// picker sheet or the drawer to finish moving, and for the new row to be in the list.
    private func jumpToNewSong(_ proxy: ScrollViewProxy, delay: Double) {
        guard let id = center.scrollToJob else { return }
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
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
        let base = backend, key = KeychainHelper.backendKey
        let old = library.filter { $0.title.range(of: "^[A-Za-z0-9_-]{11}$", options: .regularExpression) != nil }
        guard !base.isEmpty, !old.isEmpty else { return }
        Task {
            var changed = false
            for s in old {
                guard let n = await MacBackend.name(for: "https://www.youtube.com/watch?v=\(s.title)", backend: base, key: key) else { continue }
                let renamed = await MainActor.run { () -> Bool? in
                    guard JobCenter.shared.active.isEmpty else { return nil }
                    return SongLibrary.rename(s, to: SongLibrary.safeName(n))
                }
                guard let renamed else { break }
                if renamed { changed = true }
            }
            if changed { await MainActor.run { library = SongLibrary.all() } }
        }
    }
}

/// Focused sheet for making a new song. YouTube search is the screen; the ways that are rarely used (an audio file,
/// the Mac server, a-Shell) are in its More menu, and it always opens on YouTube again.
private struct AddSongSheet: View {
    @Environment(\.dismiss) private var dismiss
    @AppStorage("fastModels") private var fastModels = false
    /// "ipad" (YouTube, made here), "file", "link" (via the Mac), "ashell", or "timings" (how long the last song took).
    @State private var source = "ipad"
    @AppStorage(KeysTheme.lightKey) private var light = false
    @FocusState private var searching: Bool
    @AppStorage("lastReport") private var report = ""
    /// A phone on its side: the keyboard takes half the screen, so the search box moves into the top bar.
    @Environment(\.verticalSizeClass) private var heightClass
    private var short: Bool { heightClass == .compact }
    @AppStorage("backend") private var savedBackend = ""
    @AppStorage(MacLink.key) private var useMac = false
    private var backend: String { useMac ? savedBackend : "" }
    @State private var backendKey = KeychainHelper.backendKey
    @State private var link = ""
    @State private var song: URL?
    @State private var showImporter = false
    @State private var showPicker = false
    @State private var error: String?
    @State private var added: String?
    @State private var macStatus: Bool?
    @State private var suggestions: [YTSuggestion] = []
    /// Plays results in the list, and the ones already added from it.
    @StateObject private var listPreview = ListPreview()
    @ObservedObject private var ideas = IdeasModel.shared
    @State private var made: Set<String> = []
    /// Results order: "views" (most watched first) or "newest". Remembered.
    @AppStorage("youTubeSort") private var sort = "views"
    /// Mixes and playlists (over 12 minutes) stay hidden until asked for, unless they're all there is.
    @State private var showLong = false
    private var longCount: Int { results.filter(\.isLong).count }
    private var hidesLong: Bool { !showLong && longCount > 0 && longCount < results.count }
    private var sortedResults: [YTResult] {
        let list = hidesLong ? results.filter { !$0.isLong } : results
        return sort == "newest" ? YouTubeFinder.byNewest(list) : YouTubeFinder.byViews(list)
    }
    @State private var results: [YTResult] = []
    @State private var preview: YTResult?
    @State private var resultsFor = ""
    @State private var searchingNow = false
    @State private var searchError: String?
    @State private var suggestTask: Task<Void, Never>?
    @State private var searchTask: Task<Void, Never>?
    @State private var spotify: SpotifyTrack?
    @State private var readingSpotify = false
    private let center = JobCenter.shared

    private var isLink: Bool {
        let t = link.trimmingCharacters(in: .whitespaces).lowercased()
        return t.hasPrefix("http://") || t.hasPrefix("https://") || t.hasPrefix("www.") || t.hasPrefix("youtu.be/")
            || t.hasPrefix("youtube.com/") || t.hasPrefix("m.youtube.com/") || t.hasPrefix("music.youtube.com/")
    }

    private var isPlaylist: Bool { SongIdeas.isPlaylist(link) }
    private var isSpotify: Bool { SpotifyLink.isSpotify(link) && !isPlaylist }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
            Form { Group {
                if source == "file" {
                    Section {
                        Button(song == nil ? "Pick a song from Files" : song!.lastPathComponent) { showImporter = true }
                        Button {
                            startFile()
                        } label: {
                            Text("Make this song").frame(maxWidth: .infinity)
                        }
                        .disabled(song == nil)
                    } footer: {
                        Text("Runs on this \(thisDevice) in about half the song's length.")
                    }
                } else if source == "ipad" {
                    youTubeSections
                } else if source == "timings" {
                    Section {
                        Text(report).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                        Button("Copy details") { UIPasteboard.general.string = report }
                    }
                } else if source == "ashell" {
                    Section {
                        TextField("Paste a YouTube link", text: $link)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        Button("Use a-Shell for this link") { runShortcut() }
                            .disabled(!isLink)
                    } footer: {
                        Text("Only for when YouTube downloads stop working in Keys: the free a-Shell app can fetch the audio instead.")
                    }
                    Section("Set up once") {
                        Link("Open a-Shell in the App Store", destination: URL(string: "https://apps.apple.com/app/a-shell/id1473805438")!)
                        Button("Copy setup lines") { UIPasteboard.general.string = Self.aShellSetup; error = nil; added = "Setup lines copied. Paste them in a-Shell." }
                        Text("Shortcut \u{201C}\(Self.shortcutName)\u{201D}: Receive URLs/Text → URL Encode → a-Shell Execute Command → Wait to Return → Get File undercover-keys/song.m4a → Open in Keys.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                } else if source == "link" {
                    Section {
                        HStack {
                            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                            TextField("Search YouTube or paste a link", text: $link)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .submitLabel(isLink ? .go : .search)
                                .onSubmit { if isPlaylist { return }; isSpotify ? findSpotify() : isLink ? startLink() : runSearch() }
                            if !link.isEmpty {
                                Button { link = ""; results = []; suggestions = []; searchError = nil } label: {
                                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                                }
                                .buttonStyle(.borderless)
                            }
                            Button("Paste") { if let s = UIPasteboard.general.string { link = s.trimmingCharacters(in: .whitespacesAndNewlines) } }
                                .buttonStyle(.borderless)
                        }
                        if isPlaylist {
                            Text("That's a playlist. Paste it on the YouTube screen to get suggestions from it.").foregroundStyle(.secondary)
                        } else if isSpotify {
                            Button("Find this Spotify song on YouTube") { findSpotify() }
                                .disabled(readingSpotify)
                        } else if isLink {
                            Button("Make this song") { startLink() }
                                .disabled(backend.isEmpty)
                        } else if !suggestions.isEmpty {
                            ForEach(suggestions) { s in
                                Button { link = s.query; runSearch() } label: { YTSuggestionRow(suggestion: s) }
                                    .buttonStyle(.plain)
                            }
                        }
                    } footer: {
                        Text("Your Mac downloads and processes the song on the same Wi-Fi or Tailscale.")
                    }

                    if searchingNow || !results.isEmpty || searchError != nil {
                        Section(resultsFor.isEmpty ? "Results" : "Results for \u{201C}\(resultsFor)\u{201D}") {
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
                        }
                    }

                    Section("Your Mac") {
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
                    }
                    .onAppear { backendKey = KeychainHelper.backendKey; checkMac() }
                    .onChange(of: backend) { checkMac() }
                    .onChange(of: backendKey) { KeychainHelper.backendKey = backendKey; checkMac() }
                }

                if let added { Section { Label(added, systemImage: "checkmark.circle").foregroundStyle(.secondary) } }
                if let error { Section { Text(error).foregroundStyle(.red) } }
            }.keysRows() }
            .keysFormStyle()
            // on the whole form: the box can be in the top bar, and a section there missed its first change
            .onChange(of: link) { typed() }
            .contentMargins(.top, short ? 8 : nil, for: .scrollContent)
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle(sourceTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if source == "ipad" {
                        Button(made.isEmpty ? "Close" : "Done") { dismiss() }
                    } else {
                        Button { go("ipad") } label: { Label("YouTube", systemImage: "chevron.backward") }.labelStyle(.titleAndIcon)
                    }
                }
                ToolbarItem(placement: .principal) {
                    if short && source == "ipad" {
                        searchBox.frame(minWidth: 280, idealWidth: 480, maxWidth: 520)
                    } else {
                        Text(sourceTitle).font(.headline)
                    }
                }
                ToolbarItem(placement: .primaryAction) {
                    if source == "ipad" {
                        Menu {
                            Button { go("file"); showImporter = true } label: { Label("Use an audio file", systemImage: "folder") }
                            if useMac { Button { go("link") } label: { Label("Make it on your Mac", systemImage: "desktopcomputer") } }
                            Button { go("ashell") } label: { Label("YouTube not working?", systemImage: "wrench.and.screwdriver") }
                            if !report.isEmpty {
                                Divider()
                                Button { go("timings") } label: { Label("Last song timings", systemImage: "timer") }
                            }
                        } label: { Label("More ways to add a song", systemImage: "ellipsis.circle") }
                    }
                }
            }
            .onAppear {
                backendKey = KeychainHelper.backendKey
                ideas.loadIfNeeded()
                // ready to type; the sheet has to be up before it can take the keyboard. Not on a phone with
                // suggestions to show: the keyboard would cover them.
                let covers = thisDevice == "iPhone" && ideas.hasSource
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { if source == "ipad" && !showPicker && !covers { searching = true } }
            }
            .onDisappear { listPreview.stop() }
            .sheet(isPresented: $showPicker) {
                if let sp = spotify {
                    YouTubePicker(query: sp.query, title: "Tap \u{201C}\(sp.title)\u{201D}" + (sp.length.map { " (\($0))" } ?? "")) { picked in
                        center.makeOnDevice(youtube: picked, fast: fastModels, title: SongLibrary.safeName(sp.songName), keepName: true)
                        link = ""; error = nil; spotify = nil
                        dismiss()
                    }
                } else {
                    YouTubePicker(query: isLink ? "" : link.trimmingCharacters(in: .whitespaces), title: "Tap the song") { picked in
                        link = picked
                        makeHere()
                    }
                }
            }
            .sheet(item: $preview) { v in
                YTPreviewSheet(video: v) {
                    if source == "link" { link = v.link; results = []; startLink() } else { makeFromList(v) }
                }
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
            // More ideas is under the list: go back up to the first of the new songs
            .onChange(of: ideas.ideas.first?.id) { old, new in
                guard old != nil, let new, link.isEmpty else { return }
                DispatchQueue.main.async { withAnimation { proxy.scrollTo(new, anchor: UnitPoint(x: 0.5, y: 0.15)) } }
            }
            }
        }
    }

    /// The search box, then what goes with what's in it: suggestions, results to hear and make, or a link's button.
    @ViewBuilder private var youTubeSections: some View {
        if !short {
            Section {
                searchBox
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            } footer: {
                Text("Type a song or artist, or paste a YouTube or Spotify link to a song or playlist.")
            }
        }
        if link.isEmpty { ideasSection }
        Section {
            if isPlaylist {
                Button { usePlaylist() } label: { Label("Suggest songs from this playlist", systemImage: "sparkles") }
            } else if isSpotify {
                Button { findSpotify() } label: {
                    HStack {
                        Label("Find this Spotify song on YouTube", systemImage: "music.note")
                        if readingSpotify { Spacer(); ProgressView() }
                    }
                }
                .disabled(readingSpotify)
            } else if isLink {
                Button { makeHere() } label: { Label("Make this song", systemImage: "pianokeys") }
            } else if resultsFor.isEmpty {
                // on a short screen the suggestions need the room; the keyboard's search key does the same
                if !typedText.isEmpty && (!short || suggestions.isEmpty) {
                    Button { runSearch() } label: {
                        Label("Search YouTube for \u{201C}\(typedText)\u{201D}", systemImage: "magnifyingglass").lineLimit(1)
                    }
                }
                ForEach(suggestions) { s in
                    Button { link = s.query; runSearch() } label: { YTSuggestionRow(suggestion: s) }
                        .buttonStyle(.plain)
                }
            } else {
                if searchingNow { HStack(spacing: 10) { ProgressView(); Text("Searching YouTube…") } }
                if let searchError { Text(searchError).foregroundStyle(.orange) }
                if results.count > 1 {
                    Picker("Sort by", selection: $sort) {
                        Text("Most viewed").tag("views")
                        Text("Newest").tag("newest")
                    }
                    .pickerStyle(.segmented)
                }
                ForEach(sortedResults) { v in
                    YTSongRow(video: v, preview: listPreview, made: made.contains(v.id)) { makeFromList(v) } onWatch: {
                        listPreview.stop(); preview = v
                    }
                }
                if hidesLong {
                    Button { showLong = true } label: {
                        Label(longCount == 1 ? "Show 1 video over 12 minutes" : "Show \(longCount) videos over 12 minutes", systemImage: "clock")
                    }
                }
                if !searchingNow {
                    Button { listPreview.stop(); showPicker = true } label: { Label("See more on YouTube", systemImage: "play.rectangle.fill") }
                }
            }
        } header: {
            if let sp = spotify, !resultsFor.isEmpty {
                Text("\u{201C}\(sp.title)\u{201D} from Spotify" + (sp.length.map { ", \($0)" } ?? "")).textCase(nil)
            }
        } footer: {
            if !results.isEmpty { Text("Tap a song to hear it. Make as many as you like: they're made one after another, and show up in Songs.") }
        }
    }

    /// Before anything is typed: songs you might like, from your songs or a pasted playlist.
    @ViewBuilder private var ideasSection: some View {
        if ideas.hasSource {
            Section {
                if ideas.loading && ideas.ideas.isEmpty {
                    HStack(spacing: 10) { ProgressView(); Text("Finding songs you might like…") }
                }
                if let e = ideas.error { Text(e).foregroundStyle(.orange) }
                ForEach(ideas.ideas) { i in
                    YTSongRow(video: i.video, preview: listPreview, made: made.contains(i.id), note: "Like " + i.because.prefix(2).joined(separator: " and ")) {
                        makeFromList(i.video)
                    } onWatch: { listPreview.stop(); preview = i.video }
                }
                if !ideas.loading || !ideas.ideas.isEmpty {
                    Button { listPreview.stop(); ideas.more() } label: {
                        HStack {
                            Label("More ideas", systemImage: "arrow.clockwise")
                            if ideas.loading { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(ideas.loading)
                }
                if !ideas.playlistLink.isEmpty {
                    Button { listPreview.stop(); ideas.useMySongs() } label: { Label("Suggest from my songs instead", systemImage: "music.note.list") }
                }
            } header: {
                Text(ideas.playlistLink.isEmpty ? "Suggested from your songs"
                     : "Suggested from \(ideas.playlistName.isEmpty ? "your playlist" : ideas.playlistName)").textCase(nil)
            }
        }
    }

    private func usePlaylist() {
        guard isPlaylist else { return }
        listPreview.stop(); searching = false
        ideas.use(playlist: link)
        link = ""
    }

    private var typedText: String { link.trimmingCharacters(in: .whitespaces) }

    private var sourceTitle: String {
        switch source {
        case "file": return "Audio file"
        case "link": return "Make it on your Mac"
        case "ashell": return "YouTube with a-Shell"
        case "timings": return "Last song timings"
        default: return "Add song"
        }
    }

    /// Changes the way of adding a song, and clears what the last one left behind.
    private func go(_ to: String) {
        suggestTask?.cancel(); searchTask?.cancel()
        suggestions = []; results = []; searchError = nil; resultsFor = ""; searchingNow = false
        error = nil; added = nil; searching = false; spotify = nil
        listPreview.stop()
        source = to
    }

    /// The big YouTube search box: what this screen is for.
    private var searchBox: some View {
        HStack(spacing: 12) {
            Image(systemName: "magnifyingglass").font((short ? Font.body : .title3).weight(.semibold)).foregroundStyle(KeysTheme.accent(light))
            TextField("Search YouTube", text: $link)
                .font(short ? .body : .title3)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(isLink ? .go : .search)
                .focused($searching)
                .onSubmit { isPlaylist ? usePlaylist() : isSpotify ? findSpotify() : isLink ? makeHere() : runSearch() }
            if link.isEmpty {
                Button("Paste") { if let s = UIPasteboard.general.string { link = s.trimmingCharacters(in: .whitespacesAndNewlines) } }
                    .buttonStyle(.borderless)
            } else {
                Button { link = ""; suggestions = []; searching = true } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Clear")
            }
        }
        .padding(.horizontal, short ? 14 : 20)
        .frame(minHeight: short ? 36 : 58)
        .background(KeysTheme.card(light), in: Capsule())
        .overlay(Capsule().strokeBorder(KeysTheme.accent(light).opacity(searching ? 1 : 0.55), lineWidth: 1.5))
        .contentShape(Rectangle())
        .onTapGesture { searching = true }
    }

    private func typed() {
        suggestTask?.cancel()
        let q = link.trimmingCharacters(in: .whitespaces)
        guard source == "ipad" || source == "link" else { return }
        if source == "ipad" && q != resultsFor && !resultsFor.isEmpty {
            // new words: back to suggestions
            searchTask?.cancel(); listPreview.stop()
            results = []; searchError = nil; resultsFor = ""; searchingNow = false; spotify = nil
        }
        if isLink || isSpotify || isPlaylist || q.isEmpty || q == resultsFor { suggestions = []; return }
        suggestTask = Task {
            try? await Task.sleep(nanoseconds: 250_000_000)
            if Task.isCancelled { return }
            let s = await YouTubeSuggest.fetch(q)
            if Task.isCancelled { return }
            await MainActor.run { if link.trimmingCharacters(in: .whitespaces) == q { suggestions = s } }
        }
    }

    private func runSearch() {
        let q = link.trimmingCharacters(in: .whitespaces)
        let here = source == "ipad"
        guard !q.isEmpty, !isLink, here || !backend.isEmpty else { return }
        listPreview.stop(); searching = false
        suggestTask?.cancel(); searchTask?.cancel()
        suggestions = []; results = []; showLong = false; searchError = nil; resultsFor = q; searchingNow = true
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        let base = backend, key = backendKey
        searchTask = Task {
            do {
                let r = here ? try await YouTubeFinder.search(q) : try await YouTubeSearchAPI.search(q, backend: base, key: key)
                await MainActor.run {
                    guard resultsFor == q, !Task.isCancelled else { return }
                    results = r; searchingNow = false
                    if r.isEmpty { searchError = "No videos found." }
                }
            } catch {
                await MainActor.run {
                    guard resultsFor == q, !Task.isCancelled, !(error is CancellationError) else { return }
                    searchingNow = false; searchError = error.localizedDescription
                }
            }
        }
    }

    private func pasteSetupLink() {
        guard let text = UIPasteboard.general.string, let comps = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            error = "Copy the setup link from ./mac-service.sh link first."; return
        }
        let items = comps.queryItems ?? []
        if let b = items.first(where: { $0.name == "backend" })?.value { savedBackend = b }
        if let k = items.first(where: { $0.name == "key" })?.value { backendKey = k; KeychainHelper.backendKey = k }
        if items.contains(where: { $0.name == "backend" }) { error = nil } else { error = "That isn't the setup link from your Mac." }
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

    private func startLink() {
        guard isLink else { return }
        var url = link.trimmingCharacters(in: .whitespaces)
        if !url.lowercased().hasPrefix("http") { url = "https://" + url }
        let title = (MacBackend.fileName(for: url) as NSString).deletingPathExtension
        center.makeOnMac(link: url, title: title, nameFromMac: true, backend: backend, key: backendKey)
        link = ""; results = []; suggestions = []; error = nil
        dismiss()
    }

    static let shortcutName = "Undercover Keys YouTube"
    static let aShellSetup = """
    mkdir -p ~/Documents/undercover-keys && curl -sL https://raw.githubusercontent.com/jodeit/midi_maker/main/ios/ashell/ukget.py -o ~/Documents/undercover-keys/ukget.py && pip install --no-deps --upgrade yt-dlp mutagen && echo Undercover Keys is set up
    """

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
        added = "Getting it with a-Shell. You'll be brought back here when ready."
    }

    private func findSpotify() {
        guard !readingSpotify else { return }
        readingSpotify = true; error = nil; added = nil
        let text = link, onMac = source == "link"
        Task {
            do {
                let t = try await SpotifyLink.lookup(text)
                await MainActor.run {
                    readingSpotify = false
                    link = t.query; runSearch()
                    if !onMac { spotify = t }
                }
            } catch {
                await MainActor.run { readingSpotify = false; self.error = error.localizedDescription }
            }
        }
    }

    /// Adds a song from the results and stays on the list, so more can be added.
    private func makeFromList(_ v: YTResult) {
        guard made.insert(v.id).inserted else { return }
        let named = spotify?.songName ?? (resultsFor.isEmpty ? ideas.ideas.first { $0.id == v.id }?.songName : nil)
        let name = named ?? YouTubeDirect.songName(title: v.title, author: v.channel)
        center.makeOnDevice(youtube: v.link, fast: fastModels, title: SongLibrary.safeName(name), keepName: named != nil)
    }

    private func makeHere() {
        guard isLink else { return }
        guard YouTubeDirect.videoID(link) != nil else { error = "That doesn't look like a YouTube video link."; return }
        center.makeOnDevice(youtube: link.trimmingCharacters(in: .whitespacesAndNewlines), fast: fastModels)
        link = ""; error = nil
        dismiss()
    }

    private func startFile() {
        guard let song else { return }
        center.makeOnDevice(file: song, fast: fastModels)
        self.song = nil; error = nil
        dismiss()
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
