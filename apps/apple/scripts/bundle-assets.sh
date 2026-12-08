#!/bin/bash
set -euo pipefail

apple="$SRCROOT"
repo="$(cd "$apple/../.." && pwd)"
resources="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
ui="$repo/packages/ui/dist"
core="$repo/packages/core/dist/core.iife.js"

ui_flags=()
if [[ ! -f "$ui/index.html" ]]; then
  ui="$apple/placeholder"
  ui_flags+=(--exclude=/core.iife.js)
fi
if [[ ! -f "$core" ]]; then
  core="$apple/placeholder/core.iife.js"
fi

mkdir -p "$resources/ui"
/usr/bin/rsync -r --delete ${ui_flags[@]+"${ui_flags[@]}"} "$ui/" "$resources/ui/"
cp "$core" "$resources/core.iife.js"
if [[ "$CONFIGURATION" == Debug ]]; then
  mkdir -p "$resources/testpage"
  /usr/bin/rsync -r --delete "$apple/testpage/" "$resources/testpage/"
fi

if [[ "$PLATFORM_NAME" == macosx ]]; then
  helpers="$TARGET_BUILD_DIR/$CONTENTS_FOLDER_PATH/Helpers"
  mkdir -p "$helpers"
  cp -p "$BUILT_PRODUCTS_DIR/superjlu" "$helpers/"
fi
