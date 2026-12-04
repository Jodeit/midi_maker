import AVFoundation
import CoreML
import SwiftUI
import UniformTypeIdentifiers

/// Test screen: split a song with htdemucs_6s on this device and report speed and memory.
struct DemucsSpikeView: View {
    enum Engine: String, CaseIterable, Identifiable {
        case aneFP16 = "Neural Engine, fp16"
        case gpuFP16 = "GPU, fp16"
        case gpuFP32 = "GPU, fp32"
        case cpuFP32 = "CPU only, fp32"
        var id: String { rawValue }
        var modelName: String { self == .aneFP16 || self == .gpuFP16 ? "HTDemucs6s_fp16" : "HTDemucs6s_fp32" }
        var units: MLComputeUnits {
            switch self {
            case .aneFP16: return .all
            case .gpuFP16, .gpuFP32: return .cpuAndGPU
            case .cpuFP32: return .cpuOnly
            }
        }
    }

    @Environment(\.dismiss) private var dismiss
    @State private var song: URL?
    @State private var engine: Engine = .aneFP16
    @State private var running = false
    @State private var progress = 0.0
    @State private var status = "Pick a song to start."
    @State private var results: [String] = []
    @State private var outputs: [URL] = []
    @State private var player: AVAudioPlayer?
    @State private var showImporter = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Song") {
                    Button(song == nil ? "Pick a song from Files" : song!.lastPathComponent) { showImporter = true }
                        .disabled(running)
                    Picker("Run on", selection: $engine) {
                        ForEach(Engine.allCases) { Text($0.rawValue).tag($0) }
                    }
                    .disabled(running)
                    Button(running ? "Splitting..." : "Split and time it") { start() }
                        .disabled(song == nil || running)
                    if running { ProgressView(value: progress) }
                    Text(status).font(.footnote).foregroundStyle(.secondary)
                }
                if !outputs.isEmpty {
                    Section("Listen") {
                        ForEach(outputs, id: \.self) { url in
                            HStack {
                                Button(url.deletingPathExtension().lastPathComponent) { play(url) }
                                Spacer()
                                ShareLink(item: url) { Image(systemName: "square.and.arrow.up") }
                            }
                        }
                        Button("Stop") { player?.stop() }
                    }
                }
                if !results.isEmpty {
                    Section("Results") {
                        ForEach(results.indices.reversed(), id: \.self) { i in
                            Text(results[i]).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                        }
                        Button("Copy all results") { UIPasteboard.general.string = results.joined(separator: "\n\n") }
                    }
                }
            }
            .navigationTitle("On-device stem split")
            .toolbar { Button("Done") { player?.stop(); dismiss() } }
            .fileImporter(isPresented: $showImporter, allowedContentTypes: [.audio]) { result in
                guard case .success(let url) = result else { return }
                let ok = url.startAccessingSecurityScopedResource()
                defer { if ok { url.stopAccessingSecurityScopedResource() } }
                let dst = FileManager.default.temporaryDirectory.appendingPathComponent(url.lastPathComponent)
                try? FileManager.default.removeItem(at: dst)
                do { try FileManager.default.copyItem(at: url, to: dst); song = dst; status = "Ready." }
                catch { status = "Couldn't open that file: \(error.localizedDescription)" }
            }
        }
    }

    private func play(_ url: URL) {
        player?.stop()
        player = try? AVAudioPlayer(contentsOf: url)
        player?.play()
    }

    private func start() {
        guard let song else { return }
        running = true; progress = 0; outputs = []
        let engine = engine
        Task.detached(priority: .userInitiated) {
            let report = await Self.run(song: song, engine: engine,
                                        status: { s in Task { @MainActor in status = s } },
                                        progress: { p in Task { @MainActor in progress = p } })
            await MainActor.run {
                running = false
                switch report {
                case .success(let r): results.append(r.text); outputs = r.files; status = "Done."
                case .failure(let e): status = "Failed: \(e.localizedDescription)"
                }
            }
        }
    }

    struct Report { var text: String; var files: [URL] }

    private static func run(song: URL, engine: Engine, status: @escaping (String) -> Void,
                            progress: @escaping (Double) -> Void) async -> Result<Report, Error> {
        let peakBox = PeakMemory()
        let base = memoryFootprintMB()
        let sampler = Task.detached {
            while !Task.isCancelled {
                peakBox.sample()
                try? await Task.sleep(nanoseconds: 100_000_000)
            }
        }
        defer { sampler.cancel() }
        do {
            status("Loading model...")
            var t = CFAbsoluteTimeGetCurrent()
            let model = try await loadModel(engine)
            let loadSec = CFAbsoluteTimeGetCurrent() - t

            status("Decoding audio...")
            t = CFAbsoluteTimeGetCurrent()
            let (l, r) = try AudioIO.load(song)
            let decodeSec = CFAbsoluteTimeGetCurrent() - t
            let songSec = Double(l.count) / DemucsSeparator.sampleRate

            status("Splitting \(Int(songSec)) s of audio...")
            let keep = [1, 2, 4, 5]   // bass, other, guitar, piano: what the Mac pipeline keeps
            t = CFAbsoluteTimeGetCurrent()
            let sep = try DemucsSeparator(model: model)
            let (stems, timing) = try sep.separate(left: l, right: r, keep: keep, progress: progress)
            let splitSec = CFAbsoluteTimeGetCurrent() - t
            peakBox.sample()
            let peak = peakBox.value

            status("Saving stems...")
            let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            let name = song.deletingPathExtension().lastPathComponent
            var mixL = [Float](repeating: 0, count: l.count), mixR = mixL
            for s in stems {
                for i in 0..<l.count { mixL[i] += s[0][i]; mixR[i] += s[1][i] }
            }
            let noVocals = dir.appendingPathComponent("\(name) - no vocals or drums.wav")
            let piano = dir.appendingPathComponent("\(name) - piano.wav")
            try AudioIO.writeWAV(noVocals, left: mixL, right: mixR)
            try AudioIO.writeWAV(piano, left: stems[3][0], right: stems[3][1])

            let device = UIDevice.current
            let text = """
            \(engine.rawValue) on \(device.model) (iPadOS \(device.systemVersion))
            Song: \(Int(songSec)) s, \(timing.chunks) chunks
            Model load: \(String(format: "%.1f", loadSec)) s, audio decode: \(String(format: "%.1f", decodeSec)) s
            Split: \(String(format: "%.1f", splitSec)) s = \(String(format: "%.2f", splitSec / songSec))x song length
              network \(String(format: "%.1f", timing.modelSeconds)) s (\(String(format: "%.2f", timing.modelSeconds / Double(max(timing.chunks, 1)))) s/chunk), STFT \(String(format: "%.1f", timing.dspSeconds)) s
            Memory: peak \(Int(peak)) MB (app was \(Int(base)) MB before)
            """
            return .success(Report(text: text, files: [noVocals, piano]))
        } catch {
            return .failure(error)
        }
    }

    /// Compiles the bundled .mlpackage once and caches the compiled model in Application Support.
    private static func loadModel(_ engine: Engine) async throws -> MLModel {
        let fm = FileManager.default
        let cacheDir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try fm.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        let compiled = cacheDir.appendingPathComponent("\(engine.modelName).mlmodelc")
        if !fm.fileExists(atPath: compiled.path) {
            guard let pkg = Bundle.module.url(forResource: engine.modelName, withExtension: "mlpackage", subdirectory: "Models") else {
                throw NSError(domain: "Demucs", code: 2, userInfo: [NSLocalizedDescriptionKey:
                    "\(engine.modelName).mlpackage isn't in this build. Copy it into the app's Models folder and rebuild."])
            }
            let tmp = try await MLModel.compileModel(at: pkg)
            try? fm.removeItem(at: compiled)
            try fm.moveItem(at: tmp, to: compiled)
        }
        let config = MLModelConfiguration()
        config.computeUnits = engine.units
        return try MLModel(contentsOf: compiled, configuration: config)
    }
}

/// Highest memory footprint seen, sampled from a background task.
final class PeakMemory: @unchecked Sendable {
    private let lock = NSLock()
    private var peak = 0.0
    func sample() {
        let now = memoryFootprintMB()
        lock.lock(); peak = max(peak, now); lock.unlock()
    }
    var value: Double { lock.lock(); defer { lock.unlock() }; return peak }
}
