# Taskio

A private, offline-first, all-in-one productivity suite built with plain HTML, CSS and modern JavaScript. Taskio runs entirely on your device: there is no account, no server, no telemetry and no cloud sync.

Designed and developed by **Shan Khalam**.

![Taskio](app/assets/icons/icon-192.png)

## What is inside

| Module | What it does |
| --- | --- |
| **Dashboard** | A focused welcome view with today’s tasks, upcoming events, key stats and optional widgets. |
| **Action Tracker** | Commitments and follow-ups with status, priority, labels, comments, attachments, reminders, CSV export and a detail timeline. |
| **Expense Tracker** | Accounts, income/expense transactions, categories, monthly budgets, recurring entries, charts and CSV/XLS/PDF export. |
| **Password Manager** | Encrypted credential vault with a master password, generator, strength meter, folders, rotation alerts, clipboard clearing and auto-lock. |
| **To-Do** | Multiple lists, subtasks, priorities, tags, recurrence, reminders, calendar and list views. |
| **Kanban Board** | Multiple boards, custom columns, drag-and-drop cards, checklists, labels, due dates and archiving. |
| **Notes** | Rich-text editor with folders, tags, pinning, autosave, attachments and Markdown/TXT/HTML/PDF export. |
| **Bookmarks** | Folders, tags, favourites, favicon lookup, duplicate detection and HTML/JSON import-export. |
| **Calendar Notes** | Month, week and day views; events, date notes, recurrence, colour categories and To-Do/Action integration. |
| **FileBox** | A separately encrypted file safe with folders, drag-and-drop import, previews, recycle bin and encrypted backups. |
| **Utility Prints** | 34 printable office templates across finance, HR, business, operations, planning, events and labels. |
| **Settings** | Appearance, profile, regional formats, notifications, security, backup/restore, storage, shortcuts and about. |

Every visible control is wired up. There are no placeholder screens.

## Quick start (web)

Taskio uses native ES modules, so it must be served over HTTP. Opening `app/index.html` from the filesystem will not work.

```bash
# from the project root
python3 -m http.server 8080
# website: http://localhost:8080/
# web app: http://localhost:8080/app/
```

Or use any static server:

```bash
npx serve .
```

The first launch seeds two accounts, two task lists, a Kanban board and a welcome note so the interface is not empty. Delete them whenever you like.

### Install as an app (PWA)

Serve over HTTPS (or `localhost`), open Taskio at `/app/` in a Chromium-based browser, and use **Install app** in the address bar or in **Settings → About Taskio**. A service worker caches the app shell so it keeps working offline. Your data is already local and is not cached by the service worker.

### Website and GitHub Pages

The repository root is the public site. `index.html` is a standalone download page: one file, inline CSS and JavaScript, no build step. It describes the app, the modules and the privacy model, and its buttons link to the latest GitHub release assets. The installable web app lives in `app/`.

That layout works with either GitHub Pages mode:

- **Deploy from a branch** → `main` / `(root)`: the website is served at `/` and the app at `/app/`.
- **GitHub Actions**: the included `pages.yml` workflow stages the same layout.

- Website: `https://<user>.github.io/<repo>/`
- Web app: `https://<user>.github.io/<repo>/app/`

To preview the exact deployment locally:

```bash
npm run stage:site     # writes _site/
npm run preview:site   # stages and serves http://localhost:8080
```

You can also deploy manually by copying `index.html`, `sw.js` (legacy worker cleanup) and `app/` to any static host. The app uses relative paths, so it works from a subpath.

## Desktop app (Electron + SQLite)

The desktop build uses the same renderer, served through a privileged `app://` scheme, with a local SQLite database via `better-sqlite3`. The renderer never receives Node.js access; a narrow preload bridge exposes validated database operations only.

```bash
npm install          # installs Electron, better-sqlite3 and build tooling
npm start            # run the desktop app
npm run dev          # run with DevTools enabled
```

### Installers

Tagged releases publish native installers built on GitHub Actions:

| Platform | Files |
| --- | --- |
| Windows | `Taskio-<version>-Setup-x64.exe` (NSIS installer), `Taskio-<version>-Portable-x64.exe`, and `Taskio-<version>-win-x64-portable.zip` (Linux cross-build) |
| Linux | `Taskio-<version>-amd64.deb` and `Taskio-<version>-x86_64.AppImage` |
| macOS | `Taskio-<version>-x64.dmg`, `Taskio-<version>-arm64.dmg` and matching `.zip` archives |

Download them from the repository's **Releases** page, then verify `SHA256SUMS.txt`. Builds are unsigned unless signing secrets are configured, so Windows SmartScreen and macOS Gatekeeper may ask for confirmation on first launch.

Install:

- **Windows** — run `Taskio-<version>-Setup-x64.exe`, or use `Taskio-<version>-Portable-x64.exe` without installing. If SmartScreen appears, choose **More info → Run anyway**.
- **Linux (Debian/Ubuntu)** — `sudo apt install ./Taskio-<version>-amd64.deb`, then launch **Taskio** from the menu or run `taskio`. For the AppImage: `chmod +x Taskio-<version>-x86_64.AppImage && ./Taskio-<version>-x86_64.AppImage`.
- **macOS** — open the `.dmg`, drag **Taskio** to **Applications**, then launch it. If Gatekeeper blocks an unsigned build, right-click the app and choose **Open**.

Build locally:

```bash
npm run dist:win          # on Windows: NSIS installer + portable .exe
npm run dist:win:linux    # on Linux: same Windows payload, no Wine required
npm run dist:linux        # AppImage + .deb
npm run dist:mac          # .dmg + .zip (macOS host)
npm run dist:mac:linux    # on Linux: ad-hoc signed .dmg (see docs/build.md)
npm run dist              # current platform
```

Output is written to `release/`. Cross-building for macOS on Linux is supported for ad-hoc, unnotarised images: `scripts/build-mac-dmg.sh` packages the `.app`, signs every Mach-O with [rcodesign](https://github.com/indygreg/apple-platform-rs), builds an HFS+ volume and wraps it in a standard UDIF `.dmg` without `hdiutil`. Windows installers **can** be produced on Linux: `scripts/build-win.sh` packages the app with Electron Builder, swaps `better-sqlite3` for the official Windows prebuild (cross-packaging otherwise leaves a Linux `.node` file in the payload), and compiles the NSIS installer with the `makensis` binary that Electron Builder already downloads. No Wine is needed. On minimal Linux systems where Electron Builder's bundled `fpm` cannot run, use `npm run pack:linux && npm run dist:deb` to assemble the `.deb` with the included Python script.

Native module prerequisites for `better-sqlite3`: Python 3, `make` and a C++ toolchain (`build-essential` on Debian/Ubuntu, Xcode Command Line Tools on macOS, Visual Studio Build Tools on Windows). `npm install` runs `electron-builder install-app-deps` to rebuild the module for the bundled Electron version.

## Project structure

```text
Taskio/
├── index.html                 Download website (inline CSS/JS)
├── sw.js                      Legacy root-worker cleanup
├── app/                       Installable web app + Electron renderer
│   ├── index.html             App shell
│   ├── manifest.webmanifest   PWA manifest
│   ├── sw.js                  Offline service worker
│   ├── css/
│   │   ├── base.css           Tokens, reset, typography, boot splash
│   │   ├── layout.css         Sidebar, topbar, responsive layout, preferences
│   │   ├── components.css     Buttons, cards, modals, menus, forms, toasts
│   │   ├── modules.css        Module-specific layouts
│   │   └── print.css          Print-only rules and paper sizes
│   ├── js/
│   │   ├── app.js             Bootstrap, shell wiring, shortcuts, PWA
│   │   ├── core/
│   │   │   ├── utils.js       Dates, money, strings, HTML sanitising, helpers
│   │   │   ├── crypto.js      PBKDF2 + AES-GCM, password generation/strength
│   │   │   ├── db.js          IndexedDB/SQLite adapters and schema
│   │   │   ├── store.js       In-memory cache, settings, events, first-run seed
│   │   │   ├── ui.js          Modals, toasts, forms, confirmations, badges
│   │   │   ├── router.js      Hash router with cleanup and query parsing
│   │   │   ├── theme.js       Theme and accent handling
│   │   │   ├── icons.js       Inline SVG icon set
│   │   │   ├── charts.js      Dependency-free SVG charts
│   │   │   ├── search.js      Command palette and secure search providers
│   │   │   └── backup.js      JSON/encrypted backup, restore, storage summary
│   │   └── modules/           One file per module
│   └── assets/icons/          SVG and PNG app icons
├── electron/
│   ├── main.js                Window, app:// protocol, SQLite IPC, menu
│   └── preload.js             contextBridge database API
├── scripts/
│   ├── build-deb.py           Dependency-free Debian package builder
│   ├── build-win.sh           Wine-free Windows installer/portable build
│   ├── build-mac-dmg.sh       Ad-hoc signed macOS DMG build (macOS or Linux)
│   ├── stage-site.sh          Stage the website and web app for GitHub Pages
│   └── dmg-builder/           Rust HFS+/UDIF builder for Linux (vendored udif)
├── .github/workflows/
│   ├── ci.yml                 Tests and syntax checks
│   ├── pages.yml              Website and web app deployment
│   └── release.yml            Native installers and GitHub Releases
├── build/icon.png             Installer icon
├── tests/                     Crypto, site and headless smoke tests
└── docs/                      Architecture, schema, security, build, testing
```

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl/⌘ + K` | Search everything |
| `Ctrl/⌘ + J` | Cycle light → dark → system theme |
| `Ctrl/⌘ + B` | Collapse or expand the sidebar |
| `Ctrl/⌘ + N` | Create an item in the current module |
| `Ctrl/⌘ + P` | Print the current Utility Prints document |
| `Ctrl/⌘ + S` | Save the current Utility Prints document |
| `Esc` | Close the topmost dialog |
| `?` | Open the shortcut list |

## Security at a glance

- Password Manager and FileBox have **separate master passwords**. Master passwords are never stored, logged or included in backups.
- Keys are derived with **PBKDF2-HMAC-SHA-256, 310,000 iterations**, and data is sealed with **AES-256-GCM** using a fresh random IV per record.
- Vault metadata stores only a random salt and a verifier ciphertext, which allows password verification without storing the password.
- FileBox encrypts file names, folder names and file bytes before they reach IndexedDB or SQLite.
- Vaults auto-lock after inactivity (configurable) and can be locked instantly from the topbar, Settings, or the profile menu.
- Copied passwords can be cleared from the clipboard automatically.
- Backups are manual and portable. Encrypted `.taskio` backups use a separate passphrase and PBKDF2 + AES-256-GCM.
- There is **no recovery path** if a master password is lost. That is a deliberate consequence of never storing it.

Read [docs/security.md](docs/security.md) for the full model and threat boundaries.

## Data and backups

Web data lives in IndexedDB under the database name `taskio`. The desktop app stores the same records in `taskio.db` inside Electron's user-data directory. Settings are stored in the same database, not in `localStorage` (only theme and accent are mirrored to `localStorage` so the first paint is correct).

Use **Settings → Backup & restore** to download a plain JSON backup or an encrypted `.taskio` backup. Restore supports merge or replace. Encrypted Password Manager and FileBox records are included in ciphertext form; their master passwords are never included. See [docs/backup.md](docs/backup.md).

## Testing

```bash
npm test             # cryptography + headless app smoke tests
npm run test:crypto  # crypto only
npm run test:smoke   # boot every module in jsdom
```

The smoke test bundles the real application, boots it against a fake IndexedDB, visits every module and every Settings section, and fails on uncaught runtime errors. The crypto tests cover vault creation, unlock, wrong passwords, tamper detection, byte encryption, encrypted backups, password generation and strength scoring.

For manual verification, serve the app and walk through [docs/testing.md](docs/testing.md).

## Browser support

Taskio targets current evergreen browsers: Chrome/Edge 100+, Firefox 100+, and Safari 16+. It requires ES modules, IndexedDB, Web Crypto (`crypto.subtle`) and `structuredClone`. Web Crypto requires a secure context: `https://` or `http://localhost`.

## Known limitations

- Browser storage can be cleared by the browser or the user. Keep backups; use the desktop app or request persistent storage in **Settings → Storage & data** for stronger retention.
- Printing uses the browser's print dialog. Choose “Save as PDF” to create a PDF.
- Bookmark metadata fetching is best-effort and subject to the target site's CORS policy.
- Reminders are in-app while Taskio is open, plus optional browser notifications if permission is granted. There is no background push service.
- The security implementation is careful and uses standard primitives, but this project has not undergone an independent security audit.

## License

MIT. See the `license` field in `package.json`.

## Developer

**Shan Khalam** — design, development and maintenance.
