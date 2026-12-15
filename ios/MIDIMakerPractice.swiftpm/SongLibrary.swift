import Foundation

/// A MIDI file the app made, plus the audio it can play along with it in the player.
/// On disk, in the app's Documents folder:
///   <name>.mid             the two-hand MIDI
///   <name>.vocals.m4a      the singer alone (Demucs vocals stem)
///   <name>.band.m4a        everything except the piano (drums, bass, guitar, other, vocals)
///   <name>.song.m4a        the original recording
///   <name>.drums.m4a, .bass, .guitar, .piano, .other   each separated part, for the player's mixer
///                          (songs made on your Mac; with vocals they add up to the recording)
/// All of them are decoded from the same audio as the MIDI, so they line up with the notes from 0 s.
struct Song: Identifiable, Equatable {
    var midiURL: URL
    var id: String { midiURL.path }
    var name: String { midiURL.lastPathComponent }
    var title: String { midiURL.deletingPathExtension().lastPathComponent }

    /// Backing tracks in the order the player lists them, and the file each lives in.
    static let tracks = ["vocals", "band", "song", "drums", "bass", "guitar", "piano", "other"]
    func backingURL(_ track: String) -> URL {
        midiURL.deletingPathExtension().appendingPathExtension(track).appendingPathExtension("m4a")
    }
    /// The Ultimate Guitar tab saved with this song (the page's data), if any: the player lines its chords up.
    var tabURL: URL { midiURL.deletingPathExtension().appendingPathExtension("ug").appendingPathExtension("json") }
    var hasTab: Bool { FileManager.default.fileExists(atPath: tabURL.path) }

    var backing: [String: URL] {
        var out: [String: URL] = [:]
        for t in Self.tracks where FileManager.default.fileExists(atPath: backingURL(t).path) { out[t] = backingURL(t) }
        return out
    }
}

enum SongLibrary {
    static var folder: URL { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0] }

    static func url(for name: String) -> URL { folder.appendingPathComponent(name) }

    /// Most recently played or made first.
    static func all() -> [Song] {
        let fm = FileManager.default
        let files = (try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        let played = playedDates
        let date = { (u: URL) -> Date in
            let made = (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return max(made, played[u.deletingPathExtension().lastPathComponent] ?? .distantPast)
        }
        return files.filter { $0.pathExtension.lowercased() == "mid" }
            .map { ($0, date($0)) }
            .sorted { $0.1 > $1.1 }
            .map { Song(midiURL: $0.0) }
    }

    // When each song was last opened in the player (by title), so the songs you're learning stay at the top.
    private static let playedKey = "songPlayed"
    static var playedDates: [String: Date] {
        (UserDefaults.standard.dictionary(forKey: playedKey) as? [String: Date]) ?? [:]
    }
    static func markPlayed(_ song: Song) {
        var d = playedDates
        d[song.title] = Date()
        UserDefaults.standard.set(d, forKey: playedKey)
    }
    private static func movePlayed(from old: String, to new: String?) {
        var d = playedDates
        guard let when = d.removeValue(forKey: old) else { return }
        if let new { d[new] = when }
        UserDefaults.standard.set(d, forKey: playedKey)
    }

    /// "Played today", "Made Dec 12", … for the Songs list.
    static func when(_ song: Song) -> String {
        let made = (try? song.midiURL.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
        if let played = playedDates[song.title], played >= made { return "Played " + day(played) }
        return "Made " + day(made)
    }
    private static func day(_ d: Date) -> String {
        let cal = Calendar.current
        if cal.isDateInToday(d) { return "today" }
        if cal.isDateInYesterday(d) { return "yesterday" }
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate(cal.isDate(d, equalTo: Date(), toGranularity: .year) ? "MMM d" : "MMM d yyyy")
        return f.string(from: d)
    }

    static func delete(_ song: Song) {
        let fm = FileManager.default
        try? fm.removeItem(at: song.midiURL)
        for t in Song.tracks { try? fm.removeItem(at: song.backingURL(t)) }
        try? fm.removeItem(at: song.tabURL)
        movePlayed(from: song.title, to: nil)
    }

    /// Moves a song and everything saved with it to a new name. False if that name is taken.
    @discardableResult
    static func rename(_ song: Song, to name: String) -> Bool {
        let fm = FileManager.default
        let new = Song(midiURL: url(for: name + ".mid"))
        guard new.midiURL != song.midiURL, !fm.fileExists(atPath: new.midiURL.path) else { return false }
        do { try fm.moveItem(at: song.midiURL, to: new.midiURL) } catch { return false }
        for t in Song.tracks where fm.fileExists(atPath: song.backingURL(t).path) { try? fm.moveItem(at: song.backingURL(t), to: new.backingURL(t)) }
        if fm.fileExists(atPath: song.tabURL.path) { try? fm.moveItem(at: song.tabURL, to: new.tabURL) }
        movePlayed(from: song.title, to: new.title)
        return true
    }

    static func saveTab(_ data: String, for song: Song) {
        try? data.write(to: song.tabURL, atomically: true, encoding: .utf8)
    }

    /// "Song - Artist" as a file name.
    static func safeName(_ s: String) -> String {
        let bad = CharacterSet(charactersIn: "/\\:?%*|\"<>")
        let cleaned = s.components(separatedBy: bad).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        return cleaned.isEmpty ? "song" : String(cleaned.prefix(80))
    }
}
