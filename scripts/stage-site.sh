#!/usr/bin/env bash
# Stage the public website for GitHub Pages.
#
# The download page becomes the project root (index.html) and the installable
# web app is published under /app/. Everything else stays out of the artifact.
#
# Usage: scripts/stage-site.sh [output-directory]   (default: _site)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$ROOT/_site}"

if [[ "$OUT" != /* ]]; then
  OUT="$ROOT/$OUT"
fi

for required in website.html index.html manifest.webmanifest sw.js; do
  if [[ ! -f "$ROOT/$required" ]]; then
    echo "stage-site: missing $required" >&2
    exit 1
  fi
done

rm -rf "$OUT"
mkdir -p "$OUT/app"

# Landing page at the project root.
cp "$ROOT/website.html" "$OUT/index.html"

# Installable web app, complete with its own relative paths and service worker.
cp "$ROOT/index.html" "$ROOT/manifest.webmanifest" "$ROOT/sw.js" "$OUT/app/"
cp -R "$ROOT/css" "$ROOT/js" "$ROOT/assets" "$OUT/app/"

# The landing page uses the shared favicon and social preview image.
cp -R "$ROOT/assets" "$OUT/assets"

# GitHub Pages should serve files verbatim.
touch "$OUT/.nojekyll"

printf 'Staged site in %s\n' "$OUT"
