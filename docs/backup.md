# Backup and restore

Backups are the portable, provider-independent way to move data between devices or recover from lost browser storage. Cloud sync is optional and off by default; if you use it, backups still matter because sync is not a substitute for a versioned backup. Create them regularly from **Settings → Backup & restore**.

## What a backup contains

A backup includes every object store:

- Actions, tasks and task lists
- Sync queue records (`syncQueue`; normally empty after a completed sync)
- Kanban boards (columns and cards)
- Notes
- Bookmarks
- Calendar events and date notes
- Expenses, accounts and budgets
- Print documents
- Activity log
- Settings
- Password Manager records (`vault`) and folders — **encrypted**
- FileBox records (`files`) and folders — **encrypted**

Password Manager and FileBox master passwords are **never** included. Restoring encrypted records does not unlock either vault; the original master password is still required.

OAuth access/refresh tokens and OAuth client secrets for optional cloud sync live in browser `localStorage`, not in the database, so they are **not** included in backups. Folder Sync's browser directory handle lives in a separate IndexedDB database (`taskio-folder-sync`) and desktop's chosen path lives in Electron `userData/folder-sync.json`, so neither is included in backups. Non-secret sync preferences (`syncProvider`, `syncMode`, `syncConfigs`, `syncLastAt`, tombstones, etc.) are stored with settings and may be present in a backup.

## Plain JSON backup

**Settings → Backup & restore → Download JSON** creates a readable file named `taskio-backup-YYYY-MM-DD.json`.

```json
{
  "format": "taskio-backup",
  "version": 1,
  "app": "Taskio",
  "storage": "indexeddb",
  "exportedAt": "2026-01-31T12:00:00.000Z",
  "counts": { "actions": 12, "todos": 34 },
  "data": {
    "actions": [],
    "expenses": [],
    "todos": [],
    "settings": []
  }
}
```

Use plain JSON when you want to inspect or migrate data yourself. It is **not encrypted**: anyone who obtains the file can read your actions, notes, expenses and bookmark URLs. Store it accordingly.

## Encrypted backup

**Settings → Backup & restore → Encrypted backup** asks for a passphrase and downloads `taskio-backup-YYYY-MM-DD.taskio`.

The envelope is self-describing:

```json
{
  "format": "taskio-encrypted-backup",
  "version": 1,
  "kdf": {
    "name": "PBKDF2",
    "hash": "SHA-256",
    "iterations": 310000,
    "salt": "…base64…"
  },
  "cipher": "AES-256-GCM",
  "body": "{\"v\":1,\"iv\":\"…\",\"ct\":\"…\"}",
  "createdAt": "2026-01-31T12:00:00.000Z"
}
```

The passphrase is independent of both vault master passwords. It cannot be recovered. Store it separately from the backup file.

## Restore

1. Open **Settings → Backup & restore → Restore from file**.
2. Choose a `.json` or `.taskio` file.
3. Enter the backup passphrase if the file is encrypted.
4. Choose **merge** or **replace**:
   - **Merge** writes backup records into the current database. Records with the same identifier are updated; other records are kept.
   - **Replace** clears each collection first. This is destructive and requires confirmation.
5. Confirm. The app reloads the cache and emits a data-restored event so the shell, notifications and storage meter refresh.

If a restore fails, the current database is left as it was for that collection as far as the storage adapter allows. For replace operations, create a fresh backup first.

## Desktop database backup

The Electron menu adds **File → Back up database…** (`Ctrl/⌘ + Shift + B`). It checkpoints the SQLite WAL and copies `taskio.db` to a location you choose. This is a raw database copy, not a portable Taskio backup:

- It contains encrypted vault records and unencrypted module data.
- It is tied to the SQLite schema, not the JSON backup format.
- To restore, quit Taskio and replace `taskio.db` in Electron's user-data directory.

Prefer the in-app JSON/encrypted backup for portability between web and desktop.

## Backup hygiene

- Back up before changing a master password, restoring data, or resetting the app.
- Keep at least one backup on a different physical device.
- Test a restore on a non-critical profile before relying on a backup.
- Remember that encrypted vault records are only useful with the matching master password.
- `lastBackupAt` is shown in the notification centre; Taskio reminds you when no backup exists or the last one is over a week old.
