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
    var isDemo: Bool { DemoCatalog.isDemo(title) }

    /// Splits "Song Title - Artist" on the last separator into (songTitle, artist).
    var songTitle: String {
        for sep in [" - ", " \u{2013} ", " \u{2014} "] {
            if let r = title.range(of: sep, options: .backwards) {
                let left = String(title[..<r.lowerBound]).trimmingCharacters(in: .whitespaces)
                if !left.isEmpty { return left }
            }
        }
        return title
    }

    var artist: String {
        for sep in [" - ", " \u{2013} ", " \u{2014} "] {
            if let r = title.range(of: sep, options: .backwards) {
                let right = String(title[r.upperBound...]).trimmingCharacters(in: .whitespaces)
                if !right.isEmpty { return right }
            }
        }
        return ""
    }

    /// Backing tracks in the order the player lists them, and the file each lives in.
    static let tracks = ["vocals", "band", "song", "drums", "bass", "guitar", "piano", "other"]
    func backingURL(_ track: String) -> URL {
        midiURL.deletingPathExtension().appendingPathExtension(track).appendingPathExtension("m4a")
    }
    /// The Ultimate Guitar tab saved with this song (the page's data), if any: the player lines its chords up.
    var tabURL: URL { midiURL.deletingPathExtension().appendingPathExtension("ug").appendingPathExtension("json") }
    /// The YouTube video's captions (YouTubeDirect.captions), if it had any: lyrics when there is no tab.
    var captionsURL: URL { midiURL.deletingPathExtension().appendingPathExtension("captions").appendingPathExtension("json") }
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
    private static let lastOpenedKey = "lastOpenedSongTitle"
    static var lastOpenedTitle: String? {
        get { UserDefaults.standard.string(forKey: lastOpenedKey) }
        set {
            if let v = newValue, !v.isEmpty { UserDefaults.standard.set(v, forKey: lastOpenedKey) }
            else { UserDefaults.standard.removeObject(forKey: lastOpenedKey) }
        }
    }
    /// The song the user was last practising (if its file still exists), so reopening the app returns right to it.
    static func lastOpenedSong() -> Song? {
        let fm = FileManager.default
        if let t = lastOpenedTitle {
            let u = url(for: t + ".mid")
            if fm.fileExists(atPath: u.path) { return Song(midiURL: u) }
        }
        // Fallback for existing users upgrading to this build: most recently played song on disk.
        let recent = playedDates.sorted { $0.value > $1.value }
        for (title, _) in recent {
            let u = url(for: title + ".mid")
            if fm.fileExists(atPath: u.path) { return Song(midiURL: u) }
        }
        return nil
    }
    static var playedDates: [String: Date] {
        (UserDefaults.standard.dictionary(forKey: playedKey) as? [String: Date]) ?? [:]
    }
    static func markPlayed(_ song: Song) {
        var d = playedDates
        d[song.title] = Date()
        UserDefaults.standard.set(d, forKey: playedKey)
        lastOpenedTitle = song.title
    }
    private static func movePlayed(from old: String, to new: String?) {
        var d = playedDates
        if lastOpenedTitle == old { lastOpenedTitle = new }
        guard let when = d.removeValue(forKey: old) else { return }
        if let new { d[new] = when }
        UserDefaults.standard.set(d, forKey: playedKey)
    }

    // Practice time, as the player counts it (docs/player/practice.js): per song, and the week so far.
    private static let practiceKey = "songPracticeSecs"
    static func notePractice(title: String, songSecs: Double, weekSecs: Double, streak: Int) {
        let d = UserDefaults.standard
        if !title.isEmpty {
            var all = (d.dictionary(forKey: practiceKey) as? [String: Double]) ?? [:]
            all[title] = songSecs
            d.set(all, forKey: practiceKey)
        }
        d.set(["week": weekSecs, "streak": Double(streak), "at": Date().timeIntervalSince1970], forKey: "practiceWeek")
    }
    /// Practice time from every device (CloudSync merges the player's logs): per song, and this week's total and streak,
    /// counted the way the player does (docs/player/practice.js summary).
    static func applyPracticeLog(songs: [String: Double], days: [String: Double]) {
        let d = UserDefaults.standard
        var all = (d.dictionary(forKey: practiceKey) as? [String: Double]) ?? [:]
        for (t, secs) in songs { all[t] = max(all[t] ?? 0, secs) }
        d.set(all, forKey: practiceKey)
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
        let back = { (n: Int) in f.string(from: Calendar.current.date(byAdding: .day, value: -n, to: Date())!) }
        let week = (0..<7).reduce(0.0) { $0 + (days[back($1)] ?? 0) }
        var streak = 0, i = (days[back(0)] ?? 0) >= 60 ? 0 : 1
        while (days[back(i)] ?? 0) >= 60 { streak += 1; i += 1 }
        d.set(["week": week, "streak": Double(streak), "at": Date().timeIntervalSince1970], forKey: "practiceWeek")
    }
    private static func movePractice(from old: String, to new: String?) {
        var all = (UserDefaults.standard.dictionary(forKey: practiceKey) as? [String: Double]) ?? [:]
        guard let secs = all.removeValue(forKey: old) else { return }
        if let new { all[new] = secs }
        UserDefaults.standard.set(all, forKey: practiceKey)
    }
    static func practiced(_ song: Song) -> Double {
        ((UserDefaults.standard.dictionary(forKey: practiceKey) as? [String: Double]) ?? [:])[song.title] ?? 0
    }
    /// "This week: 1 h 12 min practiced · 3 days in a row", while it's fresh (from today or yesterday).
    static var weekLine: String? {
        guard let w = UserDefaults.standard.dictionary(forKey: "practiceWeek") as? [String: Double],
              let secs = w["week"], secs >= 60, let at = w["at"] else { return nil }
        let when = Date(timeIntervalSince1970: at)
        guard Calendar.current.isDateInToday(when) || Calendar.current.isDateInYesterday(when) else { return nil }
        let streak = Int(w["streak"] ?? 0)
        return "This week: \(minutes(secs)) practiced" + (streak > 1 ? " \u{00B7} \(streak) days in a row" : "")
    }
    static func minutes(_ secs: Double) -> String {
        let m = Int((secs / 60).rounded())
        if m < 1 { return "under a minute" }
        return m < 60 ? "\(m) min" : "\(m / 60) h" + (m % 60 > 0 ? " \(m % 60) min" : "")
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
        try? fm.removeItem(at: song.captionsURL)
        movePlayed(from: song.title, to: nil)
        movePractice(from: song.title, to: nil)
        CloudSync.shared.songRemoved(song.title) // and on your other devices
    }

    /// Moves a song and everything saved with it to a new name. False if that name is taken.
    @discardableResult
    static func rename(_ song: Song, to name: String) -> Bool {
        let fm = FileManager.default
        let new = Song(midiURL: url(for: name + ".mid"))
        guard new.midiURL != song.midiURL, !fm.fileExists(atPath: new.midiURL.path) else { return false }
        let now = Date()
        do { try fm.moveItem(at: song.midiURL, to: new.midiURL) } catch { return false }
        try? fm.setAttributes([.modificationDate: now], ofItemAtPath: new.midiURL.path)
        for t in Song.tracks where fm.fileExists(atPath: song.backingURL(t).path) {
            if (try? fm.moveItem(at: song.backingURL(t), to: new.backingURL(t))) != nil {
                try? fm.setAttributes([.modificationDate: now], ofItemAtPath: new.backingURL(t).path)
            }
        }
        for (from, to) in [(song.tabURL, new.tabURL), (song.captionsURL, new.captionsURL)] where fm.fileExists(atPath: from.path) {
            if (try? fm.moveItem(at: from, to: to)) != nil {
                try? fm.setAttributes([.modificationDate: now], ofItemAtPath: to.path)
            }
        }
        movePlayed(from: song.title, to: new.title)
        movePractice(from: song.title, to: new.title)
        CloudSync.shared.clearDeleted(new.title)
        CloudSync.shared.songRemoved(song.title) // the old name, on your other devices (the new one syncs as a new song)
        return true
    }

    static func saveTab(_ data: String, for song: Song) {
        try? data.write(to: song.tabURL, atomically: true, encoding: .utf8)
    }

    /// The captions a job got with the song's audio, in place of any from an earlier try.
    static func saveCaptions(from file: URL, for song: Song) {
        let fm = FileManager.default
        guard fm.fileExists(atPath: file.path) else { return }
        try? fm.removeItem(at: song.captionsURL)
        try? fm.copyItem(at: file, to: song.captionsURL)
    }

    /// "Song - Artist" as a file name.
    static func safeName(_ s: String) -> String {
        let bad = CharacterSet(charactersIn: "/\\:?%*|\"<>")
        var cleaned = s.components(separatedBy: bad).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        while cleaned.hasPrefix(".") {
            cleaned = String(cleaned.dropFirst()).trimmingCharacters(in: .whitespaces)
        }
        return cleaned.isEmpty ? "song" : String(cleaned.prefix(80))
    }
}

/// Built-in starter demos seeded once into the Song Library (with a "Demo" badge), deletable and re-downloadable.
struct DemoItem: Identifiable, Equatable {
    let id: String
    let title: String
    let subtitle: String
    var remoteURL: URL { URL(string: "https://jodeit.github.io/midi_maker/demos/\(id).mid")! }
    var localURL: URL { SongLibrary.url(for: title + ".mid") }
    var bundleURL: URL? {
        Bundle.module.url(forResource: id, withExtension: "mid", subdirectory: "Demos")
            ?? Bundle.module.url(forResource: id, withExtension: "mid")
    }
}

enum DemoCatalog {
    static let items: [DemoItem] = [
        DemoItem(id: "prelude", title: "Prelude in C - Bach", subtitle: "BWV 846 \u{00B7} hypnotic 5-min arpeggios"),
        DemoItem(id: "arabesque", title: "Arabesque No. 1 - Debussy", subtitle: "Deux Arabesques (L. 66) \u{00B7} dreamy E major waves"),
        DemoItem(id: "minuet", title: "Minuet in A Major - Schubert", subtitle: "D. 334 \u{00B7} graceful 3/4 classical dance"),
        DemoItem(id: "rising", title: "House of the Rising Sun", subtitle: "Traditional \u{00B7} rolling riff & melody"),
        DemoItem(id: "canon", title: "Canon in C - Pachelbel", subtitle: "All white keys \u{00B7} fun for duets"),
        DemoItem(id: "gymnopedie", title: "Gymnop\u{00E9}die No. 1 - Satie", subtitle: "Slow coffee-shop classic"),
    ]

    private static let seededKey = "seededDemoIDs"

    static func isDemo(_ title: String) -> Bool {
        let low = title.lowercased()
        return items.contains { $0.title.lowercased() == low }
    }

    static func subtitle(for title: String) -> String? {
        let low = title.lowercased()
        return items.first { $0.title.lowercased() == low }?.subtitle
    }

    /// Seeds each demo into Documents once (so deleting a demo keeps it deleted until the user re-downloads it).
    static func seedIfNeeded() {
        let d = UserDefaults.standard
        var seeded = Set(d.stringArray(forKey: seededKey) ?? [])
        let fm = FileManager.default
        var changed = false
        for (idx, item) in items.enumerated() where !seeded.contains(item.id) {
            seeded.insert(item.id)
            changed = true
            guard !fm.fileExists(atPath: item.localURL.path), let src = item.bundleURL else { continue }
            do {
                try fm.copyItem(at: src, to: item.localURL)
                // Order demos neatly (House of the Rising Sun first) below any songs the user already made
                let stamp = Date(timeIntervalSince1970: 1_700_000_000 + Double((items.count - idx) * 60))
                try? fm.setAttributes([.modificationDate: stamp], ofItemAtPath: item.localURL.path)
            } catch {}
        }
        if changed { d.set(Array(seeded), forKey: seededKey) }
    }

    static func missing() -> [DemoItem] {
        let fm = FileManager.default
        return items.filter { !fm.fileExists(atPath: $0.localURL.path) }
    }

    /// Re-downloads a deleted demo from GitHub Pages (falling back to the app bundle if offline).
    static func redownload(_ item: DemoItem) async throws -> Song {
        var data: Data?
        if let (remote, resp) = try? await URLSession.shared.data(from: item.remoteURL),
           (resp as? HTTPURLResponse)?.statusCode == 200,
           remote.starts(with: Data("MThd".utf8)) {
            data = remote
        } else if let src = item.bundleURL {
            data = try? Data(contentsOf: src)
        }
        guard let bytes = data else {
            throw NSError(domain: "DemoCatalog", code: 1, userInfo: [NSLocalizedDescriptionKey: "Could not download \(item.title)."])
        }
        try bytes.write(to: item.localURL, options: .atomic)
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: item.localURL.path)
        CloudSync.shared.clearDeleted(item.title)
        CloudSync.shared.kick()
        return Song(midiURL: item.localURL)
    }
}
