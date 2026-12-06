import CoreML
import SwiftUI
import UniformTypeIdentifiers

/// Song file -> Demucs (drop vocals + drums) -> Transkun -> hand split -> two-hand MIDI, all on the device.
struct MakeMIDIView: View {
    var onOpen: (String, Data) -> Void
    @Environment(\.dismiss) private var dismiss
    @AppStorage("fastModels") private var fastModels = false
    @AppStorage("source") private var source = "file"
    @AppStorage("backend") private var backend = ""
    @AppStorage("backendKey") private var backendKey = ""
    @State private var link = ""
    @State private var recent: [URL] = []
    @State private var song: URL?
    @State private var showImporter = false
    @State private var running = false
    @State private var stage = ""
    @State private var progress = 0.0
    @State private var report = ""
    @State private var result: (name: String, url: URL, data: Data)?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("From", selection: $source) {
                        Text("Song file").tag("file")
                        Text("Link (via your Mac)").tag("link")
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
                        TextField("Paste a song link", text: $link)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        Button(running ? "Working..." : "Make MIDI") { startLink() }
                            .disabled(link.trimmingCharacters(in: .whitespaces).isEmpty || backend.isEmpty || running)
                    } footer: {
                        Text("Your Mac does the work: run ./run.sh there and keep it running.")
                    }
                    Section("Your Mac") {
                        Button("Paste setup link from run.sh") { pasteSetupLink() }
                        TextField("Backend address", text: $backend)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField("Access key", text: $backendKey)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                }
                if running || !stage.isEmpty {
                    Section("Progress") {
                        Text(stage)
                        if running { ProgressView(value: progress) }
                    }
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                if let result {
                    Section("Done") {
                        Button("Practice it now") { onOpen(result.name, result.data); dismiss() }
                        ShareLink(item: result.url) { Label("Save or share the MIDI file", systemImage: "square.and.arrow.up") }
                    }
                }
                if !recent.isEmpty {
                    Section("Recent songs") {
                        ForEach(recent, id: \.self) { url in
                            HStack {
                                Button(url.deletingPathExtension().lastPathComponent) {
                                    if let data = try? Data(contentsOf: url) { onOpen(url.lastPathComponent, data); dismiss() }
                                }
                                Spacer()
                                ShareLink(item: url) { Image(systemName: "square.and.arrow.up") }
                            }
                        }
                        .onDelete { idx in
                            for i in idx { try? FileManager.default.removeItem(at: recent[i]) }
                            loadRecent()
                        }
                    }
                }
                if !report.isEmpty {
                    Section("Details") {
                        Text(report).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                        Button("Copy details") { UIPasteboard.general.string = report }
                    }
                }
            }
            .navigationTitle("Make MIDI from a song")
            .toolbar { Button("Close") { dismiss() }.disabled(running) }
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
        .onAppear(perform: loadRecent)
        .onChange(of: result?.url) { loadRecent() }
    }

    /// MIDI files this screen has made, newest first (they live in the app's Documents folder).
    private func loadRecent() {
        let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        func date(_ u: URL) -> Date { (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
        recent = files.filter { $0.pathExtension.lowercased() == "mid" }.sorted { date($0) > date($1) }
    }

    /// Reads the link run.sh prints (…/midi_maker/?backend=…&key=…) from the clipboard.
    private func pasteSetupLink() {
        guard let text = UIPasteboard.general.string, let comps = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            error = "Copy the setup link run.sh printed first."; return
        }
        let items = comps.queryItems ?? []
        if let b = items.first(where: { $0.name == "backend" })?.value { backend = b }
        if let k = items.first(where: { $0.name == "key" })?.value { backendKey = k }
        if items.contains(where: { $0.name == "backend" }) { error = nil } else { error = "That isn't the setup link from run.sh." }
    }

    private func startLink() {
        running = true; result = nil; error = nil; report = ""; progress = 0; stage = "Sending the link to your Mac"
        let url = link.trimmingCharacters(in: .whitespaces), base = backend, key = backendKey
        Task.detached(priority: .userInitiated) {
            let r = await MacBackend.convert(link: url, backend: base, key: key) { s in Task { @MainActor in stage = s } }
            await MainActor.run {
                running = false
                switch r {
                case .success(let data):
                    let name = MacBackend.fileName(for: url)
                    let file = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent(name)
                    try? data.write(to: file)
                    result = (name, file, data); stage = "Done."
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
                case .success(let out): result = (out.name, out.url, out.data); report = out.report; stage = "Done."
                case .failure(let e): error = e.localizedDescription; stage = ""
                }
            }
        }
    }
}

enum Pipeline {
    struct Output { var name: String; var url: URL; var data: Data; var report: String }

    static func run(song: URL, fast: Bool, update: @escaping (String, Double) -> Void) async -> Result<Output, Error> {
        let peak = PeakMemory()
        let sampler = Task.detached { while !Task.isCancelled { peak.sample(); try? await Task.sleep(nanoseconds: 200_000_000) } }
        defer { sampler.cancel() }
        do {
            let t0 = CFAbsoluteTimeGetCurrent()
            update("Reading the song", 0)
            let (l, r) = try AudioIO.load(song)
            let songSec = Double(l.count) / 44_100

            // 1. Demucs: keep bass, other, guitar, piano (server/pipeline.py KEEP_STEMS)
            update("Removing vocals and drums", 0)
            var t = CFAbsoluteTimeGetCurrent()
            var mixL = [Float](repeating: 0, count: l.count), mixR = mixL
            let demucsTiming: DemucsSeparator.Timing
            do {
                let model = try await ModelStore.load(fast ? "HTDemucs6s_fp16" : "HTDemucs6s_fp32", units: fast ? .all : .cpuAndGPU)
                let (stems, timing) = try DemucsSeparator(model: model).separate(left: l, right: r, keep: [1, 2, 4, 5]) {
                    update("Removing vocals and drums", $0)
                }
                for s in stems { for i in 0..<l.count { mixL[i] += s[0][i]; mixR[i] += s[1][i] } }
                demucsTiming = timing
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
            let data = MIDIFile.write(right: rh, left: lh)
            let name = song.deletingPathExtension().lastPathComponent + ".mid"
            let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent(name)
            try data.write(to: url)

            let total = CFAbsoluteTimeGetCurrent() - t0
            let f = { (x: Double) in String(format: "%.1f", x) }
            let report = """
            \(fast ? "Neural Engine fp16" : "fp32 (Demucs GPU, Transkun CPU)") on \(UIDevice.current.model), iPadOS \(UIDevice.current.systemVersion)
            Song \(f(songSec)) s -> \(rh.count) right + \(lh.count) left hand notes
            Total \(f(total)) s (\(String(format: "%.2f", total / songSec))x song length)
            Demucs \(f(demucsSec)) s (network \(f(demucsTiming.modelSeconds)), STFT \(f(demucsTiming.dspSeconds)))
            Transkun \(f(tkSec)) s (front end \(f(tkTiming.frontEnd)), network \(f(tkTiming.model)), decode \(f(tkTiming.decode)), \(tkTiming.segments) segments)
            Peak memory \(Int(peak.value)) MB
            """
            return .success(Output(name: name, url: url, data: data, report: report))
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

    static func convert(link: String, backend: String, key: String, update: @escaping (String) -> Void) async -> Result<Data, Error> {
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
            let (d, resp) = try await URLSession.shared.data(for: request("/api/jobs", body: ["url": link]))
            let j = json(d)
            guard (resp as? HTTPURLResponse)?.statusCode == 200, let id = j["id"] as? String else {
                throw Failure(errorDescription: (j["error"] as? String) ?? "Your Mac didn't accept the job. Is run.sh running, and is the setup link current?")
            }
            while true {
                try await Task.sleep(nanoseconds: 2_500_000_000)
                let (sd, _) = try await URLSession.shared.data(for: request("/api/jobs/\(id)"))
                let st = json(sd)
                if st["status"] as? String == "error" { throw Failure(errorDescription: (st["error"] as? String) ?? "The conversion failed.") }
                if st["status"] as? String == "done" { break }
                update(((st["step"] as? String) ?? "Working") + " on your Mac (a few minutes)")
            }
            let (midi, mresp) = try await URLSession.shared.data(for: request("/api/jobs/\(id)/midi"))
            guard (mresp as? HTTPURLResponse)?.statusCode == 200 else { throw Failure(errorDescription: "Couldn't fetch the MIDI from your Mac.") }
            return .success(midi)
        } catch {
            if (error as? URLError) != nil {
                return .failure(Failure(errorDescription: "Can't reach your Mac. Make sure run.sh is running and paste its newest setup link."))
            }
            return .failure(error)
        }
    }
}
