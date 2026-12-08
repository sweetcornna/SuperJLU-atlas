#!/bin/bash
set +x
set -euo pipefail
umask 077

source "$(dirname "${BASH_SOURCE[0]}")/release-common.sh"
release_inputs "${1:?用法：release-macos.sh <输出目录>}" macos

identity="$(security find-identity -v -p codesigning | awk '
  /"Developer ID Application: / && index($0, " (" ENVIRON["APPLE_TEAM_ID"] ")\042") {
    print $2
    exit
  }
')"
if [[ -z "$identity" ]]; then
  printf '钥匙串中没有 APPLE_TEAM_ID 对应的 Developer ID Application 签名身份。\n' >&2
  exit 1
fi

xcodegen generate --spec "$apple/project.yml"
time xcodebuild build -project "$apple/SuperJLU.xcodeproj" -scheme SuperJLU-macOS \
  -configuration Release -destination 'generic/platform=macOS' -derivedDataPath "$work/DerivedData" \
  ARCHS='arm64 x86_64' ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=NO \
  ${version[@]+"${version[@]}"} 2>&1 | signing_output

stage="$work/stage"
app="$stage/SuperJLU.app"
cli="$app/Contents/Helpers/superjlu"
dmg="$out/SuperJLU-macOS-universal.dmg"
mkdir -p "$stage"
ditto "$work/DerivedData/Build/Products/Release/SuperJLU.app" "$app"
"$apple/scripts/verify-release-assets.sh" "$app"

for binary in "$cli" "$app"; do
  codesign --force --options runtime --timestamp --sign "$identity" \
    --entitlements "$apple/Config/DeveloperID.entitlements" "$binary" 2>&1 | signing_output
done
lipo -info "$app/Contents/MacOS/SuperJLU"
lipo -info "$cli"
ln -s /Applications "$stage/Applications"
hdiutil create -volname SuperJLU -srcfolder "$stage" -format ULMO "$dmg"
codesign --timestamp --sign "$identity" "$dmg" 2>&1 | signing_output

time xcrun notarytool submit "$dmg" --key "$ASC_KEY_PATH" --key-id "$ASC_KEY_ID" \
  --issuer "$ASC_ISSUER_ID" --wait 2>&1 | signing_output
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
spctl -a -vvv -t install "$dmg" 2>&1 | signing_output
spctl -a -vvv "$app" 2>&1 | signing_output
codesign --verify --deep --strict -vvvv "$app" 2>&1 | signing_output
codesign --verify --strict -vvvv "$dmg" 2>&1 | signing_output
stat -f '%z bytes  %N' "$dmg"
shasum -a 256 "$dmg"
