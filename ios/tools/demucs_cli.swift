// macOS check of the app's Demucs code against Python. Build and run on a Mac:
//   swiftc -O -parse-as-library ios/tools/demucs_cli.swift ios/MIDIMakerPractice.swiftpm/Demucs/*.swift -o /tmp/demucs-cli
//   /tmp/demucs-cli Models/HTDemucs6s_fp32.mlpackage song.wav out_dir [all|cpuAndGPU|cpuOnly]
// Writes out_dir/stems.f32 (6 sources x 2 channels x N float32) and the piano stem as WAV.
import CoreML
import Foundation

@main
struct DemucsCLI {
    static func main() async throws {
        let a = CommandLine.arguments
        guard a.count >= 4 else {
            print("usage: demucs-cli model.mlpackage input.wav out_dir [all|cpuAndGPU|cpuOnly]"); exit(2)
        }
        let units: MLComputeUnits = a.count > 4 ? (a[4] == "cpuOnly" ? .cpuOnly : a[4] == "cpuAndGPU" ? .cpuAndGPU : .all) : .all
        let outDir = URL(fileURLWithPath: a[3])
        try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
        var t = CFAbsoluteTimeGetCurrent()
        let model = try await DemucsSeparator.loadModel(at: URL(fileURLWithPath: a[1]), computeUnits: units)
        print(String(format: "model load+compile %.1f s", CFAbsoluteTimeGetCurrent() - t))
        let (l, r) = try AudioIO.load(URL(fileURLWithPath: a[2]))
        print("samples", l.count)
        t = CFAbsoluteTimeGetCurrent()
        let sep = try DemucsSeparator(model: model)
        let (stems, timing) = try sep.separate(left: l, right: r, keep: Array(0..<6))
        let total = CFAbsoluteTimeGetCurrent() - t
        print(String(format: "split %.2f s (network %.2f s, dsp %.2f s, %d chunks), %.3fx realtime, peak %.0f MB",
                     total, timing.modelSeconds, timing.dspSeconds, timing.chunks,
                     total / (Double(l.count) / 44100), memoryFootprintMB()))
        var data = Data()
        for s in stems { for c in s { c.withUnsafeBufferPointer { data.append(Data(buffer: $0)) } } }
        try data.write(to: outDir.appendingPathComponent("stems.f32"))
        try AudioIO.writeWAV(outDir.appendingPathComponent("piano.wav"), left: stems[5][0], right: stems[5][1])
        print("wrote", outDir.path)
    }
}
