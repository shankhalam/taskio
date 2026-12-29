# Architecture

Taskio is a static, multi-page-feeling single-page application built from native ES modules. There is no framework, bundler or build step for the web version. The same renderer powers the Electron desktop app.

## Layers

The renderer lives in `app/`. The repository root holds the public download page.

```text
app/index.html
   │
   ├── css/*.css                  Design tokens and layout
   │
   └── js/app.js                  Bootstrap and shell
          │
          ├── core/               Shared infrastructure
          │     ├── store.js      Cache, settings, events, first-run seed
          │     ├── db.js         IndexedDB or SQLite adapter
          │     ├── router.js     Hash routing + module lifecycle
          │     ├── ui.js         Modals, toasts, forms, confirmations
          │     ├── crypto.js     PBKDF2 + AES-GCM
          │     ├── backup.js     Export / restore / storage estimate
          │     ├── search.js     Command palette + secure providers
          │     ├── theme.js      Theme and accent
          │     ├── charts.js     SVG charts
          │     ├── qr.js         QR encoder (versions 1–10, ECC L/M/Q/H)
          │     ├── barcode.js    Code 128/39, EAN-13/8 and UPC-A encoders
          │     ├── news.js       RSS catalogue, fetch, dedupe, offline cache
          │     ├── translate.js  Optional browser/LibreTranslate/Google translation
          │     ├── sync.js       Optional cloud sync merge engine + OAuth
          │     └── utils.js      Dates, money, strings, sanitising
          │
          └── modules/            One render function per feature
                dashboard.js, actions.js, expenses.js, passwords.js,
                todos.js, kanban.js, notes.js, bookmarks.js, calendar.js,
                newspaper.js, music.js, qr.js, filebox.js,
                prints.js, settings.js
```

## Module contract

Each module exports an async render function:

```js
export async function renderModule(view, ctx) {
  // view is the <main id="view"> element; ctx = { query, route }
  // ...build DOM, attach listeners...
  return () => {
    // optional cleanup: remove document listeners, cancel timers
  };
}
```

`router.handle()` clears the view, awaits the render function and stores the returned cleanup function. Before the next navigation it calls the previous cleanup. This prevents listener leaks and stale timers when switching modules.

Query parameters are parsed from the hash, for example `#/actions?new=1&q=client`. Modules use them for deep links:

- `?new=1` opens the create dialog (where supported).
- `?q=...` pre-fills a search.
- `?item=...`, `?note=...`, `?saved=...`, `?template=...` open a specific record.
- `?section=...` selects a Settings section.

## State and events

`store` is the single in-memory cache for ordinary collections. It loads every object store at boot and keeps it in sync.

```js
store.all('actions')        // array from cache
store.get('actions', id)    // one record or null
await store.save('actions', record)
await store.remove('actions', id)
await store.reload('actions')
store.setting('currency')
await store.saveSettings({ currency: 'EUR' })
```

Events:

| Event | Where | Meaning |
| --- | --- | --- |
| `change` | `store.on('change')` | A record was created, updated, removed or bulk-saved. |
| `<store>:changed` | `store.on('actions:changed')` | A specific collection changed. |
| `settings:changed` | `store.on('settings:changed')` | Settings were patched (not emitted for silent writes). |
| `taskio:navigate` | `document` | The router changed route. |
| `taskio:lock-all` | `document` | Lock Password Manager and FileBox immediately. |
| `taskio:vault-locked` | `document` | Password vault locked. |
| `taskio:filebox-locked` | `document` | FileBox locked. |
| `taskio:profile-changed` | `document` | Name/email changed in Settings. |
| `taskio:data-restored` | `document` | A backup was applied. |
| `taskio:sync-status` | `document` | Optional cloud sync status changed (mode, pending changes, running, last result or error). |

A `BroadcastChannel('taskio-sync')` notifies other open tabs when a collection changes, so two tabs stay reasonably consistent.

## Optional cloud sync and online features

Taskio boots in **Offline Mode** (`syncMode: 'offline'`). `core/sync.js` listens for local collection/settings changes only to mark a pending-change flag and tombstones; it makes no network requests until you connect a provider in Online Mode and trigger or schedule a sync. Providers are Google Drive, OneDrive, Dropbox (OAuth 2.0 + PKCE with proactive token refresh and 401 retry) and Folder Sync (a user-chosen local folder, bridged through narrow Electron IPC on desktop or the File System Access API in Chromium; no OAuth, works offline). Snapshots use format `taskio-cloud-sync` v1 and are merged by stable record ID and `updatedAt`, with per-record tombstones for deletions. See [cloud-sync.md](cloud-sync.md).

Newspaper uses public Google News RSS feeds plus user-added custom RSS/Atom feeds (each with its own offline cache), with a configurable text-proxy fallback and an in-app reader modal that extracts and renders only the article heading and body blocks (through the desktop reader bridge on Electron and direct/CORS-relay extraction on the web). Translation uses the browser Translator API, a user-configured LibreTranslate-compatible endpoint, or Google Translate (inside the note or opened in a new tab). Music Player plays user-selected radio streams or the official YouTube privacy-enhanced embed, which stays mounted in a tiny transparent hidden area behind a compact Taskio Ads panel, while radio stations and YouTube URLs are listed as cards below the player. These modules only contact third-party services when opened/used or when the user presses Translate. They never upload local user records.

Dashboard appearance (`dashboardHeroStyle`, `dashboardCardStyle`, `dashboardDensity`, `dashboardShowStats`, `dashboardShowQuickLinks`, `dashboardSpans`, `dashboardOrder`, `dashboardHidden`) and per-module last-used folders (`lastFolders`) live in settings and are device-local preferences, so sync never rewrites them; only portable settings are included in snapshots.

## Storage adapters

`app/js/core/db.js` selects an adapter at load time:

- If `window.taskioDesktop?.db` exists (Electron preload), use the SQLite bridge.
- Otherwise use IndexedDB.

Both adapters implement the same async API: `getAll`, `get`, `put`, `putMany`, `remove`, `removeMany`, `clear`, `count`. All records are JSON objects. FileBox stores file bytes as base64 inside JSON so the same record shape works in both engines.

The SQLite schema is a single table:

```sql
CREATE TABLE records (
  store TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (store, id)
);
```

This keeps the desktop and web formats interchangeable while avoiding a migration for every module change.

## Rendering

Modules build markup as HTML strings and attach listeners with event delegation. All user-provided text passes through `escapeHtml` before interpolation. Rich-text note content passes through `sanitizeHtml` (allow-list of tags and attributes) before storage and display.

There is no virtual DOM. Re-rendering a module section is explicit (`renderList()`, `renderEditor()`, and so on), which keeps the code small and predictable.

## Security-sensitive flows

Password Manager and FileBox are the only modules with encryption state. They keep decrypted content in module memory only:

```text
master password
   │  PBKDF2-HMAC-SHA-256 (310,000 iterations, random 16-byte salt)
   ▼
AES-256-GCM key (non-extractable, memory only)
   │
   ├── encrypt/decrypt each record with a fresh 12-byte IV
   ├── verifier ciphertext proves the password without storing it
   └── lock = drop the key and decrypted arrays
```

Auto-lock timers are reset by pointer, keyboard and mouse activity while the module is open. `taskio:lock-all` drops both keys.

## PWA and offline

The V2 IndexedDB schema adds a `syncQueue` object store via the version 2 upgrade path; existing stores and records are preserved. `app/sw.js` pre-caches the app shell (HTML, CSS, JS, icons, manifest) under the current `v2.0.1` version plus a cache revision; navigation requests use network-first with a cached fallback, static assets use cache-first, and older Taskio caches are removed on activation. User data is never put in the service worker cache; it lives in IndexedDB/SQLite.

The service worker is registered only on `http:`/`https:` origins. It is skipped under Electron's `app://` scheme.

## Desktop

`electron/main.js`:

1. Registers a privileged `app://` scheme with standard, secure and fetch privileges.
2. Opens `taskio.db` in Electron's user-data directory and creates the `records` table.
3. Exposes validated IPC handlers for the database, app info and the article reader bridge.
4. Adds a standard HTTPS `Referer` header for YouTube embed requests so the official player works from the custom `app://` origin (avoiding error 153).
5. Loads `app://taskio/index.html` from the `app/` renderer root.

`electron/preload.js` exposes only `window.taskioDesktop.db`, `window.taskioDesktop.app.info` and `window.taskioDesktop.news.fetchArticle`/`fetchArticleMarkdown` through `contextBridge`. `nodeIntegration` is off, `contextIsolation` and `sandbox` are on, and renderer webviews are disabled. External links open in the system browser; navigation away from the app origin is blocked. Newspaper articles open in a 3/4-window modal; on desktop the main process resolves Google News links, fetches public `http(s)` article HTML (blocking private/local hosts) and returns it for safe DOM extraction, while the web build tries direct and relay extraction. Only the heading and escaped article text blocks are rendered. Music Player keeps the official `youtube-nocookie.com` embed mounted in a 2×2 transparent hidden corner inside a compact Taskio Ads panel so audio plays without showing the video.

The database store names are allow-listed in the main process, and every record must have an `id` (or `key` for settings). This keeps the bridge narrow.
