#!/bin/sh
set -eu
check_cli() {
    expected=$1
    shift
    cli=$(env -u DISPLAY -u WAYLAND_DISPLAY "$@" --version --json)
    mcp=$(printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"release-check","version":"1"}}}' |
        env -u DISPLAY -u WAYLAND_DISPLAY "$@" mcp)
    python3 - "$expected" "$cli" "$mcp" <<'PYTHON'
import json
import sys

expected, cli, mcp = sys.argv[1:]
actual = json.loads(cli)['version']
assert actual == expected, f'CLI version {actual}, expected {expected}'
actual = json.loads(mcp)['result']['serverInfo']['version']
assert actual == expected, f'MCP version {actual}, expected {expected}'
print(f'CLI and MCP: version {expected}')
PYTHON
}
if [ "$1" = --cli ]; then
    shift
    check_cli "$@"
    exit
fi
exe=$(realpath "$1")
version=${2:-$(cat "$(dirname "$exe")/version")}
resources=$(gresource list "$exe")
printf '%s\n' "$resources" | grep -qx /superjlu/ui/main.js
gresource extract "$exe" /superjlu/ui/index.html | grep -q 'rel="modulepreload" href="./chunks/'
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
check_cli "$version" "$exe"
echo 'Release: real UI and IIFE present; simulator and mock hooks absent'
