/* ==========================================================================
   Taskio — core/store.js
   In-memory data cache backed by the storage layer, plus settings management,
   cross-module events and the activity feed.
   ========================================================================== */

import { db, settingsRepo } from './db.js';
import { createEmitter, setFormatConfig, todayISO, uid } from './utils.js';

const COLLECTIONS = [
  'actions', 'expenses', 'accounts', 'budgets', 'todos', 'lists', 'boards',
  'notes', 'bookmarks', 'events', 'vault', 'folders', 'prints', 'activity',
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
  vaultMeta: null,
  fileboxMeta: null,
  lastBackupAt: null,
  seededVersion: 0,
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
    if ((this.settings.seededVersion || 0) < 1) await this.seed();
    return this;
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
<p>Everything you create in Taskio stays on this device. There is no account, no cloud and no tracking.</p>
<h3>What you can do here</h3>
<ul>
  <li><strong>Action Tracker</strong> — follow up on commitments and deadlines.</li>
  <li><strong>Expense Tracker</strong> — track income, spending and budgets.</li>
  <li><strong>Password Manager</strong> — keep credentials behind strong AES-256-GCM encryption.</li>
  <li><strong>To-Do, Kanban, Notes, Bookmarks, Calendar</strong> — everyday organisation.</li>
  <li><strong>FileBox</strong> — an encrypted private safe for your documents.</li>
  <li><strong>Utility Prints</strong> — professional printable office templates.</li>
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
