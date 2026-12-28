# Optional cloud sync

Taskio is offline-first. **Offline Mode is the default** and makes no sync requests. Cloud sync is an opt-in layer built on each provider's official API, OAuth 2.0 Authorization Code + PKCE and a private app folder. There is no Taskio sync server and no bundled OAuth credentials.

## Modes and guarantees

| Mode | Behaviour |
| --- | --- |
| **Offline Mode** (default) | No provider is contacted. Local data is unchanged. Pending changes and tombstones are still tracked so a later sync can merge them. |
| **Online Mode** | The provider's private `Taskio/taskio-sync.json` copy is primary. With a connected provider, local changes are queued and auto-synced (when auto-sync is on and the browser is online); manual **Sync now** is always available. While offline, Taskio automatically falls back to the local database and syncs queued changes on reconnect. |

- Switching to Offline Mode or disconnecting **never deletes local data**.
- Disconnecting clears that provider's token and client secret from `localStorage`, turns Online Mode off, and keeps pending changes queued.
- OAuth access/refresh tokens and client secrets live only in `localStorage` (`taskio:sync-token:<provider>`, `taskio:sync-secret:<provider>`). They are never written to IndexedDB/SQLite, included in backups, or uploaded inside a sync snapshot.
- If sync fails (offline, expired session, provider error), local data stays as it is, the error is shown in **Settings → Cloud sync**, and pending changes remain queued for the next attempt.

## Supported providers

| Provider | Scope | Where the snapshot is stored | What you need |
| --- | --- | --- | --- |
| **Google Drive** | `https://www.googleapis.com/auth/drive.appdata` | `Taskio/taskio-sync.json` inside the hidden `appDataFolder` | OAuth 2.0 Web application client ID **and client secret**; enable the Google Drive API; add the app URL as an authorised redirect URI. |
| **Microsoft OneDrive** | `offline_access Files.ReadWrite.AppFolder` | `/Taskio/taskio-sync.json` inside the app folder (`special/approot`) | Entra app registration with a **Single-page application (SPA)** redirect URI and the Application (client) ID. No client secret. |
| **Dropbox** | `files.content.read files.content.write` | `/Taskio/taskio-sync.json` inside the app folder (`Apps → your app → Taskio/taskio-sync.json` in Dropbox) | Dropbox app with **App folder** access (configured in the Dropbox app console) and the App key. No app secret (PKCE); enable **Allow public clients** for PKCE. |

Each adapter automatically creates the dedicated `Taskio` folder in its private app area on first sync. Snapshots created by older builds at the app-folder root (`taskio-sync.json` / `/taskio-sync.json`) are still read once and migrated into `Taskio/` on the next push.

The redirect URI shown in Settings defaults to:

- **Web/PWA:** the current app URL without hash/query (for example `https://user.github.io/taskio/app/`).
- **Desktop:** the stable HTTPS URL `https://shankhalam.github.io/taskio/app/`. The desktop app never loads this URL; its dedicated sign-in window intercepts the redirect before any network request and hands the `code`/`state` callback straight back to Taskio.

The redirect URI must exactly match the value registered with the provider. On desktop you may use a different `https://` redirect URI instead, as long as it also exactly matches both the provider console and the Redirect URI field in Taskio's setup dialog.

### Connecting

1. Open **Settings → Cloud sync**.
2. Click a provider card. If no credentials are saved yet, a compact setup dialog asks for your own OAuth client ID (and client secret for Google Drive) plus the redirect URI; otherwise Taskio goes straight to provider sign-in.
3. Sign in and authorise access. On the web, the tab returns to the app URL. On desktop, sign-in happens in a dedicated hardened Taskio window (no preload, Node.js or webviews) and the window closes automatically when the provider redirects to the registered HTTPS redirect URI. Taskio then completes the PKCE token exchange in the main renderer, stores the token/secret in `localStorage`, enables Online Mode and immediately creates the dedicated `Taskio/` folder, pushes/pulls the snapshot and merges it. Errors are shown as a toast and in Settings.

If you revoke access in the provider's console, disconnect and reconnect in Taskio.

## Snapshot format

One JSON file per provider account, format `taskio-cloud-sync` version 1:

```json
{
  "format": "taskio-cloud-sync",
  "version": 1,
  "updatedAt": "2026-12-26T10:00:00.000Z",
  "deviceId": "device_…",
  "data": {
    "actions": [],
    "expenses": [],
    "accounts": [],
    "budgets": [],
    "todos": [],
    "lists": [],
    "boards": [],
    "notes": [],
    "bookmarks": [],
    "events": [],
    "vault": [],
    "folders": [],
    "prints": [],
    "files": [],
    "settings": [{ "key": "currency", "value": "USD", "updatedAt": "2026-12-26T09:00:00.000Z" }]
  },
  "deleted": {
    "notes": { "note_abc": "2026-12-25T12:00:00.000Z" }
  }
}
```

Included collections: actions, expenses, accounts, budgets, todos, lists, boards, notes, bookmarks, events, vault, folders, prints and files.

Portable settings synced separately from device/appearance preferences: `userName`, `userEmail`, `dateFormat`, `timeFormat`, `currency`, `locale`, `weekStart`, `notifications`, `dueReminders`, `budgetAlerts`, `clipboardClear`, `vaultAutoLock`, `fileboxAutoLock`, `vaultMeta`, `fileboxMeta`, `newsCountry`, `newsLanguage`, `newsLayout`, `newsAutoRefresh`, `musicVolume`.

Never synced: OAuth tokens, client secrets, translation endpoint and API key (`translateEndpoint`, `translateApiKey`), sync configuration/preferences, device ID, appearance settings, tombstones (tombstones travel as `deleted`, not as local settings), activity log (`activity`) and the local `syncQueue` store.

Vault and FileBox records are uploaded in their existing encrypted form. Master passwords and derived keys never leave the device.

## Merge model

`mergeSnapshots(local, remote, { strategy })` in `app/js/core/sync.js` is a pure function, so it is covered by unit tests.

- Records are matched by stable `id` (settings by `key`).
- Each record carries `updatedAt`/`createdAt`; the newer edit wins by default.
- Deletions are recorded as per-record **tombstones** (`deleted[collection][id] = timestamp`). A tombstone removes a record when its timestamp is at least as new as the record; a newer re-creation survives.
- If the same ID changed differently on both devices, it is counted as a conflict. With `newest` (default) the newer edit wins. With `keep-both`, the losing non-settings record is preserved as a duplicate copy with a new ID (`…-conflict-<hash>`) and a `(conflict copy <hash>)` suffix in its title/name.
- If both sides are identical, no conflict is counted.

Each sync performs: flush tombstones → ensure a valid access token (refreshing when needed) → pull remote snapshot → build local snapshot → merge → push when merged data differs from remote → apply merged snapshot locally → clear pending state → record `syncLastAt`, result stats and any error.

## Pending changes and auto-sync

- Local changes to synced collections and portable settings mark a pending flag and increment a pending counter in `localStorage` (`taskio:sync-pending`). The pending count is shown in **Settings → Cloud sync**.
- Deletions are queued as tombstones before upload.
- When Online Mode is active, auto-sync is on, a provider is connected and the browser is online, changes schedule a debounced sync. Reconnecting fires an immediate scheduled sync.
- Boot with Online Mode + a connected provider schedules a sync. Sync never runs in Offline Mode.

## Testing and limitations

- Pure merge/tombstone/conflict logic is covered by `tests/core.test.mjs`.
- OAuth and provider API calls need real developer credentials and network access; they are intentionally not exercised by automated tests.
- Each provider stores one snapshot file, so sync is eventually consistent rather than a real-time CRDT. The merge is lossless for distinct IDs and keeps a conflict copy when `keep-both` is selected.
- OAuth redirects require the exact redirect URI to be registered in the provider's console. Web builds redirect the current tab; desktop builds intercept the redirect inside a dedicated sign-in window, so register the desktop default `https://shankhalam.github.io/taskio/app/` (or the custom HTTPS URI entered in the setup dialog).

### Dropbox setup checklist

1. In the Dropbox App Console create an app with **App folder** access (not Full Dropbox) and choose **Scoped access**.
2. Copy the **App key** into Taskio's Dropbox setup dialog; no app secret is needed.
3. Under the app's **Settings → OAuth 2**, add the exact Redirect URI shown in Taskio and turn on **Allow public clients** (this enables PKCE).
4. Under **Permissions**, enable `files.content.read` and `files.content.write`.
5. Sign in, then open Dropbox's **Apps → your app** folder. Taskio creates `Taskio/taskio-sync.json` there after the first sync. With App folder access the app's folder lives under `Apps/`, not at the root of Dropbox.

If sign-in succeeds but the snapshot does not appear, check the Taskio toast and **Settings → Cloud sync** for the provider error, confirm the Redirect URI matches character-for-character (including the trailing slash), confirm **Allow public clients** is on, and confirm both file permissions are enabled on the app. In the desktop app the old broken flow opened the redirect in an external browser and left Taskio waiting; current builds complete sign-in inside Taskio's own sign-in window and sync immediately.

## Disabling or removing sync

Open **Settings → Cloud sync → Offline** to stop network sync while keeping local data and pending changes. **Disconnect** additionally removes the provider's token and client secret and turns Offline Mode on. No local records are removed by either action. To delete provider-side data, remove `Taskio/taskio-sync.json` (or the `Taskio` folder) from the app folder in your provider's console.
