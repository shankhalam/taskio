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
import {
  NEWS_COUNTRIES, DEFAULT_NEWS_PROXY, getNewsCountry, getNewsLanguage,
} from '../core/news.js';
import { hasBrowserTranslator } from '../core/translate.js';
import {
  SYNC_PROVIDERS, SYNC_STRATEGIES, SYNC_FOLDER_NAME, getSyncState, onSyncStatus, syncNow, beginOAuth,
  disconnectProvider, setOfflineMode, setOnlineMode, getProviderConfig,
  defaultRedirectUri, isProviderConnected, saveStoredClientSecret,
  chooseFolderSyncFolder, isFolderSyncSupported,
} from '../core/sync.js';

const SECTIONS = [
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'profile', label: 'Profile', icon: 'user' },
  { id: 'formats', label: 'Formats & region', icon: 'globe' },
  { id: 'news', label: 'News & translation', icon: 'newspaper' },
  { id: 'notifications', label: 'Notifications', icon: 'bell' },
  { id: 'security', label: 'Security', icon: 'shield' },
  { id: 'backup', label: 'Backup & restore', icon: 'database' },
  { id: 'sync', label: 'Cloud sync', icon: 'cloud' },
  { id: 'data', label: 'Storage & data', icon: 'hard-drive' },
  { id: 'shortcuts', label: 'Shortcuts', icon: 'keyboard' },
  { id: 'support', label: 'Support Taskio', icon: 'coffee' },
  { id: 'about', label: 'About Taskio', icon: 'info' },
];

const BUY_ME_A_COFFEE_URL = 'https://www.buymeacoffee.com/shankhalam';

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
  syncQueue: 'Sync queue',
};

const settingsState = { section: 'appearance', storage: null, permission: 'default', syncUnsub: null, syncProvider: '' };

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
/* Provider sign-in setup                                                      */
/* -------------------------------------------------------------------------- */

function handleOAuthOutcome(result, providerId) {
  if (result?.connected) {
    const label = SYNC_PROVIDERS[result.providerId || providerId]?.label || 'Cloud provider';
    toast(`${label} connected. Creating your Taskio folder and syncing your data…`, { type: 'success', duration: 4500 });
    syncNow()
      .then(() => toast(`Synced with ${label}. Your online Taskio folder is now the primary copy.`, { type: 'success', duration: 3500 }))
      .catch((error) => { toastError(error, 'Sync failed. Local data is unchanged.'); });
    return true;
  }
  if (result?.canceled) {
    toast('Sign-in was cancelled.', { type: 'info', duration: 2500 });
    return false;
  }
  if (result && result.ok === false) {
    toast(result.message || 'Sign-in was not completed.', { type: 'error', duration: 7000 });
    return false;
  }
  return false;
}

function openProviderSetup(providerId, afterSave = null) {
  const provider = SYNC_PROVIDERS[providerId];
  if (!provider) return;
  const config = getProviderConfig(providerId) || {};
  const handle = openModal({
    title: `Connect ${provider.label}`,
    subtitle: 'Add your own provider app details once, then sign in. Taskio stores them only on this device.',
    size: 'md',
    iconName: provider.icon,
    body: `<div class="stack-sm">
      <p class="muted" style="font-size:12px;line-height:1.65">${escapeHtml(provider.setupHint)}</p>
      <div class="field"><label for="sync-setup-client-id">OAuth client ID *</label><input class="input" id="sync-setup-client-id" value="${escapeHtml(config.clientId || '')}" placeholder="Paste your client ID" autocomplete="off" /></div>
      ${provider.secretOptional
        ? `<div class="field"><label for="sync-setup-secret">Client secret *</label><input class="input" id="sync-setup-secret" type="password" value="${escapeHtml(config.clientSecret || '')}" placeholder="Required for Google web clients; stored on this device only" autocomplete="off" /></div>`
        : `<div class="field"><label for="sync-setup-secret">Client secret</label><input class="input" id="sync-setup-secret" value="Not required for ${escapeHtml(provider.label)} (PKCE)" disabled /></div>`}
      <div class="field"><label for="sync-setup-redirect">Redirect URI</label><input class="input" id="sync-setup-redirect" value="${escapeHtml(config.redirectUri || defaultRedirectUri())}" autocomplete="off" /><span class="hint">${escapeHtml(`${provider.redirectHint}${window.taskioDesktop?.oauth?.start ? ' Desktop completes sign-in in a dedicated Taskio window when the provider redirects to this exact URI.' : ''}`)}</span></div>
      <div class="sync-setup" style="margin-top:0">
        <span class="tiny subtle" style="line-height:1.65">Taskio automatically creates a dedicated <code>${escapeHtml(SYNC_FOLDER_NAME)}/</code> folder in ${escapeHtml(provider.dataFolder)} for your sync database. When Online Mode is on, that online folder is the primary copy and the local database is used whenever you are offline.</span>
      </div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <a class="btn btn-sm" href="${escapeHtml(provider.consoleUrl)}" target="_blank" rel="noopener noreferrer">${icon('external-link', 13)} Open provider console</a>
      </div>
      <div class="sync-error" id="sync-setup-error" role="alert" hidden></div>
    </div>`,
    footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-continue>Continue to sign in</button>',
  });
  const errorEl = handle.modal.querySelector('#sync-setup-error');
  const fail = (message, focusId) => {
    errorEl.textContent = message;
    errorEl.hidden = false;
    if (focusId) handle.modal.querySelector(`#${focusId}`)?.focus();
  };
  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-continue]').addEventListener('click', async () => {
    const clientId = handle.modal.querySelector('#sync-setup-client-id')?.value.trim() || '';
    const clientSecret = provider.secretOptional
      ? (handle.modal.querySelector('#sync-setup-secret')?.value.trim() || '')
      : '';
    const redirectUri = handle.modal.querySelector('#sync-setup-redirect')?.value.trim() || defaultRedirectUri();
    if (!clientId) { fail('Enter the OAuth client ID from your provider app.', 'sync-setup-client-id'); return; }
    if (providerId === 'google-drive' && !clientSecret) {
      fail('Google web OAuth clients require the client secret for the token exchange.', 'sync-setup-secret');
      return;
    }
    if (!/^https?:\/\//i.test(redirectUri)) { fail('The redirect URI must be an http(s) URL.', 'sync-setup-redirect'); return; }
    const button = handle.footer.querySelector('[data-continue]');
    button.disabled = true;
    try {
      saveStoredClientSecret(providerId, clientSecret);
      await store.saveSettings({
        syncConfigs: { ...(store.setting('syncConfigs') || {}), [providerId]: { clientId, redirectUri } },
      });
      errorEl.hidden = true;
      handle.close();
      afterSave?.();
      toast(`Redirecting to ${provider.label} to sign in…`, { type: 'info', duration: 2500 });
      const result = await beginOAuth(providerId, { clientId, clientSecret, redirectUri });
      handleOAuthOutcome(result, providerId);
    } catch (error) {
      button.disabled = false;
      fail(error?.message || 'Could not start the sign-in flow.');
    }
  });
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
    settingsState.syncUnsub?.();
    settingsState.syncUnsub = null;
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

    if (section === 'news') {
      const country = getNewsCountry(store.setting('newsCountry') || 'IN');
      const language = getNewsLanguage(country.code, store.setting('newsLanguage') || country.languages[0].code);
      const browserTranslator = hasBrowserTranslator();
      return `<section class="settings-section is-active">
        <h2>News &amp; translation</h2>
        <p>Choose your newspaper edition and optional translation provider. Feeds are fetched only when you open the Newspaper module.</p>
        <div class="card card-pad">
          ${row('Country', 'Edition used by the Newspaper module.', `<select class="select" data-setting="newsCountry">${NEWS_COUNTRIES.map((item) => `<option value="${escapeHtml(item.code)}" ${item.code === country.code ? 'selected' : ''}>${escapeHtml(item.name)}</option>`).join('')}</select>`)}
          <div class="setting-row">
            <div class="setting-row-text"><strong>Language</strong><span>Languages available for the selected country.</span></div>
            <div class="setting-row-control"><select class="select" data-setting="newsLanguage">${country.languages.map((item) => `<option value="${escapeHtml(item.code)}" ${item.code === language.code ? 'selected' : ''}>${escapeHtml(item.label)}</option>`).join('')}</select></div>
          </div>
          ${row('Default layout', 'How headlines are displayed in Newspaper.', select('newsLayout', [['grid', 'Grid'], ['cards', 'Cards'], ['list', 'List']], store.setting('newsLayout') || 'grid'))}
          ${row('Auto-refresh', 'Refresh headlines while the Newspaper module is open.', toggle('newsAutoRefresh', store.setting('newsAutoRefresh')))}
          <div class="setting-row" style="display:block">
            <div class="setting-row-text" style="margin-bottom:8px"><strong>Fallback proxy</strong><span>Used only when the browser blocks a direct feed request (CORS). Keep <code>{url}</code> as the encoded feed placeholder. JSON and XML responses are supported; built-in public relays are tried if this one fails. Clear the field to disable all fallbacks.</span></div>
            <input class="input" type="url" data-setting="newsProxy" value="${escapeHtml(store.setting('newsProxy') ?? DEFAULT_NEWS_PROXY)}" placeholder="https://api.rss2json.com/v1/api.json?rss_url={url}" />
          </div>
        </div>
        <div class="card card-pad" style="margin-top:16px">
          <div class="section-head" style="margin-bottom:8px">
            <h3 style="font-size:13px">Translation</h3>
            <span class="badge ${browserTranslator ? 'badge-success' : 'badge-neutral'}">${browserTranslator ? 'Browser translator available' : 'Endpoint optional'}</span>
          </div>
          <p class="muted" style="font-size:12px;line-height:1.6">Translation in Notes is optional and runs only when you press Translate. If your browser provides the built-in Translator API it is used first; otherwise Taskio can call a LibreTranslate-compatible endpoint that you configure here.</p>
          <div class="grid grid-2" style="margin-top:12px">
            <div class="field"><label for="translate-endpoint">LibreTranslate-compatible endpoint</label><input class="input" id="translate-endpoint" type="url" data-setting="translateEndpoint" value="${escapeHtml(store.setting('translateEndpoint') || '')}" placeholder="https://libretranslate.example.com" autocomplete="off" /></div>
            <div class="field"><label for="translate-api-key">API key (optional)</label><input class="input" id="translate-api-key" type="password" data-setting="translateApiKey" value="${escapeHtml(store.setting('translateApiKey') || '')}" placeholder="Only if your endpoint requires one" autocomplete="off" /></div>
          </div>
          <p class="hint">The endpoint and key are stored on this device only and are not included in cloud sync. Nothing is sent to the endpoint unless you explicitly translate a passage.</p>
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

    if (section === 'sync') {
      const state = getSyncState();
      const providerId = state.providerId || settingsState.syncProvider || 'google-drive';
      settingsState.syncProvider = providerId;
      const provider = SYNC_PROVIDERS[providerId] || SYNC_PROVIDERS['google-drive'];
      const isFolder = provider.kind === 'folder';
      const folderSupported = isFolderSyncSupported();
      const config = getProviderConfig(provider.id) || {};
      const hasCredentials = Boolean(config.clientId && (!provider.secretOptional || config.clientSecret));
      const connected = Boolean(state.providerId && isProviderConnected(state.providerId));
      const activeProvider = state.providerId ? SYNC_PROVIDERS[state.providerId] : null;
      const online = state.online !== false;
      const canSyncWithoutNetwork = !state.requiresNetwork;
      const statusLabel = state.mode !== 'online'
        ? 'Offline Mode'
        : !connected
          ? 'Online Mode · not connected'
          : online || canSyncWithoutNetwork
            ? 'Online Mode · connected'
            : 'Online Mode · offline (local fallback)';
      const autoLabel = isFolder || activeProvider?.kind === 'folder' ? 'Auto-sync changes' : 'Auto-sync when online';
      const lastResult = state.lastResult;
      const resultLine = lastResult && !state.lastError
        ? `Last sync: ${Number(lastResult.added) || 0} added, ${Number(lastResult.updated) || 0} updated${Number(lastResult.removed) ? `, ${Number(lastResult.removed)} removed` : ''}${Number(lastResult.conflicts) ? `, ${Number(lastResult.conflicts)} conflict${Number(lastResult.conflicts) === 1 ? '' : 's'} resolved` : ''}${lastResult.pushed === false ? ' · already up to date' : ''}.`
        : '';
      return `<section class="settings-section is-active">
        <h2>Cloud sync <span class="badge badge-neutral">Optional</span></h2>
        <p>Taskio is offline-first. By default everything stays on this device. In Online Mode, your Taskio <code>${escapeHtml(SYNC_FOLDER_NAME)}/</code> folder becomes the primary copy and the local database is kept as an automatic offline fallback.</p>
        <div class="card card-pad">
          <div class="sync-hero">
            <span class="brand-mark" style="width:40px;height:40px">${icon('cloud', 22)}</span>
            <div style="flex:1;min-width:200px">
              <strong style="display:block;font-size:13.5px">${state.mode === 'online' ? 'Online Mode' : 'Offline Mode'}</strong>
              <span class="tiny subtle">${state.mode === 'online'
                ? (connected
                  ? (online || canSyncWithoutNetwork ? 'Your Taskio folder is the primary copy. Changes sync automatically.' : 'You are offline — using the local database until you reconnect.')
                  : (isFolder ? 'Choose a folder to start syncing.' : 'Sign in to a provider to start syncing.'))
                : 'No sync requests are made. Local data stays untouched.'}</span>
            </div>
            <div class="segmented" role="tablist" aria-label="Sync mode">
              <button data-sync-mode="offline" class="${state.mode !== 'online' ? 'is-active' : ''}" role="tab" aria-selected="${state.mode !== 'online'}">${icon('cloud-off', 14)} Offline</button>
              <button data-sync-mode="online" class="${state.mode === 'online' ? 'is-active' : ''}" role="tab" aria-selected="${state.mode === 'online'}">${icon('cloud', 14)} Online</button>
            </div>
          </div>
          <dl class="sync-status-grid">
            <div class="sync-status-tile"><dt>Status</dt><dd>${escapeHtml(statusLabel)}</dd></div>
            <div class="sync-status-tile"><dt>Provider</dt><dd>${activeProvider ? escapeHtml(activeProvider.label) : 'Not connected'}</dd></div>
            <div class="sync-status-tile"><dt>Data folder</dt><dd>${escapeHtml(SYNC_FOLDER_NAME)}/</dd></div>
            <div class="sync-status-tile"><dt>Last sync</dt><dd>${state.lastSyncAt ? escapeHtml(fmtRelative(state.lastSyncAt)) : 'Never'}</dd></div>
            <div class="sync-status-tile"><dt>Pending changes</dt><dd>${state.pending ? `<span class="sync-pending">${icon('clock', 13)} ${Number(state.pendingCount) || 1} waiting</span>` : 'None'}</dd></div>
          </dl>
          ${state.mode === 'online' && state.localFallback ? `<div class="sync-fallback" role="status">${icon('cloud-off', 14)} You’re offline. Taskio is using the local database as a fallback; changes are saved locally and will sync to your Taskio folder when you reconnect.</div>` : ''}
          ${state.lastError ? `<div class="sync-error" role="alert">${icon('alert', 14)} ${escapeHtml(state.lastError)}</div>` : ''}
          ${resultLine ? `<p class="tiny subtle" style="margin-top:10px">${escapeHtml(resultLine)}</p>` : ''}
          <div class="sync-actions">
            <button class="btn btn-primary btn-sm" data-sync-action="now" ${state.mode !== 'online' || !connected || state.running ? 'disabled' : ''}>${icon('refresh-cw', 14)} ${state.running ? 'Syncing…' : 'Sync now'}</button>
            ${connected && activeProvider ? `<button class="btn btn-sm btn-danger-soft" data-sync-action="disconnect">${icon('log-out', 14)} Disconnect ${escapeHtml(activeProvider.label)}</button>` : ''}
            <label class="row tiny" style="gap:7px;margin-left:auto;cursor:pointer">
              <span>${autoLabel}</span>
              <span class="switch"><input type="checkbox" data-sync-pref="auto" ${state.auto ? 'checked' : ''} aria-label="${escapeHtml(autoLabel)}" /><span class="track"></span></span>
            </label>
          </div>
          <p class="sync-mode-note">${icon('shield-check', 13)} Online Mode uses your <code>${escapeHtml(SYNC_FOLDER_NAME)}/</code> folder as primary and the local database as an offline fallback. Disconnecting or switching to Offline Mode never deletes local data. Changes made offline are queued and merged the next time you sync. ${isFolder
            ? 'Folder access and the sync snapshot stay on this device and in the folder you choose; the snapshot is a normal JSON file readable by anyone with access to that folder.'
            : 'OAuth tokens and client secrets stay in this browser’s local storage only and are never included in backups or sync snapshots.'}</p>
        </div>
        <div class="card card-pad" style="margin-top:16px">
          <h3 style="font-size:13px;margin-bottom:4px">Provider</h3>
          <p class="muted" style="font-size:12px;line-height:1.6">Click a provider to sign in with its official OAuth 2.0 + PKCE API, or choose <strong>Folder Sync</strong> to use a folder already synced by Google Drive, Dropbox, OneDrive, Syncthing, Nextcloud or a shared drive — no sign-in or API setup. For OAuth providers Taskio has no bundled secrets: you add your own free provider app credentials once, then Taskio creates a dedicated <code>${escapeHtml(SYNC_FOLDER_NAME)}/</code> folder automatically.</p>
          <div class="sync-provider-grid" aria-label="Sync providers">
            ${Object.values(SYNC_PROVIDERS).map((item) => {
              const isConnected = state.providerId === item.id && isProviderConnected(item.id);
              const itemConfig = getProviderConfig(item.id) || {};
              const itemIsFolder = item.kind === 'folder';
              const isConfigured = itemIsFolder
                ? Boolean(itemConfig.connected)
                : Boolean(itemConfig.clientId && (!item.secretOptional || itemConfig.clientSecret));
              const selected = item.id === provider.id;
              const statusText = isConnected
                ? (itemIsFolder ? 'Connected · click to change folder' : 'Connected · click to sign in again')
                : itemIsFolder
                  ? (isFolderSyncSupported() ? 'Choose a folder · no sign-in' : 'Needs desktop or Chrome/Edge')
                  : isConfigured ? 'Ready · click to sign in' : 'Click to set up & sign in';
              return `<button type="button" class="sync-provider ${selected ? 'is-active' : ''}" data-sync-provider="${escapeHtml(item.id)}" title="${itemIsFolder ? 'Sync through a folder you already sync' : `Sign in with ${escapeHtml(item.label)}`}">
                <span class="sp-icon">${icon(item.icon, 18)}</span>
                <span style="min-width:0"><strong>${escapeHtml(item.label)}</strong><span>${escapeHtml(statusText)}</span></span>
                ${isConnected ? '<span class="badge badge-success" style="margin-left:auto">Connected</span>' : ''}
              </button>`;
            }).join('')}
          </div>
          ${isFolder ? `
          <div class="sync-setup">
            <div class="row-between" style="gap:10px;flex-wrap:wrap">
              <div>
                <strong style="font-size:12.5px">Folder Sync</strong>
                <span class="tiny subtle" style="display:block;margin-top:3px;line-height:1.6">Dedicated folder: <code>${escapeHtml(SYNC_FOLDER_NAME)}/</code> inside the folder you choose — created automatically on first sync.</span>
                ${config.connected ? `<span class="tiny subtle" style="display:block;margin-top:3px;line-height:1.6">Selected: <code>${escapeHtml(config.folderName || 'Chosen folder')}</code>${config.folderPath ? ` · ${escapeHtml(config.folderPath)}` : ''}</span>` : ''}
              </div>
            </div>
            <div class="sync-actions" style="margin-top:0">
              <button class="btn btn-primary btn-sm" data-sync-action="connect" ${folderSupported ? '' : 'disabled'}>${icon('folder', 14)} ${connected && state.providerId === 'folder' ? 'Change folder' : 'Choose folder'}</button>
            </div>
            <p class="hint" style="margin:0">No OAuth, client ID, secret or redirect URI is needed. Pick a folder that your cloud drive app already syncs; other devices choose the same folder. Taskio reads and writes <code>${escapeHtml(SYNC_FOLDER_NAME)}/${escapeHtml('taskio-sync.json')}</code> inside it.</p>
            ${folderSupported ? '' : '<p class="hint" style="margin:0">Folder Sync works in Taskio Desktop or a Chromium browser (Chrome/Edge). In other browsers use Backup &amp; restore to move data manually.</p>'}
          </div>` : `
          <div class="sync-setup">
            <div class="row-between" style="gap:10px;flex-wrap:wrap">
              <div>
                <strong style="font-size:12.5px">${escapeHtml(provider.label)}</strong>
                <span class="tiny subtle" style="display:block;margin-top:3px;line-height:1.6">Dedicated folder: <code>${escapeHtml(SYNC_FOLDER_NAME)}/</code> in ${escapeHtml(provider.dataFolder)} — created automatically on first sync.</span>
              </div>
            </div>
            <div class="sync-actions" style="margin-top:0">
              <button class="btn btn-primary btn-sm" data-sync-action="connect">${icon('cloud', 14)} ${connected && state.providerId === provider.id ? 'Reconnect' : 'Connect'} ${escapeHtml(provider.label)}</button>
              <button class="btn btn-sm" data-sync-action="edit-setup">${icon('settings', 14)} App credentials</button>
              <a class="btn btn-sm" href="${escapeHtml(provider.consoleUrl)}" target="_blank" rel="noopener noreferrer">${icon('external-link', 13)} Provider console</a>
            </div>
            <p class="hint" style="margin:0">${hasCredentials ? 'OAuth app credentials are saved on this device. Click the provider or Connect to sign in.' : 'No OAuth app credentials saved yet. Click the provider or Connect to add them once, then continue to sign in.'}${config.clientId ? ` Redirect URI: <code>${escapeHtml(config.redirectUri || defaultRedirectUri())}</code>` : ''}</p>
          </div>`}
        </div>
        <div class="card card-pad" style="margin-top:16px">
          <h3 style="font-size:13px;margin-bottom:6px">Merge preferences</h3>
          ${row('Conflict handling', 'Used when the same record changed on two devices since the last sync.', select('syncConflict', SYNC_STRATEGIES.map((item) => [item.id, item.label]), store.setting('syncConflict') || 'newest'))}
          <p class="hint" style="margin-top:8px">Records are matched across devices by permanent ID and last-modified time. Deletions use tombstones so removed items are not re-created by another device. Snapshot format: <code>taskio-cloud-sync</code> v1.</p>
        </div>
        <div class="card card-pad" style="margin-top:16px">
          <h3 style="font-size:13px;margin-bottom:6px">What gets synced?</h3>
          <p class="muted" style="font-size:12px;line-height:1.7">Actions, tasks, boards, notes, bookmarks, events, expenses, accounts, budgets, FileBox files, encrypted vault records and print documents. Vault and file contents stay encrypted. Sync preferences, OAuth tokens, device identity and local appearance settings are never uploaded.</p>
        </div>
      </section>`;
    }

    if (section === 'data') {
      return `<section class="settings-section is-active">
        <h2>Storage & data</h2>
        <p>Everything is stored locally using ${storageKind === 'sqlite' ? 'SQLite' : 'IndexedDB'}. No telemetry, no account, and no sync unless you explicitly enable it.</p>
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

    if (section === 'support') {
      return `<section class="settings-section is-active">
        <h2>Support Taskio</h2>
        <p>Taskio is free, open source and has no telemetry or ads. If it helps your day, you can buy the developer a coffee.</p>
        <div class="card card-pad coffee-card">
          <div class="coffee-hero">
            <span class="coffee-icon">${icon('coffee', 28)}</span>
            <div class="coffee-copy">
              <h3>Buy me a coffee</h3>
              <p>Support ongoing development, accessibility fixes and new offline features. Contributions are completely optional — every feature of Taskio stays free and local-first.</p>
            </div>
          </div>
          <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:16px">
            <a class="btn btn-primary coffee-link" href="${BUY_ME_A_COFFEE_URL}" target="_blank" rel="noopener noreferrer">${icon('coffee', 16)} Buy me a coffee</a>
            <a class="btn" href="https://github.com/shankhalam/taskio" target="_blank" rel="noopener noreferrer">${icon('external-link', 15)} View source on GitHub</a>
          </div>
          <p class="hint" style="margin-top:12px">The link opens buymeacoffee.com in a new tab. Taskio never sends any payment or personal data itself.</p>
        </div>
        <div class="card card-pad" style="margin-top:16px">
          <h3 style="font-size:13px;margin-bottom:6px">Other ways to help</h3>
          <p class="muted" style="font-size:12px;line-height:1.7">Star the repository, report issues with clear reproduction steps, improve documentation, or share Taskio with someone who needs a private offline workspace.</p>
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
          <div><strong style="display:block;font-size:16px">Taskio</strong><span class="tiny subtle">Version 2.0.1 · Productivity Suite</span></div>
        </div>
        <div class="detail-grid" style="grid-template-columns:1fr 1fr;gap:12px">
          <div><dt>Developer</dt><dd>Shan Khalam</dd></div>
          <div><dt>Storage engine</dt><dd>${storageKind === 'sqlite' ? 'SQLite (desktop)' : 'IndexedDB (web)'}</dd></div>
          <div><dt>Offline ready</dt><dd id="offline-status">${navigator.onLine ? 'Online' : 'Offline'} · service worker</dd></div>
          <div><dt>Data location</dt><dd>This device by default</dd></div>
          <div><dt>Telemetry</dt><dd>None</dd></div>
          <div><dt>Encryption</dt><dd>AES-256-GCM · PBKDF2</dd></div>
          <div><dt>Backups</dt><dd>Manual · portable</dd></div>
        </div>
        <div class="row" style="margin-top:18px;gap:8px;flex-wrap:wrap">
          <button class="btn btn-sm" data-action="check-update">${icon('refresh', 14)} Check for updates</button>
          <button class="btn btn-sm" data-action="install-app" id="install-app-btn" ${window.__taskioInstallPrompt ? '' : 'hidden'}>${icon('download', 14)} Install app</button>
          <button class="btn btn-sm" data-action="show-privacy">${icon('shield', 14)} Privacy details</button>
          <a class="btn btn-sm" href="${BUY_ME_A_COFFEE_URL}" target="_blank" rel="noopener noreferrer">${icon('coffee', 14)} Buy me a coffee</a>
        </div>
      </div>
      <div class="card card-pad" style="margin-top:16px">
        <h3 style="font-size:13px;margin-bottom:6px">Privacy by design</h3>
        <p class="muted" style="font-size:12px;line-height:1.7">Taskio does not create accounts or send analytics. Optional online features — cloud sync, newspaper feeds, radio, music and translation — contact a server only when you choose to use them or configure them. Otherwise your data never leaves this device unless you export it yourself. Password Manager and FileBox contents are encrypted at rest; their master passwords are never stored anywhere.</p>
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

    if (section === 'news') {
      const countrySelect = content.querySelector('[data-setting="newsCountry"]');
      countrySelect?.addEventListener('change', async () => {
        const country = getNewsCountry(countrySelect.value);
        await store.saveSettings({ newsCountry: country.code, newsLanguage: country.languages[0].code });
        content.innerHTML = sectionMarkup('news');
        mountSection('news');
        toast(`News edition set to ${country.name} · ${country.languages[0].label}.`, { type: 'info' });
      });
      content.querySelectorAll('[data-setting]').forEach((control) => {
        if (control === countrySelect) return;
        control.addEventListener('change', async () => {
          const key = control.dataset.setting;
          const value = control.type === 'checkbox' ? control.checked : control.value.trim();
          await store.saveSettings({ [key]: value });
          toast(key.startsWith('news') ? 'News preference saved.' : 'Translation preference saved.', { type: 'info', duration: 1800 });
        });
      });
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

    if (section === 'sync') {
      const rerender = () => {
        if (settingsState.section !== 'sync' || !content.isConnected) return;
        content.innerHTML = sectionMarkup('sync');
        mountSection('sync');
      };
      settingsState.syncUnsub?.();
      settingsState.syncUnsub = onSyncStatus(() => rerender());

      const startFolderConnect = async () => {
        if (!isFolderSyncSupported()) {
          toast('Folder Sync needs Taskio Desktop or a Chromium browser (Chrome/Edge). In other browsers use Backup & restore to move data manually.', { type: 'info', duration: 6000 });
          rerender();
          return;
        }
        try {
          toast('Choose a folder to use for Taskio sync…', { type: 'info', duration: 2200 });
          const result = await chooseFolderSyncFolder();
          if (!result || result.canceled) return;
          if (!result.ok) {
            toast(result.message || 'Could not choose that folder.', { type: 'error' });
            return;
          }
          toast('Folder Sync connected. Syncing your Taskio folder now…', { type: 'success', duration: 3500 });
          rerender();
          try {
            const report = await syncNow();
            toast(`Synced with Folder Sync — ${Number(report.added) || 0} added, ${Number(report.updated) || 0} updated${Number(report.conflicts) ? `, ${Number(report.conflicts)} conflict${Number(report.conflicts) === 1 ? '' : 's'} resolved` : ''}.`, { type: 'success' });
          } catch (error) {
            toastError(error, 'Sync failed. Local data is unchanged.');
          }
          rerender();
        } catch (error) {
          toastError(error, 'Could not connect Folder Sync.');
        }
      };

      const startProviderLogin = async (providerId) => {
        const provider = SYNC_PROVIDERS[providerId];
        if (!provider) return;
        if (provider.kind === 'folder') {
          await startFolderConnect();
          return;
        }
        const config = getProviderConfig(providerId) || {};
        const hasCredentials = Boolean(config.clientId && (!provider.secretOptional || config.clientSecret));
        if (!hasCredentials) {
          openProviderSetup(providerId, rerender);
          return;
        }
        try {
          toast(`Redirecting to ${provider.label} to sign in…`, { type: 'info', duration: 2500 });
          const result = await beginOAuth(providerId, {
            clientId: config.clientId,
            clientSecret: config.clientSecret || '',
            redirectUri: config.redirectUri || defaultRedirectUri(),
          });
          handleOAuthOutcome(result, providerId);
        } catch (error) {
          if (/secret/i.test(error?.message || '')) openProviderSetup(providerId, rerender);
          else toastError(error, 'Could not start the sign-in flow.');
        }
      };

      content.querySelectorAll('[data-sync-mode]').forEach((button) => {
        button.addEventListener('click', async () => {
          try {
            if (button.dataset.syncMode === 'offline') {
              await setOfflineMode();
              toast('Offline Mode enabled. Local data is unchanged.', { type: 'info' });
              rerender();
              return;
            }
            const current = getSyncState();
            const activeId = current.providerId || settingsState.syncProvider;
            if (!activeId || !isProviderConnected(activeId)) {
              toast('Connect a sync provider to enable Online Mode.', { type: 'info' });
              startProviderLogin(settingsState.syncProvider || activeId || 'google-drive');
              return;
            }
            await setOnlineMode(activeId);
            toast('Online Mode enabled. Your Taskio folder is now the primary copy.', { type: 'success' });
            syncNow().then(() => rerender()).catch(() => {});
            rerender();
          } catch (error) {
            toastError(error, 'Could not change the sync mode.');
          }
        });
      });

      content.querySelectorAll('[data-sync-provider]').forEach((button) => {
        button.addEventListener('click', () => {
          settingsState.syncProvider = button.dataset.syncProvider;
          startProviderLogin(button.dataset.syncProvider);
        });
      });

      content.querySelector('[data-sync-action="connect"]')?.addEventListener('click', () => {
        startProviderLogin(settingsState.syncProvider);
      });

      content.querySelector('[data-sync-action="edit-setup"]')?.addEventListener('click', () => {
        openProviderSetup(settingsState.syncProvider, rerender);
      });

      content.querySelector('[data-sync-pref="auto"]')?.addEventListener('change', async (event) => {
        await store.saveSettings({ syncAuto: Boolean(event.target.checked) });
        toast(event.target.checked ? 'Auto-sync enabled.' : 'Auto-sync paused. You can still sync manually.', { type: 'info', duration: 1800 });
      });

      content.querySelector('[data-setting="syncConflict"]')?.addEventListener('change', async (event) => {
        await store.saveSettings({ syncConflict: event.target.value });
        toast('Conflict preference saved.', { type: 'info', duration: 1800 });
      });

      content.querySelector('[data-sync-action="disconnect"]')?.addEventListener('click', async () => {
        const current = getSyncState();
        const label = SYNC_PROVIDERS[current.providerId]?.label || 'the provider';
        const ok = await confirmDialog({
          title: `Disconnect ${label}?`,
          message: 'Local data stays on this device and Online Mode is turned off. Your online Taskio folder is left untouched. Pending changes remain queued. You can reconnect at any time.',
          confirmText: 'Disconnect',
          danger: true,
        });
        if (!ok) return;
        try {
          await disconnectProvider();
          toast(`${label} disconnected. Local data is unchanged.`, { type: 'success' });
          rerender();
        } catch (error) {
          toastError(error, 'Could not disconnect the provider.');
        }
      });

      content.querySelector('[data-sync-action="now"]')?.addEventListener('click', async () => {
        try {
          const report = await syncNow();
          toast(`Sync complete — ${Number(report.added) || 0} added, ${Number(report.updated) || 0} updated${Number(report.conflicts) ? `, ${Number(report.conflicts)} conflict${Number(report.conflicts) === 1 ? '' : 's'} resolved` : ''}.`, { type: 'success' });
          rerender();
        } catch (error) {
          toastError(error, 'Sync failed. Local data is unchanged.');
        }
      });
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
    settingsState.syncUnsub?.();
    settingsState.syncUnsub = null;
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
