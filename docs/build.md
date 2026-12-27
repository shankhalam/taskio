# Building and packaging

## Web build

There is no build step. The repository is the web app.

```bash
python3 -m http.server 8080
# or
npx serve .
```

Requirements:

- Serve over HTTP. `file://` will not load ES modules.
- Use HTTPS or `localhost` so Web Crypto and service workers are available.
- All asset paths are relative, so the app works from a subdirectory (for example GitHub Pages project sites).

### Website and GitHub Pages

`index.html` is the public download page. It is fully standalone: styles, icons and script are inline, and there is no build step. Download buttons point at GitHub release assets and use the GitHub API to pick the current release version, file sizes and exact URLs; if the API is unavailable they fall back to the latest release page.

The repository is already laid out as a deployable site:

- `index.html` — the download page at `/`.
- `app/` — the installable web app at `/app/`, with `manifest.webmanifest`, `sw.js`, `css/`, `js/` and `assets/`.
- `sw.js` — a one-time cleanup worker for browsers that installed the old root-scoped app.

Either GitHub Pages mode works:

- **Deploy from a branch** → `main` / `(root)`: no workflow needed; the layout above is served directly.
- **GitHub Actions**: `.github/workflows/pages.yml` runs `scripts/stage-site.sh` on every push to `main` (or `master`) and deploys the same layout.

To deploy with Actions:

1. Push the repository to GitHub.
2. Open **Settings → Pages**.
3. Set **Source** to **GitHub Actions**.
4. Push to `main`, or run **Actions → Deploy website → Run workflow**.
5. Visit `https://<user>.github.io/<repo>/` for the site, or `/app/` for the web app.

Stage the same layout locally with `npm run stage:site`, or stage and serve it with `npm run preview:site`. Electron sources, tests, build scripts and `release/` are not deployed.

`manifest.webmanifest`, `sw.js` and `assets/icons/*` use relative paths, so the app also works from the `/app/` subpath. The service worker scope is the app directory.

### Cache updates

When you change app files, bump `VERSION` in `app/sw.js`. The new worker installs, caches the new shell and shows a “new version is ready” toast. Old `taskio-*` caches are deleted on activation.

## Desktop prerequisites

- Node.js 20+
- npm 10+
- Python 3, `make`, and a C++ toolchain for `better-sqlite3`
  - Debian/Ubuntu: `sudo apt install build-essential python3`
  - Fedora: `sudo dnf groupinstall "Development Tools"`
  - macOS: `xcode-select --install`
  - Windows: Visual Studio Build Tools with the C++ workload

## Install

```bash
npm install
```

This installs Electron, `better-sqlite3`, `electron-builder` and test tooling. The `postinstall` script runs `electron-builder install-app-deps`, which rebuilds native modules against the bundled Electron ABI.

If `better-sqlite3` fails to rebuild:

```bash
npm rebuild better-sqlite3 --build-from-source
# or
npx electron-rebuild -f -w better-sqlite3
```

## Run

```bash
npm start        # production-like run
npm run dev      # same, with DevTools enabled
```

The database is created at:

- Linux: `~/.config/Taskio/taskio.db`
- macOS: `~/Library/Application Support/Taskio/taskio.db`
- Windows: `%APPDATA%\Taskio\taskio.db`

The exact path is shown in **File → Open data folder** and in the Help → About dialog.

## Package installers

```bash
npm run pack        # unpacked app directory (quick check)
npm run dist        # current platform
npm run dist:win    # NSIS installer + portable x64
npm run dist:linux  # AppImage + .deb
npm run dist:mac    # .dmg + .zip
```

Artifacts are written to `release/`.

Configured targets:

| Platform | Targets |
| --- | --- |
| Windows | NSIS installer (x64, arm64), portable x64 |
| Linux | AppImage x64, `.deb` x64 |
| macOS | DMG and ZIP (x64, arm64) |

Installer icon: `build/icon.png` (512×512 PNG) plus `build/icon.ico` for the NSIS installer and shortcuts. Electron Builder generates platform-specific formats from the PNG on native runners; the committed `.ico` lets the Linux cross-build brand the installer without image tooling.

### Debian package without fpm

Electron Builder normally builds `.deb` files through its bundled `fpm`/Ruby runtime. On minimal or sandboxed Linux systems that runtime can fail with:

```text
ruby: error while loading shared libraries: libcrypt.so.1
```

Taskio ships a dependency-free fallback that assembles a valid `.deb` (ar container, `control.tar.xz`, `data.tar.xz`) with the Python standard library:

```bash
npm run pack:linux     # creates release/linux-unpacked
npm run dist:deb       # creates release/Taskio-<version>-amd64.deb
```

The script installs the app to `/opt/Taskio`, adds `/usr/bin/taskio`, a desktop entry and a 512×512 icon. It is also what the Linux CI job uses, so release packages are reproducible even when `fpm` is unavailable.

Both tarballs are written in **GNU tar format**. Python's default PAX format emits extended headers for long paths, and `dpkg` rejects those with:

```text
corrupted filesystem tarfile in package archive: unsupported PAX tar header type 'x'
```

If you modify the builder, keep `format=tarfile.GNU_FORMAT` and rebuild with `npm run dist:deb`.

### Windows installer on Linux without Wine

Electron Builder can package a Windows app directory on Linux, but its NSIS and `rcedit` steps normally require Wine. Taskio ships a Wine-free path:

```bash
./scripts/build-win.sh
```

The script:

1. Runs `electron-builder --win --x64 --dir` with `win.signAndEditExecutable=false`.
2. Replaces the cross-compiled Linux `better_sqlite3.node` with the official Windows prebuild for the bundled Electron ABI using `prebuild-install` (`--runtime electron --platform win32 --arch x64`).
3. Fails the build if any `.node`, `.dll` or `.exe` in the payload is still a Linux ELF binary.
4. Compiles `scripts/installer.nsi` with the Linux `makensis` that Electron Builder downloads into its cache (or a system `makensis`), using `build/icon.ico`.
5. Writes `release/Taskio-<version>-Setup-x64.exe` and `release/Taskio-<version>-win-x64-portable.zip`, then `release/SHA256SUMS-win.txt`.

Cross-packaging without step 2 produces an installer whose SQLite module is a Linux ELF, which fails on Windows at first database access. Keep the native-module check in place when changing dependencies.

Verify a cross-built installer before publishing:

```bash
7z l release/Taskio-<version>-Setup-x64.exe
7z x -o/tmp/taskio-win release/Taskio-<version>-Setup-x64.exe
file /tmp/taskio-win/resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node
# must report: PE32+ executable ... (DLL), x86-64
```

Use 7-Zip 22+ to inspect NSIS 3 installers; older bundled copies (for example 16.02) report “Can not open the file as archive” even for valid installers. The `.exe` itself is still best smoke-tested on a real Windows machine or VM.

### macOS DMG on Linux without `hdiutil`

Electron Builder can unpack a macOS `.app` on Linux, but it cannot sign it or create a DMG. Taskio ships a cross-platform fallback:

```bash
npm run dist:mac:linux             # arm64
npm run dist:mac:linux -- x64      # Intel
./scripts/build-mac-dmg.sh arm64   # same, directly
```

On macOS the script uses the native tools:

1. `electron-builder --mac --<arch> --dir -c.mac.identity=null` (only if the app bundle is missing).
2. `codesign --force --deep --sign -` to apply an ad-hoc signature.
3. `hdiutil create -format UDZO` and `hdiutil verify`.

On Linux it uses the Rust helper in `scripts/dmg-builder`. Prerequisites: Rust 1.85+ (the vendored crate uses edition 2024), a C linker (`build-essential` on Debian/Ubuntu) and `rcodesign`.

1. Packages the app with Electron Builder. The `better-sqlite3` prebuild is already a Mach-O for the target architecture.
2. Signs the bundle recursively with `rcodesign` (set `RCODESIGN=/path/to/rcodesign`). Ad-hoc signing is mandatory on Apple Silicon.
3. Creates an HFS+ volume with `fs-mac`, materialises the 14 framework symlinks, sets executable bits and marks `Taskio.app` as a bundle.
4. Wraps the volume in a **standard** UDIF container with `udif`, writes an `/Applications` shortcut, and compresses with zlib.
5. Extracts the finished image and runs the HFS+ `fsck` implementation, then writes `release/SHA256SUMS-mac-<arch>.txt`.

`udif` 0.4.2 writes the koly master checksum where the 120-byte `Reserved1` field belongs, which makes `7-Zip` report `Headers Error` and macOS reject the image. `scripts/dmg-builder/vendor/udif` is the upstream crate with that layout corrected; see `vendor/udif/PATCHES.md`.

Verify on Linux:

```bash
scripts/dmg-builder/target/release/udif-verify \
  release/Taskio-<version>-arm64.dmg --extract /tmp/taskio.hfs
7z l release/Taskio-<version>-arm64.dmg
```

Extract the app and compare hashes, symlinks and modes before publishing. `udif-verify` prints the partition table, checks the block map/checksums, extracts the HFS+ volume and reports fsck errors.

These cross-built images are **ad-hoc signed, not notarised**. Gatekeeper will warn on first launch; users can right-click → **Open**, or run:

```bash
xattr -dr com.apple.quarantine /Applications/Taskio.app
```

For public distribution, build and notarise on macOS with the signing secrets below. The cross-build is intended for CI artifacts, internal testing and users who accept the Gatekeeper prompt.

## Continuous integration

`.github/workflows/ci.yml` runs on pushes and pull requests:

- installs dependencies without running native/Electron postinstall scripts
- syntax-checks every file in `app/js/` and `electron/`
- runs `npm test` (crypto and full-application smoke tests)

## Publishing a release

`.github/workflows/release.yml` builds installers on native runners and attaches them to a GitHub Release.

1. Bump `version` in `package.json`, the About version in `app/js/modules/settings.js`, `APP_VERSION` in `app/js/app.js`, `VERSION` in `app/sw.js`, and the website release/checksum copy in `index.html`.
2. Commit the change.
3. Tag and push:

```bash
git tag v2.0.1
git push origin v2.0.1
```

The workflow runs the tests first, then builds:

| Runner | Output |
| --- | --- |
| `windows-latest` | `Taskio-<version>-Setup-x64.exe` (NSIS installer) and `Taskio-<version>-Portable-x64.exe` |
| `ubuntu-latest` | `Taskio-<version>-x86_64.AppImage` and `Taskio-<version>-amd64.deb` |
| `macos-latest` | `Taskio-<version>-x64.dmg`, `Taskio-<version>-arm64.dmg` and ZIP archives |

It then publishes a release containing every artifact plus `SHA256SUMS.txt`. You can also start a build manually from **Actions → Release → Run workflow** and supply a tag.

Builds are unsigned by default (`CSC_IDENTITY_AUTO_DISCOVERY=false`). Add the signing secrets described below to remove SmartScreen and Gatekeeper warnings.

## Code signing

Unsigned builds trigger SmartScreen/Gatekeeper warnings.

- **Windows**: provide a code-signing certificate via `CSC_LINK` / `CSC_KEY_PASSWORD` or electron-builder's `win.certificateFile` settings.
- **macOS**: set `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` for signing and notarisation. Hardened runtime is enabled in `package.json`.
- **Linux**: AppImage and `.deb` do not require signing for local use. Distribute checksums if you publish them.

Build signed/notarised macOS artifacts on macOS. An ad-hoc, unnotarised `.dmg` can be cross-built on Linux with `scripts/build-mac-dmg.sh` for testing; Apple's signing and notarisation services still require a macOS host and Developer ID credentials. Windows artifacts can be cross-built on Linux with `scripts/build-win.sh` (no Wine); native Windows runners remain the reference build.

## Architecture notes

- `main` process: `electron/main.js`
- Preload bridge: `electron/preload.js`
- Renderer: the same `app/index.html`, `app/css/` and `app/js/` used by the web app
- Renderer URL: `app://taskio/index.html`
- Database: one SQLite table, `records(store, id, data, updated_at)`

The renderer is sandboxed with context isolation. Do not enable `nodeIntegration`; all database access goes through the preload bridge.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Blank window | Run `npm run dev` and check DevTools. Confirm `electron/main.js` exists and `main` in `package.json` points to it. |
| `better-sqlite3` ABI error | Re-run `npm install` or `npx electron-rebuild -f -w better-sqlite3`. |
| `ERR_FILE_NOT_FOUND` for modules | The web app must be served over HTTP, not opened via `file://`. |
| Vault will not unlock | The master password is case-sensitive and cannot be recovered. Restore an older backup only if you know its master password. |
| Service worker serves stale files | Bump `VERSION` in `app/sw.js`, reload twice, or unregister the worker in DevTools. |
| Installer build fails on Linux | Install `rpm`/`fakeroot`/`dpkg` tooling as prompted by electron-builder, or use `npm run pack:linux && npm run dist:deb` to build the `.deb` without `fpm`. For Windows, run `./scripts/build-win.sh`. |
| Windows build fails with `wine is required` | Do not run `electron-builder --win` directly on Linux. `scripts/build-win.sh` packages with `signAndEditExecutable=false` and compiles NSIS with the bundled `makensis` instead. |
| Windows app crashes on first database access | The payload contains a Linux `.node` module. Re-run `./scripts/build-win.sh`; it swaps in the Windows `better-sqlite3` prebuild and rejects ELF files. |
| `corrupted filesystem tarfile in package archive` | The `.deb` was built with PAX tar headers. Rebuild with `npm run pack:linux && npm run dist:deb`; the bundled script uses GNU format. |
