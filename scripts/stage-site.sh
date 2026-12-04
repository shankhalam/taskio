#!/usr/bin/env bash
# Stage the public website for GitHub Pages.
#
# The repository root is already the deployable layout: index.html is the
# download page and app/ is the installable web app. This script copies just
# those files (plus the legacy worker cleanup) into a clean directory.
#
# Usage: scripts/stage-site.sh [output-directory]   (default: _site)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$ROOT/_site}"

if [[ "$OUT" != /* ]]; then
  OUT="$ROOT/$OUT"
fi

for required in index.html sw.js app/index.html app/manifest.webmanifest app/sw.js; do
  if [[ ! -f "$ROOT/$required" ]]; then
    echo "stage-site: missing $required" >&2
    exit 1
  fi
done

rm -rf "$OUT"
mkdir -p "$OUT"

# Download page at the project root.
cp "$ROOT/index.html" "$OUT/index.html"

# Legacy root-worker cleanup for browsers that installed the old app shell.
cp "$ROOT/sw.js" "$OUT/sw.js"

# The complete installable web app, with its own relative paths and worker.
cp -R "$ROOT/app" "$OUT/app"

# GitHub Pages should serve files verbatim.
touch "$OUT/.nojekyll"

printf 'Staged site in %s\n' "$OUT"
