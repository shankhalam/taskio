/* ==========================================================================
   Taskio — modules/settings.js
   Application settings: appearance, profile, formats, notifications, security,
   backup & restore, storage, keyboard shortcuts and about.
   ========================================================================== */

import { store, DEFAULT_SETTINGS } from '../core/store.js';
import { db, storageKind } from '../core/db.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, fmtDate, fmtDateTime, fmtNumber, fmtBytes, fmtRelative, todayISO,
  downloadBlob, copyText,
} from '../core/utils.js';
import {
  openModal, confirmDialog, promptDialog, toast, toastError, emptyState,
} from '../core/ui.js';
import { applyTheme, applyAccent, ACCENTS } from '../core/theme.js';
import { downloadBackup, parseBackupFile, applyBackup, storageSummary } from '../core/backup.js';

const SECTIONS = [
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'profile', label: 'Profile', icon: 'user' },
  { id: 'formats', label: 'Formats & region', icon: 'globe' },
  { id: 'notifications', label: 'Notifications', icon: 'bell' },
  { id: 'security', label: 'Security', icon: 'shield' },
  { id: 'backup', label: 'Backup & restore', icon: 'database' },
  { id: 'data', label: 'Storage & data', icon: 'hard-drive' },
  { id: 'shortcuts', label: 'Shortcuts', icon: 'keyboard' },
  { id: 'about', label: 'About Taskio', icon: 'info' },
];

const THEMES = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'system', label: 'System' },
];

const DATE_FORMATS = [
  { value: 'MMM D, YYYY', label: 'Jan 31, 2026' },
  { value: 'DD/MM/YYYY', label: '31/01/2026' },
  { value: 'MM/DD/YYYY', label: '01/31/2026' },
  { value: 'YYYY-MM-DD', label: '2026-01-31' },
  { value: 'D MMMM YYYY', label: '31 January 2026' },
  { value: 'ddd, MMM D', label: 'Sat, Jan 31' },
];

const CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'BDT', 'JPY', 'CNY', 'CAD', 'AUD', 'CHF', 'SGD', 'AED', 'SAR', 'BRL', 'MXN', 'ZAR', 'NGN', 'PKR', 'TRY', 'IDR', 'PHP', 'MYR', 'SEK'];

const LOCALES = [
  ['en-US', 'English (United States)'],
  ['en-GB', 'English (United Kingdom)'],
  ['en-IN', 'English (India)'],
  ['en-AU', 'English (Australia)'],
  ['bn-BD', 'বাংলা (বাংলাদেশ)'],
  ['de-DE', 'Deutsch (Deutschland)'],
  ['fr-FR', 'Français (France)'],
  ['es-ES', 'Español (España)'],
  ['pt-BR', 'Português (Brasil)'],
  ['ar-AE', 'العربية (الإمارات)'],
  ['ja-JP', '日本語 (日本)'],
  ['zh-CN', '中文 (中国)'],
];

const SHORTCUTS = [
  ['Search everything', ['Ctrl', 'K'], 'Opens the command palette'],
  ['Switch theme', ['Ctrl', 'J'], 'Light → dark → system'],
  ['Toggle sidebar', ['Ctrl', 'B'], 'Collapse or expand navigation'],
  ['New item', ['Ctrl', 'N'], 'Create an item in the current module'],
  ['Print current template', ['Ctrl', 'P'], 'Utility Prints only'],
  ['Close dialog', ['Esc'], 'Dismiss the topmost modal'],
  ['Show shortcuts', ['?'], 'Open this list from anywhere'],
];

const STORE_LABELS = {
  actions: 'Action items', expenses: 'Transactions', accounts: 'Accounts', budgets: 'Budgets',
  todos: 'Tasks', lists: 'Task lists', boards: 'Kanban boards', notes: 'Notes',
  bookmarks: 'Bookmarks', events: 'Calendar events', files: 'FileBox files', folders: 'Folders',
  vault: 'Vault records', prints: 'Print documents', activity: 'Activity entries', settings: 'Settings',
};

const settingsState = { section: 'appearance', storage: null, permission: 'default' };

/* -------------------------------------------------------------------------- */
/* Small markup helpers                                                        */
/* -------------------------------------------------------------------------- */

const row = (title, text, control) => `<div class="setting-row">
  <div class="setting-row-text"><strong>${escapeHtml(title)}</strong>${text ? `<span>${escapeHtml(text)}</span>` : ''}</div>
  <div class="setting-row-control">${control}</div>
</div>`;

const toggle = (key, checked, label = '') => `<label class="switch" ${label ? `title="${escapeHtml(label)}"` : ''}>
  <input type="checkbox" data-setting="${key}" ${checked ? 'checked' : ''} />
  <span class="track"></span>
</label>`;

const select = (key, options, value, extra = '') => `<select class="select" data-setting="${key}" ${extra}>${options.map((option) => {
  const isPair = Array.isArray(option);
  const isObject = option && typeof option === 'object' && !isPair;
  const val = isPair ? option[0] : isObject ? option.value : option;
  const label = isPair ? option[1] : isObject ? option.label : option;
  return `<option value="${escapeHtml(val)}" ${String(val) === String(value) ? 'selected' : ''}>${escapeHtml(label)}</option>`;
}).join('')}</select>`;

const input = (key, value, type = 'text', placeholder = '') => `<input class="input" type="${type}" data-setting="${key}" value="${escapeHtml(value ?? '')}" placeholder="${escapeHtml(placeholder)}" />`;

function themeSwatch(theme) {
  const active = (store.setting('theme') || 'system') === theme.id;
  return `<button class="theme-swatch ${theme.id} ${active ? 'is-active' : ''}" data-theme-choice="${theme.id}" aria-pressed="${active}">
    <span class="preview"><span class="pv-side"></span><span class="pv-main"><span class="pv-line"></span><span class="pv-line short"></span></span></span>
    <span>${theme.label}</span>
  </button>`;
}

function permissionLabel() {
  if (!('Notification' in window)) return 'Not supported by this browser';
  const permission = Notification.permission;
  if (permission === 'granted') return 'Allowed';
  if (permission === 'denied') return 'Blocked in browser settings';
  return 'Not requested yet';
}

/* -------------------------------------------------------------------------- */
/* Main render                                                                 */
/* -------------------------------------------------------------------------- */

export async function renderSettings(view, ctx) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  const initial = SECTIONS.some((section) => section.id === ctx.query.section) ? ctx.query.section : settingsState.section;
  settingsState.section = initial;
  settingsState.permission = 'Notification' in window ? Notification.permission : 'unsupported';
  settingsState.storage = null;

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('settings', 13)} Preferences</div>
        <h1>Settings</h1>
        <p class="page-sub">Make Taskio yours. Appearance, formats, security, backups and local storage are all managed on this device.</p>
      </div>
      <div class="page-actions">
        <button class="btn" data-action="lock-all">${icon('lock', 16)} Lock vaults</button>
        <button class="btn" data-action="backup-now">${icon('download', 16)} Backup now</button>
      </div>
    </div>

    <div class="settings-layout">
      <nav class="settings-nav" id="settings-nav" aria-label="Settings sections">
        ${SECTIONS.map((section) => `<button data-section="${section.id}" class="${section.id === initial ? 'is-active' : ''}">${icon(section.icon, 15)}<span>${escapeHtml(section.label)}</span></button>`).join('')}
      </nav>
      <div id="settings-content" class="settings-content"></div>
    </div>`;

  const content = root.querySelector('#settings-content');
  const nav = root.querySelector('#settings-nav');

  const activate = (section) => {
    if (!SECTIONS.some((item) => item.id === section)) section = 'appearance';
    settingsState.section = section;
    nav.querySelectorAll('[data-section]').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.section === section));
    try { history.replaceState(null, '', `#/settings?section=${section}`); } catch { /* ignore */ }
    content.innerHTML = sectionMarkup(section);
    mountSection(section);
    content.scrollIntoView({ block: 'nearest' });
  };

  /* ------------------------------ Appearance ------------------------------ */

  function sectionMarkup(section) {
    if (section === 'appearance') {
      return `<section class="settings-section is-active">
        <h2>Appearance</h2>
        <p>Choose how Taskio looks. Changes apply instantly and are remembered on this device.</p>
        <div class="card card-pad">
          ${row('Theme', 'Light, dark, or follow your operating system.', `<div class="segmented" data-theme-segmented>
            ${THEMES.map((theme) => `<button data-theme-choice="${theme.id}" class="${(store.setting('theme') || 'system') === theme.id ? 'is-active' : ''}">${theme.label}</button>`).join('')}
          </div>`)}
          <div class="setting-row" style="display:block">
            <div class="setting-row-text" style="margin-bottom:10px"><strong>Theme preview</strong><span>Pick a base appearance.</span></div>
            <div class="theme-swatches">${THEMES.map(themeSwatch).join('')}</div>
          </div>
          <div class="setting-row" style="display:block">
            <div class="setting-row-text" style="margin-bottom:10px"><strong>Accent colour</strong><span>Used for buttons, highlights and active navigation.</span></div>
            <div class="accent-swatches">${ACCENTS.map((accent) => `<button class="accent-dot ${(store.setting('accent') || 'indigo') === accent.id ? 'is-active' : ''}" data-accent-choice="${accent.id}" style="background:${accent.color}" aria-label="${escapeHtml(accent.label)}" title="${escapeHtml(accent.label)}"></button>`).join('')}</div>
          </div>
          ${row('Compact mode', 'Reduce spacing to fit more content on screen.', toggle('compactMode', store.setting('compactMode')))}
          ${row('Collapse sidebar', 'Show icons only on desktop.', toggle('sidebarCollapsed', store.setting('sidebarCollapsed')))}
          ${row('Reduce motion', 'Disable interface animations.', toggle('reduceMotion', store.setting('reduceMotion')))}
        </div>
      </section>`;
    }

    if (section === 'profile') {
      return `<section class="settings-section is-active">
        <h2>Profile</h2>
        <p>Your name appears in the sidebar and on printed documents. Nothing is sent anywhere.</p>
        <div class="card card-pad">
          <div class="row" style="gap:16px;margin-bottom:18px">
            <span class="avatar" style="width:54px;height:54px;font-size:17px">${escapeHtml((store.setting('userName') || 'Local user').split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase())}</span>
            <div><strong style="display:block;font-size:14px">${escapeHtml(store.setting('userName') || 'Local user')}</strong><span class="tiny subtle">${escapeHtml(store.setting('userEmail') || 'No email set')}</span></div>
          </div>
          <div class="grid grid-2">
            <div class="field"><label for="profile-name">Display name</label><input class="input" id="profile-name" data-setting="userName" value="${escapeHtml(store.setting('userName') || '')}" maxlength="60" /></div>
            <div class="field"><label for="profile-email">Email (optional)</label><input class="input" id="profile-email" type="email" data-setting="userEmail" value="${escapeHtml(store.setting('userEmail') || '')}" maxlength="120" /></div>
          </div>
          <p class="hint">This is a local profile only. It is not an account and is never transmitted.</p>
        </div>
      </section>`;
    }

    if (section === 'formats') {
      return `<section class="settings-section is-active">
        <h2>Formats & region</h2>
        <p>Control how dates, times, money and numbers are displayed across every module.</p>
        <div class="card card-pad">
          ${row('Date format', 'Used in tables, cards and printed documents.', select('dateFormat', DATE_FORMATS, store.setting('dateFormat')))}
          ${row('Time format', '12-hour or 24-hour clock.', `<div class="segmented" data-time-segmented>
            <button data-time-choice="12h" class="${store.setting('timeFormat') === '12h' ? 'is-active' : ''}">12-hour</button>
            <button data-time-choice="24h" class="${store.setting('timeFormat') === '24h' ? 'is-active' : ''}">24-hour</button>
          </div>`)}
          ${row('Currency', 'Used by the Expense Tracker and printable documents.', select('currency', CURRENCIES, store.setting('currency')))}
          ${row('Locale', 'Number and date localisation.', select('locale', LOCALES, store.setting('locale')))}
          ${row('Week starts on', 'Used by the calendar and weekly views.', select('weekStart', [[1, 'Monday'], [0, 'Sunday'], [6, 'Saturday']], store.setting('weekStart')))}
          <div style="margin-top:16px;padding:12px 14px;border:1px solid var(--border);border-radius:9px;background:var(--surface-2)">
            <div class="tiny subtle" style="margin-bottom:4px">Live preview</div>
            <div id="format-preview" style="font-size:13px">${escapeHtml(formatPreview())}</div>
          </div>
        </div>
      </section>`;
    }

    if (section === 'notifications') {
      const supported = 'Notification' in window;
      return `<section class="settings-section is-active">
        <h2>Notifications</h2>
        <p>Taskio can remind you about due items and budget limits while it is open.</p>
        <div class="card card-pad">
          ${row('In-app notifications', 'Show reminders and alerts inside Taskio.', toggle('notifications', store.setting('notifications')))}
          ${row('Due reminders', 'Highlight tasks and actions that are due or overdue.', toggle('dueReminders', store.setting('dueReminders')))}
          ${row('Budget alerts', 'Warn when a monthly budget is exceeded.', toggle('budgetAlerts', store.setting('budgetAlerts')))}
        </div>
        <div class="card card-pad" style="margin-top:16px">
          <div class="section-head" style="margin-bottom:8px"><h3 style="font-size:13px">Desktop notifications</h3><span class="badge ${settingsState.permission === 'granted' ? 'badge-success' : settingsState.permission === 'denied' ? 'badge-danger' : 'badge-neutral'}">${escapeHtml(permissionLabel())}</span></div>
          <p class="muted" style="font-size:12px;line-height:1.6">Browser notifications appear even when Taskio is in a background tab. They require permission and are never sent through a server.</p>
          <div class="row" style="margin-top:12px;gap:8px;flex-wrap:wrap">
            <button class="btn" data-action="request-permission" ${!supported || settingsState.permission === 'granted' ? 'disabled' : ''}>${icon('bell', 15)} Request permission</button>
            <button class="btn" data-action="test-notification" ${!supported || settingsState.permission !== 'granted' ? 'disabled' : ''}>${icon('send', 15)} Send test</button>
          </div>
          ${settingsState.permission === 'denied' ? '<p class="hint" style="margin-top:10px">Notifications are blocked. Re-enable them in your browser’s site settings, then reload Taskio.</p>' : ''}
        </div>
      </section>`;
    }

    if (section === 'security') {
      return `<section class="settings-section is-active">
        <h2>Security</h2>
        <p>Password Manager and FileBox use separate master passwords. These timers lock them when you are away.</p>
        <div class="card card-pad">
          ${row('Password vault auto-lock', 'Lock the password vault after this much inactivity.', select('vaultAutoLock', [[1, '1 minute'], [5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [0, 'Never (not recommended)']], store.setting('vaultAutoLock')))}
          ${row('FileBox auto-lock', 'Lock encrypted files after this much inactivity.', select('fileboxAutoLock', [[1, '1 minute'], [5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [0, 'Never (not recommended)']], store.setting('fileboxAutoLock')))}
          ${row('Clear clipboard after', 'Copied passwords are erased from the clipboard automatically.', select('clipboardClear', [[15, '15 seconds'], [30, '30 seconds'], [60, '1 minute'], [120, '2 minutes'], [0, 'Never']], store.setting('clipboardClear')))}
        </div>
        <div class="card card-pad" style="margin-top:16px">
          <h3 style="font-size:13px;margin-bottom:6px">Vault controls</h3>
          <p class="muted" style="font-size:12px;line-height:1.6">Lock both encrypted vaults immediately. Encrypted data stays on disk; keys are removed from memory.</p>
          <div class="row" style="margin-top:12px;gap:8px;flex-wrap:wrap">
            <button class="btn btn-danger-soft" data-action="lock-all">${icon('lock', 15)} Lock all vaults</button>
            <button class="btn" data-action="clear-clipboard">${icon('copy', 15)} Clear clipboard now</button>
            <a class="btn" href="#/passwords">${icon('key', 15)} Password Manager</a>
            <a class="btn" href="#/filebox">${icon('filebox', 15)} FileBox</a>
          </div>
        </div>
        <div class="card card-pad" style="margin-top:16px">
          <h3 style="font-size:13px;margin-bottom:6px">Encryption</h3>
          <p class="muted" style="font-size:12px;line-height:1.7">Master passwords are never stored. Keys are derived with PBKDF2-HMAC-SHA-256 (310,000 iterations) and data is sealed with AES-256-GCM using a fresh IV per record. There is no recovery path if a master password is lost.</p>
        </div>
      </section>`;
    }

    if (section === 'backup') {
      return `<section class="settings-section is-active">
        <h2>Backup & restore</h2>
        <p>Create a portable copy of everything. Encrypted backups use a passphrase that only you know.</p>
        <div class="card card-pad">
          ${row('Last backup', store.setting('lastBackupAt') ? `Created ${fmtDateTime(store.setting('lastBackupAt'))}` : 'No backup has been created yet.', `<span class="badge ${store.setting('lastBackupAt') ? 'badge-success' : 'badge-warning'}">${store.setting('lastBackupAt') ? 'Backed up' : 'Not backed up'}</span>`)}
          <div class="setting-row" style="display:block">
            <div class="setting-row-text" style="margin-bottom:10px"><strong>Create a backup</strong><span>Plain JSON is readable; encrypted .taskio files require your passphrase.</span></div>
            <div class="row wrap" style="gap:8px">
              <button class="btn btn-primary" data-action="backup-plain">${icon('download', 15)} Download JSON</button>
              <button class="btn" data-action="backup-encrypted">${icon('shield', 15)} Encrypted backup</button>
            </div>
          </div>
          <div class="setting-row" style="display:block">
            <div class="setting-row-text" style="margin-bottom:10px"><strong>Restore</strong><span>Import a Taskio backup. Encrypted files need the passphrase used to create them.</span></div>
            <div class="row wrap" style="gap:8px">
              <button class="btn" data-action="restore">${icon('upload', 15)} Restore from file</button>
            </div>
          </div>
        </div>
        <div class="card card-pad" style="margin-top:16px">
          <h3 style="font-size:13px;margin-bottom:6px">What is included?</h3>
          <p class="muted" style="font-size:12px;line-height:1.7">Actions, tasks, boards, notes, bookmarks, calendar events, expenses, accounts, budgets, print documents, settings and activity. Password Manager and FileBox records are included in encrypted form — their master passwords are never part of any backup.</p>
        </div>
      </section>`;
    }

    if (section === 'data') {
      return `<section class="settings-section is-active">
        <h2>Storage & data</h2>
        <p>Everything is stored locally using ${storageKind === 'sqlite' ? 'SQLite' : 'IndexedDB'}. No cloud, no telemetry, no account.</p>
        <div class="card card-pad" id="storage-card">
          <div class="row-between" style="margin-bottom:8px"><strong style="font-size:13px">Local storage</strong><span class="badge badge-neutral">${storageKind === 'sqlite' ? 'SQLite' : 'IndexedDB'}</span></div>
          <div class="meter" style="height:7px"><span id="storage-meter-bar" style="width:0%"></span></div>
          <div class="row-between tiny subtle" style="margin-top:6px"><span id="storage-used">Calculating…</span><span id="storage-quota"></span></div>
          <div class="storage-breakdown" id="storage-breakdown"></div>
          <div class="row" style="margin-top:14px;gap:8px;flex-wrap:wrap">
            <button class="btn btn-sm" data-action="refresh-storage">${icon('refresh', 14)} Refresh</button>
            <button class="btn btn-sm" data-action="persist-storage">${icon('shield-check', 14)} Request persistent storage</button>
          </div>
        </div>
        <div class="card card-pad" style="margin-top:16px">
          <h3 style="font-size:13px;margin-bottom:6px">Maintenance</h3>
          ${row('Activity log', `${store.all('activity').length} recent entries are kept locally.`, '<button class="btn btn-sm" data-action="clear-activity">Clear log</button>')}
          ${row('Reset Taskio', 'Delete every record on this device. This cannot be undone.', '<button class="btn btn-sm btn-danger-soft" data-action="reset-app">Reset all data</button>')}
        </div>
      </section>`;
    }

    if (section === 'shortcuts') {
      return `<section class="settings-section is-active">
        <h2>Keyboard shortcuts</h2>
        <p>Work faster without leaving the keyboard. Shortcuts use Ctrl on Windows and Linux, and ⌘ on macOS.</p>
        <div class="card card-pad">
          <div class="kbd-list">
            ${SHORTCUTS.map(([label, keys, note]) => `<div class="kbd-row">
              <div><strong style="font-size:12.5px">${escapeHtml(label)}</strong><div class="tiny subtle">${escapeHtml(note)}</div></div>
              <div class="keys">${keys.map((key) => `<kbd>${escapeHtml(key)}</kbd>`).join('')}</div>
            </div>`).join('')}
          </div>
        </div>
      </section>`;
    }

    return `<section class="settings-section is-active">
      <h2>About Taskio</h2>
      <p>A private, offline-first productivity suite. Built with plain HTML, CSS and JavaScript.</p>
      <div class="card card-pad">
        <div class="row" style="gap:14px;margin-bottom:16px">
          <span class="brand-mark" style="width:44px;height:44px">${icon('filebox', 26)}</span>
          <div><strong style="display:block;font-size:16px">Taskio</strong><span class="tiny subtle">Version 1.0.0 · Productivity Suite</span></div>
        </div>
        <div class="detail-grid" style="grid-template-columns:1fr 1fr;gap:12px">
          <div><dt>Developer</dt><dd>Shan Khalam</dd></div>
          <div><dt>Storage engine</dt><dd>${storageKind === 'sqlite' ? 'SQLite (desktop)' : 'IndexedDB (web)'}</dd></div>
          <div><dt>Offline ready</dt><dd id="offline-status">${navigator.onLine ? 'Online' : 'Offline'} · service worker</dd></div>
          <div><dt>Data location</dt><dd>This device only</dd></div>
          <div><dt>Telemetry</dt><dd>None</dd></div>
          <div><dt>Encryption</dt><dd>AES-256-GCM · PBKDF2</dd></div>
          <div><dt>Backups</dt><dd>Manual · portable</dd></div>
        </div>
        <div class="row" style="margin-top:18px;gap:8px;flex-wrap:wrap">
          <button class="btn btn-sm" data-action="check-update">${icon('refresh', 14)} Check for updates</button>
          <button class="btn btn-sm" data-action="install-app" id="install-app-btn" ${window.__taskioInstallPrompt ? '' : 'hidden'}>${icon('download', 14)} Install app</button>
          <button class="btn btn-sm" data-action="show-privacy">${icon('shield', 14)} Privacy details</button>
        </div>
      </div>
      <div class="card card-pad" style="margin-top:16px">
        <h3 style="font-size:13px;margin-bottom:6px">Privacy by design</h3>
        <p class="muted" style="font-size:12px;line-height:1.7">Taskio does not create accounts, send analytics, or contact a server. Your data never leaves this device unless you export it yourself. Password Manager and FileBox contents are encrypted at rest; their master passwords are never stored anywhere.</p>
      </div>
      <p class="tiny subtle" style="margin-top:16px;text-align:center">Designed &amp; developed by Shan Khalam. © ${new Date().getFullYear()} Taskio.</p>
    </section>`;
  }

  /* ------------------------------ Mounting -------------------------------- */

  function mountSection(section) {
    if (section === 'appearance') {
      content.querySelectorAll('[data-theme-choice]').forEach((button) => {
        button.addEventListener('click', async () => {
          const theme = button.dataset.themeChoice;
          applyTheme(theme);
          await store.saveSettings({ theme });
          content.querySelectorAll('[data-theme-choice]').forEach((node) => {
            const active = node.dataset.themeChoice === theme;
            node.classList.toggle('is-active', active);
            if (node.classList.contains('theme-swatch')) node.setAttribute('aria-pressed', String(active));
          });
          toast(`Theme set to ${theme === 'system' ? 'system' : theme}.`, { type: 'info' });
        });
      });
      content.querySelectorAll('[data-accent-choice]').forEach((button) => {
        button.addEventListener('click', async () => {
          const accent = button.dataset.accentChoice;
          applyAccent(accent);
          await store.saveSettings({ accent });
          content.querySelectorAll('[data-accent-choice]').forEach((node) => node.classList.toggle('is-active', node === button));
          toast('Accent colour updated.', { type: 'info' });
        });
      });
      content.querySelectorAll('[data-setting]').forEach((control) => {
        control.addEventListener('change', async () => {
          const key = control.dataset.setting;
          const value = control.type === 'checkbox' ? control.checked : control.value;
          await store.saveSettings({ [key]: value });
          if (key === 'compactMode') document.body.classList.toggle('compact', Boolean(value));
          if (key === 'reduceMotion') document.body.classList.toggle('reduce-motion', Boolean(value));
          if (key === 'sidebarCollapsed') document.body.classList.toggle('sidebar-collapsed', Boolean(value));
          toast('Appearance updated.', { type: 'info', duration: 1600 });
        });
      });
      return;
    }

    if (section === 'profile') {
      const name = content.querySelector('#profile-name');
      const email = content.querySelector('#profile-email');
      const save = async () => {
        await store.saveSettings({ userName: name.value.trim() || 'Local user', userEmail: email.value.trim() });
        document.dispatchEvent(new CustomEvent('taskio:profile-changed'));
        toast('Profile updated.', { type: 'success' });
      };
      name?.addEventListener('change', save);
      email?.addEventListener('change', save);
      return;
    }

    if (section === 'formats') {
      const refresh = () => {
        const preview = content.querySelector('#format-preview');
        if (preview) preview.textContent = formatPreview();
      };
      content.querySelectorAll('[data-setting]').forEach((control) => {
        control.addEventListener('change', async () => {
          let value = control.value;
          if (control.dataset.setting === 'weekStart') value = Number(value);
          await store.saveSettings({ [control.dataset.setting]: value });
          refresh();
          toast('Format updated.', { type: 'info', duration: 1600 });
        });
      });
      content.querySelectorAll('[data-time-choice]').forEach((button) => {
        button.addEventListener('click', async () => {
          await store.saveSettings({ timeFormat: button.dataset.timeChoice });
          content.querySelectorAll('[data-time-choice]').forEach((node) => node.classList.toggle('is-active', node === button));
          refresh();
        });
      });
      return;
    }

    if (section === 'notifications') {
      content.querySelectorAll('[data-setting]').forEach((control) => {
        control.addEventListener('change', async () => {
          await store.saveSettings({ [control.dataset.setting]: control.checked });
          toast('Notification preference saved.', { type: 'info', duration: 1600 });
        });
      });
      content.querySelector('[data-action="request-permission"]')?.addEventListener('click', async () => {
        if (!('Notification' in window)) return;
        try {
          const permission = await Notification.requestPermission();
          settingsState.permission = permission;
          content.innerHTML = sectionMarkup('notifications');
          mountSection('notifications');
          toast(permission === 'granted' ? 'Desktop notifications enabled.' : 'Notification permission was not granted.', { type: permission === 'granted' ? 'success' : 'warning' });
        } catch (error) {
          toastError(error, 'Could not request notification permission.');
        }
      });
      content.querySelector('[data-action="test-notification"]')?.addEventListener('click', () => {
        try {
          new Notification('Taskio', { body: 'Desktop notifications are working.', icon: 'assets/icons/icon-192.png' });
          toast('Test notification sent.', { type: 'success' });
        } catch (error) {
          toastError(error, 'Could not send a notification.');
        }
      });
      return;
    }

    if (section === 'security') {
      content.querySelectorAll('[data-setting]').forEach((control) => {
        control.addEventListener('change', async () => {
          const value = Number(control.value);
          await store.saveSettings({ [control.dataset.setting]: value });
          toast('Security setting saved.', { type: 'info', duration: 1600 });
        });
      });
      content.querySelector('[data-action="lock-all"]')?.addEventListener('click', () => {
        document.dispatchEvent(new CustomEvent('taskio:lock-all'));
        toast('Encrypted vaults locked.', { type: 'success' });
      });
      content.querySelector('[data-action="clear-clipboard"]')?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText('');
          toast('Clipboard cleared.', { type: 'success' });
        } catch {
          toast('Could not access the clipboard.', { type: 'warning' });
        }
      });
      return;
    }

    if (section === 'backup') {
      content.querySelector('[data-action="backup-plain"]')?.addEventListener('click', async () => {
        try {
          await downloadBackup({ encrypted: false });
          toast('Backup downloaded.', { type: 'success' });
          activate('backup');
        } catch (error) {
          toastError(error, 'Could not create a backup.');
        }
      });
      content.querySelector('[data-action="backup-encrypted"]')?.addEventListener('click', () => openEncryptedBackup(() => activate('backup')));
      content.querySelector('[data-action="restore"]')?.addEventListener('click', () => openRestore(() => activate('backup')));
      return;
    }

    if (section === 'data') {
      loadStorage();
      content.querySelector('[data-action="refresh-storage"]')?.addEventListener('click', loadStorage);
      content.querySelector('[data-action="persist-storage"]')?.addEventListener('click', async () => {
        if (!navigator.storage?.persist) { toast('This browser does not support persistent storage.', { type: 'warning' }); return; }
        const granted = await navigator.storage.persist();
        toast(granted ? 'Persistent storage granted.' : 'The browser did not grant persistent storage.', { type: granted ? 'success' : 'warning' });
      });
      content.querySelector('[data-action="clear-activity"]')?.addEventListener('click', async () => {
        const ok = await confirmDialog({ title: 'Clear activity log?', message: 'Recent activity entries will be deleted. Your data is not affected.', confirmText: 'Clear log', danger: true });
        if (!ok) return;
        await db.clear('activity');
        await store.reload('activity');
        toast('Activity log cleared.', { type: 'success' });
        activate('data');
      });
      content.querySelector('[data-action="reset-app"]')?.addEventListener('click', resetApplication);
      return;
    }

    if (section === 'about') {
      content.querySelector('[data-action="check-update"]')?.addEventListener('click', async () => {
        try {
          const registration = await navigator.serviceWorker?.getRegistration();
          if (!registration) { toast('Taskio is running without a service worker.', { type: 'info' }); return; }
          await registration.update();
          toast('Checked for updates.', { type: 'success' });
        } catch {
          toast('Update check is not available right now.', { type: 'warning' });
        }
      });
      content.querySelector('[data-action="install-app"]')?.addEventListener('click', async () => {
        const prompt = window.__taskioInstallPrompt;
        if (!prompt) { toast('Install is not available in this browser.', { type: 'info' }); return; }
        prompt.prompt();
        const choice = await prompt.userChoice;
        toast(choice.outcome === 'accepted' ? 'Taskio installed.' : 'Install dismissed.', { type: choice.outcome === 'accepted' ? 'success' : 'info' });
        window.__taskioInstallPrompt = null;
        content.querySelector('[data-action="install-app"]')?.setAttribute('hidden', '');
      });
      content.querySelector('[data-action="show-privacy"]')?.addEventListener('click', () => {
        const handle = openModal({
          title: 'Privacy details',
          size: 'lg',
          body: `<div class="stack-sm" style="font-size:12.5px;line-height:1.7;color:var(--text-2)">
            <p><strong style="color:var(--text)">Local-first.</strong> Taskio stores all data in your browser (IndexedDB) or in a local SQLite database when installed as the desktop app. Nothing is uploaded.</p>
            <p><strong style="color:var(--text)">No accounts.</strong> There is no sign-up, no server session and no tracking pixel. The app works completely offline after the first load.</p>
            <p><strong style="color:var(--text)">Encrypted secrets.</strong> Password Manager and FileBox encrypt each record with AES-256-GCM. Keys are derived from your master password with PBKDF2-HMAC-SHA-256 (310,000 iterations) and held only in memory while unlocked.</p>
            <p><strong style="color:var(--text)">Backups are yours.</strong> Exported files are created in your browser and saved directly to your device. Encrypted backups can only be opened with the passphrase you chose.</p>
            <p><strong style="color:var(--text)">You are in control.</strong> You can export or erase every record at any time from Settings → Storage & data.</p>
          </div>`,
          footer: '<button class="btn btn-primary" data-close>Close</button>',
        });
        handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
      });
      return;
    }
  }

  /* ------------------------------- Storage -------------------------------- */

  async function loadStorage() {
    const card = content.querySelector('#storage-card');
    if (!card) return;
    const bar = content.querySelector('#storage-meter-bar');
    const used = content.querySelector('#storage-used');
    const quota = content.querySelector('#storage-quota');
    const breakdown = content.querySelector('#storage-breakdown');
    try {
      const summary = await storageSummary();
      settingsState.storage = summary;
      if (bar) bar.style.width = `${Math.max(summary.percent, summary.usage ? 1 : 0)}%`;
      if (used) used.textContent = `${fmtBytes(summary.usage)} used`;
      if (quota) quota.textContent = summary.quota ? `${fmtBytes(summary.quota)} available` : 'Quota not reported';
      if (breakdown) {
        breakdown.innerHTML = Object.entries(summary.counts)
          .filter(([, count]) => count > 0)
          .sort((a, b) => b[1] - a[1])
          .map(([name, count]) => `<div class="row-between"><span>${escapeHtml(STORE_LABELS[name] || name)}</span><span class="mono">${fmtNumber(count)}</span></div>`)
          .join('') || '<p class="tiny subtle">No records stored yet.</p>';
      }
    } catch (error) {
      if (breakdown) breakdown.innerHTML = `<p class="tiny text-danger">${escapeHtml(error.message || 'Could not read storage usage.')}</p>`;
    }
  }

  /* ------------------------------- Actions -------------------------------- */

  async function resetApplication() {
    const value = await promptDialog({
      title: 'Reset Taskio?',
      label: 'Type DELETE to confirm',
      placeholder: 'DELETE',
      confirmText: 'Erase everything',
      hint: 'This removes all local records, including encrypted vaults and settings. Export a backup first if you need one.',
      validate: (input) => (input === 'DELETE' ? '' : 'Type DELETE exactly to continue.'),
    });
    if (value !== 'DELETE') return;
    const ok = await confirmDialog({
      title: 'Erase all data?',
      message: 'Every action, task, note, expense, password record, file and setting will be permanently deleted from this device.',
      confirmText: 'Erase everything',
      danger: true,
    });
    if (!ok) return;
    try {
      await db.clearAll();
      for (const key of Object.keys(store.cache)) store.cache[key] = [];
      await store.saveSettings({ ...DEFAULT_SETTINGS, seededVersion: 0 }, { silent: true });
      toast('All local data erased. Reloading…', { type: 'success' });
      setTimeout(() => { location.hash = '#/dashboard'; location.reload(); }, 900);
    } catch (error) {
      toastError(error, 'Could not erase local data.');
    }
  }

  root.addEventListener('click', async (event) => {
    const navButton = event.target.closest('[data-section]');
    if (navButton) { activate(navButton.dataset.section); return; }
    if (event.target.closest('[data-action="lock-all"]')) {
      document.dispatchEvent(new CustomEvent('taskio:lock-all'));
      toast('Encrypted vaults locked.', { type: 'success' });
      return;
    }
    if (event.target.closest('[data-action="backup-now"]')) {
      try { await downloadBackup({ encrypted: false }); toast('Backup downloaded.', { type: 'success' }); }
      catch (error) { toastError(error, 'Could not create a backup.'); }
    }
  });

  document.addEventListener('online', updateOnlineStatus);
  document.addEventListener('offline', updateOnlineStatus);
  function updateOnlineStatus() {
    const el = content.querySelector('#offline-status');
    if (el) el.textContent = `${navigator.onLine ? 'Online' : 'Offline'} · service worker`;
  }

  activate(initial);

  return () => {
    document.removeEventListener('online', updateOnlineStatus);
    document.removeEventListener('offline', updateOnlineStatus);
  };
}

/* -------------------------------------------------------------------------- */
/* Formatting preview                                                          */
/* -------------------------------------------------------------------------- */

function formatPreview() {
  const now = new Date();
  const date = fmtDate(now);
  const time = new Intl.DateTimeFormat(store.setting('locale') || 'en-US', {
    hour: '2-digit', minute: '2-digit', hour12: store.setting('timeFormat') !== '24h',
  }).format(now);
  let money = '';
  try {
    money = new Intl.NumberFormat(store.setting('locale') || 'en-US', {
      style: 'currency', currency: store.setting('currency') || 'USD',
    }).format(1234.56);
  } catch { money = '1,234.56'; }
  const number = fmtNumber(1234567.89, 2);
  return `${date} · ${time} · ${money} · ${number}`;
}

/* -------------------------------------------------------------------------- */
/* Encrypted backup                                                            */
/* -------------------------------------------------------------------------- */

function openEncryptedBackup(onDone) {
  const handle = openModal({
    title: 'Encrypted backup',
    subtitle: 'Seal a complete copy of Taskio with a passphrase.',
    iconName: 'shield',
    body: `<div class="stack-sm">
      <div class="field"><label for="bk-pass">Passphrase *</label><input class="input" id="bk-pass" type="password" autocomplete="new-password" placeholder="At least 8 characters" /></div>
      <div class="field"><label for="bk-pass2">Confirm passphrase</label><input class="input" id="bk-pass2" type="password" autocomplete="new-password" /></div>
      <div class="lock-warning">${icon('alert', 15)}<span>This passphrase cannot be recovered. Store it safely and separately from the backup file.</span></div>
      <p class="hint">The file is encrypted locally with PBKDF2 and AES-256-GCM before it is downloaded.</p>
    </div>`,
    footer: '<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Download encrypted backup</button>',
  });
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    const pass = handle.body.querySelector('#bk-pass').value;
    const confirm = handle.body.querySelector('#bk-pass2').value;
    if (pass.length < 8) { toast('Use at least 8 characters.', { type: 'warning' }); return; }
    if (pass !== confirm) { toast('Passphrases do not match.', { type: 'warning' }); return; }
    const button = handle.footer.querySelector('[data-save]');
    button.disabled = true;
    button.textContent = 'Encrypting…';
    try {
      await downloadBackup({ encrypted: true, passphrase: pass });
      toast('Encrypted backup downloaded.', { type: 'success' });
      handle.close();
      onDone?.();
    } catch (error) {
      toastError(error, 'Could not create the encrypted backup.');
      button.disabled = false;
      button.textContent = 'Download encrypted backup';
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Restore                                                                     */
/* -------------------------------------------------------------------------- */

function openRestore(onDone) {
  let file = null;
  const handle = openModal({
    title: 'Restore from backup',
    subtitle: 'Import a Taskio backup file.',
    iconName: 'database',
    body: `<div class="stack-sm">
      <div class="field"><label for="rs-file">Backup file *</label><input class="input" id="rs-file" type="file" accept=".json,.taskio,application/json" /></div>
      <div class="field"><label for="rs-pass">Passphrase (encrypted backups only)</label><input class="input" id="rs-pass" type="password" autocomplete="off" placeholder="Leave blank for plain JSON" /></div>
      <label class="checkbox"><input type="checkbox" id="rs-replace" /><span>Replace all existing data instead of merging</span></label>
      <div class="lock-warning">${icon('alert', 15)}<span>Restoring is destructive when “replace” is selected. Export a backup of the current data first.</span></div>
    </div>`,
    footer: '<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Restore backup</button>',
  });
  handle.body.querySelector('#rs-file').addEventListener('change', (event) => { file = event.target.files?.[0] || null; });
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!file) { toast('Choose a backup file first.', { type: 'warning' }); return; }
    const pass = handle.body.querySelector('#rs-pass').value;
    const replace = handle.body.querySelector('#rs-replace').checked;
    const button = handle.footer.querySelector('[data-save]');
    button.disabled = true;
    button.textContent = 'Restoring…';
    try {
      const payload = await parseBackupFile(file, pass);
      const ok = await confirmDialog({
        title: 'Restore this backup?',
        message: replace
          ? 'All current records will be replaced by the backup contents.'
          : 'Backup records will be merged with your current data. Existing records with the same identifier are updated.',
        confirmText: replace ? 'Replace everything' : 'Merge records',
        danger: replace,
      });
      if (!ok) { button.disabled = false; button.textContent = 'Restore backup'; return; }
      const report = await applyBackup(payload, { replace });
      document.dispatchEvent(new CustomEvent('taskio:data-restored'));
      toast(`Restored ${report.imported} records from ${report.stores} collections.`, { type: 'success' });
      handle.close();
      onDone?.();
    } catch (error) {
      toastError(error, 'Could not restore this backup.');
      button.disabled = false;
      button.textContent = 'Restore backup';
    }
  });
}
