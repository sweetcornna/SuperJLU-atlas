#!/bin/bash
set -euo pipefail

platform="$1"
destination="platform=macOS"
signing=CODE_SIGNING_ALLOWED=NO
if [[ "$platform" == iOS ]]; then
  device=$(xcrun simctl list devices available -j | python3 -c '
import json, sys

runtimes = json.load(sys.stdin)["devices"]
ios = {tuple(map(int, key.split(".iOS-")[1].split("-"))): devices
       for key, devices in runtimes.items() if ".iOS-" in key}
for _, devices in sorted(ios.items(), reverse=True):
    phones = [device for device in devices if device["name"].startswith("iPhone ")]
    if phones:
        print(phones[0]["udid"])
        break
else:
    sys.exit("No available iPhone simulator")
')
  destination="platform=iOS Simulator,id=$device"
  signing=CODE_SIGN_IDENTITY=-
else
  python3 apps/apple/tests/http-fixture.py &
  fixture_pid=$!
  trap 'kill "$fixture_pid"' EXIT
fi

xcodebuild test -project apps/apple/SuperJLU.xcodeproj -scheme "SuperJLU-$platform" \
  -derivedDataPath "$DERIVED_DATA" -destination "$destination" \
  -parallel-testing-enabled NO "$signing"
if [[ "$platform" == macOS ]]; then
  python3 apps/apple/tests/test-cli.py "$DERIVED_DATA/Build/Products/Debug/SuperJLU.app" "$RUNNER_TEMP"
fi
