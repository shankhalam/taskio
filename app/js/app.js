/* ==========================================================================
   Taskio — app.js
   Application bootstrap and shell wiring: navigation, quick add, notification
   centre, profile menu, keyboard shortcuts, storage meter, PWA registration
   and the hash router.
   ========================================================================== */

import { store } from './core/store.js';
import { router } from './core/router.js';
import { icon, hydrateIcons, MODULE_ICONS } from './core/icons.js';
import {
  $, $$, escapeHtml, fmtBytes, fmtRelative, initials, isPast, isToday,
  dayDiff, todayISO, truncate, pluralize,
} from './core/utils.js';
import { toast, initDropdowns } from './core/ui.js';
import { initTheme, toggleTheme, applyTheme, applyAccent } from './core/theme.js';
import { initSearch, openPalette } from './core/search.js';
import { storageSummary } from './core/backup.js';

import { renderDashboard } from './modules/dashboard.js';
import { renderActions } from './modules/actions.js';
import { renderExpenses, budgetAlerts } from './modules/expenses.js';
import { renderPasswords, passwordAlerts } from './modules/passwords.js';
import { renderTodos } from './modules/todos.js';
import { renderKanban } from './modules/kanban.js';
import { renderNotes } from './modules/notes.js';
import { renderBookmarks } from './modules/bookmarks.js';
import { renderCalendar } from './modules/calendar.js';
import { renderFilebox } from './modules/filebox.js';
import { renderPrints } from './modules/prints.js';
import { renderSettings } from './modules/settings.js';
import { renderQr } from './modules/qr.js';
import { renderMusic } from './modules/music.js';
import { renderNewspaper } from './modules/newspaper.js';
import {
  startSync, completeOAuthFromUrl, consumeOAuthError, getSyncState, syncNow,
  onSyncStatus, SYNC_PROVIDERS,
} from './core/sync.js';

const APP_VERSION = '2.0.1';

const NAV_GROUPS = [
  {
    label: 'Workspace',
    items: [
      ['dashboard', 'Dashboard'],
      ['actions', 'Action Tracker'],
      ['todos', 'To-Do'],
      ['kanban', 'Kanban Board'],
      ['notes', 'Notes'],
      ['calendar', 'Calendar Notes'],
      ['bookmarks', 'Bookmarks'],
    ],
  },
  {
    label: 'Money',
    items: [['expenses', 'Expense Tracker']],
  },
  {
    label: 'Media & tools',
    items: [
      ['newspaper', 'Newspaper'],
      ['music', 'Music Player'],
      ['qr', 'QR & Barcode'],
    ],
  },
  {
    label: 'Security',
    items: [
      ['passwords', 'Password Manager'],
      ['filebox', 'FileBox'],
    ],
  },
  {
    label: 'Office',
    items: [
      ['prints', 'Utility Prints'],
      ['settings', 'Settings'],
    ],
  },
];

const PAGE_TITLES = {
  dashboard: 'Dashboard',
  actions: 'Action Tracker',
  expenses: 'Expense Tracker',
  passwords: 'Password Manager',
  todos: 'To-Do',
  kanban: 'Kanban Board',
  notes: 'Notes',
  bookmarks: 'Bookmarks',
  calendar: 'Calendar Notes',
  newspaper: 'Newspaper',
  music: 'Music Player',
  qr: 'QR & Barcode',
  filebox: 'FileBox',
  prints: 'Utility Prints',
  settings: 'Settings',
};

const QUICK_ADD = [
  ['actions?new=1', 'Action item', 'Commitment or follow-up', 'actions'],
  ['todos?new=1', 'Task', 'Add to your to-do list', 'todos'],
  ['notes?new=1', 'Note', 'Write something down', 'notes'],
  ['calendar?new=1', 'Calendar event', 'Schedule a date', 'calendar'],
  ['expenses?new=1', 'Expense', 'Record money in or out', 'wallet'],
  ['bookmarks?new=1', 'Bookmark', 'Save a link', 'bookmark'],
  ['kanban?new=1', 'Kanban card', 'Add a card to your board', 'kanban'],
  ['prints', 'Print document', 'Open office templates', 'prints'],
  ['filebox', 'FileBox', 'Open encrypted files', 'filebox'],
];

let notificationsSeen = false;
let notificationSignature = '';
let storageTimer = null;
let changeTimer = null;

/* -------------------------------------------------------------------------- */
/* Boot                                                                        */
/* -------------------------------------------------------------------------- */

function restoreShellPreferences() {
  document.body.classList.toggle('sidebar-collapsed', Boolean(store.setting('sidebarCollapsed')));
  document.body.classList.toggle('compact', Boolean(store.setting('compactMode')));
  document.body.classList.toggle('reduce-motion', Boolean(store.setting('reduceMotion')));
}

let sidebarTooltip = null;

function showSidebarTooltip(anchor) {
  if (!document.body.classList.contains('sidebar-collapsed')) return;
  if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 900px)').matches) return;
  const label = anchor?.dataset?.tooltip;
  if (!label) return;
  if (!sidebarTooltip) {
    sidebarTooltip = document.createElement('div');
    sidebarTooltip.className = 'sidebar-tooltip';
    sidebarTooltip.setAttribute('role', 'tooltip');
    document.body.append(sidebarTooltip);
  }
  const rect = anchor.getBoundingClientRect();
  sidebarTooltip.textContent = label;
  sidebarTooltip.hidden = false;
  sidebarTooltip.style.left = `${Math.round(rect.right + 12)}px`;
  sidebarTooltip.style.top = `${Math.round(rect.top + rect.height / 2)}px`;
}

function hideSidebarTooltip() {
  if (sidebarTooltip) sidebarTooltip.hidden = true;
}

async function boot() {
  const splash = $('#boot-splash');
  const app = $('#app');

  try {
    await store.init();
    restoreShellPreferences();
    initTheme();
    initSearch();
    initDropdowns();

    const oauthResult = await completeOAuthFromUrl().catch((error) => ({ ok: false, message: error.message || 'Could not finish cloud sign-in.' }));
    startSync();
    registerSyncToasts();

    registerRoutes();
    buildShell();
    wireShell();

    router.onChange(({ name }) => {
      updateActiveNav(name);
      document.title = `${PAGE_TITLES[name] || 'Taskio'} · Taskio`;
      document.body.classList.remove('nav-open');
    });

    router.start($('#view'), 'dashboard');
    hydrateIcons();
    updateProfileUI();
    updateSidebarButtons();
    updateStorageMeter();
    refreshNotifications();
    registerPWA();

    app.hidden = false;
    requestAnimationFrame(() => {
      splash?.classList.add('is-hidden');
      setTimeout(() => splash?.remove(), 400);
    });

    window.Taskio = { version: APP_VERSION, store, router };

    if (oauthResult?.ok) {
      const label = SYNC_PROVIDERS[oauthResult.providerId]?.label || 'cloud provider';
      toast(`${label} connected. Creating your Taskio folder and syncing your data…`, { type: 'success', duration: 4500 });
      syncNow()
        .then(() => toast(`Synced with ${label}. Your online Taskio folder is now the primary copy.`, { type: 'success', duration: 3500 }))
        .catch((error) => {
          toast(`Could not finish the first ${label} sync: ${error?.message || String(error)}`, { type: 'error', duration: 7000 });
        });
    } else if (oauthResult) {
      const storedError = consumeOAuthError();
      toast(oauthResult.message || storedError || 'Cloud sign-in was not completed.', { type: 'error', duration: 7000 });
    } else {
      const oauthError = consumeOAuthError();
      if (oauthError) toast(oauthError, { type: 'error', duration: 7000 });
      const syncState = getSyncState();
      if (syncState.mode === 'online' && syncState.connected) {
        if (syncState.online || !syncState.requiresNetwork) {
          // Online Mode treats the Taskio folder as primary; pull and merge
          // as soon as the app starts. Folder Sync works even without network.
          syncNow().catch(() => {});
        } else {
          toast('You are offline. Taskio is using the local database; changes will sync when you reconnect.', { type: 'info', duration: 5000 });
        }
      }
    }

    setTimeout(maybeSendDailyNotification, 2500);
  } catch (error) {
    console.error('Taskio failed to start', error);
    if (splash) {
      splash.innerHTML = `<div class="boot-logo">${icon('alert', 30)}<span>Taskio could not start</span></div>
        <p style="max-width:46ch;text-align:center;line-height:1.6">${escapeHtml(error.message || String(error))}</p>
        <button class="btn btn-primary" onclick="location.reload()">${icon('refresh', 16)} Try again</button>`;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Router                                                                      */
/* -------------------------------------------------------------------------- */

function registerRoutes() {
  router
    .register('dashboard', renderDashboard)
    .register('actions', renderActions)
    .register('expenses', renderExpenses)
    .register('passwords', renderPasswords)
    .register('todos', renderTodos)
    .register('kanban', renderKanban)
    .register('notes', renderNotes)
    .register('bookmarks', renderBookmarks)
    .register('calendar', renderCalendar)
    .register('filebox', renderFilebox)
    .register('prints', renderPrints)
    .register('qr', renderQr)
    .register('music', renderMusic)
    .register('newspaper', renderNewspaper)
    .register('settings', renderSettings);
}

let lastSyncError = '';
let syncToastUnsub = null;

function registerSyncToasts() {
  lastSyncError = getSyncState().lastError || '';
  syncToastUnsub?.();
  syncToastUnsub = onSyncStatus((syncState) => {
    if (syncState.lastError && syncState.lastError !== lastSyncError && !syncState.running) {
      const inSyncSettings = router.current() === 'settings' && String(location.hash).includes('section=sync');
      if (!inSyncSettings) {
        toast(`Cloud sync: ${syncState.lastError}`, { type: 'warning', duration: 6000 });
      }
    }
    lastSyncError = syncState.lastError || '';
  });
}

/* -------------------------------------------------------------------------- */
/* Shell construction                                                          */
/* -------------------------------------------------------------------------- */

function navCounts() {
  const counts = {
    actions: store.all('actions').filter((item) => item.status !== 'completed').length,
    todos: store.all('todos').filter((item) => !item.completed).length,
    notes: store.all('notes').length,
    bookmarks: store.all('bookmarks').length,
    prints: store.all('prints').length,
  };
  return counts;
}

function buildShell() {
  renderNav();
  renderQuickAdd();
  renderNotifications();
  renderProfileMenu();
  updateProfileUI();
  updateSidebarButtons();
  hydrateIcons();
}

function renderNav() {
  const nav = $('#nav');
  if (!nav) return;
  const counts = navCounts();
  const current = router.current() || 'dashboard';
  nav.innerHTML = NAV_GROUPS.map((group) => `
    <div class="nav-section-label">${escapeHtml(group.label)}</div>
    ${group.items.map(([route, label]) => {
      const count = counts[route];
      const show = ['actions', 'todos', 'notes', 'bookmarks', 'prints'].includes(route) && count > 0;
      return `<a class="nav-item ${current === route ? 'is-active' : ''}" href="#/${route}" data-route-name="${route}" data-tooltip="${escapeHtml(label)}" ${current === route ? 'aria-current="page"' : ''}>
        <span class="nav-icon">${icon(MODULE_ICONS[route] || 'circle', 19)}</span>
        <span class="nav-label">${escapeHtml(label)}</span>
        ${show ? `<span class="nav-count">${count > 99 ? '99+' : count}</span>` : ''}
      </a>`;
    }).join('')}
  `).join('');
}

function renderQuickAdd() {
  const menu = $('#quick-add-menu');
  if (!menu) return;
  menu.innerHTML = `
    <div class="menu-label">Create</div>
    ${QUICK_ADD.slice(0, 7).map(([hash, title, sub, iconName]) => `
      <button class="menu-item" data-hash="#/${hash}">
        ${icon(iconName, 17)}
        <span style="min-width:0"><strong style="display:block;font-size:12.5px;font-weight:600">${escapeHtml(title)}</strong><span class="tiny subtle">${escapeHtml(sub)}</span></span>
      </button>`).join('')}
    <div class="menu-sep"></div>
    <button class="menu-item" data-hash="#/prints">${icon('prints', 17)}<span>Browse print templates</span></button>
    <button class="menu-item" data-hash="#/filebox">${icon('filebox', 17)}<span>Open encrypted FileBox</span></button>`;
}

function renderProfileMenu() {
  const menu = $('#profile-menu');
  if (!menu) return;
  menu.innerHTML = `
    <div class="menu-head">
      <div class="row" style="gap:10px;min-width:0">
        <span class="avatar" id="profile-menu-avatar">${escapeHtml(initials(store.setting('userName') || 'Local user'))}</span>
        <div style="min-width:0"><strong style="display:block;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(store.setting('userName') || 'Local user')}</strong><span class="tiny subtle" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(store.setting('userEmail') || 'Local profile')}</span></div>
      </div>
    </div>
    <div class="menu-body">
      <button class="menu-item" data-hash="#/settings">${icon('settings', 17)}<span>Settings</span></button>
      <button class="menu-item" data-hash="#/settings?section=profile">${icon('user', 17)}<span>Edit profile</span></button>
      <button class="menu-item" data-hash="#/settings?section=backup">${icon('database', 17)}<span>Backup & restore</span><span class="menu-hint">${store.setting('lastBackupAt') ? fmtRelative(store.setting('lastBackupAt')) : 'Never'}</span></button>
      <button class="menu-item" data-hash="#/settings?section=shortcuts">${icon('keyboard', 17)}<span>Keyboard shortcuts</span></button>
      <div class="menu-sep"></div>
      <button class="menu-item" data-action="toggle-theme">${icon('theme', 17)}<span>Switch theme</span></button>
      <button class="menu-item" data-action="lock-all">${icon('lock', 17)}<span>Lock encrypted vaults</span></button>
      <button class="menu-item" data-hash="#/settings?section=about">${icon('info', 17)}<span>About Taskio</span></button>
    </div>`;
}

/* -------------------------------------------------------------------------- */
/* Notifications                                                               */
/* -------------------------------------------------------------------------- */

function computeNotifications() {
  if (!store.setting('notifications')) return [];
  const items = [];

  if (store.setting('dueReminders')) {
    store.all('actions')
      .filter((item) => item.status !== 'completed' && item.due && (isPast(item.due) || isToday(item.due)))
      .slice(0, 4)
      .forEach((item) => items.push({
        kind: 'due',
        iconName: 'actions',
        title: item.title,
        sub: isPast(item.due) ? 'Action overdue' : 'Action due today',
        hash: `#/actions?q=${encodeURIComponent(item.title)}`,
        at: item.due,
      }));

    store.all('todos')
      .filter((item) => !item.completed && item.due && (isPast(item.due) || isToday(item.due)))
      .slice(0, 4)
      .forEach((item) => items.push({
        kind: 'due',
        iconName: 'todos',
        title: item.title,
        sub: isPast(item.due) ? 'Task overdue' : 'Task due today',
        hash: `#/todos?q=${encodeURIComponent(item.title)}`,
        at: item.due,
      }));

    const today = todayISO();
    store.all('events')
      .filter((event) => event.date === today)
      .slice(0, 3)
      .forEach((event) => items.push({
        kind: 'event',
        iconName: 'calendar',
        title: event.title,
        sub: `Today${event.time ? ` at ${event.time}` : ''}`,
        hash: `#/calendar?date=${today}`,
        at: event.time || event.date,
      }));
  }

  if (store.setting('budgetAlerts')) {
    budgetAlerts().slice(0, 3).forEach((budget) => items.push({
      kind: 'budget',
      iconName: 'wallet',
      title: `${budget.category} budget exceeded`,
      sub: `Spent ${Math.round(budget.percent)}% of the monthly limit`,
      hash: '#/expenses',
    }));
  }

  passwordAlerts().slice(0, 3).forEach((alert) => items.push({
    kind: 'security',
    iconName: 'key',
    title: alert.title,
    sub: alert.sub,
    hash: alert.hash,
  }));

  const lastBackup = store.setting('lastBackupAt');
  if (!lastBackup || -dayDiff(lastBackup) > 7) {
    items.push({
      kind: 'backup',
      iconName: 'database',
      title: 'Back up your Taskio data',
      sub: lastBackup ? `Last backup ${fmtRelative(lastBackup)}` : 'No backup has been created yet',
      hash: '#/settings?section=backup',
    });
  }

  return items.slice(0, 9);
}

function refreshNotifications() {
  const items = computeNotifications();
  const signature = items.map((item) => `${item.kind}:${item.title}`).join('|');
  if (signature !== notificationSignature) {
    notificationSignature = signature;
    notificationsSeen = false;
  }
  renderNotifications(items);
}

function renderNotifications(items = computeNotifications()) {
  const menu = $('#notification-menu');
  const dot = $('#notification-dot');
  if (dot) dot.hidden = !items.length || notificationsSeen;
  if (!menu) return;
  if (!items.length) {
    menu.innerHTML = `<div class="menu-head"><strong>Notifications</strong><span class="badge badge-success">All clear</span></div>
      <div class="menu-body"><div style="text-align:center;padding:24px 16px;color:var(--text-3)">
        <span style="display:inline-flex;width:38px;height:38px;border-radius:50%;background:var(--surface-2);align-items:center;justify-content:center;margin-bottom:8px">${icon('check-circle', 19)}</span>
        <div style="font-size:12.5px;color:var(--text-2);font-weight:600">You are all caught up</div>
        <div class="tiny subtle" style="margin-top:2px">Due items and alerts will appear here.</div>
      </div></div>`;
    return;
  }
  menu.innerHTML = `
    <div class="menu-head"><strong>Notifications</strong><span class="badge badge-info">${items.length}</span></div>
    <div class="menu-body">
      ${items.map((item) => `<button class="menu-item" data-hash="${escapeHtml(item.hash)}" style="align-items:flex-start">
        <span class="icon" style="margin-top:2px">${icon(item.iconName, 16)}</span>
        <span style="min-width:0;flex:1">
          <strong style="display:block;font-size:12px;font-weight:600;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(item.title)}</strong>
          <span class="tiny subtle" style="display:block;margin-top:1px">${escapeHtml(item.sub)}</span>
        </span>
        ${item.at ? `<span class="menu-hint">${escapeHtml(fmtRelative(item.at))}</span>` : ''}
      </button>`).join('')}
    </div>
    <div class="menu-foot"><button class="btn btn-ghost btn-sm full" data-action="notifications-read">${icon('check-check', 14)} Mark all as read</button></div>`;
}

async function maybeSendDailyNotification() {
  if (!store.setting('notifications') || !store.setting('dueReminders')) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const key = `taskio:notified:${todayISO()}`;
  try { if (localStorage.getItem(key)) return; } catch { /* ignore */ }
  const due = computeNotifications().filter((item) => item.kind === 'due');
  if (!due.length) return;
  try {
    new Notification('Taskio — items need attention', {
      body: `${pluralize(due.length, 'item')} due or overdue today. Open Taskio to review.`,
      icon: 'assets/icons/icon-192.png',
      tag: 'taskio-due',
    });
    localStorage.setItem(key, '1');
  } catch { /* notifications may be unavailable */ }
}

/* -------------------------------------------------------------------------- */
/* Shell events                                                                */
/* -------------------------------------------------------------------------- */

function wireShell() {
  document.addEventListener('click', async (event) => {
    const hashTarget = event.target.closest('[data-hash]');
    if (hashTarget) {
      event.preventDefault();
      router.navigate(hashTarget.dataset.hash.replace(/^#/, ''));
      return;
    }

    const routeTarget = event.target.closest('[data-route]');
    if (routeTarget) {
      event.preventDefault();
      router.navigate(routeTarget.dataset.route.replace(/^#/, ''));
      return;
    }

    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) {
      if (document.body.classList.contains('nav-open') && !event.target.closest('.sidebar') && !event.target.closest('[data-action="toggle-mobile-nav"]')) {
        document.body.classList.remove('nav-open');
      }
      return;
    }

    if (action === 'toggle-theme') {
      toast(`Theme: ${toggleTheme()}`, { type: 'info', duration: 1800 });
      return;
    }
    if (action === 'toggle-sidebar') { toggleSidebar(); return; }
    if (action === 'toggle-mobile-nav') {
      document.body.classList.toggle('nav-open');
      return;
    }
    if (action === 'lock-all') {
      document.dispatchEvent(new CustomEvent('taskio:lock-all'));
      toast('Encrypted vaults locked.', { type: 'success' });
      return;
    }
    if (action === 'notifications-read') {
      notificationsSeen = true;
      renderNotifications();
      toast('Notifications marked as read.', { type: 'info', duration: 1600 });
      return;
    }
  });

  $('#global-search')?.addEventListener('click', () => openPalette());

  $('[data-dropdown="notifications"] [data-dropdown-trigger]')?.addEventListener('click', () => {
    notificationsSeen = true;
    const dot = $('#notification-dot');
    if (dot) dot.hidden = true;
  });

  document.addEventListener('click', (event) => {
    if (event.target.closest('.nav-item')) document.body.classList.remove('nav-open');
  });

  document.addEventListener('pointerover', (event) => {
    const item = event.target.closest?.('.nav-item[data-tooltip]');
    if (item) showSidebarTooltip(item);
  });
  document.addEventListener('pointerout', (event) => {
    if (event.target.closest?.('.nav-item[data-tooltip]') && !event.relatedTarget?.closest?.('.nav-item[data-tooltip]')) hideSidebarTooltip();
  });
  document.addEventListener('focusin', (event) => {
    const item = event.target.closest?.('.nav-item[data-tooltip]');
    if (item) showSidebarTooltip(item);
  });
  document.addEventListener('focusout', (event) => {
    if (event.target.closest?.('.nav-item[data-tooltip]')) hideSidebarTooltip();
  });
  window.addEventListener('scroll', hideSidebarTooltip, true);

  document.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName || '') || event.target?.isContentEditable;

    if (mod && event.key.toLowerCase() === 'j') {
      event.preventDefault();
      toast(`Theme: ${toggleTheme()}`, { type: 'info', duration: 1800 });
      return;
    }
    if (mod && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      toggleSidebar();
      return;
    }
    if (mod && event.key.toLowerCase() === 'n' && !typing) {
      event.preventDefault();
      createInCurrentModule();
      return;
    }
    if (mod && event.key.toLowerCase() === 's' && router.current() === 'prints') {
      event.preventDefault();
      document.querySelector('[data-action="save"]')?.click();
      return;
    }
    if (mod && event.key.toLowerCase() === 'p' && router.current() === 'prints') {
      event.preventDefault();
      document.querySelector('[data-action="print"]')?.click();
      return;
    }
    if (event.key === '?' && !typing && !mod) {
      event.preventDefault();
      router.navigate('settings?section=shortcuts');
      return;
    }
    if (event.key === 'Escape') {
      document.body.classList.remove('nav-open');
    }
  });

  document.addEventListener('taskio:profile-changed', () => {
    updateProfileUI();
    renderProfileMenu();
  });
  document.addEventListener('taskio:data-restored', () => {
    renderNav();
    updateProfileUI();
    renderProfileMenu();
    refreshNotifications();
    updateStorageMeter();
  });

  store.on('change', scheduleChangeRefresh);
  store.on('settings:changed', (patch) => {
    if ('theme' in patch) applyTheme(patch.theme);
    if ('accent' in patch) applyAccent(patch.accent);
    if ('compactMode' in patch) document.body.classList.toggle('compact', Boolean(patch.compactMode));
    if ('reduceMotion' in patch) document.body.classList.toggle('reduce-motion', Boolean(patch.reduceMotion));
    if ('sidebarCollapsed' in patch) {
      document.body.classList.toggle('sidebar-collapsed', Boolean(patch.sidebarCollapsed));
      updateSidebarButtons();
    }
    if ('userName' in patch || 'userEmail' in patch) { updateProfileUI(); renderProfileMenu(); }
    if ('notifications' in patch || 'dueReminders' in patch || 'budgetAlerts' in patch) refreshNotifications();
    scheduleStorageRefresh();
  });

  window.addEventListener('online', () => toast('You are back online. Taskio still works offline.', { type: 'info' }));
  window.addEventListener('offline', () => toast('You are offline. Everything continues to work locally.', { type: 'info' }));
}

function scheduleChangeRefresh() {
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => {
    renderNav();
    updateActiveNav(router.current() || 'dashboard');
    refreshNotifications();
    scheduleStorageRefresh();
  }, 220);
}

function scheduleStorageRefresh() {
  clearTimeout(storageTimer);
  storageTimer = setTimeout(updateStorageMeter, 1800);
}

function toggleSidebar() {
  const collapsed = !document.body.classList.contains('sidebar-collapsed');
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  hideSidebarTooltip();
  store.saveSettings({ sidebarCollapsed: collapsed }, { silent: true }).catch(console.error);
  updateSidebarButtons();
}

function updateSidebarButtons() {
  const collapsed = document.body.classList.contains('sidebar-collapsed');
  const sidebarButton = $('.sidebar-collapse');
  if (sidebarButton) {
    sidebarButton.innerHTML = icon(collapsed ? 'chevrons-right' : 'chevrons-left', 18);
    sidebarButton.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    sidebarButton.title = `${collapsed ? 'Expand' : 'Collapse'} sidebar (Ctrl+B)`;
  }
  const desktopButton = $('#sidebar-toggle-desktop');
  if (desktopButton) {
    desktopButton.innerHTML = icon(collapsed ? 'chevrons-right' : 'chevrons-left', 19);
    desktopButton.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    desktopButton.title = 'Toggle sidebar (Ctrl+B)';
  }
  const mobileButton = $('[data-action="toggle-mobile-nav"]');
  if (mobileButton) mobileButton.innerHTML = icon('menu', 19);
}

function updateActiveNav(name) {
  $$('#nav .nav-item').forEach((item) => {
    const active = item.dataset.routeName === name;
    item.classList.toggle('is-active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
}

function updateProfileUI() {
  const name = store.setting('userName') || 'Local user';
  const email = store.setting('userEmail') || 'Local profile';
  const letters = initials(name) || 'LU';
  $$('#sidebar-avatar, #topbar-avatar, #profile-menu-avatar').forEach((node) => { node.textContent = letters; });
  const sidebarName = $('#sidebar-user-name');
  if (sidebarName) sidebarName.textContent = name;
  const meta = $('.sidebar-user-meta small');
  if (meta) meta.textContent = 'Private by default · by Shan Khalam';
  const profileMeta = $('#profile-menu .menu-head .tiny');
  if (profileMeta) profileMeta.textContent = email;
  const avatar = $('#topbar-avatar');
  if (avatar) avatar.title = name;
}

function createInCurrentModule() {
  const name = router.current();
  if (!name || name === 'settings') return;
  if (name === 'dashboard') { openPalette(); return; }
  if (name === 'prints') { router.navigate('prints?template=invoice'); return; }
  router.navigate(`${name}?new=1`);
}

/* -------------------------------------------------------------------------- */
/* Storage meter                                                               */
/* -------------------------------------------------------------------------- */

async function updateStorageMeter() {
  const meter = $('#storage-meter');
  if (!meter) return;
  try {
    const summary = await storageSummary();
    meter.hidden = false;
    const label = $('#storage-label');
    if (label) {
      label.textContent = summary.quota
        ? `${fmtBytes(summary.usage)} / ${fmtBytes(summary.quota)}`
        : fmtBytes(summary.usage);
    }
    const bar = $('#storage-bar');
    if (bar) bar.style.width = `${Math.max(summary.percent, summary.usage ? 1 : 0)}%`;
    meter.title = `${summary.kind === 'sqlite' ? 'SQLite' : 'IndexedDB'} · ${fmtBytes(summary.usage)} used`;
  } catch {
    meter.hidden = true;
  }
}

/* -------------------------------------------------------------------------- */
/* PWA                                                                         */
/* -------------------------------------------------------------------------- */

function registerPWA() {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    window.__taskioInstallPrompt = event;
    const button = document.getElementById('install-app-btn');
    if (button) button.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    window.__taskioInstallPrompt = null;
    const button = document.getElementById('install-app-btn');
    if (button) button.hidden = true;
    toast('Taskio installed. You can launch it from your app menu.', { type: 'success' });
  });

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', async () => {
      try {
        const registration = await navigator.serviceWorker.register('./sw.js');
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing;
          worker?.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              toast('A new Taskio version is ready. Reload to update.', {
                type: 'info', duration: 8000,
                action: { label: 'Reload', onClick: () => location.reload() },
              });
            }
          });
        });
      } catch (error) {
        console.warn('Service worker registration failed', error);
      }
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Start                                                                       */
/* -------------------------------------------------------------------------- */

boot();
