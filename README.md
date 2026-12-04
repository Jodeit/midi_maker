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

Pipeline: `yt-dlp` → [Demucs](https://github.com/facebookresearch/demucs) (removes vocals/drums) → [Transkun](https://github.com/Yujia-Yan/Transkun) V2 Aug (piano transcription; its weights download automatically on first use) → split by hand.

Options on the page:

- **Make: Transcription** (default) writes down the notes that are played. **Piano cover** instead runs [Pop2Piano](https://github.com/sweetcocoa/pop2piano) on the full mix and writes a playable piano arrangement, which works much better for songs with little or no piano. Pick one of 21 cover styles (the model's "composer" setting) and try a few.
- **Listen to: Piano only** transcribes just Demucs' piano stem instead of everything but vocals and drums. Fewer stray guitar/synth notes when the song really has piano; quiet piano can come out thinner.
- **Split hands with: Learned model** (default) uses [piano-hand-assignment](https://github.com/haveyouwantto/piano-hand-assignment), a small BiLSTM + Transformer pair trained on ~30k two-hand scores. **Classic rules** is the original beam search in `server/hands.py`, which is also used automatically if the model can't load.

Model weights download on first use (Pop2Piano is a few hundred MB); the Docker images bake them in.

The page (`docs/`) is static and hosted on GitHub Pages. The heavy work runs in a small Python server on your own machine, reached through a free Cloudflare tunnel so an iPad can use it.

## Practice player

`docs/player.html` is a falling-notes practice page that runs entirely in the browser (no server needed). After **Make MIDI**, tap **Practice** to open the new song in it, or open any file with **Open** / drag and drop:

- **Files:** MIDI (`.mid`), MusicXML (`.musicxml`, `.xml`, `.mxl`; repeats and first/second endings are unrolled) and ABC (`.abc`). For LilyPond, add a `\midi {}` block, run `lilypond`, and open the `.mid` it writes.
- **Hands:** tracks named Right/Left (as MIDI Maker writes them), a grand staff's upper/lower staff, or otherwise lowest track = left hand. Each hand can be *I play*, *Computer* or *Hide*.
- **Practice:** *Wait for me* stops at each of your notes until you play it; speed 25–150%; A–B loop (press **Loop** at the start, again at the end); metronome and a one-bar count-in; bar lines with measure numbers; note names; light or dark theme.
- **Input:** a USB/Bluetooth MIDI keyboard via Web MIDI (Chrome, Edge, Firefox on desktop/Android; **not Safari or iPad**), tapping the on-screen keys, or the computer keys `A W S E D F T G Y H U J K` for C4–C5.
- Load a file by URL with `player.html?midi=<url>` (the host must allow CORS).
- **iPad with a MIDI keyboard:** use the small app in [`ios/`](ios/README.md) (Swift Playgrounds, no Mac needed). It gives the player Web MIDI through CoreMIDI, for USB and Bluetooth keyboards.

### Fix a section

When a part of the transcription is wrong, loop it (**Loop** at its start, again at its end) and tap **Fix section**. The server re-runs the models on just that stretch of the recording and offers versions to pick from:

- **Clean-ups** of what you have now: drop stray notes, snap to the beat, thinner chords, and the hand split redone two ways.
- **Re-runs**: Transkun on the band without vocals and drums, and on the piano stem alone.
- **New takes**: three Pop2Piano covers in random styles. Tap Fix again for three more.

Tap a version to put it in place, then **Listen** with the piano, the original recording, or both. **Use this** keeps it, **Undo** puts it back, and **Save** downloads the edited MIDI. The server keeps the audio of the last 30 songs in `songs/` (`MIDI_MAKER_SONGS`), so this needs the server that made the song, running on your Mac. It doesn't work on Lambda. MIDI made before this feature can't be fixed, because it doesn't record which song it came from.

Tests: `node tests/player-engine.test.mjs`, `node tests/player-edit.test.mjs`, `python tests/test_sections.py`.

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
