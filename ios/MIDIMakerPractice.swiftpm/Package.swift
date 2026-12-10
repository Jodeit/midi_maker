// swift-tools-version: 5.9

// iPad/iPhone shell around the web practice player, adding what Safari lacks:
// MIDI keyboards (USB and Bluetooth) through CoreMIDI. Open this folder in Swift Playgrounds
// (iPad or Mac) or Xcode, pick your Apple ID team, and run it on the iPad.

import PackageDescription
import AppleProductTypes

let package = Package(
    name: "Undercover Keys",
    platforms: [
        .iOS("17.0")
    ],
    products: [
        .iOSApplication(
            name: "Undercover Keys",
            targets: ["AppModule"],
            bundleIdentifier: "io.github.jodeit.midimaker.practice",
            appIcon: .asset("AppIcon"),
            displayVersion: "1.0",
            bundleVersion: "1",
            supportedDeviceFamilies: [
                .pad,
                .phone
            ],
            supportedInterfaceOrientations: [
                .portrait,
                .landscapeRight,
                .landscapeLeft,
                .portraitUpsideDown(.when(deviceFamilies: [.pad]))
            ],
            capabilities: [
                .bluetoothAlways(purposeString: "Bluetooth lets you connect a wireless MIDI keyboard.")
            ]
        )
    ],
    targets: [
        .executableTarget(
            name: "AppModule",
            path: ".",
            // Core ML models for the on-device stem split test (not in git: see Models/README.md).
            resources: [.copy("Models")]
        )
    ]
)
