#!/usr/bin/env python3
"""Serves the player (docs/) to a Quest over adb, with the songs in a folder on this Mac.

    python3 quest/serve.py [--port 8017] [--songs DIR]

Only this computer can reach it (127.0.0.1); the headset comes in through `adb reverse`.
/mac-songs.json lists the songs, /mac-songs/<file> is one file of a song. Only song files are
served: the app's State files hold settings and a server key.
"""
import argparse
import functools
import http.server
import json
import pathlib
import re
import shutil
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent
# the same files the player's Songs list takes (docs/player/weblib.js)
SONG = re.compile(r"^(.+?)\.(?:(midi?)|(?:vocals|band|song|drums|bass|guitar|piano|other)\.m4a|(?:ug|captions)\.json)$", re.I)


def list_songs(folder):
    """[{name, files}] for every song with a .mid in the folder, by name."""
    songs = {}
    for f in sorted(folder.iterdir()) if folder.is_dir() else []:
        m = SONG.match(f.name)
        if not m or f.name.startswith(".") or not f.is_file():
            continue
        s = songs.setdefault(m[1], {"name": m[1], "files": [], "midi": False})
        s["files"].append(f.name)
        s["midi"] |= bool(m[2])
    return [{"name": s["name"], "files": s["files"]} for s in songs.values() if s["midi"]]


class Handler(http.server.SimpleHTTPRequestHandler):
    songs = None

    def do_GET(self):
        path = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
        if path == "/mac-songs.json":
            body = json.dumps(list_songs(self.songs)).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path.startswith("/mac-songs/"):
            name = path[len("/mac-songs/"):]
            # only a name from the list: no folders, no State files
            if not any(name in s["files"] for s in list_songs(self.songs)):
                return self.send_error(404)
            f = self.songs / name
            self.send_response(200)
            self.send_header("Content-Type", "audio/mp4" if name.lower().endswith(".m4a") else "application/octet-stream")
            self.send_header("Content-Length", str(f.stat().st_size))
            self.end_headers()
            with f.open("rb") as src:
                shutil.copyfileobj(src, self.wfile)
        else:
            super().do_GET()

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")  # an edit shows on the next reload
        super().end_headers()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8017)
    ap.add_argument("--songs", type=pathlib.Path, default=ROOT.parent / "keys-web-songs" / "Songs")
    a = ap.parse_args()
    Handler.songs = a.songs
    handler = functools.partial(Handler, directory=str(ROOT / "docs"))
    with http.server.ThreadingHTTPServer(("127.0.0.1", a.port), handler) as srv:
        print(f"Player: http://localhost:{a.port}/quest.html   Songs: {len(list_songs(a.songs))} in {a.songs}")
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
