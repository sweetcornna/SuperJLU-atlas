#!/bin/bash
# The caller owns the temporary directory and installs the exit trap.
create_apple_keychain() {
  local keychain_password
  keychain_password=$(openssl rand -hex 32)
  original_keychains=()
  while IFS= read -r path; do
    original_keychains+=("$path")
  done < <(security list-keychains -d user | sed -E 's/^[[:space:]]*"(.+)"$/\1/')
  keychain="$work/atlas.keychain-db"
  security create-keychain -p "$keychain_password" "$keychain"
  security unlock-keychain -p "$keychain_password" "$keychain"
  security set-keychain-settings "$keychain"
  security list-keychains -d user -s "$keychain"
  security import "$1" -k "$keychain" -P "$2" -T /usr/bin/codesign
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
}

clean_apple_signing() {
  if [[ -n "${keychain:-}" ]]; then
    security list-keychains -d user -s "${original_keychains[@]}"
    security delete-keychain "$keychain"
  fi
  for profile in ${installed_profiles[@]+"${installed_profiles[@]}"}; do
    rm "$profile"
  done
  rm -rf "$work"
}

apple_asc_key() {
  if [[ -z "${ASC_KEY_PATH:-}" ]]; then
    ASC_KEY_PATH="$work/AuthKey_${ASC_KEY_ID:?}.p8"
    printf '%s' "${ASC_KEY_P8_BASE64:?}" | base64 -D > "$ASC_KEY_PATH"
  fi
  export ASC_KEY_PATH
}
