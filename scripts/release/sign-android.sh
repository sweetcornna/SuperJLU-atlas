#!/bin/bash
set -euo pipefail

source_apk=apps/android/app/build/outputs/apk/release/app-release-unsigned.apk
out="$1"
tools="$ANDROID_HOME/build-tools/36.0.0"
"$tools/zipalign" -f 4 "$source_apk" "$out"
status='未签名，请核对 sha256'

if [[ -n "${ANDROID_KEYSTORE_BASE64:-}" && -n "${ANDROID_KEYSTORE_PASSWORD:-}" &&
      -n "${ANDROID_KEY_ALIAS:-}" && -n "${ANDROID_KEY_PASSWORD:-}" ]]; then
  work=$(mktemp -d "$RUNNER_TEMP/android-sign.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  umask 077
  printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 --decode > "$work/keystore"
  "$tools/apksigner" sign --ks "$work/keystore" --ks-key-alias "$ANDROID_KEY_ALIAS" \
    --ks-pass env:ANDROID_KEYSTORE_PASSWORD --key-pass env:ANDROID_KEY_PASSWORD \
    --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false "$out"
  verification=$("$tools/apksigner" verify --verbose --print-certs "$out")
  printf '%s\n' "$verification"
  grep -Fx 'Verified using v2 scheme (APK Signature Scheme v2): true' <<< "$verification"
  grep -Fx 'Verified using v3 scheme (APK Signature Scheme v3): true' <<< "$verification"
  fingerprint=$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' <<< "$verification" | tr -d ':' | tr '[:upper:]' '[:lower:]')
  test "$fingerprint" = '403c18dd3610c7071f28b4a769ce59dc19674e5bc818b66e22f53b9d30dba4d9'
  status='APK v2/v3 签名与证书指纹已验证'
fi

printf 'status=%s\n' "$status" >> "$GITHUB_OUTPUT"
