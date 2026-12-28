/* ==========================================================================
   Taskio — modules/actions.js
   Action Tracker: commitments, follow-ups, priorities, statuses, comments and
   attachments, with filtering, statistics and a completed history.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import {
  $, $$, escapeHtml, fmtDate, fmtDateTime, fmtRelative, todayISO, isPast, dayDiff,
  matchesQuery, parseTags, sortBy, sum, uid, downloadBlob, pluralize, truncate,
} from '../core/utils.js';
import {
  openModal, confirmDialog, toast, toastError, emptyState, priorityBadge,
  statusBadge, formValues, validateRequired, field, selectOptions, avatar,
} from '../core/ui.js';

const PRIORITIES = ['critical', 'high', 'medium', 'low'];
const STATUSES = [
  { value: 'pending', label: 'Pending' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'on_hold', label: 'On Hold' },
];
const PRIORITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

const state = {
  tab: 'active',
  search: '',
  status: '',
  priority: '',
  label: '',
  sort: 'due',
};

function allLabels() {
  return [...new Set(store.all('actions').flatMap((action) => action.labels || []))].sort();
}

function filteredActions() {
  let list = [...store.all('actions')];
  if (state.tab === 'active') list = list.filter((a) => a.status !== 'completed');
  else if (state.tab === 'overdue') list = list.filter((a) => a.status !== 'completed' && a.due && isPast(a.due));
  else if (state.tab === 'completed') list = list.filter((a) => a.status === 'completed');

  if (state.status) list = list.filter((a) => a.status === state.status);
  if (state.priority) list = list.filter((a) => a.priority === state.priority);
  if (state.label) list = list.filter((a) => (a.labels || []).includes(state.label));
  if (state.search) {
    list = list.filter((a) => matchesQuery(
      `${a.title} ${a.description || ''} ${(a.labels || []).join(' ')} ${(a.comments || []).map((c) => c.text).join(' ')}`,
      state.search,
    ));
  }

  const sorters = {
    due: (a) => a.due || '9999-99-99',
    priority: (a) => PRIORITY_ORDER[a.priority] ?? 9,
    updated: (a) => a.updatedAt || '',
    created: (a) => a.createdAt || '',
    title: (a) => (a.title || '').toLowerCase(),
  };
  const dir = state.sort === 'updated' || state.sort === 'created' ? 'desc' : 'asc';
  return sortBy(list, sorters[state.sort] || sorters.due, dir);
}

function stats() {
  const all = store.all('actions');
  const open = all.filter((a) => a.status !== 'completed');
  const overdue = open.filter((a) => a.due && isPast(a.due));
  const soon = open.filter((a) => a.due && !isPast(a.due) && dayDiff(a.due) <= 7);
  const month = new Date().toISOString().slice(0, 7);
  const completedThisMonth = all.filter((a) => a.completedAt && String(a.completedAt).startsWith(month));
  return { total: all.length, open: open.length, overdue: overdue.length, soon: soon.length, completedThisMonth: completedThisMonth.length };
}

/* -------------------------------------------------------------------------- */
/* Render                                                                      */
/* -------------------------------------------------------------------------- */

export async function renderActions(view, ctx) {
  const root = $('.view-inner', view) || (() => {
    const node = document.createElement('div');
    node.className = 'view-inner';
    view.append(node);
    return node;
  })();
  state.search = ctx.query.q || '';
  state.tab = ctx.query.tab || 'active';

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('actions', 13)} Productivity</div>
        <h1>Action Tracker</h1>
        <p class="page-sub">Keep track of commitments, follow-ups and pending activities — with priorities, due dates and full history.</p>
      </div>
      <div class="page-actions">
        <button class="btn" data-action="export">${icon('download', 16)} Export</button>
        <button class="btn btn-primary" data-action="new">${icon('plus', 16)} New action</button>
      </div>
    </div>

    <div class="stat-grid tracker-stats actions-stats" id="action-stats"></div>

    <div class="card tracker-shell actions-shell" style="margin-top:16px;overflow:hidden">
      <div class="tabs tracker-tabs" style="margin:0;padding:0 14px" id="action-tabs">
        ${[
          ['active', 'Active'], ['overdue', 'Overdue'], ['completed', 'Completed'], ['all', 'All'],
        ].map(([id, label]) => `<button class="tab" data-tab="${id}">${label}<span class="count" data-count="${id}"></span></button>`).join('')}
      </div>
      <div class="toolbar">
        <div class="input-group search-box" style="max-width:320px">
          <span class="ig-icon">${icon('search', 15)}</span>
          <input class="input" id="action-search" type="search" placeholder="Search actions, labels, comments…" value="${escapeHtml(state.search)}" />
        </div>
        <select class="select filter-select" id="action-status" aria-label="Filter by status">
          ${selectOptions([{ value: '', label: 'All statuses' }, ...STATUSES], state.status)}
        </select>
        <select class="select filter-select" id="action-priority" aria-label="Filter by priority">
          ${selectOptions([{ value: '', label: 'All priorities' }, ...PRIORITIES.map((p) => ({ value: p, label: p[0].toUpperCase() + p.slice(1) }))], state.priority)}
        </select>
        <select class="select filter-select" id="action-label" aria-label="Filter by label">
          ${selectOptions([{ value: '', label: 'All labels' }, ...allLabels().map((label) => ({ value: label, label }))], state.label)}
        </select>
        <span class="spacer"></span>
        <select class="select filter-select" id="action-sort" aria-label="Sort">
          ${selectOptions([
            { value: 'due', label: 'Sort: due date' },
            { value: 'priority', label: 'Sort: priority' },
            { value: 'updated', label: 'Sort: recently updated' },
            { value: 'created', label: 'Sort: newest' },
            { value: 'title', label: 'Sort: title' },
          ], state.sort)}
        </select>
      </div>
      <div id="action-list"></div>
    </div>`;

  const statsEl = root.querySelector('#action-stats');
  const listEl = root.querySelector('#action-list');

  const renderStats = () => {
    const s = stats();
    statsEl.innerHTML = `
      <div class="card stat"><div class="stat-top"><span class="stat-label">Open actions</span><span class="stat-icon">${icon('actions', 17)}</span></div><div class="stat-value">${s.open}</div><div class="stat-meta">${s.total} total recorded</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Overdue</span><span class="stat-icon red">${icon('alert', 17)}</span></div><div class="stat-value">${s.overdue}</div><div class="stat-meta">${s.overdue ? 'Requires follow-up' : 'Nothing overdue'}</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Due this week</span><span class="stat-icon amber">${icon('clock', 17)}</span></div><div class="stat-value">${s.soon}</div><div class="stat-meta">Next 7 days</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Completed this month</span><span class="stat-icon green">${icon('check-circle', 17)}</span></div><div class="stat-value">${s.completedThisMonth}</div><div class="stat-meta">Keep the momentum</div></div>`;
  };

  const renderTabs = () => {
    root.querySelectorAll('#action-tabs .tab').forEach((tab) => {
      tab.classList.toggle('is-active', tab.dataset.tab === state.tab);
    });
    const counts = {
      active: store.all('actions').filter((a) => a.status !== 'completed').length,
      overdue: store.all('actions').filter((a) => a.status !== 'completed' && a.due && isPast(a.due)).length,
      completed: store.all('actions').filter((a) => a.status === 'completed').length,
      all: store.all('actions').length,
    };
    root.querySelectorAll('[data-count]').forEach((node) => { node.textContent = counts[node.dataset.count] || ''; });
  };

  const renderList = () => {
    renderStats();
    renderTabs();
    const list = filteredActions();
    if (!list.length) {
      listEl.innerHTML = emptyState({
        iconName: state.search ? 'search' : 'actions',
        title: state.search ? 'No matching actions' : state.tab === 'completed' ? 'No completed actions yet' : 'No actions yet',
        text: state.search ? 'Try a different search or clear your filters.' : 'Create your first action to start tracking commitments and follow-ups.',
        action: state.search ? '<button class="btn btn-sm" data-action="clear-filters">Clear filters</button>' : '<button class="btn btn-sm btn-primary" data-action="new">New action</button>',
      });
      return;
    }
    listEl.innerHTML = `<div class="tracker-list actions-list">${list.map(actionRow).join('')}</div>`;
  };

  const actionRow = (action) => {
    const overdue = action.status !== 'completed' && action.due && isPast(action.due);
    const done = action.status === 'completed';
    const priority = PRIORITIES.includes(action.priority) ? action.priority : 'medium';
    const status = STATUSES.some((item) => item.value === action.status) ? action.status : 'pending';
    return `<article class="tracker-card action-card priority-${priority} status-${status} ${done ? 'is-done' : ''} ${overdue ? 'is-overdue' : ''}" data-id="${action.id}">
      <span class="tracker-accent" aria-hidden="true"></span>
      <button class="check-circle ${done ? 'is-checked' : ''}" data-complete="${action.id}" aria-label="${done ? 'Reopen' : 'Complete'} ${escapeHtml(action.title)}">${icon('check', 12)}</button>
      <div class="tracker-main">
        <div class="tracker-title-row">
          <button class="linklike tracker-title" data-open="${action.id}">${escapeHtml(action.title)}</button>
          <div class="tracker-badges">
            ${overdue ? `<span class="badge badge-danger">${icon('alert', 11)} Overdue</span>` : ''}
            ${priorityBadge(action.priority)}
            ${statusBadge(action.status)}
          </div>
        </div>
        ${action.description ? `<div class="item-desc tracker-desc">${escapeHtml(truncate(action.description, 150))}</div>` : ''}
        <div class="item-meta tracker-meta">
          ${action.due ? `<span class="meta ${overdue ? 'overdue' : ''}">${icon('clock', 12)}${escapeHtml(fmtDate(action.due))}${overdue ? ` · ${Math.abs(dayDiff(action.due))}d late` : ''}</span>` : '<span class="meta">No due date</span>'}
          ${action.reminder ? `<span class="meta">${icon('bell', 12)}${escapeHtml(fmtDateTime(action.reminder))}</span>` : ''}
          ${(action.labels || []).map((label) => `<span class="chip tracker-chip">${escapeHtml(label)}</span>`).join('')}
          ${action.comments?.length ? `<span class="meta">${icon('message-square', 12)}${action.comments.length}</span>` : ''}
          ${action.attachments?.length ? `<span class="meta">${icon('paperclip', 12)}${action.attachments.length}</span>` : ''}
        </div>
      </div>
      <div class="row-actions tracker-actions">
        <button class="icon-btn sm" data-edit="${action.id}" aria-label="Edit action" title="Edit">${icon('edit', 15)}</button>
        <button class="icon-btn sm danger" data-delete="${action.id}" aria-label="Delete action" title="Delete">${icon('trash', 15)}</button>
      </div>
    </article>`;
  };

  renderList();

  /* -------------------------------- events -------------------------------- */

  const onSearch = (() => {
    let timer;
    return (event) => {
      clearTimeout(timer);
      const value = event.target.value;
      timer = setTimeout(() => { state.search = value; renderList(); }, 140);
    };
  })();

  const onClick = async (event) => {
    const newBtn = event.target.closest('[data-action="new"]');
    if (newBtn) { openActionEditor(); return; }
    if (event.target.closest('[data-action="clear-filters"]')) {
      Object.assign(state, { search: '', status: '', priority: '', label: '', tab: 'active' });
      root.querySelector('#action-search').value = '';
      root.querySelector('#action-status').value = '';
      root.querySelector('#action-priority').value = '';
      root.querySelector('#action-label').value = '';
      renderList();
      return;
    }
    if (event.target.closest('[data-action="export"]')) {
      exportActions();
      return;
    }
    const tab = event.target.closest('[data-tab]');
    if (tab) { state.tab = tab.dataset.tab; renderList(); return; }

    const complete = event.target.closest('[data-complete]');
    if (complete) {
      const action = store.get('actions', complete.dataset.complete);
      if (!action) return;
      const done = action.status === 'completed';
      await store.save('actions', {
        ...action,
        status: done ? 'pending' : 'completed',
        completedAt: done ? null : new Date().toISOString(),
      });
      if (!done) await store.logActivity('actions', 'completed', `Completed “${action.title}”`);
      renderList();
      return;
    }

    const open = event.target.closest('[data-open]');
    if (open) { openDetail(open.dataset.open, renderList); return; }

    const edit = event.target.closest('[data-edit]');
    if (edit) { openActionEditor(store.get('actions', edit.dataset.edit), renderList); return; }

    const del = event.target.closest('[data-delete]');
    if (del) {
      const action = store.get('actions', del.dataset.delete);
      if (!action) return;
      const ok = await confirmDialog({
        title: 'Delete this action?',
        message: `“${escapeHtml(action.title)}” and its comments and attachments will be permanently removed. This cannot be undone.`,
        confirmText: 'Delete action',
        danger: true,
        iconName: 'trash',
      });
      if (!ok) return;
      await store.remove('actions', action.id);
      await store.logActivity('actions', 'deleted', `Deleted “${action.title}”`);
      toast('Action deleted.', { type: 'success' });
      renderList();
    }
  };

  const onInput = (event) => {
    if (event.target.id === 'action-search') onSearch(event);
  };
  const onChange = (event) => {
    if (event.target.id === 'action-status') { state.status = event.target.value; renderList(); }
    if (event.target.id === 'action-priority') { state.priority = event.target.value; renderList(); }
    if (event.target.id === 'action-label') { state.label = event.target.value; renderList(); }
    if (event.target.id === 'action-sort') { state.sort = event.target.value; renderList(); }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);

  const unsubscribe = store.on('change', (payload) => {
    if (payload.store === 'actions') {
      const search = root.querySelector('#action-search');
      const selection = search ? [search.selectionStart, search.selectionEnd] : null;
      renderList();
      if (search && document.activeElement === search && selection) {
        search.setSelectionRange(selection[0], selection[1]);
      }
      const labelSelect = root.querySelector('#action-label');
      if (labelSelect) {
        const current = labelSelect.value;
        labelSelect.innerHTML = selectOptions([{ value: '', label: 'All labels' }, ...allLabels().map((label) => ({ value: label, label }))], current);
      }
    }
  });

  if (ctx.query.new === '1') setTimeout(() => openActionEditor(), 120);

  return () => {
    unsubscribe();
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
  };
}

/* -------------------------------------------------------------------------- */
/* Editor                                                                      */
/* -------------------------------------------------------------------------- */

function openActionEditor(existing = null, onChange = null) {
  const action = existing || {
    title: '', description: '', priority: 'medium', status: 'pending', due: '',
    reminder: '', labels: [], comments: [], attachments: [],
  };
  let attachments = [...(action.attachments || [])];

  const handle = openModal({
    title: existing ? 'Edit action' : 'New action',
    subtitle: existing ? `Created ${fmtRelative(existing.createdAt)}` : 'Track a commitment, follow-up or pending activity.',
    size: 'lg',
    body: `<form id="action-form" autocomplete="off">
      <div class="form-grid">
        <div class="field span-2">
          <label for="af-title">Action title *</label>
          <input class="input" id="af-title" name="title" required maxlength="160" placeholder="e.g. Send revised proposal to client" value="${escapeHtml(action.title)}" />
        </div>
        <div class="field span-2">
          <label for="af-desc">Description</label>
          <textarea class="textarea" id="af-desc" name="description" rows="3" placeholder="Context, links or next steps…">${escapeHtml(action.description || '')}</textarea>
        </div>
        <div class="field">
          <label for="af-priority">Priority</label>
          <select class="select" id="af-priority" name="priority">${selectOptions(PRIORITIES.map((p) => ({ value: p, label: p[0].toUpperCase() + p.slice(1) })), action.priority)}</select>
        </div>
        <div class="field">
          <label for="af-status">Status</label>
          <select class="select" id="af-status" name="status">${selectOptions(STATUSES, action.status)}</select>
        </div>
        <div class="field">
          <label for="af-due">Due date</label>
          <input class="input" type="date" id="af-due" name="due" value="${escapeHtml(action.due || '')}" />
        </div>
        <div class="field">
          <label for="af-reminder">Reminder</label>
          <input class="input" type="datetime-local" id="af-reminder" name="reminder" value="${escapeHtml(action.reminder || '')}" />
        </div>
        <div class="field span-2">
          <label for="af-labels">Labels</label>
          <input class="input" id="af-labels" name="labels" list="action-label-options" placeholder="Comma separated, e.g. Client, Finance, Follow-up" value="${escapeHtml((action.labels || []).join(', '))}" />
          <datalist id="action-label-options">${allLabels().map((label) => `<option value="${escapeHtml(label)}"></option>`).join('')}</datalist>
        </div>
        <div class="field span-2">
          <label>Attachments</label>
          <input class="input" type="file" id="af-files" multiple />
          <div class="stack-sm" id="af-attachments" style="margin-top:6px"></div>
          <span class="hint">Files are stored locally. Keep attachments under 2 MB each.</span>
        </div>
      </div>
    </form>`,
    footer: `${existing ? `<button class="btn btn-danger-soft push" data-delete-action>${icon('trash', 15)} Delete</button>` : ''}
      <button class="btn" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${existing ? 'Save changes' : 'Create action'}</button>`,
  });

  const form = handle.modal.querySelector('#action-form');
  const attachmentsEl = handle.modal.querySelector('#af-attachments');

  const renderAttachments = () => {
    attachmentsEl.innerHTML = attachments.length
      ? attachments.map((file, index) => `<div class="row-between" style="font-size:12px;background:var(--surface-2);padding:6px 9px;border-radius:7px">
          <span class="row" style="gap:6px;min-width:0">${icon('paperclip', 13)}<span class="truncate">${escapeHtml(file.name)}</span><span class="subtle tiny">${Math.round(file.size / 1024)} KB</span></span>
          <button type="button" class="icon-btn sm danger" data-remove-attachment="${index}" aria-label="Remove attachment">${icon('x', 13)}</button>
        </div>`).join('')
      : '<span class="hint">No attachments.</span>';
  };
  renderAttachments();

  attachmentsEl.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-remove-attachment]');
    if (!btn) return;
    attachments.splice(Number(btn.dataset.removeAttachment), 1);
    renderAttachments();
  });

  handle.modal.querySelector('#af-files').addEventListener('change', async (event) => {
    const files = Array.from(event.target.files || []);
    for (const file of files) {
      if (file.size > 2 * 1024 * 1024) {
        toast(`${file.name} is larger than 2 MB and was skipped.`, { type: 'warning' });
        continue;
      }
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      attachments.push({ id: uid('att_'), name: file.name, type: file.type, size: file.size, dataUrl });
    }
    event.target.value = '';
    renderAttachments();
  });

  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);

  handle.footer.querySelector('[data-delete-action]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this action?', message: 'This action and its history will be permanently removed.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    await store.remove('actions', action.id);
    toast('Action deleted.', { type: 'success' });
    handle.close();
    onChange?.();
  });

  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    const status = values.status;
    const record = {
      ...action,
      title: values.title.trim(),
      description: values.description.trim(),
      priority: values.priority,
      status,
      due: values.due || '',
      reminder: values.reminder || '',
      labels: parseTags(values.labels),
      comments: action.comments || [],
      attachments,
      completedAt: status === 'completed' ? (action.completedAt || new Date().toISOString()) : null,
    };
    try {
      await store.save('actions', record);
      if (!existing) await store.logActivity('actions', 'created', `Created “${record.title}”`);
      else await store.logActivity('actions', 'updated', `Updated “${record.title}”`);
      toast(existing ? 'Action updated.' : 'Action created.', { type: 'success' });
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error);
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Detail                                                                      */
/* -------------------------------------------------------------------------- */

function openDetail(id, onChange) {
  const action = store.get('actions', id);
  if (!action) return;

  const handle = openModal({
    title: action.title,
    subtitle: `Created ${fmtDateTime(action.createdAt)} · Updated ${fmtRelative(action.updatedAt)}`,
    size: 'lg',
    body: '<div id="action-detail"></div>',
    footer: `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button>
      <button class="btn" data-edit>${icon('edit', 15)} Edit</button>
      <button class="btn btn-primary" data-close>Close</button>`,
  });

  const body = handle.modal.querySelector('#action-detail');

  const render = () => {
    const current = store.get('actions', id);
    if (!current) { handle.close(); return; }
    body.innerHTML = `
      <div class="row wrap" style="gap:6px;margin-bottom:14px">
        ${priorityBadge(current.priority)} ${statusBadge(current.status)}
        ${current.due ? `<span class="badge ${isPast(current.due) && current.status !== 'completed' ? 'badge-danger' : 'badge-neutral'}">${icon('clock', 12)} ${escapeHtml(fmtDate(current.due))}</span>` : ''}
        ${(current.labels || []).map((label) => `<span class="chip">${escapeHtml(label)}</span>`).join('')}
      </div>
      ${current.description ? `<p style="white-space:pre-wrap;font-size:13px;line-height:1.65">${escapeHtml(current.description)}</p>` : '<p class="muted small">No description.</p>'}
      ${current.reminder ? `<p class="small muted" style="margin-top:10px">${icon('bell', 13)} Reminder set for ${escapeHtml(fmtDateTime(current.reminder))}</p>` : ''}
      ${current.attachments?.length ? `<div class="detail-section"><h3>Attachments</h3><div class="stack-sm">${current.attachments.map((file) => `
        <div class="row-between" style="font-size:12px;background:var(--surface-2);padding:7px 10px;border-radius:7px">
          <span class="row" style="gap:6px;min-width:0">${icon('paperclip', 13)}<span class="truncate">${escapeHtml(file.name)}</span><span class="tiny subtle">${Math.round((file.size || 0) / 1024)} KB</span></span>
          <a class="icon-btn sm" href="${file.dataUrl}" download="${escapeHtml(file.name)}" aria-label="Download ${escapeHtml(file.name)}">${icon('download', 13)}</a>
        </div>`).join('')}</div></div>` : ''}
      <div class="detail-section">
        <h3>Comments (${(current.comments || []).length})</h3>
        <div class="action-detail-comments" id="action-comments">
          ${(current.comments || []).length ? current.comments.map((comment) => `
            <div class="comment">
              ${avatar(comment.author || store.setting('userName'), 26)}
              <div class="comment-body">
                <div class="comment-meta"><strong>${escapeHtml(comment.author || 'You')}</strong><span>${escapeHtml(fmtRelative(comment.at))}</span></div>
                <p>${escapeHtml(comment.text)}</p>
              </div>
            </div>`).join('') : '<p class="muted small">No comments yet.</p>'}
        </div>
        <form id="comment-form" class="row" style="margin-top:10px;align-items:flex-end">
          <div class="field" style="flex:1"><label for="comment-text">Add a comment</label>
            <textarea class="textarea" id="comment-text" rows="2" placeholder="Write an update…" style="min-height:56px"></textarea>
          </div>
          <button class="btn btn-primary" type="submit">${icon('send', 15)} Post</button>
        </form>
      </div>`;
  };

  render();

  body.addEventListener('submit', async (event) => {
    if (event.target.id !== 'comment-form') return;
    event.preventDefault();
    const text = body.querySelector('#comment-text').value.trim();
    if (!text) return;
    const current = store.get('actions', id);
    const comments = [...(current.comments || []), { id: uid('cmt_'), text, author: store.setting('userName') || 'You', at: new Date().toISOString() }];
    await store.save('actions', { ...current, comments });
    render();
    onChange?.();
  });

  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-edit]').addEventListener('click', () => {
    handle.close();
    openActionEditor(store.get('actions', id), onChange);
  });
  handle.footer.querySelector('[data-delete]').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this action?', message: 'This action and its history will be permanently removed.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    await store.remove('actions', id);
    handle.close();
    toast('Action deleted.', { type: 'success' });
    onChange?.();
  });
}

/* -------------------------------------------------------------------------- */
/* Export                                                                      */
/* -------------------------------------------------------------------------- */

async function exportActions() {
  const { exportCSV } = await import('../core/backup.js');
  const rows = store.all('actions');
  if (!rows.length) { toast('There are no actions to export yet.', { type: 'info' }); return; }
  exportCSV(`taskio-actions-${todayISO()}.csv`, rows, [
    { label: 'Title', value: (r) => r.title },
    { label: 'Description', value: (r) => r.description || '' },
    { label: 'Priority', value: (r) => r.priority },
    { label: 'Status', value: (r) => r.status },
    { label: 'Due date', value: (r) => r.due || '' },
    { label: 'Labels', value: (r) => (r.labels || []).join('; ') },
    { label: 'Created', value: (r) => r.createdAt },
    { label: 'Completed', value: (r) => r.completedAt || '' },
  ]);
  toast('Actions exported to CSV.', { type: 'success' });
}
