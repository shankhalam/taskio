#!/usr/bin/env bash
# Build the Windows installer and portable ZIP on Linux without Wine.
#
# electron-builder creates release/win-unpacked, then the Linux makensis that
# electron-builder already downloaded compiles scripts/installer.nsi.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="$(node -p "require('./package.json').version")"
APP_NAME="$(node -p "require('./package.json').build.productName")"
UNPACKED="release/win-unpacked"
OUT="release/${APP_NAME}-${VERSION}-Setup-x64.exe"
ZIP="release/${APP_NAME}-${VERSION}-win-x64-portable.zip"
ICON="build/icon.ico"

# 1. Package the Windows app. Resource editing needs Wine, so skip it; the
#    installer and shortcuts carry the branded icon instead.
npx electron-builder --win --x64 --dir -c.win.signAndEditExecutable=false

# 1b. Cross-packaging on Linux leaves host-native modules behind: @electron/rebuild
#     compiles better-sqlite3 as a Linux ELF, which Windows cannot load. Replace
#     it with the official Windows prebuild for this Electron ABI, then make sure
#     no other ELF binaries slipped into the payload.
ELECTRON_VERSION="$(node -p "require('./node_modules/electron/package.json').version")"
SQLITE_DIR="$UNPACKED/resources/app.asar.unpacked/node_modules/better-sqlite3"

if [ -d "$SQLITE_DIR" ]; then
  PREBUILD_INSTALL="$ROOT/node_modules/.bin/prebuild-install"
  [ -x "$PREBUILD_INSTALL" ] || PREBUILD_INSTALL="npx prebuild-install"

  ( cd "$SQLITE_DIR" && "$PREBUILD_INSTALL" \
      --runtime electron \
      --target "$ELECTRON_VERSION" \
      --platform win32 \
      --arch x64 )
fi

NATIVE_MODULE="$SQLITE_DIR/build/Release/better_sqlite3.node"
if [ ! -f "$NATIVE_MODULE" ]; then
  echo "Missing Windows native module: $NATIVE_MODULE" >&2
  exit 1
fi
if ! file -b "$NATIVE_MODULE" | grep -q 'PE32+'; then
  echo "Native module is not a Windows PE binary: $(file -b "$NATIVE_MODULE")" >&2
  exit 1
fi

BAD_ELF="$(find "$UNPACKED" -type f \( -name '*.node' -o -name '*.dll' -o -name '*.exe' \) \
  -exec sh -c 'file -b "$1" | grep -q ELF && printf "%s\n" "$1"' _ {} \;)"
if [ -n "$BAD_ELF" ]; then
  echo "Linux ELF binaries found in the Windows payload:" >&2
  printf '%s\n' "$BAD_ELF" >&2
  exit 1
fi

# 2. Ensure an installer icon exists. build/icon.ico is committed, so this is
#    only a fallback for a fresh checkout that removed it.
if [ ! -f "$ICON" ]; then
  if command -v ffmpeg >/dev/null 2>&1; then
    ffmpeg -hide_banner -loglevel error -y -i build/icon.png \
      -vf "scale=256:256:flags=lanczos" "$ICON"
  else
    echo "Missing $ICON and ffmpeg is not installed." >&2
    exit 1
  fi
fi

# 3. Locate the Linux makensis bundled with electron-builder, or a system one.
find_makensis() {
  local root candidate
  for root in \
    "${HOME}/.cache/electron-builder" \
    "${HOME}/.var/app/ai.opencode.opencode/cache/electron-builder" \
    "${HOME}/.config/electron-builder"; do
    [ -d "$root" ] || continue
    candidate="$(find "$root" -path '*/linux/makensis' -type f -perm -u+x 2>/dev/null | head -n 1)"
    if [ -n "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  if command -v makensis >/dev/null 2>&1; then
    command -v makensis
    return 0
  fi
  return 1
}

MAKENSIS="$(find_makensis || true)"
if [ -z "$MAKENSIS" ]; then
  echo "makensis not found. Install NSIS or run electron-builder once to download it." >&2
  exit 1
fi

# The cached compiler needs NSISDIR pointing at its Include/Stubs tree.
NSIS_ROOT="$(cd "$(dirname "$MAKENSIS")/.." && pwd)"
if [ -d "$NSIS_ROOT/Include" ] && [ -d "$NSIS_ROOT/Stubs" ]; then
  export NSISDIR="$NSIS_ROOT"
fi

# 4. Compile the installer.
"$MAKENSIS" \
  -DPROJECT_ROOT="$ROOT" \
  -DSOURCE_DIR="$ROOT/$UNPACKED" \
  -DOUT_FILE="$ROOT/$OUT" \
  -DICON_FILE="$ROOT/$ICON" \
  -DAPP_VERSION="$VERSION" \
  -DAPP_NAME="$APP_NAME" \
  -DAPP_EXE="${APP_NAME}.exe" \
  "$ROOT/scripts/installer.nsi"

# 5. Portable ZIP with the app at the archive root.
rm -f "$ZIP"
(cd "$UNPACKED" && zip -qr "$ROOT/$ZIP" .)

# 6. Checksums for the Windows artifacts.
(cd release && sha256sum "$(basename "$OUT")" "$(basename "$ZIP")" > SHA256SUMS-win.txt)

ls -lh "$OUT" "$ZIP"
