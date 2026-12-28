// swift-tools-version: 5.9

// iPad/iPhone shell around the web practice player, adding what Safari lacks:
// MIDI keyboards (USB and Bluetooth) through CoreMIDI. Open this folder in Swift Playgrounds
// (iPad or Mac) or Xcode, pick your Apple ID team, and run it on the iPad.

import PackageDescription
import AppleProductTypes

let package = Package(
    name: "Keys",
    platforms: [
        .iOS("17.4")
    ],
    products: [
        .iOSApplication(
            name: "Keys",
            targets: ["AppModule"],
            bundleIdentifier: "io.github.jodeit.midimaker.practice",
            displayVersion: "1.0",
            bundleVersion: "7",
            appIcon: .asset("AppIcon"),
            supportedDeviceFamilies: [
                .pad,
                .phone
            ],
            supportedInterfaceOrientations: [
                .portrait(.when(deviceFamilies: [.pad])), // iPhone: sideways only, so the keys are wide enough to play
                .landscapeRight,
                .landscapeLeft,
                .portraitUpsideDown(.when(deviceFamilies: [.pad]))
            ],
            capabilities: [
                .bluetoothAlways(purposeString: "Bluetooth lets you connect a wireless MIDI keyboard."),
                .microphone(purposeString: "Keys listens to your acoustic piano so it can tell which keys you play.")
            ],
            // lets songs made on the iPad keep going in the background (JobCenter.swift)
            additionalInfoPlistContentFilePath: "BackgroundTasks.plist"
        )
    ],
    targets: [
        .binaryTarget(
            name: "CKeysCore",
            path: "CKeysCore.xcframework"
        ),
        .executableTarget(
            name: "AppModule",
            dependencies: ["CKeysCore"],
            path: ".",
            exclude: ["BackgroundTasks.plist", "Keys.entitlements", "CKeysCore.xcframework"],
            // Core ML models for the on-device stem split test (not in git: see Models/README.md).
            // Piano/: the Salamander Grand samples Free play sounds with (NativePiano.swift)
            // Demos/: built-in starter MIDI demos seeded into the Song Library (SongLibrary.swift)
            resources: [.copy("Models"), .copy("Piano"), .copy("Demos")]
        )
    ]
)
