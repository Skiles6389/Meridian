#!/usr/bin/env bash
# Copy Vite build output into the iOS app's www/ bundle folder.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIST="${ROOT}/dist"
WWW="${ROOT}/ios/Dogfight/www"

if [[ ! -f "${DIST}/index.html" ]]; then
  echo "error: ${DIST}/index.html missing — run 'npm run build' first" >&2
  exit 1
fi

rm -rf "${WWW}"
mkdir -p "${WWW}"
cp -R "${DIST}/." "${WWW}/"
# Keep the folder non-empty for git / Xcode even if dist were somehow empty.
test -f "${WWW}/index.html"
echo "Synced ${DIST} -> ${WWW}"
