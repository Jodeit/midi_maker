import Foundation

/// A MIDI file the app made, plus the audio it can play along with it in the player.
/// On disk, in the app's Documents folder:
///   <name>.mid             the two-hand MIDI
///   <name>.vocals.m4a      the singer alone (Demucs vocals stem)
///   <name>.band.m4a        everything except the piano (drums, bass, guitar, other, vocals)
///   <name>.song.m4a        the original recording
/// All three are decoded from the same audio as the MIDI, so they line up with the notes from 0 s.
struct Song: Identifiable, Equatable {
    var midiURL: URL
    var id: String { midiURL.path }
    var name: String { midiURL.lastPathComponent }
    var title: String { midiURL.deletingPathExtension().lastPathComponent }

    /// Backing tracks in the order the player lists them, and the file each lives in.
    static let tracks = ["vocals", "band", "song"]
    func backingURL(_ track: String) -> URL {
        midiURL.deletingPathExtension().appendingPathExtension(track).appendingPathExtension("m4a")
    }
    var backing: [String: URL] {
        var out: [String: URL] = [:]
        for t in Self.tracks where FileManager.default.fileExists(atPath: backingURL(t).path) { out[t] = backingURL(t) }
        return out
    }
}

enum SongLibrary {
    static var folder: URL { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0] }

    static func url(for name: String) -> URL { folder.appendingPathComponent(name) }

    /// Newest first.
    static func all() -> [Song] {
        let fm = FileManager.default
        let files = (try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        let date = { (u: URL) in (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
        return files.filter { $0.pathExtension.lowercased() == "mid" }
            .sorted { date($0) > date($1) }
            .map { Song(midiURL: $0) }
    }

    static func delete(_ song: Song) {
        let fm = FileManager.default
        try? fm.removeItem(at: song.midiURL)
        for t in Song.tracks { try? fm.removeItem(at: song.backingURL(t)) }
    }
}
