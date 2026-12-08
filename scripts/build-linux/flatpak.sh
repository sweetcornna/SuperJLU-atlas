#!/bin/sh
set -eu
root=$(realpath "$(dirname "$0")/../..")
native=$(realpath "$1")
out=$(realpath -m "$2")
app_id=io.github.sweetcornna.SuperJLU
version=$(meson introspect --projectinfo "$native" | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])')
sh "$root/apps/linux/tests/release.sh" "$native/superjlu"
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT HUP INT TERM
source="$work/source"
mkdir -p "$source/apps" "$source/packages/core/src" "$source/packages/design/generated"
cp -r "$root/apps/linux" "$source/apps/"
cp "$root/packages/core/src/allowlist.ts" "$source/packages/core/src/"
cp -r "$root/packages/design/generated/c" "$source/packages/design/generated/"
cp "$native/assets.c" "$source/apps/linux/packaging/prepared-assets.c"
gresource extract "$native/superjlu" "/superjlu/desktop/$app_id.png" > "$source/apps/linux/packaging/$app_id.png"
flatpak-builder --user --install-deps-from=flathub --state-dir="$work/state" --repo="$work/repo" \
    "$work/build" "$source/apps/linux/packaging/$app_id.json"
flatpak build-bundle "$work/repo" "$out/SuperJLU-${version}-$(uname -m).flatpak" "$app_id" master
