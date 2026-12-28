/* ==========================================================================
   Taskio — modules/todos.js
   To-Do: tasks, subtasks, custom lists, tags, recurrence, reminders and a
   calendar view. Includes today / upcoming / overdue smart views.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import {
  $, $$, escapeHtml, fmtDate, fmtRelative, todayISO, isPast, dayDiff, addDays,
  addMonths, monthMatrix, parseDate, toISODate, matchesQuery, parseTags, sortBy,
  uid, pluralize, truncate, MONTHS, startOfWeek,
} from '../core/utils.js';
import {
  openModal, confirmDialog, toast, toastError, emptyState, priorityBadge,
  formValues, validateRequired, field, selectOptions,
} from '../core/ui.js';

const PRIORITIES = ['critical', 'high', 'medium', 'low'];
const RECURRENCE = [
  { value: 'none', label: 'Does not repeat' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' },
  { value: 'yearly', label: 'Every year' },
];

const state = {
  tab: 'today',
  listId: '',
  search: '',
  view: 'list',
  month: new Date().getMonth(),
  year: new Date().getFullYear(),
  tag: '',
};

function listOf(id) {
  return store.get('lists', id);
}

function nextDue(due, recurring) {
  const base = parseDate(due) || new Date();
  if (recurring === 'daily') return toISODate(addDays(base, 1));
  if (recurring === 'weekly') return toISODate(addDays(base, 7));
  if (recurring === 'monthly') return toISODate(addMonths(base, 1));
  if (recurring === 'yearly') return toISODate(addMonths(base, 12));
  return toISODate(base);
}

function filteredTasks() {
  const today = todayISO();
  let list = [...store.all('todos')];
  if (state.tab === 'today') list = list.filter((t) => !t.completed && t.due && t.due <= today);
  else if (state.tab === 'upcoming') list = list.filter((t) => !t.completed && t.due && t.due > today);
  else if (state.tab === 'overdue') list = list.filter((t) => !t.completed && t.due && t.due < today);
  else if (state.tab === 'completed') list = list.filter((t) => t.completed);
  else if (state.tab === 'all') list = list.filter((t) => !t.completed);

  if (state.listId) list = list.filter((t) => t.listId === state.listId);
  if (state.tag) list = list.filter((t) => (t.tags || []).includes(state.tag));
  if (state.search) list = list.filter((t) => matchesQuery(`${t.title} ${t.description || ''} ${(t.tags || []).join(' ')}`, state.search));

  if (state.tab === 'completed') return sortBy(list, (t) => t.completedAt || '', 'desc');
  return sortBy(list, (t) => (t.due || '9999-12-31') + String(t.priority || 'medium'), 'asc');
}

function taskStats() {
  const today = todayISO();
  const all = store.all('todos');
  return {
    today: all.filter((t) => !t.completed && t.due === today).length,
    overdue: all.filter((t) => !t.completed && t.due && t.due < today).length,
    completedToday: all.filter((t) => t.completed && String(t.completedAt || '').slice(0, 10) === today).length,
    open: all.filter((t) => !t.completed).length,
  };
}

export async function renderTodos(view, ctx) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);
  state.search = ctx.query.q || '';
  if (ctx.query.new === '1') setTimeout(() => openTaskEditor(), 120);

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('todos', 13)} Productivity</div>
        <h1>To-Do</h1>
        <p class="page-sub">A focused task list with subtasks, priorities, deadlines, recurring tasks and custom lists.</p>
      </div>
      <div class="page-actions">
        <button class="btn" data-action="manage-lists">${icon('list', 16)} Lists</button>
        <button class="btn btn-primary" data-action="new">${icon('plus', 16)} New task</button>
      </div>
    </div>

    <div class="stat-grid tracker-stats todos-stats" id="todo-stats"></div>

    <div class="card tracker-shell todos-shell" style="margin-top:16px;overflow:hidden">
      <div class="tabs tracker-tabs" style="margin:0;padding:0 14px" id="todo-tabs">
        ${[['today', 'Today'], ['upcoming', 'Upcoming'], ['overdue', 'Overdue'], ['all', 'All open'], ['completed', 'Completed']]
          .map(([id, label]) => `<button class="tab" data-tab="${id}">${label}<span class="count" data-count="${id}"></span></button>`).join('')}
      </div>
      <div class="toolbar">
        <div class="input-group" style="flex:1;max-width:300px">
          <span class="ig-icon">${icon('search', 15)}</span>
          <input class="input" id="todo-search" type="search" placeholder="Search tasks…" value="${escapeHtml(state.search)}" />
        </div>
        <select class="select filter-select" id="todo-list-filter" aria-label="Filter by list">
          ${selectOptions([{ value: '', label: 'All lists' }, ...store.all('lists').map((l) => ({ value: l.id, label: l.name }))], state.listId)}
        </select>
        <select class="select filter-select" id="todo-tag-filter" aria-label="Filter by tag">
          ${selectOptions([{ value: '', label: 'All tags' }, ...[...new Set(store.all('todos').flatMap((t) => t.tags || []))].sort().map((tag) => ({ value: tag, label: tag }))], state.tag)}
        </select>
        <span class="spacer"></span>
        <div class="segmented" role="group" aria-label="View">
          <button data-view="list" class="${state.view === 'list' ? 'is-active' : ''}">${icon('list', 13)} List</button>
          <button data-view="calendar" class="${state.view === 'calendar' ? 'is-active' : ''}">${icon('calendar', 13)} Calendar</button>
        </div>
      </div>
      <div id="todo-content"></div>
    </div>`;

  const statsEl = root.querySelector('#todo-stats');
  const contentEl = root.querySelector('#todo-content');

  const renderStats = () => {
    const s = taskStats();
    statsEl.innerHTML = `
      <div class="card stat"><div class="stat-top"><span class="stat-label">Due today</span><span class="stat-icon">${icon('todos', 17)}</span></div><div class="stat-value">${s.today}</div><div class="stat-meta">${pluralize(s.open, 'open task')} total</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Overdue</span><span class="stat-icon red">${icon('alert', 17)}</span></div><div class="stat-value">${s.overdue}</div><div class="stat-meta">${s.overdue ? 'Needs attention' : 'Nothing overdue'}</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Completed today</span><span class="stat-icon green">${icon('check-circle', 17)}</span></div><div class="stat-value">${s.completedToday}</div><div class="stat-meta">Nice progress</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Open tasks</span><span class="stat-icon blue">${icon('list', 17)}</span></div><div class="stat-value">${s.open}</div><div class="stat-meta">${store.all('lists').length} lists</div></div>`;
  };

  const renderTabs = () => {
    root.querySelectorAll('#todo-tabs .tab').forEach((tab) => tab.classList.toggle('is-active', tab.dataset.tab === state.tab));
    const today = todayISO();
    const all = store.all('todos');
    const counts = {
      today: all.filter((t) => !t.completed && t.due && t.due <= today).length,
      upcoming: all.filter((t) => !t.completed && t.due && t.due > today).length,
      overdue: all.filter((t) => !t.completed && t.due && t.due < today).length,
      all: all.filter((t) => !t.completed).length,
      completed: all.filter((t) => t.completed).length,
    };
    root.querySelectorAll('[data-count]').forEach((node) => { node.textContent = counts[node.dataset.count] || ''; });
  };

  const taskRow = (task) => {
    const overdue = !task.completed && task.due && isPast(task.due);
    const list = listOf(task.listId);
    const totalSubs = task.subtasks?.length || 0;
    const doneSubs = task.subtasks?.filter((s) => s.done).length || 0;
    const priority = PRIORITIES.includes(task.priority) ? task.priority : 'medium';
    const subPercent = totalSubs ? Math.round((doneSubs / totalSubs) * 100) : 0;
    const listColor = list?.color || 'var(--accent)';
    return `<article class="tracker-card todo-card priority-${priority} ${task.completed ? 'is-done' : ''} ${overdue ? 'is-overdue' : ''}" style="--list-color:${escapeHtml(listColor)}">
      <span class="todo-stripe" aria-hidden="true"></span>
      <button class="check-circle todo-check ${task.completed ? 'is-checked' : ''}" data-complete="${task.id}" aria-label="${task.completed ? 'Reopen' : 'Complete'} ${escapeHtml(task.title)}">${icon('check', 12)}</button>
      <div class="tracker-main">
        <div class="tracker-title-row">
          <button class="linklike tracker-title" data-edit="${task.id}">${escapeHtml(task.title)}</button>
          <div class="tracker-badges">
            ${task.recurring && task.recurring !== 'none' ? `<span class="tracker-repeat" title="Recurring ${escapeHtml(task.recurring)}">${icon('repeat', 12)}</span>` : ''}
            ${priorityBadge(task.priority)}
          </div>
        </div>
        ${task.description ? `<div class="item-desc tracker-desc">${escapeHtml(truncate(task.description, 140))}</div>` : ''}
        ${totalSubs ? `<div class="todo-subtasks">
          <div class="todo-progress" role="progressbar" aria-label="Subtasks completed" aria-valuemin="0" aria-valuemax="${totalSubs}" aria-valuenow="${doneSubs}"><span style="width:${subPercent}%"></span></div>
          <span class="tiny subtle">${icon('check-check', 11)} ${doneSubs}/${totalSubs}</span>
        </div>` : ''}
        <div class="item-meta tracker-meta">
          ${task.due ? `<span class="meta ${overdue ? 'overdue' : ''}">${icon('calendar', 12)}${escapeHtml(fmtDate(task.due))}${overdue ? ` · ${Math.abs(dayDiff(task.due))}d late` : ''}</span>` : '<span class="meta">No deadline</span>'}
          ${list ? `<span class="meta todo-list-name"><span class="tag-dot" style="background:${escapeHtml(listColor)}"></span>${escapeHtml(list.name)}</span>` : ''}
          ${(task.tags || []).map((tag) => `<span class="chip tracker-chip">${escapeHtml(tag)}</span>`).join('')}
        </div>
      </div>
      <div class="row-actions tracker-actions">
        <button class="icon-btn sm" data-edit="${task.id}" aria-label="Edit task" title="Edit">${icon('edit', 15)}</button>
        <button class="icon-btn sm danger" data-delete="${task.id}" aria-label="Delete task" title="Delete">${icon('trash', 15)}</button>
      </div>
    </article>`;
  };

  const renderList = () => {
    const list = filteredTasks();
    if (!list.length) {
      contentEl.innerHTML = emptyState({
        iconName: state.search ? 'search' : 'check-check',
        title: state.search ? 'No matching tasks' : state.tab === 'completed' ? 'No completed tasks yet' : 'Nothing here — enjoy the calm',
        text: state.search ? 'Try another search term or clear the filters.' : 'Add a task with a deadline, priority and subtasks to get started.',
        action: '<button class="btn btn-sm btn-primary" data-action="new">New task</button>',
      });
      return;
    }
    contentEl.innerHTML = `<div class="tracker-list todos-list">${list.map(taskRow).join('')}</div>`;
  };

  const renderCalendar = () => {
    const tasks = store.all('todos');
    const days = monthMatrix(state.year, state.month, store.setting('weekStart') ?? 1);
    const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const weekStart = store.setting('weekStart') ?? 1;
    const headers = Array.from({ length: 7 }, (_, i) => dow[(i + weekStart) % 7]);
    contentEl.innerHTML = `<div class="calendar-head">
        <button class="icon-btn" data-cal="prev" aria-label="Previous month">${icon('chevron-left', 17)}</button>
        <h2>${MONTHS[state.month]} ${state.year}</h2>
        <button class="icon-btn" data-cal="next" aria-label="Next month">${icon('chevron-right', 17)}</button>
        <button class="btn btn-sm push" data-cal="today">Today</button>
      </div>
      <div class="cal-grid">
        ${headers.map((d) => `<div class="cal-dow">${d}</div>`).join('')}
        ${days.map((day) => {
          const key = toISODate(day);
          const dayTasks = tasks.filter((t) => t.due === key);
          const outside = day.getMonth() !== state.month;
          return `<div class="cal-cell ${outside ? 'is-outside' : ''} ${key === todayISO() ? 'is-today' : ''}" data-day="${key}" title="${escapeHtml(fmtDate(key))}">
            <span class="cal-daynum">${day.getDate()}</span>
            ${dayTasks.slice(0, 3).map((t) => `<div class="cal-event" style="border-color:${t.completed ? 'var(--success)' : t.priority === 'critical' ? 'var(--danger)' : 'var(--accent)'};opacity:${t.completed ? .6 : 1}" data-edit="${t.id}">${escapeHtml(t.title)}</div>`).join('')}
            ${dayTasks.length > 3 ? `<span class="cal-more">+${dayTasks.length - 3} more</span>` : ''}
          </div>`;
        }).join('')}
      </div>`;
  };

  const renderContent = () => {
    renderStats();
    renderTabs();
    if (state.view === 'calendar') renderCalendar();
    else renderList();
  };

  renderContent();

  /* -------------------------------- events -------------------------------- */

  const onClick = async (event) => {
    if (event.target.closest('[data-action="new"]')) { openTaskEditor(null, null, renderContent); return; }
    if (event.target.closest('[data-action="manage-lists"]')) { openListManager(renderContent); return; }
    const tab = event.target.closest('[data-tab]');
    if (tab) { state.tab = tab.dataset.tab; renderContent(); return; }
    const viewBtn = event.target.closest('[data-view]');
    if (viewBtn) {
      state.view = viewBtn.dataset.view;
      root.querySelectorAll('[data-view]').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.view === state.view));
      renderContent();
      return;
    }
    const calBtn = event.target.closest('[data-cal]');
    if (calBtn) {
      if (calBtn.dataset.cal === 'prev') { state.month -= 1; if (state.month < 0) { state.month = 11; state.year -= 1; } }
      if (calBtn.dataset.cal === 'next') { state.month += 1; if (state.month > 11) { state.month = 0; state.year += 1; } }
      if (calBtn.dataset.cal === 'today') { const now = new Date(); state.month = now.getMonth(); state.year = now.getFullYear(); }
      renderCalendar();
      return;
    }
    const day = event.target.closest('[data-day]');
    if (day && !event.target.closest('[data-edit]')) { openDayTasks(day.dataset.day, renderContent); return; }

    const complete = event.target.closest('[data-complete]');
    if (complete) {
      const task = store.get('todos', complete.dataset.complete);
      if (!task) return;
      if (task.completed) {
        await store.save('todos', { ...task, completed: false, completedAt: null });
        renderContent();
        return;
      }
      await store.save('todos', { ...task, completed: true, completedAt: new Date().toISOString() });
      if (task.recurring && task.recurring !== 'none' && task.due) {
        const next = { ...task, id: uid(), completed: false, completedAt: null, due: nextDue(task.due, task.recurring), subtasks: (task.subtasks || []).map((s) => ({ ...s, done: false })), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
        await store.save('todos', next);
        toast(`Recurring task rescheduled for ${fmtDate(next.due)}.`, { type: 'info' });
      } else {
        toast('Task completed.', { type: 'success' });
      }
      await store.logActivity('todos', 'completed', `Completed “${task.title}”`);
      renderContent();
      return;
    }

    const edit = event.target.closest('[data-edit]');
    if (edit) { openTaskEditor(store.get('todos', edit.dataset.edit), null, renderContent); return; }

    const del = event.target.closest('[data-delete]');
    if (del) {
      const task = store.get('todos', del.dataset.delete);
      if (!task) return;
      const ok = await confirmDialog({ title: 'Delete this task?', message: `“${escapeHtml(task.title)}” will be permanently removed.`, confirmText: 'Delete', danger: true });
      if (!ok) return;
      await store.remove('todos', task.id);
      toast('Task deleted.', { type: 'success' });
      renderContent();
    }
  };

  const onInput = (() => {
    let timer;
    return (event) => {
      if (event.target.id !== 'todo-search') return;
      clearTimeout(timer);
      const value = event.target.value;
      timer = setTimeout(() => { state.search = value; renderContent(); }, 140);
    };
  })();

  const onChange = (event) => {
    if (event.target.id === 'todo-list-filter') { state.listId = event.target.value; renderContent(); }
    if (event.target.id === 'todo-tag-filter') { state.tag = event.target.value; renderContent(); }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);

  const unsubscribe = store.on('change', (payload) => {
    if (payload.store === 'todos' || payload.store === 'lists') {
      const listFilter = root.querySelector('#todo-list-filter');
      if (listFilter) {
        const current = listFilter.value;
        listFilter.innerHTML = selectOptions([{ value: '', label: 'All lists' }, ...store.all('lists').map((l) => ({ value: l.id, label: l.name }))], current);
      }
      renderContent();
    }
  });

  return () => {
    unsubscribe();
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
  };
}

/* -------------------------------------------------------------------------- */
/* Task editor                                                                 */
/* -------------------------------------------------------------------------- */

function openTaskEditor(existing = null, presetDate = null, onChange = null) {
  const task = existing || {
    title: '', description: '', listId: store.all('lists')[0]?.id || '', priority: 'medium',
    due: presetDate || todayISO(), tags: [], subtasks: [], recurring: 'none', reminder: '', completed: false,
  };
  let subtasks = (task.subtasks || []).map((s) => ({ ...s }));

  const handle = openModal({
    title: existing ? 'Edit task' : 'New task',
    subtitle: existing ? `Created ${fmtRelative(existing.createdAt)}` : 'Add a task, break it down and set a deadline.',
    size: 'lg',
    body: `<form id="task-form" autocomplete="off">
      <div class="form-grid">
        <div class="field span-2">
          <label for="tf-title">Task title *</label>
          <input class="input" id="tf-title" name="title" required maxlength="160" placeholder="What needs to be done?" value="${escapeHtml(task.title)}" />
        </div>
        <div class="field span-2">
          <label for="tf-desc">Description</label>
          <textarea class="textarea" id="tf-desc" name="description" rows="2" placeholder="Optional details…">${escapeHtml(task.description || '')}</textarea>
        </div>
        <div class="field">
          <label for="tf-list">List</label>
          <select class="select" id="tf-list" name="listId">${selectOptions(store.all('lists').map((l) => ({ value: l.id, label: l.name })), task.listId, { placeholder: 'No list' })}</select>
        </div>
        <div class="field">
          <label for="tf-priority">Priority</label>
          <select class="select" id="tf-priority" name="priority">${selectOptions(PRIORITIES.map((p) => ({ value: p, label: p[0].toUpperCase() + p.slice(1) })), task.priority)}</select>
        </div>
        <div class="field">
          <label for="tf-due">Deadline</label>
          <input class="input" type="date" id="tf-due" name="due" value="${escapeHtml(task.due || '')}" />
        </div>
        <div class="field">
          <label for="tf-recurring">Repeat</label>
          <select class="select" id="tf-recurring" name="recurring">${selectOptions(RECURRENCE, task.recurring || 'none')}</select>
        </div>
        <div class="field">
          <label for="tf-reminder">Reminder</label>
          <input class="input" type="datetime-local" id="tf-reminder" name="reminder" value="${escapeHtml(task.reminder || '')}" />
        </div>
        <div class="field">
          <label for="tf-tags">Tags</label>
          <input class="input" id="tf-tags" name="tags" placeholder="Comma separated" value="${escapeHtml((task.tags || []).join(', '))}" />
        </div>
        <div class="field span-2">
          <label>Subtasks</label>
          <div class="stack-sm" id="tf-subtasks"></div>
          <button type="button" class="btn btn-sm btn-ghost" id="tf-add-subtask" style="align-self:flex-start;margin-top:4px">${icon('plus', 14)} Add subtask</button>
        </div>
      </div>
    </form>`,
    footer: `${existing ? `<button class="btn btn-danger-soft push" data-delete-task>${icon('trash', 15)} Delete</button>` : ''}
      <button class="btn" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${existing ? 'Save changes' : 'Create task'}</button>`,
  });

  const form = handle.modal.querySelector('#task-form');
  const subsEl = handle.modal.querySelector('#tf-subtasks');

  const renderSubtasks = () => {
    subsEl.innerHTML = subtasks.length ? subtasks.map((sub, index) => `
      <div class="row" data-sub-row="${index}">
        <input type="checkbox" ${sub.done ? 'checked' : ''} data-sub-done="${index}" aria-label="Subtask done" />
        <input class="input" style="height:32px" value="${escapeHtml(sub.text)}" data-sub-text="${index}" placeholder="Subtask" />
        <button type="button" class="icon-btn sm danger" data-sub-remove="${index}" aria-label="Remove subtask">${icon('x', 14)}</button>
      </div>`).join('') : '<span class="hint">Break the task into smaller steps (optional).</span>';
  };
  renderSubtasks();

  const syncSubtasks = () => {
    subsEl.querySelectorAll('[data-sub-text]').forEach((input) => {
      const index = Number(input.dataset.subText);
      if (subtasks[index]) subtasks[index].text = input.value;
    });
  };

  subsEl.addEventListener('input', (event) => {
    const input = event.target.closest('[data-sub-text]');
    if (input) subtasks[Number(input.dataset.subText)].text = input.value;
  });
  subsEl.addEventListener('change', (event) => {
    const check = event.target.closest('[data-sub-done]');
    if (check) subtasks[Number(check.dataset.subDone)].done = check.checked;
  });
  subsEl.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-sub-remove]');
    if (!remove) return;
    syncSubtasks();
    subtasks.splice(Number(remove.dataset.subRemove), 1);
    renderSubtasks();
  });
  handle.modal.querySelector('#tf-add-subtask').addEventListener('click', () => {
    syncSubtasks();
    subtasks.push({ id: uid(), text: '', done: false });
    renderSubtasks();
    subsEl.querySelector('[data-sub-row]:last-child [data-sub-text]')?.focus();
  });

  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);

  handle.footer.querySelector('[data-delete-task]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this task?', message: 'The task and its subtasks will be permanently removed.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    await store.remove('todos', task.id);
    toast('Task deleted.', { type: 'success' });
    handle.close();
    onChange?.();
  });

  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    syncSubtasks();
    const values = formValues(form);
    const record = {
      ...task,
      title: values.title.trim(),
      description: values.description.trim(),
      listId: values.listId || '',
      priority: values.priority,
      due: values.due || '',
      recurring: values.recurring || 'none',
      reminder: values.reminder || '',
      tags: parseTags(values.tags),
      subtasks: subtasks.filter((s) => s.text.trim()),
      completed: Boolean(task.completed),
      completedAt: task.completedAt || null,
    };
    try {
      await store.save('todos', record);
      if (!existing) await store.logActivity('todos', 'created', `Created “${record.title}”`);
      toast(existing ? 'Task updated.' : 'Task created.', { type: 'success' });
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error);
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Day agenda                                                                  */
/* -------------------------------------------------------------------------- */

function openDayTasks(date, onChange) {
  const tasks = store.all('todos').filter((t) => t.due === date).sort((a, b) => Number(a.completed) - Number(b.completed));
  const handle = openModal({
    title: fmtDate(date, 'dddd, MMMM D, YYYY'),
    subtitle: `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} on this day`,
    body: tasks.length ? `<div class="list" style="margin:-10px -22px">${tasks.map((t) => `
      <div class="list-item">
        <button class="check-circle ${t.completed ? 'is-checked' : ''}" data-day-complete="${t.id}" aria-label="Toggle task">${icon('check', 12)}</button>
        <span class="list-item-main"><span class="list-item-title" style="${t.completed ? 'text-decoration:line-through;opacity:.6' : ''}">${escapeHtml(t.title)}</span>
        <span class="list-item-sub">${escapeHtml(t.priority || 'medium')} priority${t.recurring && t.recurring !== 'none' ? ' · recurring' : ''}</span></span>
        <button class="icon-btn sm" data-day-edit="${t.id}" aria-label="Edit">${icon('edit', 14)}</button>
      </div>`).join('')}</div>` : emptyState({ iconName: 'calendar', title: 'No tasks on this day', text: 'Add a task and give it this deadline.' }),
    footer: `<button class="btn" data-close>Close</button><button class="btn btn-primary" data-add>${icon('plus', 15)} Add task on this day</button>`,
  });

  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-add]').addEventListener('click', () => { handle.close(); openTaskEditor(null, date, onChange); });
  handle.body.addEventListener('click', async (event) => {
    const toggle = event.target.closest('[data-day-complete]');
    if (toggle) {
      const task = store.get('todos', toggle.dataset.dayComplete);
      await store.save('todos', { ...task, completed: !task.completed, completedAt: task.completed ? null : new Date().toISOString() });
      handle.close();
      onChange?.();
      return;
    }
    const edit = event.target.closest('[data-day-edit]');
    if (edit) { handle.close(); openTaskEditor(store.get('todos', edit.dataset.dayEdit), null, onChange); }
  });
}

/* -------------------------------------------------------------------------- */
/* List manager                                                                */
/* -------------------------------------------------------------------------- */

function openListManager(onChange) {
  const handle = openModal({
    title: 'Manage lists',
    subtitle: 'Organise tasks into projects or areas of life.',
    body: '<div id="list-manager"></div>',
    footer: '<button class="btn" data-close>Close</button>',
  });
  const body = handle.body;

  const render = () => {
    const lists = store.all('lists');
    body.innerHTML = `<div class="stack-sm">
      ${lists.map((list) => {
        const count = store.all('todos').filter((t) => t.listId === list.id).length;
        return `<div class="row" data-list-row="${list.id}" style="padding:8px;border:1px solid var(--border);border-radius:8px">
          <input type="color" class="input" value="${list.color || '#5b5bd6'}" data-list-color="${list.id}" style="width:36px;min-height:32px;padding:2px" aria-label="List colour" />
          <input class="input" value="${escapeHtml(list.name)}" data-list-name="${list.id}" aria-label="List name" />
          <span class="tiny subtle nowrap">${count} tasks</span>
          <button class="icon-btn sm danger" data-list-delete="${list.id}" aria-label="Delete list">${icon('trash', 14)}</button>
        </div>`;
      }).join('') || '<p class="muted small">No lists yet.</p>'}
    </div>
    <div class="row" style="margin-top:12px">
      <input class="input" id="new-list-name" placeholder="New list name" style="flex:1" />
      <input type="color" class="input" id="new-list-color" value="#5b5bd6" style="width:40px;min-height:38px;padding:3px" aria-label="New list colour" />
      <button class="btn btn-primary" data-list-add>${icon('plus', 15)} Add</button>
    </div>`;
  };

  render();
  handle.footer.querySelector('[data-close]').addEventListener('click', () => { handle.close(); onChange?.(); });

  body.addEventListener('click', async (event) => {
    const del = event.target.closest('[data-list-delete]');
    if (del) {
      const list = store.get('lists', del.dataset.listDelete);
      const affected = store.all('todos').filter((t) => t.listId === list.id);
      const ok = await confirmDialog({
        title: `Delete “${escapeHtml(list.name)}”?`,
        message: affected.length ? `${affected.length} tasks will be moved to “No list”. The tasks themselves will not be deleted.` : 'This list is empty.',
        confirmText: 'Delete list',
        danger: true,
      });
      if (!ok) return;
      for (const task of affected) await store.save('todos', { ...task, listId: '' });
      await store.remove('lists', list.id);
      render();
      return;
    }
    if (event.target.closest('[data-list-add]')) {
      const name = body.querySelector('#new-list-name').value.trim();
      if (!name) { toast('Enter a list name.', { type: 'warning' }); return; }
      await store.save('lists', { id: uid(), name, color: body.querySelector('#new-list-color').value });
      render();
      toast('List added.', { type: 'success' });
    }
  });

  body.addEventListener('change', async (event) => {
    const nameInput = event.target.closest('[data-list-name]');
    const colorInput = event.target.closest('[data-list-color]');
    if (nameInput) {
      const list = store.get('lists', nameInput.dataset.listName);
      if (list && nameInput.value.trim()) await store.save('lists', { ...list, name: nameInput.value.trim() });
    }
    if (colorInput) {
      const list = store.get('lists', colorInput.dataset.listColor);
      if (list) await store.save('lists', { ...list, color: colorInput.value });
    }
  });
}
