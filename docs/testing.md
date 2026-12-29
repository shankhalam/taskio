# Testing

## Automated tests

```bash
npm install
npm test
```

`npm test` runs the suites with Node's built-in test runner:

### `tests/crypto.test.mjs`

- Base64 round-trip for arbitrary bytes
- Vault creation: salt, verifier, non-extractable AES-256-GCM key
- Unlock with the correct password
- Rejection of a wrong master password
- Text/JSON encryption round-trip and unique IVs
- Tampered ciphertext rejection (GCM authentication)
- Raw byte encryption for FileBox
- Encrypted backup round-trip and wrong-passphrase rejection
- Password generator length/character guarantees
- Password strength scoring

Tests use a reduced PBKDF2 iteration count for speed. Production vaults use 310,000 iterations.

### `tests/core.test.mjs`

- QR encoder (versions/ECC/masks, SVG output, validation)
- Barcode encoders (Code 128, Code 39, EAN-13, EAN-8, UPC-A, check digits, validation)
- News feed URL building, custom RSS feed validation/proxy fallback/cache separation, canonical URLs, dedupe and sorting
- Cloud sync snapshot merge: newest vs keep-both, tombstones, no duplicates, dedicated `Taskio/` folder metadata and Online Mode local fallback; desktop OAuth in-app callback, PKCE token exchange, callback error/state-mismatch/cancellation handling, redirect URI defaults and Electron sign-in bridge guards; proactive token refresh, refresh-token preservation/rotation, 401 forced-refresh retry, revoked-session reconnect messaging; Folder Sync desktop folder selection, offline pull/merge/push, disconnect preservation, unsupported-browser message and Electron folder IPC guards
- Translate provider selection (browser, LibreTranslate endpoint and Google Translate), Google Translate URL generation and explanatory errors when unavailable
- Per-module last-opened folder helpers and notes sanitizer colour/highlight/separator rules
- Utility Prints template coverage (removed HR/People, required practical templates, unique ids)

### `tests/smoke.test.mjs`

The smoke test:

1. Bundles the real `app/js/app.js` with esbuild (in memory).
2. Boots it in jsdom with a fake IndexedDB, Web Crypto, clipboard and notification stubs.
3. Asserts the shell, navigation (15 modules), `window.Taskio.version === '2.0.1'` and first-run seed data exist.
4. Visits every module: dashboard, actions, to-dos, Kanban, notes, bookmarks, calendar, newspaper, music, qr, expenses, passwords, FileBox, prints and settings, and checks the removed planner route falls back safely.
5. Visits every Settings section including News & translation, Cloud sync and Support Taskio.
6. Exercises custom RSS sources and source switching, Dashboard customisation save/reset, Notes advanced toolbar/table/separator/Google Translate/attachment viewer/last-folder restore, QR/barcode rendering, Utility Prints template switching and calendar previews, sync provider setup, Buy Me a Coffee and sidebar collapse persistence/tooltips.
7. Fails on any uncaught error or unhandled rejection.

### `tests/site.test.mjs`

Checks the standalone download page, artifact links, self-containment, V2.0.1 copy and the GitHub Pages staging script.

Run one suite at a time:

```bash
npm run test:crypto
npm run test:smoke
```

## Manual test checklist

Serve the app with `python3 -m http.server 8080` and open `http://localhost:8080`.

### Shell and navigation

- [ ] Sidebar navigation reaches all 15 screens; the removed Calendar & Task Planner page is not present anywhere.
- [ ] Active item updates and the page title changes.
- [ ] `Ctrl/⌘ + K` opens search; results navigate to the right record.
- [ ] Quick add opens the correct create dialog for each item type.
- [ ] Notification centre shows due items, budget alerts and the backup reminder.
- [ ] Profile menu opens Settings sections, switches theme and locks vaults.
- [ ] `Ctrl/⌘ + B` collapses the sidebar; the state survives reload and hovering a collapsed icon shows its tool name.
- [ ] `Ctrl/⌘ + J` cycles light → dark → system.
- [ ] Mobile width: sidebar becomes an overlay, topbar stays usable.
- [ ] Empty, loading and error states appear where expected.
- [ ] Toasts are readable and dismissible.

### Actions

- [ ] Create, edit, complete, reopen and delete an action.
- [ ] Status/priority filters, search and sorting work.
- [ ] Add a comment and an attachment; reopen the action to confirm they persist.
- [ ] Set a due date and reminder; it appears in notifications.
- [ ] Export CSV downloads a file with the filtered rows.

### To-Do

- [ ] Create lists and tasks; move tasks between lists.
- [ ] Add, check and remove subtasks.
- [ ] Recurring task completion creates the next occurrence.
- [ ] Calendar view shows due tasks; completing from the day agenda works.
- [ ] Tags and priority filters work.

### Kanban

- [ ] Create a board and custom columns.
- [ ] Create, edit and drag cards between columns.
- [ ] Checklist items and labels persist after reload.
- [ ] Archive and restore a card; delete a card.
- [ ] Board templates create usable boards.

### Notes

- [ ] Create a note, edit the title and body, and wait for “Saved”.
- [ ] Reload and confirm the note persisted.
- [ ] Bold/italic/underline/list/quote/code/table/separator commands work; tables insert real table markup, not literal `False`.
- [ ] Heading, alignment, indent/outdent, line spacing, font colour, highlight colour, clear formatting and undo/redo work.
- [ ] Attachments can be viewed in-app (image, PDF, text, audio, video) and downloaded.
- [ ] Translate opens on selection and whole-note; Auto, Google Translate inside the note and Open Google Translate all work; provider availability/error messaging is clear; inserting/replacing produces safe sanitized HTML.
- [ ] Existing V1 notes open unchanged after upgrade; saving adds `formatVersion: 2`.
- [ ] Folders, tags, pinning and colour persist; reopening Notes restores the last used folder instead of showing all folders.
- [ ] Export Markdown, TXT, HTML and PDF/print.
- [ ] Switching notes flushes pending autosave.

### Bookmarks

- [ ] Create a bookmark with a URL and title.
- [ ] Duplicate URL detection warns instead of creating a duplicate.
- [ ] Folder, tags and favourite filters work.
- [ ] Import/export HTML and JSON.
- [ ] A site that blocks CORS still saves manually.

### Calendar

- [ ] Month/week/day navigation works.
- [ ] Create, edit and delete an event.
- [ ] Create a date note; it appears on the day.
- [ ] Recurring events appear on later dates.
- [ ] Colour categories and reminders persist.

### Expenses

- [ ] Add income and expense transactions.
- [ ] Account balances and category charts update.
- [ ] Create a monthly budget and exceed it; the alert appears.
- [ ] Recurring transactions generate on the expected cadence.
- [ ] CSV, XLS and PDF exports download.

### Password Manager

- [ ] Create a vault with a master password; the recovery warning is required.
- [ ] Lock and unlock with the correct password.
- [ ] A wrong password is rejected and shows an error.
- [ ] Create, edit, reveal, copy and delete a credential.
- [ ] Copying a password clears the clipboard after the configured delay.
- [ ] Generator options produce the expected character sets.
- [ ] Folders, search and rotation alerts work.
- [ ] Change the master password, then lock and unlock with the new one.
- [ ] Auto-lock fires after the configured inactivity period.
- [ ] “Lock all vaults” locks both Password Manager and FileBox.

### FileBox

- [ ] Create a separate FileBox master password.
- [ ] Upload files by button and by drag-and-drop.
- [ ] Preview images and text; download a file and verify its contents.
- [ ] Create nested folders; move files between them.
- [ ] Move a file to the recycle bin and restore it.
- [ ] Empty the recycle bin.
- [ ] Lock and unlock; wrong passwords are rejected.
- [ ] Encrypted backup and restore round-trip.

### Utility Prints

- [ ] No HR/People category or templates remain.
- [ ] Every category and template opens without errors (45 templates), including the 13 practical templates (Purchase List, Shopping List, Monthly Expense Tracker, Daily Expense List, Income Tracker, Budget Planner, To-Do List, Meeting Notes, Daily Task Sheet, Weekly Task Planner, Contact Information Sheet, Personal Information Form, Inventory Checklist) and four printable calendars (Monthly Calendar, Monthly Date-Box Planner, Weekly Calendar, Yearly Calendar).
- [ ] Calendar templates update month/year/week-start and focus fields in the preview; the date-box planner prints in two columns, the weekly calendar shows seven day columns and the yearly calendar shows twelve mini months.
- [ ] Edit brand fields and template-specific fields; the preview updates.
- [ ] Add/remove repeating table rows; totals recalculate.
- [ ] Switch A4/A5 and portrait/landscape.
- [ ] Upload and remove a logo.
- [ ] Save, reopen, duplicate and delete a saved document.
- [ ] Print/PDF opens the browser print dialog with only the paper visible.

### Settings

- [ ] Theme swatches and accent colours apply instantly and persist.
- [ ] Compact mode, reduced motion and sidebar state persist.
- [ ] Date/time/currency/locale/week-start changes update the live preview.
- [ ] Profile name/email update the sidebar and profile menu.
- [ ] Notification permission request and test notification work (HTTPS/localhost).
- [ ] Security timers persist and affect both vaults.
- [ ] Plain and encrypted backups download.
- [ ] Restore merge and replace both work.
- [ ] Storage breakdown counts every collection.
- [ ] Request persistent storage reports the browser result.
- [ ] Clear activity log and reset all data require confirmation.
- [ ] Shortcut list, Support Taskio (Buy Me a Coffee link opens externally) and privacy details work.

### Newspaper, Music, QR

- [ ] The removed `#/planner` route falls back to Dashboard and no sidebar/search entry exists for Calendar & Task Planner.
- [ ] Newspaper country/language changes from Settings and language selector refresh headlines; grid/cards/list switch; loading, empty, cached offline and error/retry states; dedupe headlines.
- [ ] Add a custom RSS feed URL, switch to it from the source selector, delete it, and confirm it has a separate offline cache.
- [ ] Dashboard customiser saves hero/card/density/widget order/width/visibility choices and Reset defaults restores them.
- [ ] Clicking an article card, headline, thumbnail or Read article opens the in-app reader at 3/4 window size filled by the article heading and extracted body text, with a close button, Escape/backdrop close, and an Open original fallback; no full publisher site, iframe or webview is embedded. Desktop resolves Google News redirects and fetches article HTML through the main-process bridge; blocked publishers show the clean summary fallback.
- [ ] Music Player plays/stops radio, handles unavailable streams with a clear error, supports volume and track info; YouTube tab embeds the official privacy-enhanced player where network allows, resolves error 153 in desktop builds, keeps the player mounted in a 2×2 transparent hidden area inside the compact white Taskio Ads panel, and continues playing audio while the video is invisible.
- [ ] QR generation updates live for text/Wi-Fi/contact presets; QR and barcode formats validate input; colours/sizes apply; PNG/SVG downloads work; scan-test on a phone.
- [ ] Notes Dashboard card stays inside its bounds with long titles, timestamps and narrow viewports.

### Cloud sync (optional; requires OAuth app credentials)

- [ ] Default mode is Offline; Settings → Cloud sync shows provider not connected and no sync requests are made.
- [ ] Clicking a provider opens the setup dialog when credentials are missing, or starts sign-in directly when saved; invalid/missing credentials show clear validation and the redirect URI is displayed.
- [ ] Google Drive / OneDrive / Dropbox OAuth PKCE flow completes and returns to Settings → Cloud sync with a success toast. On desktop, sign-in happens in a dedicated Taskio window (not an external browser) and closes automatically when redirected to the registered HTTPS redirect URI; cancel, timeout and provider errors show clear toasts.
- [ ] Dropbox: Redirect URI matches the app console exactly, **Allow public clients** is enabled for PKCE, `files.content.read` and `files.content.write` are enabled, and `Taskio/taskio-sync.json` appears under Dropbox's `Apps → your app → Taskio/` folder after connecting.
- [ ] Dropbox token refresh: after the ~4-hour access-token lifetime, Sync now refreshes automatically (or retries once after a 401) without asking you to reconnect; if the refresh token is revoked, Settings shows a clear **Click Reconnect Dropbox** message and local data is unchanged.
- [ ] Folder Sync (desktop or Chrome/Edge): choose a folder already synced by Dropbox/Google Drive/OneDrive/Syncthing, confirm `Taskio/taskio-sync.json` appears inside it, sync on a second device using the same synced folder, and confirm offline edits merge. On unsupported browsers the Folder Sync panel explains the limitation and points to Backup & restore.
- [ ] Folder Sync disconnect clears the saved folder access/path and turns Offline Mode on without deleting local data or the snapshot file.
- [ ] The dedicated `Taskio/taskio-sync.json` folder/file is created automatically on first sync; legacy root snapshots are migrated once.
- [ ] In Online Mode, going offline falls back to the local database with a clear notice and syncs queued changes on reconnect.
- [ ] Manual sync pushes/pulls snapshot; second device merges without duplicates; deletions propagate via tombstones.
- [ ] Offline changes show pending count and auto-sync on reconnect; conflict strategy `newest` and `keep-both` behave as described.
- [ ] Switching to Offline Mode or disconnecting never deletes local data; tokens removed from localStorage on disconnect.
- [ ] OAuth tokens/client secrets are absent from backups and sync snapshots.

### Security and storage

- [ ] DevTools → Application → IndexedDB shows ciphertext for `vault`, encrypted `folders`, and `files` (no plaintext names or bytes).
- [ ] A wrong master password cannot decrypt records.
- [ ] Reloading while a vault is unlocked returns to the lock screen.
- [ ] Password Manager and FileBox keys are independent.
- [ ] Exporting a plain backup and searching it does **not** reveal a credential name.
- [ ] The service worker caches the shell but no user data.
- [ ] Offline mode still loads the app after the first visit.

### Accessibility

- [ ] Tab order is logical; focus is trapped in dialogs and restored on close.
- [ ] `Esc` closes the topmost dialog.
- [ ] Icon-only buttons have accessible names.
- [ ] Form fields have labels.
- [ ] Colour contrast is acceptable in light and dark themes.
- [ ] The app is usable at 200% zoom and at 360px width.

### Desktop

- [ ] `npm start` opens the app and creates `taskio.db`.
- [ ] Data created in the web app imports into desktop (JSON backup).
- [ ] Data created in desktop exports and imports into the web app.
- [ ] Menu → Back up database creates a usable `.db` copy.
- [ ] External links open in the system browser.
- [ ] DevTools are off unless `npm run dev` is used.
- [ ] Quit and relaunch preserves data.

## Browser matrix

| Browser | Minimum |
| --- | --- |
| Chrome / Edge | 100+ |
| Firefox | 100+ |
| Safari | 16+ |

Test at least one Chromium browser and one non-Chromium browser. Safari is the most likely source of IndexedDB and Web Crypto differences.
