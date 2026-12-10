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
    os.utime(d / "output.mid", (time.time() - 100 + i, time.time() - 100 + i))
(Path(tmp) / "dddddddddd").mkdir()  # unfinished
app.restore_jobs(keep=2)
assert sorted(app.JOBS) == ["bbbbbbbbbb", "cccccccccc"], app.JOBS
assert not (Path(tmp) / "aaaaaaaaaa").exists() and not (Path(tmp) / "dddddddddd").exists()
assert not (Path(tmp) / "cccccccccc" / "audio.wav").exists()
c = app.app.test_client()
r = c.get("/api/jobs/cccccccccc/audio/song", headers={"X-Key": app.KEY}); assert r.status_code == 200, r.status_code
r = c.get("/api/jobs/cccccccccc", headers={"X-Key": app.KEY}); assert r.json["status"] == "done"
app.prune_jobs(keep=1); assert list(app.JOBS) == ["cccccccccc"]
print("jobs restore ok")
