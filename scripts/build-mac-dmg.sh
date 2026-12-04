#!/usr/bin/env bash
# Build, ad-hoc sign and verify a macOS DMG.
#
# On macOS this uses the native codesign/hdiutil tools. On Linux it uses the
# bundled Rust HFS+/UDIF builder and `rcodesign`, so a usable unsigned-by-Apple
# image can still be produced for CI or a release artifact.
#
# Usage:
#   scripts/build-mac-dmg.sh [arm64|x64]
#
# Environment:
#   RCODESIGN   path to rcodesign on Linux (default: search PATH)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="$(node -p "require('./package.json').version")"
APP_NAME="$(node -p "require('./package.json').build.productName")"
ARCH="${1:-arm64}"

case "$ARCH" in
  arm64) APP_DIR="release/mac-arm64/${APP_NAME}.app" ;;
  x64)   APP_DIR="release/mac/${APP_NAME}.app" ;;
  *)
    echo "Unsupported architecture: $ARCH (use arm64 or x64)" >&2
    exit 2
    ;;
esac

DMG="release/${APP_NAME}-${VERSION}-${ARCH}.dmg"
VOLUME="${APP_NAME} ${VERSION}"
CHECKSUMS="release/SHA256SUMS-mac-${ARCH}.txt"

# 1. Package the .app if it is not already present. Disable electron-builder's
#    signing: we sign explicitly below so the same script works on Linux.
if [ ! -d "$APP_DIR" ]; then
  echo "Packaging ${APP_NAME}.app for ${ARCH}..."
  npx electron-builder --mac --"$ARCH" --dir -c.mac.identity=null
fi

if [ ! -d "$APP_DIR" ]; then
  echo "Missing app bundle: $APP_DIR" >&2
  exit 1
fi

# 2. Every Mach-O in an arm64 app must carry at least an ad-hoc signature or
#    macOS refuses to launch it. On macOS use the system tool; on Linux use
#    rcodesign (https://github.com/indygreg/apple-platform-rs).
if [ "$(uname -s)" = "Darwin" ]; then
  codesign --force --deep --sign - "$APP_DIR"
  codesign --verify --deep --strict "$APP_DIR"
else
  if [ -z "${RCODESIGN:-}" ]; then
    RCODESIGN="$(command -v rcodesign || true)"
  fi
  if [ -z "$RCODESIGN" ] || [ ! -x "$RCODESIGN" ]; then
    echo "rcodesign not found. Set RCODESIGN=/path/to/rcodesign." >&2
    echo "Download: https://github.com/indygreg/apple-platform-rs/releases" >&2
    exit 1
  fi
  "$RCODESIGN" sign "$APP_DIR"
fi

# 3. Build the disk image.
if [ "$(uname -s)" = "Darwin" ]; then
  STAGE="$(mktemp -d "${TMPDIR:-/tmp}/taskio-dmg.XXXXXX")"
  trap 'rm -rf "$STAGE"' EXIT
  ditto "$APP_DIR" "$STAGE/${APP_NAME}.app"
  ln -s /Applications "$STAGE/Applications"
  rm -f "$DMG"
  hdiutil create -quiet -volname "$VOLUME" -srcfolder "$STAGE" \
    -ov -format UDZO "$DMG"
  hdiutil verify "$DMG"
else
  cargo build --release --manifest-path scripts/dmg-builder/Cargo.toml
  rm -f "$DMG"
  scripts/dmg-builder/target/release/taskio-dmg \
    "$APP_DIR" "$DMG" --volume "$VOLUME" --compression zlib

  # Extract once so the HFS+ volume can be checked as well as the DMG itself.
  TMP_IMG="$(mktemp -p release --suffix=.hfs)"
  trap 'rm -f "$TMP_IMG"' EXIT
  scripts/dmg-builder/target/release/udif-verify "$DMG" --extract "$TMP_IMG"
  rm -f "$TMP_IMG"
  trap - EXIT
fi

# 4. Checksum the finished artifact.
if command -v sha256sum >/dev/null 2>&1; then
  (cd release && sha256sum "$(basename "$DMG")" > "$(basename "$CHECKSUMS")")
else
  (cd release && shasum -a 256 "$(basename "$DMG")" > "$(basename "$CHECKSUMS")")
fi

ls -lh "$DMG" "$CHECKSUMS"
