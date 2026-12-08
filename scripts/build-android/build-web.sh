#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
npm ci
npm run build -w @superjlu/core
node scripts/build-android/web.mjs "$1"
