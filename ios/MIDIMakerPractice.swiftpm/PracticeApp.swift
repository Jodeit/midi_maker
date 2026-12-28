import AVFoundation
import SwiftUI

/// Where the player lives. Change it in the app's settings sheet (gear button) to point at
/// your Mac (http://<mac>.local:8000/player.html) or a fork's GitHub Pages site.
let defaultPlayerURL = "https://jodeit.github.io/midi_maker/player.html"

@main
struct PracticeApp: App {
    // background downloads from the Mac, and taps on "song is ready" notifications
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    init() {
        AudioWake.activateSession()
        AudioWake.watch()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .tint(Color(red: 0.18, green: 0.90, blue: 0.77)) // teal from the app icon
        }
    }
}

struct ContentView: View {
    @AppStorage("playerURL") private var playerURL = defaultPlayerURL
    @State private var showSettings = false
    @State private var showBluetooth = false
    @State private var showSpike = false
    @State private var showMake = false
    /// The header's Songs button (window coordinates), so the drawer's close button sits over it. nil = the title.
    @State private var songsAnchor: CGRect?
    @State private var song: (id: UUID, song: Song, autoResume: Bool)?
    @State private var restoredLastSong = false
    @State private var ugTab: (id: UUID, data: String)?
    @State private var findTabURL: URL?
    @State private var reloadToken = UUID()
    @State private var pageHasUI = true
    @State private var loadError: String?
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.verticalSizeClass) private var vSize
    @ObservedObject private var center = JobCenter.shared

    var body: some View {
        PlayerWebView(url: URL(string: playerURL) ?? URL(string: defaultPlayerURL)!,
                      reloadToken: reloadToken,
                      song: song,
                      ugTab: ugTab,
                      onBluetoothRequest: { showBluetooth = true },
                      onMakeMIDI: { songsAnchor = nil; showMake = true },
                      onSongsButton: { songsAnchor = $0; showMake = true },
                      onSettings: { showSettings = true },
                      onAppAction: { action in
                          if action == "reload" { reloadToken = UUID() }
                          #if DEBUG
                          if action == "spike" { showSpike = true }
                          #endif
                      },
                      onPageUI: { pageHasUI = $0 },
                      onLoadFailed: { loadError = $0 },
                      onFindTab: { title in
                          var comps = URLComponents(string: "https://www.ultimate-guitar.com/search.php")!
                          comps.queryItems = [URLQueryItem(name: "search_type", value: "title"),
                                              URLQueryItem(name: "value", value: title)]
                          findTabURL = comps.url ?? ugHome
                      })
            // Songs: tap the song title (top left). Settings: the gear (top right). The keyboard stays clear.
            .ignoresSafeArea(edges: .bottom)
            .overlay(alignment: .topTrailing) {
                // only for an older player page without those buttons, so you can always get to Songs and Settings
                if !pageHasUI {
                    HStack {
                        Button { showMake = true } label: { Label("Songs", systemImage: "music.note.list") }
                        Button { showSettings = true } label: { Image(systemName: "gearshape.fill") }
                    }
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(.ultraThinMaterial, in: Capsule())
                    .padding(8)
                }
            }
            // no internet (or the player site is down): say so, with a way to try again, instead of a blank screen
            .overlay {
                if let loadError {
                    PlayerUnavailable(reason: loadError, onRetry: { self.loadError = nil; reloadToken = UUID() },
                                      onSongs: { showMake = true })
                }
            }
            // songs being made: a small pill under the player's toolbar, then "ready" with Play
            .overlay(alignment: .top) {
                VStack(spacing: 6) {
                    JobsPill(onOpenSongs: { showMake = true }, onPlay: { s in song = (UUID(), s, false) })
                    FreePlayPill()
                }
                .padding(.top, vSize == .compact ? 100 : 62) // under the slimmer header of a phone on its side
            }
            .onAppear {
                #if DEBUG
                Bench.startIfAsked()  // a speed test started from the Mac (Bench.swift)
                #endif
                DemoCatalog.seedIfNeeded()
                if !restoredLastSong {
                    restoredLastSong = true
                    if song == nil, let last = SongLibrary.lastOpenedSong() {
                        song = (UUID(), last, true)
                    }
                }
                CloudSync.shared.start() // songs, edits and progress on all your iPads and iPhones
                _ = NativePiano.shared   // Free play left on last time: the piano is back on
                // screenshots from the Mac (simulator): launch with -KEYS_SHOW_SONGS to open the Songs sheet
                if ProcessInfo.processInfo.arguments.contains("-KEYS_SHOW_SONGS") { showMake = true }
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { center.sceneChanged(onScreen: true); CloudSync.shared.kick(); AudioWake.wake() }
                else if phase == .background { center.sceneChanged(onScreen: false) }
                if phase != .active { CloudSync.shared.flush() } // what you just practised, before iOS suspends the app
            }
            // a song just finished making (the model work can leave the sound interrupted): turn it back on
            .onChange(of: center.justFinished?.id) { _, id in if id != nil { AudioWake.wake() } }
            // a song was just started from a tab (its sheet closed the drawer): open Songs, where it shows at the top
            .onChange(of: center.showSongsRequest) { _, req in
                guard req != nil, !showMake else { return }
                showSettings = false
                withAnimation(.spring(response: 0.3, dampingFraction: 0.92)) { showMake = true }
            }
            .onChange(of: center.openRequest) { _, req in
                guard let req else { return }
                center.openRequest = nil
                showMake = false; showSettings = false
                song = (UUID(), req, false)
                center.justFinished = nil
            }
            // an audio file opened in the app (the "Undercover Keys YouTube" shortcut, Files, or "Open in"):
            // make the song on this iPad straight away, and show it under Making now
            .onOpenURL { url in openedFile(url) }
            .sheet(isPresented: $showSettings) {
                SettingsView(playerURL: $playerURL,
                             onBluetooth: { showSettings = false; showBluetooth = true },
                             onSpike: { showSettings = false; showSpike = true },
                             onReload: { reloadToken = UUID(); showSettings = false })
            }
            .sheet(isPresented: $showBluetooth) {
                BluetoothMIDIView()
            }
            .sheet(isPresented: Binding(get: { findTabURL != nil }, set: { if !$0 { findTabURL = nil } })) {
                if let url = findTabURL {
                    NavigationStack {
                        UltimateGuitarView(start: url,
                                           onUseTab: { data in ugTab = (UUID(), data); findTabURL = nil },
                                           onOpenSong: { picked in song = (UUID(), picked, false); findTabURL = nil })
                    }
                    .bigSheet()
                }
            }
            // Songs: a drawer from the left (Settings comes from the right) (the title or the Songs button opens it)
            .overlay {
                SideDrawer(isOpen: $showMake, anchor: songsAnchor, title: "Songs", icon: "music.note.list", fromLeft: true) {
                    MakeMIDIView(onOpen: { picked in song = (UUID(), picked, false) },
                                 onUseTab: { data in ugTab = (UUID(), data); showMake = false },
                                 onClose: { withAnimation(.spring(response: 0.3, dampingFraction: 0.92)) { showMake = false } })
                }
            }
            #if DEBUG
            .fullScreenCover(isPresented: $showSpike) {
                DemucsSpikeView()
            }
            #endif
    }
}

extension ContentView {
    @MainActor func openedFile(_ url: URL) {
        guard url.isFileURL else { return }
        let fm = FileManager.default
        let ok = url.startAccessingSecurityScopedResource()
        defer { if ok { url.stopAccessingSecurityScopedResource() } }
        let dir = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let dst = dir.appendingPathComponent(url.lastPathComponent)
        do { try fm.copyItem(at: url, to: dst) } catch { return }
        // iOS puts files it hands over in Documents/Inbox: don't keep a second copy there
        if url.path.contains("/Documents/Inbox/") { try? fm.removeItem(at: url) }
        showSettings = false
        showMake = true
        Task { @MainActor in
            var file = dst
            // the shortcut's file is always song.m4a: its title tag holds "Song - Artist" (ios/ashell/ukget.py)
            if let title = await Self.titleTag(dst) {
                let named = dir.appendingPathComponent(SongLibrary.safeName(title) + "." + dst.pathExtension)
                if (try? FileManager.default.moveItem(at: dst, to: named)) != nil { file = named }
            }
            center.makeOnDevice(file: file, fast: UserDefaults.standard.bool(forKey: "fastModels"))
        }
    }

    static func titleTag(_ url: URL) async -> String? {
        let asset = AVURLAsset(url: url)
        guard let items = try? await asset.load(.commonMetadata),
              let item = AVMetadataItem.metadataItems(from: items, filteredByIdentifier: .commonIdentifierTitle).first,
              let title = try? await item.load(.stringValue)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !title.isEmpty else { return nil }
        return title
    }
}

extension View {
    /// On iPadOS 18 and later, a page-size sheet instead of the small centred form sheet, so Songs shows more at once.
    @ViewBuilder func bigSheet() -> some View {
        if #available(iOS 18.0, *) { presentationSizing(.page) } else { self }
    }
}

/// Shown over the player when its page couldn't load. Songs (and making songs on the iPad) still work.
struct PlayerUnavailable: View {
    let reason: String
    var onRetry: () -> Void
    var onSongs: () -> Void

    var body: some View {
        ZStack {
            Color(red: 0.043, green: 0.063, blue: 0.125).ignoresSafeArea() // navy, like the player
            VStack(spacing: 14) {
                Image(systemName: "wifi.exclamationmark").font(.system(size: 44, weight: .semibold))
                    .foregroundStyle(Color(red: 0.18, green: 0.90, blue: 0.77))
                Text("The player didn't load").font(.title2.weight(.semibold)).foregroundStyle(.white)
                Text("Keys gets its player from the internet when it opens. Check the Wi-Fi, then try again.")
                    .multilineTextAlignment(.center).foregroundStyle(.white.opacity(0.75)).frame(maxWidth: 420)
                Text(reason).font(.footnote).foregroundStyle(.white.opacity(0.45)).multilineTextAlignment(.center)
                HStack(spacing: 12) {
                    Button(action: onRetry) { Label("Try again", systemImage: "arrow.clockwise").padding(.horizontal, 6) }
                        .buttonStyle(.borderedProminent)
                    Button("Songs", action: onSongs).buttonStyle(.bordered)
                }
                .padding(.top, 6)
            }
            .padding(32)
        }
    }
}

struct SettingsView: View {
    @Binding var playerURL: String
    var onBluetooth: () -> Void
    var onSpike: () -> Void
    var onReload: () -> Void
    @State private var draft = ""
    @AppStorage(MacLink.key) private var useMac = false
    @AppStorage("lastReport") private var report = ""

    var body: some View {
        NavigationStack {
            Form {
                Section("MIDI keyboard") {
                    Text("USB keyboards work as soon as they are plugged in. Bluetooth keyboards need pairing once.")
                        .font(.footnote).foregroundStyle(.secondary)
                    Button("Pair a Bluetooth MIDI keyboard", action: onBluetooth)
                }
                Section {
                    LabeledContent("App build", value: appBuild)
                    Button("Reload the player", action: onReload)
                } footer: {
                    Text("Practice settings (Wait for me, Count-in, note speed, Light...) are in the player under the gear.")
                }
                Section {
                    DisclosureGroup("Advanced") {
                        TextField(defaultPlayerURL, text: $draft)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Button("Use this player address") {
                            let trimmed = draft.trimmingCharacters(in: .whitespaces)
                            if let u = URL(string: trimmed), PlayerWebView.isValidPlayerURL(u) {
                                playerURL = trimmed
                            } else {
                                playerURL = defaultPlayerURL
                                draft = defaultPlayerURL
                            }
                            onReload()
                        }
                        Button("Reset player address") { playerURL = defaultPlayerURL; draft = defaultPlayerURL; onReload() }
                        #if DEBUG
                        Button("Test on-device stem split", action: onSpike)
                        #endif
                        Toggle("Use my Mac to make songs", isOn: $useMac)
                        Text("Off: everything is made on this \(thisDevice). On: brings back YouTube via Mac, Make it on My Mac and the Mac's lyric timing (the Mac server has to be running).")
                            .font(.footnote).foregroundStyle(.secondary)
                        if !report.isEmpty {
                            DisclosureGroup("Last song timings") {
                                Text(report).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                                Button("Copy details") { UIPasteboard.general.string = report }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Settings")
            .onAppear { draft = playerURL }
        }
    }
}

/// Keys is iPad-only for now (Dec 2026): the Mac server options are hidden unless "Use my Mac to make songs" is on
/// under Settings > Advanced. The Mac code is all still here; this one switch brings it back.
enum MacLink {
    static let key = "useMac"
    static var on: Bool { UserDefaults.standard.bool(forKey: key) }
}

/// Keeps the app's sound on. The audio session can end up inactive or interrupted (making a song on the iPad, a
/// YouTube preview closing, another app taking the sound), and the player page's Web Audio then stays silent until
/// it is resumed. `wake()` turns the session back on and asks the page to resume its audio (window.__resumeAudio).
enum AudioWake {
    static let note = Notification.Name("KeysAudioWake")

    static func activateSession() {
        let session = AVAudioSession.sharedInstance()
        // Play through the speaker even with the silent switch on, like any music app.
        if session.category != .playback && session.category != .playAndRecord {
            try? session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        }
        // Small audio buffers: notes you play on a MIDI keyboard come out sooner (5 ms instead of ~23 ms).
        try? session.setPreferredIOBufferDuration(0.005)
        try? session.setActive(true)
    }

    static func wake() {
        activateSession()
        NotificationCenter.default.post(name: note, object: nil)
    }

    private static var observers: [NSObjectProtocol] = []
    static func watch() {
        guard observers.isEmpty else { return }
        let nc = NotificationCenter.default
        observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { n in
            guard let rawType = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: rawType) else { return }
            switch type {
            case .began:
                break
            case .ended:
                let rawOpts = n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                if AVAudioSession.InterruptionOptions(rawValue: rawOpts).contains(.shouldResume) {
                    wake()
                }
            @unknown default:
                break
            }
        })
        observers.append(nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { _ in wake() })
    }
}
