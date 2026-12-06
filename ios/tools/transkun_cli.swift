// macOS check of the app's Transkun + hand split code against Python. Build and run on a Mac:
//   swiftc -O -parse-as-library ios/tools/transkun_cli.swift ios/MIDIMakerPractice.swiftpm/Demucs/*.swift \
//       ios/MIDIMakerPractice.swiftpm/Transkun/*.swift -o /tmp/transkun-cli
//   /tmp/transkun-cli Transkun_fp32.mlpackage Transkun_aux.f32 input.wav out_prefix [all|cpuAndGPU|cpuOnly]
// Writes out_prefix.csv (start,end,pitch,velocity for every note and pedal) and out_prefix.mid (two hands).
import CoreML
import Foundation

@main
struct TranskunCLI {
    static func main() async throws {
        let a = CommandLine.arguments
        guard a.count >= 5 else {
            print("usage: transkun-cli model.mlpackage aux.f32 input.wav out_prefix [all|cpuAndGPU|cpuOnly]"); exit(2)
        }
        let units: MLComputeUnits = a.count > 5 ? (a[5] == "cpuOnly" ? .cpuOnly : a[5] == "cpuAndGPU" ? .cpuAndGPU : .all) : .all
        var t = CFAbsoluteTimeGetCurrent()
        let model = try await DemucsSeparator.loadModel(at: URL(fileURLWithPath: a[1]), computeUnits: units)
        print(String(format: "model load+compile %.1f s", CFAbsoluteTimeGetCurrent() - t))
        let (l, r) = try AudioIO.load(URL(fileURLWithPath: a[3]))
        t = CFAbsoluteTimeGetCurrent()
        let tk = try Transkun(model: model, auxURL: URL(fileURLWithPath: a[2]))
        let (notes, timing) = try tk.transcribe(left: l, right: r)
        let total = CFAbsoluteTimeGetCurrent() - t
        print(String(format: "transcribe %.2f s for %.1f s audio (front end %.2f, network %.2f, decode %.2f, %d segments), peak %.0f MB",
                     total, Double(l.count) / 44100, timing.frontEnd, timing.model, timing.decode, timing.segments, memoryFootprintMB()))
        var csv = "start,end,pitch,velocity\n"
        for n in notes { csv += String(format: "%.6f,%.6f,%d,%d\n", n.start, n.end, n.pitch, n.velocity) }
        try csv.write(toFile: a[4] + ".csv", atomically: true, encoding: .utf8)
        let (rh, lh) = Hands.split(notes.filter { $0.pitch > 0 })
        try MIDIFile.write(right: rh, left: lh).write(to: URL(fileURLWithPath: a[4] + ".mid"))
        print("notes", notes.filter { $0.pitch > 0 }.count, "pedals", notes.filter { $0.pitch < 0 }.count,
              "right", rh.count, "left", lh.count)
    }
}
