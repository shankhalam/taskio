/* ==========================================================================
   Taskio — modules/calendar.js
   Calendar Notes: month / week / day views, events, recurring entries, date
   notes and read-only integration with To-Do and Action Tracker deadlines.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import {
  $, $$, escapeHtml, fmtDate, fmtTime, todayISO, toISODate, parseDate, addDays,
  addMonths, startOfWeek, weekDays, monthMatrix, sameDay, dayDiff, matchesQuery,
  uid, MONTHS, WEEKDAYS, isPast, truncate,
} from '../core/utils.js';
import {
  openModal, confirmDialog, toast, toastError, emptyState, formValues,
  validateRequired, selectOptions, field,
} from '../core/ui.js';

const CATEGORIES = [
  { value: 'meeting', label: 'Meeting', color: '#2b7fd4' },
  { value: 'birthday', label: 'Birthday', color: '#e14b76' },
  { value: 'personal', label: 'Personal', color: '#8b5cf6' },
  { value: 'deadline', label: 'Deadline', color: '#d64550' },
  { value: 'reminder', label: 'Reminder', color: '#d98a09' },
  { value: 'other', label: 'Other', color: '#0f9d9d' },
];
const RECURRENCE = [
  { value: 'none', label: 'Does not repeat' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
];

const state = {
  view: 'month',
  cursor: new Date(),
  selected: todayISO(),
};

const colorFor = (event) => event.color || CATEGORIES.find((c) => c.value === event.category)?.color || 'var(--accent)';

/* -------------------------------------------------------------------------- */
/* Recurrence helpers                                                          */
/* -------------------------------------------------------------------------- */

function occursOn(event, dateKey) {
  if (!event.date) return false;
  if (event.kind === 'note') return event.date === dateKey;
  const target = parseDate(dateKey);
  const start = parseDate(event.date);
  if (!target || !start) return false;
  if (dateKey < event.date) return false;
  const recurrence = event.recurrence || 'none';
  if (recurrence === 'none') return dateKey === event.date;
  if (recurrence === 'daily') return true;
  if (recurrence === 'weekly') return target.getDay() === start.getDay();
  if (recurrence === 'monthly') return target.getDate() === start.getDate();
  if (recurrence === 'yearly') return target.getDate() === start.getDate() && target.getMonth() === start.getMonth();
  return false;
}

function eventsOn(dateKey) {
  return store.all('events')
    .filter((event) => event.kind !== 'note' && occursOn(event, dateKey))
    .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'));
}

function noteFor(dateKey) {
  return store.all('events').find((event) => event.kind === 'note' && event.date === dateKey);
}

function tasksOn(dateKey) {
  return store.all('todos').filter((task) => task.due === dateKey);
}

function actionsOn(dateKey) {
  return store.all('actions').filter((action) => action.due === dateKey && action.status !== 'completed');
}

function upcomingEvents(days = 30) {
  const results = [];
  for (let i = 0; i < days; i += 1) {
    const key = toISODate(addDays(new Date(), i));
    eventsOn(key).forEach((event) => results.push({ event, date: key }));
  }
  return results.slice(0, 8);
}

/* -------------------------------------------------------------------------- */
/* Render                                                                      */
/* -------------------------------------------------------------------------- */

export async function renderCalendar(view, ctx) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  if (ctx.query.date) {
    const date = parseDate(ctx.query.date);
    if (date) { state.cursor = date; state.selected = ctx.query.date; }
  }
  if (ctx.query.new === '1') setTimeout(() => openEventEditor(null, state.selected), 120);

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('calendar', 13)} Planning</div>
        <h1>Calendar Notes</h1>
        <p class="page-sub">Plan meetings, birthdays and reminders, and keep a note for every date.</p>
      </div>
      <div class="page-actions">
        <button class="btn btn-primary" data-action="new-event">${icon('plus', 16)} New event</button>
      </div>
    </div>
    <div class="calendar-layout">
      <div class="calendar-card" id="cal-main"></div>
      <div class="stack" id="cal-side"></div>
    </div>`;

  const mainEl = root.querySelector('#cal-main');
  const sideEl = root.querySelector('#cal-side');

  const renderHeader = (title) => `
    <div class="calendar-head">
      <button class="icon-btn" data-nav="prev" aria-label="Previous">${icon('chevron-left', 17)}</button>
      <button class="icon-btn" data-nav="next" aria-label="Next">${icon('chevron-right', 17)}</button>
      <h2>${escapeHtml(title)}</h2>
      <button class="btn btn-sm" data-nav="today">Today</button>
      <span class="spacer"></span>
      <div class="segmented">
        <button data-cal-view="month" class="${state.view === 'month' ? 'is-active' : ''}">Month</button>
        <button data-cal-view="week" class="${state.view === 'week' ? 'is-active' : ''}">Week</button>
        <button data-cal-view="day" class="${state.view === 'day' ? 'is-active' : ''}">Day</button>
      </div>
    </div>`;

  const renderMonth = () => {
    const days = monthMatrix(state.cursor.getFullYear(), state.cursor.getMonth(), store.setting('weekStart') ?? 1);
    const weekStart = store.setting('weekStart') ?? 1;
    const headers = Array.from({ length: 7 }, (_, i) => WEEKDAYS[(i + weekStart) % 7]);
    return `${renderHeader(`${MONTHS[state.cursor.getMonth()]} ${state.cursor.getFullYear()}`)}
      <div class="cal-grid">
        ${headers.map((day) => `<div class="cal-dow">${day}</div>`).join('')}
        ${days.map((day) => {
          const key = toISODate(day);
          const dayEvents = eventsOn(key);
          const note = noteFor(key);
          const tasks = tasksOn(key);
          const outside = day.getMonth() !== state.cursor.getMonth();
          return `<div class="cal-cell ${outside ? 'is-outside' : ''} ${key === todayISO() ? 'is-today' : ''} ${key === state.selected ? 'is-selected' : ''}" data-day="${key}">
            <span class="cal-daynum">${day.getDate()}</span>
            ${note ? `<span class="cal-note-dot" title="Date note"></span>` : ''}
            ${dayEvents.slice(0, 2).map((event) => `<div class="cal-event" style="border-color:${colorFor(event)};background:color-mix(in srgb, ${colorFor(event)} 13%, transparent)" data-event="${event.id}" title="${escapeHtml(event.title)}">${event.time ? escapeHtml(event.time) + ' ' : ''}${escapeHtml(event.title)}</div>`).join('')}
            ${dayEvents.length > 2 ? `<span class="cal-more">+${dayEvents.length - 2} more</span>` : ''}
            ${tasks.length ? `<span class="cal-more" style="color:var(--accent-text)">${tasks.length} task${tasks.length > 1 ? 's' : ''}</span>` : ''}
          </div>`;
        }).join('')}
      </div>`;
  };

  const renderWeek = () => {
    const days = weekDays(state.cursor, store.setting('weekStart') ?? 1);
    const start = days[0];
    const end = days[6];
    return `${renderHeader(`${fmtDate(start, 'MMM D')} – ${fmtDate(end, 'MMM D, YYYY')}`)}
      <div class="cal-week-grid">
        ${days.map((day) => {
          const key = toISODate(day);
          const dayEvents = eventsOn(key);
          const tasks = tasksOn(key);
          return `<div class="cal-week-col ${key === todayISO() ? 'is-today' : ''}" data-day="${key}">
            <h4>${WEEKDAYS[day.getDay()]} ${day.getDate()}</h4>
            ${dayEvents.map((event) => `<div class="cal-event" style="border-color:${colorFor(event)};background:color-mix(in srgb, ${colorFor(event)} 13%, transparent)" data-event="${event.id}">${event.time ? `<strong>${escapeHtml(event.time)}</strong> ` : ''}${escapeHtml(event.title)}</div>`).join('')}
            ${tasks.map((task) => `<div class="cal-event" style="border-color:var(--accent);background:var(--accent-soft)" title="Task">${icon('todos', 10)} ${escapeHtml(truncate(task.title, 26))}</div>`).join('')}
            ${!dayEvents.length && !tasks.length ? '<p class="tiny subtle text-center" style="padding:8px 0">—</p>' : ''}
          </div>`;
        }).join('')}
      </div>`;
  };

  const renderDay = () => {
    const key = state.selected;
    const dayEvents = eventsOn(key);
    const tasks = tasksOn(key);
    const actions = actionsOn(key);
    const note = noteFor(key);
    return `${renderHeader(fmtDate(key, 'dddd, MMMM D, YYYY'))}
      <div style="padding:18px">
        <div class="day-agenda">
          ${dayEvents.length ? dayEvents.map((event) => `
            <div class="agenda-item" data-event="${event.id}" style="cursor:pointer">
              <span class="agenda-dot" style="background:${colorFor(event)}"></span>
              <span class="agenda-time">${event.time ? escapeHtml(event.time) : 'All day'}</span>
              <div style="flex:1;min-width:0">
                <strong>${escapeHtml(event.title)}</strong>
                <p>${escapeHtml(event.category || 'event')}${event.recurrence && event.recurrence !== 'none' ? ` · repeats ${event.recurrence}` : ''}${event.notes ? ` · ${escapeHtml(truncate(event.notes, 90))}` : ''}</p>
              </div>
            </div>`).join('') : '<p class="muted small">No events scheduled.</p>'}
          ${tasks.map((task) => `
            <div class="agenda-item" style="cursor:pointer" data-task="${task.id}">
              <span class="agenda-dot" style="background:var(--accent)"></span>
              <span class="agenda-time">Task</span>
              <div style="flex:1"><strong style="${task.completed ? 'text-decoration:line-through;opacity:.6' : ''}">${escapeHtml(task.title)}</strong><p>${escapeHtml(task.priority || 'medium')} priority${task.completed ? ' · completed' : ''}</p></div>
            </div>`).join('')}
          ${actions.map((action) => `
            <div class="agenda-item" style="cursor:pointer" data-action-id="${action.id}">
              <span class="agenda-dot" style="background:var(--warning)"></span>
              <span class="agenda-time">Action</span>
              <div style="flex:1"><strong>${escapeHtml(action.title)}</strong><p>${escapeHtml(action.priority)} priority · ${escapeHtml(action.status.replace('_', ' '))}</p></div>
            </div>`).join('')}
          ${!dayEvents.length && !tasks.length && !actions.length ? emptyState({ iconName: 'calendar', title: 'Nothing planned', text: 'Add an event or write a note for this date.', action: '<button class="btn btn-sm btn-soft" data-action="new-event">Add event</button>' }) : ''}
        </div>
        ${note ? `<div class="detail-section"><h3>Date note</h3><p class="small" style="white-space:pre-wrap">${escapeHtml(note.text || '')}</p></div>` : ''}
      </div>`;
  };

  const renderMain = () => {
    if (state.view === 'week') mainEl.innerHTML = renderWeek();
    else if (state.view === 'day') mainEl.innerHTML = renderDay();
    else mainEl.innerHTML = renderMonth();
  };

  const renderSide = () => {
    const key = state.selected;
    const note = noteFor(key);
    const dayEvents = eventsOn(key);
    const tasks = tasksOn(key);
    sideEl.innerHTML = `
      <div class="card">
        <div class="card-head">
          <h3>${escapeHtml(fmtDate(key, 'ddd, MMM D'))}</h3>
          <button class="btn btn-sm btn-soft" data-action="new-event">${icon('plus', 13)} Event</button>
        </div>
        <div class="card-body stack-sm">
          ${dayEvents.length ? dayEvents.map((event) => `<div class="row" style="gap:7px;font-size:12px;cursor:pointer" data-event="${event.id}">
            <span class="agenda-dot" style="background:${colorFor(event)};height:16px"></span>
            <span class="truncate" style="flex:1">${escapeHtml(event.title)}</span>
            <span class="tiny subtle">${escapeHtml(event.time || 'all day')}</span>
          </div>`).join('') : '<p class="tiny subtle">No events on this date.</p>'}
          ${tasks.length ? `<div class="divider" style="margin:8px 0"></div><p class="tiny subtle">${tasks.length} task${tasks.length > 1 ? 's' : ''} due</p>` : ''}
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>Date note</h3><span class="tiny subtle" id="date-note-state">${note ? 'Saved' : 'Empty'}</span></div>
        <div class="card-body">
          <textarea class="textarea day-notes-area" id="day-note" placeholder="Write a note for ${escapeHtml(fmtDate(key))}…">${escapeHtml(note?.text || '')}</textarea>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>Upcoming</h3><a class="tiny" href="#/calendar">All →</a></div>
        <div>${upcomingEvents().length ? upcomingEvents().map(({ event, date }) => `
          <div class="list-item" data-event="${event.id}" style="cursor:pointer">
            <span class="list-item-icon" style="color:${colorFor(event)};background:color-mix(in srgb, ${colorFor(event)} 13%, transparent)">${icon('calendar', 15)}</span>
            <span class="list-item-main"><span class="list-item-title">${escapeHtml(event.title)}</span>
            <span class="list-item-sub">${escapeHtml(fmtDate(date, 'MMM D'))}${event.time ? ` · ${escapeHtml(event.time)}` : ''}</span></span>
          </div>`).join('') : '<p class="empty tiny" style="padding:18px">No upcoming events.</p>'}</div>
      </div>`;
  };

  const renderAll = () => {
    renderMain();
    renderSide();
  };
  renderAll();

  const saveNote = (() => {
    let timer;
    return (text) => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const existing = noteFor(state.selected);
        if (existing) await store.save('events', { ...existing, text, updatedAt: new Date().toISOString() });
        else if (text.trim()) await store.save('events', { id: uid(), kind: 'note', date: state.selected, text, createdAt: new Date().toISOString() });
        const stateEl = root.querySelector('#date-note-state');
        if (stateEl) stateEl.textContent = text.trim() ? 'Saved' : 'Empty';
      }, 600);
    };
  })();

  /* -------------------------------- events -------------------------------- */

  const onClick = async (event) => {
    if (event.target.closest('[data-action="new-event"]')) { openEventEditor(null, state.selected, renderAll); return; }
    const nav = event.target.closest('[data-nav]');
    if (nav) {
      if (nav.dataset.nav === 'prev') {
        if (state.view === 'month') state.cursor = addMonths(state.cursor, -1);
        else if (state.view === 'week') state.cursor = addDays(state.cursor, -7);
        else { state.cursor = addDays(state.cursor, -1); state.selected = toISODate(state.cursor); }
      } else if (nav.dataset.nav === 'next') {
        if (state.view === 'month') state.cursor = addMonths(state.cursor, 1);
        else if (state.view === 'week') state.cursor = addDays(state.cursor, 7);
        else { state.cursor = addDays(state.cursor, 1); state.selected = toISODate(state.cursor); }
      } else {
        state.cursor = new Date();
        state.selected = todayISO();
      }
      renderAll();
      return;
    }
    const viewBtn = event.target.closest('[data-cal-view]');
    if (viewBtn) {
      state.view = viewBtn.dataset.calView;
      renderAll();
      return;
    }
    const eventEl = event.target.closest('[data-event]');
    if (eventEl) {
      const ev = store.get('events', eventEl.dataset.event);
      if (ev) openEventEditor(ev, ev.date, renderAll);
      return;
    }
    const taskEl = event.target.closest('[data-task]');
    if (taskEl) { window.location.hash = '#/todos?q=' + encodeURIComponent(store.get('todos', taskEl.dataset.task)?.title || ''); return; }
    const actionEl = event.target.closest('[data-action-id]');
    if (actionEl) { window.location.hash = '#/actions?q=' + encodeURIComponent(store.get('actions', actionEl.dataset.actionId)?.title || ''); return; }
    const day = event.target.closest('[data-day]');
    if (day) {
      state.selected = day.dataset.day;
      state.cursor = parseDate(day.dataset.day) || state.cursor;
      if (state.view === 'month') { renderMain(); }
      renderSide();
      if (state.view === 'day') renderMain();
    }
  };

  const onInput = (event) => {
    if (event.target.id === 'day-note') saveNote(event.target.value);
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);

  const unsubscribe = store.on('change', (payload) => {
    if (payload.store === 'events' || payload.store === 'todos' || payload.store === 'actions') {
      renderMain();
      const active = document.activeElement;
      if (active?.id !== 'day-note') renderSide();
    }
  });

  return () => {
    unsubscribe();
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
  };
}

/* -------------------------------------------------------------------------- */
/* Event editor                                                                */
/* -------------------------------------------------------------------------- */

function openEventEditor(existing = null, presetDate = null, onChange = null) {
  const isNew = !existing;
  const ev = existing || {
    title: '', date: presetDate || state.selected, time: '', endTime: '', category: 'meeting',
    color: CATEGORIES[0].color, notes: '', recurrence: 'none', reminder: '',
  };
  const handle = openModal({
    title: isNew ? 'New event' : 'Edit event',
    subtitle: isNew ? 'Add an appointment, birthday or reminder.' : `Created ${fmtDate(ev.createdAt)}`,
    size: 'lg',
    body: `<form id="event-form" autocomplete="off">
      <div class="form-grid">
        <div class="field span-2"><label for="ef-title">Title *</label>
          <input class="input" id="ef-title" name="title" required maxlength="160" value="${escapeHtml(ev.title)}" placeholder="e.g. Team stand-up" /></div>
        <div class="field"><label for="ef-date">Date</label>
          <input class="input" type="date" id="ef-date" name="date" required value="${escapeHtml(ev.date || presetDate || todayISO())}" /></div>
        <div class="field"><label for="ef-category">Category</label>
          <select class="select" id="ef-category" name="category">${selectOptions(CATEGORIES, ev.category)}</select></div>
        <div class="field"><label for="ef-time">Start time</label>
          <input class="input" type="time" id="ef-time" name="time" value="${escapeHtml(ev.time || '')}" /></div>
        <div class="field"><label for="ef-end">End time</label>
          <input class="input" type="time" id="ef-end" name="endTime" value="${escapeHtml(ev.endTime || '')}" /></div>
        <div class="field"><label for="ef-recurrence">Repeat</label>
          <select class="select" id="ef-recurrence" name="recurrence">${selectOptions(RECURRENCE, ev.recurrence || 'none')}</select></div>
        <div class="field"><label for="ef-color">Colour</label>
          <input class="input" type="color" id="ef-color" name="color" value="${ev.color || CATEGORIES[0].color}" style="width:100%;min-height:38px" /></div>
        <div class="field span-2"><label for="ef-notes">Notes</label>
          <textarea class="textarea" id="ef-notes" name="notes" rows="3" placeholder="Agenda, location, details…">${escapeHtml(ev.notes || '')}</textarea></div>
        <div class="field span-2"><label for="ef-reminder">Reminder</label>
          <input class="input" type="datetime-local" id="ef-reminder" name="reminder" value="${escapeHtml(ev.reminder || '')}" />
          <span class="hint">Reminders are shown in Taskio's notification centre while the app is open.</span></div>
      </div>
    </form>`,
    footer: `${!isNew ? `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button>` : ''}
      <button class="btn" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${isNew ? 'Create event' : 'Save changes'}</button>`,
  });

  const form = handle.modal.querySelector('#event-form');
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this event?', message: 'The event will be permanently removed from your calendar.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    await store.remove('events', ev.id);
    toast('Event deleted.', { type: 'success' });
    handle.close();
    onChange?.();
  });

  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    try {
      const record = {
        ...ev,
        kind: 'event',
        title: values.title.trim(),
        date: values.date,
        time: values.time,
        endTime: values.endTime,
        category: values.category,
        color: values.color,
        notes: values.notes.trim(),
        recurrence: values.recurrence,
        reminder: values.reminder || '',
      };
      await store.save('events', record);
      await store.logActivity('calendar', isNew ? 'created' : 'updated', `${isNew ? 'Added' : 'Updated'} “${record.title}”`);
      state.selected = record.date;
      state.cursor = parseDate(record.date) || state.cursor;
      toast(isNew ? 'Event created.' : 'Event updated.', { type: 'success' });
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error);
    }
  });
}
