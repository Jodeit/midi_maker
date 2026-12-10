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
    @AppStorage("backend") private var backend = ""
    @AppStorage("backendKey") private var backendKey = ""
    @State private var video = ""
    @State private var pasted = ""
    @State private var running = false
    @State private var stage = ""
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

    private var name: String {
        SongLibrary.safeName([picked.title, picked.artist].filter { !$0.isEmpty }.joined(separator: " - "))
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
                    .disabled(running)
                    if searching { HStack { ProgressView(); Text("Searching YouTube…") } }
                    if let searchError { Text(searchError).foregroundStyle(.orange) }
                    if !searched && !backend.isEmpty {
                        Button(picked.videos.isEmpty ? "Find it on YouTube" : "More from YouTube") { findOnYouTube() }.disabled(running || searching)
                    }
                    TextField("Or paste a YouTube link", text: $pasted)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .disabled(running)
                } header: { Text("Recording") } footer: {
                    Text(picked.videos.isEmpty
                         ? "Tap Find it on YouTube, then pick the recording. Tap ▶ to watch one first."
                         : "The videos Ultimate Guitar shows for this song; the first is usually the original recording. Tap ▶ to watch one first.")
                }
                Section {
                    Toggle("Skip the video's intro", isOn: $trimIntro).disabled(running)
                    Button(running ? "Working…" : "Make this song") { make() }
                        .disabled((pasted.contains("http") ? false : video.isEmpty) || backend.isEmpty || running)
                    if backend.isEmpty {
                        Text("Needs your Mac: set it up once under Songs → Link (via your Mac).").font(.footnote).foregroundStyle(.secondary)
                    }
                } footer: {
                    Text("Your Mac downloads the video, makes the two-hand MIDI, splits the song into vocals, drums, bass, guitar, piano and the rest for the mixer, and finds the beats. The song is saved in Songs with this tab, and opens with the chords lined up. Then use Part to add the fills. Skip the video's intro cuts talking or sound effects before the music starts; turn it off if a song's quiet opening gets cut.")
                }
                if running || !stage.isEmpty {
                    Section("Progress") {
                        Text(stage)
                        if running { ProgressView() }
                    }
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                Section("Or") {
                    Button("Use with the song that's open") { dismiss(); onUseTab(picked.data) }.disabled(running)
                    if !songs.isEmpty {
                        Menu("Attach to one of my songs") {
                            ForEach(songs) { s in Button(s.title) { attach(s) } }
                        }
                        .disabled(running)
                    }
                }
            }
            .navigationTitle("Use this tab")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(running) }
            }
            .onAppear {
                songs = SongLibrary.all()
                if video.isEmpty { video = picked.videos.first?.id ?? "" }
                if picked.videos.isEmpty && !backend.isEmpty && !searched && !searching { findOnYouTube() }
            }
            .interactiveDismissDisabled(running)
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

    private func make() {
        running = true; error = nil; stage = "Sending the video to your Mac"
        UIApplication.shared.isIdleTimerDisabled = true
        let p = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
        let link = p.contains("http") ? p : "https://www.youtube.com/watch?v=\(video)"
        let song = Song(midiURL: SongLibrary.url(for: name + ".mid"))
        let (base, key, data) = (backend, backendKey, picked.data)
        Task {
            let r = await MacBackend.convert(link: link, backend: base, key: key, into: song, trim: trimIntro) { s in Task { @MainActor in stage = s } }
            await MainActor.run {
                running = false
                UIApplication.shared.isIdleTimerDisabled = false
                switch r {
                case .success(let s):
                    SongLibrary.saveTab(data, for: s)
                    stage = "Done."
                    dismiss()
                    onOpenSong(s)
                case .failure(let e):
                    error = e.localizedDescription; stage = ""
                }
            }
        }
    }
}
