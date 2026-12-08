#!/bin/bash
set -euo pipefail

source scripts/release/apple-keychain.sh
work=$(mktemp -d "$RUNNER_TEMP/atlas-macos.XXXXXX")
trap clean_apple_signing EXIT
umask 077
out="$1"
app="$work/stage/SuperJLU.app"
dmg="$out/SuperJLU-$RELEASE_VERSION-macOS-universal.dmg"
mkdir -p "$work/stage" "$out"
time xcodebuild build -project apps/apple/SuperJLU.xcodeproj -scheme SuperJLU-macOS \
  -configuration Release -destination 'generic/platform=macOS' -derivedDataPath "$work/derived" \
  ARCHS='arm64 x86_64' ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=NO \
  MARKETING_VERSION="$APPLE_VERSION" CURRENT_PROJECT_VERSION="$GITHUB_RUN_NUMBER"
ditto "$work/derived/Build/Products/Release/SuperJLU.app" "$app"
status='未签名，请核对 sha256'

if [[ -n "${MACOS_DEVELOPER_ID_P12_BASE64:-}" && -n "${MACOS_DEVELOPER_ID_P12_PASSWORD:-}" ]]; then
  create_apple_keychain
  import_apple_identity "$MACOS_DEVELOPER_ID_P12_BASE64" "$MACOS_DEVELOPER_ID_P12_PASSWORD"
  identity=$(security find-identity -p codesigning -v "$keychain" | awk '/Developer ID Application:/{print $2; exit}')
  entitlements=apps/apple/Config/DeveloperID.entitlements
  codesign --force --options runtime --timestamp --sign "$identity" --keychain "$keychain" \
    --entitlements "$entitlements" "$app/Contents/Helpers/superjlu"
  codesign --force --options runtime --timestamp --sign "$identity" --keychain "$keychain" \
    --entitlements "$entitlements" "$app"
  codesign --verify --deep --strict --verbose=2 "$app"
  status='Developer ID 签名已验证，尚未公证'
fi

if [[ -n "${identity:-}" && -n "${ASC_KEY_P8_BASE64:-}" && -n "${ASC_KEY_ID:-}" && -n "${ASC_ISSUER_ID:-}" ]]; then
  asc_key="$work/AuthKey_$ASC_KEY_ID.p8"
  printf '%s' "$ASC_KEY_P8_BASE64" | base64 -D > "$asc_key"
  notary=(--key "$asc_key" --key-id "$ASC_KEY_ID" --issuer "$ASC_ISSUER_ID")
  ditto -c -k --keepParent "$app" "$work/SuperJLU.zip"
  xcrun notarytool submit "$work/SuperJLU.zip" "${notary[@]}" --wait
  xcrun stapler staple "$app"
  codesign --verify --deep --strict --verbose=2 "$app"
  spctl --assess --type execute --verbose=2 "$app"
  status='Developer ID 签名及 Apple 公证已验证'
fi

ln -s /Applications "$work/stage/Applications"
hdiutil create -volname 'SuperJLU Atlas' -srcfolder "$work/stage" -format UDZO "$dmg"
if [[ -n "${identity:-}" ]]; then
  codesign --timestamp --sign "$identity" --keychain "$keychain" "$dmg"
  codesign --verify --strict --verbose=2 "$dmg"
fi
if [[ -n "${asc_key:-}" ]]; then
  xcrun notarytool submit "$dmg" "${notary[@]}" --wait
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
fi
printf 'status=%s\n' "$status" >> "$GITHUB_OUTPUT"
