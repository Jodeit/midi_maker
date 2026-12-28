#!/usr/bin/env bash
# Builds the shared Blood core (blood/) for:
#   1. Web / WKWebView:  docs/player/keys-core.wasm (wasm32-unknown-unknown)
#   2. iPad / iPhone:    ios/MIDIMakerPractice.swiftpm/CKeysCore.xcframework (ios-arm64 + ios-sim-arm64)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BLOOD="${BLOOD:-$HOME/.blood/bin/blood}"
[ -x "$BLOOD" ] || BLOOD="$(command -v blood)"

cd "$ROOT/blood"
"$BLOOD" check
"$BLOOD" test

# 1. WebAssembly (needs LLVM clang + wasm-ld, e.g. `brew install llvm lld`)
CC_WASM="${BLOOD_CC:-/opt/homebrew/opt/llvm/bin/clang}"
LD_WASM="${BLOOD_WASM_LD:-/opt/homebrew/bin/wasm-ld}"
BLOOD_CC="$CC_WASM" BLOOD_WASM_LD="$LD_WASM" \
  "$BLOOD" build keys_core --target wasm32-unknown-unknown --emit cdylib \
  -o "$ROOT/docs/player/keys-core.wasm"

# 2. iOS XCFramework (physical arm64 + Simulator arm64)
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/include"
"$BLOOD" build keys_core --target ios-arm64 --emit staticlib --rt-prefix keys_blood \
  --emit-header "$TMP/include/keys_core.h" -o "$TMP/libkeys_core_ios.a"
"$BLOOD" build keys_core --target ios-sim-arm64 --emit staticlib --rt-prefix keys_blood \
  -o "$TMP/libkeys_core_sim.a"
cat > "$TMP/include/module.modulemap" <<'EOF'
module CKeysCore {
    header "keys_core.h"
    export *
}
EOF

XC="$ROOT/ios/MIDIMakerPractice.swiftpm/CKeysCore.xcframework"
rm -rf "$XC"
xcodebuild -create-xcframework \
  -library "$TMP/libkeys_core_ios.a" -headers "$TMP/include" \
  -library "$TMP/libkeys_core_sim.a" -headers "$TMP/include" \
  -output "$XC"

echo "Built:"
ls -lh "$ROOT/docs/player/keys-core.wasm" "$XC/ios-arm64/libkeys_core_ios.a"
