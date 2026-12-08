#!/bin/bash
set -euo pipefail

apple="$SRCROOT"
repo="$(cd "$apple/../.." && pwd)"
resources="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
ui="$TARGET_TEMP_DIR/atlas-ui"

# GUI launches of Xcode do not inherit interactive shell PATH additions.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$repo"
npm ci
npm run build -w @superjlu/core
node scripts/build-apple/ui.mjs "$ui" "$CONFIGURATION"

mkdir -p "$resources/ui"
/usr/bin/rsync -r --delete "$ui/" "$resources/ui/"
if [[ "$CONFIGURATION" == Debug ]]; then
  mkdir -p "$resources/testpage"
  /usr/bin/rsync -r --delete "$apple/testpage/" "$resources/testpage/"
fi

if [[ "$PLATFORM_NAME" == macosx ]]; then
  helpers="$TARGET_BUILD_DIR/$CONTENTS_FOLDER_PATH/Helpers"
  mkdir -p "$helpers"
  cp packages/core/dist/core.iife.js "$resources/core.iife.js"
  cp -p "$BUILT_PRODUCTS_DIR/superjlu" "$helpers/"
fi
