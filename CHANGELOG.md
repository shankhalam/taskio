# Changelog

All notable changes to Taskio. Versions follow [Semantic Versioning](https://semver.org/). Versions prior to 2.0.1 were released as V1.x builds; 2.0.1 is the first V2 release with the full module expansion and safe upgrade path.

## [2.0.1] — 2026-12-26

### Added

- **Hardened cloud token refresh** — OAuth access tokens are refreshed proactively five minutes before expiry, a provider HTTP 401 triggers one forced refresh-and-retry, rotated refresh tokens are preserved, and revoked sessions show a clear “Click Reconnect …” message. This fixes Dropbox sync failing after its ~4-hour access-token lifetime.
- **Folder Sync (4th sync option)** — choose any local folder already synced by Google Drive, Dropbox, OneDrive, Syncthing, Nextcloud or a shared drive; Taskio reads/writes `Taskio/taskio-sync.json` inside it with no OAuth, client IDs, redirect URIs or sign-in. Taskio Desktop uses a native folder picker and narrow main-process IPC; Chrome/Edge use the File System Access API; unsupported browsers show a clear fallback message. Works while offline and reuses the existing merge, tombstones, conflict handling and snapshot format.

- **QR & Barcode Generator** (`#/qr`): instant offline generation for text, URL, Wi-Fi and contact presets, plus QR versions 1–10 with L/M/Q/H error correction, colours, sizes and PNG/SVG/copy export. Barcode formats: Code 128 (Code Set B), Code 39, EAN-13, EAN-8 and UPC-A with validation and check digits.
- **Newspaper** (`#/newspaper`): public Google News RSS headlines with a data-driven country/language catalogue (India starts with English, Malayalam and Hindi), in-section language selector, country selected in Settings, topic filters, grid/cards/list layouts, opening source articles, canonical URL cleanup, dedupe, date sorting, loading/empty/error/cached-offline states, configurable text-proxy fallback and capped offline headline cache.
- **Music Player** (`#/music`): curated online radio stations, Radio Browser station search, custom stations, saved favourites and audio-only YouTube playback through the official `youtube-nocookie.com` embed. Play/pause, previous/next, volume, seek where supported, track info and clear error messages; no copyrighted audio is downloaded or stored.
- **Notes advanced formatting & optional Translate**: undo/redo, headings H1–H3, alignment, indent/outdent, line spacing, highlight, clear formatting, checklist, code, quote, tables and links; Translate for a selected passage or the whole note using the browser Translator API when available or a user-configured LibreTranslate-compatible endpoint. Runs only on explicit user action and shows a clear explanation when no provider is available.
- **Utility Prints restructure**: removed the HR & People category and its six templates (Offer Letter, Leave Request, Timesheet, Employee Record, Warning Letter, Experience Certificate). Added Purchase List, Shopping List, Monthly Expense Tracker, Daily Expense List, Income Tracker, Budget Planner, To-Do List, Meeting Notes, Daily Task Sheet, Weekly Task Planner, Contact Information Sheet, Personal Information Form, Inventory Checklist and four printable calendar layouts — Monthly Calendar, Monthly Date-Box Planner (the former planner date-box sheet), Weekly Calendar and Yearly Calendar (45 templates total), all editable, previewable, printable and PDF-exportable via the browser print dialog.
- **Optional offline-first cloud sync** (`Settings → Cloud sync`, default **Offline Mode**): Google Drive, Microsoft OneDrive and Dropbox using official OAuth 2.0 Authorization Code + PKCE and private app folders; pending-change queue, auto-sync on reconnect, stable-ID/`updatedAt` merge with tombstones, `newest` or `keep-both` conflict handling, manual **Sync now**, auto-sync toggle, status/last sync/pending/error display, and safe disable/disconnect that never deletes local data. OAuth tokens and client secrets stay in device `localStorage`, outside backups and snapshots.
- **Settings**: new **News & translation** section (country, language, layout, auto-refresh, fallback proxy, LibreTranslate-compatible endpoint and API key) and **Cloud sync** section; storage breakdown now labels the `syncQueue` store.
- **Documentation**: `docs/cloud-sync.md`, this changelog, expanded architecture/security/backup/testing/build docs, and V2.0.1 website, README, manifest and PWA metadata.

### Changed

- Application version, package version, service worker cache (`v2.0.1`), About screen, download page release pill/checksums and feature copy updated to **2.0.1**.
- PWA service worker precaches all new core and module files; app CSP now allows media streams (`media-src`), the YouTube privacy-enhanced embed (`frame-src https://www.youtube-nocookie.com`) and same-origin workers.
- Utility Prints page copy no longer references HR forms.
- Download website now describes 15 modules, 45 templates, optional cloud sync and the new modules; privacy copy reflects opt-in online features honestly.
- Sidebar navigation, page titles, command palette, quick actions and Ctrl+N support the new modules. The standalone Calendar & Task Planner page and its route, search entry and cached module were removed; calendar printing now lives under Utility Prints.

### Fixed

- **Newspaper article reader**: clicking an article card, headline, thumbnail or “Read article” now opens an in-app reader panel sized to three-quarters of the window with a close button, title/source header and an “Open original” fallback. The desktop app embeds pages in an isolated, preload-free webview; the web app uses a sandboxed iframe.
- **YouTube playback**: desktop builds now send a standard HTTPS `Referer` header for YouTube embed requests, resolving error 153 from the custom `app://` origin. The embedded video area is covered by a white **Taskio Ads** panel while audio plays, and the iframe uses `Referrer-Policy: strict-origin-when-cross-origin`.
- **Dashboard Notes card overflow**: long note titles, relative timestamps and narrow/responsive widths now truncate and wrap inside the widget without overlapping adjacent content.
- Removed a duplicate/overlapping saved-documents render line in Utility Prints (if present in V1 builds) and cleaned unused imports in cloud sync.
- **Newspaper reliability**: replaced the default dead CORS relay with a JSON/CORS relay (RSS2JSON) and added support for JSON feed payloads, clearer relay error messages, legacy-proxy migration and public relay fallbacks; fixed summary parsing for plain-text JSON Feed entries.
- Notes save path now stamps `formatVersion: 2` while preserving and rendering existing V1 note content unchanged.

### Upgrade and compatibility

- **Existing users**: opening V2.0.1 over an existing install upgrades automatically. IndexedDB `DB_VERSION` advances from 1 to 2 by creating the `syncQueue` store if missing; existing stores and records are untouched. SQLite allows the additional `syncQueue` store without dropping data. Settings gain V2 defaults only when missing, a device ID is generated, legacy notes are marked `formatVersion: 2` in memory without rewriting content, and first-run seeding is not repeated (`seededVersion: 2`).
- **New users**: normal install; first run seeds the same sample accounts, lists, board and welcome note as V1.
- **No data migration or manual steps** are required. Existing backups remain restorable. Saved V1 print templates continue to open; only HR/People templates are no longer listed.
- Master password storage and encryption are unchanged: PBKDF2-HMAC-SHA-256 (310,000 iterations) + AES-256-GCM, master passwords never stored.

### Security

- Safe-style sanitisation for Notes now permits a restricted allow-list of additional formatting properties (`margin-left`/`margin-right`, `padding-left`/`padding-right`, `line-height`, plus existing colour/background/alignment/weight/style/decoration) while rejecting `url(`, `expression(`, `@import`, `behavior:` and `javascript:`.
- OAuth client secrets for Google Drive are stored only in device `localStorage` alongside tokens and are cleared on disconnect; sync snapshots include only an explicit allow-list of portable settings and never include token/secret/API-key fields.

### Known limitations

- Live cloud sync requires your own OAuth app credentials from the provider and has not been exercised end-to-end in automated tests (the pure merge engine is tested).
- Newspaper feeds and radio stations rely on third-party public services; CORS or service availability may require the configurable proxy or show an error state.
- Translation depends on a browser with the Translator API or a configured LibreTranslate-compatible endpoint.
- Generated QR codes and barcodes were structurally validated; verify with a scanner before large print runs.
- Desktop build artifacts remain unsigned unless signing credentials are configured.

## [1.0.0] — 2026-12-04

- Initial public release: Dashboard, Action Tracker, Expense Tracker, Password Manager, To-Do, Kanban Board, Notes, Bookmarks, Calendar Notes, FileBox, Utility Prints (34 templates incl. HR/People) and Settings; offline-first PWA and Electron + SQLite desktop app; AES-256-GCM vaults with PBKDF2-HMAC-SHA-256; JSON/encrypted backups; Windows, Linux and macOS build pipelines and download website.
