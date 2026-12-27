// macOS check of the app's guitar note-writer against Python. Build and run on a Mac:
//   swiftc -O -parse-as-library ios/tools/guitar_cli.swift ios/MIDIMakerPractice.swiftpm/Demucs/*.swift \
//       ios/MIDIMakerPractice.swiftpm/Transkun/*.swift ios/MIDIMakerPractice.swiftpm/Guitar/*.swift -o /tmp/guitar-cli
//   /tmp/guitar-cli Guitar_fp16.mlpackage Guitar_aux.f32 input.wav out_prefix [all|cpuAndGPU|cpuAndNeuralEngine|cpuOnly]
// Writes out_prefix.csv (start,end,pitch,velocity) and out_prefix.mid (two hands). Compare with convert_guitar.py --check.
import CoreML
import Foundation

@main
struct GuitarCLI {
    static func main() async throws {
        let a = CommandLine.arguments
        guard a.count >= 5 else { print("usage: guitar-cli model.mlpackage aux.f32 input.wav out_prefix [units]"); exit(2) }
        let units: [String: MLComputeUnits] = ["all": .all, "cpuAndGPU": .cpuAndGPU, "cpuAndNeuralEngine": .cpuAndNeuralEngine]
        let model = try await DemucsSeparator.loadModel(at: URL(fileURLWithPath: a[1]), computeUnits: units[a.count > 5 ? a[5] : ""] ?? .cpuOnly)
        let (l, r) = try AudioIO.load(URL(fileURLWithPath: a[3]))
        let t = CFAbsoluteTimeGetCurrent()
        let g = try GuitarTranscriber(model: model, auxURL: URL(fileURLWithPath: a[2]))
        let notes = try l.withUnsafeBufferPointer { lp in
            try r.withUnsafeBufferPointer { rp in try g.transcribe(count: min(l.count, r.count), left: lp.baseAddress!, right: rp.baseAddress!) }
        }
        print(String(format: "%.2f s for %.1f s audio, peak %.0f MB, %d notes", CFAbsoluteTimeGetCurrent() - t,
                     Double(l.count) / 44100, memoryFootprintMB(), notes.count))
        var csv = "start,end,pitch,velocity\n"
        for n in notes { csv += String(format: "%.6f,%.6f,%d,%d\n", n.start, n.end, n.pitch, n.velocity) }
        try csv.write(toFile: a[4] + ".csv", atomically: true, encoding: .utf8)
        let (rh, lh) = Hands.split(notes)
        try MIDIFile.write(right: rh, left: lh).write(to: URL(fileURLWithPath: a[4] + ".mid"))
    }
}
