#!/bin/bash
set -euo pipefail

out="$1"
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  meson ninja-build libgtk-4-dev libwebkitgtk-6.0-dev libsoup-3.0-dev libsecret-1-dev \
  libjson-glib-dev libgnutls28-dev glib-networking desktop-file-utils appstream rpm squashfs-tools
meson setup build-linux-release apps/linux --prefix=/usr
meson compile -C build-linux-release
desktop-file-validate apps/linux/data/*.desktop
appstreamcli validate --no-net apps/linux/data/*.metainfo.xml
tools="$RUNNER_TEMP/superjlu-appimage"
apps/linux/packaging/appimage-tools.sh "$tools"
APPIMAGETOOL="$tools/appimagetool" APPIMAGE_RUNTIME="$tools/runtime" \
  apps/linux/packaging/build.sh build-linux-release "$out"
APPIMAGE_EXTRACT_AND_RUN=1 "$out"/SuperJLU-*.AppImage --version
rm "$out/SHA256SUMS"
