import SwiftUI

/// A tab picked in the Ultimate Guitar browser: its page data, name, and the YouTube videos UG found for it.
struct UGPicked: Identifiable {
    let id = UUID()
    var data: String
    var title: String
    var artist: String
    var videos: [Video]

    struct Video: Decodable, Hashable, Identifiable { var id: String; var title: String; var thumb: String; var plain: Bool }
    struct Read: Decodable {
        struct Meta: Decodable { var title: String?; var artist: String? }
        var tab: String
        var meta: Meta
        var videos: [Video]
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
    @State private var findingVideo = false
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
                    }
                }
                if !picked.videos.isEmpty {
                    Section {
                        Picker("Recording", selection: $video) {
                            ForEach(picked.videos) { v in
                                HStack {
                                    AsyncImage(url: URL(string: v.thumb)) { $0.resizable().scaledToFill() } placeholder: { Color.secondary.opacity(0.2) }
                                        .frame(width: 80, height: 45).clipShape(RoundedRectangle(cornerRadius: 4))
                                    Text(v.title).font(.callout).lineLimit(2)
                                }
                                .tag(v.id)
                            }
                        }
                        .pickerStyle(.inline)
                        .labelsHidden()
                        .disabled(running)
                    } header: { Text("Recording") } footer: {
                        Text("The videos Ultimate Guitar shows for this song. The first is usually the original recording.")
                    }
                }
                if picked.videos.isEmpty {
                    Section {
                        TextField("Paste a YouTube link for this song", text: $pasted)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        Button("Find it on YouTube") { findingVideo = true }.disabled(running)
                    } header: { Text("Recording") } footer: {
                        Text("No videos came with this page. Tap Find it on YouTube and tap the recording, or paste a link.")
                    }
                }
                Section {
                    Toggle("Skip the video's intro", isOn: $trimIntro).disabled(running)
                    Button(running ? "Working…" : "Make the song from this video") { make() }
                        .disabled((picked.videos.isEmpty ? !pasted.contains("http") : video.isEmpty) || backend.isEmpty || running)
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
            }
            .interactiveDismissDisabled(running)
            .sheet(isPresented: $findingVideo) {
                YouTubePicker(query: [picked.artist, picked.title].filter { !$0.isEmpty }.joined(separator: " ")) { pasted = $0 }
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
        let link = picked.videos.isEmpty ? p : "https://www.youtube.com/watch?v=\(video)"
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
