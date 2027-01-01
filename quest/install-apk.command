#!/bin/zsh
# Builds the Quest app, installs it on the headset plugged into this Mac, and copies the songs over.
#   quest/install-apk.command [songs folder]
set -e
cd "$(dirname "$0")"
export JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}
export ANDROID_HOME=${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}
app=com.jodeit.keysquest
songs=${1:-../../keys-web-songs/Songs}
(cd android && ./gradlew -q testDebugUnitTest assembleDebug)
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
to=/sdcard/Android/data/$app/files/Songs
if ! adb shell ls -d $to >/dev/null 2>&1; then echo "Open Keys once on the headset, then run this again for the songs."; exit; fi
# only a song's own files: the app's State files hold settings and a server key
python3 - "$songs" <<'PY' | while IFS= read -r f; do adb push --sync "$f" $to/ </dev/null >/dev/null && echo "  ${f:t}"; done
import pathlib, sys
sys.path.insert(0, '.')
from serve import list_songs
d = pathlib.Path(sys.argv[1])
for s in list_songs(d):
    for f in s["files"]: print(d / f)
PY
echo "Done. Keys is in the headset's app library, under Unknown sources."
