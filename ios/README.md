# Keys (iPad app, formerly Undercover Keys and MIDI Maker Practice)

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

## YouTube songs without the Mac (a-Shell)

Songs > Make a new one > **YouTube** gets a video's audio on the iPad with the free
[a-Shell](https://apps.apple.com/app/a-shell/id1473805438) app (which runs yt-dlp), then makes the song on the iPad.

1. In a-Shell, paste and run once (and again whenever YouTube downloads stop working, to update yt-dlp):
   ```
   mkdir -p ~/Documents/undercover-keys && curl -sL https://raw.githubusercontent.com/jodeit/midi_maker/main/ios/ashell/ukget.py -o ~/Documents/undercover-keys/ukget.py && pip install --no-deps --upgrade yt-dlp mutagen
   ```
2. In Shortcuts, make a shortcut named **Undercover Keys YouTube** (turn on Show in Share Sheet):
   - Receive URLs and Text from Share Sheet; if there's no input: Get Clipboard
   - a-Shell **Execute Command**: `cd ~/Documents/undercover-keys && python3 ukget.py '`*Shortcut Input*`' && open shortcuts://`
   - **Wait to Return**
   - a-Shell **Get File**: `undercover-keys/song.m4a`
   - **Open File** in Undercover Keys

The app runs the shortcut with the link (`shortcuts://run-shortcut`), or share a video from the YouTube app to it.
[ashell/ukget.py](ashell/ukget.py) saves `song.m4a` with "Song - Artist" in its title tag; any audio file opened
in the app (Files, Open in, the shortcut) starts being made right away, named from that tag or the file name.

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
the vocals alone, the band without the piano, and the whole song. In the player, **Mix** sets the
volume of the whole song and of each part (mute and solo too). It plays in time with the falling notes: it follows the Speed
slider without changing pitch, jumps with seeks and loops, and pauses while *Wait for me* waits.
*Make MIDI → Recent songs* reopens earlier songs with their tracks. Link mode fetches the same tracks
from your Mac's server (`/api/jobs/<id>/audio/vocals|band|song`).

## Ultimate Guitar

*Songs → Ultimate Guitar → Browse Ultimate Guitar* opens UG in a browser inside the app. Sign in there
once; the sign-in stays in the app's web storage on the iPad and is never sent anywhere else.

- **Use this tab** (on a tab page) hands the page's own chord data to the player's Chords dialog. On an
  Official tab, the app keeps a copy of the timed chords/lyrics the page itself loads
  (`api-web.ultimate-guitar.com/v1/tab/pro/meta`), so the chords line up bar by bar with the recording.
  With a song open, *Line up with the song that's open* makes the chord part play along with it, and
  **Part** switches between Chords, Chords + fills and Full song.
- **Use this tab → Make the song from this video**: UG's video panel searches YouTube for the song; the app keeps
  those results and offers them (the plain search's top hit, usually the original recording, first). Your Mac
  (Link mode) makes the MIDI, backing tracks and beat grid from the video; the song is saved in Songs as
  "Song - Artist" with the tab next to it (`<name>.ug.json`), and opens with the chords lined up.
  *Attach to one of my songs* saves the tab with a song you already have.
- **Import My Tabs** opens your My Tabs page and saves its list (names and links only) to
  `ug-library.json` in the app's Documents. It shows up as *My Tabs* under Ultimate Guitar in Songs,
  searchable; tapping one opens that tab in the browser.

Nothing is fetched from UG by the app or any server: it only reads pages you open yourself.
