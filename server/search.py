"""YouTube search for the app's Songs screen: type-ahead suggestions and results ranked toward the song's
own music video. Runs on the Mac (YouTube is reachable there); no API key."""
import json, math, re, subprocess, sys, threading, time, urllib.parse, urllib.request
from pathlib import Path

_CACHE: dict = {}
_CACHE_LOCK = threading.Lock()


def _cached(key, ttl, fn):
    with _CACHE_LOCK:
        hit = _CACHE.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
    val = fn()
    with _CACHE_LOCK:
        _CACHE[key] = (time.time(), val)
        if len(_CACHE) > 500:
            for k in sorted(_CACHE, key=lambda k: _CACHE[k][0])[:100]:
                _CACHE.pop(k, None)
    return val


def suggest(q: str) -> list:
    """YouTube's own autocomplete (what people search most), as a list of strings."""
    q = q.strip()
    if not q:
        return []

    def fetch():
        url = "https://suggestqueries.google.com/complete/search?" + urllib.parse.urlencode(
            {"client": "firefox", "ds": "yt", "hl": "en", "q": q})
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=4) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
        return [s for s in data[1] if isinstance(s, str)][:8]
    return _cached(("s", q.lower()), 3600, fetch)


GOOD = [(r"official (music )?video", 3.0), (r"official audio", 2.0), (r"\(audio\)|\[audio\]", 1.0),
        (r"official lyric video|lyric video", 0.8), (r"official visuali[sz]er", 1.2), (r"\bofficial\b", 0.8)]
BAD = [(r"\bcover\b|covered by", -3.0), (r"karaoke|instrumental|backing track", -3.0),
       (r"tutorial|lesson|how to play|chords", -3.5), (r"piano (version|cover|tutorial)|synthesia", -3.5),
       (r"reaction|reacts?\b|review", -4.0), (r"\blive\b|concert|acoustic session|tour", -1.5),
       (r"\b(sped up|slowed|reverb|nightcore|8d|remix|mashup|bass boosted)\b", -2.5),
       (r"\b1 hour\b|\bloop\b|\bmix 20\d\d\b|playlist|full album|best of|top \d+", -3.0),
       (r"#shorts|\bshorts\b", -4.0)]


def _score(v, rank, q):
    title = (v.get("title") or "").lower()
    chan = (v.get("channel") or v.get("uploader") or "").lower()
    s = -0.15 * rank                                  # YouTube's own order still counts
    views = v.get("view_count") or 0
    s += 0.6 * math.log10(views + 1)                  # popularity
    for pat, w in GOOD + BAD:
        if re.search(pat, title) and not re.search(pat, q):  # asked for "live" or "cover"? then don't punish it
            s += w
    if chan.endswith("vevo") or chan.endswith(" - topic") or v.get("channel_is_verified"):
        s += 2.0
    d = v.get("duration") or 0
    if d and (d < 90 or d > 12 * 60):
        s -= 3.0
    return s


def search(q: str, n: int = 12) -> list:
    """Videos for q, best match for "the song itself" first: [{id,title,channel,views,duration,thumb,official}]."""
    q = q.strip()
    if not q:
        return []

    def fetch():
        ytdlp = Path(sys.executable).parent / "yt-dlp"
        cmd = [str(ytdlp) if ytdlp.exists() else "yt-dlp", "--flat-playlist", "-J", "--no-warnings",
               f"ytsearch25:{q}"]
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
        if out.returncode != 0:
            raise RuntimeError((out.stderr or "yt-dlp failed").strip().splitlines()[-1][:300])
        entries = [e for e in json.loads(out.stdout).get("entries") or [] if e and e.get("id")]
        ql = q.lower()
        ranked = sorted(enumerate(entries), key=lambda ie: -_score(ie[1], ie[0], ql))
        res = []
        for _, e in ranked[:n]:
            title = e.get("title") or ""
            chan = e.get("channel") or e.get("uploader") or ""
            res.append({
                "id": e["id"], "title": title, "channel": chan,
                "views": e.get("view_count"), "duration": e.get("duration"),
                "thumb": f"https://i.ytimg.com/vi/{e['id']}/mqdefault.jpg",
                "official": bool(re.search(r"official", title.lower()) or chan.lower().endswith("vevo")
                                 or chan.lower().endswith(" - topic") or e.get("channel_is_verified")),
            })
        return res
    return _cached(("q", q.lower()), 1800, fetch)


_JUNK = re.compile(r"\s*[\(\[\{][^\)\]\}]*(official|video|audio|lyric|visuali[sz]er|hd|4k|remaster|mv|m/v|clip|live at|explicit)"
                   r"[^\)\]\}]*[\)\]\}]", re.I)


def _clean_artist(a: str) -> str:
    a = re.sub(r"\s*-\s*topic$", "", a or "", flags=re.I)
    a = re.sub(r"vevo$", "", a, flags=re.I)
    a = re.sub(r"\s*(official( channel)?|music)$", "", a, flags=re.I)
    return a.strip()


def song_name(meta: dict) -> str:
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


def name_for(url: str) -> str:
    """song_name for one video, asking YouTube (for songs saved before names were kept)."""
    def fetch():
        ytdlp = Path(sys.executable).parent / "yt-dlp"
        cmd = [str(ytdlp) if ytdlp.exists() else "yt-dlp", "--no-playlist", "--skip-download", "--no-warnings",
               "--print", "%(.{title,track,artist,creator,channel,uploader})j", "--", url]
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
        if out.returncode != 0:
            raise RuntimeError((out.stderr or "yt-dlp failed").strip().splitlines()[-1][:300])
        return song_name(json.loads(out.stdout.strip().splitlines()[-1]))
    return _cached(("n", url), 86400, fetch)
