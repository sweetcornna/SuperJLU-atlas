#!/bin/bash
# Source from a signing script. The caller owns the temporary directory and cleanup.
create_apple_keychain() {
  keychain_password=$(openssl rand -hex 32)
  keychain="$work/atlas.keychain-db"
  security create-keychain -p "$keychain_password" "$keychain"
  security unlock-keychain -p "$keychain_password" "$keychain"
  security set-keychain-settings "$keychain"
  security list-keychains -d user -s "$keychain"
}

import_apple_identity() {
  local certificate="$1" password="$2" file="$work/signing.p12"
  printf '%s' "$certificate" | base64 -D > "$file"
  security import "$file" -k "$keychain" -P "$password" -T /usr/bin/codesign
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
  rm "$file"
}

clean_apple_signing() {
  if [[ -n "${keychain:-}" ]]; then
    security delete-keychain "$keychain"
  fi
  rm -rf "$work"
}
