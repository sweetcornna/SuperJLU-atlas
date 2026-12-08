#!/bin/bash
set -euo pipefail

app="$1"
resources="$app"
if [[ -d "$app/Contents" ]]; then
  resources="$app/Contents/Resources"
  test -s "$resources/core.iife.js"
fi
test -s "$resources/ui/index.html"
test -s "$resources/ui/main.js"
test ! -e "$resources/testpage"
if LC_ALL=C grep -r -a -l -E 'SUPERJLU_SCHOOL_SIMULATOR|__appleSchoolSimulator|__mockHost|--school-simulator-e2e' "$app"; then
  echo 'Apple Release 包含模拟器或测试宿主入口' >&2
  exit 1
fi
echo 'Apple Release 资源检查通过'
