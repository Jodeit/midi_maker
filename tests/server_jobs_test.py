"""Finished songs survive a server restart (server/app.py restore_jobs / prune_jobs). Needs flask.
Run: python -I tests/server_jobs_test.py"""
import os, sys, tempfile, time, types
from pathlib import Path
tmp = tempfile.mkdtemp(); os.environ["MIDI_MAKER_JOBS"] = tmp
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "server"))
sys.modules["pipeline"] = types.SimpleNamespace(make_midi=None)
sys.modules["models"] = types.ModuleType("models")
import app
for i, name in enumerate(["aaaaaaaaaa", "bbbbbbbbbb", "cccccccccc"]):
    d = Path(tmp) / name; d.mkdir(); (d / "output.mid").write_bytes(b"x"); (d / "song.m4a").write_bytes(b"y"); (d / "audio.wav").write_bytes(b"z")
    if name == "cccccccccc": (d / "job.json").write_text('{"name": "Song - Artist"}')
    os.utime(d / "output.mid", (time.time() - 100 + i, time.time() - 100 + i))
(Path(tmp) / "dddddddddd").mkdir()  # unfinished
app.restore_jobs(keep=2)
assert sorted(app.JOBS) == ["bbbbbbbbbb", "cccccccccc"], app.JOBS
assert not (Path(tmp) / "aaaaaaaaaa").exists() and not (Path(tmp) / "dddddddddd").exists()
assert not (Path(tmp) / "cccccccccc" / "audio.wav").exists()
c = app.app.test_client()
r = c.get("/api/jobs/cccccccccc/audio/song", headers={"X-Key": app.KEY}); assert r.status_code == 200, r.status_code
r = c.get("/api/jobs/cccccccccc", headers={"X-Key": app.KEY}); assert r.json["status"] == "done"
assert r.json["name"] == "Song - Artist", r.json  # name kept across the restart
app.prune_jobs(keep=1); assert list(app.JOBS) == ["cccccccccc"]
print("jobs restore ok")

# queue position, cancel, and the background-download /wait stream
import threading
H = {"X-Key": app.KEY}
gate = threading.Event()
def fake_make_midi(url, workdir, log, progress, arrange, trim, info):
    progress("Downloading"); gate.wait(5); progress("Writing down the notes")
    workdir.mkdir(parents=True, exist_ok=True); (workdir / "output.mid").write_bytes(b"m"); info["name"] = "Fake - Song"
    return workdir / "output.mid"
app.make_midi = fake_make_midi
ids = [c.post("/api/jobs", json={"url": "https://youtu.be/x"}, headers=H).json["id"] for _ in range(3)]
time.sleep(0.3)
assert c.get(f"/api/jobs/{ids[0]}", headers=H).json["status"] == "running"
assert c.get(f"/api/jobs/{ids[1]}", headers=H).json["step"] == "Waiting for the song ahead"
assert c.get(f"/api/jobs/{ids[2]}", headers=H).json["step"] == "Waiting for 2 songs ahead"
assert c.delete(f"/api/jobs/{ids[1]}", headers=H).status_code == 200
assert c.get(f"/api/jobs/{ids[2]}", headers=H).json["step"] == "Waiting for the song ahead"
r = c.get(f"/api/jobs/{ids[0]}/wait?every=0.05&max=0.2", headers=H)
assert r.data.decode().splitlines()[-1].startswith('{"status": "waiting"'), r.data[-80:]
gate.set()
lines = c.get(f"/api/jobs/{ids[2]}/wait?every=0.05", headers=H).data.decode().splitlines()
assert lines[0] == " " and '"done"' in lines[-1] and "Fake - Song" in lines[-1], lines[-1]
assert c.get(f"/api/jobs/{ids[1]}", headers=H).json["error"] == "Cancelled"
assert '"error"' in c.get("/api/jobs/eeeeeeeeee/wait", headers=H).data.decode()
# font assets are served for self-hosted player (same-Wi-Fi / Docker)
r = c.get("/player/fonts/bravura-keys.woff2")
assert r.status_code == 200 and r.mimetype == "font/woff2", (r.status_code, r.mimetype)
assert c.get("/player/fonts/../app.js").status_code == 404
# check_url requires http(s) scheme
assert app.check_url("https://youtu.be/abc")
assert not app.check_url("file://youtube.com/etc/passwd")
assert not app.check_url("javascript://youtube.com/%0aalert(1)")
# /wait validates params (bad float -> 400; every=0 is clamped safely)
assert c.get(f"/api/jobs/{ids[2]}/wait?every=notanumber", headers=H).status_code == 400
assert c.get(f"/api/jobs/{ids[2]}/wait?every=0&max=0.05", headers=H).status_code == 200
# auth rejects wrong key
assert c.get("/api/ping", headers={"X-Key": "wrong"}).status_code == 401
print("queue, cancel and wait ok")
