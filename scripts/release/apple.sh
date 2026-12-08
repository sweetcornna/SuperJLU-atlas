#!/bin/bash
set +x
set -euo pipefail
umask 077

source "$(dirname "${BASH_SOURCE[0]}")/apple-keychain.sh"
platform="$1"
mkdir -p "$2"
out="$(cd "$2" && pwd)"
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/atlas-$platform.XXXXXX")"
trap clean_apple_signing EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export TMPDIR="$work"

apple=apps/apple
stem="SuperJLU-${RELEASE_VERSION:?}"
archive="$work/SuperJLU.xcarchive"
export APPLE_BUILD_NUMBER="${APPLE_BUILD_NUMBER:-${GITHUB_RUN_NUMBER:?}}"
version=("MARKETING_VERSION=${APPLE_VERSION:?}" "CURRENT_PROJECT_VERSION=$APPLE_BUILD_NUMBER")

prepare_signing() {
  apple_asc_key
  local p12="${APPLE_SIGNING_P12_PATH:-$work/signing.p12}"
  if [[ -z "${APPLE_SIGNING_P12_PATH:-}" ]]; then
    printf '%s' "${APPLE_SIGNING_P12_BASE64:?}" | base64 -D > "$p12"
  fi
  create_apple_keychain "$p12" "${APPLE_SIGNING_P12_PASSWORD:?}"
  local intermediate=DeveloperIDG2CA.cer
  if [[ "$platform" == ios ]]; then intermediate=AppleWWDRCAG3.cer; fi
  curl -fsSL "https://images.apple.com/certificateauthority/$intermediate" -o "$work/$intermediate"
  security import "$work/$intermediate" -k "$keychain" >/dev/null
}

# Adapt only the signed iOS build and export commands. The Apple script owns
# archive creation, export, and verification of the app and Widget.
xcodebuild() {
  local operation="$1" options
  local args=()
  shift
  while (( $# )); do
    case "$1" in
      -allowProvisioningUpdates|CODE_SIGN_STYLE=Automatic) shift ;;
      -authenticationKeyPath|-authenticationKeyID|-authenticationKeyIssuerID) shift 2 ;;
      -exportOptionsPlist) options="$2"; args+=("$1" "$2"); shift 2 ;;
      *) args+=("$1"); shift ;;
    esac
  done
  if [[ "$operation" == archive ]]; then
    args+=(-xcconfig "$ATLAS_IOS_SIGNING/signing.xcconfig")
  else
    plutil -replace signingStyle -string manual "$options"
    plutil -insert signingCertificate -string "$ATLAS_IOS_CERTIFICATE" "$options"
    plutil -insert provisioningProfiles -json "$(cat "$ATLAS_IOS_SIGNING/profiles.json")" "$options"
  fi
  command xcodebuild "$operation" "${args[@]}"
}

if [[ -n "${APPLE_SIGNING_P12_BASE64:-}${APPLE_SIGNING_P12_PATH:-}" ]]; then
  prepare_signing
  if [[ "$platform" == ios ]]; then
    export ATLAS_IOS_SIGNING="$work"
    ATLAS_IOS_CERTIFICATE=$(security find-identity -v -p codesigning "$keychain" | awk '/"Apple Distribution: / {print $2; exit}')
    : "${ATLAS_IOS_CERTIFICATE:?临时钥匙串缺少 Apple Distribution 签名身份}"
    export ATLAS_IOS_CERTIFICATE
    node scripts/release/asc-profiles.mjs "$ATLAS_IOS_CERTIFICATE" "$work"
    directory="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
    mkdir -p "$directory"
    for profile in "$work"/*.mobileprovision; do
      destination="$directory/${profile##*/}"
      if [[ ! -e "$destination" ]]; then
        cp "$profile" "$destination"
        installed_profiles+=("$destination")
      fi
    done
    export -f xcodebuild
    APPLE_UPLOAD=0 "$apple/scripts/release-ios.sh" "$work"
    mv "$work/export/SuperJLU.ipa" "$out/$stem-iOS.ipa"
    status='App Store 分发签名已验证'
    if [[ -n "${GITHUB_OUTPUT:-}" ]]; then printf 'signed=true\n' >> "$GITHUB_OUTPUT"; fi
  else
    "$apple/scripts/release-macos.sh" "$work"
    mv "$work/SuperJLU-macOS-universal.dmg" "$out/$stem-macOS-universal.dmg"
    status='Developer ID 签名及 Apple 公证已验证'
  fi
else
  # Dry runs still build and check both release bundles on the native toolchain.
  xcodegen generate --spec "$apple/project.yml"
  project="$apple/SuperJLU.xcodeproj"
  if [[ "$platform" == ios ]]; then
    time command xcodebuild archive -project "$project" -scheme SuperJLU-iOS -configuration Release \
      -destination 'generic/platform=iOS' -derivedDataPath "$work/DerivedData" -archivePath "$archive" \
      CODE_SIGNING_ALLOWED=NO "${version[@]}"
    app="$archive/Products/Applications/SuperJLU.app"
    "$apple/scripts/verify-release-assets.sh" "$app"
    test -d "$app/PlugIns/SuperJLUWidget.appex"
    ditto -c -k --keepParent "$archive" "$out/$stem-iOS.xcarchive.zip"
    status='未签名的 App 和 Widget 归档'
  else
    time command xcodebuild build -project "$project" -scheme SuperJLU-macOS -configuration Release \
      -destination 'generic/platform=macOS' -derivedDataPath "$work/DerivedData" \
      ARCHS='arm64 x86_64' ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=NO "${version[@]}"
    mkdir -p "$work/stage"
    app="$work/stage/SuperJLU.app"
    ditto "$work/DerivedData/Build/Products/Release/SuperJLU.app" "$app"
    "$apple/scripts/verify-release-assets.sh" "$app"
    lipo -info "$app/Contents/MacOS/SuperJLU"
    lipo -info "$app/Contents/Helpers/superjlu"
    ln -s /Applications "$work/stage/Applications"
    hdiutil create -volname SuperJLU -srcfolder "$work/stage" -format ULMO "$out/$stem-macOS-universal.dmg"
    status='未签名、未公证'
  fi
fi

wc -c "$out"/"$stem"*
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then printf 'status=%s\n' "$status" >> "$GITHUB_OUTPUT"; fi
