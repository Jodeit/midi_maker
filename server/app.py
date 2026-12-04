"""Tiny job server. Run: python server/app.py   (env: MIDI_MAKER_KEY to fix the access key, PORT)"""
import base64, json, os, queue, re, secrets, shutil, threading, uuid
from pathlib import Path
from urllib.parse import urlparse

from flask import Flask, Response, jsonify, request, send_file, stream_with_context

import models  # noqa: F401  (also enables OS certificate trust)
from pipeline import HANDS, MODES, SOURCES, make_midi
from cover import COMPOSERS
import sections

KEY = os.environ.get("MIDI_MAKER_KEY") or secrets.token_urlsafe(12)
ROOT = Path(__file__).resolve().parent.parent
JOBS_DIR = Path(os.environ.get("MIDI_MAKER_JOBS", ROOT / "jobs"))
SONGS_DIR = Path(os.environ.get("MIDI_MAKER_SONGS", ROOT / "songs"))  # kept across restarts, for section fixes
DOCS = ROOT / "docs"
ALLOWED_HOSTS = ("youtube.com", "youtu.be", "instagram.com")
JOBS: dict = {}
BUCKET = os.environ.get("MIDI_MAKER_BUCKET")
ON_LAMBDA = bool(os.environ.get("AWS_LAMBDA_FUNCTION_NAME") and BUCKET)
JOB_ID = re.compile(r"^[0-9a-f]{10}$")
LOCK = threading.Lock()  # one heavy job at a time
app = Flask(__name__)


@app.after_request
def cors(resp):
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Key"
    resp.headers["Access-Control-Allow-Private-Network"] = "true"
    return resp


def s3():
    import boto3
    return boto3.client("s3")


def put_status(jid, **st):
    s3().put_object(Bucket=BUCKET, Key=f"jobs/{jid}/status.json", Body=json.dumps(st).encode(),
                    ContentType="application/json")


def get_status(jid):
    try:
        return json.loads(s3().get_object(Bucket=BUCKET, Key=f"jobs/{jid}/status.json")["Body"].read())
    except Exception:
        return None


@app.before_request
def auth():
    # /events carries the key in its JSON body (the Lambda adapter forwards async invokes there)
    if request.method == "OPTIONS" or request.path in ("/", "/events", "/player.html") or request.path.startswith("/player/"):
        return
    if (request.headers.get("X-Key") or request.args.get("key")) != KEY:
        return jsonify(error="bad key"), 401


@app.route("/")
def root():
    # same-Wi-Fi mode: serve the page from here so no tunnel or https is needed
    return send_file(DOCS / "index.html")


@app.route("/player.html")
def player_page():
    return send_file(DOCS / "player.html")


@app.route("/player/<name>")
def player_asset(name):
    # flat folder of ES modules; refuse anything that isn't a plain file name in it
    path = DOCS / "player" / name
    if not re.fullmatch(r"[a-z0-9-]+\.js", name) or not path.is_file():
        return jsonify(error="not found"), 404
    return send_file(path, mimetype="text/javascript")


@app.route("/api/jobs", methods=["POST", "OPTIONS"])
def create():
    if request.method == "OPTIONS":
        return "", 204
    data = request.get_json(silent=True) or {}
    url = (data.get("url") or "").strip()
    if not check_url(url):
        return jsonify(error="Enter a YouTube or Instagram link"), 400
    jid = uuid.uuid4().hex[:10]
    if ON_LAMBDA:
        import boto3
        put_status(jid, status="queued", step="Queued", error=None)
        boto3.client("lambda").invoke(
            FunctionName=os.environ["AWS_LAMBDA_FUNCTION_NAME"], InvocationType="Event",
            Payload=json.dumps({"job": jid, "url": url, "key": KEY, "options": options(data)}).encode())
        return jsonify(id=jid)
    JOBS[jid] = {"status": "queued", "step": "Queued", "error": None}
    threading.Thread(target=work, args=(jid, url, options(data)), daemon=True).start()
    return jsonify(id=jid)


def work(jid, url, opts):
    job = JOBS[jid]
    with LOCK:
        try:
            job.update(status="running")
            path = make_midi(url, JOBS_DIR / jid, log=print,
                             progress=lambda s: job.update(step=s), song_id=jid, **opts)
            remember_song(jid, JOBS_DIR / jid, path, opts)
            job.update(status="done", step="Done", file=str(path))
        except Exception as e:
            job.update(status="error", error=str(e))
        finally:
            for p in (JOBS_DIR / jid).glob("*.wav"):
                p.unlink(missing_ok=True)


def remember_song(jid, workdir, midi_path, opts):
    """Keep the song's audio so the player can ask for fixes to parts of it later."""
    try:
        import pretty_midi
        tempo = float(pretty_midi.PrettyMIDI(str(midi_path)).get_tempo_changes()[1][0])
        sections.keep_song(SONGS_DIR, jid, workdir / "audio.wav", {**opts, "tempo": tempo})
    except Exception as e:  # never fail the job over this
        print(f"could not keep song {jid} for section fixes: {e}", flush=True)


def options(data):
    """Pipeline options from a request body; unknown values fall back to the defaults."""
    pick = lambda k, allowed: data.get(k) if data.get(k) in allowed else allowed[0]
    return {"mode": pick("mode", MODES), "source": pick("source", SOURCES),
            "hands": pick("hands", HANDS), "composer": pick("composer", COMPOSERS)}


def check_url(url):
    host = (urlparse(url).hostname or "").lower()
    return any(host == h or host.endswith("." + h) for h in ALLOWED_HOSTS)


@app.route("/api/convert", methods=["POST", "OPTIONS"])
def convert():
    """One request that streams progress lines and ends with the MIDI (base64).

    Built for AWS Lambda (no shared state between requests, so no job polling) and
    safe on iPad: data keeps flowing, so Safari doesn't time the request out.
    """
    if request.method == "OPTIONS":
        return "", 204
    data = request.get_json(silent=True) or {}
    url = (data.get("url") or "").strip()
    opts = options(data)
    if not check_url(url):
        return jsonify(error="Enter a YouTube or Instagram link"), 400
    events = queue.Queue()
    jid = uuid.uuid4().hex[:10]

    def run():
        with LOCK:
            try:
                path = make_midi(url, JOBS_DIR / jid, log=print,
                                 progress=lambda s: events.put({"step": s}),
                                 song_id=None if ON_LAMBDA else jid, **opts)
                if not ON_LAMBDA:
                    remember_song(jid, JOBS_DIR / jid, path, opts)
                events.put({"done": True, "midi": base64.b64encode(Path(path).read_bytes()).decode()})
            except Exception as e:
                events.put({"error": str(e)})
            finally:
                shutil.rmtree(JOBS_DIR / jid, ignore_errors=True)

    threading.Thread(target=run, daemon=True).start()

    def stream():
        while True:
            try:
                ev = events.get(timeout=5)
            except queue.Empty:
                yield json.dumps({"ping": 1}) + "\n"  # keep the connection busy
                continue
            yield json.dumps(ev) + "\n"
            if ev.get("done") or ev.get("error"):
                return

    return Response(stream_with_context(stream()), mimetype="application/x-ndjson",
                    headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app.route("/events", methods=["POST"])
def events():
    """Background worker entry: Lambda invokes itself asynchronously and the adapter posts the event here."""
    data = request.get_json(silent=True) or {}
    if data.get("key") != KEY:
        return jsonify(error="bad key"), 401
    jid, url = data.get("job", ""), data.get("url", "")
    if not (ON_LAMBDA and JOB_ID.match(jid) and check_url(url)):
        return jsonify(error="bad event"), 400
    try:
        put_status(jid, status="running", step="Starting", error=None)
        path = make_midi(url, JOBS_DIR / jid, log=print,
                         progress=lambda st: put_status(jid, status="running", step=st, error=None),
                         **options(data.get("options") or {}))
        s3().upload_file(str(path), BUCKET, f"jobs/{jid}/output.mid")
        put_status(jid, status="done", step="Done", error=None)
    except Exception as e:
        put_status(jid, status="error", step="Error", error=str(e)[-500:])
    finally:
        shutil.rmtree(JOBS_DIR / jid, ignore_errors=True)
    return jsonify(ok=True)


@app.route("/api/jobs/<jid>")
def status(jid):
    if ON_LAMBDA:
        st = get_status(jid) if JOB_ID.match(jid) else None
        if not st:
            return jsonify(error="unknown job"), 404
        return jsonify(status=st["status"], step=st["step"], error=st["error"])
    j = JOBS.get(jid)
    if not j:
        return jsonify(error="unknown job"), 404
    return jsonify(status=j["status"], step=j["step"], error=j["error"])


@app.route("/api/jobs/<jid>/midi")
def midi(jid):
    if ON_LAMBDA:
        st = get_status(jid) if JOB_ID.match(jid) else None
        if not st or st["status"] != "done":
            return jsonify(error="not ready"), 404
        body = s3().get_object(Bucket=BUCKET, Key=f"jobs/{jid}/output.mid")["Body"].read()
        return Response(body, mimetype="audio/midi",
                        headers={"Content-Disposition": 'attachment; filename="two_hands.mid"'})
    j = JOBS.get(jid)
    if not j or j["status"] != "done":
        return jsonify(error="not ready"), 404
    return send_file(j["file"], mimetype="audio/midi", as_attachment=True, download_name="two_hands.mid")


def song_or_404(sid):
    if ON_LAMBDA:
        return None, (jsonify(error="Section fixes need the server on your Mac (run.sh), not Lambda"), 501)
    if not JOB_ID.match(sid) or not (SONGS_DIR / sid / "meta.json").exists():
        return None, (jsonify(error="This server no longer has that song's audio. Make the MIDI again to fix sections."), 404)
    return sid, None


@app.route("/api/songs/<sid>/fix", methods=["POST", "OPTIONS"])
def fix_section(sid):
    """Body: {start, end, notes: [{p,t,d,v,hand}] the player has in that range}. Returns candidates."""
    if request.method == "OPTIONS":
        return "", 204
    sid, err = song_or_404(sid)
    if err:
        return err
    data = request.get_json(silent=True) or {}
    try:
        a, b = float(data["start"]), float(data["end"])
        notes = [{"p": int(n["p"]), "t": float(n["t"]), "d": float(n["d"]), "v": float(n.get("v", 0.7)),
                  "hand": "L" if n.get("hand") == "L" else "R"} for n in data.get("notes", [])[:5000]]
    except (KeyError, TypeError, ValueError):
        return jsonify(error="bad request"), 400
    if not (0 <= a < b):
        return jsonify(error="Pick a section first"), 400
    with LOCK:
        try:
            return jsonify(sections.fix(SONGS_DIR, sid, a, b, notes, log=print))
        except ValueError as e:
            return jsonify(error=str(e)), 400


@app.route("/api/songs/<sid>/audio")
def song_audio(sid):
    """The original recording from start to end (mono, 22 kHz WAV), to compare against."""
    sid, err = song_or_404(sid)
    if err:
        return err
    try:
        a = max(0.0, float(request.args.get("start", 0)))
        b = float(request.args.get("end", a + 30))
    except ValueError:
        return jsonify(error="bad range"), 400
    if not a < b <= a + 120:
        return jsonify(error="bad range"), 400
    import io, tempfile
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "clip.wav"
        sections.clip(SONGS_DIR, sid, a, b, out, mono_sr=22050)
        body = io.BytesIO(out.read_bytes())
    return send_file(body, mimetype="audio/wav")


if __name__ == "__main__":
    shutil.rmtree(JOBS_DIR, ignore_errors=True)
    JOBS_DIR.mkdir(parents=True)
    SONGS_DIR.mkdir(parents=True, exist_ok=True)
    if os.environ.get("AWS_LAMBDA_FUNCTION_NAME") and not os.environ.get("MIDI_MAKER_KEY"):
        raise SystemExit("Set MIDI_MAKER_KEY on the Lambda function")
    port = int(os.environ.get("PORT", 8000))
    print(f"\n  Access key: {KEY}\n  Listening on http://localhost:{port}\n", flush=True)
    # HTTP/1.1 makes the dev server send streamed responses chunked, which the Lambda
    # Web Adapter needs in order to pass progress through instead of buffering it
    from werkzeug.serving import WSGIRequestHandler
    WSGIRequestHandler.protocol_version = "HTTP/1.1"
    app.run(host=os.environ.get("HOST", "127.0.0.1"), port=port, threaded=True)
