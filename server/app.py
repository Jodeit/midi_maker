"""Tiny job server. Run: python server/app.py   (env: MIDI_MAKER_KEY to fix the access key, PORT)"""
import base64, itertools, json, os, queue, re, secrets, shutil, threading, time, uuid
from pathlib import Path
from urllib.parse import urlparse

from flask import Flask, Response, jsonify, request, send_file, stream_with_context

import models  # noqa: F401  (also enables OS certificate trust)
import pipeline as _pipeline
from pipeline import make_midi
Cancelled = getattr(_pipeline, "Cancelled", type("Cancelled", (Exception,), {}))

KEY = os.environ.get("MIDI_MAKER_KEY") or secrets.token_urlsafe(12)
ROOT = Path(__file__).resolve().parent.parent
JOBS_DIR = Path(os.environ.get("MIDI_MAKER_JOBS", ROOT / "jobs"))
DOCS = ROOT / "docs"
ALLOWED_HOSTS = ("youtube.com", "youtu.be", "instagram.com")
JOBS: dict = {}
JOBS_LOCK = threading.Lock()  # protects JOBS dict mutations across Flask threads
BUCKET = os.environ.get("MIDI_MAKER_BUCKET")
ON_LAMBDA = bool(os.environ.get("AWS_LAMBDA_FUNCTION_NAME") and BUCKET)
JOB_ID = re.compile(r"^[0-9a-f]{10}$")
LOCK = threading.Lock()  # one heavy job at a time
SEQ = itertools.count()  # job order, for "N songs ahead of this one"

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = int(os.environ.get("MIDI_MAKER_MAX_UPLOAD_MB", 50)) * 1024 * 1024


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
    supplied = request.headers.get("X-Key") or request.args.get("key") or ""
    if not secrets.compare_digest(supplied, KEY):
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
    # flat folder of ES modules (+ optional Wasm core); refuse anything that isn't a plain file name in it
    path = DOCS / "player" / name
    if not re.fullmatch(r"[a-z0-9-]+\.(js|wasm)", name) or not path.is_file():
        return jsonify(error="not found"), 404
    mime = "application/wasm" if name.endswith(".wasm") else "text/javascript"
    return send_file(path, mimetype=mime)


@app.route("/player/fonts/<name>")
def player_font(name):
    # music notation fonts bundled with the player (e.g. bravura-keys.woff2)
    path = DOCS / "player" / "fonts" / name
    if not re.fullmatch(r"[a-z0-9-]+\.woff2", name) or not path.is_file():
        return jsonify(error="not found"), 404
    return send_file(path, mimetype="font/woff2")


@app.route("/api/jobs", methods=["POST", "OPTIONS"])
def create():
    if request.method == "OPTIONS":
        return "", 204
    data = request.get_json(silent=True) or {}
    url = (data.get("url") or "").strip()
    arrange = data.get("arrange")  # "cover" (default) or "transcribe"
    if not check_url(url):
        return jsonify(error="Enter a YouTube or Instagram link"), 400
    jid = uuid.uuid4().hex[:10]
    if ON_LAMBDA:
        import boto3
        put_status(jid, status="queued", step="Queued", error=None)
        boto3.client("lambda").invoke(
            FunctionName=os.environ["AWS_LAMBDA_FUNCTION_NAME"], InvocationType="Event",
            Payload=json.dumps({"job": jid, "url": url, "key": KEY, "arrange": arrange}).encode())
        return jsonify(id=jid)
    with JOBS_LOCK:
        JOBS[jid] = {"status": "queued", "step": "Queued", "error": None, "seq": next(SEQ)}
    trim = data.get("trim", True) not in (False, 0, "false", "0", "no")  # skip a music video's talking/silent lead-in
    threading.Thread(target=work, args=(jid, url, arrange, trim), daemon=True).start()
    return jsonify(id=jid)


def work(jid, url, arrange=None, trim=True):
    with JOBS_LOCK:
        job = JOBS[jid]

    def cancelled():
        with JOBS_LOCK:
            return bool(job.get("cancel"))

    def step(s):
        if cancelled():
            raise Cancelled()
        with JOBS_LOCK:
            job["step"] = s

    with LOCK:
        if cancelled():
            with JOBS_LOCK:
                job.update(status="error", error="Cancelled")
            return
        try:
            with JOBS_LOCK:
                job["status"] = "running"
            info = {}
            try:
                path = make_midi(url, JOBS_DIR / jid, log=print,
                                 progress=step, arrange=arrange, trim=trim, info=info,
                                 cancelled=cancelled)
            except TypeError:
                path = make_midi(url, JOBS_DIR / jid, log=print,
                                 progress=step, arrange=arrange, trim=trim, info=info)
            with JOBS_LOCK:
                job.update(status="done", step="Done", file=str(path), trimmed=info.get("trimmed", 0.0),
                           name=info.get("name"))
            # kept with the song so its name survives a server restart (restore_jobs)
            (JOBS_DIR / jid / "job.json").write_text(json.dumps({"name": info.get("name")}))
        except Cancelled:
            with JOBS_LOCK:
                job.update(status="error", error="Cancelled")
        except Exception as e:
            with JOBS_LOCK:
                job.update(status="error", error=str(e))
        finally:
            for p in (JOBS_DIR / jid).glob("*.wav"):
                p.unlink(missing_ok=True)
            (JOBS_DIR / jid / "cookies.txt").unlink(missing_ok=True)
            with JOBS_LOCK:
                failed = job["status"] == "error"
            if failed:
                shutil.rmtree(JOBS_DIR / jid, ignore_errors=True)
            prune_jobs()


def job_status(jid):
    """What the app shows for a job: status, step (with the queue position while it waits), error, name."""
    with JOBS_LOCK:
        j = JOBS.get(jid)
        if not j:
            return None
        status = j["status"]
        step = j["step"]
        if status == "queued":
            ahead = sum(1 for v in JOBS.values()
                        if v["status"] in ("queued", "running") and v.get("seq", -1) < j.get("seq", -1) and not v.get("cancel"))
            step = "Waiting for the song ahead" if ahead == 1 else f"Waiting for {ahead} songs ahead" if ahead else "Starting"
        return {"status": status, "step": step, "error": j["error"], "name": j.get("name")}


def check_url(url):
    p = urlparse(url)
    if p.scheme not in ("http", "https"):
        return False
    host = (p.hostname or "").lower()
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
    url, arrange = (data.get("url") or "").strip(), data.get("arrange")
    trim = data.get("trim", True) not in (False, 0, "false", "0", "no")
    if not check_url(url):
        return jsonify(error="Enter a YouTube or Instagram link"), 400
    events = queue.Queue()
    jid = uuid.uuid4().hex[:10]

    def run():
        with LOCK:
            try:
                path = make_midi(url, JOBS_DIR / jid, log=print,
                                 progress=lambda s: events.put({"step": s}), arrange=arrange, trim=trim)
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
    if not secrets.compare_digest(str(data.get("key") or ""), KEY):
        return jsonify(error="bad key"), 401
    jid, url = data.get("job", ""), data.get("url", "")
    if not (ON_LAMBDA and JOB_ID.match(jid) and check_url(url)):
        return jsonify(error="bad event"), 400
    try:
        put_status(jid, status="running", step="Starting", error=None)
        path = make_midi(url, JOBS_DIR / jid, log=print,
                         progress=lambda st: put_status(jid, status="running", step=st, error=None),
                         arrange=data.get("arrange"))
        s3().upload_file(str(path), BUCKET, f"jobs/{jid}/output.mid")
        put_status(jid, status="done", step="Done", error=None)
    except Exception as e:
        put_status(jid, status="error", step="Error", error=str(e)[-500:])
    finally:
        shutil.rmtree(JOBS_DIR / jid, ignore_errors=True)
    return jsonify(ok=True)


@app.route("/api/words", methods=["POST", "OPTIONS"])
def sung_words():
    # body: a vocal track (WAV or m4a). Returns the words heard, with times, for lining lyrics up (server/words.py)
    if request.method == "OPTIONS":
        return "", 204
    from words import words
    audio = request.get_data()
    if not audio:
        return jsonify(error="no audio"), 400
    try:
        return jsonify(words=words(audio, JOBS_DIR / "_words", request.args.get("lang")))
    except ImportError:
        return jsonify(error="speech recognition not installed on the Mac (pip install faster-whisper)"), 501
    except Exception as e:
        return jsonify(error=str(e)), 500


@app.route("/api/ping")
def ping():
    # the iPad app checks this to show whether your Mac is reachable (and the key is right)
    return jsonify(ok=True)


@app.route("/api/suggest")
def api_suggest():
    # type-ahead in the app's YouTube search box
    import search
    try:
        return jsonify(suggestions=search.suggest(request.args.get("q", "")[:200]))
    except Exception as e:
        return jsonify(suggestions=[], error=str(e)[:200])


@app.route("/api/name")
def api_name():
    # "Song - Artist" for a video, so the app can rename songs it saved under the video id
    import search
    url = request.args.get("url", "")
    if not check_url(url):
        return jsonify(error="That link isn't supported."), 400
    try:
        return jsonify(name=search.name_for(url))
    except Exception as e:
        return jsonify(error=f"{e}"[:300]), 502


@app.route("/api/search")
def api_search():
    # YouTube results for the app, ranked toward the song's own music video
    import search
    try:
        return jsonify(results=search.search(request.args.get("q", "")[:200]))
    except Exception as e:
        return jsonify(error=f"Search failed: {e}"[:300]), 502


@app.route("/api/jobs/<jid>")
def status(jid):
    if ON_LAMBDA:
        st = get_status(jid) if JOB_ID.match(jid) else None
        if not st:
            return jsonify(error="unknown job"), 404
        return jsonify(status=st["status"], step=st["step"], error=st["error"])
    st = job_status(jid)
    if not st:
        return jsonify(error="unknown job"), 404
    return jsonify(**st)


@app.route("/api/jobs/<jid>", methods=["DELETE"])
def cancel(jid):
    """Stop a job: a queued one never starts, a running one stops promptly. Finished songs stay."""
    with JOBS_LOCK:
        j = JOBS.get(jid)
        if not j:
            return jsonify(error="unknown job"), 404
        if j["status"] in ("queued", "running"):
            j["cancel"] = True
    return jsonify(ok=True)


@app.route("/api/jobs/<jid>/wait")
def wait(jid):
    """Holds the request open until the job ends, then sends its status as the last line.

    The iPad app downloads this in a background URL session: iOS keeps the download going while the app is
    closed or the iPad is locked, and wakes the app when it ends, so the app can fetch the song and say it's ready.
    A space and newline every few seconds keeps the connection from timing out. Gives up after `max` seconds
    (default 2 h) with status "waiting", so the app asks again.
    """
    if ON_LAMBDA:
        return jsonify(error="not here"), 404
    try:
        limit = max(0.0, min(float(request.args.get("max", 7200)), 7200.0))
        every = max(0.05, min(float(request.args.get("every", 5)), 60.0))
    except ValueError:
        return jsonify(error="bad params"), 400

    def stream():
        t0 = time.time()
        while True:
            st = job_status(jid)
            if not st:
                yield json.dumps({"status": "error", "error": "Your Mac doesn't have this song any more (it may have restarted). Try again."}) + "\n"
                return
            if st["status"] in ("done", "error"):
                yield json.dumps(st) + "\n"
                return
            if time.time() - t0 > limit:
                yield json.dumps(dict(st, status="waiting")) + "\n"
                return
            yield " \n"
            time.sleep(every)

    return Response(stream_with_context(stream()), mimetype="application/x-ndjson",
                    headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app.route("/api/jobs/<jid>/midi")
def midi(jid):
    if ON_LAMBDA:
        st = get_status(jid) if JOB_ID.match(jid) else None
        if not st or st["status"] != "done":
            return jsonify(error="not ready"), 404
        body = s3().get_object(Bucket=BUCKET, Key=f"jobs/{jid}/output.mid")["Body"].read()
        return Response(body, mimetype="audio/midi",
                        headers={"Content-Disposition": 'attachment; filename="two_hands.mid"'})
    with JOBS_LOCK:
        j = JOBS.get(jid)
        file_path = j["file"] if j and j["status"] == "done" else None
    if not file_path:
        return jsonify(error="not ready"), 404
    return send_file(file_path, mimetype="audio/midi", as_attachment=True, download_name="two_hands.mid")


@app.route("/api/jobs/<jid>/audio/<track>")
def audio(jid, track):
    """A backing track for the practice player: vocals, band (everything but piano), song, or one separated part."""
    if ON_LAMBDA or track not in ("vocals", "band", "song", "drums", "bass", "guitar", "piano", "other") or not JOB_ID.match(jid):
        return jsonify(error="no audio"), 404
    with JOBS_LOCK:
        j = JOBS.get(jid)
        ready = bool(j and j["status"] == "done")
    path = JOBS_DIR / jid / f"{track}.m4a"
    if not ready or not path.exists():
        return jsonify(error="no audio"), 404
    return send_file(path, mimetype="audio/mp4", conditional=True)


KEEP_JOBS = int(os.environ.get("MIDI_MAKER_KEEP_JOBS", 30))


def restore_jobs(keep=KEEP_JOBS):
    """On start: finished songs from before a restart stay available (the iPad app may still be fetching their
    audio); unfinished ones are removed, and only the newest `keep` are kept."""
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    done = []
    for d in JOBS_DIR.iterdir():
        if d.is_dir() and JOB_ID.match(d.name) and (d / "output.mid").is_file():
            done.append(d)
        elif d.is_dir() and d.name != "_words":  # _words: cached sung-word times (server/words.py)
            shutil.rmtree(d, ignore_errors=True)
    done.sort(key=lambda d: (d / "output.mid").stat().st_mtime, reverse=True)
    for d in done[keep:]:
        shutil.rmtree(d, ignore_errors=True)
    with JOBS_LOCK:
        for d in done[:keep]:
            for w in d.glob("*.wav"):
                w.unlink(missing_ok=True)
            (d / "cookies.txt").unlink(missing_ok=True)
            try:
                name = json.loads((d / "job.json").read_text()).get("name")
            except Exception:
                name = None
            JOBS[d.name] = {"status": "done", "step": "Done", "error": None, "file": str(d / "output.mid"), "name": name}


def prune_jobs(keep=KEEP_JOBS):
    """Keep the newest `keep` finished songs on disk."""
    with JOBS_LOCK:
        done = [j for j, v in JOBS.items() if v.get("status") == "done"]
        done.sort(key=lambda j: os.path.getmtime(JOBS[j]["file"]) if os.path.exists(JOBS[j]["file"]) else 0, reverse=True)
        evict = done[keep:]
        for j in evict:
            JOBS.pop(j, None)
    for j in evict:
        shutil.rmtree(JOBS_DIR / j, ignore_errors=True)


if __name__ == "__main__":
    restore_jobs()
    if os.environ.get("AWS_LAMBDA_FUNCTION_NAME") and not os.environ.get("MIDI_MAKER_KEY"):
        raise SystemExit("Set MIDI_MAKER_KEY on the Lambda function")
    port = int(os.environ.get("PORT", 8000))
    print(f"\n  Access key: {KEY}\n  Listening on http://localhost:{port}\n", flush=True)
    # HTTP/1.1 makes the dev server send streamed responses chunked, which the Lambda
    # Web Adapter needs in order to pass progress through instead of buffering it
    from werkzeug.serving import WSGIRequestHandler
    WSGIRequestHandler.protocol_version = "HTTP/1.1"
    app.run(host=os.environ.get("HOST", "127.0.0.1"), port=port, threaded=True)
