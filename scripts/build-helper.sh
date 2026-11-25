#!/usr/bin/env bash
# Build the helper bundle.
#
# The helper exists because macOS asks the *responsible* app for permission to
# read another app's files. Run from a terminal, that is the terminal; run as its
# own bundle, it is this. See native/helper.c.
#
# Ad-hoc signing is enough for a local build. Shipping this to anyone else needs
# a Developer ID signature and notarisation, or macOS refuses to run it at all.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
app="${1:-$HOME/Applications/BookmarkAtlasHelper.app}"

mkdir -p "$app/Contents/MacOS"
cc -O2 -Wall -Wextra -o "$app/Contents/MacOS/BookmarkAtlasHelper" "$root/native/helper.c"
cp "$root/native/Info.plist" "$app/Contents/Info.plist"
codesign --force --sign - --identifier com.bookmarkatlas.helper "$app" 2>/dev/null

echo "$app"
