/* ==========================================================================
   Taskio — modules/kanban.js
   Multi-board Kanban with customisable columns, drag-and-drop cards,
   checklists, labels, deadlines and an archive.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import {
  $, $$, escapeHtml, fmtDate, isPast, parseTags, uid, colorFromString, pluralize,
  todayISO, dayDiff, truncate,
} from '../core/utils.js';
import {
  openModal, confirmDialog, toast, toastError, emptyState, priorityBadge,
  formValues, validateRequired, selectOptions, field,
} from '../core/ui.js';

const PRIORITIES = ['critical', 'high', 'medium', 'low'];
const COLUMN_COLORS = ['#868ca6', '#2b7fd4', '#d98a09', '#8b5cf6', '#0f9d76', '#e14b76', '#0f9d9d', '#5b5bd6'];

const TEMPLATES = {
  blank: { name: 'Blank board', columns: ['Backlog', 'To Do', 'In Progress', 'Review', 'Completed'] },
  personal: { name: 'Personal tasks', columns: ['Ideas', 'This week', 'Doing', 'Done'] },
  software: { name: 'Software project', columns: ['Backlog', 'Ready', 'In Progress', 'Code review', 'Testing', 'Done'] },
  sales: { name: 'Sales pipeline', columns: ['Leads', 'Contacted', 'Proposal', 'Negotiation', 'Won'] },
  content: { name: 'Content calendar', columns: ['Ideas', 'Drafting', 'Review', 'Scheduled', 'Published'] },
};

let currentBoardId = null;

function currentBoard() {
  return store.get('boards', currentBoardId) || store.all('boards')[0] || null;
}

function makeColumns(names) {
  return names.map((title, i) => ({ id: uid('col_'), title, color: COLUMN_COLORS[i % COLUMN_COLORS.length] }));
}

export async function renderKanban(view, ctx) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  if (ctx.query.board && store.get('boards', ctx.query.board)) currentBoardId = ctx.query.board;
  if (!currentBoardId || !store.get('boards', currentBoardId)) currentBoardId = store.all('boards')[0]?.id || null;

  const render = () => {
    const board = currentBoard();
    if (!board) {
      root.innerHTML = `<div class="page-head">
          <div class="page-head-text"><div class="page-eyebrow">${icon('kanban', 13)} Projects</div><h1>Kanban Board</h1></div>
          <div class="page-actions"><button class="btn btn-primary" data-action="new-board">${icon('plus', 16)} Create board</button></div>
        </div>
        <div class="card">${emptyState({ iconName: 'kanban', title: 'No boards yet', text: 'Create your first board and start moving work forward.', action: '<button class="btn btn-primary btn-sm" data-action="new-board">Create board</button>' })}</div>`;
      return;
    }
    const activeCards = (board.cards || []).filter((card) => !card.archived);
    root.innerHTML = `
      <div class="page-head">
        <div class="page-head-text">
          <div class="page-eyebrow">${icon('kanban', 13)} Projects</div>
          <h1>${escapeHtml(board.title)}</h1>
          <p class="page-sub">${escapeHtml(board.description || 'Drag cards between columns to update progress.')}</p>
        </div>
        <div class="page-actions">
          <select class="select" id="board-select" aria-label="Switch board" style="max-width:200px">
            ${selectOptions(store.all('boards').map((b) => ({ value: b.id, label: b.title })), board.id)}
          </select>
          <button class="btn" data-action="archive">${icon('archive', 16)} Archive <span class="badge" style="height:18px">${(board.cards || []).filter((c) => c.archived).length}</span></button>
          <button class="btn" data-action="columns">${icon('sliders', 16)} Columns</button>
          <button class="btn btn-primary" data-action="new-card">${icon('plus', 16)} New card</button>
          <div class="dropdown">
            <button class="icon-btn" data-dropdown-trigger aria-label="Board options">${icon('more-vertical', 18)}</button>
            <div class="menu">
              <button class="menu-item" data-action="edit-board">${icon('edit', 16)} Rename board</button>
              <button class="menu-item" data-action="new-board">${icon('plus', 16)} New board</button>
              <div class="menu-sep"></div>
              <button class="menu-item danger" data-action="delete-board">${icon('trash', 16)} Delete board</button>
            </div>
          </div>
        </div>
      </div>

      <div class="kanban-wrap">
        <div class="kanban" id="kanban-board">
          ${board.columns.map((column) => {
            const cards = activeCards.filter((card) => card.columnId === column.id);
            return `<section class="kanban-column" data-column="${column.id}">
              <div class="kanban-col-head">
                <span class="col-dot" style="background:${column.color}"></span>
                <strong>${escapeHtml(column.title)}</strong>
                <span class="count">${cards.length}</span>
                <button class="icon-btn sm" data-col-menu="${column.id}" aria-label="Column options">${icon('more-horizontal', 15)}</button>
              </div>
              <div class="kanban-cards" data-column-cards="${column.id}">
                ${cards.map((card) => cardMarkup(card, board)).join('')}
                ${cards.length ? '' : `<div class="kanban-empty">Drop cards here</div>`}
              </div>
              <div class="kanban-add"><button class="btn btn-ghost btn-sm" data-add-to="${column.id}">${icon('plus', 14)} Add card</button></div>
            </section>`;
          }).join('')}
          <button class="kanban-column" data-action="add-column" style="justify-content:center;align-items:center;min-height:120px;color:var(--text-3);border-style:dashed;background:transparent;cursor:pointer;width:180px">
            ${icon('plus', 18)}<span style="font-size:12px;margin-top:6px">Add column</span>
          </button>
        </div>
      </div>`;
  };

  const cardMarkup = (card, board) => {
    const column = board.columns.find((c) => c.id === card.columnId);
    const overdue = card.due && isPast(card.due);
    const total = card.checklist?.length || 0;
    const done = card.checklist?.filter((item) => item.done).length || 0;
    return `<article class="kanban-card" draggable="true" data-card="${card.id}" data-column="${card.columnId}" tabindex="0" aria-label="${escapeHtml(card.title)}">
      ${(card.labels || []).length ? `<div class="card-labels">${card.labels.map((label) => `<span class="label-pill" style="background:${colorFromString(label)}" title="${escapeHtml(label)}"></span>`).join('')}</div>` : ''}
      <h4>${escapeHtml(card.title)}</h4>
      ${card.description ? `<p class="card-desc">${escapeHtml(card.description)}</p>` : ''}
      <div class="card-foot">
        ${card.priority ? `<span class="priority priority-${card.priority}">${escapeHtml(card.priority)}</span>` : ''}
        ${card.due ? `<span class="meta ${overdue ? 'text-danger' : ''}" title="Due date">${icon('clock', 11)} ${escapeHtml(fmtDate(card.due, 'MMM D'))}</span>` : ''}
        ${total ? `<span class="meta" title="Checklist">${icon('check-square', 11)} ${done}/${total}</span>` : ''}
        ${(card.labels || []).length ? `<span class="meta" title="${escapeHtml(card.labels.join(', '))}">${icon('tag', 11)} ${card.labels.length}</span>` : ''}
      </div>
    </article>`;
  };

  render();

  if (ctx.query.new === '1') {
    setTimeout(() => openCardEditor(null, render, currentBoard()?.columns[0]?.id), 80);
  }

  if (ctx.query.card) {
    const board = currentBoard();
    const card = board?.cards.find((c) => c.id === ctx.query.card);
    if (card) setTimeout(() => openCardEditor(card, render), 120);
  }

  /* -------------------------------- events -------------------------------- */

  const onClick = async (event) => {
    const board = currentBoard();
    if (!board) {
      if (event.target.closest('[data-action="new-board"]')) openBoardEditor(null, render);
      return;
    }

    if (event.target.closest('[data-action="new-board"]')) { openBoardEditor(null, render); return; }
    if (event.target.closest('[data-action="edit-board"]')) { openBoardEditor(board, render); return; }
    if (event.target.closest('[data-action="delete-board"]')) {
      const ok = await confirmDialog({ title: 'Delete this board?', message: `“${escapeHtml(board.title)}” and all of its cards will be permanently deleted.`, confirmText: 'Delete board', danger: true });
      if (!ok) return;
      await store.remove('boards', board.id);
      currentBoardId = store.all('boards')[0]?.id || null;
      toast('Board deleted.', { type: 'success' });
      render();
      return;
    }
    if (event.target.closest('[data-action="columns"]')) { openColumnManager(board, render); return; }
    if (event.target.closest('[data-action="add-column"]')) { openColumnManager(board, render); return; }
    if (event.target.closest('[data-action="new-card"]')) { openCardEditor(null, render, board.columns[0]?.id); return; }
    if (event.target.closest('[data-action="archive"]')) { openArchive(board, render); return; }
    const addTo = event.target.closest('[data-add-to]');
    if (addTo) { openCardEditor(null, render, addTo.dataset.addTo); return; }
    const cardEl = event.target.closest('[data-card]');
    if (cardEl) {
      const card = board.cards.find((c) => c.id === cardEl.dataset.card);
      if (card) openCardEditor(card, render);
      return;
    }
    const colMenu = event.target.closest('[data-col-menu]');
    if (colMenu) {
      const column = board.columns.find((c) => c.id === colMenu.dataset.colMenu);
      openColumnMenu(column, board, render);
    }
  };

  const onChange = (event) => {
    if (event.target.id === 'board-select') {
      currentBoardId = event.target.value;
      render();
    }
  };

  const onDragStart = (event) => {
    const card = event.target.closest('[data-card]');
    if (!card) return;
    event.dataTransfer.setData('text/plain', card.dataset.card);
    event.dataTransfer.effectAllowed = 'move';
    card.classList.add('is-dragging');
  };
  const onDragEnd = () => {
    $$('.kanban-card').forEach((node) => node.classList.remove('is-dragging', 'drag-over'));
    $$('.kanban-column').forEach((node) => node.classList.remove('drag-over'));
  };
  const onDragOver = (event) => {
    const column = event.target.closest('[data-column]');
    if (!column || !column.dataset.column) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    $$('.kanban-column').forEach((node) => node.classList.toggle('drag-over', node === column));
    $$('.kanban-card').forEach((node) => node.classList.remove('drag-over'));
    const card = event.target.closest('[data-card]');
    if (card && !card.classList.contains('is-dragging')) card.classList.add('drag-over');
  };
  const onDrop = async (event) => {
    event.preventDefault();
    const board = currentBoard();
    const cardId = event.dataTransfer.getData('text/plain');
    if (!board || !cardId) return;
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) return;
    const targetCardEl = event.target.closest('[data-card]');
    const columnEl = event.target.closest('[data-column]');
    const columnId = targetCardEl?.dataset.column || columnEl?.dataset.column;
    if (!columnId) return;
    if (targetCardEl?.dataset.card === cardId) return;

    const cards = [...board.cards];
    const fromIndex = cards.findIndex((c) => c.id === cardId);
    const [moved] = cards.splice(fromIndex, 1);
    moved.columnId = columnId;
    moved.updatedAt = new Date().toISOString();
    if (targetCardEl) {
      const targetIndex = cards.findIndex((c) => c.id === targetCardEl.dataset.card);
      cards.splice(targetIndex >= 0 ? targetIndex : cards.length, 0, moved);
    } else {
      const lastInColumn = cards.reduce((acc, c, index) => (c.columnId === columnId ? index : acc), -1);
      cards.splice(lastInColumn + 1, 0, moved);
    }
    await store.save('boards', { ...board, cards });
    const column = board.columns.find((c) => c.id === columnId);
    await store.logActivity('kanban', 'moved', `Moved “${moved.title}” to ${column?.title || 'a column'}`);
    render();
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter') {
      const cardEl = event.target.closest('[data-card]');
      if (cardEl) {
        const board = currentBoard();
        const card = board?.cards.find((c) => c.id === cardEl.dataset.card);
        if (card) openCardEditor(card, render);
      }
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('dragstart', onDragStart);
  root.addEventListener('dragend', onDragEnd);
  root.addEventListener('dragover', onDragOver);
  root.addEventListener('drop', onDrop);
  root.addEventListener('keydown', onKeyDown);

  const unsubscribe = store.on('change', (payload) => {
    if (payload.store === 'boards') render();
  });

  return () => {
    unsubscribe();
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('dragstart', onDragStart);
    root.removeEventListener('dragend', onDragEnd);
    root.removeEventListener('dragover', onDragOver);
    root.removeEventListener('drop', onDrop);
    root.removeEventListener('keydown', onKeyDown);
  };
}

/* -------------------------------------------------------------------------- */
/* Board editor                                                                */
/* -------------------------------------------------------------------------- */

function openBoardEditor(existing, onChange) {
  const isNew = !existing;
  const handle = openModal({
    title: isNew ? 'Create a board' : 'Rename board',
    subtitle: isNew ? 'Start from a template or a blank workflow.' : 'Update the board title and description.',
    body: `<form id="board-form" autocomplete="off">
      <div class="stack-sm">
        <div class="field"><label for="bf-title">Board title *</label>
          <input class="input" id="bf-title" name="title" required maxlength="80" value="${escapeHtml(existing?.title || '')}" placeholder="e.g. Product launch" /></div>
        <div class="field"><label for="bf-desc">Description</label>
          <input class="input" id="bf-desc" name="description" maxlength="200" value="${escapeHtml(existing?.description || '')}" placeholder="Optional short description" /></div>
        ${isNew ? `<div class="field"><label for="bf-template">Template</label>
          <select class="select" id="bf-template" name="template">
            ${selectOptions(Object.entries(TEMPLATES).map(([value, t]) => ({ value, label: `${t.name} — ${t.columns.join(' · ')}` })), 'blank')}
          </select></div>` : ''}
      </div>
    </form>`,
    footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>${isNew ? 'Create board' : 'Save'}</button>`,
  });
  const form = handle.modal.querySelector('#board-form');
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    if (isNew) {
      const template = TEMPLATES[values.template] || TEMPLATES.blank;
      const board = await store.save('boards', {
        title: values.title.trim(), description: values.description.trim(),
        columns: makeColumns(template.columns), cards: [],
      });
      currentBoardId = board.id;
      toast('Board created.', { type: 'success' });
    } else {
      await store.save('boards', { ...existing, title: values.title.trim(), description: values.description.trim() });
      toast('Board updated.', { type: 'success' });
    }
    handle.close();
    onChange?.();
  });
}

/* -------------------------------------------------------------------------- */
/* Card editor                                                                 */
/* -------------------------------------------------------------------------- */

function openCardEditor(existing, onChange, presetColumnId = null) {
  const board = currentBoard();
  if (!board) return;
  const isNew = !existing;
  const card = existing || {
    title: '', description: '', columnId: presetColumnId || board.columns[0]?.id, priority: 'medium',
    due: '', labels: [], checklist: [], archived: false,
  };
  let checklist = (card.checklist || []).map((item) => ({ ...item }));

  const handle = openModal({
    title: isNew ? 'New card' : 'Edit card',
    subtitle: isNew ? `Add to ${board.columns.find((c) => c.id === card.columnId)?.title || 'board'}` : `Last updated ${fmtDate(card.updatedAt)}`,
    size: 'lg',
    body: `<form id="card-form" autocomplete="off">
      <div class="form-grid">
        <div class="field span-2"><label for="cf-title">Title *</label>
          <input class="input" id="cf-title" name="title" required maxlength="160" value="${escapeHtml(card.title)}" placeholder="What needs to be done?" /></div>
        <div class="field span-2"><label for="cf-desc">Description</label>
          <textarea class="textarea" id="cf-desc" name="description" rows="3" placeholder="Details, acceptance criteria…">${escapeHtml(card.description || '')}</textarea></div>
        <div class="field"><label for="cf-column">Column</label>
          <select class="select" id="cf-column" name="columnId">${selectOptions(board.columns.map((c) => ({ value: c.id, label: c.title })), card.columnId)}</select></div>
        <div class="field"><label for="cf-priority">Priority</label>
          <select class="select" id="cf-priority" name="priority">${selectOptions(PRIORITIES.map((p) => ({ value: p, label: p[0].toUpperCase() + p.slice(1) })), card.priority)}</select></div>
        <div class="field"><label for="cf-due">Deadline</label>
          <input class="input" type="date" id="cf-due" name="due" value="${escapeHtml(card.due || '')}" /></div>
        <div class="field"><label for="cf-labels">Labels</label>
          <input class="input" id="cf-labels" name="labels" value="${escapeHtml((card.labels || []).join(', '))}" placeholder="Design, Urgent, Client" /></div>
        <div class="field span-2"><label>Checklist</label>
          <div class="stack-sm" id="cf-checklist"></div>
          <button type="button" class="btn btn-sm btn-ghost" id="cf-add-check" style="align-self:flex-start;margin-top:4px">${icon('plus', 14)} Add checklist item</button>
        </div>
      </div>
    </form>`,
    footer: `${!isNew ? `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button><button class="btn" data-archive>${icon('archive', 15)} ${card.archived ? 'Restore' : 'Archive'}</button>` : ''}
      <button class="btn" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${isNew ? 'Add card' : 'Save changes'}</button>`,
  });

  const form = handle.modal.querySelector('#card-form');
  const checklistEl = handle.modal.querySelector('#cf-checklist');

  const renderChecklist = () => {
    checklistEl.innerHTML = checklist.length ? checklist.map((item, index) => `
      <div class="row">
        <input type="checkbox" ${item.done ? 'checked' : ''} data-check-done="${index}" aria-label="Checklist item done" />
        <input class="input" style="height:32px" value="${escapeHtml(item.text)}" data-check-text="${index}" placeholder="Checklist item" />
        <button type="button" class="icon-btn sm danger" data-check-remove="${index}" aria-label="Remove item">${icon('x', 14)}</button>
      </div>`).join('') : '<span class="hint">No checklist items yet.</span>';
  };
  renderChecklist();

  const syncChecklist = () => {
    checklistEl.querySelectorAll('[data-check-text]').forEach((input) => {
      if (checklist[Number(input.dataset.checkText)]) checklist[Number(input.dataset.checkText)].text = input.value;
    });
  };

  checklistEl.addEventListener('input', (event) => {
    const input = event.target.closest('[data-check-text]');
    if (input) checklist[Number(input.dataset.checkText)].text = input.value;
  });
  checklistEl.addEventListener('change', (event) => {
    const box = event.target.closest('[data-check-done]');
    if (box) checklist[Number(box.dataset.checkDone)].done = box.checked;
  });
  checklistEl.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-check-remove]');
    if (!remove) return;
    syncChecklist();
    checklist.splice(Number(remove.dataset.checkRemove), 1);
    renderChecklist();
  });
  handle.modal.querySelector('#cf-add-check').addEventListener('click', () => {
    syncChecklist();
    checklist.push({ id: uid(), text: '', done: false });
    renderChecklist();
  });

  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);

  handle.footer.querySelector('[data-archive]')?.addEventListener('click', async () => {
    const fresh = store.get('boards', board.id);
    const target = fresh.cards.find((c) => c.id === card.id);
    const cards = fresh.cards.map((c) => (c.id === card.id ? { ...c, archived: !c.archived } : c));
    await store.save('boards', { ...fresh, cards });
    toast(target.archived ? 'Card restored.' : 'Card archived.', { type: 'success' });
    handle.close();
    onChange?.();
  });

  handle.footer.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this card?', message: 'The card and its checklist will be permanently removed.', confirmText: 'Delete card', danger: true });
    if (!ok) return;
    const fresh = store.get('boards', board.id);
    await store.save('boards', { ...fresh, cards: fresh.cards.filter((c) => c.id !== card.id) });
    toast('Card deleted.', { type: 'success' });
    handle.close();
    onChange?.();
  });

  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    syncChecklist();
    const values = formValues(form);
    const fresh = store.get('boards', board.id);
    const record = {
      ...card,
      title: values.title.trim(),
      description: values.description.trim(),
      columnId: values.columnId,
      priority: values.priority,
      due: values.due || '',
      labels: parseTags(values.labels),
      checklist: checklist.filter((item) => item.text.trim()),
      archived: card.archived || false,
      updatedAt: new Date().toISOString(),
    };
    let cards;
    if (isNew) {
      record.id = uid('card_');
      record.createdAt = new Date().toISOString();
      cards = [...fresh.cards, record];
    } else {
      cards = fresh.cards.map((c) => (c.id === record.id ? record : c));
    }
    await store.save('boards', { ...fresh, cards });
    await store.logActivity('kanban', isNew ? 'created' : 'updated', `${isNew ? 'Created' : 'Updated'} “${record.title}”`);
    toast(isNew ? 'Card added.' : 'Card updated.', { type: 'success' });
    handle.close();
    onChange?.();
  });
}

/* -------------------------------------------------------------------------- */
/* Columns                                                                     */
/* -------------------------------------------------------------------------- */

function openColumnManager(board, onChange) {
  const handle = openModal({
    title: 'Customise columns',
    subtitle: 'Rename, recolour, reorder, add or remove workflow columns.',
    size: 'lg',
    body: `<div id="column-manager" class="stack-sm"></div>
      <div class="row" style="margin-top:12px">
        <input class="input" id="new-column-name" placeholder="New column name" style="flex:1" />
        <input type="color" class="input" id="new-column-color" value="#5b5bd6" style="width:42px;min-height:38px;padding:3px" aria-label="Column colour" />
        <button class="btn btn-primary" data-add-column>${icon('plus', 15)} Add</button>
      </div>`,
    footer: '<button class="btn" data-close>Done</button>',
  });
  const body = handle.body;

  const render = () => {
    const fresh = store.get('boards', board.id);
    body.querySelector('#column-manager').innerHTML = fresh.columns.map((column, index) => `
      <div class="row" data-column-row="${column.id}" style="padding:8px;border:1px solid var(--border);border-radius:8px">
        <input type="color" class="input" value="${column.color}" data-col-color="${column.id}" style="width:36px;min-height:32px;padding:2px" aria-label="Column colour" />
        <input class="input" value="${escapeHtml(column.title)}" data-col-title="${column.id}" aria-label="Column title" />
        <span class="tiny subtle nowrap">${fresh.cards.filter((c) => !c.archived && c.columnId === column.id).length} cards</span>
        <button class="icon-btn sm" data-col-up="${column.id}" aria-label="Move left" ${index === 0 ? 'disabled' : ''}>${icon('chevron-left', 14)}</button>
        <button class="icon-btn sm" data-col-down="${column.id}" aria-label="Move right" ${index === fresh.columns.length - 1 ? 'disabled' : ''}>${icon('chevron-right', 14)}</button>
        <button class="icon-btn sm danger" data-col-del="${column.id}" aria-label="Delete column">${icon('trash', 14)}</button>
      </div>`).join('');
  };
  render();

  const saveColumns = async (columns) => {
    const fresh = store.get('boards', board.id);
    await store.save('boards', { ...fresh, columns });
    render();
    onChange?.();
  };

  body.addEventListener('click', async (event) => {
    const fresh = store.get('boards', board.id);
    const up = event.target.closest('[data-col-up]');
    const down = event.target.closest('[data-col-down]');
    const del = event.target.closest('[data-col-del]');
    if (up || down) {
      const id = (up || down).dataset[up ? 'colUp' : 'colDown'];
      const index = fresh.columns.findIndex((c) => c.id === id);
      const swap = up ? index - 1 : index + 1;
      if (swap < 0 || swap >= fresh.columns.length) return;
      const columns = [...fresh.columns];
      [columns[index], columns[swap]] = [columns[swap], columns[index]];
      await saveColumns(columns);
      return;
    }
    if (del) {
      const column = fresh.columns.find((c) => c.id === del.dataset.colDel);
      if (fresh.columns.length <= 1) { toast('A board needs at least one column.', { type: 'warning' }); return; }
      const count = fresh.cards.filter((c) => !c.archived && c.columnId === column.id).length;
      const ok = await confirmDialog({
        title: `Delete “${escapeHtml(column.title)}”?`,
        message: count ? `${count} cards will be moved to the first remaining column.` : 'This column is empty.',
        confirmText: 'Delete column', danger: true,
      });
      if (!ok) return;
      const fallback = fresh.columns.find((c) => c.id !== column.id).id;
      const cards = fresh.cards.map((c) => (c.columnId === column.id ? { ...c, columnId: fallback } : c));
      await store.save('boards', { ...fresh, columns: fresh.columns.filter((c) => c.id !== column.id), cards });
      render();
      onChange?.();
      return;
    }
    if (event.target.closest('[data-add-column]')) {
      const name = body.querySelector('#new-column-name').value.trim();
      if (!name) { toast('Enter a column name.', { type: 'warning' }); return; }
      const columns = [...fresh.columns, { id: uid('col_'), title: name, color: body.querySelector('#new-column-color').value }];
      body.querySelector('#new-column-name').value = '';
      await saveColumns(columns);
    }
  });

  body.addEventListener('change', async (event) => {
    const titleInput = event.target.closest('[data-col-title]');
    const colorInput = event.target.closest('[data-col-color]');
    if (titleInput || colorInput) {
      const fresh = store.get('boards', board.id);
      const id = (titleInput || colorInput).dataset[titleInput ? 'colTitle' : 'colColor'];
      const columns = fresh.columns.map((c) => (c.id === id
        ? { ...c, ...(titleInput ? { title: titleInput.value.trim() || c.title } : { color: colorInput.value }) }
        : c));
      await saveColumns(columns);
    }
  });

  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
}

function openColumnMenu(column, board, onChange) {
  const handle = openModal({
    title: column.title,
    size: 'sm',
    body: `<div class="stack-sm">
      <button class="btn" data-col-action="rename" style="justify-content:flex-start">${icon('edit', 16)} Rename column</button>
      <button class="btn" data-col-action="left" style="justify-content:flex-start">${icon('chevron-left', 16)} Move left</button>
      <button class="btn" data-col-action="right" style="justify-content:flex-start">${icon('chevron-right', 16)} Move right</button>
      <button class="btn btn-danger-soft" data-col-action="delete" style="justify-content:flex-start">${icon('trash', 16)} Delete column</button>
    </div>`,
    footer: '<button class="btn" data-close>Close</button>',
  });
  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.body.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-col-action]');
    if (!btn) return;
    const fresh = store.get('boards', board.id);
    const index = fresh.columns.findIndex((c) => c.id === column.id);
    if (btn.dataset.colAction === 'rename') {
      handle.close();
      openColumnManager(board, onChange);
      return;
    }
    if (btn.dataset.colAction === 'delete') {
      if (fresh.columns.length <= 1) { toast('A board needs at least one column.', { type: 'warning' }); return; }
      const fallback = fresh.columns.find((c) => c.id !== column.id).id;
      const cards = fresh.cards.map((c) => (c.columnId === column.id ? { ...c, columnId: fallback } : c));
      await store.save('boards', { ...fresh, columns: fresh.columns.filter((c) => c.id !== column.id), cards });
      toast('Column deleted.', { type: 'success' });
      handle.close();
      onChange?.();
      return;
    }
    const swap = btn.dataset.colAction === 'left' ? index - 1 : index + 1;
    if (swap >= 0 && swap < fresh.columns.length) {
      const columns = [...fresh.columns];
      [columns[index], columns[swap]] = [columns[swap], columns[index]];
      await store.save('boards', { ...fresh, columns });
      onChange?.();
    }
    handle.close();
  });
}

/* -------------------------------------------------------------------------- */
/* Archive                                                                     */
/* -------------------------------------------------------------------------- */

function openArchive(board, onChange) {
  const handle = openModal({
    title: 'Card archive',
    subtitle: `${board.cards.filter((c) => c.archived).length} archived cards`,
    size: 'lg',
    body: '<div id="archive-list"></div>',
    footer: `<button class="btn btn-danger-soft push" data-clear>${icon('trash', 15)} Empty archive</button><button class="btn" data-close>Close</button>`,
  });
  const body = handle.body;
  const render = () => {
    const fresh = store.get('boards', board.id);
    const archived = fresh.cards.filter((c) => c.archived);
    body.innerHTML = archived.length ? `<div class="list" style="margin:-10px -22px">${archived.map((card) => {
      const column = fresh.columns.find((c) => c.id === card.columnId);
      return `<div class="list-item">
        <span class="list-item-icon">${icon('archive', 16)}</span>
        <span class="list-item-main"><span class="list-item-title">${escapeHtml(card.title)}</span>
        <span class="list-item-sub">${escapeHtml(column?.title || 'Unknown column')}${card.due ? ` · due ${escapeHtml(fmtDate(card.due))}` : ''}</span></span>
        <button class="btn btn-sm" data-restore="${card.id}">Restore</button>
        <button class="icon-btn sm danger" data-purge="${card.id}" aria-label="Delete permanently">${icon('trash', 14)}</button>
      </div>`;
    }).join('')}</div>` : emptyState({ iconName: 'archive', title: 'Archive is empty', text: 'Archived cards will appear here. Archiving keeps boards tidy without losing information.' });
  };
  render();

  body.addEventListener('click', async (event) => {
    const restore = event.target.closest('[data-restore]');
    const purge = event.target.closest('[data-purge]');
    if (!restore && !purge) return;
    const fresh = store.get('boards', board.id);
    const id = (restore || purge).dataset[restore ? 'restore' : 'purge'];
    if (restore) {
      const cards = fresh.cards.map((c) => (c.id === id ? { ...c, archived: false } : c));
      await store.save('boards', { ...fresh, cards });
      toast('Card restored.', { type: 'success' });
    } else {
      const ok = await confirmDialog({ title: 'Delete permanently?', message: 'This archived card will be removed for good.', confirmText: 'Delete', danger: true });
      if (!ok) return;
      await store.save('boards', { ...fresh, cards: fresh.cards.filter((c) => c.id !== id) });
      toast('Card deleted.', { type: 'success' });
    }
    render();
    onChange?.();
  });

  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-clear]').addEventListener('click', async () => {
    const fresh = store.get('boards', board.id);
    const count = fresh.cards.filter((c) => c.archived).length;
    if (!count) { toast('The archive is already empty.', { type: 'info' }); return; }
    const ok = await confirmDialog({ title: 'Empty the archive?', message: `${count} archived cards will be permanently deleted.`, confirmText: 'Delete all', danger: true });
    if (!ok) return;
    await store.save('boards', { ...fresh, cards: fresh.cards.filter((c) => !c.archived) });
    toast('Archive emptied.', { type: 'success' });
    handle.close();
    onChange?.();
  });
}
