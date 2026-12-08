#!/bin/bash
set -euo pipefail

source scripts/release/apple-keychain.sh
work=$(mktemp -d "$RUNNER_TEMP/atlas-testflight.XXXXXX")
trap clean_apple_signing EXIT
umask 077
create_apple_keychain
security default-keychain -d user -s "$keychain"
if [[ -n "${IOS_APPLE_DISTRIBUTION_P12_BASE64:-}" && -n "${IOS_APPLE_DISTRIBUTION_P12_PASSWORD:-}" ]]; then
  import_apple_identity "$IOS_APPLE_DISTRIBUTION_P12_BASE64" "$IOS_APPLE_DISTRIBUTION_P12_PASSWORD"
fi
path="$work/AuthKey_$ASC_KEY_ID.p8"
printf '%s' "$ASC_KEY_P8_BASE64" | base64 -D > "$path"
tar -xzf "$RUNNER_TEMP/SuperJLU-iOS-archive.tar.gz" -C "$work"
cat > "$work/export.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>testFlightInternalTestingOnly</key><false/>
</dict>
</plist>
PLIST
plutil -insert teamID -string "$APPLE_TEAM_ID" "$work/export.plist"

build=$(node scripts/release/asc-build.mjs find "$APPLE_VERSION" "$GITHUB_RUN_NUMBER")
if [[ -z "$build" ]]; then
  xcodebuild -exportArchive -archivePath "$work/SuperJLU.xcarchive" -exportPath "$work/export" \
    -exportOptionsPlist "$work/export.plist" -allowProvisioningUpdates \
    -authenticationKeyPath "$path" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID"
fi
node scripts/release/asc-build.mjs configure "$APPLE_VERSION" "$GITHUB_RUN_NUMBER"
