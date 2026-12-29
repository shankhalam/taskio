# Security model

Taskio is local-first. It does not create accounts, call a backend, send telemetry or upload data. Security therefore focuses on protecting data at rest on the device and limiting accidental exposure while the app is open.

> Taskio has not been independently audited. The design uses standard primitives and careful key handling, but you should evaluate it against your own risk tolerance before storing high-value secrets.

## Protected data

| Data | At rest | Notes |
| --- | --- | --- |
| Password Manager credentials | AES-256-GCM | Encrypted per record before storage. |
| Password folder names | AES-256-GCM | Encrypted with the Password Manager key. |
| FileBox file bytes | AES-256-GCM | Encrypted before storage. |
| FileBox metadata (name, MIME type, tags, notes) | AES-256-GCM | Encrypted separately from the bytes. |
| FileBox folder names | AES-256-GCM | Encrypted with the FileBox key. |
| Encrypted backups | PBKDF2 + AES-256-GCM | Optional `.taskio` backup with a separate passphrase. |
| Other modules (actions, tasks, notes, expenses, etc.) | Not encrypted | Local database only. Use full-disk encryption if this matters. |

Password Manager and FileBox use **separate master passwords and separate keys**. Unlocking one does not unlock the other.

## Key derivation and encryption

```text
master password
      │
      │  PBKDF2-HMAC-SHA-256
      │  310,000 iterations
      │  random 16-byte salt (stored)
      ▼
AES-256-GCM key
      │  non-extractable CryptoKey, held only in memory
      │
      ├── verifier ciphertext (stored, proves the password)
      └── one fresh random 12-byte IV per encrypted record
```

Parameters are defined in `app/js/core/crypto.js`:

- KDF: PBKDF2-HMAC-SHA-256, 310,000 iterations, 16-byte random salt.
- Cipher: AES-256-GCM, 12-byte random IV per record, 128-bit authentication tag.
- Keys are created with `extractable: false`, so JavaScript cannot export the raw key.
- The verifier decrypts to a fixed constant (`taskio-vault-verifier-v1`). A wrong password fails GCM authentication, which is reported as “Incorrect master password”.
- Every encryption call generates a new IV. IV reuse is therefore avoided by construction.

The master password is never written to IndexedDB, SQLite, `localStorage`, logs, backups or crash reports. If it is lost, the encrypted records cannot be recovered.

## Unlock lifecycle

1. **Setup** derives a key, stores `{ salt, verifier, iterations, createdAt }` in settings, and keeps the key in module memory.
2. **Unlock** derives a key from the entered password and verifies it against the stored verifier.
3. **Use** decrypts records into memory on unlock. Records are re-encrypted on every write.
4. **Lock** clears the key, the decrypted item array, the folder array and any search provider, then emits a lock event so the UI returns to the lock screen.
5. **Auto-lock** is scheduled from the `vaultAutoLock` / `fileboxAutoLock` settings. Activity inside the document resets the timer. `0` disables auto-lock and is labelled “not recommended”.

Locking both vaults immediately:

- Topbar/profile menu → **Lock encrypted vaults**
- Settings → Security → **Lock all vaults**
- Programmatically: `document.dispatchEvent(new CustomEvent('taskio:lock-all'))`

## Clipboard handling

Copying a password offers a configurable clear timer (`clipboardClear`, default 30 seconds). The timer writes an empty string to the clipboard. Clipboard APIs can fail or be unavailable; failures are handled without exposing the secret. Clipboard contents can be read by other applications, so treat copying as a deliberate exposure.

## Backups

- Plain JSON backups are **not encrypted**. Treat them as sensitive files.
- Encrypted `.taskio` backups use PBKDF2-HMAC-SHA-256 (310,000 iterations) and AES-256-GCM with a separate passphrase.
- Password Manager and FileBox ciphertext is included in backups, but their master passwords are not. Restoring a backup does not unlock either vault.
- Backups are created locally and downloaded directly. Nothing is uploaded.
- Restore supports merge or replace; replace is destructive and requires confirmation.

## Web hardening

- A Content-Security-Policy meta tag restricts scripts and styles to the app origin, blocks plugins/objects, restricts `base-uri` and `form-action`, allows remote images/connections for bookmark metadata, favicons and article extraction, and permits `http(s)` frames for the YouTube embed. The page also sets `Referrer-Policy: strict-origin-when-cross-origin`.
- All interpolated user text is escaped with `escapeHtml`.
- Rich-text note HTML is sanitised through an allow-list before storage and before insertion into the DOM.
- The app requires a secure context (`https:` or `localhost`) for Web Crypto.
- No third-party scripts, fonts or analytics are loaded.

## Electron hardening

- `nodeIntegration: false`
- `contextIsolation: true`
- `sandbox: true`
- `webSecurity: true`
- The renderer is served from a privileged `app://taskio/` scheme, not `file://`.
- The preload bridge exposes only validated database methods, app info, narrow article-reader fetch methods, a request to start the OAuth sign-in window and Folder Sync methods that operate only on the user-selected folder. Folder Sync IPC accepts no renderer-supplied filesystem path: the main process shows the folder picker, persists the chosen path in `userData/folder-sync.json`, and only reads/writes `Taskio/taskio-sync.json` inside that path; all handlers reject calls that are not from the main window.
- Store names are allow-listed in the main process; records without an identifier are rejected.
- Navigation away from the app origin is blocked. External links open in the system browser.
- Cloud provider sign-in on desktop opens a dedicated BrowserWindow with no preload, `nodeIntegration: false`, `sandbox: true`, `contextIsolation: true` and `webviewTag: false`. The first URL is restricted to the three provider authorization hosts; subsequent navigation is HTTPS-only; popups inherit the same hardened settings; and the configured redirect URI is intercepted before any network request. The IPC handler only accepts requests from the main window. The sign-in window times out after 10 minutes.
- DevTools are only enabled when `TASKIO_DEVTOOLS=1` is set.
- Renderer webviews are disabled. Newspaper articles are extracted rather than embedded: the main-process reader bridge accepts only public `http(s)` URLs (rejecting credentials, `localhost`, `.local` and loopback/private IPv4/IPv6 literals), validates each redirect hop, caps response size and returns HTML to the renderer for DOMParser text extraction. Article HTML is never inserted as markup; only escaped heading/text blocks are rendered.
- YouTube embed requests receive a standard HTTPS `Referer` header from the main process, which avoids error 153 without disabling web security or changing the `app://` renderer origin.

## Threat boundaries

| Threat | Mitigation |
| --- | --- |
| Someone reads the database file while the vault is locked | AES-256-GCM ciphertext; no plaintext names or bytes. |
| Someone steals a backup | Encrypted backups are protected by the backup passphrase; plain JSON is not. |
| Another browser tab reads app data | IndexedDB is origin-scoped; the app does not expose secrets through `localStorage`. |
| XSS through user content | Escaping and allow-list sanitisation. |
| Malicious website reading bookmark fetches | Fetches use CORS with `credentials: 'omit'`; the app never sends vault data. |
| Lost master password | No recovery by design. Keep an offline record of the master password. |

## What this model does not protect against

- **A compromised device or account.** Malware, a malicious browser extension, a keylogger or someone with control of the OS can read data or keystrokes while the app is unlocked.
- **An unlocked session.** Anyone with access to the open app can read decrypted records until it locks.
- **Browser storage eviction.** Clearing site data or browser storage removes the local database. Keep backups.
- **Weak master passwords.** PBKDF2 slows guessing but cannot rescue a guessable password. Use a long, unique passphrase.
- **Plain JSON backups.** They contain readable data by design.
- **Side channels in the host environment.** The app does not attempt to defend against memory inspection or OS-level attackers.

## Recommendations

1. Use a long, unique master password for each vault, ideally stored in a separate password manager or offline safe.
2. Keep encrypted backups on a different device from the one running Taskio.
3. Enable full-disk encryption on the device.
4. Leave auto-lock enabled and lock vaults when stepping away.
5. Use the desktop build if you need stronger storage durability than browser IndexedDB.
6. Review the code and run the test suite before trusting the app with high-value secrets.


## Optional cloud sync and online features (V2)

- Offline Mode is the default. No sync network request is made until the user configures their own OAuth client, switches to Online Mode and connects a provider.
- OAuth uses Authorization Code + PKCE. Access/refresh tokens and Google client secrets are stored only in device `localStorage` (`taskio:sync-token:*`, `taskio:sync-secret:*`); they are not written to IndexedDB/SQLite, backups or sync snapshots. Expired tokens are refreshed proactively and retried once after a provider `401`; revoked refresh tokens show a clear Reconnect message.
- **Folder Sync** avoids OAuth entirely: the desktop app asks the user to pick a folder via the native dialog and only accesses `Taskio/taskio-sync.json` inside it; web Chrome/Edge stores the chosen directory handle in IndexedDB (`taskio-folder-sync`) and asks the browser for permission. Folder Sync works offline and stores no token. The chosen folder/path configuration is device-local (`syncConfigs.folder`) and not included in sync snapshots or backups.
- Sync snapshots (`taskio-cloud-sync` v1) contain the synced collections and portable settings. Vault and FileBox records remain encrypted with the user's master-password-derived keys; Taskio never uploads master passwords or derived keys. Files/records are written to `Taskio/taskio-sync.json` inside the user's chosen Google Drive, OneDrive or Dropbox private app folder, or inside the chosen Folder Sync folder, only when sync is enabled; while offline the local database remains the working copy (Folder Sync itself can still read/write the local synced folder). Non-vault snapshot records are not encrypted; anyone with access to the provider account or chosen folder can read them.
- Disconnecting removes the stored token/secret (or Folder Sync folder permission/path) and sets Offline Mode without deleting local records or the snapshot file.
- News (including custom RSS feeds), radio and YouTube connect only from the Newspaper/Music modules; translation sends text only after an explicit Translate action, to the provider the user chooses (browser Translator API, configured LibreTranslate endpoint, or Google Translate when selected/opened). Article extraction requests only the selected public article URL (plus the Google News redirect resolution and an optional reader-text fallback). The YouTube embed uses `youtube-nocookie.com`, its player stays mounted in a tiny transparent 2×2 hidden area behind a compact Taskio Ads panel while audio plays, and no copyrighted audio is downloaded or stored.
- HTML from feeds or translation is escaped; Notes content remains subject to `sanitizeHtml` with an expanded but still restricted safe-style allow-list (colour, background, alignment, weight, style, decoration, margins/padding, line-height; no URLs or expressions).
