import CoreML
import SwiftUI
import UniformTypeIdentifiers

/// Song file -> Demucs (drop vocals + drums) -> Transkun -> hand split -> two-hand MIDI, all on the device.
/// The vocals and band stems are kept too, so the player can play them along with the falling notes.
struct MakeMIDIView: View {
    var onOpen: (Song) -> Void
    /// A tab picked in the Ultimate Guitar browser: its page data, for the player's Chords dialog.
    var onUseTab: (String) -> Void = { _ in }
    @Environment(\.dismiss) private var dismiss
    @AppStorage("fastModels") private var fastModels = false
    @AppStorage("source") private var source = "file"
    @AppStorage("backend") private var backend = ""
    @AppStorage("backendKey") private var backendKey = ""
    @State private var link = ""
    @State private var song: URL?
    @State private var showImporter = false
    @State private var running = false
    @State private var stage = ""
    @State private var progress = 0.0
    @State private var report = ""
    @State private var result: Song?
    @State private var error: String?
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
        guard !running, !q.isEmpty, !isLink, !backend.isEmpty else { return }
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
        NavigationStack {
            Form {
                if !library.isEmpty {
                    // each song opens with its backing tracks (vocals, band, song) when it has them
                    Section("Your songs") {
                        ForEach(library) { song in
                            HStack {
                                // Two buttons in one Form row: without .borderless, a tap anywhere fires both
                                // (the share sheet flashes up, then the dismiss closes it and nothing opens).
                                Button { onOpen(song); dismiss() } label: {
                                    HStack {
                                        Text(song.title)
                                        if song.backing["vocals"] != nil { Image(systemName: "music.mic").foregroundStyle(.secondary) }
                                        if song.hasTab { Image(systemName: "guitars").foregroundStyle(.secondary) }
                                        Spacer()
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.borderless)
                                .disabled(running)
                                Button { renaming = song; newName = song.title; renameError = nil } label: { Image(systemName: "pencil") }
                                    .buttonStyle(.borderless)
                                    .disabled(running)
                                ShareLink(item: song.midiURL) { Image(systemName: "square.and.arrow.up") }
                                    .buttonStyle(.borderless)
                            }
                            .contextMenu {
                                Button { renaming = song; newName = song.title; renameError = nil } label: { Label("Rename", systemImage: "pencil") }
                                Button(role: .destructive) { SongLibrary.delete(song); library = SongLibrary.all() } label: { Label("Delete", systemImage: "trash") }
                            }
                        }
                        .onDelete { idx in
                            for i in idx { SongLibrary.delete(library[i]) }
                            library = SongLibrary.all()
                        }
                    }
                }
                Section {
                    NavigationLink {
                        UGLibraryView(onUseTab: onUseTab, onOpenSong: openSong)
                    } label: {
                        Label(ugLibrary.isEmpty ? "Find a tab" : "Find a tab or pick from My Tabs (\(ugLibrary.count))", systemImage: "guitars")
                    }
                } header: { Text("Ultimate Guitar") } footer: {
                    Text("Search Ultimate Guitar or pick from your saved tabs, tap one, then tap Make this song. Your Mac makes the song with the tab's chords and lyrics lined up. Part in the player switches between Chords, Chords + fills and Full song.")
                }
                Section("Make a new one") {
                    Picker("From", selection: $source) {
                        Text("Song file").tag("file")
                        Text("YouTube (via your Mac)").tag("link")
                    }
                    .pickerStyle(.segmented)
                    .disabled(running)
                }
                if source == "file" {
                    Section {
                        Button(song == nil ? "Pick a song from Files" : song!.lastPathComponent) { showImporter = true }
                            .disabled(running)
                        Toggle("Faster, rougher models (Neural Engine, fp16)", isOn: $fastModels).disabled(running)
                        Button(running ? "Working..." : "Make MIDI") { start() }
                            .disabled(song == nil || running)
                    } footer: {
                        Text("Everything runs on this iPad. A 4 minute song takes a few minutes; keep the app open.")
                    }
                } else {
                    Section {
                        HStack {
                            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                            TextField("Search YouTube or paste a link", text: $link)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .submitLabel(isLink ? .go : .search)
                                .onSubmit { isLink ? startLink() : runSearch() }
                            if !link.isEmpty {
                                Button { link = ""; results = []; suggestions = []; searchError = nil } label: {
                                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                                }
                                .buttonStyle(.borderless)
                            }
                            Button("Paste") { if let s = UIPasteboard.general.string { link = s.trimmingCharacters(in: .whitespacesAndNewlines) } }
                                .buttonStyle(.borderless)
                        }
                        .disabled(running)
                        if isLink {
                            Button(running ? "Working..." : "Make MIDI") { startLink() }
                                .disabled(backend.isEmpty || running)
                        } else if !suggestions.isEmpty {
                            // YouTube's own type-ahead: what people search for most
                            ForEach(suggestions, id: \.self) { s in
                                Button { link = s; runSearch() } label: {
                                    Label(s, systemImage: "magnifyingglass").foregroundStyle(.primary)
                                }
                                .disabled(running)
                            }
                        }
                    } footer: {
                        Text("Type a song name and pick it from the list, or paste a link. Your Mac does the work: it needs to be on, and on the same Wi-Fi (or Tailscale) as this iPad.")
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
                                .disabled(running)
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
                            TextField("Backend address", text: $backend)
                                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            TextField("Access key", text: $backendKey)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                    } header: { Text("Your Mac") } footer: {
                        if macStatus == false {
                            Text("Check that your Mac is on and awake, and on the same Wi-Fi as this iPad (or that Tailscale is on on both).")
                        } else if backend.isEmpty {
                            Text("One time only: on your Mac run ./mac-service.sh install, copy the link it prints, then tap Paste setup link.")
                        }
                    }
                    .onAppear { checkMac() }
                    .onChange(of: backend) { checkMac() }
                    .onChange(of: backendKey) { checkMac() }
                }
                if running || !stage.isEmpty {
                    Section("Progress") {
                        Text(stage)
                        if running { ProgressView(value: progress) }
                    }
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                if let result {
                    Section {
                        Button("Practice it now") { onOpen(result); dismiss() }
                        ShareLink(item: result.midiURL) { Label("Save or share the MIDI file", systemImage: "square.and.arrow.up") }
                    } header: { Text("Done") } footer: {
                        if !result.backing.isEmpty { Text("The song plays along with the notes. Tap Mix in the player for the volume of each part.") }
                    }
                }
                if !report.isEmpty {
                    Section("Details") {
                        Text(report).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                        Button("Copy details") { UIPasteboard.general.string = report }
                    }
                }
            }
            .onAppear { library = SongLibrary.all(); ugLibrary = UGLibrary.load(); renameIDSongs() }
            .navigationTitle("Songs")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Label("Player", systemImage: "chevron.backward") }.labelStyle(.titleAndIcon).disabled(running)
                }
            }
            .alert("Rename song", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
                TextField("Song - Artist", text: $newName)
                Button("Save") { rename() }
                Button("Cancel", role: .cancel) { renaming = nil }
            } message: {
                if let renameError { Text(renameError) }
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
                do { try FileManager.default.copyItem(at: url, to: dst); song = dst; result = nil; error = nil }
                catch { self.error = "Couldn't open that file: \(error.localizedDescription)" }
            }
        }
        .interactiveDismissDisabled(running)
    }

    private func openSong(_ s: Song) { onOpen(s); dismiss() }

    /// Reads the link run.sh prints (…/midi_maker/?backend=…&key=…) from the clipboard.
    private func pasteSetupLink() {
        guard let text = UIPasteboard.general.string, let comps = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            error = "Copy the setup link from ./mac-service.sh link first."; return
        }
        let items = comps.queryItems ?? []
        if let b = items.first(where: { $0.name == "backend" })?.value { backend = b }
        if let k = items.first(where: { $0.name == "key" })?.value { backendKey = k }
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
            if result?.midiURL == s.midiURL { result = Song(midiURL: SongLibrary.url(for: n + ".mid")) }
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
                if await MainActor.run(body: { running }) { break }  // don't move files under a running job
                if SongLibrary.rename(s, to: SongLibrary.safeName(n)) { changed = true }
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

    private func startLink() {
        guard !running, isLink else { return }
        running = true; result = nil; error = nil; report = ""; progress = 0; stage = "Sending the link to your Mac"
        var url = link.trimmingCharacters(in: .whitespaces)
        if !url.lowercased().hasPrefix("http") { url = "https://" + url }
        let base = backend, key = backendKey
        Task.detached(priority: .userInitiated) {
            let song = Song(midiURL: SongLibrary.url(for: MacBackend.fileName(for: url)))
            let r = await MacBackend.convert(link: url, backend: base, key: key, into: song, nameFromMac: true) { s in Task { @MainActor in stage = s } }
            await MainActor.run {
                running = false
                switch r {
                case .success(let song): result = song; stage = "Done."; library = SongLibrary.all()
                case .failure(let e): error = e.localizedDescription; stage = ""
                }
            }
        }
    }

    private func start() {
        guard let song else { return }
        running = true; result = nil; error = nil; report = ""; progress = 0
        UIApplication.shared.isIdleTimerDisabled = true
        let fast = fastModels
        Task.detached(priority: .userInitiated) {
            let set: (String, Double) -> Void = { s, p in Task { @MainActor in stage = s; progress = p } }
            let r = await Pipeline.run(song: song, fast: fast, update: set)
            await MainActor.run {
                running = false
                UIApplication.shared.isIdleTimerDisabled = false
                switch r {
                case .success(let out): result = out.song; report = out.report; stage = "Done."; library = SongLibrary.all()
                case .failure(let e): error = e.localizedDescription; stage = ""
                }
            }
        }
    }
}

enum Pipeline {
    struct Output { var song: Song; var report: String }

    static func run(song file: URL, fast: Bool, update: @escaping (String, Double) -> Void) async -> Result<Output, Error> {
        let peak = PeakMemory()
        let sampler = Task.detached { while !Task.isCancelled { peak.sample(); try? await Task.sleep(nanoseconds: 200_000_000) } }
        defer { sampler.cancel() }
        do {
            let t0 = CFAbsoluteTimeGetCurrent()
            update("Reading the song", 0)
            let (l, r) = try AudioIO.load(file)
            let songSec = Double(l.count) / 44_100

            let song = Song(midiURL: SongLibrary.url(for: file.deletingPathExtension().lastPathComponent + ".mid"))

            // 1. Demucs. Transkun hears bass, other, guitar, piano (server/pipeline.py KEEP_STEMS);
            //    the player gets the vocals alone and the band without the piano as backing tracks.
            update("Splitting the song into parts", 0)
            var t = CFAbsoluteTimeGetCurrent()
            let mixL: [Float], mixR: [Float]
            let demucsTiming: DemucsSeparator.Timing
            do {
                let model = try await ModelStore.load(fast ? "HTDemucs6s_fp16" : "HTDemucs6s_fp32", units: fast ? .all : .cpuAndGPU)
                // sources: drums 0, bass 1, other 2, vocals 3, guitar 4, piano 5
                let (out, timing) = try DemucsSeparator(model: model).separate(
                    left: l, right: r, groups: [[1, 2, 4, 5], [3], [0, 1, 2, 3, 4]]) {
                    update("Splitting the song into parts", $0)
                }
                mixL = out[0][0]
                mixR = out[0][1]
                demucsTiming = timing
                update("Saving vocals and backing tracks", 1)
                try AudioIO.writeM4A(song.backingURL("vocals"), left: out[1][0], right: out[1][1])
                try AudioIO.writeM4A(song.backingURL("band"), left: out[2][0], right: out[2][1])
                try AudioIO.writeM4A(song.backingURL("song"), left: l, right: r)
            }
            let demucsSec = CFAbsoluteTimeGetCurrent() - t

            // 2. Transkun
            update("Writing down the notes", 0)
            t = CFAbsoluteTimeGetCurrent()
            // fp32 Transkun on the GPU trips an MPSGraph compiler assertion (macOS 27.2), so it runs on the CPU
            let tkModel = try await ModelStore.load(fast ? "Transkun_fp16" : "Transkun_fp32", units: fast ? .all : .cpuOnly)
            guard let aux = Bundle.main.url(forResource: "Transkun_aux", withExtension: "f32", subdirectory: "Models") else {
                throw NSError(domain: "Pipeline", code: 1, userInfo: [NSLocalizedDescriptionKey: "Transkun_aux.f32 isn't in this build."])
            }
            let (notes, tkTiming) = try Transkun(model: tkModel, auxURL: aux).transcribe(left: mixL, right: mixR) {
                update("Writing down the notes", $0)
            }
            let tkSec = CFAbsoluteTimeGetCurrent() - t

            // 3. Hands + MIDI
            update("Splitting hands", 1)
            let (rh, lh) = Hands.split(notes.filter { $0.pitch > 0 })
            try MIDIFile.write(right: rh, left: lh).write(to: song.midiURL)

            let total = CFAbsoluteTimeGetCurrent() - t0
            let f = { (x: Double) in String(format: "%.1f", x) }
            let report = """
            \(fast ? "Neural Engine fp16" : "fp32 (Demucs GPU, Transkun CPU)") on \(UIDevice.current.model), iPadOS \(UIDevice.current.systemVersion)
            Song \(f(songSec)) s -> \(rh.count) right + \(lh.count) left hand notes
            Total \(f(total)) s (\(String(format: "%.2f", total / songSec))x song length)
            Demucs + backing tracks \(f(demucsSec)) s (network \(f(demucsTiming.modelSeconds)), STFT \(f(demucsTiming.dspSeconds)))
            Transkun \(f(tkSec)) s (front end \(f(tkTiming.frontEnd)), network \(f(tkTiming.model)), decode \(f(tkTiming.decode)), \(tkTiming.segments) segments)
            Peak memory \(Int(peak.value)) MB
            """
            return .success(Output(song: song, report: report))
        } catch {
            return .failure(error)
        }
    }
}

/// Compiles bundled .mlpackage models once and caches them in Application Support.
enum ModelStore {
    static func load(_ name: String, units: MLComputeUnits) async throws -> MLModel {
        let fm = FileManager.default
        let dir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        guard let pkg = Bundle.main.url(forResource: name, withExtension: "mlpackage", subdirectory: "Models") else {
            throw NSError(domain: "Models", code: 2, userInfo: [NSLocalizedDescriptionKey: "\(name).mlpackage isn't in this build."])
        }
        // key the cache on the weights' size so a rebuilt model gets recompiled
        let weights = pkg.appendingPathComponent("Data/com.apple.CoreML/weights/weight.bin")
        let size = (try? fm.attributesOfItem(atPath: weights.path)[.size] as? Int) ?? 0
        let compiled = dir.appendingPathComponent("\(name)-\(size).mlmodelc")
        if !fm.fileExists(atPath: compiled.path) {
            let tmp = try await MLModel.compileModel(at: pkg)
            try? fm.removeItem(at: compiled)
            try fm.moveItem(at: tmp, to: compiled)
        }
        let config = MLModelConfiguration()
        config.computeUnits = units
        return try MLModel(contentsOf: compiled, configuration: config)
    }
}

/// Client for the Mac server's job API (server/app.py): POST /api/jobs, poll, then fetch the MIDI.
enum MacBackend {
    struct Failure: LocalizedError { var errorDescription: String? }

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
        comps.queryItems = [URLQueryItem(name: "url", value: link), URLQueryItem(name: "key", value: key)]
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
        guard var comps = URLComponents(string: base + "/api/ping") else { return false }
        comps.queryItems = [URLQueryItem(name: "key", value: key)]
        guard let url = comps.url else { return false }
        var r = URLRequest(url: url, timeoutInterval: 6)
        r.setValue(key, forHTTPHeaderField: "X-Key")
        guard let (_, resp) = try? await URLSession.shared.data(for: r) else { return false }
        return (resp as? HTTPURLResponse)?.statusCode == 200
    }

    /// Writes the MIDI to `song.midiURL` and, from servers that keep them, the backing tracks next to it.
    /// trim: let the Mac cut a music video's lead-in (talking, sound effects) before the music starts.
    /// nameFromMac: save it as "Song - Artist" from the video's details when the Mac sends them (else as `song`).
    static func convert(link: String, backend: String, key: String, into song: Song, trim: Bool = true, nameFromMac: Bool = false,
                        update: @escaping (String) -> Void) async -> Result<Song, Error> {
        var song = song
        let base = backend.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        func request(_ path: String, body: [String: String]? = nil) throws -> URLRequest {
            guard var comps = URLComponents(string: base + path) else { throw Failure(errorDescription: "The backend address isn't valid.") }
            comps.queryItems = (comps.queryItems ?? []) + [URLQueryItem(name: "key", value: key)]
            var r = URLRequest(url: comps.url!)
            r.setValue(key, forHTTPHeaderField: "X-Key")
            if let body {
                r.httpMethod = "POST"
                r.setValue("application/json", forHTTPHeaderField: "Content-Type")
                r.httpBody = try JSONSerialization.data(withJSONObject: body)
            }
            return r
        }
        func json(_ data: Data) -> [String: Any] { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:] }
        do {
            let (d, resp) = try await URLSession.shared.data(for: request("/api/jobs", body: ["url": link, "trim": trim ? "true" : "false"]))
            let j = json(d)
            guard (resp as? HTTPURLResponse)?.statusCode == 200, let id = j["id"] as? String else {
                throw Failure(errorDescription: (j["error"] as? String) ?? "Your Mac didn't accept the job. Check the access key under Connection details.")
            }
            while true {
                try await Task.sleep(nanoseconds: 2_500_000_000)
                let (sd, _) = try await URLSession.shared.data(for: request("/api/jobs/\(id)"))
                let st = json(sd)
                if st["status"] as? String == "error" { throw Failure(errorDescription: (st["error"] as? String) ?? "The conversion failed.") }
                if st["status"] as? String == "done" {
                    if nameFromMac, let n = st["name"] as? String, !n.trimmingCharacters(in: .whitespaces).isEmpty {
                        song = Song(midiURL: SongLibrary.url(for: SongLibrary.safeName(n) + ".mid"))
                    }
                    break
                }
                update(((st["step"] as? String) ?? "Working") + " on your Mac (a few minutes)")
            }
            let (midi, mresp) = try await URLSession.shared.data(for: request("/api/jobs/\(id)/midi"))
            guard (mresp as? HTTPURLResponse)?.statusCode == 200 else { throw Failure(errorDescription: "Couldn't fetch the MIDI from your Mac.") }
            try midi.write(to: song.midiURL)
            // older servers don't keep the stems: then the song just has no backing tracks
            for track in Song.tracks {
                update("Fetching the \(track) track")
                try? FileManager.default.removeItem(at: song.backingURL(track))
                guard let got = try? await URLSession.shared.data(for: request("/api/jobs/\(id)/audio/\(track)")),
                      (got.1 as? HTTPURLResponse)?.statusCode == 200 else { continue }
                try? got.0.write(to: song.backingURL(track))
            }
            return .success(song)
        } catch {
            if (error as? URLError) != nil {
                return .failure(Failure(errorDescription: "Mac not reachable. Check that it's on and awake, and that Tailscale is on on both devices."))
            }
            return .failure(error)
        }
    }
}
