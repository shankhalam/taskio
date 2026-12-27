/* ==========================================================================
   Taskio — core/db.js
   Storage layer with two interchangeable adapters:
   • IndexedDB (web / PWA / fallback)
   • SQLite via the Electron preload bridge (desktop)
   All records are plain JSON objects with an `id` key.
   ========================================================================== */

const DB_NAME = 'taskio';
const DB_VERSION = 2;

export const STORES = {
  actions: { indexes: { status: 'status', due: 'due', updatedAt: 'updatedAt' } },
  expenses: { indexes: { date: 'date', type: 'type', category: 'category', accountId: 'accountId' } },
  accounts: { indexes: {} },
  budgets: { indexes: { month: 'month' } },
  todos: { indexes: { due: 'due', completed: 'completed', listId: 'listId' } },
  lists: { indexes: {} },
  boards: { indexes: {} },
  notes: { indexes: { folder: 'folder', pinned: 'pinned', updatedAt: 'updatedAt' } },
  bookmarks: { indexes: { folder: 'folder', favorite: 'favorite' } },
  events: { indexes: { date: 'date' } },
  files: { indexes: { folderId: 'folderId', createdAt: 'createdAt', deletedAt: 'deletedAt' } },
  folders: { indexes: { parentId: 'parentId', scope: 'scope' } },
  vault: { indexes: { type: 'type', folderId: 'folderId' } },
  prints: { indexes: { templateId: 'templateId', updatedAt: 'updatedAt' } },
  activity: { indexes: { at: 'at', module: 'module' } },
  syncQueue: { indexes: { store: 'store', at: 'at' } },
  settings: { keyPath: 'key', indexes: {} },
};

const desktopBridge = typeof window !== 'undefined' ? window.taskioDesktop?.db : null;
export const storageKind = desktopBridge ? 'sqlite' : 'indexeddb';

/* -------------------------------------------------------------------------- */
/* IndexedDB adapter                                                           */
/* -------------------------------------------------------------------------- */

let dbPromise = null;

function openIndexedDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const [name, config] of Object.entries(STORES)) {
        let store;
        if (!db.objectStoreNames.contains(name)) {
          store = db.createObjectStore(name, { keyPath: config.keyPath || 'id' });
        } else {
          store = request.transaction.objectStore(name);
        }
        for (const [indexName, keyPath] of Object.entries(config.indexes || {})) {
          if (!store.indexNames.contains(indexName)) {
            store.createIndex(indexName, keyPath, { unique: false });
          }
        }
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Could not open the local database.'));
    request.onblocked = () => reject(new Error('Database is blocked by another Taskio tab. Please close it and retry.'));
  });
  return dbPromise;
}

function tx(storeName, mode = 'readonly') {
  return openIndexedDB().then((db) => {
    const transaction = db.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    return { transaction, store };
  });
}

const requestAsPromise = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const idb = {
  async getAll(store) {
    const { store: os } = await tx(store);
    return requestAsPromise(os.getAll());
  },
  async get(store, id) {
    const { store: os } = await tx(store);
    return requestAsPromise(os.get(id));
  },
  async put(store, value) {
    const { store: os, transaction } = await tx(store, 'readwrite');
    os.put(value);
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('Write aborted'));
    });
    return value;
  },
  async putMany(store, values) {
    if (!values.length) return values;
    const { store: os, transaction } = await tx(store, 'readwrite');
    values.forEach((value) => os.put(value));
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('Write aborted'));
    });
    return values;
  },
  async remove(store, id) {
    const { store: os, transaction } = await tx(store, 'readwrite');
    os.delete(id);
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
  },
  async removeMany(store, ids) {
    if (!ids.length) return;
    const { store: os, transaction } = await tx(store, 'readwrite');
    ids.forEach((id) => os.delete(id));
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
  },
  async clear(store) {
    const { store: os, transaction } = await tx(store, 'readwrite');
    os.clear();
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
  },
  async count(store) {
    const { store: os } = await tx(store);
    return requestAsPromise(os.count());
  },
};

/* -------------------------------------------------------------------------- */
/* SQLite (Electron) adapter — same async surface as IndexedDB                 */
/* -------------------------------------------------------------------------- */

const sqlite = desktopBridge
  ? {
      async getAll(store) { return desktopBridge.getAll(store); },
      async get(store, id) { return desktopBridge.get(store, id); },
      async put(store, value) { return desktopBridge.put(store, value); },
      async putMany(store, values) { return desktopBridge.putMany(store, values); },
      async remove(store, id) { return desktopBridge.remove(store, id); },
      async removeMany(store, ids) { return desktopBridge.removeMany(store, ids); },
      async clear(store) { return desktopBridge.clear(store); },
      async count(store) { return desktopBridge.count(store); },
    }
  : null;

const adapter = sqlite || idb;

/* -------------------------------------------------------------------------- */
/* Public API                                                                  */
/* -------------------------------------------------------------------------- */

export const db = {
  kind: storageKind,

  getAll: (store) => adapter.getAll(store),
  get: (store, id) => adapter.get(store, id),
  put: (store, value) => adapter.put(store, value),
  putMany: (store, values) => adapter.putMany(store, values),
  remove: (store, id) => adapter.remove(store, id),
  removeMany: (store, ids) => adapter.removeMany(store, ids),
  clear: (store) => adapter.clear(store),
  count: (store) => adapter.count(store),

  async getByIndex(store, index, value) {
    if (storageKind === 'sqlite') {
      const rows = await adapter.getAll(store);
      return rows.filter((row) => row[index] === value);
    }
    const { store: os } = await tx(store);
    if (!os.indexNames.contains(index)) return [];
    return requestAsPromise(os.index(index).getAll(value));
  },

  /** Export every object store as a plain JSON object. */
  async exportAll() {
    const result = {};
    for (const store of Object.keys(STORES)) {
      try { result[store] = await adapter.getAll(store); } catch { result[store] = []; }
    }
    return result;
  },

  /** Import a previously exported snapshot. */
  async importAll(data, { replace = false } = {}) {
    const report = { imported: 0, stores: 0 };
    for (const store of Object.keys(STORES)) {
      if (!Array.isArray(data?.[store])) continue;
      if (replace) await adapter.clear(store);
      const keyPath = STORES[store].keyPath || 'id';
      const rows = data[store].filter((row) => row && row[keyPath] !== undefined);
      await adapter.putMany(store, rows);
      report.imported += rows.length;
      report.stores += 1;
    }
    return report;
  },

  async clearAll() {
    for (const store of Object.keys(STORES)) await adapter.clear(store);
  },

  async estimate() {
    try {
      if (navigator.storage?.estimate) {
        const { usage = 0, quota = 0 } = await navigator.storage.estimate();
        return { usage, quota };
      }
    } catch { /* ignore */ }
    return { usage: 0, quota: 0 };
  },
};

/* -------------------------------------------------------------------------- */
/* Settings repository                                                         */
/* -------------------------------------------------------------------------- */

export const settingsRepo = {
  async all() {
    const rows = await db.getAll('settings');
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
  },
  async get(key, fallback = null) {
    const row = await db.get('settings', key);
    return row ? row.value : fallback;
  },
  async set(key, value) {
    await db.put('settings', { key, value, updatedAt: new Date().toISOString() });
    return value;
  },
  async patch(values) {
    const now = new Date().toISOString();
    await db.putMany('settings', Object.entries(values).map(([key, value]) => ({ key, value, updatedAt: now })));
    return values;
  },
};
