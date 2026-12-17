import AVFoundation
import Foundation

enum AudioIO {
    /// Decodes any file AVFoundation can read (mp3, m4a, wav, aiff...) to 44.1 kHz stereo floats.
    static func load(_ url: URL) throws -> (left: [Float], right: [Float]) {
        let file = try AVAudioFile(forReading: url)
        let inRate = file.processingFormat.sampleRate
        guard inRate > 0 else {
            throw NSError(domain: "AudioIO", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid audio sample rate"])
        }
        let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: DemucsSeparator.sampleRate,
                                   channels: 2, interleaved: false)!
        guard let converter = AVAudioConverter(from: file.processingFormat, to: target) else {
            throw NSError(domain: "AudioIO", code: 1, userInfo: [NSLocalizedDescriptionKey: "Can't convert this audio format"])
        }
        if file.processingFormat.channelCount == 1 {
            converter.channelMap = [0, 0]   // mono -> both channels
        }
        let inCap: AVAudioFrameCount = 1 << 16
        let inBuf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: inCap)!
        let outCap = AVAudioFrameCount(Double(inCap) * target.sampleRate / inRate) + 4096
        let outBuf = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: outCap)!
        var left: [Float] = [], right: [Float] = []
        left.reserveCapacity(Int(Double(file.length) * target.sampleRate / inRate) + 1)
        right.reserveCapacity(left.capacity)
        var done = false
        var readError: Error?
        while true {
            outBuf.frameLength = 0
            var err: NSError?
            let status = converter.convert(to: outBuf, error: &err) { _, outStatus in
                if done { outStatus.pointee = .endOfStream; return nil }
                do {
                    try file.read(into: inBuf, frameCount: inCap)
                } catch {
                    readError = error
                    done = true; outStatus.pointee = .endOfStream; return nil
                }
                if inBuf.frameLength == 0 { done = true; outStatus.pointee = .endOfStream; return nil }
                outStatus.pointee = .haveData
                return inBuf
            }
            if let readError { throw readError }
            if let err { throw err }
            let n = Int(outBuf.frameLength)
            if n > 0, let channels = outBuf.floatChannelData {
                left.append(contentsOf: UnsafeBufferPointer(start: channels[0], count: n))
                right.append(contentsOf: UnsafeBufferPointer(start: channels[1], count: n))
            }
            if status == .endOfStream || status == .error || (n == 0 && done) { break }
        }
        return (left, right)
    }

    /// Writes 16-bit stereo WAV.
    static func writeWAV(_ url: URL, left: [Float], right: [Float]) throws {
        try write(url, left: left, right: right, settings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: DemucsSeparator.sampleRate,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
        ])
    }

    /// Writes stereo AAC in an .m4a (about 1 MB a minute), small enough to hand to the web player.
    static func writeM4A(_ url: URL, left: [Float], right: [Float]) throws {
        try write(url, left: left, right: right, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: DemucsSeparator.sampleRate,
            AVNumberOfChannelsKey: 2,
            AVEncoderBitRateKey: 128_000,
        ])
    }

    private static func write(_ url: URL, left: [Float], right: [Float], settings: [String: Any]) throws {
        try? FileManager.default.removeItem(at: url)
        let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
        let fmt = file.processingFormat
        let chunk = 1 << 16
        let count = min(left.count, right.count)
        guard count > 0, let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(chunk)),
              let ch = buf.floatChannelData else { return }
        var i = 0
        while i < count {
            let n = min(chunk, count - i)
            buf.frameLength = AVAudioFrameCount(n)
            for k in 0..<n {
                ch[0][k] = max(-1, min(1, left[i + k]))
                ch[1][k] = max(-1, min(1, right[i + k]))
            }
            try file.write(from: buf)
            i += n
        }
    }
}

/// Current memory footprint of this process (what iOS counts against the app's limit).
func memoryFootprintMB() -> Double {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
    let kr = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
        }
    }
    return kr == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : 0
}
