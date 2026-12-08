#!/bin/sh
set -eu
build=$(realpath "$1")
out=$(realpath -m "$2")
here=$(dirname "$(realpath "$0")")
app_id=io.github.sweetcornna.SuperJLU
version=$(cat "$build/version")
# 与 scripts/release/build-linux.sh --verify 同一换算（scripts/build-common/version.mjs）；标签已在 release.yml 校验
package_version=$(printf '%s' "$version" | sed 's/-/~/')
arch=$(dpkg --print-architecture)
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT HUP INT TERM

stage="$work/AppDir"
DESTDIR="$stage" meson install -C "$build" --no-rebuild
sh "$here/../tests/release.sh" "$stage/usr/bin/superjlu" "$version"
size=$(du -sk "$stage" | cut -f1)
mkdir "$stage/DEBIAN"
install -Dm644 "$here/apparmor" "$stage/etc/apparmor.d/superjlu"
install -m755 "$here/postinst" "$here/postrm" "$stage/DEBIAN/"
printf '/etc/apparmor.d/superjlu\n' > "$stage/DEBIAN/conffiles"
cat > "$stage/DEBIAN/control" <<CONTROL
Package: superjlu-atlas
Version: $package_version
Architecture: $arch
Maintainer: SuperJLU contributors
Installed-Size: $size
Depends: libc6 (>= 2.38), apparmor (>= 4.0.0~), libglib2.0-0t64 (>= 2.80), libgtk-4-1 (>= 4.12), libwebkitgtk-6.0-4 (>= 2.42), libjavascriptcoregtk-6.0-1 (>= 2.42), libsoup-3.0-0, libsecret-1-0, libjson-glib-1.0-0, libgnutls30t64, libgdk-pixbuf-2.0-0, glib-networking, tzdata
Recommends: gnome-keyring | kwalletmanager
Section: education
Priority: optional
Description: SuperJLU desktop application
 Course schedules, exams, grades and campus announcements.
CONTROL
dpkg-deb --root-owner-group --build "$stage" "$out/superjlu-atlas_${version}_${arch}.deb"
rm -r "$stage/DEBIAN" "$stage/etc"

if command -v rpmbuild >/dev/null; then
    for dir in BUILD BUILDROOT RPMS SOURCES SPECS SRPMS; do mkdir -p "$work/rpm/$dir"; done
    rpmbuild -bb "$here/superjlu.spec" --define "_topdir $work/rpm" \
        --define "stage_dir $stage" --define "app_version $package_version"
    cp "$work/rpm/RPMS/$(uname -m)/"*.rpm "$out/superjlu-atlas-${version}-1.$(uname -m).rpm"
fi

if [ "${APPIMAGETOOL:-}" ]; then
    install -m 755 "$here/AppRun" "$stage/AppRun"
    ln -s "usr/share/applications/$app_id.desktop" "$stage/$app_id.desktop"
    ln -s "usr/share/icons/hicolor/256x256/apps/$app_id.png" "$stage/$app_id.png"
    ln -s "$app_id.png" "$stage/.DirIcon"
    ln -s "$app_id.metainfo.xml" "$stage/usr/share/metainfo/$app_id.appdata.xml"
    APPIMAGE_EXTRACT_AND_RUN=1 ARCH=$(uname -m) "$APPIMAGETOOL" --runtime-file "$APPIMAGE_RUNTIME" \
        "$stage" "$out/SuperJLU-${version}-$(uname -m)-system-webkit.AppImage"
fi

(cd "$out" && find . -maxdepth 1 -type f \( -name '*.deb' -o -name '*.rpm' -o -name '*.AppImage' -o -name '*.flatpak' \) \
    -printf '%f\0' | sort -z | xargs -0 sha256sum > SHA256SUMS && sha256sum -c SHA256SUMS)
