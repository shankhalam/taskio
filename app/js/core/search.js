/* ==========================================================================
   Taskio — core/search.js
   Global search / command palette. Modules with encrypted data (Password
   Manager, FileBox) register providers only while unlocked, so locked content
   can never leak into search results.
   ========================================================================== */

import { el, escapeHtml, highlight, matchesQuery, stripHtml, truncate, fmtDate, fmtMoney } from './utils.js';
import { icon } from './icons.js';
import { router } from './router.js';
import { store } from './store.js';
import { toggleTheme } from './theme.js';
import { toast } from './ui.js';

const providers = new Map();

/** Register a live search provider. Return an array of result objects. */
export function registerSearchProvider(id, fn) {
  providers.set(id, fn);
  return () => providers.delete(id);
}

const NAV = [
  ['dashboard', 'Dashboard'], ['actions', 'Action Tracker'], ['expenses', 'Expense Tracker'],
  ['passwords', 'Password Manager'], ['todos', 'To-Do'], ['kanban', 'Kanban Board'],
  ['notes', 'Notes'], ['bookmarks', 'Bookmarks'], ['calendar', 'Calendar Notes'],
  ['newspaper', 'Newspaper'], ['music', 'Music Player'],
  ['qr', 'QR & Barcode'], ['filebox', 'FileBox'], ['prints', 'Utility Prints'], ['settings', 'Settings'],
];

const MODULE_META = {
  dashboard: { icon: 'dashboard', label: 'Dashboard' },
  actions: { icon: 'actions', label: 'Action Tracker' },
  expenses: { icon: 'wallet', label: 'Expense Tracker' },
  passwords: { icon: 'key', label: 'Password Manager' },
  todos: { icon: 'todos', label: 'To-Do' },
  kanban: { icon: 'kanban', label: 'Kanban Board' },
  notes: { icon: 'notes', label: 'Notes' },
  bookmarks: { icon: 'bookmark', label: 'Bookmarks' },
  calendar: { icon: 'calendar', label: 'Calendar Notes' },
  newspaper: { icon: 'newspaper', label: 'Newspaper' },
  music: { icon: 'music', label: 'Music Player' },
  qr: { icon: 'qr', label: 'QR & Barcode' },
  filebox: { icon: 'filebox', label: 'FileBox' },
  prints: { icon: 'prints', label: 'Utility Prints' },
  settings: { icon: 'settings', label: 'Settings' },
};

function result({ iconName = 'circle', title, sub = '', hash = '', action = null, meta = '' }) {
  return { iconName, title, sub, hash, action, meta };
}

function baseResults(query) {
  const q = query.trim();
  const groups = [];

  if (!q) {
    groups.push({
      label: 'Jump to',
      items: NAV.map(([route, label]) => result({
        iconName: MODULE_META[route].icon,
        title: label,
        sub: 'Open module',
        hash: `#/${route}`,
      })),
    });
    groups.push({
      label: 'Quick actions',
      items: [
        result({ iconName: 'plus', title: 'New action item', sub: 'Action Tracker', hash: '#/actions?new=1' }),
        result({ iconName: 'plus', title: 'New task', sub: 'To-Do', hash: '#/todos?new=1' }),
        result({ iconName: 'plus', title: 'New note', sub: 'Notes', hash: '#/notes?new=1' }),
        result({ iconName: 'plus', title: 'New expense', sub: 'Expense Tracker', hash: '#/expenses?new=1' }),
        result({ iconName: 'plus', title: 'New bookmark', sub: 'Bookmarks', hash: '#/bookmarks?new=1' }),
        result({ iconName: 'plus', title: 'New event', sub: 'Calendar', hash: '#/calendar?new=1' }),
        result({ iconName: 'newspaper', title: 'Read headlines', sub: 'Newspaper', hash: '#/newspaper' }),
        result({ iconName: 'qr', title: 'Generate QR / barcode', sub: 'QR & Barcode', hash: '#/qr' }),
        result({ iconName: 'theme', title: 'Switch theme', sub: 'Light / dark / system', action: () => { toast(`Theme: ${toggleTheme()}`, { type: 'info' }); } }),
        result({ iconName: 'settings', title: 'Backup & restore', sub: 'Settings', hash: '#/settings?section=backup' }),
      ],
    });
    const activity = store.all('activity').slice(0, 5);
    if (activity.length) {
      groups.push({
        label: 'Recent activity',
        items: activity.map((entry) => result({
          iconName: MODULE_META[entry.module]?.icon || 'clock',
          title: entry.title,
          sub: `${MODULE_META[entry.module]?.label || entry.module} · ${entry.action}`,
          hash: `#/${entry.module}`,
        })),
      });
    }
    return groups;
  }

  const matches = (text) => matchesQuery(text, q);
  const groupsMap = new Map();
  const push = (group, item) => {
    if (!groupsMap.has(group)) groupsMap.set(group, []);
    groupsMap.get(group).push(item);
  };

  // Modules
  NAV.filter(([, label]) => matches(label)).forEach(([route, label]) => {
    push('Modules', result({ iconName: MODULE_META[route].icon, title: label, sub: 'Open module', hash: `#/${route}` }));
  });

  // Actions
  store.all('actions').filter((a) => matches(`${a.title} ${a.description || ''} ${(a.labels || []).join(' ')}`)).slice(0, 6).forEach((a) => {
    push('Actions', result({
      iconName: 'actions', title: a.title,
      sub: [a.status, a.due ? fmtDate(a.due) : ''].filter(Boolean).join(' · '),
      hash: `#/actions?q=${encodeURIComponent(a.title)}`,
    }));
  });

  // Tasks
  store.all('todos').filter((t) => matches(`${t.title} ${t.description || ''} ${(t.tags || []).join(' ')}`)).slice(0, 6).forEach((t) => {
    push('Tasks', result({
      iconName: 'todos', title: t.title,
      sub: [t.completed ? 'Completed' : 'Open', t.due ? fmtDate(t.due) : ''].filter(Boolean).join(' · '),
      hash: `#/todos?q=${encodeURIComponent(t.title)}`,
    }));
  });

  // Notes
  store.all('notes').filter((n) => matches(`${n.title} ${stripHtml(n.content)} ${(n.tags || []).join(' ')}`)).slice(0, 6).forEach((n) => {
    push('Notes', result({
      iconName: 'notes', title: n.title || 'Untitled note',
      sub: truncate(stripHtml(n.content), 80),
      hash: `#/notes?note=${n.id}`,
    }));
  });

  // Bookmarks
  store.all('bookmarks').filter((b) => matches(`${b.title} ${b.url} ${b.description || ''} ${(b.tags || []).join(' ')}`)).slice(0, 5).forEach((b) => {
    push('Bookmarks', result({
      iconName: 'bookmark', title: b.title, sub: b.url, hash: `#/bookmarks?q=${encodeURIComponent(b.title)}`,
    }));
  });

  // Expenses
  store.all('expenses').filter((x) => matches(`${x.description || ''} ${x.category || ''} ${x.notes || ''}`)).slice(0, 5).forEach((x) => {
    push('Expenses', result({
      iconName: 'wallet', title: x.description || x.category || 'Transaction',
      sub: `${x.type === 'income' ? 'Income' : 'Expense'} · ${fmtMoney(x.amount)} · ${fmtDate(x.date)}`,
      hash: `#/expenses?q=${encodeURIComponent(x.description || x.category || '')}`,
    }));
  });

  // Events
  store.all('events').filter((ev) => matches(`${ev.title} ${ev.notes || ''} ${ev.category || ''}`)).slice(0, 5).forEach((ev) => {
    push('Calendar', result({
      iconName: 'calendar', title: ev.title, sub: `${fmtDate(ev.date)}${ev.time ? ` · ${ev.time}` : ''}`,
      hash: `#/calendar?date=${ev.date}`,
    }));
  });

  // Kanban cards
  store.all('boards').forEach((board) => {
    (board.cards || []).filter((card) => !card.archived && matches(`${card.title} ${card.description || ''}`)).slice(0, 4).forEach((card) => {
      push('Kanban', result({
        iconName: 'kanban', title: card.title, sub: `${board.title} · ${card.priority || 'normal'}`,
        hash: `#/kanban?board=${board.id}&card=${card.id}`,
      }));
    });
  });

  // Registered secure providers
  providers.forEach((provider) => {
    try {
      const items = provider(q) || [];
      items.slice(0, 6).forEach((item) => push(item.group || 'Secure items', item));
    } catch (error) {
      console.warn('Search provider failed', error);
    }
  });

  // Commands
  const commands = [
    { title: 'Switch theme', iconName: 'theme', action: () => { toast(`Theme: ${toggleTheme()}`, { type: 'info' }); } },
    { title: 'Backup & restore', iconName: 'database', hash: '#/settings?section=backup' },
    { title: 'Cloud sync settings', iconName: 'cloud', hash: '#/settings?section=sync' },
    { title: 'News & translation settings', iconName: 'newspaper', hash: '#/settings?section=news' },
    { title: 'Keyboard shortcuts', iconName: 'keyboard', hash: '#/settings?section=shortcuts' },
  ].filter((cmd) => matches(cmd.title));
  commands.forEach((cmd) => push('Commands', result({ ...cmd, sub: 'Command' })));

  return Array.from(groupsMap.entries()).map(([label, items]) => ({ label, items }));
}

/* -------------------------------------------------------------------------- */
/* Palette UI                                                                  */
/* -------------------------------------------------------------------------- */

let paletteOpen = false;

export function openPalette(initialQuery = '') {
  if (paletteOpen) return;
  paletteOpen = true;
  const previouslyFocused = document.activeElement;
  const backdrop = el('div', { class: 'palette-backdrop' });
  backdrop.innerHTML = `
    <div class="palette" role="dialog" aria-modal="true" aria-label="Search Taskio">
      <div class="palette-input-row">
        ${icon('search', 18)}
        <input type="text" placeholder="Search everything, or type a command…" aria-label="Search" autocomplete="off" spellcheck="false" />
        <kbd>Esc</kbd>
      </div>
      <div class="palette-results"></div>
      <div class="palette-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
        <span><kbd>↵</kbd> open</span>
        <span><kbd>Esc</kbd> close</span>
      </div>
    </div>`;
  document.body.append(backdrop);

  const input = backdrop.querySelector('input');
  const resultsEl = backdrop.querySelector('.palette-results');
  let flat = [];
  let selected = 0;

  const close = () => {
    paletteOpen = false;
    backdrop.remove();
    previouslyFocused?.focus?.({ preventScroll: true });
  };

  const activate = (item) => {
    if (!item) return;
    close();
    if (item.action) {
      try { item.action(); } catch (error) { console.error(error); }
      return;
    }
    if (item.hash) {
      const target = item.hash.replace(/^#/, '');
      if (location.hash === `#${target}`) router.handle();
      else location.hash = target;
    }
  };

  const render = () => {
    const query = input.value;
    const groups = baseResults(query);
    flat = [];
    if (!groups.length) {
      resultsEl.innerHTML = `<div class="palette-empty">No results for “${escapeHtml(query)}”.</div>`;
      return;
    }
    resultsEl.innerHTML = groups.map((group) => {
      const items = group.items.map((item) => {
        const index = flat.push(item) - 1;
        return `<div class="palette-item ${index === selected ? 'is-selected' : ''}" data-index="${index}" role="option" aria-selected="${index === selected}">
          ${icon(item.iconName, 17)}
          <span class="pi-title">${highlight(item.title, query)}</span>
          ${item.sub ? `<span class="palette-sub">${escapeHtml(truncate(item.sub, 52))}</span>` : ''}
        </div>`;
      }).join('');
      return `<div class="palette-group"><div class="palette-group-label">${escapeHtml(group.label)}</div>${items}</div>`;
    }).join('');
    const selectedEl = resultsEl.querySelector('.is-selected');
    selectedEl?.scrollIntoView({ block: 'nearest' });
  };

  input.value = initialQuery;
  render();
  setTimeout(() => input.focus(), 30);

  input.addEventListener('input', () => { selected = 0; render(); });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      selected = Math.min(flat.length - 1, selected + 1);
      render();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      selected = Math.max(0, selected - 1);
      render();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      activate(flat[selected]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  });

  resultsEl.addEventListener('click', (event) => {
    const item = event.target.closest('.palette-item');
    if (!item) return;
    activate(flat[Number(item.dataset.index)]);
  });

  resultsEl.addEventListener('mousemove', (event) => {
    const item = event.target.closest('.palette-item');
    if (!item) return;
    const index = Number(item.dataset.index);
    if (index !== selected) { selected = index; render(); }
  });

  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) close();
  });
}

export function initSearch() {
  document.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openPalette();
    }
  });
}
