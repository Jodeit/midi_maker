import AVFoundation
import Foundation
import Speech

/// The words sung in a vocal track, with their times, heard on the iPad itself (Apple's on-device speech
/// recognition: SpeechAnalyzer on iPadOS 26, SFSpeechRecognizer on-device before that). The player lines a chord sheet's lyrics up with them, so songs made on the iPad
/// get lyrics in time without the Mac. Same shape as the Mac's /api/words: [{w, t, end}].
///
/// Measured on "Untitled Hymn" (Dec 14, SpeechAnalyzer): ~1 s for a 4-minute vocal track; line starts within ~0.5 s of the
/// Mac's whisper words, and closer than whisper to where the singing actually starts.
enum SungWords {
    static var available: Bool {
        if #available(iOS 26.0, *) { return true }
        return SFSpeechRecognizer(locale: Locale(identifier: "en-US"))?.supportsOnDeviceRecognition ?? false
    }

    /// SpeechAnalyzer (iPadOS 26): as good as the Mac's whisper. Before that only SFSpeechRecognizer, which
    /// hears fewer words and some wrongly (Untitled Hymn: 9 lines over 2 s off vs 1), so the Mac goes first.
    static var good: Bool {
        if #available(iOS 26.0, *) { return true }
        return false
    }

    /// Words in a WAV file's bytes. Throws when recognition isn't possible here (no model, not allowed).
    static func words(wav: Data) async throws -> [[String: Any]] {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav")
        try wav.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        if #available(iOS 26.0, *) {
            if let w = try? await recognize(url), !w.isEmpty { return w }
        }
        return try await recognizeOld(url)
    }

    enum Failure: Error { case unavailable, noLanguage, notAllowed }

    // ---------- before iPadOS 26: SFSpeechRecognizer, on the device, in pieces ----------

    /// Pieces of about a minute (the recognizer is made for short requests), overlapping so no word is cut;
    /// each word is kept from the piece where it is furthest from an edge.
    private static let piece = 50.0, overlap = 5.0

    private static func recognizeOld(_ url: URL) async throws -> [[String: Any]] {
        guard let rec = SFSpeechRecognizer(locale: Locale(identifier: "en-US")), rec.supportsOnDeviceRecognition else {
            throw Failure.unavailable
        }
        let status = await withCheckedContinuation { (c: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
            SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) }
        }
        guard status == .authorized else { throw Failure.notAllowed }
        let file = try AVAudioFile(forReading: url)
        let rate = file.processingFormat.sampleRate
        let total = Double(file.length) / rate
        var out: [[String: Any]] = []
        var start = 0.0
        while start < total {
            let len = min(piece + overlap, total - start)
            let keepFrom = start == 0 ? 0 : start + overlap / 2
            let keepTo = start + piece + overlap / 2
            let part = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".caf")
            defer { try? FileManager.default.removeItem(at: part) }
            file.framePosition = AVAudioFramePosition(start * rate)
            let frames = AVAudioFrameCount(len * rate)
            guard let buf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames) else { break }
            try file.read(into: buf, frameCount: frames)
            do {
                let w = try AVAudioFile(forWriting: part, settings: file.processingFormat.settings)
                try w.write(from: buf)
            }
            for seg in try await segments(rec, part) {
                let t = start + seg.timestamp
                guard t >= keepFrom, t < keepTo else { continue }
                let word = seg.substring.trimmingCharacters(in: .whitespacesAndNewlines)
                if word.isEmpty { continue }
                out.append(["w": word, "t": (t * 1000).rounded() / 1000, "end": ((t + seg.duration) * 1000).rounded() / 1000])
            }
            start += piece
        }
        return out
    }

    private static func segments(_ rec: SFSpeechRecognizer, _ url: URL) async throws -> [SFTranscriptionSegment] {
        let req = SFSpeechURLRecognitionRequest(url: url)
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = false
        req.taskHint = .dictation
        return try await withCheckedThrowingContinuation { c in
            // each utterance (singing between pauses) arrives as its own result, marked by its metadata; only
            // the piece's last one is final, so gather them all
            var done = false, got: [SFTranscriptionSegment] = [], seen = Set<Double>()
            let keep = { (r: SFSpeechRecognitionResult) in
                for seg in r.bestTranscription.segments where !seen.contains(seg.timestamp) { seen.insert(seg.timestamp); got.append(seg) }
            }
            rec.recognitionTask(with: req) { result, error in
                if done { return }
                if let result, result.isFinal || result.speechRecognitionMetadata != nil { keep(result) }
                if let result, result.isFinal { done = true; c.resume(returning: got); return }
                if let error {
                    done = true
                    // "no speech detected" ends a piece without (more) singing: not a failure
                    if (error as NSError).code == 1110 || !got.isEmpty { c.resume(returning: got) } else { c.resume(throwing: error) }
                }
            }
        }
    }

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
