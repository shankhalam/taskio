/* ==========================================================================
   Taskio — core/utils.js
   Small dependency-free helpers shared across the whole application.
   ========================================================================== */

/* -------------------------------------------------------------------------- */
/* DOM                                                                         */
/* -------------------------------------------------------------------------- */

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Highlight a search term inside already-escaped text. */
export function highlight(text, query) {
  const safe = escapeHtml(text);
  if (!query) return safe;
  try {
    return safe.replace(new RegExp(`(${escapeRegExp(escapeHtml(query))})`, 'ig'), '<mark>$1</mark>');
  } catch {
    return safe;
  }
}

export function uid(prefix = '') {
  const rand = crypto.getRandomValues(new Uint32Array(2));
  return `${prefix}${Date.now().toString(36)}${rand[0].toString(36)}${rand[1].toString(36)}`.slice(0, 40);
}

export function debounce(fn, wait = 250) {
  let timer;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  debounced.cancel = () => clearTimeout(timer);
  debounced.flush = (...args) => { clearTimeout(timer); fn(...args); };
  return debounced;
}

export function throttle(fn, wait = 120) {
  let last = 0;
  let timer;
  return (...args) => {
    const now = Date.now();
    const remaining = wait - (now - last);
    if (remaining <= 0) {
      clearTimeout(timer);
      last = now;
      fn(...args);
    } else if (!timer) {
      timer = setTimeout(() => { timer = null; last = Date.now(); fn(...args); }, remaining);
    }
  };
}

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

/* -------------------------------------------------------------------------- */
/* Dates                                                                       */
/* -------------------------------------------------------------------------- */

export const DAY_MS = 86_400_000;
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function toISODate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const s = String(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export const todayISO = () => toISODate(new Date());

export function addDays(date, amount) {
  const d = new Date(parseDate(date) || new Date());
  d.setDate(d.getDate() + amount);
  return d;
}

export function addMonths(date, amount) {
  const d = new Date(parseDate(date) || new Date());
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + amount);
  const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, daysInMonth));
  return d;
}

export function startOfWeek(date, weekStart = 1) {
  const d = new Date(parseDate(date) || new Date());
  const diff = (d.getDay() - weekStart + 7) % 7;
  d.setDate(d.getDate() - diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function startOfMonth(date) {
  const d = new Date(parseDate(date) || new Date());
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

export function endOfMonth(date) {
  const d = new Date(parseDate(date) || new Date());
  return new Date(d.getFullYear(), d.getMonth() + 1, 0);
}

export const sameDay = (a, b) => toISODate(a) === toISODate(b);

export function dayDiff(a, b = todayISO()) {
  const da = parseDate(a);
  const db = parseDate(b);
  if (!da || !db) return 0;
  return Math.round((da - db) / DAY_MS);
}

export function monthMatrix(year, month, weekStart = 1) {
  const first = new Date(year, month, 1);
  const gridStart = startOfWeek(first, weekStart);
  return Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
}

export function weekDays(date, weekStart = 1) {
  const start = startOfWeek(date, weekStart);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export function isToday(value) {
  return sameDay(value, new Date());
}

export function isPast(value) {
  const d = parseDate(value);
  if (!d) return false;
  return toISODate(d) < todayISO();
}

/* Format configuration is injected by the settings store. */
let fmtConfig = {
  dateFormat: 'MMM D, YYYY',
  timeFormat: '12h',
  currency: 'USD',
  locale: 'en-US',
  weekStart: 1,
};

export function setFormatConfig(patch) {
  fmtConfig = { ...fmtConfig, ...patch };
}

export function getFormatConfig() {
  return { ...fmtConfig };
}

export function fmtDate(value, pattern) {
  const d = parseDate(value);
  if (!d) return '—';
  const p = pattern || fmtConfig.dateFormat;
  const day = d.getDate();
  const month = d.getMonth();
  const year = d.getFullYear();
  const pad = (n) => String(n).padStart(2, '0');
  const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  // Replace every token in a single pass so generated text (for example the
  // "D" in "Dec") is never mistaken for another format token.
  return p.replace(/dddd|ddd|YYYY|YY|MMMM|MMM|MM|M|DD|D/g, (token) => {
    switch (token) {
      case 'dddd': return WEEKDAYS_LONG[d.getDay()];
      case 'ddd': return WEEKDAYS_LONG[d.getDay()].slice(0, 3);
      case 'YYYY': return String(year);
      case 'YY': return String(year).slice(-2);
      case 'MMMM': return MONTHS[month];
      case 'MMM': return MONTHS[month].slice(0, 3);
      case 'MM': return pad(month + 1);
      case 'M': return String(month + 1);
      case 'DD': return pad(day);
      case 'D': return String(day);
      default: return token;
    }
  });
}

export function fmtTime(value, withSeconds = false) {
  const d = parseDate(value);
  if (!d) return '—';
  const h24 = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  if (fmtConfig.timeFormat === '24h') return `${String(h24).padStart(2, '0')}:${m}${withSeconds ? ':' + s : ''}`;
  const h = h24 % 12 || 12;
  return `${h}:${m}${withSeconds ? ':' + s : ''} ${h24 < 12 ? 'AM' : 'PM'}`;
}

export function fmtDateTime(value) {
  if (!value) return '—';
  return `${fmtDate(value)} · ${fmtTime(value)}`;
}

export function fmtRelative(value) {
  const d = parseDate(value);
  if (!d) return '—';
  const diff = Date.now() - d.getTime();
  const abs = Math.abs(diff);
  const future = diff < 0;
  const mins = Math.round(abs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return future ? `in ${mins} min` : `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return future ? `in ${hours} h` : `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return future ? `in ${days} d` : `${days} d ago`;
  return fmtDate(d);
}

export function dueLabel(value) {
  if (!value) return { text: 'No due date', overdue: false, tone: 'muted' };
  const diff = dayDiff(value);
  if (diff === 0) return { text: 'Today', overdue: false, tone: 'warning' };
  if (diff === 1) return { text: 'Tomorrow', overdue: false, tone: 'info' };
  if (diff === -1) return { text: 'Yesterday', overdue: true, tone: 'danger' };
  if (diff < 0) return { text: `${Math.abs(diff)} days overdue`, overdue: true, tone: 'danger' };
  if (diff <= 7) return { text: `In ${diff} days`, overdue: false, tone: 'muted' };
  return { text: fmtDate(value), overdue: false, tone: 'muted' };
}

/* -------------------------------------------------------------------------- */
/* Numbers & money                                                             */
/* -------------------------------------------------------------------------- */

export function fmtMoney(amount, currency = fmtConfig.currency) {
  const n = Number(amount) || 0;
  try {
    return new Intl.NumberFormat(fmtConfig.locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
}

export function fmtNumber(n, digits = 0) {
  return new Intl.NumberFormat(fmtConfig.locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number(n) || 0);
}

export function fmtCompact(n) {
  return new Intl.NumberFormat(fmtConfig.locale, { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n) || 0);
}

export function fmtBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = b / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[i]}`;
}

export const sum = (arr, fn = (x) => x) => arr.reduce((acc, item) => acc + (Number(fn(item)) || 0), 0);

export function groupBy(arr, fn) {
  return arr.reduce((acc, item) => {
    const key = fn(item);
    (acc[key] ||= []).push(item);
    return acc;
  }, {});
}

export function uniqueBy(arr, fn) {
  const seen = new Set();
  return arr.filter((item) => {
    const key = fn(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function sortBy(arr, fn, dir = 'asc') {
  const mul = dir === 'desc' ? -1 : 1;
  return [...arr].sort((a, b) => {
    const va = fn(a);
    const vb = fn(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'string') return va.localeCompare(vb) * mul;
    return (va - vb) * mul;
  });
}

/* -------------------------------------------------------------------------- */
/* Strings                                                                     */
/* -------------------------------------------------------------------------- */

export function initials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export function slugify(text) {
  return String(text).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function truncate(text, len = 80) {
  const s = String(text || '');
  return s.length > len ? `${s.slice(0, len - 1)}…` : s;
}

export function stripHtml(html) {
  const div = document.createElement('div');
  div.innerHTML = String(html || '');
  return div.textContent || '';
}

export function pluralize(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural || `${singular}s`}`;
}

export function hostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function normalizeUrl(url) {
  let value = String(url || '').trim();
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  try {
    return new URL(value).href;
  } catch {
    return '';
  }
}

export function colorFromString(text) {
  let hash = 0;
  for (let i = 0; i < String(text).length; i += 1) {
    hash = String(text).charCodeAt(i) + ((hash << 5) - hash);
  }
  const palette = ['#5b5bd6', '#0f9d9d', '#e14b76', '#d98a09', '#2b7fd4', '#8b5cf6', '#0f9d76', '#e0791a'];
  return palette[Math.abs(hash) % palette.length];
}

export function parseTags(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  return String(value || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 20);
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadText(text, filename, mime = 'text/plain') {
  downloadBlob(new Blob([text], { type: `${mime};charset=utf-8` }), filename);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

/* -------------------------------------------------------------------------- */
/* Local storage helpers                                                       */
/* -------------------------------------------------------------------------- */

const LS_PREFIX = 'taskio:';

export const local = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(LS_PREFIX + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(value)); } catch { /* quota */ }
  },
  remove(key) {
    try { localStorage.removeItem(LS_PREFIX + key); } catch { /* ignore */ }
  },
};

/* -------------------------------------------------------------------------- */
/* HTML sanitisation                                                           */
/* -------------------------------------------------------------------------- */

const ALLOWED_TAGS = new Set([
  'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'H1', 'H2', 'H3', 'H4',
  'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'A', 'IMG', 'TABLE', 'THEAD', 'TBODY',
  'TR', 'TH', 'TD', 'HR', 'DIV', 'SPAN', 'INPUT', 'FIGURE', 'FIGCAPTION', 'MARK', 'SUB', 'SUP',
]);
const ALLOWED_ATTRS = new Set(['href', 'src', 'alt', 'title', 'target', 'rel', 'colspan', 'rowspan', 'class', 'type', 'checked', 'disabled', 'style']);
const SAFE_URL = /^(https?:|mailto:|tel:|#|\/)/i;
const SAFE_IMG = /^(https?:|data:image\/)/i;

/** Allow-list based HTML sanitiser for rich-text notes. */
export function sanitizeHtml(dirty) {
  const template = document.createElement('template');
  template.innerHTML = String(dirty || '');
  const walk = (node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.COMMENT_NODE) { child.remove(); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.tagName;
      if (!ALLOWED_TAGS.has(tag)) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'FORM', 'VIDEO', 'AUDIO', 'SVG'].includes(tag)) {
          child.remove();
        } else {
          // Unwrap unknown but harmless elements.
          const frag = document.createDocumentFragment();
          while (child.firstChild) frag.append(child.firstChild);
          child.replaceWith(frag);
        }
        continue;
      }
      for (const attr of Array.from(child.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') { child.removeAttribute(attr.name); continue; }
        if (!ALLOWED_ATTRS.has(name)) { child.removeAttribute(attr.name); continue; }
        if ((name === 'href' || name === 'src') && !(name === 'src' ? SAFE_IMG : SAFE_URL).test(attr.value.trim())) {
          child.removeAttribute(attr.name);
        }
        if (name === 'style') {
          const safeStyle = attr.value
            .split(';')
            .filter((decl) => /^\s*(color|background-color|text-align|font-weight|font-style|text-decoration|margin-left|margin-right|margin-top|margin-bottom|padding-left|padding-right|line-height)\s*:/i.test(decl))
            .filter((decl) => !/url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:/i.test(decl))
            .join(';');
          if (safeStyle) child.setAttribute('style', safeStyle);
          else child.removeAttribute('style');
        }
      }
      if (tag === 'A') {
        child.setAttribute('rel', 'noopener noreferrer');
        if (child.getAttribute('target')) child.setAttribute('target', '_blank');
      }
      if (tag === 'INPUT') {
        child.setAttribute('type', 'checkbox');
        child.setAttribute('disabled', '');
      }
      walk(child);
    }
  };
  walk(template.content);
  return template.innerHTML;
}

/* -------------------------------------------------------------------------- */
/* Misc                                                                        */
/* -------------------------------------------------------------------------- */

export function safeJsonParse(text, fallback = null) {
  try { return JSON.parse(text); } catch { return fallback; }
}

export function csvEscape(value) {
  const s = String(value ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCSV(rows, columns) {
  const head = columns.map((c) => csvEscape(c.label)).join(',');
  const body = rows.map((row) => columns.map((c) => csvEscape(c.value(row))).join(',')).join('\n');
  return `${head}\n${body}`;
}

export function deburr(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function matchesQuery(text, query) {
  if (!query) return true;
  return deburr(text).includes(deburr(query));
}

export function createEmitter() {
  const listeners = new Map();
  return {
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
      return () => listeners.get(event)?.delete(handler);
    },
    emit(event, payload) {
      listeners.get(event)?.forEach((handler) => {
        try { handler(payload); } catch (err) { console.error(`[event:${event}]`, err); }
      });
      listeners.get('*')?.forEach((handler) => {
        try { handler({ event, payload }); } catch (err) { console.error(err); }
      });
    },
  };
}
