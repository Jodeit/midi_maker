# MIDI Maker Practice (iPad app)

A small native app around the web practice player (`docs/player.html`). It exists for one reason:
Safari on iPad has no Web MIDI, so a MIDI keyboard can't reach the web page. The app gives the page
Web MIDI through CoreMIDI, so USB and Bluetooth keyboards work with *Wait for me* and scoring.

The player itself still loads from GitHub Pages (`https://jodeit.github.io/midi_maker/player.html`),
so web updates reach the app without rebuilding it. The gear button changes the address, for example
to `http://<your-mac>.local:8000/player.html` in same-Wi-Fi mode.

## Install on your iPad (no Mac needed)

1. Install **Swift Playgrounds** from the App Store.
2. Get `ios/MIDIMakerPractice.swiftpm` onto the iPad: download the repo ZIP in Safari, open it in
   Files to unzip, and tap the `MIDIMakerPractice.swiftpm` folder. It opens in Swift Playgrounds.
3. In Playgrounds, open **App Settings → Team** and sign in with your Apple ID.
4. Tap **▶ Run** to try it, or the app menu → **Install on this iPad** (wording varies by version) to put it on the
   Home Screen.

On a Mac you can open the same folder in Xcode and run it on the iPad over USB instead.

A free Apple ID works for your own iPad. With a paid developer account you can send it through
TestFlight or the App Store from Playgrounds.

## Keyboards

- **USB:** plug the keyboard in (USB-C, or a camera adapter on Lightning iPads). It appears right away.
- **Bluetooth MIDI:** tap the player's *Pair Bluetooth keyboard* button (or gear → *Pair a Bluetooth MIDI keyboard*) once.

Sound plays even with the silent switch on.

## How it works

- `PlayerWebView.swift` puts the page in a `WKWebView` and injects a small `navigator.requestMIDIAccess`
  shim at document start.
- `MIDIBridge.swift` listens to every CoreMIDI source and forwards note bytes to the shim.
- `BluetoothMIDIView.swift` shows Apple's Bluetooth MIDI pairing screen.

The page needs no app-specific code apart from a few lines in `docs/player/app.js` that connect
automatically and turn the keyboard button into Bluetooth pairing when `window.__nativeMIDI` exists.

## Singing along (backing tracks)

*Make MIDI* keeps three audio tracks next to each MIDI it makes (in the app's Documents folder):
the vocals alone, the band without the piano, and the whole song. In the player, **Backing** picks
one of them (or Off) and a volume. It plays in time with the falling notes: it follows the Speed
slider without changing pitch, jumps with seeks and loops, and pauses while *Wait for me* waits.
*Make MIDI → Recent songs* reopens earlier songs with their tracks. Link mode fetches the same tracks
from your Mac's server (`/api/jobs/<id>/audio/vocals|band|song`).
