import AVFoundation
import Foundation
import Speech

/// The words sung in a vocal track, with their times, heard on the iPad itself (Apple's on-device speech
/// recognition: SpeechAnalyzer on iPadOS 26, SFSpeechRecognizer on-device before that). The player lines a chord sheet's lyrics up with them, so songs made on the iPad
/// get lyrics in time without the Mac. Same shape as the Mac's /api/words: [{w, t, end, p}]; p, how sure it is, is left
/// out by the older recognizer: the player shows heard words as lyrics only when they have it (Dec 27, 9 songs against
/// their real lyrics: 23% of words wrong with SpeechAnalyzer, 49% with SFSpeechRecognizer).
///
/// Measured on "Untitled Hymn" (Dec 14, SpeechAnalyzer): ~1 s for a 4-minute vocal track; line starts within ~0.5 s of the
/// Mac's whisper words, and closer than whisper to where the singing actually starts.
enum SungWords {
    private static func oldRecognizer() -> SFSpeechRecognizer? {
        for locale in [Locale(identifier: "en-US"), Locale.current] {
            if let r = SFSpeechRecognizer(locale: locale), r.supportsOnDeviceRecognition { return r }
        }
        if let r = SFSpeechRecognizer(), r.supportsOnDeviceRecognition { return r }
        return nil
    }

    static var available: Bool {
        if #available(iOS 26.0, *) { return true }
        return oldRecognizer() != nil
    }

    /// SpeechAnalyzer (iPadOS 26): as good as the Mac's whisper. Before that only SFSpeechRecognizer, which
    /// hears fewer words and some wrongly (Untitled Hymn: 9 lines over 2 s off vs 1), so the Mac goes first.
    static var good: Bool {
        if #available(iOS 26.0, *) { return SpeechTranscriber.isAvailable }
        return false
    }

    /// Words in a WAV file's bytes. Throws when recognition isn't possible here (no model, not allowed).
    static func words(wav: Data) async throws -> [[String: Any]] {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav")
        try wav.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        // nothing heard is an answer too (a song without singing): the older recognizer is only for when this one can't run
        if #available(iOS 26.0, *), SpeechTranscriber.isAvailable {
            if let w = try? await recognize(url) { return w }
        }
        return try await recognizeOld(url)
    }

    enum Failure: Error { case unavailable, noLanguage, notAllowed }

    // ---------- before iPadOS 26: SFSpeechRecognizer, on the device, in pieces ----------

    /// Pieces of about a minute (the recognizer is made for short requests), overlapping so no word is cut;
    /// each word is kept from the piece where it is furthest from an edge.
    private static let piece = 50.0, overlap = 5.0

    private static func recognizeOld(_ url: URL) async throws -> [[String: Any]] {
        guard let rec = oldRecognizer() else {
            throw Failure.unavailable
        }
        let status = await withCheckedContinuation { (c: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
            SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) }
        }
        guard status == .authorized else { throw Failure.notAllowed }
        let file = try AVAudioFile(forReading: url)
        let rate = file.processingFormat.sampleRate
        guard rate > 0, file.length > 0 else { return [] }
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
            guard frames > 0, let buf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames) else { break }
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
        final class State: @unchecked Sendable {
            private let lock = NSLock()
            private var done = false
            private var got: [SFTranscriptionSegment] = []
            private var seen = Set<Double>()
            private var task: SFSpeechRecognitionTask?
            private let continuation: CheckedContinuation<[SFTranscriptionSegment], Error>

            init(_ continuation: CheckedContinuation<[SFTranscriptionSegment], Error>) {
                self.continuation = continuation
            }

            func setTask(_ t: SFSpeechRecognitionTask) {
                lock.lock(); task = t; lock.unlock()
            }

            func handle(result: SFSpeechRecognitionResult?, error: Error?) {
                lock.lock()
                if done { lock.unlock(); return }
                if let result, result.isFinal || result.speechRecognitionMetadata != nil {
                    for seg in result.bestTranscription.segments where !seen.contains(seg.timestamp) {
                        seen.insert(seg.timestamp)
                        got.append(seg)
                    }
                }
                if let result, result.isFinal {
                    done = true
                    let out = got
                    task = nil
                    lock.unlock()
                    continuation.resume(returning: out)
                    return
                }
                if let error {
                    done = true
                    let out = got
                    task = nil
                    lock.unlock()
                    // "no speech detected" ends a piece without (more) singing: not a failure
                    if (error as NSError).code == 1110 || !out.isEmpty {
                        continuation.resume(returning: out)
                    } else {
                        continuation.resume(throwing: error)
                    }
                    return
                }
                if result == nil {
                    done = true
                    let out = got
                    task = nil
                    lock.unlock()
                    continuation.resume(returning: out)
                    return
                }
                lock.unlock()
            }

            func timeout() {
                lock.lock()
                if done { lock.unlock(); return }
                done = true
                let out = got
                let t = task
                task = nil
                lock.unlock()
                t?.cancel()
                continuation.resume(returning: out)
            }
        }

        let req = SFSpeechURLRecognitionRequest(url: url)
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = false
        req.taskHint = .dictation
        return try await withCheckedThrowingContinuation { c in
            // each utterance (singing between pauses) arrives as its own result, marked by its metadata; only
            // the piece's last one is final, so gather them all
            let state = State(c)
            let task = rec.recognitionTask(with: req) { result, error in
                state.handle(result: result, error: error)
            }
            state.setTask(task)
            DispatchQueue.global().asyncAfter(deadline: .now() + 90) {
                state.timeout()
            }
        }
    }

    @available(iOS 26.0, *)
    private static func recognize(_ url: URL) async throws -> [[String: Any]] {
        let locale: Locale
        if let en = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")) {
            locale = en
        } else if let cur = await SpeechTranscriber.supportedLocale(equivalentTo: Locale.current) {
            locale = cur
        } else {
            throw Failure.noLanguage
        }
        let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [],
                                            attributeOptions: [.audioTimeRange, .transcriptionConfidence])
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
                    let p = run.transcriptionConfidence ?? 0.5
                    out.append(["w": w, "t": (t * 1000).rounded() / 1000, "end": (end * 1000).rounded() / 1000,
                                "p": (p * 1000).rounded() / 1000])
                }
            }
            return out
        }
        do {
            if let last = try await analyzer.analyzeSequence(from: file) {
                try await analyzer.finalizeAndFinish(through: last)
            } else {
                await analyzer.cancelAndFinishNow()
            }
        } catch {
            collect.cancel()
            await analyzer.cancelAndFinishNow()
            throw error
        }
        let words = try await collect.value
        return words.sorted { ($0["t"] as? Double ?? 0) < ($1["t"] as? Double ?? 0) }
    }
}
