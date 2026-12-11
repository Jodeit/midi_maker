import CoreMIDI
import Foundation

/// Listens to every CoreMIDI source (USB, Bluetooth, network) and forwards MIDI 1.0 bytes.
/// Callbacks arrive on the main thread.
final class MIDIBridge {
    var onSources: (([[String: Any]]) -> Void)?
    /// All the messages from one CoreMIDI callback at once (source id, bytes), so a chord is one hop.
    var onMessages: (([(Int, [UInt8])]) -> Void)?

    private var client = MIDIClientRef()
    private var port = MIDIPortRef()
    private var connected: [MIDIEndpointRef] = []
    private var started = false

    func start() {
        if started { publishSources(); return }
        started = true
        MIDIClientCreateWithBlock("Undercover Keys" as CFString, &client) { [weak self] notification in
            switch notification.pointee.messageID {
            case .msgSetupChanged, .msgObjectAdded, .msgObjectRemoved:
                DispatchQueue.main.async { self?.connectAllSources() }
            default:
                break
            }
        }
        MIDIInputPortCreateWithProtocol(client, "Input" as CFString, ._1_0, &port) { [weak self] eventList, sourceRef in
            let source = Int(bitPattern: sourceRef)
            let messages = MIDIBridge.messages(in: eventList)
            guard !messages.isEmpty else { return }
            let batch = messages.map { (source, $0) }
            DispatchQueue.main.async { self?.onMessages?(batch) }
        }
        connectAllSources()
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
