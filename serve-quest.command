#!/bin/zsh
# Double-click me with the Quest plugged in (or wireless ADB connected): serves the player and your songs
# from this Mac, and opens it in the headset. Leave the window open while you play; Ctrl-C stops it.
# (Port 8017: the Keys song server on this Mac uses 8000.)
cd "${0:A:h}" || exit 1
PORT=${PORT:-8017}
export PATH="/opt/homebrew/bin:$PATH"

python3 quest/serve.py --port $PORT &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT INT TERM
sleep 1
kill -0 $SERVER 2>/dev/null || { echo "Port $PORT is in use. Is this already running in another window?"; exit 1; }

echo "Waiting for the Quest…"
adb wait-for-device
adb reverse tcp:$PORT tcp:$PORT || exit 1
adb shell am start -a android.intent.action.VIEW -d "http://localhost:$PORT/quest.html" com.oculus.browser
echo "Open in the headset. Press Enter VR there."
wait $SERVER
