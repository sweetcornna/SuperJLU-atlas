#!/bin/bash
set +x
set -euo pipefail
umask 077

source "$(dirname "${BASH_SOURCE[0]}")/apple-keychain.sh"
work="$(mktemp -d "$RUNNER_TEMP/atlas-testflight.XXXXXX")"
trap clean_apple_signing EXIT
apple_asc_key

build=$(node scripts/release/asc-build.mjs find "$APPLE_VERSION" "$GITHUB_RUN_NUMBER")
if [[ -z "$build" ]]; then
  API_PRIVATE_KEYS_DIR="$work" xcrun altool --upload-app --type ios -f "$1" \
    --api-key "$ASC_KEY_ID" --api-issuer "$ASC_ISSUER_ID"
fi
node scripts/release/asc-build.mjs configure "$APPLE_VERSION" "$GITHUB_RUN_NUMBER"
