/* ==========================================================================
   Taskio — core/ui.js
   Shared UI primitives: toasts, modal stack, confirm/prompt dialogs, menus,
   empty states and small rendering helpers.
   ========================================================================== */

import { $, el, escapeHtml } from './utils.js';
import { icon } from './icons.js';

/* -------------------------------------------------------------------------- */
/* Toasts                                                                      */
/* -------------------------------------------------------------------------- */

const TOAST_ICONS = { success: 'check-circle', error: 'alert', warning: 'alert', info: 'info' };

export function toast(message, { title = '', type = 'success', duration = 3800, action = null } = {}) {
  const root = $('#toast-root');
  if (!root) return;
  const node = el('div', { class: `toast toast-${type}`, role: 'status' });
  node.innerHTML = `
    <span class="toast-icon">${icon(TOAST_ICONS[type] || 'info', 18)}</span>
    <div class="toast-content">
      ${title ? `<strong>${escapeHtml(title)}</strong>` : ''}
      <p>${escapeHtml(message)}</p>
      ${action ? `<button class="btn btn-sm btn-soft" style="margin-top:7px" data-toast-action>${escapeHtml(action.label)}</button>` : ''}
    </div>
    <button class="icon-btn sm toast-close" aria-label="Dismiss notification">${icon('x', 14)}</button>`;
  const remove = () => {
    node.classList.add('is-leaving');
    setTimeout(() => node.remove(), 220);
  };
  node.querySelector('.toast-close').addEventListener('click', remove);
  if (action) {
    node.querySelector('[data-toast-action]').addEventListener('click', () => {
      try { action.onClick?.(); } finally { remove(); }
    });
  }
  root.append(node);
  if (duration > 0) setTimeout(remove, duration);
  return remove;
}

export const toastError = (error, fallback = 'Something went wrong.') => {
  const message = error?.message || String(error) || fallback;
  console.error(error);
  toast(message, { type: 'error', title: 'Error' });
};

/* -------------------------------------------------------------------------- */
/* Modal stack                                                                 */
/* -------------------------------------------------------------------------- */

const modalStack = [];

/**
 * Open a modal. Returns a handle with { close, root }.
 * body/footer may be an HTML string or a DOM node.
 */
export function openModal({
  title = '',
  subtitle = '',
  body = '',
  footer = '',
  size = '',
  className = '',
  onMount = null,
  onClose = null,
  closeOnBackdrop = true,
  showClose = true,
  iconName = '',
} = {}) {
  const root = $('#modal-root');
  const backdrop = el('div', { class: 'modal-backdrop' });
  const modal = el('div', {
    class: `modal ${size === 'lg' ? 'modal-lg' : size === 'xl' ? 'modal-xl' : size === 'sm' ? 'modal-sm' : ''} ${className}`.trim(),
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title || 'Dialog',
  });

  const head = el('div', { class: 'modal-head' });
  head.innerHTML = `
    ${iconName ? `<span class="stat-icon" style="width:38px;height:38px">${icon(iconName, 18)}</span>` : ''}
    <div class="modal-head-text">
      <h2>${escapeHtml(title)}</h2>
      ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
    </div>
    ${showClose ? `<button class="icon-btn modal-close" aria-label="Close dialog">${icon('x', 18)}</button>` : ''}`;
  modal.append(head);

  const bodyEl = el('div', { class: 'modal-body' });
  if (body instanceof Node) bodyEl.append(body);
  else bodyEl.innerHTML = body;
  modal.append(bodyEl);

  let footEl = null;
  if (footer) {
    footEl = el('div', { class: 'modal-foot' });
    if (footer instanceof Node) footEl.append(footer);
    else footEl.innerHTML = footer;
    modal.append(footEl);
  }

  backdrop.append(modal);
  root.append(backdrop);

  const previouslyFocused = document.activeElement;
  const entry = { backdrop, modal, onClose };
  modalStack.push(entry);
  document.body.style.overflow = 'hidden';

  const close = () => {
    const index = modalStack.indexOf(entry);
    if (index === -1) return;
    modalStack.splice(index, 1);
    backdrop.remove();
    if (!modalStack.length) document.body.style.overflow = '';
    try { onClose?.(); } catch (err) { console.error(err); }
    if (previouslyFocused?.focus) previouslyFocused.focus({ preventScroll: true });
  };

  const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const trapFocus = (event) => {
    if (event.key !== 'Tab') return;
    const items = Array.from(modal.querySelectorAll(focusableSelector)).filter((node) => node.getClientRects().length);
    if (!items.length) { event.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  modal.addEventListener('keydown', trapFocus);

  head.querySelector('.modal-close')?.addEventListener('click', close);
  if (closeOnBackdrop) {
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) close();
    });
  }

  requestAnimationFrame(() => {
    const focusable = modal.querySelector('input:not([type=hidden]), select, textarea')
      || modal.querySelector('.modal-foot .btn-primary')
      || modal.querySelector('button');
    focusable?.focus({ preventScroll: true });
  });

  const handle = { close, modal, body: bodyEl, footer: footEl };
  if (onMount) {
    try { onMount(handle); } catch (err) { console.error(err); }
  }
  return handle;
}

export function closeTopModal() {
  const top = modalStack[modalStack.length - 1];
  if (!top) return false;
  top.backdrop.querySelector('.modal-close')?.click();
  return true;
}

export function closeAllModals() {
  while (modalStack.length) {
    const top = modalStack[modalStack.length - 1];
    top.backdrop.remove();
    modalStack.pop();
  }
  document.body.style.overflow = '';
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && modalStack.length) {
    event.preventDefault();
    const top = modalStack[modalStack.length - 1];
    const closeBtn = top.backdrop.querySelector('.modal-close');
    if (closeBtn) closeBtn.click();
    else { top.backdrop.remove(); modalStack.pop(); document.body.style.overflow = ''; }
  }
});

/* -------------------------------------------------------------------------- */
/* Confirm & prompt                                                            */
/* -------------------------------------------------------------------------- */

export function confirmDialog({
  title = 'Are you sure?',
  message = 'This action cannot be undone.',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  danger = false,
  iconName = 'alert',
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const handle = openModal({
      title,
      subtitle: '',
      size: 'sm',
      iconName,
      body: `<p class="muted" style="font-size:13px;line-height:1.65">${message}</p>`,
      footer: `
        <button class="btn" data-cancel>${escapeHtml(cancelText)}</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm>${escapeHtml(confirmText)}</button>`,
      onClose: () => { if (!settled) resolve(false); },
    });
    const finish = (value) => { settled = true; resolve(value); handle.close(); };
    handle.footer.querySelector('[data-cancel]').addEventListener('click', () => finish(false));
    handle.footer.querySelector('[data-confirm]').addEventListener('click', () => finish(true));
  });
}

export function promptDialog({
  title = 'Enter a value',
  label = 'Value',
  value = '',
  placeholder = '',
  type = 'text',
  confirmText = 'Save',
  hint = '',
  validate = null,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const handle = openModal({
      title,
      size: 'sm',
      body: `
        <form data-prompt-form>
          <div class="field">
            <label for="prompt-input">${escapeHtml(label)}</label>
            <input id="prompt-input" class="input" type="${type}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" />
            ${hint ? `<span class="hint">${escapeHtml(hint)}</span>` : ''}
            <span class="error-text" data-error hidden></span>
          </div>
        </form>`,
      footer: `
        <button class="btn" data-cancel>Cancel</button>
        <button class="btn btn-primary" data-confirm>${escapeHtml(confirmText)}</button>`,
      onClose: () => { if (!settled) resolve(null); },
      onMount: ({ modal }) => {
        const input = modal.querySelector('#prompt-input');
        input.focus();
        input.select();
      },
    });
    const input = handle.modal.querySelector('#prompt-input');
    const error = handle.modal.querySelector('[data-error]');
    const finish = (val) => { settled = true; resolve(val); handle.close(); };
    const submit = () => {
      const val = input.value.trim();
      const problem = validate?.(val);
      if (problem) { error.textContent = problem; error.hidden = false; input.focus(); return; }
      finish(val);
    };
    handle.footer.querySelector('[data-cancel]').addEventListener('click', () => finish(null));
    handle.footer.querySelector('[data-confirm]').addEventListener('click', submit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); submit(); }
    });
  });
}

/* -------------------------------------------------------------------------- */
/* Dropdowns                                                                   */
/* -------------------------------------------------------------------------- */

function closeAllDropdowns(except = null) {
  document.querySelectorAll('.dropdown.is-open').forEach((dropdown) => {
    if (dropdown === except) return;
    dropdown.classList.remove('is-open');
    dropdown.querySelector('[data-dropdown-trigger]')?.setAttribute('aria-expanded', 'false');
  });
}

export function initDropdowns() {
  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-dropdown-trigger]');
    if (trigger) {
      const dropdown = trigger.closest('.dropdown');
      const willOpen = !dropdown.classList.contains('is-open');
      closeAllDropdowns(dropdown);
      dropdown.classList.toggle('is-open', willOpen);
      trigger.setAttribute('aria-expanded', String(willOpen));
      if (willOpen) {
        const first = dropdown.querySelector('.menu-item, button, a');
        // Do not steal focus on pointer interaction; keyboard users get it on Enter.
        if (event.detail === 0) first?.focus();
      }
      return;
    }
    if (event.target.closest('.menu')) {
      const item = event.target.closest('.menu-item');
      if (item && !item.hasAttribute('data-keep-open')) closeAllDropdowns();
      return;
    }
    closeAllDropdowns();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAllDropdowns();
  });
}

/* -------------------------------------------------------------------------- */
/* Loading / empty                                                             */
/* -------------------------------------------------------------------------- */

export function loadingState(text = 'Loading…') {
  return `<div class="loading-state"><span class="spinner"></span>${escapeHtml(text)}</div>`;
}

export function emptyState({ iconName = 'sparkles', title = 'Nothing here yet', text = '', action = '' } = {}) {
  return `<div class="empty">
    <span class="empty-icon">${icon(iconName, 23)}</span>
    <h3>${escapeHtml(title)}</h3>
    ${text ? `<p>${escapeHtml(text)}</p>` : ''}
    ${action}
  </div>`;
}

export function setButtonLoading(button, loading, label = 'Working…') {
  if (!button) return;
  if (loading) {
    button.dataset.original = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spinner" style="width:14px;height:14px;border-width:2px"></span>${escapeHtml(label)}`;
  } else {
    button.disabled = false;
    if (button.dataset.original) {
      button.innerHTML = button.dataset.original;
      delete button.dataset.original;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Form helpers                                                                */
/* -------------------------------------------------------------------------- */

export function formValues(form) {
  const data = {};
  new FormData(form).forEach((value, key) => {
    if (data[key] !== undefined) {
      if (!Array.isArray(data[key])) data[key] = [data[key]];
      data[key].push(value);
    } else {
      data[key] = value;
    }
  });
  form.querySelectorAll('input[type="checkbox"][name]').forEach((input) => {
    if (!(input.name in data)) data[input.name] = input.checked;
    else if (Array.isArray(data[input.name])) data[input.name] = input.checked;
  });
  return data;
}

export function validateRequired(form) {
  let valid = true;
  form.querySelectorAll('[required]').forEach((input) => {
    const empty = !String(input.value || '').trim();
    input.classList.toggle('input-error', empty);
    if (empty) {
      valid = false;
      input.style.borderColor = 'var(--danger)';
    } else {
      input.style.borderColor = '';
    }
  });
  if (!valid) toast('Please fill in the required fields.', { type: 'warning' });
  return valid;
}

export function field(label, control, { hint = '', className = '', id = '' } = {}) {
  return `<div class="field ${className}">
    ${label ? `<label ${id ? `for="${id}"` : ''}>${label}</label>` : ''}
    ${control}
    ${hint ? `<span class="hint">${hint}</span>` : ''}
  </div>`;
}

export const selectOptions = (items, selected, { placeholder = '' } = {}) => {
  const opts = items.map((item) => {
    const value = typeof item === 'string' ? item : item.value;
    const label = typeof item === 'string' ? item : item.label;
    return `<option value="${escapeHtml(value)}" ${String(value) === String(selected) ? 'selected' : ''}>${escapeHtml(label)}</option>`;
  });
  return `${placeholder ? `<option value="">${escapeHtml(placeholder)}</option>` : ''}${opts.join('')}`;
};

/* -------------------------------------------------------------------------- */
/* Badge helpers                                                               */
/* -------------------------------------------------------------------------- */

export const PRIORITY_META = {
  critical: { label: 'Critical', className: 'priority-critical' },
  high: { label: 'High', className: 'priority-high' },
  medium: { label: 'Medium', className: 'priority-medium' },
  low: { label: 'Low', className: 'priority-low' },
};

export function priorityBadge(priority) {
  const meta = PRIORITY_META[priority] || PRIORITY_META.medium;
  return `<span class="priority ${meta.className}">${meta.label}</span>`;
}

export const STATUS_META = {
  pending: { label: 'Pending', className: 'badge-neutral' },
  in_progress: { label: 'In Progress', className: 'badge-info' },
  completed: { label: 'Completed', className: 'badge-success' },
  on_hold: { label: 'On Hold', className: 'badge-warning' },
};

export function statusBadge(status) {
  const meta = STATUS_META[status] || STATUS_META.pending;
  return `<span class="badge ${meta.className}">${meta.label}</span>`;
}

/* -------------------------------------------------------------------------- */
/* Avatar                                                                      */
/* -------------------------------------------------------------------------- */

export function avatar(name, size = 32) {
  const parts = String(name || '?').trim().split(/\s+/);
  const text = (parts[0]?.[0] || '?') + (parts.length > 1 ? parts.at(-1)[0] : '');
  return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.max(9, size * 0.34)}px">${escapeHtml(text.toUpperCase())}</span>`;
}
