#!/bin/sh
set -eu
exe=$(realpath "$1")
output=$(realpath -m "$2")
mkdir -p "$output"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT HUP INT TERM
export XDG_CONFIG_HOME="$root/config" XDG_DATA_HOME="$root/data" XDG_CACHE_HOME="$root/cache" XDG_RUNTIME_DIR="$root/runtime"
mkdir -m 700 "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR"
touch "$root/private-test-session"
unset GNOME_KEYRING_CONTROL SSH_AUTH_SOCK WAYLAND_DISPLAY HOST_XDG_CONFIG_HOME FLATPAK_ID WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS
export GTK_USE_PORTAL=1 GIO_USE_PORTALS=1 LIBGL_ALWAYS_SOFTWARE=1 GSK_RENDERER=cairo GDK_BACKEND=x11 GTK_A11Y=none
export SUPERJLU_SIMULATOR_BASE=http://127.0.0.1:18123
here=$(dirname "$(realpath "$0")")
mode=${3:-session}
shift "$(( $# < 3 ? 2 : 3 ))"
dbus-run-session -- xvfb-run -a -s '-screen 0 1100x760x24' sh -ec '
    printf "\n" | gnome-keyring-daemon --unlock --components=secrets >/dev/null
    mode=$4
    here=$1 exe=$2 output=$3
    shift 4
    case "$mode" in
        measure) /usr/bin/python3 "$here/measure.py" "$exe" 5 > "$output/startup.txt"; cat "$output/startup.txt" ;;
        *) /usr/bin/python3 "$here/$mode.py" "$exe" "$output" "$@" ;;
    esac
' sh "$here" "$exe" "$output" "$mode" "$@"
