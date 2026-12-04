/* ==========================================================================
   Taskio — core/backup.js
   Complete local backup, encrypted portable backups, restore and CSV export.
   ========================================================================== */

import { db, settingsRepo, storageKind, STORES } from './db.js';
import { decryptExport, encryptExport } from './crypto.js';
import { downloadBlob, downloadText, toCSV, todayISO } from './utils.js';
import { store } from './store.js';

export const BACKUP_FORMAT = 'taskio-backup';
export const BACKUP_VERSION = 1;

/* -------------------------------------------------------------------------- */
/* Backup                                                                      */
/* -------------------------------------------------------------------------- */

export async function createBackupObject() {
  const data = await db.exportAll();
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    app: 'Taskio',
    storage: storageKind,
    exportedAt: new Date().toISOString(),
    counts: Object.fromEntries(Object.entries(data).map(([key, rows]) => [key, rows.length])),
    data,
  };
}

export async function downloadBackup({ encrypted = false, passphrase = '' } = {}) {
  const backup = await createBackupObject();
  const stamp = todayISO();
  if (encrypted) {
    const text = await encryptExport(backup, passphrase);
    downloadBlob(new Blob([text], { type: 'application/json' }), `taskio-backup-${stamp}.taskio`);
  } else {
    const text = JSON.stringify(backup, null, 2);
    downloadBlob(new Blob([text], { type: 'application/json' }), `taskio-backup-${stamp}.json`);
  }
  await settingsRepo.set('lastBackupAt', new Date().toISOString());
  store.settings.lastBackupAt = new Date().toISOString();
  await store.logActivity('settings', 'backup', encrypted ? 'Encrypted backup created' : 'Backup created');
  return backup;
}

/* -------------------------------------------------------------------------- */
/* Restore                                                                     */
/* -------------------------------------------------------------------------- */

function validateBackup(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('The backup file is empty or invalid.');
  const data = payload.data || payload;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('The backup does not contain a valid data object.');
  const known = ['actions', 'expenses', 'todos', 'notes', 'bookmarks', 'events', 'boards', 'vault', 'settings'];
  if (!known.some((key) => Array.isArray(data[key]))) {
    throw new Error('This file does not look like a Taskio backup.');
  }
  return payload.format === BACKUP_FORMAT ? payload : { format: BACKUP_FORMAT, version: 1, data };
}

/**
 * Parse a backup file (plain JSON or encrypted `.taskio`).
 */
export async function parseBackupFile(file, passphrase = '') {
  const text = await file.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('The selected file is not valid JSON.');
  }
  if (parsed?.format === 'taskio-encrypted-backup') {
    if (!passphrase) throw new Error('This backup is encrypted. Enter its passphrase.');
    parsed = await decryptExport(text, passphrase);
  }
  return validateBackup(parsed);
}

export async function applyBackup(payload, { replace = false } = {}) {
  const backup = validateBackup(payload);
  const report = await db.importAll(backup.data, { replace });
  for (const name of Object.keys(store.cache)) {
    await store.reload(name, { broadcast: false });
  }
  const saved = await settingsRepo.all();
  store.settings = { ...store.settings, ...saved };
  store.applyFormat();
  store.emit('settings:changed', store.settings);
  store.emit('backup:restored', report);
  await store.logActivity('settings', 'restore', `Restored ${report.imported} records`);
  return report;
}

/* -------------------------------------------------------------------------- */
/* CSV                                                                         */
/* -------------------------------------------------------------------------- */

export function exportCSV(filename, rows, columns) {
  const csv = toCSV(rows, columns);
  downloadText(`\ufeff${csv}`, filename, 'text/csv');
}

/* -------------------------------------------------------------------------- */
/* Storage estimate                                                            */
/* -------------------------------------------------------------------------- */

export async function storageSummary() {
  const estimate = await db.estimate();
  const counts = {};
  for (const name of Object.keys(STORES)) {
    try { counts[name] = await db.count(name); } catch { counts[name] = 0; }
  }
  return {
    ...estimate,
    counts,
    kind: storageKind,
    percent: estimate.quota ? Math.min(100, (estimate.usage / estimate.quota) * 100) : 0,
  };
}
