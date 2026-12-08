#!/bin/bash
set -euo pipefail

out="$1"
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  meson ninja-build libgtk-4-dev libwebkitgtk-6.0-dev libsoup-3.0-dev libsecret-1-dev \
  libjson-glib-dev libgnutls28-dev glib-networking desktop-file-utils appstream rpm squashfs-tools \
  librsvg2-common flatpak flatpak-builder
meson setup build-linux-release apps/linux --prefix=/usr
meson compile -C build-linux-release
desktop-file-validate apps/linux/data/*.desktop
appstreamcli validate --no-net apps/linux/data/*.metainfo.xml
tools="$RUNNER_TEMP/superjlu-appimage"
apps/linux/packaging/appimage-tools.sh "$tools"
APPIMAGETOOL="$tools/appimagetool" APPIMAGE_RUNTIME="$tools/runtime" \
  apps/linux/packaging/build.sh build-linux-release "$out"
image="$(realpath "$out"/SuperJLU-*.AppImage)"
deb="$(realpath "$out"/*.deb)"
work=$(mktemp -d "$RUNNER_TEMP/atlas-linux-package.XXXXXX")
trap 'rm -rf "$work"' EXIT
(cd "$work" && "$image" --appimage-extract usr/bin/superjlu && \
  dpkg-deb -x "$deb" deb && cmp squashfs-root/usr/bin/superjlu deb/usr/bin/superjlu)
rm "$out/SHA256SUMS"

sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
flatpak remote-add --user --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo
sh scripts/build-linux/flatpak.sh build-linux-release "$out"
