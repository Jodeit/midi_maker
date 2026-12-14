import AVFoundation
import Foundation
import Speech

/// The words sung in a vocal track, with their times, heard on the iPad itself (Apple's on-device speech
/// recognition, iPadOS 26). The player lines a chord sheet's lyrics up with them, so songs made on the iPad
/// get lyrics in time without the Mac. Same shape as the Mac's /api/words: [{w, t, end}].
///
/// Measured on "Untitled Hymn" (Dec 14): ~1 s for a 4-minute vocal track; line starts within ~0.5 s of the
/// Mac's whisper words, and closer than whisper to where the singing actually starts.
enum SungWords {
    static var available: Bool {
        if #available(iOS 26.0, *) { return true }
        return false
    }

    /// Words in a WAV file's bytes. Throws when recognition isn't possible here (old iPadOS, no model).
    static func words(wav: Data) async throws -> [[String: Any]] {
        guard #available(iOS 26.0, *) else { throw Failure.unavailable }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav")
        try wav.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        return try await recognize(url)
    }

    enum Failure: Error { case unavailable, noLanguage }

    @available(iOS 26.0, *)
    private static func recognize(_ url: URL) async throws -> [[String: Any]] {
        guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")) else {
            throw Failure.noLanguage
        }
        let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [],
                                            attributeOptions: [.audioTimeRange])
        // the speech model is downloaded once by the system if it isn't on the iPad yet
        if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await install.downloadAndInstall()
        }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let file = try AVAudioFile(forReading: url)
        let collect = Task { () throws -> [[String: Any]] in
            var out: [[String: Any]] = []
            for try await result in transcriber.results {
                let text = result.text
                for run in text.runs {
                    guard let range = run.audioTimeRange else { continue }
                    let w = String(text[run.range].characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    if w.isEmpty { continue }
                    let t = range.start.seconds, end = range.end.seconds
                    guard t.isFinite, end.isFinite else { continue }
                    out.append(["w": w, "t": (t * 1000).rounded() / 1000, "end": (end * 1000).rounded() / 1000])
                }
            }
            return out
        }
        if let last = try await analyzer.analyzeSequence(from: file) {
            try await analyzer.finalizeAndFinish(through: last)
        } else {
            await analyzer.cancelAndFinishNow()
        }
        let words = try await collect.value
        return words.sorted { ($0["t"] as? Double ?? 0) < ($1["t"] as? Double ?? 0) }
    }
}
