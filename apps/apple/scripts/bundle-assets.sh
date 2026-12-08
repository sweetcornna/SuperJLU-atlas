#!/bin/bash
set -euo pipefail

apple="$SRCROOT"
repo="$(cd "$apple/../.." && pwd)"
resources="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
ui="$TARGET_TEMP_DIR/atlas-ui"

# GUI launches of Xcode do not inherit interactive shell PATH additions.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$repo"
node -e 'if (+process.versions.node.split(".")[0] < 26) throw new Error("Apple 构建需要 Node.js 26 或更新版本")'
if [[ ! -d node_modules ]]; then
  echo '请先在仓库根目录执行 npm ci' >&2
  exit 1
fi
rm -rf "$ui"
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
  node scripts/build-apple/core.mjs "$resources/core.iife.js"
  cp -p "$BUILT_PRODUCTS_DIR/superjlu" "$helpers/"
fi
