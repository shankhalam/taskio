/* ==========================================================================
   Taskio — core/store.js
   In-memory data cache backed by the storage layer, plus settings management,
   cross-module events and the activity feed.
   ========================================================================== */

import { db, settingsRepo } from './db.js';
import { createEmitter, setFormatConfig, todayISO, uid } from './utils.js';

const COLLECTIONS = [
  'actions', 'expenses', 'accounts', 'budgets', 'todos', 'lists', 'boards',
  'notes', 'bookmarks', 'events', 'vault', 'folders', 'prints', 'activity', 'syncQueue',
];

export const DEFAULT_SETTINGS = {
  theme: 'system',
  accent: 'indigo',
  dateFormat: 'MMM D, YYYY',
  timeFormat: '12h',
  currency: 'USD',
  locale: 'en-US',
  weekStart: 1,
  userName: 'Local user',
  userEmail: '',
  notifications: true,
  dueReminders: true,
  budgetAlerts: true,
  clipboardClear: 30,
  vaultAutoLock: 5,
  fileboxAutoLock: 5,
  sidebarCollapsed: false,
  compactMode: false,
  reduceMotion: false,
  dashboardOrder: ['tasks', 'events', 'actions', 'finance', 'notes', 'bookmarks', 'files', 'productivity'],
  dashboardHidden: ['actions', 'finance', 'notes', 'bookmarks', 'files', 'productivity'],
  dashboardHeroStyle: 'gradient',
  dashboardCardStyle: 'elevated',
  dashboardDensity: 'comfortable',
  dashboardShowStats: true,
  dashboardShowQuickLinks: true,
  dashboardSpans: {},
  lastFolders: {},
  newsFeeds: [],
  newsActiveSource: 'edition',
  vaultMeta: null,
  fileboxMeta: null,
  lastBackupAt: null,
  seededVersion: 0,
  // V2.0.1 — region, newspaper, music, cloud sync and notes preferences
  newsCountry: 'IN',
  newsLanguage: 'en',
  newsLayout: 'grid',
  newsAutoRefresh: false,
  musicVolume: 0.8,
  musicLastStation: '',
  syncMode: 'offline',
  syncProvider: '',
  syncAuto: true,
  syncConflict: 'newest',
  syncLastAt: null,
  syncLastResult: null,
  syncLastError: '',
  syncConnectedAt: null,
  syncDeviceId: '',
  syncConfigs: {},
  syncTombstones: {},
  notesLastTranslation: '',
  newsProxy: 'https://api.rss2json.com/v1/api.json?rss_url={url}',
  translateEndpoint: '',
  translateApiKey: '',
};

class Store extends EventTarget {
  constructor() {
    super();
    this.cache = {};
    this.settings = { ...DEFAULT_SETTINGS };
    this.ready = false;
    this.emitter = createEmitter();
    this.tabId = uid('tab_');
    this.channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('taskio-sync') : null;
    if (this.channel) {
      this.channel.onmessage = async (event) => {
        if (event.data?.tabId === this.tabId) return;
        if (event.data?.type === 'change' && event.data.store) {
          await this.reload(event.data.store, { broadcast: false });
        }
      };
    }
  }

  on(event, handler) { return this.emitter.on(event, handler); }

  emit(event, payload) {
    this.emitter.emit(event, payload);
    this.dispatchEvent(new CustomEvent(event, { detail: payload }));
  }

  async init() {
    const saved = await settingsRepo.all();
    this.settings = { ...DEFAULT_SETTINGS, ...saved };
    this.applyFormat();
    await Promise.all(COLLECTIONS.map((name) => this.reload(name, { broadcast: false })));
    this.ready = true;
    const seeded = this.settings.seededVersion || 0;
    if (seeded < 1) await this.seed();
    if (seeded < 2) await this.migrateToV2();
    return this;
  }

  /**
   * V2.0.1 migration. Never rewrites or removes user content: it only fills
   * defaults for new preferences, assigns a stable local device identifier
   * and marks legacy notes that predate the formatting toolbar. The database
   * upgrade itself (syncQueue object store) is handled by openIndexedDB /
   * SQLite without touching existing rows.
   */
  async migrateToV2() {
    const patch = {};
    if (!this.settings.newsCountry) patch.newsCountry = 'IN';
    if (!this.settings.newsLanguage) patch.newsLanguage = 'en';
    if (!['grid', 'cards', 'list'].includes(this.settings.newsLayout)) patch.newsLayout = 'grid';
    if (!this.settings.syncDeviceId) patch.syncDeviceId = uid('device_');
    if (!this.settings.syncConfigs || typeof this.settings.syncConfigs !== 'object') patch.syncConfigs = {};
    if (!this.settings.syncTombstones || typeof this.settings.syncTombstones !== 'object') patch.syncTombstones = {};
    if (!['newest', 'keep-both'].includes(this.settings.syncConflict)) patch.syncConflict = 'newest';
    if (!this.settings.syncMode) patch.syncMode = 'offline';
    if (typeof this.settings.syncAuto !== 'boolean') patch.syncAuto = true;
    if (!this.settings.newsProxy || this.settings.newsProxy === 'https://api.allorigins.win/raw?url={url}') patch.newsProxy = 'https://api.rss2json.com/v1/api.json?rss_url={url}';
    if (!Array.isArray(this.settings.newsFeeds)) patch.newsFeeds = [];
    if (!this.settings.newsActiveSource) patch.newsActiveSource = 'edition';
    if (!['gradient', 'minimal', 'solid'].includes(this.settings.dashboardHeroStyle)) patch.dashboardHeroStyle = 'gradient';
    if (!['elevated', 'flat', 'outlined'].includes(this.settings.dashboardCardStyle)) patch.dashboardCardStyle = 'elevated';
    if (!['comfortable', 'cozy'].includes(this.settings.dashboardDensity)) patch.dashboardDensity = 'comfortable';
    if (typeof this.settings.dashboardShowStats !== 'boolean') patch.dashboardShowStats = true;
    if (typeof this.settings.dashboardShowQuickLinks !== 'boolean') patch.dashboardShowQuickLinks = true;
    if (!this.settings.dashboardSpans || typeof this.settings.dashboardSpans !== 'object') patch.dashboardSpans = {};
    if (!this.settings.lastFolders || typeof this.settings.lastFolders !== 'object') patch.lastFolders = {};
    // Persist any queued offline changes from legacy installs if present.
    for (const note of this.all('notes')) {
      if (note.content == null) continue;
      // Normalise legacy notes without touching their HTML or metadata.
      if (!note.formatVersion) {
        await db.put('notes', { ...note, formatVersion: 2, updatedAt: note.updatedAt || note.createdAt || new Date().toISOString() });
      }
    }
    patch.seededVersion = 2;
    this.settings = { ...this.settings, ...patch };
    await settingsRepo.patch(patch);
    await this.reload('notes', { broadcast: false });
    return patch;
  }

  applyFormat() {
    setFormatConfig({
      dateFormat: this.settings.dateFormat,
      timeFormat: this.settings.timeFormat,
      currency: this.settings.currency,
      locale: this.settings.locale,
      weekStart: this.settings.weekStart,
    });
  }

  setting(key) {
    return this.settings[key];
  }

  lastFolder(scope, fallback = '') {
    const value = this.settings.lastFolders?.[scope];
    return typeof value === 'string' && value ? value : fallback;
  }

  setLastFolder(scope, value) {
    const normalized = String(value ?? '');
    const current = this.settings.lastFolders && typeof this.settings.lastFolders === 'object'
      ? this.settings.lastFolders
      : {};
    if ((current[scope] || '') === normalized) return;
    const next = { ...current };
    if (normalized) next[scope] = normalized;
    else delete next[scope];
    this.settings = { ...this.settings, lastFolders: next };
    settingsRepo.patch({ lastFolders: next }).catch((error) => console.warn('Could not save last opened folder', error));
  }

  async saveSettings(patch, { silent = false } = {}) {
    this.settings = { ...this.settings, ...patch };
    await settingsRepo.patch(patch);
    this.applyFormat();
    if (!silent) this.emit('settings:changed', patch);
    return this.settings;
  }

  all(name) {
    return this.cache[name] || [];
  }

  get(name, id) {
    return this.all(name).find((record) => record.id === id) || null;
  }

  find(name, predicate) {
    return this.all(name).filter(predicate);
  }

  async reload(name, { broadcast = true } = {}) {
    try {
      this.cache[name] = name === 'files' ? [] : await db.getAll(name);
    } catch (error) {
      console.error(`Failed to load ${name}`, error);
      this.cache[name] = [];
    }
    this.emit(`${name}:changed`, this.cache[name]);
    if (broadcast) this.broadcast(name);
    return this.cache[name];
  }

  broadcast(name) {
    this.channel?.postMessage({ type: 'change', store: name, tabId: this.tabId });
  }

  async save(name, record) {
    const now = new Date().toISOString();
    const existing = record.id ? this.get(name, record.id) : null;
    const next = {
      ...record,
      id: record.id || uid(),
      createdAt: record.createdAt || existing?.createdAt || now,
      updatedAt: now,
    };
    await db.put(name, next);
    const list = this.cache[name] || (this.cache[name] = []);
    const index = list.findIndex((item) => item.id === next.id);
    if (index >= 0) list[index] = next;
    else list.unshift(next);
    this.emit('change', { store: name, type: existing ? 'update' : 'create', record: next });
    this.emit(`${name}:changed`, list);
    this.broadcast(name);
    return next;
  }

  async saveMany(name, records) {
    const now = new Date().toISOString();
    const prepared = records.map((record) => ({
      ...record,
      id: record.id || uid(),
      createdAt: record.createdAt || now,
      updatedAt: now,
    }));
    await db.putMany(name, prepared);
    await this.reload(name);
    this.emit('change', { store: name, type: 'bulk', records: prepared });
    return prepared;
  }

  async remove(name, id) {
    await db.remove(name, id);
    this.cache[name] = this.all(name).filter((item) => item.id !== id);
    this.emit('change', { store: name, type: 'delete', id });
    this.emit(`${name}:changed`, this.cache[name]);
    this.broadcast(name);
  }

  async removeMany(name, ids) {
    const set = new Set(ids);
    await db.removeMany(name, ids);
    this.cache[name] = this.all(name).filter((item) => !set.has(item.id));
    this.emit('change', { store: name, type: 'delete', ids });
    this.emit(`${name}:changed`, this.cache[name]);
    this.broadcast(name);
  }

  async logActivity(module, action, title, meta = {}) {
    const entry = {
      id: uid(),
      module,
      action,
      title,
      meta,
      at: new Date().toISOString(),
    };
    const combined = [entry, ...this.all('activity')];
    const list = combined.slice(0, 250);
    const stale = combined.slice(250);
    this.cache.activity = list;
    await db.put('activity', entry);
    if (stale.length) await db.removeMany('activity', stale.map((item) => item.id));
    this.emit('activity:changed', list);
    return entry;
  }

  /* ---------------------------------------------------------------------- */
  /* First-run seed                                                          */
  /* ---------------------------------------------------------------------- */

  async seed() {
    const now = new Date().toISOString();
    const accounts = this.all('accounts');
    if (!accounts.length) {
      await this.saveMany('accounts', [
        { id: uid(), name: 'Cash wallet', type: 'cash', openingBalance: 0, color: '#0f9d76' },
        { id: uid(), name: 'Bank account', type: 'bank', openingBalance: 0, color: '#2b7fd4' },
      ]);
    }

    if (!this.all('lists').length) {
      await this.saveMany('lists', [
        { id: uid(), name: 'Personal', color: '#5b5bd6' },
        { id: uid(), name: 'Work', color: '#0f9d9d' },
      ]);
    }

    if (!this.all('boards').length) {
      const columns = [
        { id: uid('col_'), title: 'Backlog', color: '#868ca6' },
        { id: uid('col_'), title: 'To Do', color: '#2b7fd4' },
        { id: uid('col_'), title: 'In Progress', color: '#d98a09' },
        { id: uid('col_'), title: 'Review', color: '#8b5cf6' },
        { id: uid('col_'), title: 'Completed', color: '#0f9d76' },
      ];
      await this.save('boards', {
        id: uid(),
        title: 'My first board',
        description: 'A simple workflow to get you started.',
        columns,
        cards: [
          {
            id: uid('card_'), columnId: columns[1].id, title: 'Welcome to Taskio Kanban',
            description: 'Drag this card to another column to see it move. Open it to add checklists, labels and a due date.',
            priority: 'medium', due: todayISO(), labels: ['Getting started'], checklist: [
              { id: uid(), text: 'Create a board', done: true },
              { id: uid(), text: 'Drag a card', done: false },
            ], archived: false, createdAt: now, updatedAt: now,
          },
        ],
        createdAt: now,
        updatedAt: now,
      });
    }

    if (!this.all('notes').length) {
      await this.save('notes', {
        id: uid(),
        title: 'Welcome to Taskio',
        content: `<h2>Your private productivity workspace</h2>
<p>Everything you create in Taskio stays on this device by default. There is no account and no tracking — optional cloud sync, news feeds, radio and translation only run when you choose to use them.</p>
<h3>What you can do here</h3>
<ul>
  <li><strong>Action Tracker</strong> — follow up on commitments and deadlines.</li>
  <li><strong>Expense Tracker</strong> — track income, spending and budgets.</li>
  <li><strong>Password Manager</strong> — keep credentials behind strong AES-256-GCM encryption.</li>
  <li><strong>To-Do, Kanban, Notes, Bookmarks &amp; Calendar</strong> — everyday organisation.</li>
  <li><strong>FileBox</strong> — an encrypted private safe for your documents.</li>
  <li><strong>Newspaper, Music Player &amp; QR/Barcode</strong> — optional online and offline tools.</li>
  <li><strong>Utility Prints</strong> — practical printable templates for home and work.</li>
</ul>
<blockquote>Tip: press <code>Ctrl / ⌘ + K</code> to search everything, or <code>Ctrl + J</code> to switch themes.</blockquote>
<p>This note is fully editable — use the toolbar above to format it.</p>`,
        folder: 'Getting started',
        tags: ['welcome'],
        color: '#5b5bd6',
        pinned: true,
        createdAt: now,
        updatedAt: now,
      });
    }

    await this.saveSettings({ seededVersion: 1 }, { silent: true });
  }
}

export const store = new Store();
