#!/bin/sh
set -eu
exe=$(realpath "$1")
resources=$(gresource list "$exe")
printf '%s\n' "$resources" | grep -qx /superjlu/ui/main.js
printf '%s\n' "$resources" | grep -qx /superjlu/core.iife.js
printf '%s\n' "$resources" | grep -qx /superjlu/desktop/io.github.sweetcornna.SuperJLU.png
if printf '%s\n' "$resources" | grep -Eq '^/superjlu/(testpage/|online\.js$)'; then
    echo 'Release contains synthetic test pages' >&2
    exit 1
fi
if strings "$exe" | grep -E 'SUPERJLU_SIMULATOR_BASE|__sjSimulatorBase|--test-online|--testpage'; then
    echo 'Release contains a simulator switch' >&2
    exit 1
fi
printf '%s\n' "$resources" | while IFS= read -r resource; do
    case "$resource" in
        *.js)
            if gresource extract "$exe" "$resource" | grep -aE '__mockHost|__sjSimulatorBase|test.report'; then
                echo "Release contains a test hook in $resource" >&2
                exit 1
            fi
            ;;
    esac
done
env -u DISPLAY -u WAYLAND_DISPLAY SUPERJLU_SIMULATOR_BASE=ignored "$exe" --version
echo 'Release: real UI and IIFE present; simulator and mock hooks absent'
