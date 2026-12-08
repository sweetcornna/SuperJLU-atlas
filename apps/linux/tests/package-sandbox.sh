#!/bin/sh
set -eu
exe=$1
image=$2
out=$3
unset WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS

"$(dirname "$0")/run.sh" "$exe" "$out" measure
# The portable launcher gives guidance if the current policy blocks its sandbox.
restriction=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
if [ -r "$restriction" ] && [ "$(cat "$restriction")" = 1 ] &&
   ! bwrap --unshare-user --uid 0 --gid 0 --ro-bind / / -- /usr/bin/true 2>/dev/null; then
    if env -u DISPLAY -u WAYLAND_DISPLAY APPIMAGE_EXTRACT_AND_RUN=1 "$image" > "$out/appimage.txt" 2>&1; then
        echo 'Expected the AppImage to report the unavailable sandbox' >&2
        exit 1
    fi
    grep -F 'AppArmor' "$out/appimage.txt"
fi
