import Foundation
import Darwin
import UIKit

/// "iPad" or "iPhone", for words on screen.
let thisDevice: String = {
    var u = utsname()
    uname(&u)
    let machine = withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machine
    return model.hasPrefix("iPhone") ? "iPhone" : "iPad"
}()

/// Keeps songs and the player's saved state the same on every iPad and iPhone signed in to the same Apple ID,
/// through the app's iCloud Drive container: no login screen, no server.
///
/// Songs: the files in Documents stay the app's own copies (what SongLibrary reads). Each one is mirrored to
/// <container>/Songs/<same name>. A file that is new or changed here goes up; a file another device added comes down
/// into Documents once all of that song's files have downloaded. iCloud's copy is then evicted on this device so a song
/// isn't stored twice. Deleting or renaming a song leaves a "deleted" mark with its time, so the others delete it too.
///
/// Player state: the page keeps settings, edits, progress… in localStorage. The app reads it now and then, notes which
/// keys changed and when, and writes everything to <container>/State/<this device>.json. Each device only writes its
/// own file, so there are never conflicts: reading the others, the newest value of each key wins. Practice time adds
/// up across devices instead (each device's own seconds are kept apart in its file).
final class CloudSync: NSObject {
    static let shared = CloudSync()
    static let containerID = "iCloud.io.github.jodeit.midimaker.practice"
    static let enabledKey = "icloudSync"
    static let changed = Notification.Name("CloudSyncSongsChanged")
    /// On by default; Off in the player's gear > App.
    static var enabled: Bool { UserDefaults.standard.object(forKey: enabledKey) as? Bool ?? true }

    /// What the player's App section shows ("Synced just now", "Sign in to iCloud…").
    private(set) var status = ""
    /// Called on the main thread when `status` changes.
    var onStatus: () -> Void = {}

    /// The player page, while one is loaded (PlayerWebView sets these): read all of localStorage, and set or remove keys.
    var readPage: ((@escaping ([String: String]?) -> Void) -> Void)?
    var writePage: (([String: String?], @escaping (Bool) -> Void) -> Void)?
    /// Asks the web view to load the page again (once, when the first sync brings settings the page only reads as it starts).
    var reloadPage: () -> Void = {}
    /// Is a song open in the player? Then the page isn't reloaded.
    var songOpen: () -> Bool = { false }

    private let q = DispatchQueue(label: "keys.cloudsync")
    private var root: URL?
    private var query: NSMetadataQuery?
    private var observers: [NSObjectProtocol] = []
    private var timer: Timer?
    private var items: [CloudItem] = []
    private var local: LocalState
    private var passPending = false
    private var lastSync: Date?

    private static let excluded: Set<String> = ["player.mixPos", "player.soundPort", "player.soundOut", "player.mic", "player.micEcho",
                                                "midimaker.last", "midimaker.lastName", "midimaker.lastAudio", "player.viewBoth"]
    /// Read by the player only as it starts: when a sync brings one of these before a song is open, the page loads again.
    private static let startupKeys: Set<String> = ["player.settings", "player.mix", "player.coachMini", "player.drillLevel",
                                                   "player.chordOpts", "keys.welcomed", "keys.news", "player.simplify"]
    private static let practiceKey = "player.practice"

    private override init() { local = LocalState.load(); super.init() }

    // MARK: start, stop

    /// Starts watching iCloud (if it's on and this build has it). Call once at launch, from the main thread.
    func start() {
        guard CloudSync.enabled else { setStatus("Off. Songs and progress stay on this \(thisDevice)."); return }
        guard query == nil else { kick(); return }
        guard FileManager.default.ubiquityIdentityToken != nil else {
            setStatus("Sign in to iCloud (Settings > your name) and turn on iCloud Drive to sync."); return
        }
        setStatus("Connecting to iCloud…")
        q.async { [weak self] in
            let url = FileManager.default.url(forUbiquityContainerIdentifier: CloudSync.containerID)
            DispatchQueue.main.async {
                guard let self else { return }
                guard let url else { self.setStatus("This build of Keys can't use iCloud."); return }
                self.root = url
                self.q.async {
                    for d in ["Songs", "State"] {
                        try? FileManager.default.createDirectory(at: url.appendingPathComponent(d), withIntermediateDirectories: true)
                    }
                }
                self.watch()
            }
        }
    }

    func stop() {
        for obs in observers { NotificationCenter.default.removeObserver(obs) }
        observers.removeAll()
        query?.stop(); query = nil
        timer?.invalidate(); timer = nil
        root = nil
        setStatus("Off. Songs and progress stay on this \(thisDevice).")
    }

    func setEnabled(_ on: Bool) {
        UserDefaults.standard.set(on, forKey: CloudSync.enabledKey)
        if on { start() } else { stop() }
    }

    private func watch() {
        for obs in observers { NotificationCenter.default.removeObserver(obs) }
        observers.removeAll()
        let mq = NSMetadataQuery()
        mq.searchScopes = [NSMetadataQueryUbiquitousDataScope]
        mq.predicate = NSPredicate(format: "%K LIKE '*'", NSMetadataItemFSNameKey)
        observers = [
            NotificationCenter.default.addObserver(forName: .NSMetadataQueryDidFinishGathering, object: mq, queue: .main) { [weak self] note in
                self?.gathered(note)
            },
            NotificationCenter.default.addObserver(forName: .NSMetadataQueryDidUpdate, object: mq, queue: .main) { [weak self] note in
                self?.gathered(note)
            }
        ]
        query = mq
        mq.start()
        // the page's own changes (settings, edits, practice) are read now and then while the app is open
        timer = Timer.scheduledTimer(withTimeInterval: 45, repeats: true) { [weak self] _ in self?.kick() }
    }

    private func gathered(_ note: Notification) {
        guard let mq = query else { return }
        mq.disableUpdates()
        var list: [CloudItem] = []
        for case let it as NSMetadataItem in mq.results {
            guard let url = it.value(forAttribute: NSMetadataItemURLKey) as? URL else { continue }
            let status = it.value(forAttribute: NSMetadataUbiquitousItemDownloadingStatusKey) as? String
            list.append(CloudItem(url: url, folder: url.deletingLastPathComponent().lastPathComponent,
                                  size: (it.value(forAttribute: NSMetadataItemFSSizeKey) as? NSNumber)?.int64Value ?? -1,
                                  date: (it.value(forAttribute: NSMetadataItemFSContentChangeDateKey) as? Date) ?? .distantPast,
                                  downloaded: status == NSMetadataUbiquitousItemDownloadingStatusCurrent,
                                  uploaded: (it.value(forAttribute: NSMetadataUbiquitousItemIsUploadedKey) as? Bool) ?? false))
        }
        mq.enableUpdates()
        items = list
        kick()
    }

    // MARK: a sync pass

    /// Reads the page, then syncs songs and state. Several calls close together make one pass.
    func kick() {
        guard Thread.isMainThread else { DispatchQueue.main.async { self.kick() }; return }
        guard root != nil, !passPending else { return }
        passPending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            guard let self else { return }
            self.passPending = false
            if let read = self.readPage { read { snap in self.pass(page: snap) } } else { self.pass(page: nil) }
        }
    }

    /// Right away (the app is going to the background): reads the page and writes this device's file.
    func flush() {
        guard Thread.isMainThread else { DispatchQueue.main.async { self.flush() }; return }
        guard root != nil, let read = readPage else { return }
        var bgTask: UIBackgroundTaskIdentifier = .invalid
        let endTask: () -> Void = {
            DispatchQueue.main.async {
                if bgTask != .invalid {
                    UIApplication.shared.endBackgroundTask(bgTask)
                    bgTask = .invalid
                }
            }
        }
        bgTask = UIApplication.shared.beginBackgroundTask(withName: "CloudSync.flush") {
            endTask()
        }
        read { [weak self] snap in
            guard let self else { endTask(); return }
            self.pass(page: snap, completion: endTask)
        }
    }

    /// A song deleted or renamed here (SongLibrary): the other devices delete it too.
    func songRemoved(_ title: String) {
        q.async { [self] in
            local.deleted[title] = Date().timeIntervalSince1970
            local.save()
        }
        kick()
    }

    /// Clears a deletion tombstone for `title` (when a song is saved or renamed to this title).
    func clearDeleted(_ title: String) {
        q.async { [self] in
            if local.deleted.removeValue(forKey: title) != nil {
                local.save()
            }
        }
    }

    private func pass(page: [String: String]?, completion: (() -> Void)? = nil) {
        guard let root else { completion?(); return }
        let items = self.items
        q.async { [self] in
            let others = readOtherStates(root: root, items: items)
            let changedSongs = syncSongs(root: root, items: items, others: others)
            let merged = page.map { mergeState(page: $0, others: others) }
            let apply = merged?.apply ?? [:]
            writeOwnState(root: root)
            let firstApplied = local.firstApplied
            let songs = items.filter { $0.folder == "Songs" && $0.url.pathExtension == "mid" }.count
            DispatchQueue.main.async { [self] in
                lastSync = Date()
                setStatus("On. \(songs == 1 ? "1 song" : "\(songs) songs") in iCloud, synced with your other devices.")
                if changedSongs { NotificationCenter.default.post(name: CloudSync.changed, object: nil) }
                guard !apply.isEmpty, let write = writePage else { completion?(); return }
                // after a wipe the page runs on its defaults: reload even with a song open, or it saves them over yours
                let wiped = merged?.wiped == true
                let reload = (wiped || (!firstApplied && !songOpen())) && apply.keys.contains { CloudSync.startupKeys.contains($0) }
                write(apply) { [self] ok in
                    q.async { [self] in
                        if ok {
                            if let pendingSeen = merged?.pendingSeen {
                                local.seen = pendingSeen
                            }
                            for (k, v) in apply { local.seen[k] = v }
                            if let pendingPractice = merged?.pendingPractice {
                                local.practiceApplied = pendingPractice
                            }
                            local.firstApplied = true
                            local.save()
                        }
                        completion?()
                    }
                    if ok && reload { reloadPage() }
                }
            }
        }
    }

    private func setStatus(_ s: String) {
        if Thread.isMainThread { status = s; onStatus() } else { DispatchQueue.main.async { self.setStatus(s) } }
    }

    // MARK: songs

    private static let songSuffixes: [String] = [".mid", ".ug.json", ".captions.json"] + Song.tracks.map { ".\($0).m4a" }
    private static func title(of name: String) -> String? {
        for s in songSuffixes where name.count > s.count && name.hasSuffix(s) { return String(name.dropLast(s.count)) }
        return nil
    }

    /// True when songs in Documents changed (came down or were deleted).
    private func syncSongs(root: URL, items: [CloudItem], others: [DeviceState]) -> Bool {
        let fm = FileManager.default
        let docs = SongLibrary.folder, cloudDir = root.appendingPathComponent("Songs")
        var deleted = local.deleted
        for o in others { for (t, when) in o.deleted where when > (deleted[t] ?? 0) { deleted[t] = when } }
        local.deleted = deleted

        var localFiles: [String: (url: URL, size: Int64, date: Date)] = [:]
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        for u in (try? fm.contentsOfDirectory(at: docs, includingPropertiesForKeys: keys)) ?? [] where CloudSync.title(of: u.lastPathComponent) != nil {
            let v = try? u.resourceValues(forKeys: Set(keys))
            localFiles[u.lastPathComponent] = (u, Int64(v?.fileSize ?? 0), v?.contentModificationDate ?? .distantPast)
        }
        var cloudFiles: [String: CloudItem] = [:]
        for it in items where it.folder == "Songs" { cloudFiles[it.url.lastPathComponent] = it }
        // a song comes down only once every file of it that needs downloading is here (else the player would open it without its recording)
        var waiting = Set<String>()
        for (name, c) in cloudFiles where !c.downloaded {
            guard let t = CloudSync.title(of: name) else { continue }
            let l = localFiles[name]
            let needsDownload = (l == nil) || (l!.size != c.size && c.date > l!.date.addingTimeInterval(2))
            if needsDownload { waiting.insert(t) }
        }

        var changed = false
        let now = Date()
        for name in Set(localFiles.keys).union(cloudFiles.keys) {
            guard let title = CloudSync.title(of: name) else { continue }
            let l = localFiles[name], c = cloudFiles[name]
            // deleted (or renamed away) somewhere after this copy was made: delete it here too
            if let gone = deleted[title], gone + 1 >= max(l?.date.timeIntervalSince1970 ?? 0, c?.date.timeIntervalSince1970 ?? 0) {
                if let l { try? fm.removeItem(at: l.url); changed = true }
                if let c { coordinatedDelete(c.url) }
                continue
            }
            switch (l, c) {
            case let (l?, nil):
                // still being written (a song being made right now)? wait for it to settle
                if now.timeIntervalSince(l.date) > 20 { upload(l.url, to: cloudDir.appendingPathComponent(name), date: l.date) }
            case let (nil, c?):
                if !c.downloaded { startDownload(c.url) }
                else if !waiting.contains(title) { if download(c.url, to: docs.appendingPathComponent(name), date: c.date) { changed = true } }
            case let (l?, c?):
                if l.size == c.size {
                    // the same on both: keep only this device's copy
                    if c.downloaded && c.uploaded { try? fm.evictUbiquitousItem(at: c.url) }
                } else if l.date > c.date.addingTimeInterval(2) {
                    if now.timeIntervalSince(l.date) > 20 { upload(l.url, to: c.url, date: l.date) }
                } else if c.date > l.date.addingTimeInterval(2) {
                    if !c.downloaded { startDownload(c.url) }
                    else if !waiting.contains(title) { if download(c.url, to: l.url, date: c.date) { changed = true } }
                }
            default: break
            }
        }
        local.save()
        return changed
    }

    private func upload(_ src: URL, to dst: URL, date: Date) {
        var err: NSError?
        NSFileCoordinator().coordinate(writingItemAt: dst, options: .forReplacing, error: &err) { url in
            let fm = FileManager.default
            let stageDir = try? fm.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: url, create: true)
            let tmp = (stageDir ?? fm.temporaryDirectory).appendingPathComponent(".upload-" + UUID().uuidString)
            defer {
                try? fm.removeItem(at: tmp)
                if let stageDir { try? fm.removeItem(at: stageDir) }
            }
            do {
                try fm.copyItem(at: src, to: tmp)
                try fm.setAttributes([.modificationDate: date], ofItemAtPath: tmp.path)
                if fm.fileExists(atPath: url.path) {
                    _ = try fm.replaceItemAt(url, withItemAt: tmp)
                } else {
                    try fm.moveItem(at: tmp, to: url)
                }
                try? fm.setAttributes([.modificationDate: date], ofItemAtPath: url.path)
            } catch { print("iCloud upload failed:", src.lastPathComponent, error) }
        }
    }

    @discardableResult
    private func download(_ src: URL, to dst: URL, date: Date) -> Bool {
        var err: NSError?, ok = false
        NSFileCoordinator().coordinate(readingItemAt: src, options: [], error: &err) { url in
            let fm = FileManager.default
            let tmp = dst.deletingLastPathComponent().appendingPathComponent(".sync-" + UUID().uuidString)
            do {
                try fm.copyItem(at: url, to: tmp)
                try fm.setAttributes([.modificationDate: date], ofItemAtPath: tmp.path)
                if fm.fileExists(atPath: dst.path) { _ = try fm.replaceItemAt(dst, withItemAt: tmp) } else { try fm.moveItem(at: tmp, to: dst) }
                try? fm.setAttributes([.modificationDate: date], ofItemAtPath: dst.path)
                ok = true
            } catch {
                try? fm.removeItem(at: tmp)
                print("iCloud download failed:", src.lastPathComponent, error)
            }
        }
        if ok { try? FileManager.default.evictUbiquitousItem(at: src) }
        return ok
    }

    private func startDownload(_ url: URL) { try? FileManager.default.startDownloadingUbiquitousItem(at: url) }

    private func coordinatedDelete(_ url: URL) {
        var err: NSError?
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forDeleting, error: &err) { u in try? FileManager.default.removeItem(at: u) }
    }

    // MARK: player state

    private var myFileName: String { "\(thisDevice)-\(local.deviceID).json" }

    private func readOtherStates(root: URL, items: [CloudItem]) -> [DeviceState] {
        var out: [DeviceState] = []
        for it in items where it.folder == "State" && it.url.pathExtension == "json" && it.url.lastPathComponent != myFileName {
            guard it.downloaded else { startDownload(it.url); continue }
            var err: NSError?
            NSFileCoordinator().coordinate(readingItemAt: it.url, options: [], error: &err) { url in
                if let data = try? Data(contentsOf: url), let s = try? JSONDecoder().decode(DeviceState.self, from: data) { out.append(s) }
            }
        }
        return out
    }

    /// Notes what the page changed since last time, merges in the other devices, and returns what the page should set
    /// (a nil value removes the key).
    private func mergeState(page: [String: String], others: [DeviceState]) -> (apply: [String: String?], pendingSeen: [String: String?], pendingPractice: PracticeLog, wiped: Bool) {
        let now = Date().timeIntervalSince1970
        let first = local.seen.isEmpty && local.keys.isEmpty
        // Did the page's storage get wiped (not by you)? Then most keys it had are gone at once.
        let gone = local.seen.filter { $0.value != nil && page[$0.key] == nil && !CloudSync.excluded.contains($0.key) && $0.key != CloudSync.practiceKey }
        let kept = local.seen.values.filter { $0 != nil }.count
        let wiped = gone.count > 10 && gone.count * 2 >= kept
        // 1. this device's own changes. The very first time, everything counts as old, so a device that's new to iCloud
        // takes the others' settings and progress instead of overwriting them with its fresh defaults. The same after a
        // wipe: what the page has then is the defaults it starts with, and the saved values go back in below.
        for (k, v) in page where !CloudSync.excluded.contains(k) && k != CloudSync.practiceKey && local.seen[k] != .some(.some(v)) {
            if wiped && local.keys[k] != nil { continue }
            local.keys[k] = Stamped(v: v, t: first || wiped ? 0 : now)
        }
        // keys the page removed (after a wipe they come back instead of being deleted everywhere)
        if !wiped {
            for k in gone.keys { local.keys[k] = Stamped(v: nil, t: now) }
        }
        // practice: what the page added since the merged log was last handed to it is this device's own time
        let pagePractice = PracticeLog(json: page[CloudSync.practiceKey])
        local.practiceMine.add(pagePractice.minus(local.practiceApplied ?? PracticeLog()))
        // Record that the current page practice delta has been absorbed so a failed writePage won't double-count it.
        local.practiceApplied = pagePractice
        // 2. the newest value of each key, from any device
        for o in others {
            for (k, s) in o.keys where s.t > (local.keys[k]?.t ?? -1) { local.keys[k] = s }
            for (t, when) in o.played where when > (local.played[t] ?? 0) { local.played[t] = when }
        }
        var merged = local.practiceMine
        for o in others { merged.add(o.practice) }
        // 3. what the page needs
        var apply: [String: String?] = [:]
        for (k, s) in local.keys where page[k] != s.v { apply[k] = s.v }
        let mergedJSON = merged.json
        if merged != pagePractice && !merged.isEmpty { apply[CloudSync.practiceKey] = mergedJSON }
        let pendingPractice = merged.isEmpty ? pagePractice : merged
        let pendingSeen = page.filter { !CloudSync.excluded.contains($0.key) }.mapValues { Optional($0) }
        // Only commit seen / merged practiceApplied immediately when there is nothing to write to the page;
        // otherwise pass() commits them once writePage reports ok == true.
        if apply.isEmpty {
            local.practiceApplied = pendingPractice
            local.seen = pendingSeen
        }
        // the app's own Songs list: when each song was last played, and practice time
        var played = SongLibrary.playedDates
        for (t, when) in local.played where when > (played[t]?.timeIntervalSince1970 ?? 0) { played[t] = Date(timeIntervalSince1970: when) }
        for (t, d) in played { local.played[t] = max(local.played[t] ?? 0, d.timeIntervalSince1970) }
        DispatchQueue.main.async {
            UserDefaults.standard.set(played, forKey: "songPlayed")
            SongLibrary.applyPracticeLog(songs: pendingPractice.songs.mapValues { $0.secs }, days: pendingPractice.days)
        }
        local.save()
        return (apply, pendingSeen, pendingPractice, wiped)
    }

    private func writeOwnState(root: URL) {
        let s = DeviceState(device: thisDevice, keys: local.keys, deleted: local.deleted, practice: local.practiceMine, played: local.played)
        guard let data = try? JSONEncoder().encode(s), data != local.lastWritten else { return }
        let dst = root.appendingPathComponent("State").appendingPathComponent(myFileName)
        var err: NSError?
        NSFileCoordinator().coordinate(writingItemAt: dst, options: .forReplacing, error: &err) { url in
            do { try data.write(to: url, options: .atomic); local.lastWritten = data } catch { print("iCloud state write failed:", error) }
        }
        local.save()
    }
}

// MARK: data

private struct CloudItem {
    var url: URL
    var folder: String
    var size: Int64
    var date: Date
    var downloaded: Bool
    var uploaded: Bool
}

struct Stamped: Codable, Equatable {
    var v: String?
    var t: Double
}

/// One device's file in iCloud.
private struct DeviceState: Codable {
    var device: String
    var keys: [String: Stamped]
    var deleted: [String: Double]
    var practice: PracticeLog
    var played: [String: Double]
}

/// The player's practice log (docs/player/practice.js): seconds per day, and per song (with the days it was played).
struct PracticeLog: Codable, Equatable {
    struct SongTime: Codable, Equatable { var secs: Double; var days: [String] }
    var days: [String: Double] = [:]
    var songs: [String: SongTime] = [:]

    init() {}
    init(json: String?) {
        guard let data = json?.data(using: .utf8), let o = try? JSONDecoder().decode(PracticeLog.self, from: data) else { return }
        self = o
    }
    var isEmpty: Bool { days.isEmpty && songs.isEmpty }
    var json: String { (try? String(data: JSONEncoder().encode(self), encoding: .utf8)) ?? "{\"days\":{},\"songs\":{}}" }

    mutating func add(_ o: PracticeLog) {
        for (d, s) in o.days { days[d, default: 0] += s }
        for (t, s) in o.songs {
            var mine = songs[t] ?? SongTime(secs: 0, days: [])
            mine.secs += s.secs
            mine.days = Array(Set(mine.days).union(s.days).sorted().suffix(60))
            songs[t] = mine
        }
    }
    /// What `self` has beyond `o` (never negative).
    func minus(_ o: PracticeLog) -> PracticeLog {
        var out = PracticeLog()
        for (d, s) in days where s - (o.days[d] ?? 0) > 0.5 { out.days[d] = s - (o.days[d] ?? 0) }
        for (t, s) in songs {
            let extra = s.secs - (o.songs[t]?.secs ?? 0)
            let newDays = Set(s.days).subtracting(o.songs[t]?.days ?? [])
            if extra > 0.5 || !newDays.isEmpty { out.songs[t] = SongTime(secs: max(0, extra), days: newDays.sorted()) }
        }
        return out
    }
}

/// What this device remembers between launches (Application Support/Sync/local.json).
private struct LocalState: Codable {
    var deviceID = String(UUID().uuidString.prefix(8))
    /// The merged view: every key's newest value and when it was set.
    var keys: [String: Stamped] = [:]
    /// The page's localStorage as last read (and then written to): a key that differs from this was changed by the page.
    var seen: [String: String?] = [:]
    var deleted: [String: Double] = [:]
    var played: [String: Double] = [:]
    var practiceMine = PracticeLog()
    var practiceApplied: PracticeLog?
    var firstApplied = false
    var lastWritten: Data?

    static var url: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Sync")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("local.json")
    }
    static func load() -> LocalState {
        guard let data = try? Data(contentsOf: url), let s = try? JSONDecoder().decode(LocalState.self, from: data) else { return LocalState() }
        return s
    }
    func save() { if let data = try? JSONEncoder().encode(self) { try? data.write(to: Self.url, options: .atomic) } }
}
