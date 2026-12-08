#!/bin/bash
set +x
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/release-common.sh"
release_inputs "${1:?用法：release-ios.sh <输出目录>}" ios
umask 077

case "${APPLE_UPLOAD:-0}" in
  0) destination=export ;;
  1) destination=upload ;;
  *) printf 'APPLE_UPLOAD 必须是 0（导出）或 1（上传）。\n' >&2; exit 2 ;;
esac

archive="$out/SuperJLU.xcarchive"
auth=(-allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH"
      -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
xcodegen generate --spec "$apple/project.yml"
time xcodebuild archive -project "$apple/SuperJLU.xcodeproj" -scheme SuperJLU-iOS \
  -configuration Release -destination 'generic/platform=iOS' -derivedDataPath "$work/DerivedData" \
  -archivePath "$archive" CODE_SIGN_STYLE=Automatic "DEVELOPMENT_TEAM=$APPLE_TEAM_ID" \
  ${version[@]+"${version[@]}"} "${auth[@]}" 2>&1 | signing_output

"$apple/scripts/verify-release-assets.sh" "$archive/Products/Applications/SuperJLU.app"

options="$work/ExportOptions.plist"
plutil -create xml1 "$options"
plutil -insert method -string app-store-connect "$options"
plutil -insert destination -string "$destination" "$options"
plutil -insert signingStyle -string automatic "$options"
plutil -insert teamID -string "$APPLE_TEAM_ID" "$options"
plutil -insert manageAppVersionAndBuildNumber -bool NO "$options"

time xcodebuild -exportArchive -archivePath "$archive" -exportPath "$out/export" \
  -exportOptionsPlist "$options" "${auth[@]}" 2>&1 | signing_output
if [[ "$destination" == export ]]; then
  ipa="$out/export/SuperJLU.ipa"
  ditto -x -k "$ipa" "$work/verified"
  python3 "$apple/scripts/verify-ios.py" "$work/verified/Payload/SuperJLU.app" 2>&1 | signing_output
  stat -f '%z bytes  %N' "$ipa"
  shasum -a 256 "$ipa"
fi
