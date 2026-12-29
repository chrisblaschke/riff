#!/bin/bash
# Build the test windows, open them behind everything, run the tasks, and close them.
# The normal Riff.app has no way in for a test, so this installs a test build and puts the old app back afterwards.
#   run.sh [--rounds N] [--only text] [--front]     --front takes the front and the pointer, so ask the user first
set -euo pipefail
cd "$(dirname "$0")"
out="${RIFF_TEST_BUILD:-$HOME/Library/Caches/riff-test}"
identity=$(security find-identity -v -p codesigning | awk '/Developer ID Application/ && /8XN2782H4M/ {print $2; exit}')
sign() { codesign --force --timestamp=none --options runtime -i "$1" --sign "$identity" "$2" 2>/dev/null; }
mkdir -p "$out"

# One installer at a time. HELD=1 means the caller has the lock and a test build in place.
app="$HOME/Applications/Riff.app" lock="$HOME/Library/Caches/riff-install.lock" service="gui/$(id -u)/io.ax0s.riff.agent"
putback() {
  launchctl kill TERM "$service" 2>/dev/null || true
  for _ in $(seq 50); do launchctl print "$service" 2>/dev/null | grep -q "^	pid = " || break; sleep 0.1; done
  rm -rf "$app"; ditto "$out/Riff.app" "$app"; launchctl kickstart "$service"; rm -f "$HOME/Library/Application Support/Riff/control.sock"
  rmdir "$lock"
}
if [ -z "${HELD:-}" ]; then
  mkdir "$lock" 2>/dev/null || { echo "Another agent is installing Riff ($lock)." >&2; exit 1; }
  rm -rf "$out/Riff.app"; ditto "$app" "$out/Riff.app"
  trap putback EXIT
  RIFF_TEST=1 ../install.sh; sleep 2
fi

if [ App.swift -nt "$out/a.app/Contents/MacOS/RiffTest" ]; then
  swiftc -O -swift-version 5 App.swift -o "$out/app"
  for name in a b; do
    bundle="$out/$name.app"; rm -rf "$bundle"; mkdir -p "$bundle/Contents/MacOS"; cp "$out/app" "$bundle/Contents/MacOS/RiffTest"
    printf '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>io.ax0s.riff.test.%s</string><key>CFBundleName</key><string>Riff Test %s</string><key>CFBundleExecutable</key><string>RiffTest</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>' "$name" "$name" > "$bundle/Contents/Info.plist"
    sign "io.ax0s.riff.test.$name" "$bundle"
  done
fi
[ Driver.swift -nt "$out/rifftest" ] && { swiftc -O -swift-version 5 Driver.swift -o "$out/rifftest"; sign io.ax0s.riff.test "$out/rifftest"; }
if [ ! -d "$out/web.app" ]; then
  (mkdir -p "$out/npm" && cd "$out/npm" && npm init -y >/dev/null && npm install --no-audit --no-fund electron@44 >/dev/null && node node_modules/electron/install.js)
  ditto "$out/npm/node_modules/electron/dist/Electron.app" "$out/web.app"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier io.ax0s.riff.test.web" -c "Set :CFBundleName Riff Test Web" "$out/web.app/Contents/Info.plist"
fi
if ! diff -rq web "$out/web.app/Contents/Resources/app" >/dev/null 2>&1; then
  rm -rf "$out/web.app/Contents/Resources/app"; cp -R web "$out/web.app/Contents/Resources/app"
  codesign --force --deep --timestamp=none --sign "$identity" "$out/web.app" 2>/dev/null
  codesign --force --timestamp=none -i io.ax0s.riff.test.web --sign "$identity" "$out/web.app" 2>/dev/null
fi

data="/tmp/riff-test-$(id -u)"; rm -rf "$data"; mkdir -p "$data"; chmod 700 "$data"
finish() { pkill -f "$out/a.app" || true; pkill -f "$out/b.app" || true; pkill -f "$out/web.app" || true; while pgrep -f "$out/(a|b|web).app" >/dev/null; do sleep 0.1; done; }
finish; [ "${KEEP:-}" ] || trap 'finish; [ "${HELD:-}" ] || putback' EXIT
for name in a b web; do open -g "$out/$name.app" --args -ApplePersistenceIgnoreState YES; done
"$out/rifftest" "$@"
