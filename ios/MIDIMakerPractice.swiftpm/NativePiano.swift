import AVFoundation
import os
import SwiftUI

/// Free play: the MIDI keyboard's notes sound from the app itself (not the web player), straight from the CoreMIDI
/// thread. Because it is the app's own audio (UIBackgroundModes audio, BackgroundTasks.plist), it keeps sounding
/// when you switch to another app (a chord sheet in Ultimate Guitar or Safari) or lock the screen, through whatever
/// the iPad plays to: its speaker, AirPods, a Bluetooth speaker.
///
/// The sound is the same Salamander Grand piano the player uses (Piano/, CC-BY 3.0 Alexander Holm): one sample every
/// three keys, played faster or slower for the keys in between, with the sustain pedal.
/// Used on the main thread only.
final class NativePiano: ObservableObject {
    static let shared = NativePiano()
    static let key = "freePlay"

    /// Free play on: the keyboard sounds here (and the player keeps quiet for keyboard notes).
    @Published private(set) var on = false
    /// The samples are being read (a moment, the first time).
    @Published private(set) var loading = false

    private let engine = AVAudioEngine()
    private var source: AVAudioSourceNode?
    private let synth = PianoVoices.shared
    private var observers: [NSObjectProtocol] = []
    /// Called with the new state, so the player page can stop sounding keyboard notes itself.
    private var changeObservers: [UUID: (Bool) -> Void] = [:]

    @discardableResult
    func addChangeObserver(_ handler: @escaping (Bool) -> Void) -> UUID {
        let id = UUID()
        changeObservers[id] = handler
        return id
    }

    func removeChangeObserver(_ id: UUID) {
        changeObservers.removeValue(forKey: id)
    }

    private init() {
        let nc = NotificationCenter.default
        // AirPods connected or taken out, another app took the audio: the engine stops; start it again
        observers.append(nc.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            self?.restart()
        })
        observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            guard let self,
                  let rawType = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: rawType) else { return }
            switch type {
            case .began:
                self.synth.allOff()
                self.engine.pause()
            case .ended:
                let rawOpts = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                if AVAudioSession.InterruptionOptions(rawValue: rawOpts).contains(.shouldResume) {
                    self.restart()
                }
            @unknown default:
                break
            }
        })
        observers.append(nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
            self?.restart()
        })
        if UserDefaults.standard.bool(forKey: Self.key) { set(true) }
    }

    func set(_ want: Bool) {
        guard want != on else { return }
        on = want
        UserDefaults.standard.set(want, forKey: Self.key)
        synth.enabled = want
        if want {
            loadSamples()
            start()
        } else {
            synth.allOff()
            engine.stop()
        }
        for f in changeObservers.values { f(want) }
    }

    private func loadSamples() {
        guard !synth.hasSamples, !loading else { return }
        loading = true
        let synth = self.synth
        Task.detached(priority: .userInitiated) {
            let samples = PianoVoices.readSamples()
            DispatchQueue.main.async {
                synth.install(samples)
                NativePiano.shared.loading = false
            }
        }
    }

    private func start() {
        guard on else { return }
        let session = AVAudioSession.sharedInstance()
        // the app's usual session (PracticeApp): plays with the silent switch on, alongside other apps' music
        if session.category != .playback && session.category != .playAndRecord {
            try? session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        }
        try? session.setActive(true)
        let rate = engine.outputNode.outputFormat(forBus: 0).sampleRate
        let format = AVAudioFormat(standardFormatWithSampleRate: rate > 0 ? rate : 48000, channels: 2)!
        if let source { engine.disconnectNodeOutput(source); engine.detach(source) }
        synth.outputRate = format.sampleRate
        let voices = synth
        let node = AVAudioSourceNode(format: format) { _, _, frames, buffers in
            voices.render(frames: Int(frames), buffers: UnsafeMutableAudioBufferListPointer(buffers))
            return noErr
        }
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
        source = node
        engine.prepare()
        do { try engine.start() } catch { print("free play: engine didn't start:", error) }
    }

    private func restart() {
        guard on else { return }
        engine.stop()
        start()
    }
}

/// The voices, shared between the CoreMIDI thread (push), the audio thread (render) and the main thread.
/// Everything the audio thread touches is allocated up front; the only lock it takes is a try-lock.
final class PianoVoices: @unchecked Sendable {
    /// MIDIBridge hands it every message straight from the CoreMIDI thread (push); it ignores them while Free play is off.
    static let shared = PianoVoices()

    struct Sample {
        let root: Int                         // MIDI note it was recorded at
        let frames: Int
        let rate: Double
        let data: UnsafeMutablePointer<Int16> // interleaved stereo
    }

    struct Voice {
        var active = false
        var note: UInt8 = 0
        var sample = 0
        var pos = 0.0
        var step = 1.0
        var gain: Float = 0
        var env: Float = 1
        var releasing = false
        var releaseMul: Float = 1
        var held = false      // the key is still down
        var age: UInt64 = 0
    }

    // Synchronized via `lock` between the main thread, CoreMIDI thread, and real-time audio thread.
    var enabled: Bool {
        get { os_unfair_lock_lock(lock); defer { os_unfair_lock_unlock(lock) }; return _enabled }
        set { os_unfair_lock_lock(lock); _enabled = newValue; os_unfair_lock_unlock(lock) }
    }
    var outputRate: Double {
        get { os_unfair_lock_lock(lock); defer { os_unfair_lock_unlock(lock) }; return _outputRate }
        set { os_unfair_lock_lock(lock); _outputRate = newValue; os_unfair_lock_unlock(lock) }
    }
    /// The player's "Sustain pedal" switch: off, the pedal does nothing here either
    var usePedal: Bool {
        get { os_unfair_lock_lock(lock); defer { os_unfair_lock_unlock(lock) }; return _usePedal }
        set { os_unfair_lock_lock(lock); _usePedal = newValue; os_unfair_lock_unlock(lock) }
    }
    var hasSamples: Bool {
        os_unfair_lock_lock(lock); defer { os_unfair_lock_unlock(lock) }; return _samplesReady
    }

    private var _enabled = false
    private var _outputRate = 48000.0
    private var _usePedal = true
    private var _samplesReady = false
    /// Immutable once installed under `lock`; raw buffer avoids Swift Array ARC traffic on the real-time audio thread.
    private var samplePtr: UnsafeMutablePointer<Sample>?
    private var sampleCount = 0
    /// Audio-thread-only cached snapshot of `samplePtr`/`sampleCount` refreshed under trylock.
    private var audioSamplePtr: UnsafeMutablePointer<Sample>?
    private var audioSampleCount = 0

    private static let maxVoices = 64
    private let voices = UnsafeMutablePointer<Voice>.allocate(capacity: maxVoices)
    private var pedal = false
    private var clock: UInt64 = 0

    // incoming messages: a ring the CoreMIDI thread writes and the audio thread reads
    private static let ringSize = 1024
    private let ring = UnsafeMutablePointer<UInt32>.allocate(capacity: ringSize)
    private var head = 0, tail = 0
    private let lock = UnsafeMutablePointer<os_unfair_lock>.allocate(capacity: 1)
    private var silenceAll = false

    private init() {
        voices.initialize(repeating: Voice(), count: Self.maxVoices)
        ring.initialize(repeating: 0, count: Self.ringSize)
        lock.initialize(to: os_unfair_lock())
    }

    func install(_ s: [Sample]) {
        let count = s.count
        let ptr: UnsafeMutablePointer<Sample>?
        if count > 0 {
            let buf = UnsafeMutablePointer<Sample>.allocate(capacity: count)
            for i in 0..<count { buf.advanced(by: i).initialize(to: s[i]) }
            ptr = buf
        } else {
            ptr = nil
        }
        os_unfair_lock_lock(lock)
        if _samplesReady {
            os_unfair_lock_unlock(lock)
            if let ptr { ptr.deinitialize(count: count); ptr.deallocate() }
            for sample in s { sample.data.deallocate() }
            return
        }
        samplePtr = ptr
        sampleCount = count
        _samplesReady = count > 0
        os_unfair_lock_unlock(lock)
    }

    func allOff() {
        os_unfair_lock_lock(lock); silenceAll = true; os_unfair_lock_unlock(lock)
    }

    func push(_ messages: [[UInt8]]) {
        os_unfair_lock_lock(lock)
        guard _enabled else { os_unfair_lock_unlock(lock); return }
        for m in messages where m.count >= 2 {
            let next = (head + 1) % Self.ringSize
            if next == tail { break } // full: drop (never happens while the audio runs)
            ring[head] = UInt32(m[0]) << 16 | UInt32(m[1]) << 8 | UInt32(m.count > 2 ? m[2] : 0)
            head = next
        }
        os_unfair_lock_unlock(lock)
    }

    // MARK: audio thread

    func render(frames: Int, buffers: UnsafeMutableAudioBufferListPointer) {
        guard buffers.count >= 2, let lp = buffers[0].mData?.assumingMemoryBound(to: Float.self),
              let rp = buffers[1].mData?.assumingMemoryBound(to: Float.self) else { return }
        lp.update(repeating: 0, count: frames)
        rp.update(repeating: 0, count: frames)
        // new key presses first (once per block: about 5 ms on the speaker)
        if os_unfair_lock_trylock(lock) {
            if _samplesReady && audioSamplePtr == nil {
                audioSamplePtr = samplePtr
                audioSampleCount = sampleCount
            }
            if silenceAll {
                silenceAll = false; tail = head; pedal = false
                for i in 0..<Self.maxVoices { voices[i].active = false }
            }
            while tail != head {
                let m = ring[tail]
                tail = (tail + 1) % Self.ringSize
                handle(UInt8(m >> 16 & 0xFF), UInt8(m >> 8 & 0xFF), UInt8(m & 0xFF))
            }
            if pedal && !_usePedal { setPedal(false) } // switched off while it was down
            os_unfair_lock_unlock(lock)
        }
        guard let sPtr = audioSamplePtr, audioSampleCount > 0 else { return }
        let master: Float = 0.55
        for v in 0..<Self.maxVoices where voices[v].active {
            var voice = voices[v]
            guard voice.sample >= 0 && voice.sample < audioSampleCount else { voices[v].active = false; continue }
            let s = sPtr[voice.sample]
            let data = s.data, last = s.frames - 1
            var pos = voice.pos, env = voice.env
            let step = voice.step, g = voice.gain * master, rel = voice.releasing, mul = voice.releaseMul
            var alive = true
            for i in 0..<frames {
                let idx = Int(pos)
                if idx >= last { alive = false; break }
                let frac = Float(pos - Double(idx))
                let a = idx * 2
                let l0 = Float(data[a]), l1 = Float(data[a + 2]), r0 = Float(data[a + 1]), r1 = Float(data[a + 3])
                let k = g * env * (1.0 / 32768.0)
                lp[i] += (l0 + (l1 - l0) * frac) * k
                rp[i] += (r0 + (r1 - r0) * frac) * k
                pos += step
                if rel { env *= mul; if env < 0.0003 { alive = false; break } }
            }
            voice.pos = pos; voice.env = env; voice.active = alive
            voices[v] = voice
        }
        // big chords: round off peaks instead of clipping
        for i in 0..<frames {
            lp[i] = soft(lp[i]); rp[i] = soft(rp[i])
        }
    }

    @inline(__always) private func soft(_ x: Float) -> Float {
        let a = abs(x)
        if a <= 0.8 { return x }
        let over = (a - 0.8) / 0.2
        let y = 0.8 + 0.2 * over / (1 + over)
        return x < 0 ? -y : y
    }

    // Called only while holding `lock` on the audio thread.
    private func handle(_ status: UInt8, _ d1: UInt8, _ d2: UInt8) {
        switch status & 0xF0 {
        case 0x90 where d2 > 0: noteOn(d1, d2)
        case 0x80, 0x90: noteOff(d1)
        case 0xB0:
            if d1 == 64 { setPedal(d2 >= 64 && _usePedal) }
            else if d1 == 120 || d1 == 123 { for i in 0..<Self.maxVoices where voices[i].active { release(i, seconds: 0.15) } }
        default: break
        }
    }

    private func noteOn(_ note: UInt8, _ vel: UInt8) {
        guard _samplesReady, let sPtr = samplePtr, sampleCount > 0 else { return }
        clock &+= 1
        // the same key again: let the old one fade quickly, like a damper on a real piano
        for i in 0..<Self.maxVoices where voices[i].active && voices[i].note == note && !voices[i].releasing {
            release(i, seconds: 0.08)
            voices[i].held = false
        }
        var slot = -1
        var oldest = UInt64.max
        for i in 0..<Self.maxVoices {
            if !voices[i].active { slot = i; break }
            if voices[i].age < oldest { oldest = voices[i].age; slot = i }
        }
        // nearest sample (they're every 3 keys from A0 = 21)
        let n = Int(note)
        var best = 0
        for i in 1..<sampleCount where abs(sPtr[i].root - n) < abs(sPtr[best].root - n) { best = i }
        let s = sPtr[best]
        let v = Float(vel) / 127
        voices[slot] = Voice(active: true, note: note, sample: best, pos: 0,
                             step: pow(2, Double(n - s.root) / 12) * s.rate / _outputRate,
                             gain: 0.15 + 0.85 * v * v, env: 1, releasing: false, releaseMul: 1, held: true, age: clock)
    }

    private func noteOff(_ note: UInt8) {
        for i in 0..<Self.maxVoices where voices[i].active && voices[i].note == note && voices[i].held {
            voices[i].held = false
            if !pedal { release(i, seconds: 0.45) }
        }
    }

    private func setPedal(_ down: Bool) {
        pedal = down
        if down { return }
        for i in 0..<Self.maxVoices where voices[i].active && !voices[i].held && !voices[i].releasing { release(i, seconds: 0.45) }
    }

    /// Fades the voice to silence: down 60 dB over `seconds`.
    private func release(_ i: Int, seconds: Double) {
        voices[i].releasing = true
        voices[i].releaseMul = Float(pow(0.001, 1 / max(1, seconds * _outputRate)))
    }

    // MARK: reading the samples (once, off the main thread)

    static func readSamples() -> [Sample] {
        let names = ["A0", "C1", "Ds1", "Fs1", "A1", "C2", "Ds2", "Fs2", "A2", "C3", "Ds3", "Fs3", "A3", "C4", "Ds4",
                     "Fs4", "A4", "C5", "Ds5", "Fs5", "A5", "C6", "Ds6", "Fs6", "A6", "C7", "Ds7", "Fs7", "A7", "C8"]
        var out: [Sample] = []
        for (i, name) in names.enumerated() {
            guard let url = Bundle.main.url(forResource: name, withExtension: "mp3", subdirectory: "Piano"),
                  let file = try? AVAudioFile(forReading: url),
                  let buf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
                  (try? file.read(into: buf)) != nil, let ch = buf.floatChannelData else { continue }
            let rate = file.processingFormat.sampleRate
            let total = Int(buf.frameLength), chans = Int(buf.format.channelCount)
            let left = ch[0], right = chans > 1 ? ch[1] : ch[0]
            // skip the mp3's silent lead-in, so the note starts the moment the key goes down
            var start = 0
            while start < total && abs(left[start]) < 0.002 && abs(right[start]) < 0.002 { start += 1 }
            start = max(0, start - 32)
            // keep 8 s at most (about 2 MB a sample), fading out over the last 2
            let frames = min(total - start, Int(rate * 8))
            guard frames > 64 else { continue }
            let fadeFrom = frames - Int(rate * 2)
            let data = UnsafeMutablePointer<Int16>.allocate(capacity: frames * 2)
            for f in 0..<frames {
                var g: Float = 1
                if fadeFrom > 0 && f > fadeFrom { g = 1 - Float(f - fadeFrom) / Float(frames - fadeFrom) }
                data[f * 2] = Int16(max(-1, min(1, left[start + f] * g)) * 32767)
                data[f * 2 + 1] = Int16(max(-1, min(1, right[start + f] * g)) * 32767)
            }
            out.append(Sample(root: 21 + 3 * i, frames: frames, rate: rate, data: data))
        }
        return out
    }
}

/// Over the player while Free play is on: says so, and turns it off.
struct FreePlayPill: View {
    @ObservedObject var piano = NativePiano.shared

    var body: some View {
        if piano.on {
            HStack(spacing: 8) {
                Image(systemName: "pianokeys")
                Text(piano.loading ? "Free play: getting the piano ready…" : "Free play · keeps playing when you leave Keys")
                    .font(.footnote.weight(.semibold))
                Button { piano.set(false) } label: {
                    Image(systemName: "xmark.circle.fill").font(.body)
                }
                .accessibilityLabel("Turn off free play")
            }
            .foregroundStyle(.white)
            .padding(.leading, 12).padding(.trailing, 8).padding(.vertical, 6)
            .background(Color(red: 0.043, green: 0.063, blue: 0.125).opacity(0.88), in: Capsule())
            .overlay(Capsule().stroke(Color(red: 0.18, green: 0.90, blue: 0.77).opacity(0.7), lineWidth: 1))
        }
    }
}
