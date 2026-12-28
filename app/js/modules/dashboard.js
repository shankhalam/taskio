/* ==========================================================================
   Taskio — modules/dashboard.js
   Central overview: welcome, quick access, cross-module widgets and
   personalisation of the widget layout.
   ========================================================================== */

import { store } from '../core/store.js';
import { router } from '../core/router.js';
import { icon, MODULE_ICONS } from '../core/icons.js';
import {
  $, $$, el, escapeHtml, fmtDate, fmtMoney, fmtRelative, fmtTime, todayISO,
  addDays, dayDiff, isPast, parseDate, sum, truncate, stripHtml, pluralize,
} from '../core/utils.js';
import { openModal, toast, emptyState } from '../core/ui.js';
import { donutChart, barChart, progressRing, chartColor } from '../core/charts.js';

const QUICK_LINKS = [
  ['actions', 'Action Tracker', 'Commitments'],
  ['todos', 'To-Do', 'Daily tasks'],
  ['kanban', 'Kanban', 'Workflow'],
  ['notes', 'Notes', 'Ideas & docs'],
  ['calendar', 'Calendar', 'Events & dates'],
  ['expenses', 'Expenses', 'Money in & out'],
];

const WIDGETS = {
  tasks: { title: 'Today’s tasks', icon: 'todos', span: 8, link: '#/todos' },
  events: { title: 'Coming up', icon: 'calendar', span: 4, link: '#/calendar' },
  actions: { title: 'Actions needing attention', icon: 'actions', span: 6, link: '#/actions' },
  finance: { title: 'This month', icon: 'wallet', span: 4, link: '#/expenses' },
  notes: { title: 'Recent notes', icon: 'notes', span: 4, link: '#/notes' },
  bookmarks: { title: 'Bookmarks', icon: 'bookmark', span: 4, link: '#/bookmarks' },
  files: { title: 'FileBox activity', icon: 'filebox', span: 4, link: '#/filebox' },
  productivity: { title: 'Productivity · last 7 days', icon: 'chart', span: 4, link: '#/todos' },
};

function monthKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function greeting() {
  const hour = new Date().getHours();
  if (hour < 5) return 'Good night';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function tasksWidget() {
  const today = todayISO();
  const tasks = store.all('todos')
    .filter((t) => !t.completed && t.due && t.due <= today)
    .sort((a, b) => (a.due || '').localeCompare(b.due || ''))
    .slice(0, 4);
  if (!tasks.length) {
    return emptyState({ iconName: 'check-check', title: 'You are all caught up', text: 'No tasks are due today or overdue.', action: '<button class="btn btn-sm btn-soft" data-new="todos">Add a task</button>' });
  }
  return `<div class="list">${tasks.map((task) => `
    <div class="item-row ${isPast(task.due) ? 'is-overdue' : ''}">
      <button class="check-circle" data-toggle-task="${task.id}" aria-label="Complete ${escapeHtml(task.title)}">${icon('check', 12)}</button>
      <div class="item-main">
        <div class="item-title">${escapeHtml(task.title)}</div>
        <div class="item-meta">
          <span class="meta ${isPast(task.due) ? 'overdue' : ''}">${icon('clock', 12)}${escapeHtml(isPast(task.due) ? 'Overdue' : 'Today')}</span>
          ${task.priority ? `<span class="priority priority-${task.priority}">${task.priority}</span>` : ''}
        </div>
      </div>
    </div>`).join('')}</div>`;
}

function actionsWidget() {
  const soon = addDays(new Date(), 7);
  const actions = store.all('actions')
    .filter((a) => !['completed'].includes(a.status) && a.due && parseDate(a.due) <= soon)
    .sort((a, b) => (a.due || '').localeCompare(b.due || ''))
    .slice(0, 4);
  if (!actions.length) {
    return emptyState({ iconName: 'actions', title: 'No pending actions', text: 'Commitments with due dates in the next week will appear here.', action: '<button class="btn btn-sm btn-soft" data-new="actions">Add an action</button>' });
  }
  return `<div class="list">${actions.map((action) => {
    const overdue = isPast(action.due);
    return `<a class="item-row ${overdue ? 'is-overdue' : ''}" href="#/actions?q=${encodeURIComponent(action.title)}" style="text-decoration:none;color:inherit">
      <span class="list-item-icon" style="color:${overdue ? 'var(--danger)' : 'var(--accent-text)'};background:${overdue ? 'var(--danger-soft)' : 'var(--accent-soft)'}">${icon('flag', 16)}</span>
      <div class="item-main">
        <div class="item-title">${escapeHtml(action.title)}</div>
        <div class="item-meta">
          <span class="meta ${overdue ? 'overdue' : ''}">${icon('clock', 12)}${escapeHtml(overdue ? `${Math.abs(dayDiff(action.due))}d overdue` : fmtDate(action.due))}</span>
          <span class="priority priority-${action.priority || 'medium'}">${escapeHtml(action.priority || 'medium')}</span>
        </div>
      </div>
    </a>`;
  }).join('')}</div>`;
}

function eventsWidget() {
  const today = todayISO();
  const events = store.all('events')
    .filter((ev) => ev.date >= today)
    .sort((a, b) => `${a.date}${a.time || ''}`.localeCompare(`${b.date}${b.time || ''}`))
    .slice(0, 4);
  if (!events.length) {
    return emptyState({ iconName: 'calendar', title: 'No upcoming events', text: 'Add meetings, birthdays and reminders to your calendar.', action: '<button class="btn btn-sm btn-soft" data-new="calendar">Add event</button>' });
  }
  return `<div class="list">${events.map((ev) => {
    const diff = dayDiff(ev.date);
    const when = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : fmtDate(ev.date);
    return `<a class="list-item" href="#/calendar?date=${ev.date}">
      <span class="list-item-icon" style="color:${ev.color || 'var(--accent-text)'};background:color-mix(in srgb, ${ev.color || 'var(--accent)'} 14%, transparent)">${icon('calendar', 16)}</span>
      <span class="list-item-main">
        <span class="list-item-title">${escapeHtml(ev.title)}</span>
        <span class="list-item-sub">${escapeHtml(when)}${ev.time ? ` · ${escapeHtml(ev.time)}` : ''}${ev.category ? ` · ${escapeHtml(ev.category)}` : ''}</span>
      </span>
    </a>`;
  }).join('')}</div>`;
}

function financeWidget() {
  const key = monthKey();
  const month = store.all('expenses').filter((x) => String(x.date || '').startsWith(key));
  const income = sum(month.filter((x) => x.type === 'income'), (x) => x.amount);
  const spent = sum(month.filter((x) => x.type !== 'income'), (x) => x.amount);
  const categories = {};
  month.filter((x) => x.type !== 'income').forEach((x) => {
    categories[x.category || 'Uncategorised'] = (categories[x.category || 'Uncategorised'] || 0) + Number(x.amount || 0);
  });
  const top = Object.entries(categories).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([label, value], i) => ({ label, value, color: chartColor(i) }));
  return `<div class="row-between" style="margin-bottom:12px">
      <div><div class="stat-label">Spent</div><div class="money" style="font-size:1.25rem">${fmtMoney(spent)}</div></div>
      <div class="text-right"><div class="stat-label">Income</div><div class="money income" style="font-size:1.25rem">${fmtMoney(income)}</div></div>
    </div>
    ${top.length ? donutChart({ items: top, size: 116, thickness: 13, centerValue: fmtMoney(spent).replace(/\.00$/, ''), centerLabel: 'spent', format: (v) => fmtMoney(v) }) : `<p class="muted small">No expenses recorded this month yet.</p>`}
    <div class="row" style="margin-top:12px;gap:6px">
      <span class="badge ${income - spent >= 0 ? 'badge-success' : 'badge-danger'}">${income - spent >= 0 ? 'Surplus' : 'Deficit'} ${fmtMoney(Math.abs(income - spent))}</span>
    </div>`;
}

function notesWidget() {
  const notes = [...store.all('notes')]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, 3);
  if (!notes.length) return emptyState({ iconName: 'notes', title: 'No notes yet', text: 'Capture an idea or meeting note.', action: '<button class="btn btn-sm btn-soft" data-new="notes">New note</button>' });
  return `<div class="list notes-widget">${notes.map((note) => `
    <a class="list-item" href="#/notes?note=${note.id}" title="${escapeHtml(note.title || 'Untitled note')}">
      <span class="list-item-icon" style="color:${note.color || 'var(--accent-text)'}">${icon('file-text', 16)}</span>
      <span class="list-item-main">
        <span class="list-item-title">${note.pinned ? icon('pin', 11) + ' ' : ''}${escapeHtml(note.title || 'Untitled note')}</span>
        <span class="list-item-sub">${escapeHtml(truncate(stripHtml(note.content), 70) || 'Empty note')}</span>
      </span>
      <span class="tiny subtle nowrap list-item-time" title="${escapeHtml(fmtRelative(note.updatedAt))}">${escapeHtml(fmtRelative(note.updatedAt))}</span>
    </a>`).join('')}</div>`;
}

function bookmarksWidget() {
  const items = [...store.all('bookmarks')]
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 3);
  if (!items.length) return emptyState({ iconName: 'bookmark', title: 'No bookmarks yet', text: 'Save useful links for quick access.', action: '<button class="btn btn-sm btn-soft" data-new="bookmarks">Add bookmark</button>' });
  return `<div class="list">${items.map((bm) => `
    <a class="list-item" href="${escapeHtml(bm.url)}" target="_blank" rel="noopener noreferrer">
      <span class="favicon" style="width:28px;height:28px">${bm.favicon ? `<img src="${escapeHtml(bm.favicon)}" alt="" loading="lazy" onerror="this.remove()">` : escapeHtml((bm.title || '?')[0])}</span>
      <span class="list-item-main">
        <span class="list-item-title">${escapeHtml(bm.title)}</span>
        <span class="list-item-sub">${escapeHtml(bm.url.replace(/^https?:\/\//, '').slice(0, 46))}</span>
      </span>
      ${bm.favorite ? `<span style="color:var(--warning)">${icon('star', 13)}</span>` : ''}
    </a>`).join('')}</div>`;
}

function filesWidget() {
  const entries = store.all('activity').filter((entry) => entry.module === 'filebox').slice(0, 4);
  if (!entries.length) {
    return emptyState({ iconName: 'filebox', title: 'Your safe is ready', text: 'Unlock FileBox to store documents and images with strong encryption.', action: '<a class="btn btn-sm btn-soft" href="#/filebox">Open FileBox</a>' });
  }
  return `<div class="list">${entries.map((entry) => `
    <div class="list-item">
      <span class="list-item-icon" style="color:var(--accent-text)">${icon('file', 16)}</span>
      <span class="list-item-main">
        <span class="list-item-title">${escapeHtml(entry.title)}</span>
        <span class="list-item-sub">${escapeHtml(entry.action)} · ${escapeHtml(fmtRelative(entry.at))}</span>
      </span>
    </div>`).join('')}</div>`;
}

function productivityWidget() {
  const days = Array.from({ length: 7 }, (_, i) => addDays(new Date(), i - 6));
  const completedTasks = store.all('todos').filter((t) => t.completedAt);
  const completedActions = store.all('actions').filter((a) => a.completedAt);
  const values = days.map((day) => {
    const key = day.toISOString().slice(0, 10);
    return completedTasks.filter((t) => String(t.completedAt).slice(0, 10) === key).length
      + completedActions.filter((a) => String(a.completedAt).slice(0, 10) === key).length;
  });
  const total = sum(values);
  const openTasks = store.all('todos').filter((t) => !t.completed).length;
  const openActions = store.all('actions').filter((a) => !['completed'].includes(a.status)).length;
  return `<div class="row" style="gap:16px;align-items:center;margin-bottom:12px">
      <div style="position:relative">${progressRing(Math.min(100, total * 12), { size: 62, thickness: 6 })}</div>
      <div>
        <div class="stat-value" style="font-size:1.3rem">${total}</div>
        <div class="stat-label">completed this week</div>
      </div>
      <div class="push text-right">
        <div class="small strong">${pluralize(openTasks, 'task')} open</div>
        <div class="tiny subtle">${pluralize(openActions, 'action')} pending</div>
      </div>
    </div>
    ${barChart({ labels: days.map((d) => d.toLocaleDateString(undefined, { weekday: 'short' })), series: [{ name: 'Completed', values, color: 'var(--accent)' }], height: 120, format: (v) => String(Math.round(v)) })}`;
}

const RENDERERS = {
  tasks: tasksWidget,
  actions: actionsWidget,
  events: eventsWidget,
  finance: financeWidget,
  notes: notesWidget,
  bookmarks: bookmarksWidget,
  files: filesWidget,
  productivity: productivityWidget,
};

const HERO_STYLES = ['gradient', 'minimal', 'solid'];
const CARD_STYLES = ['elevated', 'flat', 'outlined'];
const DENSITIES = ['comfortable', 'cozy'];
const WIDGET_SPANS = [4, 6, 8, 12];

function normalizeChoice(value, list, fallback) {
  return list.includes(value) ? value : fallback;
}

function widgetSpan(id) {
  const spans = store.setting('dashboardSpans') || {};
  const custom = Number(spans?.[id]);
  if (WIDGET_SPANS.includes(custom)) return custom;
  return WIDGETS[id]?.span || 4;
}

export async function renderDashboard(view, ctx) {
  const root = el('div', { class: 'view-inner' });
  view.append(root);

  // The welcome dashboard is intentionally focused: today's tasks and the
  // next few events. Extra widgets stay available through Customise.
  const orderedWidgets = () => {
    const order = (store.setting('dashboardOrder') || []).filter((id) => WIDGETS[id]);
    const missing = Object.keys(WIDGETS).filter((id) => !order.includes(id));
    return [...order, ...missing].filter((id) => !(store.setting('dashboardHidden') || []).includes(id));
  };

  const render = () => {
    const now = new Date();
    const today = todayISO();
    const openTasks = store.all('todos').filter((t) => !t.completed);
    const dueToday = openTasks.filter((t) => t.due && t.due <= today).length;
    const overdueActions = store.all('actions').filter((a) => !['completed'].includes(a.status) && a.due && isPast(a.due)).length;
    const monthExpenses = store.all('expenses').filter((x) => String(x.date || '').startsWith(monthKey()) && x.type !== 'income');
    const spent = sum(monthExpenses, (x) => x.amount);
    const upcoming = store.all('events').filter((ev) => ev.date >= today).length;
    const widgets = orderedWidgets();
    const heroStyle = normalizeChoice(store.setting('dashboardHeroStyle'), HERO_STYLES, 'gradient');
    const cardStyle = normalizeChoice(store.setting('dashboardCardStyle'), CARD_STYLES, 'elevated');
    const density = normalizeChoice(store.setting('dashboardDensity'), DENSITIES, 'comfortable');
    const showStats = store.setting('dashboardShowStats') !== false;
    const showQuickLinks = store.setting('dashboardShowQuickLinks') !== false;

    root.classList.toggle('dash-density-cozy', density === 'cozy');
    root.classList.toggle('dash-density-comfortable', density !== 'cozy');
    root.classList.toggle('dash-cards-flat', cardStyle === 'flat');
    root.classList.toggle('dash-cards-outlined', cardStyle === 'outlined');
    root.classList.toggle('dash-cards-elevated', cardStyle === 'elevated');

    root.innerHTML = `
      <section class="hero hero-${heroStyle}">
        <div class="hero-text">
          <div class="hero-eyebrow">${icon('sparkles', 13)} Your private workspace</div>
          <h1>${greeting()}, ${escapeHtml(store.setting('userName') || 'there')}.</h1>
          <p>${dueToday ? `You have ${pluralize(dueToday, 'task')} due today` : 'Nothing is due today'}${overdueActions ? ` and ${pluralize(overdueActions, 'overdue action')}` : ''}. ${upcoming ? `${pluralize(upcoming, 'event')} coming up.` : 'Your calendar is clear.'}</p>
          <div class="hero-actions">
            <button class="btn btn-primary btn-sm" data-new="todos">${icon('plus', 15)} New task</button>
            <button class="btn btn-sm" data-new="notes">${icon('notes', 15)} Quick note</button>
            <button class="btn btn-sm" data-action="customize">${icon('sliders', 15)} Customise</button>
          </div>
        </div>
        <div class="hero-side">
          <div class="hero-clock">
            <strong id="dash-clock">${fmtTime(now)}</strong>
            <span>${escapeHtml(now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }))}</span>
          </div>
          <div class="hero-ring">
            ${progressRing(Math.min(100, (dueToday ? (openTasks.length - dueToday) / Math.max(openTasks.length, 1) * 100 : 100)), { size: 44, thickness: 5 })}
            <div><strong>${openTasks.length}</strong><span>open tasks</span></div>
          </div>
        </div>
      </section>

      ${showStats ? `
        <div class="stat-grid dash-stats">
          <div class="card stat">
            <div class="stat-top"><span class="stat-label">Tasks due</span><span class="stat-icon">${icon('todos', 17)}</span></div>
            <div class="stat-value">${dueToday}</div>
            <div class="stat-meta">${openTasks.length} open in total</div>
          </div>
          <div class="card stat">
            <div class="stat-top"><span class="stat-label">Overdue actions</span><span class="stat-icon red">${icon('actions', 17)}</span></div>
            <div class="stat-value">${overdueActions}</div>
            <div class="stat-meta">${overdueActions ? 'Needs your attention' : 'All commitments on track'}</div>
          </div>
          <div class="card stat">
            <div class="stat-top"><span class="stat-label">Spent this month</span><span class="stat-icon amber">${icon('wallet', 17)}</span></div>
            <div class="stat-value">${fmtMoney(spent)}</div>
            <div class="stat-meta">${monthExpenses.length} transactions</div>
          </div>
        </div>
      ` : ''}

      ${showQuickLinks ? `
        <section class="card" style="margin-top:16px">
          <div class="card-head"><h3>Quick access</h3><span class="tiny subtle">Your main workspace</span></div>
          <div class="card-body">
            <div class="quick-grid">
              ${QUICK_LINKS.map(([route, label, sub]) => `<a class="quick-tile" href="#/${route}">
                <span class="qt-icon">${icon(MODULE_ICONS[route], 17)}</span>
                <strong>${escapeHtml(label)}</strong><span>${escapeHtml(sub)}</span>
              </a>`).join('')}
            </div>
          </div>
        </section>
      ` : ''}

      <div class="dash-grid" id="dash-widgets">
        ${widgets.map((id) => {
          const meta = WIDGETS[id];
          const span = widgetSpan(id);
          return `<section class="dash-widget span-${span}" data-widget="${id}">
            <div class="card">
              <div class="card-head">
                <h3 class="row" style="gap:6px">${icon(meta.icon, 15)} ${escapeHtml(meta.title)}</h3>
                <a class="tiny" href="${meta.link}">View all →</a>
              </div>
              <div class="card-body">${RENDERERS[id]()}</div>
            </div>
          </section>`;
        }).join('') || emptyState({ iconName: 'sliders', title: 'All widgets are hidden', text: 'Use Customise to bring your dashboard widgets back.', action: '<button class="btn btn-sm btn-primary" data-action="customize">Customise dashboard</button>' })}
      </div>`;

    if (!root.querySelector('#dash-clock')) return;
  };

  render();

  const clock = setInterval(() => {
    const node = root.querySelector('#dash-clock');
    if (node) node.textContent = fmtTime(new Date());
  }, 15_000);

  const onClick = async (event) => {
    const newBtn = event.target.closest('[data-new]');
    if (newBtn) {
      router.navigate(`${newBtn.dataset.new}?new=1`);
      return;
    }
    const toggle = event.target.closest('[data-toggle-task]');
    if (toggle) {
      const task = store.get('todos', toggle.dataset.toggleTask);
      if (task) {
        await store.save('todos', { ...task, completed: true, completedAt: new Date().toISOString() });
        await store.logActivity('todos', 'completed', `Completed “${task.title}”`);
        toast('Task completed.', { type: 'success' });
      }
      return;
    }
    if (event.target.closest('[data-action="customize"]')) openCustomize(root, render);
  };

  const onDragStart = (event) => {
    const widget = event.target.closest('[data-widget]');
    if (!widget) return;
    event.dataTransfer.setData('text/plain', widget.dataset.widget);
    event.dataTransfer.effectAllowed = 'move';
    widget.classList.add('is-dragging');
  };
  const onDragEnd = () => $$('.dash-widget').forEach((node) => node.classList.remove('is-dragging', 'drag-over'));
  const onDragOver = (event) => {
    const widget = event.target.closest('[data-widget]');
    if (!widget) return;
    event.preventDefault();
    $$('.dash-widget').forEach((node) => node.classList.toggle('drag-over', node === widget));
  };
  const onDrop = async (event) => {
    event.preventDefault();
    const target = event.target.closest('[data-widget]');
    const sourceId = event.dataTransfer.getData('text/plain');
    if (!target || !sourceId || target.dataset.widget === sourceId) return;
    const order = orderedWidgets();
    const from = order.indexOf(sourceId);
    const to = order.indexOf(target.dataset.widget);
    if (from === -1 || to === -1) return;
    order.splice(from, 1);
    order.splice(to, 0, sourceId);
    await store.saveSettings({ dashboardOrder: order });
    render();
  };

  root.addEventListener('click', onClick);
  root.addEventListener('dragstart', onDragStart);
  root.addEventListener('dragend', onDragEnd);
  root.addEventListener('dragover', onDragOver);
  root.addEventListener('drop', onDrop);

  const unsubscribe = store.on('change', () => render());

  return () => {
    clearInterval(clock);
    unsubscribe();
    root.removeEventListener('click', onClick);
  };
}

/* -------------------------------------------------------------------------- */
/* Customise dashboard                                                         */
/* -------------------------------------------------------------------------- */

function openCustomize(root, rerender) {
  const order = (store.setting('dashboardOrder') || []).filter((id) => WIDGETS[id]);
  Object.keys(WIDGETS).forEach((id) => { if (!order.includes(id)) order.push(id); });
  const hidden = new Set(store.setting('dashboardHidden') || []);
  const heroStyle = normalizeChoice(store.setting('dashboardHeroStyle'), HERO_STYLES, 'gradient');
  const cardStyle = normalizeChoice(store.setting('dashboardCardStyle'), CARD_STYLES, 'elevated');
  const density = normalizeChoice(store.setting('dashboardDensity'), DENSITIES, 'comfortable');
  const showStats = store.setting('dashboardShowStats') !== false;
  const showQuickLinks = store.setting('dashboardShowQuickLinks') !== false;
  const spanOptions = [
    [4, 'One third'],
    [6, 'Half width'],
    [8, 'Two thirds'],
    [12, 'Full width'],
  ];

  const handle = openModal({
    title: 'Customise dashboard',
    subtitle: 'Change the dashboard look, choose what appears and rearrange your widgets.',
    size: 'lg',
    body: `<div class="stack">
      <section class="stack-sm">
        <h3 class="small strong">Appearance</h3>
        <div class="form-grid">
          <div class="field">
            <label for="dash-hero-style">Hero banner style</label>
            <select class="select" id="dash-hero-style">
              <option value="gradient" ${heroStyle === 'gradient' ? 'selected' : ''}>Gradient</option>
              <option value="minimal" ${heroStyle === 'minimal' ? 'selected' : ''}>Minimal</option>
              <option value="solid" ${heroStyle === 'solid' ? 'selected' : ''}>Solid accent</option>
            </select>
          </div>
          <div class="field">
            <label for="dash-card-style">Widget card style</label>
            <select class="select" id="dash-card-style">
              <option value="elevated" ${cardStyle === 'elevated' ? 'selected' : ''}>Elevated</option>
              <option value="flat" ${cardStyle === 'flat' ? 'selected' : ''}>Flat</option>
              <option value="outlined" ${cardStyle === 'outlined' ? 'selected' : ''}>Outlined</option>
            </select>
          </div>
          <div class="field">
            <label for="dash-density">Spacing density</label>
            <select class="select" id="dash-density">
              <option value="comfortable" ${density === 'comfortable' ? 'selected' : ''}>Comfortable</option>
              <option value="cozy" ${density === 'cozy' ? 'selected' : ''}>Cozy &amp; compact</option>
            </select>
          </div>
        </div>
        <div class="row" style="gap:16px;flex-wrap:wrap">
          <label class="row" style="gap:7px"><input type="checkbox" id="dash-show-stats" ${showStats ? 'checked' : ''} /><span class="small">Show summary stats</span></label>
          <label class="row" style="gap:7px"><input type="checkbox" id="dash-show-quick" ${showQuickLinks ? 'checked' : ''} /><span class="small">Show quick access links</span></label>
        </div>
      </section>

      <section class="stack-sm">
        <h3 class="small strong">Widgets &amp; layout</h3>
        <p class="tiny subtle">Move widgets up or down, change their width and choose which ones are visible. You can also drag widgets directly on the dashboard.</p>
        <div class="widget-toggle-list">
          ${order.map((id) => {
            const meta = WIDGETS[id];
            const currentSpan = widgetSpan(id);
            return `<div class="widget-custom-row" data-widget-row="${id}">
              <span class="widget-handle">${icon('grip-vertical', 15)}</span>
              <span class="widget-custom-icon">${icon(meta.icon, 15)}</span>
              <span class="small strong widget-custom-name">${escapeHtml(meta.title)}</span>
              <select class="select widget-span-select" data-span aria-label="Width for ${escapeHtml(meta.title)}">
                ${spanOptions.map(([value, label]) => `<option value="${value}" ${currentSpan === value ? 'selected' : ''}>${label}</option>`).join('')}
              </select>
              <button class="icon-btn sm" data-move="up" aria-label="Move up" title="Move up">${icon('chevron-up', 14)}</button>
              <button class="icon-btn sm" data-move="down" aria-label="Move down" title="Move down">${icon('chevron-down', 14)}</button>
              <label class="switch" title="Show widget"><input type="checkbox" data-visible ${hidden.has(id) ? '' : 'checked'} /><span class="track"></span></label>
            </div>`;
          }).join('')}
        </div>
      </section>
    </div>`,
    footer: '<button class="btn" data-reset>Reset defaults</button><span class="push"></span><button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-save>Save layout</button>',
  });

  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-reset]').addEventListener('click', async () => {
    await store.saveSettings({
      dashboardOrder: ['tasks', 'events', 'actions', 'finance', 'notes', 'bookmarks', 'files', 'productivity'],
      dashboardHidden: ['actions', 'finance', 'notes', 'bookmarks', 'files', 'productivity'],
      dashboardHeroStyle: 'gradient',
      dashboardCardStyle: 'elevated',
      dashboardDensity: 'comfortable',
      dashboardShowStats: true,
      dashboardShowQuickLinks: true,
      dashboardSpans: {},
    });
    handle.close();
    toast('Dashboard reset to defaults.', { type: 'success' });
    rerender();
  });
  handle.body.addEventListener('click', (event) => {
    const row = event.target.closest('[data-widget-row]');
    if (!row) return;
    const move = event.target.closest('[data-move]')?.dataset.move;
    if (move === 'up' && row.previousElementSibling) {
      row.parentElement.insertBefore(row, row.previousElementSibling);
    } else if (move === 'down' && row.nextElementSibling) {
      row.parentElement.insertBefore(row.nextElementSibling, row);
    }
  });

  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    const rows = $$('[data-widget-row]', handle.body);
    const newOrder = rows.map((row) => row.dataset.widgetRow);
    const newHidden = rows.filter((row) => !row.querySelector('[data-visible]').checked).map((row) => row.dataset.widgetRow);
    const spans = {};
    rows.forEach((row) => {
      const value = Number(row.querySelector('[data-span]')?.value);
      if (WIDGET_SPANS.includes(value)) spans[row.dataset.widgetRow] = value;
    });
    await store.saveSettings({
      dashboardOrder: newOrder,
      dashboardHidden: newHidden,
      dashboardHeroStyle: handle.body.querySelector('#dash-hero-style')?.value || 'gradient',
      dashboardCardStyle: handle.body.querySelector('#dash-card-style')?.value || 'elevated',
      dashboardDensity: handle.body.querySelector('#dash-density')?.value || 'comfortable',
      dashboardShowStats: Boolean(handle.body.querySelector('#dash-show-stats')?.checked),
      dashboardShowQuickLinks: Boolean(handle.body.querySelector('#dash-show-quick')?.checked),
      dashboardSpans: spans,
    });
    handle.close();
    toast('Dashboard layout saved.', { type: 'success' });
    rerender();
  });
}
