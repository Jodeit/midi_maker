import Foundation

/// The mix Transkun hears (bass + other + guitar + piano), filled in by Demucs as it works through the song, so the
/// notes can be written down at the same time: Demucs runs on the GPU and Transkun on the CPU, so they hardly get
/// in each other's way, and the song is ready about when the split is.
final class MixStream: @unchecked Sendable {
    let count: Int
    let left: UnsafeMutablePointer<Float>
    let right: UnsafeMutablePointer<Float>
    private let cond = NSCondition()
    private var ready = 0
    private var failure: Error?

    init(count: Int) {
        self.count = count
        left = .allocate(capacity: max(count, 1)); left.initialize(repeating: 0, count: max(count, 1))
        right = .allocate(capacity: max(count, 1)); right.initialize(repeating: 0, count: max(count, 1))
    }

    /// An already complete mix (a run that carries on from its checkpoint).
    convenience init(left l: [Float], right r: [Float]) {
        precondition(l.count == r.count, "MixStream left and right channel counts must match")
        let n = min(l.count, r.count)
        self.init(count: n)
        if n > 0 {
            l.withUnsafeBufferPointer { if let base = $0.baseAddress { left.update(from: base, count: n) } }
            r.withUnsafeBufferPointer { if let base = $0.baseAddress { right.update(from: base, count: n) } }
        }
        ready = count
    }

    deinit {
        left.deallocate()
        right.deallocate()
    }

    var isComplete: Bool { cond.lock(); defer { cond.unlock() }; return ready >= count }

    /// The samples before `n` are written and won't change.
    func publish(upTo n: Int) {
        cond.lock(); ready = max(ready, min(n, count)); cond.broadcast(); cond.unlock()
    }

    /// The split failed or was cancelled: whoever waits stops too.
    func fail(_ error: Error) {
        cond.lock(); failure = error; cond.broadcast(); cond.unlock()
    }

    /// Blocks until the first `n` samples are there. Throws if the split failed or this task was cancelled.
    func wait(for n: Int) throws {
        cond.lock(); defer { cond.unlock() }
        while ready < min(n, count) {
            if let failure { throw failure }
            if Task.isCancelled { throw CancellationError() }
            _ = cond.wait(until: Date(timeIntervalSinceNow: 0.25))
        }
    }

    /// The whole mix as raw floats, left then right (the checkpoint file).
    func data() -> Data {
        var d = Data(capacity: count * 8)
        d.append(UnsafeBufferPointer(start: left, count: count))
        d.append(UnsafeBufferPointer(start: right, count: count))
        return d
    }
}
