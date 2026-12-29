# Data schema

Taskio stores every collection as JSON records. Ordinary records use an `id` string; the `settings` store uses `key` as its primary key. `createdAt` and `updatedAt` are ISO 8601 strings.

## Object stores

### `actions`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Primary key. |
| `title` | string | Required. |
| `description` | string | Plain text. |
| `priority` | string | `low`, `medium`, `high`, `urgent`. |
| `status` | string | `todo`, `in-progress`, `blocked`, `completed`, `cancelled`. |
| `due` | string | `YYYY-MM-DD` or empty. |
| `reminder` | string | `datetime-local` value or empty. |
| `labels` | string[] | Free-form labels. |
| `comments` | object[] | `{ id, text, at }`. |
| `attachments` | object[] | `{ id, name, size, type, data }`, where `data` is a data URL. |
| `completedAt` | string\|null | Set when the status becomes `completed`. |
| `createdAt`, `updatedAt` | string | Managed by `store.save`. |

### `expenses`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Primary key. |
| `type` | string | `income` or `expense`. |
| `amount` | number | Rounded to 2 decimals. |
| `date` | string | `YYYY-MM-DD`. |
| `description` | string | Short label. |
| `category` | string | Defaults to `Other`. |
| `accountId` | string | References `accounts.id` or empty. |
| `method` | string | Cash, card, bank transfer, etc. |
| `notes` | string | Optional. |
| `recurring` | string | `none`, `weekly`, `monthly`, `yearly`. |
| `lastGenerated` | string\|null | Last date a recurring copy was generated. |

### `accounts`

`{ id, name, type, openingBalance, color, createdAt, updatedAt }`

Types include `cash`, `bank`, `credit`, `savings`, `wallet`, `other`.

### `budgets`

`{ id, month, category, amount, createdAt, updatedAt }`

`month` is `YYYY-MM`. A budget applies to one category in one month.

### `todos`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Primary key. |
| `title` | string | Required. |
| `description` | string | Optional. |
| `listId` | string | References `lists.id` or empty. |
| `priority` | string | `low` … `urgent`. |
| `due` | string | `YYYY-MM-DD` or empty. |
| `recurring` | string | `none`, `daily`, `weekly`, `monthly`, `yearly`. |
| `reminder` | string | `datetime-local` or empty. |
| `tags` | string[] | Free-form tags. |
| `subtasks` | object[] | `{ id, text, done }`. |
| `completed` | boolean | Completion state. |
| `completedAt` | string\|null | Timestamp of completion. |

### `lists`

`{ id, name, color, createdAt, updatedAt }`

### `boards`

A board embeds its columns and cards so a drag-and-drop move is a single record write.

```json
{
  "id": "…",
  "title": "My first board",
  "description": "…",
  "columns": [
    { "id": "col_…", "title": "Backlog", "color": "#868ca6" }
  ],
  "cards": [
    {
      "id": "card_…",
      "columnId": "col_…",
      "title": "Card title",
      "description": "…",
      "priority": "medium",
      "due": "2026-01-31",
      "labels": ["Design"],
      "checklist": [{ "id": "…", "text": "Step", "done": false }],
      "archived": false,
      "createdAt": "…",
      "updatedAt": "…"
    }
  ]
}
```

### `notes`

`{ id, title, content, folder, tags, color, pinned, attachments, createdAt, updatedAt }`

`content` is sanitised HTML. Attachments follow the same shape as action attachments.

### `bookmarks`

`{ id, url, title, description, folder, tags, notes, favorite, favicon, createdAt, updatedAt }`

### `events`

Calendar records hold both events and date notes:

`{ id, kind, title, date, time, endTime, category, color, notes, recurrence, reminder, createdAt, updatedAt }`

- `kind` is `event` or `note`.
- `date` is `YYYY-MM-DD`.
- `time`/`endTime` are `HH:MM` or empty.
- `recurrence` is `none`, `daily`, `weekly`, `monthly`, `yearly`.

### `files` (FileBox)

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Primary key. |
| `type` | string | `file`. |
| `folderId` | string | Folder id or empty. |
| `cipher` | string | AES-GCM ciphertext of `{ name, mime, size, tags, notes }`. |
| `iv` | string | Base64 12-byte IV for the file bytes. |
| `data` | string | Base64 AES-GCM ciphertext of the file bytes. |
| `size` | number | Original byte length. |
| `deletedAt` | string\|null | Non-null means the file is in the recycle bin. |

### `folders`

Used by both FileBox and Password Manager:

`{ id, type: 'folder', scope: 'filebox' | 'passwords', parentId, cipher, createdAt, updatedAt }`

`cipher` encrypts `{ name }` with the respective vault key. FileBox folder names and password folder names are therefore not readable at rest.

### `vault` (Password Manager)

`{ id, type: 'password' | 'folder', cipher, createdAt, updatedAt }`

`cipher` encrypts the full credential object:

```json
{
  "name": "GitHub",
  "username": "me@example.com",
  "password": "…",
  "url": "https://github.com",
  "folderId": "",
  "tags": ["dev"],
  "notes": "…",
  "passwordChangedAt": "2026-01-31"
}
```

### `prints`

`{ id, templateId, name, values, createdAt, updatedAt }`

`values` contains the template's brand fields plus every template-specific field and repeating table row.

### `activity`

`{ id, module, action, message, at }`

The log is capped by the app when entries are written. It is local and can be cleared in Settings.

### `settings`

`{ key, value, updatedAt }`

Keys and defaults:

| Key | Default | Meaning |
| --- | --- | --- |
| `theme` | `system` | `light`, `dark`, `system`. |
| `accent` | `indigo` | Accent colour id. |
| `dateFormat` | `MMM D, YYYY` | Display date pattern. |
| `timeFormat` | `12h` | `12h` or `24h`. |
| `currency` | `USD` | ISO currency code. |
| `locale` | `en-US` | BCP 47 locale. |
| `weekStart` | `1` | `0` Sunday, `1` Monday, `6` Saturday. |
| `userName` | `Local user` | Shown in the shell and printed documents. |
| `userEmail` | `""` | Optional local profile email. |
| `notifications` | `true` | In-app notification centre. |
| `dueReminders` | `true` | Due/overdue reminders. |
| `budgetAlerts` | `true` | Monthly budget alerts. |
| `clipboardClear` | `30` | Seconds before copied passwords are cleared; `0` = never. |
| `vaultAutoLock` | `5` | Password vault auto-lock minutes; `0` = never. |
| `fileboxAutoLock` | `5` | FileBox auto-lock minutes; `0` = never. |
| `sidebarCollapsed` | `false` | Desktop sidebar state. |
| `compactMode` | `false` | Denser spacing. |
| `reduceMotion` | `false` | Disable interface animations. |
| `dashboardOrder` | widget id array | Dashboard widget order. |
| `dashboardHidden` | `[]` | Hidden dashboard widget ids. |
| `dashboardHeroStyle` | `gradient` | Hero style: `gradient`, `minimal` or `solid`. |
| `dashboardCardStyle` | `elevated` | Widget card style: `elevated`, `flat` or `outlined`. |
| `dashboardDensity` | `comfortable` | Dashboard density: `comfortable` or `cozy`. |
| `dashboardShowStats` | `true` | Show summary stats. |
| `dashboardShowQuickLinks` | `true` | Show quick access tiles. |
| `dashboardSpans` | `{}` | Per-widget column span map (`4`, `6`, `8`, `12`). |
| `lastFolders` | `{}` | Last opened folder/filter per module (`notes`, `bookmarks`, `passwords`, `filebox`). |
| `newsFeeds` | `[]` | Custom newspaper sources: `{ id, name, url, createdAt }`. |
| `newsActiveSource` | `edition` | `edition` or a custom feed id. |
| `vaultMeta` | `null` | `{ salt, verifier, iterations, createdAt }` for Password Manager. |
| `fileboxMeta` | `null` | `{ salt, verifier, iterations, createdAt }` for FileBox. |
| `lastBackupAt` | `null` | Last successful backup timestamp. |
| `seededVersion` | `0` | First-run seed marker. |
| `newsCountry` / `newsLanguage` | `IN` / `en` | Newspaper edition. |
| `newsLayout` | `grid` | `grid`, `cards` or `list`. |
| `syncMode` | `offline` | `offline` (default) or `online`. |
| `syncProvider` | `""` | Active provider id (`google-drive`, `onedrive`, `dropbox`, `folder`). |
| `syncConfigs` | `{}` | Per-provider local config: OAuth `clientId`/`redirectUri`, or Folder Sync `{ connected, folderName, folderPath? }`; OAuth secrets live in `localStorage`. Never synced. |
| `translateEndpoint` / `translateApiKey` | `""` | Optional LibreTranslate-compatible endpoint; never synced. |

## IndexedDB

Database name: `taskio`, version `1`. Each store above is an object store. Indexes are declared in `app/js/core/db.js`:

- `actions`: `status`, `due`, `updatedAt`
- `expenses`: `date`, `type`, `category`, `accountId`
- `budgets`: `month`
- `todos`: `due`, `completed`, `listId`
- `notes`: `folder`, `pinned`, `updatedAt`
- `bookmarks`: `folder`, `favorite`
- `events`: `date`
- `files`: `folderId`, `createdAt`, `deletedAt`
- `folders`: `parentId`, `scope`
- `vault`: `type`, `folderId`
- `prints`: `templateId`, `updatedAt`
- `activity`: `at`, `module`

The `settings` store uses the `key` key path.

## SQLite

The desktop database lives at Electron's `app.getPath('userData')/taskio.db`. It has one table:

```sql
CREATE TABLE records (
  store TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (store, id)
);
CREATE INDEX idx_records_store ON records (store);
```

`store` is one of the names above. `id` is `record.id`, or `record.key` for settings. `data` is the JSON-encoded record. This mirrors the IndexedDB object stores without duplicating schema logic.

## Compatibility notes

- New fields are additive. Readers should tolerate missing fields and use defaults.
- Do not rename existing fields without a migration; backups and older records would stop displaying correctly.
- FileBox file bytes are base64 inside JSON, which increases size by roughly 33%. The import limit is enforced by the module (`MAX_FILE_BYTES`).
- Encrypted records (`vault`, encrypted `folders`, FileBox `files`) are opaque without the relevant master password. A backup of them is still useful only if the master password is known.
