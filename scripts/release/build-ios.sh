#!/bin/bash
set -euo pipefail

source scripts/release/apple-keychain.sh
work=$(mktemp -d "$RUNNER_TEMP/atlas-ios.XXXXXX")
trap clean_apple_signing EXIT
umask 077
archive="$RUNNER_TEMP/SuperJLU.xcarchive"
status='未签名，本次不上传 TestFlight'
signing=(CODE_SIGNING_ALLOWED=NO)

if [[ -n "${APPLE_TEAM_ID:-}" && -n "${ASC_KEY_ID:-}" && -n "${ASC_ISSUER_ID:-}" &&
      -n "${ASC_KEY_P8_BASE64:-}" ]]; then
  create_apple_keychain
  security default-keychain -d user -s "$keychain"
  if [[ -n "${IOS_APPLE_DISTRIBUTION_P12_BASE64:-}" && -n "${IOS_APPLE_DISTRIBUTION_P12_PASSWORD:-}" ]]; then
    import_apple_identity "$IOS_APPLE_DISTRIBUTION_P12_BASE64" "$IOS_APPLE_DISTRIBUTION_P12_PASSWORD"
  fi
  path="$work/AuthKey_$ASC_KEY_ID.p8"
  printf '%s' "$ASC_KEY_P8_BASE64" | base64 -D > "$path"
  signing=(-allowProvisioningUpdates -authenticationKeyPath "$path" -authenticationKeyID "$ASC_KEY_ID"
    -authenticationKeyIssuerID "$ASC_ISSUER_ID" "DEVELOPMENT_TEAM=$APPLE_TEAM_ID")
  status='已归档，将上传 TestFlight'
fi

time xcodebuild archive -project apps/apple/SuperJLU.xcodeproj -scheme SuperJLU-iOS \
  -configuration Release -destination 'generic/platform=iOS' -derivedDataPath "$work/derived" \
  -archivePath "$archive" MARKETING_VERSION="$APPLE_VERSION" CURRENT_PROJECT_VERSION="$GITHUB_RUN_NUMBER" \
  "${signing[@]}"
test -d "$archive/Products/Applications/SuperJLU.app"
test -d "$archive/Products/Applications/SuperJLU.app/PlugIns/SuperJLUWidget.appex"
find "$archive/Products/Applications/SuperJLU.app" -type f -exec stat -f %z {} + \
  | awk '{ bytes += $1 } END { printf "iOS archived app and Widget: %d bytes\n", bytes }'

if [[ -n "${keychain:-}" ]]; then
  tar -czf "$RUNNER_TEMP/SuperJLU-iOS-archive.tar.gz" -C "$RUNNER_TEMP" SuperJLU.xcarchive
  printf 'upload=true\n' >> "$GITHUB_OUTPUT"
fi
printf 'status=%s\n' "$status" >> "$GITHUB_OUTPUT"
