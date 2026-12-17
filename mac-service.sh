#!/usr/bin/env bash
# Keeps the backend running on this Mac, with an address and key that never change, so the
# iPad app's Link mode just works. Uses Tailscale for the address: install Tailscale on the Mac
# and the iPad and sign in to the same account first.
#
#   ./mac-service.sh install     start now and at every login (restarts if it crashes)
#   ./mac-service.sh link        print the one-time setup link for the iPad again
#   ./mac-service.sh status      is it running?
#   ./mac-service.sh uninstall   stop it and remove the login item
set -euo pipefail
cd "$(dirname "$0")"
DIR="$(pwd)"
LABEL="io.github.jodeit.midimaker.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
CONF="$HOME/.config/midi_maker"
PORT="${PORT:-8000}"
# localhost only: `tailscale serve` is the way in. HOST=0.0.0.0 also opens it to your Wi-Fi (needed for
# the plain-http Tailscale fallback below).
HOST="${HOST:-127.0.0.1}"
PY="${PYTHON:-$DIR/.venv/bin/python}"
LOGS="$HOME/Library/Logs/midi_maker"

ts() {
  if command -v tailscale >/dev/null; then tailscale "$@"
  elif [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then /Applications/Tailscale.app/Contents/MacOS/Tailscale "$@"
  else return 127; fi
}

key() {
  mkdir -p "$CONF"; chmod 700 "$CONF"
  [ -s "$CONF/key" ] || { python3 -c 'import secrets;print(secrets.token_urlsafe(12))' > "$CONF/key"; chmod 600 "$CONF/key"; }
  cat "$CONF/key"
}

# The address the iPad uses: Tailscale's HTTPS name if `tailscale serve` is set up, else its 100.x IP.
address() {
  if ts serve status 2>/dev/null | grep -q "127.0.0.1:$PORT"; then
    local name; name="$(ts status --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')"
    echo "https://$name"
  elif ip="$(ts ip -4 2>/dev/null | head -1)" && [ -n "$ip" ]; then
    [ "$HOST" = "127.0.0.1" ] && echo "Note: Tailscale HTTPS isn't on, so re-run with HOST=0.0.0.0 $0 install to reach http://$ip:$PORT from your iPad." >&2
    echo "http://$ip:$PORT"
  else
    echo "Tailscale isn't running or signed in on this Mac. Open the Tailscale app, sign in, then run: $0 link" >&2
    return 1
  fi
}

link() {
  local a k; a="$(address)"; k="$(key)"
  echo
  echo "One-time setup on the iPad: copy this link, then in the app tap Songs > Link (via your Mac) > Paste setup link."
  echo "  https://jodeit.github.io/midi_maker/?backend=$a&key=$k"
  echo
}

install() {
  [ -x "$PY" ] || { echo "No Python venv at $PY (set PYTHON=...)"; exit 1; }
  mkdir -p "$LOGS" "$(dirname "$PLIST")"
  local k; k="$(key)"
  cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <!-- caffeinate -s: no system sleep while on power, so the iPad can reach it; on battery the Mac sleeps as usual -->
  <key>ProgramArguments</key><array><string>/usr/bin/caffeinate</string><string>-s</string><string>$PY</string><string>$DIR/server/app.py</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key><dict>
    <key>MIDI_MAKER_KEY</key><string>$k</string>
    <key>HOST</key><string>$HOST</string>
    <key>PORT</key><string>$PORT</string>
    <key>PATH</key><string>$DIR/.venv/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$LOGS/server.log</string>
  <key>StandardErrorPath</key><string>$LOGS/server.log</string>
</dict></plist>
PL
  chmod 600 "$PLIST"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  # HTTPS inside your tailnet only (not the internet); falls back to plain http over Tailscale if
  # HTTPS certificates aren't turned on for your tailnet yet.
  ts serve --bg "http://127.0.0.1:$PORT" >/dev/null 2>&1 || true
  sleep 2
  status
  link
}

status() {
  if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:$PORT/api/ping?key=$(key)" >/dev/null; then
    echo "Running. Logs: $LOGS/server.log"
  else
    echo "Not running. Logs: $LOGS/server.log"; return 1
  fi
}

uninstall() {
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  ts serve --https=443 off >/dev/null 2>&1 || true
  echo "Stopped and removed. The key stays in $CONF/key."
}

case "${1:-}" in
  install|link|status|uninstall) "$1" ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
