#!/bin/bash
set -euo pipefail

if [[ "${1:-}" == --verify ]]; then
  out=$(realpath "$2")
  versions=$(node "$(dirname "$0")/../build-common/version.mjs" "$3")
  version=$(sed -n 's/^version=//p' <<< "$versions")
  package_version=$(sed -n 's/^deb_version=//p' <<< "$versions")
  arch=$(uname -m)
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  check_version() {
    local asset=$1 actual=$2 expected=$3
    if [[ "$actual" != "$expected" ]]; then
      printf '%s: package version %s, expected %s (tag %s)\n' "$asset" "$actual" "$expected" "$version" >&2
      return 1
    fi
    printf '%s: version %s matches tag %s\n' "$asset" "$actual" "$version"
  }
  deb="superjlu-atlas_${version}_$(dpkg --print-architecture).deb"
  rpm="superjlu-atlas-${version}-1.$arch.rpm"
  appimage="SuperJLU-${version}-$arch-system-webkit.AppImage"
  flatpak="SuperJLU-${version}-$arch.flatpak"
  shopt -s nullglob
  packages=("$out"/*.deb "$out"/*.rpm "$out"/*.AppImage "$out"/*.flatpak)
  if [[ ${#packages[@]} -ne 4 ]]; then
    echo "Expected one Linux package of each format, found ${#packages[@]}" >&2
    exit 1
  fi
  for asset in "$deb" "$rpm" "$appimage" "$flatpak"; do
    test -f "$out/$asset" || { echo "Missing package: $asset" >&2; exit 1; }
  done
  check_version "$deb" "$(dpkg-deb -f "$out/$deb" Version)" "$package_version"
  check_version "$rpm" "$(rpm -qp --qf '%{VERSION}' "$out/$rpm")" "$package_version"
  # Artifact download does not preserve Unix execute permissions.
  install -m755 "$out/$appimage" "$work/appimage"
  (cd "$work" && ./appimage --appimage-extract usr/share/superjlu/version >/dev/null)
  check_version "$appimage" "$(cat "$work/squashfs-root/usr/share/superjlu/version")" "$version"
  ostree --repo="$work/repo" init --mode=archive
  flatpak build-import-bundle "$work/repo" "$out/$flatpak" >/dev/null
  flatpak_ref="app/io.github.sweetcornna.SuperJLU/$arch/master"
  check_version "$flatpak" "$(ostree --repo="$work/repo" cat "$flatpak_ref" /files/share/superjlu/version)" "$version"
  exit
fi

out="$1"
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  meson ninja-build libgtk-4-dev libwebkitgtk-6.0-dev libsoup-3.0-dev libsecret-1-dev \
  libjson-glib-dev libgnutls28-dev glib-networking desktop-file-utils appstream rpm squashfs-tools \
  librsvg2-common flatpak flatpak-builder
meson setup build-linux-release apps/linux --prefix=/usr -Drelease_version="${RELEASE_VERSION:?}"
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

flatpak remote-add --user --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo
sh scripts/build-linux/flatpak.sh build-linux-release "$out"
