import CoreMIDI
import Foundation

/// Listens to every CoreMIDI source (USB, Bluetooth, network) and forwards MIDI 1.0 bytes, and sends notes to
/// destinations (so the song can play on the keyboard's own sound). Callbacks arrive on the main thread.
final class MIDIBridge {
    var onSources: (([[String: Any]]) -> Void)?
    /// Keyboards (and other destinations) the app can send to: id = the endpoint's CoreMIDI unique id.
    var onDestinations: (([[String: Any]]) -> Void)?
    /// All the messages from one CoreMIDI callback at once (source id, bytes), so a chord is one hop.
    var onMessages: (([(Int, [UInt8])]) -> Void)?

    private var client = MIDIClientRef()
    private var port = MIDIPortRef()
    private var outPort = MIDIPortRef()
    private var connected: [MIDIEndpointRef] = []
    private var started = false

    deinit {
        for endpoint in connected where port != 0 {
            MIDIPortDisconnectSource(port, endpoint)
        }
        connected = []
        if port != 0 { MIDIPortDispose(port); port = 0 }
        if outPort != 0 { MIDIPortDispose(outPort); outPort = 0 }
        if client != 0 { MIDIClientDispose(client); client = 0 }
    }

    func start() {
        if started { publishSources(); return }
        let clientStatus = MIDIClientCreateWithBlock("Keys" as CFString, &client) { [weak self] notification in
            switch notification.pointee.messageID {
            case .msgSetupChanged, .msgObjectAdded, .msgObjectRemoved:
                DispatchQueue.main.async { self?.connectAllSources() }
            default:
                break
            }
        }
        guard clientStatus == noErr else { return }
        let inStatus = MIDIInputPortCreateWithProtocol(client, "Input" as CFString, ._1_0, &port) { [weak self] eventList, sourceRef in
            let source = Int(bitPattern: sourceRef)
            let messages = MIDIBridge.messages(in: eventList)
            guard !messages.isEmpty else { return }
            PianoVoices.shared.push(messages) // Free play sounds them right here, even with Keys in the background
            let batch = messages.map { (source, $0) }
            DispatchQueue.main.async { self?.onMessages?(batch) }
        }
        guard inStatus == noErr else {
            MIDIClientDispose(client); client = 0
            return
        }
        let outStatus = MIDIOutputPortCreate(client, "Output" as CFString, &outPort)
        guard outStatus == noErr else {
            MIDIPortDispose(port); port = 0
            MIDIClientDispose(client); client = 0
            return
        }
        started = true
        connectAllSources()
    }

    /// Sends MIDI 1.0 channel messages (status + data bytes, several messages back to back) to a destination now.
    func send(to id: Int, bytes: [UInt8]) {
        guard started, let dest = MIDIBridge.destination(id: id) else { return }
        var words: [UInt32] = []
        var i = 0
        while i < bytes.count {
            let status = bytes[i]
            let kind = status & 0xF0
            guard status & 0x80 != 0, kind != 0xF0 else { i += 1; continue }
            let n = kind == 0xC0 || kind == 0xD0 ? 1 : 2
            guard i + n < bytes.count else { break }
            let d1 = UInt32(bytes[i + 1]), d2 = n == 2 ? UInt32(bytes[i + 2]) : 0
            words.append((0x2 << 28) | (UInt32(status) << 16) | (d1 << 8) | d2)
            i += 1 + n
        }
        // one event list per 32 messages (a packet holds 64 words)
        for start in stride(from: 0, to: words.count, by: 32) {
            var list = MIDIEventList()
            withUnsafeMutablePointer(to: &list) { listPtr in
                var packet: UnsafeMutablePointer<MIDIEventPacket>? = MIDIEventListInit(listPtr, ._1_0)
                for word in words[start..<min(start + 32, words.count)] {
                    guard let current = packet else { break }
                    var w = word
                    packet = MIDIEventListAdd(listPtr, MemoryLayout<MIDIEventList>.size, current, 0, 1, &w)
                }
                MIDISendEventList(outPort, dest, listPtr)
            }
        }
    }

    private static func destination(id: Int) -> MIDIEndpointRef? {
        for index in 0..<MIDIGetNumberOfDestinations() {
            let endpoint = MIDIGetDestination(index)
            var uid: Int32 = 0
            if MIDIObjectGetIntegerProperty(endpoint, kMIDIPropertyUniqueID, &uid) == noErr, Int(uid) == id { return endpoint }
        }
        return nil
    }

    private func publishDestinations() {
        var list: [[String: Any]] = []
        for index in 0..<MIDIGetNumberOfDestinations() {
            let endpoint = MIDIGetDestination(index)
            var uid: Int32 = 0
            guard MIDIObjectGetIntegerProperty(endpoint, kMIDIPropertyUniqueID, &uid) == noErr else { continue }
            list.append(["id": Int(uid), "name": MIDIBridge.name(of: endpoint)])
        }
        onDestinations?(list)
    }

    private func connectAllSources() {
        for endpoint in connected { MIDIPortDisconnectSource(port, endpoint) }
        connected = []
        for index in 0..<MIDIGetNumberOfSources() {
            let endpoint = MIDIGetSource(index)
            // The source's 1-based index doubles as its id on the web side.
            MIDIPortConnectSource(port, endpoint, UnsafeMutableRawPointer(bitPattern: index + 1))
            connected.append(endpoint)
        }
        publishSources()
    }

    private func publishSources() {
        let list: [[String: Any]] = connected.enumerated().map { index, endpoint in
            ["id": index + 1, "name": MIDIBridge.name(of: endpoint)]
        }
        publishDestinations()
        onSources?(list)
    }

    private static func name(of endpoint: MIDIEndpointRef) -> String {
        var name: Unmanaged<CFString>?
        if MIDIObjectGetStringProperty(endpoint, kMIDIPropertyDisplayName, &name) == noErr, let name {
            return name.takeRetainedValue() as String
        }
        return "MIDI keyboard"
    }

    /// Universal MIDI Packets (MIDI 1.0 protocol) -> classic status/data bytes.
    /// Only channel voice messages (type 0x2) matter for playing notes.
    private static func messages(in list: UnsafePointer<MIDIEventList>) -> [[UInt8]] {
        let sizes = [1, 1, 1, 2, 2, 4, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4] // words per UMP by message type
        var out: [[UInt8]] = []
        for packet in list.unsafeSequence() {
            let count = Int(packet.pointee.wordCount)
            let words: [UInt32] = withUnsafeBytes(of: packet.pointee.words) { raw in
                Array(raw.bindMemory(to: UInt32.self).prefix(count))
            }
            var i = 0
            while i < words.count {
                let word = words[i]
                let type = Int(word >> 28)
                if type == 0x2 {
                    let status = UInt8((word >> 16) & 0xFF)
                    let d1 = UInt8((word >> 8) & 0xFF), d2 = UInt8(word & 0xFF)
                    let kind = status & 0xF0
                    out.append(kind == 0xC0 || kind == 0xD0 ? [status, d1] : [status, d1, d2])
                }
                i += sizes[type]
            }
        }
        return out
    }
}
