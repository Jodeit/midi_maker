import Accelerate
import AVFoundation
import CoreMedia
import Foundation

enum AudioIO {
    /// Decodes any file AVFoundation can read (mp3, m4a, wav, aiff...) to 44.1 kHz stereo floats.
    /// Falls back to AVAssetReader when AVAudioFile fails (e.g. fragmented DASH .m4a from YouTube, where
    /// ExtAudioFile can hit eofErr / _GenericObjCError near the final fragment).
    static func load(_ url: URL) throws -> (left: [Float], right: [Float]) {
        do {
            return try loadWithAudioFile(url)
        } catch let primaryError {
            do {
                return try loadWithAssetReader(url)
            } catch {
                throw primaryError
            }
        }
    }

    private static func loadWithAudioFile(_ url: URL) throws -> (left: [Float], right: [Float]) {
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

    private static func loadWithAssetReader(_ url: URL) throws -> (left: [Float], right: [Float]) {
        let asset = AVURLAsset(url: url)
        guard let track = asset.tracks(withMediaType: .audio).first else {
            throw NSError(domain: "AudioIO", code: 3, userInfo: [NSLocalizedDescriptionKey: "No audio track found"])
        }
        let reader = try AVAssetReader(asset: asset)
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: DemucsSeparator.sampleRate,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 32,
            AVLinearPCMIsFloatKey: true,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ]
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: settings)
        output.alwaysCopiesSampleData = false
        guard reader.canAdd(output) else {
            throw NSError(domain: "AudioIO", code: 4, userInfo: [NSLocalizedDescriptionKey: "Can't decode this audio format"])
        }
        reader.add(output)
        guard reader.startReading() else {
            throw reader.error ?? NSError(domain: "AudioIO", code: 5, userInfo: [NSLocalizedDescriptionKey: "Couldn't read audio"])
        }
        var left: [Float] = [], right: [Float] = []
        let secs = CMTimeGetSeconds(asset.duration)
        if secs.isFinite && secs > 0 && secs < 14_400 {
            let est = Int(secs * DemucsSeparator.sampleRate) + 1
            left.reserveCapacity(est)
            right.reserveCapacity(est)
        }
        var scratch: [Float] = []
        while let sample = output.copyNextSampleBuffer() {
            guard let block = CMSampleBufferGetDataBuffer(sample) else { continue }
            let totalBytes = CMBlockBufferGetDataLength(block)
            let floatCount = totalBytes / MemoryLayout<Float>.size
            let frames = floatCount / 2
            guard frames > 0 else { continue }
            var lengthAtOffset = 0
            var ptr: UnsafeMutablePointer<Int8>?
            let status = CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: &lengthAtOffset,
                                                     totalLengthOut: nil, dataPointerOut: &ptr)
            if status == kCMBlockBufferNoErr, lengthAtOffset >= totalBytes, let base = ptr {
                base.withMemoryRebound(to: Float.self, capacity: floatCount) { p in
                    left.reserveCapacity(left.count + frames)
                    right.reserveCapacity(right.count + frames)
                    for i in 0..<frames {
                        left.append(p[2 * i])
                        right.append(p[2 * i + 1])
                    }
                }
            } else {
                if scratch.count < floatCount { scratch = [Float](repeating: 0, count: floatCount) }
                let copyStatus = scratch.withUnsafeMutableBytes { dst in
                    CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: totalBytes, destination: dst.baseAddress!)
                }
                guard copyStatus == kCMBlockBufferNoErr else { continue }
                left.reserveCapacity(left.count + frames)
                right.reserveCapacity(right.count + frames)
                for i in 0..<frames {
                    left.append(scratch[2 * i])
                    right.append(scratch[2 * i + 1])
                }
            }
        }
        if reader.status == .failed {
            throw reader.error ?? NSError(domain: "AudioIO", code: 6, userInfo: [NSLocalizedDescriptionKey: "Failed while reading audio"])
        }
        guard !left.isEmpty else {
            throw NSError(domain: "AudioIO", code: 7, userInfo: [NSLocalizedDescriptionKey: "The audio file was empty"])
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
        var lo: Float = -1, hi: Float = 1
        var i = 0
        try left.withUnsafeBufferPointer { lb in
            try right.withUnsafeBufferPointer { rb in
                guard let lBase = lb.baseAddress, let rBase = rb.baseAddress else { return }
                while i < count {
                    let n = min(chunk, count - i)
                    buf.frameLength = AVAudioFrameCount(n)
                    vDSP_vclip(lBase + i, 1, &lo, &hi, ch[0], 1, vDSP_Length(n))
                    vDSP_vclip(rBase + i, 1, &lo, &hi, ch[1], 1, vDSP_Length(n))
                    try file.write(from: buf)
                    i += n
                }
            }
        }
    }

    /// Incremental stereo AAC (.m4a) writer so Demucs can encode finalized chunks while the GPU runs the next chunk.
    final class M4AStreamWriter {
        private let file: AVAudioFile
        private let buf: AVAudioPCMBuffer
        private let chunkCap = 1 << 16

        init(url: URL) throws {
            try? FileManager.default.removeItem(at: url)
            let settings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: DemucsSeparator.sampleRate,
                AVNumberOfChannelsKey: 2,
                AVEncoderBitRateKey: 128_000,
            ]
            file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
            guard let b = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(chunkCap)) else {
                throw NSError(domain: "AudioIO", code: 8, userInfo: [NSLocalizedDescriptionKey: "Can't allocate AAC buffer"])
            }
            buf = b
        }

        func append(left: UnsafePointer<Float>, right: UnsafePointer<Float>, count: Int) throws {
            guard count > 0, let ch = buf.floatChannelData else { return }
            var lo: Float = -1, hi: Float = 1
            var i = 0
            while i < count {
                let n = min(chunkCap, count - i)
                buf.frameLength = AVAudioFrameCount(n)
                vDSP_vclip(left + i, 1, &lo, &hi, ch[0], 1, vDSP_Length(n))
                vDSP_vclip(right + i, 1, &lo, &hi, ch[1], 1, vDSP_Length(n))
                try file.write(from: buf)
                i += n
            }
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
