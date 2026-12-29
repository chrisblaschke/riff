#!/bin/bash
# Build Riff.app, sign it the one way macOS approvals depend on, install it to ~/Applications and start it.
#   install.sh           build, install, start. Opens the window only the first time.
#   install.sh --build   build and check the signature only
#   RIFF_TEST=1 install.sh   a test build. It only talks to the tests on this Mac. Install again without it afterwards.
set -euo pipefail
cd "$(dirname "$0")"

team=8XN2782H4M
app="$HOME/Applications/Riff.app"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
new="$work/Riff.app"
want=$(cat requirement.txt)

requirement() { codesign -d -r- "$1" 2>/dev/null | sed -n 's/^\(# \)\{0,1\}designated => //p'; }
fail() { echo "Not installed: $*" >&2; exit 1; }

# Developer ID's requirement names the team, so it survives certificate renewal. If two are valid, use the first.
identity=$(security find-identity -v -p codesigning | awk -v t="($team)" '/Developer ID Application/ && index($0, t) {print $2; exit}')
[ -n "$identity" ] || fail "no valid Developer ID Application certificate for team $team in the keychain. Make a new one in Xcode; approvals will carry over."

mkdir -p "$new/Contents/MacOS" "$new/Contents/Resources" "$new/Contents/Library/LaunchAgents" "$work/Riff.iconset"
cp Info.plist "$new/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $(date +%Y%m%d%H%M%S)" "$new/Contents/Info.plist"
cp io.ax0s.riff.agent.plist "$new/Contents/Library/LaunchAgents/"
swiftc icon.swift -o "$work/icon" && "$work/icon" "$work/Riff.iconset"
iconutil -c icns "$work/Riff.iconset" -o "$new/Contents/Resources/Riff.icns"
swiftc ${RIFF_TEST:+-D RIFF_TEST} -O -swift-version 5 -target arm64-apple-macosx26.0 Sources/*.swift Sources/*/*.swift -o "$new/Contents/MacOS/Riff"

# The timestamp keeps this build valid after the certificate expires.
codesign --force --options runtime --timestamp --entitlements Riff.entitlements \
  -r="designated => $want" --sign "$identity" "$new"
codesign --verify --strict -R="$want" "$new" || fail "the new build doesn't meet requirement.txt."

got=$(requirement "$new")
[ "$got" = "$want" ] || fail "the signature's requirement changed, which would drop every approval.
  want: $want
  got:  $got"
if [ -d "$app" ]; then
  old=$(requirement "$app")
  [ "$old" = "$got" ] || fail "the installed app has a different requirement: $old"
fi
echo "Signed: $(codesign -dvvv "$new" 2>&1 | sed -n 's/^CDHash=//p') by $(codesign -dvv "$new" 2>&1 | sed -n 's/^Authority=//p' | head -1)"
echo "Requirement: $got"
[ "${1:-}" = --build ] && exit 0

service="gui/$(id -u)/io.ax0s.riff.agent"
running() { grep -q "^	pid = " < <(launchctl print "$service" 2>/dev/null); }
launchctl kill TERM "$service" 2>/dev/null || true
for _ in $(seq 50); do running || break; sleep 0.1; done
if running; then fail "the old Riff didn't quit."; fi
mkdir -p "$HOME/Applications"
rm -rf "$app"
ditto "$new" "$app"
launchctl kickstart "$service" 2>/dev/null || open "$app"
# Only Riff's pinned extension ID may start the page microphone. No open TCP port.
if [ -z "${RIFF_TEST:-}" ]; then
  hosts="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
  mkdir -p "$hosts"
  host=io.ax0s.riff.page
  /usr/bin/plutil -create xml1 "$work/$host.json"
  /usr/bin/plutil -insert name -string "$host" "$work/$host.json"
  /usr/bin/plutil -insert description -string "Riff page microphone" "$work/$host.json"
  /usr/bin/plutil -insert type -string stdio "$work/$host.json"
  /usr/bin/plutil -insert path -string "$app/Contents/MacOS/Riff" "$work/$host.json"
  /usr/bin/plutil -insert allowed_origins -json '["chrome-extension://pimjicpaaapdlodpbopbimafdfgljfhe/"]' "$work/$host.json"
  /usr/bin/plutil -convert json "$work/$host.json"
  install -m 600 "$work/$host.json" "$hosts/$host.json"
fi
echo "Installed $app"
