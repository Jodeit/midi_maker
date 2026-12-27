import BackgroundTasks
import SwiftUI
import UIKit
import UserNotifications

/// A song being made, on this iPad or on the Mac. Saved to disk, so it carries on after the app is closed.
struct SongJob: Identifiable, Codable, Equatable {
    enum Kind: String, Codable { case mac, device }
    enum State: String, Codable { case queued, running, done, failed }

    var id = UUID()
    var kind: Kind
    /// The name it will be saved under ("Song - Artist", or the file's name).
    var title: String
    var state: State = .queued
    var stage = "Waiting to start"
    /// 0...1 when known (songs made on this iPad), nil while the Mac works on it.
    var progress: Double?
    var error: String?
    var added = Date()
    /// The finished song's MIDI file name, in the app's Documents folder.
    var songFile: String?
    /// Timings for songs made on this iPad.
    var report: String?

    // made on the Mac
    var link: String?
    var trim = true
    var nameFromMac = false
    var macID: String?
    var backend = ""
    var key = ""
    var hasTab = false
    /// The song keeps `title` rather than the YouTube video's name (e.g. a song picked from a Spotify link).
    var keepName: Bool?

    // made on this iPad
    var fast = false
    /// Set when only the notes of a saved song are written again (`songFile`), and by which note-writer.
    var rewrite: NoteStyle?
    /// Starts so far. A song whose run was cut short (the app closed or was stopped by iOS) starts again from
    /// where it got to, but only a few times, so a song that keeps crashing the app doesn't loop forever.
    var attempts = 0

    var isActive: Bool { state == .queued || state == .running }
    var song: Song? { songFile.map { Song(midiURL: SongLibrary.url(for: $0)) } }
}

/// Makes songs in the background: you can keep practising, browse tabs, or start more while they're made.
///
/// Songs made on the Mac: the Mac keeps working whatever the iPad does. A background download of the job's
/// /wait stream (MacTransfer) wakes the app when the Mac is done, even if the app is closed or the iPad is
/// locked; the app then fetches the song and posts a notification. While the app is open it also asks the Mac
/// how far it is every few seconds, for the progress line.
///
/// Songs made on this iPad: one at a time. iPadOS gives an app that leaves the screen about 30 seconds, and no
/// GPU, so a song that can't finish then is paused and carries on from its last finished stage when you come
/// back. On iPadOS 26 and later the app asks for continued processing, which keeps it going (with a progress
/// bar from the system) while you use other apps.
@MainActor
final class JobCenter: ObservableObject {
    static let shared = JobCenter()

    @Published private(set) var jobs: [SongJob] = []
    /// The song that just got made (or failed), for the banner in the player.
    @Published var justFinished: SongJob?
    /// A song to open in the player (tapped in a notification or the banner).
    @Published var openRequest: Song?
    /// Set when a song was just started from a tab: Songs closes the tab browser so it shows under Making now.
    @Published var showSongsRequest: UUID?
    /// The song that was just started: Songs jumps back to the top, where it shows first with its progress bar.
    @Published var scrollToJob: UUID?

    var active: [SongJob] { jobs.filter(\.isActive) }

    private(set) var isForeground = true
    private var deviceTask: Task<Void, Never>?
    private var deviceJob: UUID?
    /// Set when the app left the screen while the current iPad job ran: if it then fails, it's paused, not failed.
    private var leftScreenDuringRun = false
    private var pollers: [UUID: Task<Void, Never>] = [:]
    private var finishing: Set<UUID> = []
    private var submitting: Set<UUID> = []
    private var continuedTitle = ""
    private var bgTask: UIBackgroundTaskIdentifier = .invalid
    private var continued: AnyObject?  // BGContinuedProcessingTask on iPadOS 26+

    static let continuedPrefix = "io.github.jodeit.midimaker.practice.make"

    static var root: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Jobs")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }
    static func folder(_ id: UUID) -> URL {
        let dir = root.appendingPathComponent(id.uuidString)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }
    private static var listURL: URL { root.appendingPathComponent("jobs.json") }

    private init() {
        if let d = try? Data(contentsOf: Self.listURL), let saved = try? JSONDecoder().decode([SongJob].self, from: d) {
            // finished ones were shown already; a run that was cut short starts again
            jobs = saved.filter { $0.state != .done }.map { j in
                var j = j
                if j.kind == .device && j.state == .running { j.state = .queued; j.stage = "Carrying on where it stopped" }
                return j
            }
        }
        isForeground = UIApplication.shared.applicationState != .background
        _ = MacTransfer.shared.session  // reconnect to downloads that ran while the app was closed
    }

    // MARK: starting

    /// `file`: an audio file the app may move (a copy in its temporary folder).
    func makeOnDevice(file: URL, fast: Bool) {
        var job = SongJob(kind: .device, title: SongLibrary.safeName(file.deletingPathExtension().lastPathComponent))
        job.fast = fast
        let dst = Self.folder(job.id).appendingPathComponent("input." + (file.pathExtension.isEmpty ? "audio" : file.pathExtension))
        do { try FileManager.default.moveItem(at: file, to: dst) } catch { try? FileManager.default.copyItem(at: file, to: dst) }
        jobs.append(job)
        scrollToJob = job.id
        save()
        askToNotify()
        runNextDevice()
    }

    /// A YouTube video, got and made on this iPad (YouTubeDirect gets the audio first, then the usual steps).
    /// With a `tab` (Use this tab) the song keeps `title` and gets the tab attached when it's done.
    func makeOnDevice(youtube link: String, fast: Bool, title: String? = nil, tab: String? = nil, keepName: Bool = false) {
        var job = SongJob(kind: .device, title: title ?? "YouTube song")
        job.fast = fast
        job.link = link
        if keepName { job.keepName = true }
        if let tab {
            try? FileManager.default.createDirectory(at: Self.folder(job.id), withIntermediateDirectories: true)
            try? tab.write(to: Self.folder(job.id).appendingPathComponent("tab.json"), atomically: true, encoding: .utf8)
            job.hasTab = true
        }
        job.stage = "Waiting to start"
        jobs.append(job)
        scrollToJob = job.id
        save()
        askToNotify()
        runNextDevice()
    }

    /// Writes a saved song's notes down again from its parts.
    func rewriteNotes(of song: Song, style: NoteStyle) {
        guard !jobs.contains(where: { $0.isActive && $0.rewrite != nil && $0.songFile == song.name }) else { return }
        var job = SongJob(kind: .device, title: song.title)
        job.rewrite = style
        job.songFile = song.name
        jobs.append(job)
        scrollToJob = job.id
        save()
        askToNotify()
        runNextDevice()
    }

    /// `tab`: an Ultimate Guitar tab's page data, saved with the song when it's done.
    func makeOnMac(link: String, title: String, trim: Bool = true, nameFromMac: Bool = false, tab: String? = nil,
                   backend: String, key: String) {
        var job = SongJob(kind: .mac, title: title)
        job.link = link; job.trim = trim; job.nameFromMac = nameFromMac
        job.backend = backend; job.key = key
        job.state = .running; job.stage = "Sending it to your Mac"
        if let tab {
            try? tab.write(to: Self.folder(job.id).appendingPathComponent("tab.json"), atomically: true, encoding: .utf8)
            job.hasTab = true
        }
        jobs.append(job)
        scrollToJob = job.id
        save()
        askToNotify()
        let id = job.id
        submitting.insert(id)
        Task {
            do {
                let macID = try await MacBackend.submit(link: link, trim: trim, backend: backend, key: key)
                update(id) { $0.macID = macID; $0.stage = "Your Mac got it" }
                save()
                submitting.remove(id)
                if let j = self.job(id) { MacTransfer.shared.wait(for: j) }
                poll(id)
            } catch {
                submitting.remove(id)
                fail(id, error.localizedDescription)
            }
        }
    }

    func job(_ id: UUID) -> SongJob? { jobs.first { $0.id == id } }

    func cancel(_ id: UUID) {
        guard let j = job(id) else { return }
        let runningOnDevice = (j.kind == .device && deviceJob == id)
        if runningOnDevice { deviceTask?.cancel() }
        if j.kind == .mac, let macID = j.macID, j.isActive {
            MacTransfer.shared.cancel(jobID: id)
            Task { await MacBackend.cancel(macID, backend: j.backend, key: j.key) }
        }
        pollers[id]?.cancel(); pollers[id] = nil
        runStart.removeValue(forKey: id)
        jobs.removeAll { $0.id == id }
        if !runningOnDevice {
            try? FileManager.default.removeItem(at: Self.root.appendingPathComponent(id.uuidString))
        }
        save()
    }

    func retry(_ id: UUID) {
        guard let j = job(id), j.state == .failed else { return }
        if j.kind == .device {
            update(id) { $0.state = .queued; $0.error = nil; $0.attempts = 0; $0.stage = "Waiting to start" }
            save(); runNextDevice()
        } else {
            let tab = try? String(contentsOf: Self.folder(id).appendingPathComponent("tab.json"), encoding: .utf8)
            remove(id)
            makeOnMac(link: j.link ?? "", title: j.title, trim: j.trim, nameFromMac: j.nameFromMac, tab: tab, backend: j.backend, key: j.key)
        }
    }

    /// Takes a failed or finished job off the list.
    func remove(_ id: UUID) {
        jobs.removeAll { $0.id == id }
        runStart.removeValue(forKey: id)
        try? FileManager.default.removeItem(at: Self.root.appendingPathComponent(id.uuidString))
        save()
    }

    // MARK: app on and off the screen

    /// onScreen: the app came back (active), or went to the background.
    func sceneChanged(onScreen: Bool) {
        if onScreen {
            isForeground = true
            endBackgroundTime()
            resume()
        } else if isForeground {
            isForeground = false
            if deviceJob != nil { leftScreenDuringRun = true }
            for (_, p) in pollers { p.cancel() }
            pollers = [:]
            if !active.isEmpty { askForBackgroundTime() }
        }
    }

    /// Picks up everything that was going on: Mac jobs are asked about again, iPad jobs carry on.
    func resume() {
        for j in jobs where j.kind == .mac && j.isActive && !submitting.contains(j.id) {
            if j.macID == nil {
                fail(j.id, "The song didn't reach your Mac before the app closed. Tap Try again.")
                continue
            }
            MacTransfer.shared.ensureWaiting(for: j)
            if isForeground { poll(j.id) }
        }
        runNextDevice()
    }

    private func askForBackgroundTime() {
        guard bgTask == .invalid else { return }
        bgTask = UIApplication.shared.beginBackgroundTask(withName: "Make songs") { [weak self] in
            Task { @MainActor in self?.endBackgroundTime() }
        }
    }
    private func endBackgroundTime() {
        guard bgTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(bgTask)
        bgTask = .invalid
    }

    // MARK: Mac jobs

    /// While the app is on screen: ask the Mac how far it is, every few seconds.
    private func poll(_ id: UUID) {
        guard pollers[id] == nil, isForeground else { return }
        pollers[id] = Task { [weak self] in
            var misses = 0
            while !Task.isCancelled {
                guard let self, let j = self.job(id), j.isActive, let macID = j.macID else { break }
                switch await MacBackend.status(macID, backend: j.backend, key: j.key) {
                case .success(let st):
                    misses = 0
                    if st.status == "done" { self.pollers[id] = nil; self.finishMac(id, name: st.name); return }
                    if st.status == "error" { self.pollers[id] = nil; self.fail(id, st.error ?? "The conversion failed."); return }
                    self.update(id) { $0.stage = st.step }
                case .failure(let e):
                    if (e as? MacBackend.Failure)?.unknownJob == true {
                        self.pollers[id] = nil
                        self.fail(id, "Your Mac doesn't have this song any more (it may have restarted). Tap Try again."); return
                    }
                    misses += 1
                    if misses >= 2 { self.update(id) { $0.stage = "Can't reach your Mac, still trying. Is it on and awake?" } }
                }
                try? await Task.sleep(nanoseconds: 3_000_000_000)
            }
            self?.pollers[id] = nil
        }
    }

    /// Called from the background download when the Mac says how the job ended.
    func macEnded(_ id: UUID, status: String, error: String?, name: String?) {
        guard job(id)?.isActive == true else { return }
        if status == "done" { finishMac(id, name: name) }
        else if status == "error" { fail(id, error ?? "The conversion failed.") }
    }

    private func finishMac(_ id: UUID, name: String?) {
        guard var j = job(id), j.isActive, let macID = j.macID, !finishing.contains(id) else { return }
        finishing.insert(id)
        askForBackgroundTime()  // fetching takes a few seconds; the app may have been woken in the background for it
        if j.nameFromMac, let n = name, !n.trimmingCharacters(in: .whitespaces).isEmpty { j.title = SongLibrary.safeName(n) }
        let title = j.title
        update(id) { $0.title = title; $0.stage = "Fetching the song from your Mac" }
        Task {
            let song = Song(midiURL: SongLibrary.url(for: title + ".mid"))
            let r = await MacBackend.fetch(macID, into: song, backend: j.backend, key: j.key) { s in
                Task { @MainActor in self.update(id) { $0.stage = s } }
            }
            finishing.remove(id)
            switch r {
            case .success(let s):
                if j.hasTab, let data = try? String(contentsOf: Self.folder(id).appendingPathComponent("tab.json"), encoding: .utf8) {
                    SongLibrary.saveTab(data, for: s)
                }
                done(id, song: s, report: nil)
            case .failure(let e):
                // the Mac still has it: try again when the app is next on screen
                update(id) { $0.stage = "Couldn't fetch it yet (\(e.localizedDescription)). Trying again…" }
                if isForeground {
                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                    poll(id)
                }
            }
            if active.isEmpty && !isForeground { endBackgroundTime() }
        }
    }

    // MARK: iPad jobs

    private func runNextDevice() {
        guard deviceTask == nil else { return }
        // without continued processing, an iPad job only starts while the app is on screen
        guard isForeground || continued != nil else { return }
        guard let j = jobs.first(where: { $0.kind == .device && $0.state == .queued }) else { return }
        if j.attempts >= 3 {
            fail(j.id, "The app closed while making this song \(j.attempts) times, so it stopped. Tap Try again.")
            runNextDevice(); return
        }
        let id = j.id
        deviceJob = id
        leftScreenDuringRun = !isForeground
        update(id) { $0.state = .running; $0.attempts += 1; $0.progress = 0; $0.stage = "Starting" }
        save()
        UIApplication.shared.isIdleTimerDisabled = true  // don't let the screen lock while it works
        startContinuedProcessing(title: j.title)
        let dir = Self.folder(id), fast = j.fast, link = j.link, jobTitle = j.title, keepTitle = j.hasTab || j.keepName == true
        let rewrite = j.rewrite, saved = j.song
        deviceTask = Task.detached(priority: .userInitiated) {
            var title = jobTitle
            var last = CFAbsoluteTimeGetCurrent()
            if let rewrite, let saved {
                let r = await Pipeline.rewrite(saved, style: rewrite, workDir: dir) { s, p in
                    let now = CFAbsoluteTimeGetCurrent()
                    if p > 0 && p < 1 && now - last < 0.25 { return }
                    last = now
                    Task { @MainActor in JobCenter.shared.deviceProgress(id, stage: s, progress: p) }
                }
                await MainActor.run { JobCenter.shared.deviceEnded(id, r) }
                return
            }
            // a YouTube song made on this iPad: get its audio first (once; a resumed run already has it)
            let hasInput = ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).contains { $0.hasPrefix("input.") }
            if let link, !hasInput {
                do {
                    Task { @MainActor in JobCenter.shared.deviceProgress(id, stage: "Getting the song from YouTube", progress: 0) }
                    let file = try await YouTubeDirect.download(link: link, to: dir) { p in
                        let now = CFAbsoluteTimeGetCurrent()
                        if p < 1 && now - last < 0.25 { return }
                        last = now
                        Task { @MainActor in JobCenter.shared.deviceProgress(id, stage: "Getting the song from YouTube", progress: p) }
                    }
                    if !keepTitle { title = file.deletingPathExtension().lastPathComponent }  // a tab's (or Spotify) song keeps its name
                    try FileManager.default.moveItem(at: file, to: dir.appendingPathComponent("input.m4a"))
                    let named = title
                    await MainActor.run { JobCenter.shared.update(id) { $0.title = named }; JobCenter.shared.save() }
                } catch {
                    await MainActor.run { JobCenter.shared.deviceEnded(id, .failure(error)) }
                    return
                }
            }
            let r = await Pipeline.run(workDir: dir, title: title, fast: fast) { s, p in
                // at most a few updates a second
                let now = CFAbsoluteTimeGetCurrent()
                if p > 0 && p < 1 && now - last < 0.25 { return }
                last = now
                Task { @MainActor in JobCenter.shared.deviceProgress(id, stage: s, progress: p) }
            }
            await MainActor.run { JobCenter.shared.deviceEnded(id, r) }
        }
    }

    /// One bar for the whole song (it used to start over at each step, so 100% wasn't the end): splitting into
    /// parts is about two thirds of the work, writing down the notes the rest. Plus a rough time left.
    /// Demucs and Transkun now run side by side: Pipeline.Steps reports their shared progress as it is.
    static func overall(_ stage: String, _ p: Double) -> Double? {
        if stage.hasPrefix("Getting the song") { return nil }
        if isCombined(stage) { return p }
        if stage.hasPrefix("Writing") { return 0.65 + 0.33 * p }
        if stage.hasPrefix("Splitting hands") || stage.hasPrefix("Saving") { return 0.98 + 0.02 * p }
        if stage.hasPrefix("Splitting") { return 0.65 * p }
        return 0
    }
    static func isCombined(_ stage: String) -> Bool {
        stage.hasPrefix("Splitting the song into parts and") || stage.hasPrefix("Finishing") || stage.hasPrefix("Writing the notes again")
    }
    private var runStart: [UUID: (t: CFAbsoluteTime, p: Double)] = [:]
    private func deviceProgress(_ id: UUID, stage: String, progress: Double) {
        guard let all = Self.overall(stage, progress) else {
            update(id) { $0.stage = stage; $0.progress = progress }
            continuedProgress(stage: stage, progress: progress)
            return
        }
        let now = CFAbsoluteTimeGetCurrent()
        // time left from the pace since this run started (a resumed run starts part way)
        if runStart[id] == nil || all < runStart[id]!.p { runStart[id] = (now, all) }
        let s0 = runStart[id]!, done = all - s0.p, spent = now - s0.t
        var label = Self.isCombined(stage) ? stage
            : (stage.hasPrefix("Writing") || stage.hasPrefix("Splitting hands") ? "Step 2 of 2: " : "Step 1 of 2: ") + stage
        if done > 0.03 && spent > 10 && all < 0.99 {
            let left = spent / done * (1 - all)
            label += left < 90 ? " · about \(max(10, Int(left / 10) * 10)) s left" : " · about \(Int((left / 60).rounded())) min left"
        }
        update(id) { $0.stage = label; $0.progress = all }
        continuedProgress(stage: stage, progress: progress)
    }

    private func deviceEnded(_ id: UUID, _ r: Result<Pipeline.Output, Error>) {
        deviceTask = nil; deviceJob = nil
        runStart.removeValue(forKey: id)
        UIApplication.shared.isIdleTimerDisabled = false
        let cut = leftScreenDuringRun
        leftScreenDuringRun = false
        switch r {
        case .success(let out):
            endContinuedProcessing(success: true)
            if job(id) == nil {
                // cancelled right as it finished: clean up its work directory now
                try? FileManager.default.removeItem(at: Self.root.appendingPathComponent(id.uuidString))
            } else {
                if job(id)?.hasTab == true, let data = try? String(contentsOf: Self.folder(id).appendingPathComponent("tab.json"), encoding: .utf8) {
                    SongLibrary.saveTab(data, for: out.song)
                }
                SongLibrary.saveCaptions(from: Self.folder(id).appendingPathComponent(YouTubeDirect.captionsFile), for: out.song)
                done(id, song: out.song, report: out.report)
            }
        case .failure(let e):
            if job(id) == nil {
                // user cancelled and removed this job: now safe to delete its work directory
                try? FileManager.default.removeItem(at: Self.root.appendingPathComponent(id.uuidString))
                endContinuedProcessing(success: false)
            } else if cut {
                // most likely iPadOS took the GPU (or continued-processing time) away when the app left the screen
                update(id) { $0.state = .queued; $0.attempts = max(0, $0.attempts - 1); $0.stage = "Paused while the app was closed. Carries on when you come back." }
                save()
                endContinuedProcessing(success: false)
            } else if e is CancellationError {
                endContinuedProcessing(success: false)
            } else {
                endContinuedProcessing(success: false)
                fail(id, e.localizedDescription)
            }
        }
        if active.isEmpty && !isForeground { endBackgroundTime() }
        runNextDevice()
    }

    // MARK: continued processing (iPadOS 26+)

    /// Asks iOS to keep this song going if the app leaves the screen. Each request gets its own identifier, and its
    /// handler is registered right here, for exactly that identifier: one handler for the wildcard ("make.*", as in
    /// Info.plist) isn't matched to the requests, and submitting one without a handler is an Objective-C exception
    /// that `try?` can't catch, so the app closed as soon as a song was started (iPhone on iOS 27.3, Dec 25).
    private func startContinuedProcessing(title: String) {
        guard isForeground else { return }
        if #available(iOS 26.0, *) {
            let identifier = Self.continuedPrefix + "." + UUID().uuidString  // never reused: registering one twice also crashes
            let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
                guard let task = task as? BGContinuedProcessingTask else { task.setTaskCompleted(success: false); return }
                Task { @MainActor in JobCenter.shared.gotContinued(task) }
            }
            guard registered else { return }  // no handler, so don't submit: the 30 s window it is
            let r = BGContinuedProcessingTaskRequest(identifier: identifier, title: "Making \(title)", subtitle: "Starting")
            r.strategy = .fail
            continuedTitle = "Making \(title)"
            try? BGTaskScheduler.shared.submit(r)  // not allowed (older build, no permission): the 30 s window it is
        }
    }

    @available(iOS 26.0, *)
    private func gotContinued(_ task: BGContinuedProcessingTask) {
        guard deviceJob != nil else { task.setTaskCompleted(success: true); return }
        continued = task
        task.progress.totalUnitCount = 1000
        task.expirationHandler = { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                self.leftScreenDuringRun = true
                self.deviceTask?.cancel()
                self.endContinuedProcessing(success: false)
            }
        }
    }

    private func continuedProgress(stage: String, progress: Double) {
        if #available(iOS 26.0, *), let t = continued as? BGContinuedProcessingTask {
            let overall = Self.overall(stage, progress) ?? progress
            t.progress.completedUnitCount = Int64(overall * 1000)
            t.updateTitle(continuedTitle, subtitle: stage)
        }
    }

    private func endContinuedProcessing(success: Bool) {
        let task = continued
        continued = nil
        if #available(iOS 26.0, *), let t = task as? BGContinuedProcessingTask {
            t.setTaskCompleted(success: success)
        }
    }

    // MARK: endings

    private func done(_ id: UUID, song: Song, report: String?) {
        guard var j = job(id) else { return }
        j.state = .done; j.stage = "Ready"; j.progress = 1; j.songFile = song.name; j.report = report
        jobs.removeAll { $0.id == id }
        runStart.removeValue(forKey: id)
        try? FileManager.default.removeItem(at: Self.root.appendingPathComponent(id.uuidString))
        save()
        CloudSync.shared.clearDeleted(song.title)
        CloudSync.shared.kick()
        if let report { UserDefaults.standard.set(report, forKey: "lastReport") }
        justFinished = j
        notify(title: "\(song.title) is ready", body: "Tap to practise it.", song: song)
    }

    private func fail(_ id: UUID, _ message: String) {
        guard job(id) != nil else { return }
        runStart.removeValue(forKey: id)
        update(id) { $0.state = .failed; $0.error = message; $0.stage = "" }
        save()
        if let j = job(id) {
            justFinished = j
            notify(title: "Couldn't make \(j.title)", body: message, song: nil)
        }
    }

    private func update(_ id: UUID, _ change: (inout SongJob) -> Void) {
        guard let i = jobs.firstIndex(where: { $0.id == id }) else { return }
        change(&jobs[i])
    }

    func save() {
        if let d = try? JSONEncoder().encode(jobs) { try? d.write(to: Self.listURL, options: .atomic) }
    }

    // MARK: notifications

    private func askToNotify() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    /// Only when the app isn't on screen: then the banner in the player says it.
    private func notify(title: String, body: String, song: Song?) {
        guard !isForeground else { return }
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.sound = .default
        if let song { c.userInfo = ["song": song.name] }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil))
    }
}

/// The Mac jobs' /wait downloads, in a background URL session: they keep going while the app is closed, and
/// iOS wakes the app when one ends.
final class MacTransfer: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    static let shared = MacTransfer()
    static let sessionID = "io.github.jodeit.midimaker.practice.mac-jobs"
    /// From the app delegate: call when the session's events have all been delivered.
    var eventsDone: (() -> Void)?

    lazy var session: URLSession = {
        let c = URLSessionConfiguration.background(withIdentifier: Self.sessionID)
        c.isDiscretionary = false
        c.sessionSendsLaunchEvents = true
        c.timeoutIntervalForRequest = 120         // the Mac sends a byte every 5 s while it works
        c.timeoutIntervalForResource = 3 * 3600
        return URLSession(configuration: c, delegate: self, delegateQueue: nil)
    }()

    func wait(for job: SongJob) {
        guard let macID = job.macID else { return }
        let base = job.backend.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: base + "/api/jobs/\(macID)/wait") else { return }
        var r = URLRequest(url: url)
        r.setValue(job.key, forHTTPHeaderField: "X-Key")
        let t = session.downloadTask(with: r)
        t.taskDescription = job.id.uuidString
        t.resume()
    }

    /// Starts a /wait download for the job unless one is already going.
    func ensureWaiting(for job: SongJob) {
        session.getAllTasks { tasks in
            if tasks.contains(where: { $0.taskDescription == job.id.uuidString && $0.state == .running }) { return }
            self.wait(for: job)
        }
    }

    func cancel(jobID: UUID) {
        session.getAllTasks { tasks in
            for t in tasks where t.taskDescription == jobID.uuidString { t.cancel() }
        }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let s = downloadTask.taskDescription, let id = UUID(uuidString: s),
              (downloadTask.response as? HTTPURLResponse)?.statusCode == 200,
              let text = try? String(contentsOf: location, encoding: .utf8),
              let line = text.split(separator: "\n").last(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }),
              let j = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any],
              let status = j["status"] as? String else { return }
        Task { @MainActor in
            if status == "waiting" {
                // the Mac gave up holding the line (2 h): ask again
                if let job = JobCenter.shared.job(id), job.isActive { self.wait(for: job) }
            } else {
                JobCenter.shared.macEnded(id, status: status, error: j["error"] as? String, name: j["name"] as? String)
            }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        // dropped (Mac asleep, Wi-Fi off): the app asks again when it's next on screen (JobCenter.resume)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async {
            // give macEnded a moment to start fetching (it holds its own background time)
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                self.eventsDone?()
                self.eventsDone = nil
            }
        }
    }
}

/// Wakes from background downloads and taps on "song is ready" notifications.
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Task { @MainActor in
            JobCenter.shared.resume()
        }
        return true
    }

    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        guard identifier == MacTransfer.sessionID else { completionHandler(); return }
        MacTransfer.shared.eventsDone = completionHandler
        _ = MacTransfer.shared.session
        Task { @MainActor in _ = JobCenter.shared }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        if let name = response.notification.request.content.userInfo["song"] as? String {
            Task { @MainActor in JobCenter.shared.openRequest = Song(midiURL: SongLibrary.url(for: name)) }
        }
        completionHandler()
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([])  // on screen, the player's banner says it
    }
}

/// The player's strip for songs being made: a small pill while they're made, then "ready" with a Play button.
struct JobsPill: View {
    @ObservedObject var center = JobCenter.shared
    var onOpenSongs: () -> Void
    var onPlay: (Song) -> Void
    private let teal = Color(red: 0.18, green: 0.90, blue: 0.77)
    private let coral = Color(red: 1.0, green: 0.48, blue: 0.35)
    private let navy = Color(red: 0.043, green: 0.063, blue: 0.125)

    var body: some View {
        VStack(spacing: 6) {
            if let f = center.justFinished {
                HStack(spacing: 10) {
                    Image(systemName: f.state == .done ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                        .foregroundStyle(f.state == .done ? teal : coral)
                    Text(f.state == .done ? "\(f.title) is ready" : "Couldn't make \(f.title)").lineLimit(1)
                    if f.state == .done, let s = f.song {
                        Button("Play") { center.justFinished = nil; onPlay(s) }.buttonStyle(.borderedProminent).controlSize(.small)
                    } else {
                        Button("Details") { center.justFinished = nil; onOpenSongs() }.buttonStyle(.bordered).controlSize(.small)
                    }
                    Button { center.justFinished = nil } label: { Image(systemName: "xmark").font(.footnote.bold()) }
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 14).padding(.vertical, 8)
                .background(navy.opacity(0.92), in: Capsule())
                .overlay(Capsule().stroke(teal.opacity(0.5)))
                .task(id: f.id) {
                    try? await Task.sleep(nanoseconds: 12_000_000_000)
                    if center.justFinished?.id == f.id { center.justFinished = nil }
                }
            }
            let running = center.active
            if let first = running.first(where: { $0.state == .running }) ?? running.first {
                Button(action: onOpenSongs) {
                    HStack(spacing: 8) {
                        if let p = first.progress, first.state == .running {
                            ProgressView(value: p).progressViewStyle(.circular).frame(width: 16, height: 16)
                            Text("Making \(first.title) · \(Int(p * 100))%").lineLimit(1)
                        } else {
                            ProgressView().controlSize(.mini)
                            Text("Making \(first.title)").lineLimit(1)
                        }
                        if running.count > 1 { Text("+\(running.count - 1)").foregroundStyle(teal) }
                    }
                    .font(.footnote)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .background(navy.opacity(0.85), in: Capsule())
                    .overlay(Capsule().stroke(teal.opacity(0.35)))
                }
                .buttonStyle(.plain)
            }
        }
        .foregroundStyle(.white)
        .tint(teal)
        .animation(.easeInOut(duration: 0.2), value: center.justFinished?.id)
        .animation(.easeInOut(duration: 0.2), value: center.active.count)
    }
}

/// The Songs screen's list of songs being made, with progress, Cancel, and Try again.
struct JobsSection: View {
    @ObservedObject var center = JobCenter.shared

    var body: some View {
        if !center.jobs.isEmpty {
            Section {
                // newest first, so the song you just picked is the top row of Songs
                ForEach(center.jobs.reversed()) { j in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Image(systemName: j.kind == .mac ? "desktopcomputer" : "ipad")
                                .foregroundStyle(.secondary)
                            Text(j.title).lineLimit(1)
                            Spacer()
                            if j.state == .failed {
                                Button("Try again") { center.retry(j.id) }.buttonStyle(.borderless)
                                Button { center.remove(j.id) } label: { Image(systemName: "xmark.circle.fill") }
                                    .buttonStyle(.borderless).foregroundStyle(.secondary)
                            } else {
                                Button("Cancel", role: .destructive) { center.cancel(j.id) }.buttonStyle(.borderless)
                            }
                        }
                        if let e = j.error, j.state == .failed {
                            Text(e).font(.footnote).foregroundStyle(Color(red: 1.0, green: 0.48, blue: 0.35))
                        } else {
                            Text(j.stage).font(.footnote).foregroundStyle(.secondary)
                            if j.state == .running {
                                if let p = j.progress { ProgressView(value: p) } else { ProgressView(value: nil as Double?).progressViewStyle(.linear) }
                            }
                        }
                    }
                    .padding(.vertical, 2)
                    .id(j.id)
                }
            } header: { Text("Making now") } footer: {
                Text(MacLink.on
                     ? "Keep practising or start more songs while these are made. Songs from your Mac carry on even if you close the app; you get a notice when one is ready. Songs made on this \(thisDevice) pause if you leave the app and carry on when you come back."
                     : "Keep practising or start more songs while these are made. They pause if you leave the app and carry on when you come back.")
            }
        }
    }
}
