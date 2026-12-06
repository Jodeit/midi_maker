import CoreML
import SwiftUI
import UniformTypeIdentifiers

/// Song file -> Demucs (drop vocals + drums) -> Transkun -> hand split -> two-hand MIDI, all on the device.
struct MakeMIDIView: View {
    var onOpen: (String, Data) -> Void
    @Environment(\.dismiss) private var dismiss
    @AppStorage("fastModels") private var fastModels = false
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
                    Button(song == nil ? "Pick a song from Files" : song!.lastPathComponent) { showImporter = true }
                        .disabled(running)
                    Toggle("Faster, rougher models (Neural Engine, fp16)", isOn: $fastModels).disabled(running)
                    Button(running ? "Working..." : "Make MIDI") { start() }
                        .disabled(song == nil || running)
                } footer: {
                    Text("Everything runs on this iPad. A 4 minute song takes a few minutes; keep the app open.")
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
