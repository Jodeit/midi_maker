"""Undercover Keys: get a YouTube video's audio on the iPad, with a-Shell and yt-dlp (no Mac needed).

The "Undercover Keys YouTube" shortcut runs this in a-Shell (after URL-encoding Shortcut Input):
    cd ~/Documents/undercover-keys && python3 ukget.py -- <url-encoded-input> && open shortcuts://
It saves the audio as song.m4a next to this file, with the song's name ("Song - Artist") as its title tag (and in
name.txt). The shortcut then opens it in Undercover Keys, which makes the song on the iPad under that name.

Setup (once, in a-Shell):
    mkdir -p ~/Documents/undercover-keys
    curl -L https://raw.githubusercontent.com/jodeit/midi_maker/main/ios/ashell/ukget.py -o ~/Documents/undercover-keys/ukget.py
    pip install --no-deps --upgrade yt-dlp mutagen
When YouTube changes and downloads stop working, run the pip line again (and the curl line for a newer script).
"""
import glob
import os
import re
import subprocess
import sys
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))

# same rules as the Mac server (server/search.py song_name), so songs get the same names either way
_JUNK = re.compile(r"\s*[\(\[\{][^\)\]\}]*(official|video|audio|lyric|visuali[sz]er|hd|4k|remaster|mv|m/v|clip|live at|explicit)"
                   r"[^\)\]\}]*[\)\]\}]", re.I)


def _clean_artist(a):
    a = re.sub(r"\s*-\s*topic$", "", a or "", flags=re.I)
    a = re.sub(r"vevo$", "", a, flags=re.I)
    a = re.sub(r"\s*(official( channel)?|music)$", "", a, flags=re.I)
    return a.strip()


def song_name(meta):
    """'Song - Artist' from yt-dlp metadata (YouTube Music's track/artist when there, else the video title)."""
    track, artist = (meta.get("track") or "").strip(), (meta.get("artist") or meta.get("creator") or "").strip()
    artist = artist.split(",")[0].strip()
    if track and artist:
        return f"{track} - {artist}"
    title = (meta.get("title") or "").strip()
    t = _JUNK.sub("", title)
    t = re.split(r"\s+[|｜]\s+", t)[0]
    t = re.sub(r"\s+", " ", t).strip(" -–—")
    m = re.match(r"^(.+?)\s+[-–—]\s+(.+)$", t)
    if m:
        a, s = m.group(1).strip(), m.group(2).strip(' "“”')
        return f"{s} - {a}"
    m = re.match(r'^(.+?),?\s+["“](.+)["”]$', t)  # Artist "Song"
    if m:
        return f"{m.group(2).strip()} - {m.group(1).strip()}"
    a = _clean_artist(meta.get("channel") or meta.get("uploader") or "")
    t = t.strip(' "“”') or title
    return f"{t} - {a}" if a and a.lower() not in t.lower() else t


def safe_file_name(name):
    name = re.sub(r'[/\\:*?"<>|\n\r\t]', " ", name)
    return re.sub(r"\s+", " ", name).strip(" .")[:120] or "song"


def find_link(text):
    for candidate in (text or "", urllib.parse.unquote(text or "")):
        m = re.search(r"https?://\S+", candidate)
        if m:
            return m.group(0)
        m = re.search(r"(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)/\S+", candidate)
        if m:
            return "https://" + m.group(0)
    return None


def main():
    args = sys.argv[1:]
    if args and args[0] == "--":
        args = args[1:]
    link = find_link(" ".join(args))
    if not link:
        sys.exit("No YouTube link given. Share a video to the shortcut, or copy its link first.")
    for f in glob.glob(os.path.join(HERE, "song.*")) + [os.path.join(HERE, "name.txt")]:
        try:
            os.remove(f)
        except OSError:
            pass
    try:
        import yt_dlp
    except ImportError:
        sys.exit("yt-dlp isn't installed. Run: pip install --no-deps --upgrade yt-dlp mutagen")

    print("Getting the audio of", link)
    opts = {
        # m4a plays straight away on the iPad; anything else gets converted below
        "format": "bestaudio[ext=m4a]/bestaudio/best",
        "outtmpl": os.path.join(HERE, "song.%(ext)s"),
        "noplaylist": True,
        "quiet": False,
        "no_warnings": True,
        "overwrites": True,
    }
    # Without a JS runtime on iPad, yt-dlp's default visionos client can hit YouTube's GVS 403 rollout;
    # try ios_producer first and fall back to yt-dlp's defaults if needed.
    info = None
    last_err = None
    for extra in ({"extractor_args": {"youtube": {"player_client": ["ios_producer"]}}}, {}):
        try:
            with yt_dlp.YoutubeDL({**opts, **extra}) as ydl:
                info = ydl.extract_info(link, download=True)
            break
        except Exception as e:
            last_err = e
            for f in glob.glob(os.path.join(HERE, "song.*")):
                try:
                    os.remove(f)
                except OSError:
                    pass
    if info is None and last_err is not None:
        raise last_err
    if not isinstance(info, dict):
        sys.exit("Couldn't read video info from YouTube. Try again, or update yt-dlp.")
    files = [f for f in glob.glob(os.path.join(HERE, "song.*")) if not f.endswith((".part", ".ytdl"))]
    if not files:
        sys.exit("The download didn't finish. Try again, or update yt-dlp (pip install --no-deps --upgrade yt-dlp mutagen).")
    got = files[0]
    out = os.path.join(HERE, "song.m4a")
    if got != out:
        print("Converting to m4a…")
        try:
            subprocess.run(
                ["ffmpeg", "-y", "-loglevel", "error", "-i", got, "-vn", "-c:a", "aac", "-b:a", "192k", out],
                check=True,
            )
        except (OSError, subprocess.CalledProcessError):
            sys.exit("Couldn't convert " + os.path.basename(got) + " to m4a.")
        if not os.path.exists(out):
            sys.exit("Couldn't convert " + os.path.basename(got) + " to m4a.")
        os.remove(got)
    name = safe_file_name(song_name(info))
    with open(os.path.join(HERE, "name.txt"), "w") as f:
        f.write(name)
    # the app names the song from the file's title tag
    try:
        from mutagen.mp4 import MP4
        tags = MP4(out)
        tags["\xa9nam"] = [name]
        tags.save()
    except Exception as e:  # mutagen missing: the song is just called "song", rename it in the app
        print("Couldn't tag the name (pip install --no-deps mutagen):", e)
    print("Ready:", name)


if __name__ == "__main__":
    main()
