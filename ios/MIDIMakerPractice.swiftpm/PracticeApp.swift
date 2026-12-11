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
        // Play through the speaker even with the silent switch on, like any music app.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
        // Small audio buffers: notes you play on a MIDI keyboard come out sooner (5 ms instead of ~23 ms).
        try? AVAudioSession.sharedInstance().setPreferredIOBufferDuration(0.005)
        try? AVAudioSession.sharedInstance().setActive(true)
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
    @State private var song: (id: UUID, song: Song)?
    @State private var ugTab: (id: UUID, data: String)?
    @State private var reloadToken = UUID()
    @State private var pageHasUI = true
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject private var center = JobCenter.shared

    var body: some View {
        PlayerWebView(url: URL(string: playerURL) ?? URL(string: defaultPlayerURL)!,
                      reloadToken: reloadToken,
                      song: song,
                      ugTab: ugTab,
                      onBluetoothRequest: { showBluetooth = true },
                      onMakeMIDI: { showMake = true },
                      onSettings: { showSettings = true },
                      onPageUI: { pageHasUI = $0 })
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
            // songs being made: a small pill under the player's toolbar, then "ready" with Play
            .overlay(alignment: .top) {
                JobsPill(onOpenSongs: { showMake = true }, onPlay: { s in song = (UUID(), s) })
                    .padding(.top, 62)
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { center.sceneChanged(onScreen: true) }
                else if phase == .background { center.sceneChanged(onScreen: false) }
            }
            .onChange(of: center.openRequest) { _, req in
                guard let req else { return }
                center.openRequest = nil
                showMake = false; showSettings = false
                song = (UUID(), req)
                center.justFinished = nil
            }
            .sheet(isPresented: $showSettings) {
                SettingsView(playerURL: $playerURL,
                             onBluetooth: { showSettings = false; showBluetooth = true },
                             onSpike: { showSettings = false; showSpike = true },
                             onReload: { reloadToken = UUID(); showSettings = false })
            }
            .sheet(isPresented: $showBluetooth) {
                BluetoothMIDIView()
            }
            .sheet(isPresented: $showMake) {
                MakeMIDIView(onOpen: { picked in song = (UUID(), picked) },
                             onUseTab: { data in ugTab = (UUID(), data); showMake = false })
            }
            .fullScreenCover(isPresented: $showSpike) {
                DemucsSpikeView()
            }
    }
}

struct SettingsView: View {
    @Binding var playerURL: String
    var onBluetooth: () -> Void
    var onSpike: () -> Void
    var onReload: () -> Void
    @State private var draft = ""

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
                            playerURL = draft.trimmingCharacters(in: .whitespaces).isEmpty ? defaultPlayerURL : draft
                            onReload()
                        }
                        Button("Reset player address") { playerURL = defaultPlayerURL; draft = defaultPlayerURL; onReload() }
                        Button("Test on-device stem split", action: onSpike)
                    }
                }
            }
            .navigationTitle("Settings")
            .onAppear { draft = playerURL }
        }
    }
}
