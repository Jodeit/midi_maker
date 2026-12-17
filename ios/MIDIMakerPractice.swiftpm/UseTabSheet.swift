import SwiftUI

/// A tab picked in the Ultimate Guitar browser: its page data, name, and the YouTube videos UG found for it.
struct UGPicked: Identifiable {
    let id = UUID()
    var data: String
    var title: String
    var artist: String
    var videos: [Video]
    /// What the tab brought: chord names (timed or not) and lyrics. nil from an older reader.
    var status: UGStatus? = nil
    /// The tab's page, so My Tabs can tell which tabs have songs.
    var url = ""

    struct Video: Decodable, Hashable, Identifiable { var id: String; var title: String; var thumb: String; var plain: Bool }
    struct Read: Decodable {
        struct Meta: Decodable { var title: String?; var artist: String? }
        var tab: String
        var meta: Meta
        var videos: [Video]
        var status: UGStatus?
    }

    /// One line on what the song will get from this tab.
    var found: String? {
        guard let s = status else { return nil }
        let chords = s.chords > 0
            ? (s.syllables > 0 ? "Chords timed to the recording" : "\(s.chords) chords, lined up with the recording")
            : "No chord names on this page, so the chords will come from the recording"
        let lyrics = s.syllables > 0 ? "lyrics that light up word by word" : s.lines > 0 ? "timed lyrics" : s.chords > 0 ? "lyrics from the tab" : "no lyrics"
        return chords + ", " + lyrics + "."
    }
}

/// "Use this tab": make the whole lesson in one go (the song from the tab's video, on your Mac, saved in Songs with
/// the tab attached and its chords lined up), or attach the tab to a song you already have, or just the chords.
struct UseTabSheet: View {
    let picked: UGPicked
    var onUseTab: (String) -> Void
    var onOpenSong: (Song) -> Void
    @Environment(\.dismiss) private var dismiss
    @AppStorage("backend") private var savedBackend = ""
    @AppStorage(MacLink.key) private var useMac = false
    /// The Mac's address, or "" while Keys is iPad-only (see MacLink).
    private var backend: String { useMac ? savedBackend : "" }
    private var backendKey: String { KeychainHelper.backendKey }
    @State private var video = ""
    @State private var pasted = ""
    @State private var added = false
    @State private var error: String?
    @State private var songs: [Song] = []
    @State private var preview: YTResult?
    @State private var found: [YTResult] = []
    @State private var searching = false
    @State private var searched = false
    @State private var searchError: String?

    /// UG's videos for this song, then any found by searching YouTube.
    private var choices: [YTResult] {
        let ug = picked.videos.map { YTResult(id: $0.id, title: $0.title, channel: "", views: nil, duration: nil, thumb: $0.thumb, official: false) }
        return ug + found.filter { f in !ug.contains { $0.id == f.id } }
    }

    private func findOnYouTube() {
        let q = [picked.artist, picked.title].filter { !$0.isEmpty }.joined(separator: " ")
        searching = true; searchError = nil
        let base = backend, key = backendKey
        Task {
            do {
                let r = try await YouTubeSearchAPI.search(q, backend: base, key: key)
                await MainActor.run {
                    found = r; searching = false; searched = true
                    if video.isEmpty { video = r.first?.id ?? "" }
                    if r.isEmpty { searchError = "No videos found." }
                }
            } catch {
                await MainActor.run { searching = false; searchError = error.localizedDescription }
            }
        }
    }
    @AppStorage("trimIntro") private var trimIntro = true
    /// Where "Make this song" makes it: "ipad" (default, works anywhere) or "mac" (faster, needs your Mac).
    @AppStorage("tabWhere") private var tabWhere = "ipad"
    @AppStorage("fastModels") private var fastModels = false
    @State private var picking = false
    private var onMac: Bool { !backend.isEmpty && tabWhere == "mac" }

    private var name: String {
        SongLibrary.safeName([picked.title, picked.artist].filter { !$0.isEmpty }.joined(separator: " - "))
    }

    /// Validated canonical YouTube watch link parsed from `pasted`, or nil if empty/invalid.
    private var validPastedLink: String? {
        let p = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !p.isEmpty else { return nil }
        let urlString = p.lowercased().hasPrefix("http://") || p.lowercased().hasPrefix("https://") ? p : "https://" + p
        guard let url = URL(string: urlString),
              let scheme = url.scheme?.lowercased(), (scheme == "https" || scheme == "http"),
              let host = url.host?.lowercased(),
              (host == "youtube.com" || host.hasSuffix(".youtube.com") || host == "youtu.be"),
              let id = YouTubeDirect.videoID(p) else { return nil }
        return "https://www.youtube.com/watch?v=\(id)"
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading) {
                        Text(picked.title.isEmpty ? "This tab" : picked.title).font(.headline)
                        if !picked.artist.isEmpty { Text(picked.artist).foregroundStyle(.secondary) }
                        if let f = picked.found { Text(f).font(.footnote).foregroundStyle(.secondary).padding(.top, 2) }
                    }
                }
                Section {
                    ForEach(choices) { v in
                        HStack(spacing: 10) {
                            Button { video = v.id } label: {
                                HStack {
                                    Image(systemName: video == v.id ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(video == v.id ? Color(red: 0.18, green: 0.9, blue: 0.77) : .secondary)
                                    YTResultRow(video: v)
                                }
                            }
                            .buttonStyle(.borderless)
                            Button { preview = v } label: { Image(systemName: "play.circle").font(.title2) }
                                .buttonStyle(.borderless)
                        }
                    }
                    if searching { HStack { ProgressView(); Text("Searching YouTube…") } }
                    if let searchError { Text(searchError).foregroundStyle(.orange) }
                    if !searched && !backend.isEmpty && onMac {
                        Button(picked.videos.isEmpty ? "Find it on YouTube" : "More from YouTube") { findOnYouTube() }.disabled(searching)
                    } else if !onMac {
                        Button(picked.videos.isEmpty ? "Find it on YouTube" : "Pick another on YouTube") { picking = true }
                    }
                    TextField("Or paste a YouTube link", text: $pasted)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                } header: { Text("Recording") } footer: {
                    Text(picked.videos.isEmpty
                         ? "Tap Find it on YouTube, then tap a video to watch it before you make the song."
                         : "The videos Ultimate Guitar shows for this song; the first is usually the original recording. Tap ▶ to watch one first.")
                }
                Section {
                    if !backend.isEmpty {
                        Picker("Make it on", selection: $tabWhere) {
                            Text("This \(thisDevice)").tag("ipad")
                            Text("My Mac").tag("mac")
                        }
                        .pickerStyle(.segmented)
                    }
                    if onMac { Toggle("Skip the video's intro", isOn: $trimIntro) }
                    if added {
                        Label(onMac ? "Added. Your Mac is making it. Taking you to Songs, where you can watch it get made."
                                    : "Added. This \(thisDevice) is making it (keep the app open). Taking you to Songs, where you can watch it get made.",
                              systemImage: "checkmark.circle.fill")
                            .foregroundStyle(Color(red: 0.18, green: 0.9, blue: 0.77))
                    } else {
                        Button("Make this song") { make() }
                            .disabled(validPastedLink == nil && (!pasted.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || video.isEmpty))
                    }
                } footer: {
                    Text(onMac
                         ? "Your Mac downloads the video, makes the two-hand MIDI, splits the song into vocals, drums, bass, guitar, piano and the rest for the mixer, and finds the beats. The song is saved in Songs with this tab, and opens with the chords lined up. Then use Part to add the fills. Skip the video's intro cuts talking or sound effects before the music starts; turn it off if a song's quiet opening gets cut."
                         : "This \(thisDevice) gets the video's audio, makes the two-hand MIDI and the vocals and band tracks, all on its own (a few minutes; it pauses if you leave the app). The song is saved in Songs with this tab, and opens with the chords lined up. Then use Part to add the fills.")
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                Section("Or") {
                    Button("Use with the song that's open") { dismiss(); onUseTab(picked.data) }
                    if !songs.isEmpty {
                        Menu("Attach to one of my songs") {
                            ForEach(songs) { s in Button(s.title) { attach(s) } }
                        }
                    }
                }
            }
            .navigationTitle("Use this tab")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(added ? "Done" : "Cancel") { dismiss() } }
            }
            .onAppear {
                songs = SongLibrary.all()
                if video.isEmpty { video = picked.videos.first?.id ?? "" }
                if picked.videos.isEmpty && onMac && !searched && !searching { findOnYouTube() }
            }
            .sheet(isPresented: $picking) {
                YouTubePicker(query: [picked.artist, picked.title].filter { !$0.isEmpty }.joined(separator: " "), title: "Tap the recording") { link in
                    // picked from its preview with "Make this song": make it once the browser sheet is gone
                    pasted = link
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { make() }
                }
            }
            .sheet(item: $preview) { v in
                YTPreviewSheet(video: v, action: "Make this song") { video = v.id; pasted = ""; make() }
            }
        }
    }

    private func attach(_ s: Song) {
        SongLibrary.saveTab(picked.data, for: s)
        dismiss()
        onOpenSong(s)
    }

    /// Starts the song on this iPad or your Mac and comes straight back; it's made in the background (JobCenter).
    private func make() {
        guard !added else { return }
        error = nil
        let p = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
        let link: String
        if !p.isEmpty {
            guard let valid = validPastedLink else {
                error = "That doesn't look like a YouTube video link."
                return
            }
            link = valid
        } else {
            guard YouTubeEmbed.isValidVideoID(video) else {
                error = "Pick a recording or paste a YouTube link first."
                return
            }
            link = "https://www.youtube.com/watch?v=\(video)"
        }
        if onMac {
            JobCenter.shared.makeOnMac(link: link, title: name, trim: trimIntro, tab: picked.data, backend: backend, key: backendKey)
        } else {
            JobCenter.shared.makeOnDevice(youtube: link, fast: fastModels, title: name, tab: picked.data)
        }
        added = true
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 900_000_000)
            dismiss()
            // then go back to Songs, where it shows under Making now (not back to the tab's page)
            try? await Task.sleep(nanoseconds: 400_000_000)
            JobCenter.shared.showSongsRequest = UUID()
        }
    }
}
