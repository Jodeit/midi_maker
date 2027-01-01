---
title: MIDI Maker
emoji: 🎹
colorFrom: blue
colorTo: yellow
sdk: docker
app_port: 7860
pinned: false
---

# MIDI Maker

Paste a YouTube or Instagram piano link, get a MIDI file with the **right hand** and **left hand** on separate tracks and separate channels, so Synthesia (or similar) can colour them and mute one hand for practice. Hands are assigned by a small beam search over hand span, register and continuity, not a fixed cutoff, plus an in-browser preview.

Pipeline: `yt-dlp` → [Demucs](https://github.com/facebookresearch/demucs) (splits the song into parts for the player's mixer) → [AMT-APC](https://github.com/misya11p/amt-apc) `level1` (a playable piano cover of the whole song: tune, harmony and bass, with real rhythms and dynamics) → split by hand. Its code (pinned commit) and weights (checksum-verified) download automatically on first use into `models/amt-apc`, or the folder `AMT_APC_DIR` names. Send `"arrange": "transcribe"` with a job (or set `MIDI_ARRANGE=transcribe` for the server) to transcribe the band (without vocals and drums) with [Transkun](https://github.com/Yujia-Yan/Transkun) V2 Aug instead, which the server also falls back to if AMT-APC can't run; `APC_STYLE=level2` or `level3` gives fuller covers.

The page (`docs/`) is static and hosted on GitHub Pages. The heavy work runs in a small Python server on your own machine, reached through a free Cloudflare tunnel so an iPad can use it.

## Practice player

`docs/player.html` is a falling-notes practice page that runs entirely in the browser (no server needed). After **Make MIDI**, tap **Practice** to open the new song in it, or open any file with **Open a file** (under the gear) / drag and drop. The toolbar keeps what you touch while playing (play, Loop, Part, Hands, Mix, Speed); the gear holds the rest (Wait for me, Count-in, metronome, Simplify, note speed, note names, light theme, keyboard, Open a file, Paste chords):

- **Files:** MIDI (`.mid`), MusicXML (`.musicxml`, `.xml`, `.mxl`; repeats and first/second endings are unrolled) and ABC (`.abc`). For LilyPond, add a `\midi {}` block, run `lilypond`, and open the `.mid` it writes.
- **Chord sheets:** tap **Paste chords** (under the gear) and paste a chord sheet you have open (chord names above the lyrics, as song sites show them, or ChordPro like `[G]Hello [D]world`), or open a `.cho`/`.chordpro`/`.txt` file. It becomes a two-hand piano part: left hand on the bass (slash chords included), right hand on the chord near middle C with smooth voice leading, in one of five styles (held, pulse, pop, broken, ballad). Each chord gets one bar unless bars are marked with `|` (`| G D | Em C | x2`); a `Capo 2` line or `{capo: 2}` raises it to the real pitch. Lyrics show above the falling notes and chord names on the right. **Save MIDI** downloads the part with Right Hand / Left Hand tracks. Embedding apps can call `window.__player.openChords(text)`.
- **Chords first, then the fills:** with a song open (from Make MIDI), the Chords dialog offers *Line up with the song that's open*. The chord part is then matched to the recording: Official Ultimate Guitar tabs carry the time of every sung syllable, so their chords are placed bar by bar and then fitted to your recording; ordinary chord sheets are matched chord by chord against the transcription (`docs/player/align.js`). **Part** then switches between **Chords** (just the chord part), **Chords + fills** (plus the notes of the transcription that aren't just the chords again: the tune on top, runs and passing notes, drawn lighter) and **Full song**. The sheet is remembered for that song. Ultimate Guitar data is read from pages you open yourself (`docs/player/import-ug.js`); the tab/notation notes themselves are encrypted by UG and not used.
- **Chords and beats from the recording:** the Mac pipeline tracks the beats (librosa) and writes them into the MIDI as a tempo map, so bar and beat lines follow the music. A song with no chord sheet gets the chords heard in its transcription (`docs/player/detect.js`: major/minor/7/m7 per beat, changes preferred on bar lines), so **Part** works for every song; **Chords from the song** in the Chords dialog goes back to them after trying a sheet.
- **Hands:** tracks named Right/Left (as MIDI Maker writes them), a grand staff's upper/lower staff, or otherwise lowest track = left hand. **Hands** picks Right hand, Left hand, Both hands or Just listen; *Other hand* (under the gear) has the computer play the hand you aren't playing, or hides it.
- **Practice:** *Wait for me* stops at each of your notes until you play it; speed 25–150%; A–B loop (press **Loop** at the start, again at the end); metronome and a one-bar count-in; bar lines with measure numbers; note names; light or dark theme.
- **Input:** a USB/Bluetooth MIDI keyboard via Web MIDI (Chrome, Edge, Firefox on desktop/Android; **not Safari or iPad**), tapping the on-screen keys, or the computer keys `A W S E D F T G Y H U J K` for C4–C5.
- **Learning path and chord numbers:** ⚙︎ > Learning path goes through every key: scale, main chords, the six chords most songs use (1, 4, 5, 2m, 3m, 6m), three ways to play them, the same chord in new places, and reading. Chord names show their number in the key. The practice coach's last step adds about 3 beats a minute after two clean passes in a row.
- **Laptop keys:** on a computer without a piano, play from the typing position (`docs/player/laptop.js`): fingers on A S D F and J K L ;, thumbs on the space bar. Each finger plays the notes it would play on a piano, one row up for a black key, with letters, finger numbers and shadow hands, and a small piano that shows where the notes really are. Return plays and pauses. **Songs** keeps songs you add (a `.mid`, or a folder with its recordings and tabs) in the browser.
- Load a file by URL with `player.html?midi=<url>` (the host must allow CORS).
- **iPad with a MIDI keyboard:** use the small app in [`ios/`](ios/README.md) (Swift Playgrounds, no Mac needed). It gives the player Web MIDI through CoreMIDI, for USB and Bluetooth keyboards.

Engine tests: `node tests/player-engine.test.mjs`.

## Quest app (your real piano, notes falling onto its keys)

`quest/android` is a native Quest app (Kotlin, Meta Spatial SDK 0.15). You see your room and your piano; the notes fall down
a slope onto the real keys, a key lights up while it is its turn, and yellow means the song waits for it. The web player
runs on a panel above the piano and keeps the time, the sound and the songs; the app feeds it the piano's MIDI
(`app/src/main/assets/bridge.js`) and draws the notes itself (`NoteField.kt`).

**Install:** plug in the Quest and run `quest/install-apk.command`. It tests, builds, installs, and copies the songs
in `../keys-web-songs/Songs` (only song files). The app is in the library under Unknown sources.

**Line up:** put one index fingertip on the lowest key and the other on the highest, at the back of the keys, and hold still
for a second and a half. "Line up keys" does it again. With MIDI, the keys you press then correct small sideways errors.

**Piano:** USB works by itself in the Quest's port; "Bluetooth piano" looks for one. Thumb gestures are the same as below,
and are ignored for 0.7 s after a key is pressed.

**Without wearing it** (debug build): `adb shell am start -n com.jodeit.keysquest/.KeysActivity --ez test true --es place ahead`
puts a piano in front of the headset, `--es act toggle-play` plays, and `--es midi 144,60,90` presses a key on a pretend MIDI
piano (`src/debug`). More in `KeysActivity.kt`. `adb logcat -s Keys` is its log.

## Quest (WebXR + thumb microgestures)

`docs/quest.html` shows the practice player's notes on a panel in front of you in the Quest Browser, with your room and
your piano around it. You run it with Meta's thumb microgestures: your thumb on the side of your index finger.

| | Right hand | Left hand |
| --- | --- | --- |
| tap | play / pause | loop: start, end, off |
| swipe left / right | 5 s back / ahead | part before / after |
| swipe forward / back | speed +5% / -5% | which hand you play / songs |

While the music is paused you can also point and pinch: the buttons above the notes (songs, loop, hands, wait for me,
size, recenter, exit), or the panel itself to move it. Holding the Meta button brings the panel back in front of you. With
a MIDI keyboard, gestures don't count for 0.7 s after a key press, so a thumb passing under isn't taken for one.

**From this Mac:** plug in the Quest and double-click `serve-quest.command`. It serves the player over adb
(`quest/serve.py`, port 8017, only reachable from this Mac) and lists the songs in `../keys-web-songs/Songs` in the
headset; a song you open is copied into the headset's browser. WebXR needs https or localhost, which this is.

**Without a headset:** `http://localhost:8017/quest.html?emulate` runs it in Meta's WebXR emulator (IWER) in Chrome;
`__quest.device.hands.right.updateGestureButton('tap', 1)` (then `0`) makes a gesture.

The page is `docs/quest.js`; gestures are in `docs/player/microgestures.js` (`tests/microgestures.test.mjs`); it presses
the player's controls through `window.__player.remote` in `docs/player/app.js`.

## Setup (once, on your Mac)

```bash
brew install ffmpeg cloudflared uv
uv venv -p 3.12 .venv
uv pip install -p .venv/bin/python -r requirements.txt
```

## Use

```bash
./run.sh
```

It prints a link. Open it on your iPad (or anywhere); it fills in the backend address and access key, then paste a YouTube link and tap **Make MIDI**. Expect a few minutes per song on CPU; the first run also downloads the Demucs model.

Keep the Mac awake and `run.sh` running while you use it. The tunnel address changes each run, so use the fresh link each time.

### Always on, with Tailscale (for the iPad app)

Install [Tailscale](https://tailscale.com/download) on the Mac and the iPad and sign in to the same account. Then, once:

```bash
./mac-service.sh install
```

The server now starts at every login and restarts if it crashes, with a key that never changes. If HTTPS certificates are on for your tailnet, it's served at `https://<your-mac>.<tailnet>.ts.net` (reachable only from your own devices); otherwise at the Mac's Tailscale IP. Copy the link it prints, and in the app tap **Songs > Link (via your Mac) > Paste setup link**. `./mac-service.sh link` prints it again; `status` and `uninstall` do what they say.

## Same-Wi-Fi mode (no tunnel)

If a tunnel can't connect (e.g. a corporate security client blocks it), serve everything from the Mac and open it from an iPad on the same Wi-Fi:

```bash
./run.sh lan
```

Open the printed `http://<your-mac>.local:8000/?key=...` link on the iPad. macOS may ask to allow incoming connections for Python; allow it.

## Hosted on Hugging Face (works from an iPad with your Mac off)

1. Create a free account at huggingface.co, then **New Space** → SDK **Docker** (blank), CPU basic (free). Name it e.g. `midi-maker`.
2. In the Space **Settings → Variables and secrets**, add a secret `MIDI_MAKER_KEY` (any long random string). This is your access key.
3. Push this repo to the Space (use a HF access token with write permission as the password):

```bash
git remote add space https://huggingface.co/spaces/<your-username>/midi-maker
git push space main
```

4. Wait for the build (about 10 minutes the first time). Then open `https://<your-username>-midi-maker.hf.space/?key=<your key>` on the iPad. Add it to your Home Screen if you like.

Expect several minutes per song on the free CPU. YouTube/Instagram sometimes refuse downloads from hosting servers; if a link fails with a sign-in or bot error, add a secret `YTDLP_COOKIES` containing a Netscape-format `cookies.txt` from a browser where you're logged in (use a throwaway account; this carries account risk).

## AWS Lambda

See [docs/aws-lambda.md](docs/aws-lambda.md) for a hosted setup that works from an iPad with your Mac off.

## GitHub Pages

Settings → Pages → Deploy from branch → `main` / `docs`.

## Notes

- Everything except vocals and drums is transcribed, so a sung section may add a few stray notes.
- Only download audio you have the right to use; this is meant for personal transcription practice.
