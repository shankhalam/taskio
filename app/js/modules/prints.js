/* ==========================================================================
   Taskio — modules/prints.js
   Utility Prints: a data-driven library of professional office templates.

   Every template is a plain object with:
     • metadata (id, name, category, icon, description)
     • editable fields (text, date, number, textarea, select)
     • optional repeating tables
     • a render(values) function returning the .paper markup

   The preview and the printed sheet use exactly the same markup, so what you
   see on screen is what the printer receives.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, fmtDate, fmtMoney, fmtRelative, todayISO, matchesQuery, uid,
  downloadBlob, truncate, pluralize, parseDate, monthMatrix, weekDays,
  WEEKDAYS, MONTHS,
} from '../core/utils.js';
import {
  openModal, confirmDialog, promptDialog, toast, toastError, emptyState,
  formValues, selectOptions,
} from '../core/ui.js';

/* -------------------------------------------------------------------------- */
/* Template building blocks                                                    */
/* -------------------------------------------------------------------------- */

const esc = (value) => escapeHtml(value == null ? '' : String(value));

const T = {
  text: (key, label, extra = {}) => ({ key, label, type: 'text', ...extra }),
  area: (key, label, extra = {}) => ({ key, label, type: 'textarea', rows: 4, ...extra }),
  date: (key, label, extra = {}) => ({ key, label, type: 'date', ...extra }),
  number: (key, label, extra = {}) => ({ key, label, type: 'number', step: '0.01', ...extra }),
  select: (key, label, options, extra = {}) => ({ key, label, type: 'select', options, ...extra }),
};

const CATEGORIES = [
  { id: 'finance', label: 'Finance', icon: 'receipt' },
  { id: 'business', label: 'Business', icon: 'briefcase' },
  { id: 'operations', label: 'Operations', icon: 'package' },
  { id: 'planning', label: 'Planning', icon: 'list' },
  { id: 'events', label: 'Events & Labels', icon: 'ticket' },
];

const BRAND = {
  company: 'Your Company',
  tagline: '123 Business Street · Your City · hello@example.com',
  footer: 'Generated with Taskio · All data stays on this device.',
  logo: '',
  showHeader: true,
  size: 'A4',
  orientation: 'portrait',
  docTitle: '',
  docNumber: '',
  docDate: todayISO(),
};

function header(doc) {
  if (doc.showHeader === false) return '';
  return `<div class="paper-head">
    ${doc.logo ? `<img class="paper-logo" src="${esc(doc.logo)}" alt="" />` : ''}
    <div class="paper-head-text">
      <div class="paper-company">${esc(doc.company || 'Your Company')}</div>
      ${doc.docTitle ? `<div class="paper-doc-title">${esc(doc.docTitle)}</div>` : ''}
      ${doc.tagline ? `<div class="paper-note">${esc(doc.tagline)}</div>` : ''}
    </div>
    <div class="paper-meta">
      ${doc.docNumber ? `<div>No. ${esc(doc.docNumber)}</div>` : ''}
      ${doc.docDate ? `<div>${esc(fmtDate(doc.docDate))}</div>` : ''}
    </div>
  </div>`;
}

function footer(doc) {
  return `<div class="paper-foot">
    <span>${esc(doc.footer || doc.company || '')}</span>
    <span>${esc(doc.docNumber || '')}</span>
  </div>`;
}

function shell(doc, body, { head = true, foot = true } = {}) {
  return `${head ? header(doc) : ''}${body}${foot ? footer(doc) : ''}`;
}

function table(columns, rows, { total = null, className = '' } = {}) {
  const head = columns.map((col) => `<th${col.num ? ' class="num"' : ''} style="${col.width ? `width:${col.width}` : ''}">${esc(col.label)}</th>`).join('');
  const body = rows.length
    ? rows.map((row) => `<tr>${columns.map((col) => {
        const value = col.render ? col.render(row) : row[col.key];
        return `<td${col.num ? ' class="num"' : ''}>${col.html ? value : esc(value)}</td>`;
      }).join('')}</tr>`).join('')
    : `<tr>${columns.map((col) => `<td${col.num ? ' class="num"' : ''}>&nbsp;</td>`).join('')}</tr>`;
  const foot = total
    ? `<tfoot><tr>${columns.map((col, index) => {
        if (index === 0) return `<td colspan="${columns.length - 1}" class="num"><strong>${esc(total.label)}</strong></td>`;
        if (index === columns.length - 1) return `<td class="num"><strong>${esc(total.value)}</strong></td>`;
        return '';
      }).join('')}</tr></tfoot>`
    : '';
  return `<table class="${className}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table>`;
}

function metaGrid(pairs, cols = 2) {
  return `<table style="border:0"><tbody><tr>${pairs.map(([label, value]) => `<td style="border:0;padding:2px 10px 2px 0;width:${100 / cols}%"><strong style="font-size:8pt;color:#555">${esc(label)}</strong><br>${esc(value || '—')}</td>`).join('')}</tr></tbody></table>`;
}

function lines(count = 4) {
  return Array.from({ length: count }, () => '<div style="border-bottom:1px solid #ccc;height:20px"></div>').join('');
}

function checkboxes(items) {
  return `<div style="display:flex;flex-wrap:wrap;gap:6px 18px;font-size:9pt">${items.map((item) => `<span>☐ ${esc(item)}</span>`).join('')}</div>`;
}

function signatures(labels) {
  return `<div class="sig-row">${labels.map((label) => `<div class="sig">${esc(label)}</div>`).join('')}</div>`;
}

function money(value) {
  return fmtMoney(Number(value) || 0);
}

function numeric(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function linesTotal(rows, qtyKey = 'qty', rateKey = 'rate') {
  return rows.reduce((acc, row) => acc + numeric(row[qtyKey]) * numeric(row[rateKey]), 0);
}

/* Printable calendar helpers ------------------------------------------------ */

const CAL_MONTH_OPTIONS = MONTHS.map((label, value) => ({ value: String(value), label }));
const CAL_WEEK_START_OPTIONS = [
  { value: '1', label: 'Monday' },
  { value: '0', label: 'Sunday' },
];

function calendarMonthFields() {
  return [
    T.select('month', 'Month', CAL_MONTH_OPTIONS, { default: () => new Date().getMonth() }),
    T.number('year', 'Year', { default: () => new Date().getFullYear(), step: '1' }),
    T.select('weekStart', 'Week starts on', CAL_WEEK_START_OPTIONS, { default: '1' }),
  ];
}

function calendarMonthContext(doc) {
  const now = new Date();
  const monthValue = Number(doc.month);
  const yearValue = Number(doc.year);
  const month = Number.isInteger(monthValue) && monthValue >= 0 && monthValue <= 11 ? monthValue : now.getMonth();
  const year = Number.isInteger(yearValue) && yearValue >= 1900 && yearValue <= 2200 ? yearValue : now.getFullYear();
  const weekStart = String(doc.weekStart) === '0' ? 0 : 1;
  return { month, year, weekStart, label: `${MONTHS[month]} ${year}` };
}

function calendarWeekStartOptions() {
  return T.select('weekStart', 'Week starts on', CAL_WEEK_START_OPTIONS, { default: '1' });
}

function calendarDowRow(weekStart, mini = false) {
  return Array.from({ length: 7 }, (_, index) => {
    const name = WEEKDAYS[(weekStart + index) % 7];
    return `<div class="cal-dow">${esc(mini ? name.slice(0, 1) : name)}</div>`;
  }).join('');
}

function calendarMonthGrid(year, month, weekStart, { mini = false } = {}) {
  const days = monthMatrix(year, month, weekStart);
  return `<div class="cal-grid${mini ? ' cal-mini' : ''}">
    ${calendarDowRow(weekStart, mini)}
    ${days.map((day) => {
      const outside = day.getMonth() !== month;
      const lines = mini ? '' : '<div class="cal-cell-lines"><span></span><span></span><span></span></div>';
      return `<div class="cal-cell${outside ? ' is-outside' : ''}"><span class="cal-daynum">${day.getDate()}</span>${lines}</div>`;
    }).join('')}
  </div>`;
}

function calendarDateBoxes(year, month) {
  const count = new Date(year, month + 1, 0).getDate();
  return `<div class="date-box-sheet">
    ${Array.from({ length: count }, (_, index) => {
      const day = index + 1;
      const date = new Date(year, month, day);
      return `<div class="date-box">
        <div class="date-box-head">
          <span class="date-box-date">${day} ${esc(MONTHS[month].slice(0, 3))}</span>
          <span class="date-box-dow">${esc(WEEKDAYS[date.getDay()])}</span>
        </div>
        ${Array.from({ length: 4 }, () => '<div class="date-box-line">&nbsp;</div>').join('')}
      </div>`;
    }).join('')}
  </div>`;
}

function calendarWeekGrid(doc) {
  const anchor = parseDate(doc.weekOf) || new Date();
  const weekStart = String(doc.weekStart) === '0' ? 0 : 1;
  const days = weekDays(anchor, weekStart);
  return {
    days,
    markup: `<div class="cal-week">
      ${days.map((day) => `<div class="cal-week-col">
        <div class="cal-week-head">
          <span class="cal-week-dow">${esc(WEEKDAYS[day.getDay()])}</span>
          <span class="cal-week-date">${day.getDate()} ${esc(MONTHS[day.getMonth()].slice(0, 3))}</span>
        </div>
        <div class="cal-week-lines">${Array.from({ length: 16 }, () => '<span></span>').join('')}</div>
      </div>`).join('')}
    </div>`,
  };
}

/* -------------------------------------------------------------------------- */
/* Shared field groups                                                         */
/* -------------------------------------------------------------------------- */

const CLIENT = [
  T.text('clientName', 'Client / customer'),
  T.area('clientAddress', 'Address', { rows: 2 }),
  T.text('clientEmail', 'Email'),
  T.text('clientPhone', 'Phone'),
];

const ITEMS = {
  key: 'items',
  label: 'Line items',
  columns: [
    { key: 'description', label: 'Description' },
    { key: 'qty', label: 'Qty', type: 'number', width: '13%' },
    { key: 'rate', label: 'Rate', type: 'number', width: '16%' },
    { key: 'amount', label: 'Amount', type: 'number', width: '18%', computed: true },
  ],
  defaults: [
    { description: 'Professional services', qty: 1, rate: 0 },
    { description: '', qty: 1, rate: 0 },
    { description: '', qty: 1, rate: 0 },
  ],
};

const EARNINGS = {
  key: 'earnings',
  label: 'Earnings',
  columns: [
    { key: 'description', label: 'Description' },
    { key: 'amount', label: 'Amount', type: 'number', width: '28%' },
  ],
  defaults: [
    { description: 'Basic salary', amount: 0 },
    { description: 'Allowances', amount: 0 },
  ],
};

const DEDUCTIONS = {
  key: 'deductions',
  label: 'Deductions',
  columns: [
    { key: 'description', label: 'Description' },
    { key: 'amount', label: 'Amount', type: 'number', width: '28%' },
  ],
  defaults: [
    { description: 'Tax', amount: 0 },
    { description: 'Insurance', amount: 0 },
  ],
};

/* -------------------------------------------------------------------------- */
/* Template definitions                                                        */
/* -------------------------------------------------------------------------- */

const TEMPLATES = [
  /* ------------------------------- Finance ------------------------------- */
  {
    id: 'invoice', name: 'Invoice', category: 'finance', icon: 'receipt',
    description: 'Bill a client with line items, tax, discount and payment terms.',
    fields: [
      ...CLIENT,
      T.text('project', 'Project / reference'),
      T.date('dueDate', 'Due date'),
      T.number('taxRate', 'Tax rate (%)', { default: 0 }),
      T.number('discount', 'Discount amount', { default: 0 }),
      T.area('notes', 'Notes / payment instructions', { rows: 3 }),
    ],
    tables: [ITEMS],
    render(doc) {
      const rows = doc.items || [];
      const subtotal = linesTotal(rows);
      const tax = subtotal * (numeric(doc.taxRate) / 100);
      const total = subtotal + tax - numeric(doc.discount);
      return shell(doc, `
        <div style="display:flex;gap:24px;margin-bottom:10px">
          <div style="flex:1"><h3>Billed to</h3>
            <div><strong>${esc(doc.clientName || 'Client name')}</strong></div>
            <div style="white-space:pre-line;font-size:9pt;color:#444">${esc(doc.clientAddress || '')}</div>
            ${doc.clientEmail ? `<div style="font-size:9pt">${esc(doc.clientEmail)}</div>` : ''}
            ${doc.clientPhone ? `<div style="font-size:9pt">${esc(doc.clientPhone)}</div>` : ''}
          </div>
          <div style="width:38%">
            ${metaGrid([['Project', doc.project], ['Due date', doc.dueDate ? fmtDate(doc.dueDate) : '—']])}
          </div>
        </div>
        ${table([
          { key: 'description', label: 'Description' },
          { key: 'qty', label: 'Qty', num: true, width: '12%' },
          { key: 'rate', label: 'Rate', num: true, width: '18%', render: (r) => money(r.rate) },
          { key: 'amount', label: 'Amount', num: true, width: '20%', render: (r) => money(numeric(r.qty) * numeric(r.rate)) },
        ], rows)}
        <table style="border:0;width:55%;margin-left:auto"><tbody>
          <tr><td style="border:0;text-align:right">Subtotal</td><td style="border:0;text-align:right;width:120px">${money(subtotal)}</td></tr>
          <tr><td style="border:0;text-align:right">Tax (${numeric(doc.taxRate)}%)</td><td style="border:0;text-align:right">${money(tax)}</td></tr>
          <tr><td style="border:0;text-align:right">Discount</td><td style="border:0;text-align:right">− ${money(doc.discount)}</td></tr>
          <tr><td style="border-top:2px solid #333;text-align:right"><strong>Total due</strong></td><td style="border-top:2px solid #333;text-align:right"><strong>${money(total)}</strong></td></tr>
        </tbody></table>
        ${doc.notes ? `<h3>Notes</h3><p class="paper-note" style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}
        <div class="sig-row" style="margin-top:22px"><div class="sig">Authorised signature</div><div class="sig">Date</div></div>`);
    },
  },
  {
    id: 'receipt', name: 'Payment Receipt', category: 'finance', icon: 'banknote',
    description: 'Acknowledge a payment with amount, method and reference.',
    fields: [
      T.text('receivedFrom', 'Received from'),
      T.number('amount', 'Amount received', { default: 0 }),
      T.select('paymentMethod', 'Payment method', ['Cash', 'Bank transfer', 'Card', 'Cheque', 'Other'], { default: 'Cash' }),
      T.text('reference', 'Reference / invoice number'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    render(doc) {
      return shell(doc, `
        <h3>Payment receipt</h3>
        <p style="font-size:10pt">Received with thanks from <strong>${esc(doc.receivedFrom || '—')}</strong> the sum of:</p>
        <div style="border:2px solid #1a1a1a;padding:14px;text-align:center;margin:14px 0">
          <div style="font-size:9pt;color:#555">AMOUNT RECEIVED</div>
          <div style="font-size:24pt;font-weight:700">${money(doc.amount)}</div>
        </div>
        ${metaGrid([['Payment method', doc.paymentMethod], ['Reference', doc.reference], ['Date', doc.docDate ? fmtDate(doc.docDate) : '—']])}
        ${doc.notes ? `<p class="paper-note" style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}
        ${signatures(['Received by', 'Authorised signature'])}`);
    },
  },
  {
    id: 'quotation', name: 'Quotation', category: 'finance', icon: 'file-text',
    description: 'Present a priced offer with validity and terms.',
    fields: [
      ...CLIENT,
      T.date('validUntil', 'Valid until'),
      T.number('taxRate', 'Tax rate (%)', { default: 0 }),
      T.area('notes', 'Terms & notes', { rows: 3 }),
    ],
    tables: [ITEMS],
    render(doc) {
      const rows = doc.items || [];
      const subtotal = linesTotal(rows);
      const tax = subtotal * (numeric(doc.taxRate) / 100);
      return shell(doc, `
        <div style="display:flex;justify-content:space-between;gap:20px">
          <div><h3>Prepared for</h3><strong>${esc(doc.clientName || 'Client name')}</strong>
            <div style="white-space:pre-line;font-size:9pt;color:#444">${esc(doc.clientAddress || '')}</div></div>
          <div style="text-align:right"><div style="font-size:9pt;color:#555">Valid until</div><strong>${esc(doc.validUntil ? fmtDate(doc.validUntil) : '—')}</strong></div>
        </div>
        ${table([
          { key: 'description', label: 'Description' },
          { key: 'qty', label: 'Qty', num: true, width: '12%' },
          { key: 'rate', label: 'Unit price', num: true, width: '18%', render: (r) => money(r.rate) },
          { key: 'amount', label: 'Total', num: true, width: '20%', render: (r) => money(numeric(r.qty) * numeric(r.rate)) },
        ], rows)}
        <table style="border:0;width:55%;margin-left:auto"><tbody>
          <tr><td style="border:0;text-align:right">Subtotal</td><td style="border:0;text-align:right">${money(subtotal)}</td></tr>
          <tr><td style="border:0;text-align:right">Tax (${numeric(doc.taxRate)}%)</td><td style="border:0;text-align:right">${money(tax)}</td></tr>
          <tr><td style="border-top:2px solid #333;text-align:right"><strong>Quoted total</strong></td><td style="border-top:2px solid #333;text-align:right"><strong>${money(subtotal + tax)}</strong></td></tr>
        </tbody></table>
        ${doc.notes ? `<h3>Terms</h3><p class="paper-note" style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}
        ${signatures(['Client acceptance', 'For ' + (doc.company || 'the company')])}`);
    },
  },
  {
    id: 'purchase-order', name: 'Purchase Order', category: 'finance', icon: 'file-text',
    description: 'Order goods or services from a supplier.',
    fields: [
      T.text('supplier', 'Supplier'),
      T.area('supplierAddress', 'Supplier address', { rows: 2 }),
      T.text('shipTo', 'Ship to'),
      T.date('requiredBy', 'Required by'),
      T.text('paymentTerms', 'Payment terms'),
      T.area('notes', 'Instructions', { rows: 2 }),
    ],
    tables: [ITEMS],
    render(doc) {
      const rows = doc.items || [];
      const total = linesTotal(rows);
      return shell(doc, `
        <div style="display:flex;gap:20px">
          <div style="flex:1"><h3>Supplier</h3><strong>${esc(doc.supplier || 'Supplier name')}</strong>
            <div style="white-space:pre-line;font-size:9pt;color:#444">${esc(doc.supplierAddress || '')}</div></div>
          <div style="flex:1"><h3>Deliver to</h3><div style="white-space:pre-line">${esc(doc.shipTo || doc.company || '')}</div></div>
        </div>
        ${metaGrid([['Required by', doc.requiredBy ? fmtDate(doc.requiredBy) : '—'], ['Payment terms', doc.paymentTerms || '—']])}
        ${table([
          { key: 'description', label: 'Item / service' },
          { key: 'qty', label: 'Qty', num: true, width: '12%' },
          { key: 'rate', label: 'Unit price', num: true, width: '18%', render: (r) => money(r.rate) },
          { key: 'amount', label: 'Amount', num: true, width: '20%', render: (r) => money(numeric(r.qty) * numeric(r.rate)) },
        ], rows, { total: { label: 'Order total', value: money(total) } })}
        ${doc.notes ? `<h3>Instructions</h3><p class="paper-note" style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}
        ${signatures(['Authorised by', 'Supplier confirmation'])}`);
    },
  },
  {
    id: 'expense-report', name: 'Expense Report', category: 'finance', icon: 'calculator',
    description: 'Claim business expenses with categories and approvals.',
    fields: [
      T.text('employee', 'Employee'),
      T.text('department', 'Department'),
      T.text('period', 'Period'),
      T.text('purpose', 'Business purpose'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'expenses', label: 'Expenses',
      columns: [
        { key: 'date', label: 'Date', type: 'date', width: '16%' },
        { key: 'description', label: 'Description' },
        { key: 'category', label: 'Category', width: '18%' },
        { key: 'amount', label: 'Amount', type: 'number', width: '16%' },
      ],
      defaults: [{ date: todayISO(), description: '', category: 'Travel', amount: 0 }, { date: todayISO(), description: '', category: 'Meals', amount: 0 }],
    }],
    render(doc) {
      const rows = doc.expenses || [];
      const total = rows.reduce((acc, row) => acc + numeric(row.amount), 0);
      return shell(doc, `
        ${metaGrid([['Employee', doc.employee], ['Department', doc.department], ['Period', doc.period], ['Purpose', doc.purpose]])}
        ${table([
          { key: 'date', label: 'Date', width: '16%', render: (r) => (r.date ? fmtDate(r.date) : '') },
          { key: 'description', label: 'Description' },
          { key: 'category', label: 'Category', width: '18%' },
          { key: 'amount', label: 'Amount', num: true, width: '16%', render: (r) => money(r.amount) },
        ], rows, { total: { label: 'Total claim', value: money(total) } })}
        ${doc.notes ? `<h3>Notes</h3><p class="paper-note" style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}
        ${signatures(['Employee signature', 'Manager approval', 'Finance approval'])}`);
    },
  },
  {
    id: 'payslip', name: 'Payslip', category: 'finance', icon: 'banknote',
    description: 'Itemise earnings and deductions for a pay period.',
    fields: [
      T.text('employee', 'Employee name'),
      T.text('employeeId', 'Employee ID'),
      T.text('department', 'Department'),
      T.text('payPeriod', 'Pay period'),
      T.date('payDate', 'Payment date'),
      T.text('bankAccount', 'Bank account (masked)'),
    ],
    tables: [EARNINGS, DEDUCTIONS],
    render(doc) {
      const earnings = doc.earnings || [];
      const deductions = doc.deductions || [];
      const gross = earnings.reduce((acc, row) => acc + numeric(row.amount), 0);
      const withheld = deductions.reduce((acc, row) => acc + numeric(row.amount), 0);
      return shell(doc, `
        ${metaGrid([['Employee', doc.employee], ['Employee ID', doc.employeeId], ['Department', doc.department], ['Pay period', doc.payPeriod], ['Payment date', doc.payDate ? fmtDate(doc.payDate) : '—'], ['Bank account', doc.bankAccount]])}
        <div style="display:flex;gap:18px;margin-top:8px">
          <div style="flex:1"><h3>Earnings</h3>${table([
            { key: 'description', label: 'Description' },
            { key: 'amount', label: 'Amount', num: true, width: '35%', render: (r) => money(r.amount) },
          ], earnings, { total: { label: 'Gross pay', value: money(gross) } })}</div>
          <div style="flex:1"><h3>Deductions</h3>${table([
            { key: 'description', label: 'Description' },
            { key: 'amount', label: 'Amount', num: true, width: '35%', render: (r) => money(r.amount) },
          ], deductions, { total: { label: 'Total deductions', value: money(withheld) } })}</div>
        </div>
        <div style="border:2px solid #1a1a1a;padding:10px 14px;margin-top:12px;display:flex;justify-content:space-between;align-items:center">
          <strong style="font-size:12pt">Net pay</strong><strong style="font-size:16pt">${money(gross - withheld)}</strong>
        </div>
        <p class="paper-note">This payslip is computer generated. Please retain it for your records.</p>`);
    },
  },

  /* ------------------------------- Business ------------------------------ */
  {
    id: 'letterhead', name: 'Letterhead', category: 'business', icon: 'file-text',
    description: 'Clean business letter with recipient block and signature.',
    fields: [
      T.text('recipientName', 'Recipient name'),
      T.area('recipientAddress', 'Recipient address', { rows: 2 }),
      T.text('subject', 'Subject'),
      T.area('body', 'Letter body', { rows: 12, default: 'Write your letter here. Replace this placeholder text with your message.' }),
      T.text('closing', 'Closing', { default: 'Sincerely,' }),
      T.text('senderName', 'Your name'),
      T.text('senderTitle', 'Your title'),
    ],
    render(doc) {
      return shell(doc, `
        <p style="font-size:9pt;color:#555">${esc(doc.docDate ? fmtDate(doc.docDate) : '')}</p>
        <p><strong>${esc(doc.recipientName || 'Recipient name')}</strong><br><span style="white-space:pre-line;font-size:9pt">${esc(doc.recipientAddress || '')}</span></p>
        ${doc.subject ? `<p><strong>Re: ${esc(doc.subject)}</strong></p>` : ''}
        <p>Dear ${esc(doc.recipientName || 'Sir or Madam')},</p>
        <p style="white-space:pre-line;min-height:180px">${esc(doc.body || '')}</p>
        <p>${esc(doc.closing || 'Sincerely,')}</p>
        <div style="margin-top:34px"><strong>${esc(doc.senderName || '')}</strong><div style="font-size:8.5pt;color:#555">${esc(doc.senderTitle || '')}</div></div>`);
    },
  },
  {
    id: 'memo', name: 'Memo', category: 'business', icon: 'message-square',
    description: 'Internal memorandum with To, From, CC and subject.',
    fields: [
      T.text('to', 'To'),
      T.text('from', 'From'),
      T.text('cc', 'CC'),
      T.text('subject', 'Subject'),
      T.area('body', 'Message', { rows: 12, default: 'Write the internal memo here.' }),
    ],
    render(doc) {
      return shell(doc, `
        <div style="text-align:center;font-size:16pt;font-weight:700;letter-spacing:.12em;margin:4px 0 12px">MEMORANDUM</div>
        <table style="border:0"><tbody>
          <tr><td style="border:0;width:70px"><strong>To</strong></td><td style="border:0">${esc(doc.to || '—')}</td></tr>
          <tr><td style="border:0"><strong>From</strong></td><td style="border:0">${esc(doc.from || '—')}</td></tr>
          <tr><td style="border:0"><strong>CC</strong></td><td style="border:0">${esc(doc.cc || '—')}</td></tr>
          <tr><td style="border:0"><strong>Date</strong></td><td style="border:0">${esc(doc.docDate ? fmtDate(doc.docDate) : '—')}</td></tr>
          <tr><td style="border:0"><strong>Subject</strong></td><td style="border:0"><strong>${esc(doc.subject || '—')}</strong></td></tr>
        </tbody></table>
        <hr style="border:0;border-top:2px solid #1a1a1a;margin:8px 0 14px">
        <p style="white-space:pre-line;min-height:200px">${esc(doc.body || '')}</p>`);
    },
  },
  {
    id: 'meeting-minutes', name: 'Meeting Minutes', category: 'business', icon: 'users',
    description: 'Record attendees, discussion, decisions and actions.',
    fields: [
      T.text('meetingTitle', 'Meeting title'),
      T.date('meetingDate', 'Date'),
      T.text('meetingTime', 'Time'),
      T.text('location', 'Location'),
      T.text('chair', 'Chair'),
      T.text('attendees', 'Attendees'),
      T.area('agenda', 'Agenda', { rows: 3 }),
      T.area('discussion', 'Discussion & decisions', { rows: 6 }),
    ],
    tables: [{
      key: 'actions', label: 'Action items',
      columns: [
        { key: 'action', label: 'Action' },
        { key: 'owner', label: 'Owner', width: '22%' },
        { key: 'due', label: 'Due', type: 'date', width: '18%' },
        { key: 'status', label: 'Status', width: '15%' },
      ],
      defaults: [{ action: '', owner: '', due: '', status: 'Open' }],
    }],
    render(doc) {
      return shell(doc, `
        <h3>${esc(doc.meetingTitle || 'Meeting minutes')}</h3>
        ${metaGrid([['Date', doc.meetingDate ? fmtDate(doc.meetingDate) : '—'], ['Time', doc.meetingTime], ['Location', doc.location], ['Chair', doc.chair]])}
        <h3>Attendees</h3><p>${esc(doc.attendees || '—')}</p>
        <h3>Agenda</h3><p style="white-space:pre-line">${esc(doc.agenda || '—')}</p>
        <h3>Discussion & decisions</h3><p style="white-space:pre-line;min-height:90px">${esc(doc.discussion || '')}</p>
        <h3>Action items</h3>
        ${table([
          { key: 'action', label: 'Action' },
          { key: 'owner', label: 'Owner', width: '22%' },
          { key: 'due', label: 'Due', width: '18%', render: (r) => (r.due ? fmtDate(r.due) : '') },
          { key: 'status', label: 'Status', width: '15%' },
        ], doc.actions || [])}
        ${signatures(['Minutes prepared by', 'Approved by'])}`);
    },
  },
  {
    id: 'agenda', name: 'Meeting Agenda', category: 'business', icon: 'list-ordered',
    description: 'Timed agenda with presenters and notes.',
    fields: [
      T.text('meetingTitle', 'Meeting title'),
      T.date('meetingDate', 'Date'),
      T.text('meetingTime', 'Time'),
      T.text('location', 'Location'),
      T.text('chair', 'Chair'),
      T.area('notes', 'Notes', { rows: 3 }),
    ],
    tables: [{
      key: 'items', label: 'Agenda items',
      columns: [
        { key: 'time', label: 'Time', type: 'time', width: '14%' },
        { key: 'item', label: 'Item' },
        { key: 'presenter', label: 'Presenter', width: '24%' },
        { key: 'duration', label: 'Minutes', type: 'number', width: '13%' },
      ],
      defaults: [{ time: '09:00', item: 'Welcome and introductions', presenter: '', duration: 10 }, { time: '09:10', item: '', presenter: '', duration: 20 }],
    }],
    render(doc) {
      return shell(doc, `
        <h3>${esc(doc.meetingTitle || 'Meeting agenda')}</h3>
        ${metaGrid([['Date', doc.meetingDate ? fmtDate(doc.meetingDate) : '—'], ['Time', doc.meetingTime], ['Location', doc.location], ['Chair', doc.chair]])}
        ${table([
          { key: 'time', label: 'Time', width: '14%' },
          { key: 'item', label: 'Item' },
          { key: 'presenter', label: 'Presenter', width: '24%' },
          { key: 'duration', label: 'Minutes', num: true, width: '13%' },
        ], doc.items || [])}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'proposal', name: 'Project Proposal', category: 'business', icon: 'briefcase',
    description: 'Scope, deliverables, timeline and pricing for a project.',
    fields: [
      ...CLIENT,
      T.text('project', 'Project title'),
      T.date('validUntil', 'Valid until'),
      T.area('overview', 'Overview', { rows: 4 }),
      T.area('scope', 'Scope of work', { rows: 5 }),
      T.area('deliverables', 'Deliverables', { rows: 4 }),
      T.area('timeline', 'Timeline', { rows: 3 }),
      T.area('terms', 'Terms', { rows: 2 }),
    ],
    tables: [{
      key: 'pricing', label: 'Pricing',
      columns: [
        { key: 'item', label: 'Item' },
        { key: 'amount', label: 'Amount', type: 'number', width: '25%' },
      ],
      defaults: [{ item: 'Discovery & planning', amount: 0 }, { item: 'Design & build', amount: 0 }, { item: 'Launch & support', amount: 0 }],
    }],
    render(doc) {
      const total = (doc.pricing || []).reduce((acc, row) => acc + numeric(row.amount), 0);
      return shell(doc, `
        <h3>${esc(doc.project || 'Project proposal')}</h3>
        <div style="display:flex;justify-content:space-between;gap:20px">
          <div><strong>Prepared for</strong><br>${esc(doc.clientName || 'Client')}<div style="font-size:9pt;white-space:pre-line;color:#444">${esc(doc.clientAddress || '')}</div></div>
          <div style="text-align:right;font-size:9pt">Valid until<br><strong>${esc(doc.validUntil ? fmtDate(doc.validUntil) : '—')}</strong></div>
        </div>
        <h3>Overview</h3><p style="white-space:pre-line">${esc(doc.overview || '')}</p>
        <h3>Scope of work</h3><p style="white-space:pre-line">${esc(doc.scope || '')}</p>
        <h3>Deliverables</h3><p style="white-space:pre-line">${esc(doc.deliverables || '')}</p>
        <h3>Timeline</h3><p style="white-space:pre-line">${esc(doc.timeline || '')}</p>
        <h3>Investment</h3>
        ${table([
          { key: 'item', label: 'Item' },
          { key: 'amount', label: 'Amount', num: true, width: '25%', render: (r) => money(r.amount) },
        ], doc.pricing || [], { total: { label: 'Total', value: money(total) } })}
        ${doc.terms ? `<p class="paper-note" style="white-space:pre-line">${esc(doc.terms)}</p>` : ''}
        ${signatures(['Client acceptance', 'For ' + (doc.company || 'the company')])}`);
    },
  },
  {
    id: 'service-agreement', name: 'Service Agreement', category: 'business', icon: 'file-text',
    description: 'Simple services contract with scope, fees and signatures.',
    fields: [
      T.text('clientName', 'Client / company'),
      T.text('providerName', 'Service provider'),
      T.date('effectiveDate', 'Effective date'),
      T.text('term', 'Term'),
      T.area('scope', 'Services', { rows: 5 }),
      T.text('fees', 'Fees'),
      T.area('payment', 'Payment terms', { rows: 2 }),
      T.area('termination', 'Termination', { rows: 2 }),
      T.area('other', 'Other terms', { rows: 3 }),
    ],
    render(doc) {
      return shell(doc, `
        <h3 style="text-align:center;font-size:13pt">Service agreement</h3>
        <p>This agreement is made on <strong>${esc(doc.docDate ? fmtDate(doc.docDate) : '—')}</strong> between <strong>${esc(doc.clientName || 'Client')}</strong> (“Client”) and <strong>${esc(doc.providerName || doc.company || 'Provider')}</strong> (“Provider”).</p>
        <h3>1. Services</h3><p style="white-space:pre-line">${esc(doc.scope || '')}</p>
        <h3>2. Term</h3><p>Effective ${esc(doc.effectiveDate ? fmtDate(doc.effectiveDate) : '—')} for ${esc(doc.term || 'the agreed period')}.</p>
        <h3>3. Fees & payment</h3><p><strong>${esc(doc.fees || '—')}</strong></p><p style="white-space:pre-line">${esc(doc.payment || '')}</p>
        <h3>4. Termination</h3><p style="white-space:pre-line">${esc(doc.termination || 'Either party may terminate with written notice.')}</p>
        <h3>5. Other terms</h3><p style="white-space:pre-line">${esc(doc.other || '')}</p>
        ${signatures(['Client signature', 'Provider signature'])}`);
    },
  },

  /* ------------------------------ Operations ----------------------------- */
  {
    id: 'purchase-requisition', name: 'Purchase Requisition', category: 'operations', icon: 'clipboard',
    description: 'Internal request to purchase goods or services.',
    fields: [
      T.text('requester', 'Requested by'),
      T.text('department', 'Department'),
      T.date('neededBy', 'Needed by'),
      T.area('justification', 'Justification', { rows: 3 }),
    ],
    tables: [{
      key: 'items', label: 'Requested items',
      columns: [
        { key: 'item', label: 'Item' },
        { key: 'qty', label: 'Qty', type: 'number', width: '13%' },
        { key: 'cost', label: 'Est. unit cost', type: 'number', width: '20%' },
        { key: 'total', label: 'Total', type: 'number', width: '18%' },
      ],
      defaults: [{ item: '', qty: 1, cost: 0 }],
    }],
    render(doc) {
      const rows = doc.items || [];
      const total = rows.reduce((acc, row) => acc + numeric(row.qty) * numeric(row.cost), 0);
      return shell(doc, `
        ${metaGrid([['Requested by', doc.requester], ['Department', doc.department], ['Needed by', doc.neededBy ? fmtDate(doc.neededBy) : '—']])}
        ${table([
          { key: 'item', label: 'Item / service' },
          { key: 'qty', label: 'Qty', num: true, width: '13%' },
          { key: 'cost', label: 'Est. unit cost', num: true, width: '20%', render: (r) => money(r.cost) },
          { key: 'total', label: 'Total', num: true, width: '18%', render: (r) => money(numeric(r.qty) * numeric(r.cost)) },
        ], rows, { total: { label: 'Estimated total', value: money(total) } })}
        <h3>Justification</h3><p style="white-space:pre-line">${esc(doc.justification || '')}</p>
        ${signatures(['Requester', 'Department head', 'Finance approval'])}`);
    },
  },
  {
    id: 'delivery-note', name: 'Delivery Note', category: 'operations', icon: 'truck',
    description: 'Confirm goods delivered with quantities and receipt.',
    fields: [
      T.text('recipient', 'Deliver to'),
      T.area('address', 'Delivery address', { rows: 2 }),
      T.text('reference', 'Order reference'),
      T.text('carrier', 'Carrier / vehicle'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'items', label: 'Delivered items',
      columns: [
        { key: 'item', label: 'Item' },
        { key: 'qty', label: 'Qty', type: 'number', width: '16%' },
        { key: 'unit', label: 'Unit', width: '16%' },
      ],
      defaults: [{ item: '', qty: 1, unit: 'pcs' }],
    }],
    render(doc) {
      return shell(doc, `
        <div style="display:flex;gap:20px">
          <div style="flex:1"><h3>Deliver to</h3><strong>${esc(doc.recipient || '—')}</strong>
            <div style="white-space:pre-line;font-size:9pt;color:#444">${esc(doc.address || '')}</div></div>
          <div style="flex:1">${metaGrid([['Order ref.', doc.reference], ['Carrier', doc.carrier]])}</div>
        </div>
        ${table([
          { key: 'item', label: 'Item description' },
          { key: 'qty', label: 'Qty', num: true, width: '16%' },
          { key: 'unit', label: 'Unit', width: '16%' },
        ], doc.items || [])}
        ${doc.notes ? `<p class="paper-note" style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}
        <div class="sig-row"><div class="sig">Delivered by</div><div class="sig">Received by (name)</div><div class="sig">Date</div></div>`);
    },
  },
  {
    id: 'inventory-count', name: 'Inventory Count', category: 'operations', icon: 'package',
    description: 'Stocktake sheet with expected, counted and variance.',
    fields: [
      T.text('location', 'Location / store'),
      T.text('countedBy', 'Counted by'),
      T.text('reference', 'Count reference'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'items', label: 'Stock items',
      columns: [
        { key: 'item', label: 'Item' },
        { key: 'sku', label: 'SKU', width: '16%' },
        { key: 'expected', label: 'Expected', type: 'number', width: '13%' },
        { key: 'counted', label: 'Counted', type: 'number', width: '13%' },
        { key: 'variance', label: 'Variance', type: 'number', width: '13%' },
      ],
      defaults: [{ item: '', sku: '', expected: 0, counted: 0 }],
    }],
    render(doc) {
      const rows = doc.items || [];
      return shell(doc, `
        ${metaGrid([['Location', doc.location], ['Counted by', doc.countedBy], ['Reference', doc.reference], ['Date', doc.docDate ? fmtDate(doc.docDate) : '—']])}
        ${table([
          { key: 'item', label: 'Item' },
          { key: 'sku', label: 'SKU', width: '16%' },
          { key: 'expected', label: 'Expected', num: true, width: '13%' },
          { key: 'counted', label: 'Counted', num: true, width: '13%' },
          { key: 'variance', label: 'Variance', num: true, width: '13%', render: (r) => String(numeric(r.counted) - numeric(r.expected)) },
        ], rows)}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}
        ${signatures(['Counted by', 'Verified by'])}`);
    },
  },
  {
    id: 'incident-report', name: 'Incident Report', category: 'operations', icon: 'alert',
    description: 'Document a workplace incident and follow-up actions.',
    fields: [
      T.text('reporter', 'Reported by'),
      T.text('incidentDate', 'Date of incident'),
      T.text('incidentTime', 'Time'),
      T.text('location', 'Location'),
      T.text('people', 'People involved'),
      T.area('description', 'What happened', { rows: 6 }),
      T.area('actions', 'Immediate actions taken', { rows: 3 }),
      T.area('followUp', 'Follow-up required', { rows: 3 }),
    ],
    render(doc) {
      return shell(doc, `
        ${metaGrid([['Reported by', doc.reporter], ['Date', doc.incidentDate ? fmtDate(doc.incidentDate) : '—'], ['Time', doc.incidentTime], ['Location', doc.location], ['People involved', doc.people]])}
        <h3>Description of incident</h3><p style="white-space:pre-line;min-height:90px">${esc(doc.description || '')}</p>
        <h3>Immediate actions</h3><p style="white-space:pre-line">${esc(doc.actions || '')}</p>
        <h3>Follow-up required</h3><p style="white-space:pre-line">${esc(doc.followUp || '')}</p>
        ${signatures(['Reporter signature', 'Manager signature', 'Date'])}`);
    },
  },
  {
    id: 'maintenance-log', name: 'Maintenance Log', category: 'operations', icon: 'sliders',
    description: 'Track equipment servicing, parts and next due date.',
    fields: [
      T.text('equipment', 'Equipment / asset'),
      T.text('assetId', 'Asset ID'),
      T.text('location', 'Location'),
      T.text('technician', 'Technician'),
      T.area('notes', 'Notes', { rows: 3 }),
    ],
    tables: [{
      key: 'entries', label: 'Maintenance entries',
      columns: [
        { key: 'date', label: 'Date', type: 'date', width: '15%' },
        { key: 'task', label: 'Task performed' },
        { key: 'parts', label: 'Parts used', width: '20%' },
        { key: 'cost', label: 'Cost', type: 'number', width: '13%' },
        { key: 'next', label: 'Next due', type: 'date', width: '15%' },
      ],
      defaults: [{ date: todayISO(), task: '', parts: '', cost: 0, next: '' }],
    }],
    render(doc) {
      return shell(doc, `
        ${metaGrid([['Equipment', doc.equipment], ['Asset ID', doc.assetId], ['Location', doc.location], ['Technician', doc.technician]])}
        ${table([
          { key: 'date', label: 'Date', width: '15%', render: (r) => (r.date ? fmtDate(r.date) : '') },
          { key: 'task', label: 'Task performed' },
          { key: 'parts', label: 'Parts used', width: '20%' },
          { key: 'cost', label: 'Cost', num: true, width: '13%', render: (r) => money(r.cost) },
          { key: 'next', label: 'Next due', width: '15%', render: (r) => (r.next ? fmtDate(r.next) : '') },
        ], doc.entries || [])}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}
        ${signatures(['Technician', 'Supervisor'])}`);
    },
  },

  /* ------------------------------- Planning ------------------------------ */
  {
    id: 'attendance-sheet', name: 'Attendance Sheet', category: 'planning', icon: 'check-square',
    description: 'Monthly attendance grid with totals and signatures.',
    orientation: 'landscape',
    fields: [
      T.text('group', 'Group / class / team'),
      T.text('month', 'Month'),
      T.text('supervisor', 'Supervisor'),
    ],
    tables: [{
      key: 'people', label: 'People',
      columns: [
        { key: 'name', label: 'Name', width: '22%' },
        { key: 'present', label: 'Present', type: 'number', width: '9%' },
        { key: 'absent', label: 'Absent', type: 'number', width: '9%' },
        { key: 'late', label: 'Late', type: 'number', width: '9%' },
        { key: 'leave', label: 'Leave', type: 'number', width: '9%' },
        { key: 'signature', label: 'Signature', width: '20%' },
      ],
      defaults: Array.from({ length: 10 }, () => ({ name: '', present: 0, absent: 0, late: 0, leave: 0, signature: '' })),
    }],
    render(doc) {
      return shell(doc, `
        ${metaGrid([['Group', doc.group], ['Month', doc.month], ['Supervisor', doc.supervisor], ['Sheet date', doc.docDate ? fmtDate(doc.docDate) : '—']])}
        ${table([
          { key: 'name', label: 'Name', width: '22%' },
          { key: 'present', label: 'Present', num: true, width: '9%' },
          { key: 'absent', label: 'Absent', num: true, width: '9%' },
          { key: 'late', label: 'Late', num: true, width: '9%' },
          { key: 'leave', label: 'Leave', num: true, width: '9%' },
          { key: 'signature', label: 'Signature', width: '20%' },
        ], doc.people || [])}
        <p class="paper-note">Mark attendance daily, then total each column at the end of the month.</p>
        ${signatures(['Prepared by', 'Supervisor', 'Date'])}`);
    },
  },
  {
    id: 'task-checklist', name: 'Task Checklist', category: 'planning', icon: 'check-square',
    description: 'Printable checklist with owners, priorities and due dates.',
    fields: [
      T.text('title', 'Checklist title'),
      T.text('owner', 'Owner'),
      T.date('due', 'Target date'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'tasks', label: 'Tasks',
      columns: [
        { key: 'done', label: '✓', type: 'checkbox', width: '7%' },
        { key: 'task', label: 'Task' },
        { key: 'owner', label: 'Owner', width: '18%' },
        { key: 'priority', label: 'Priority', type: 'select', options: ['High', 'Medium', 'Low'], width: '14%' },
        { key: 'due', label: 'Due', type: 'date', width: '15%' },
      ],
      defaults: Array.from({ length: 8 }, () => ({ done: false, task: '', owner: '', priority: 'Medium', due: '' })),
    }],
    render(doc) {
      return shell(doc, `
        <h3>${esc(doc.title || 'Task checklist')}</h3>
        ${metaGrid([['Owner', doc.owner], ['Target date', doc.due ? fmtDate(doc.due) : '—']])}
        ${table([
          { key: 'done', label: '✓', width: '7%', render: (r) => (r.done ? '☑' : '☐') },
          { key: 'task', label: 'Task' },
          { key: 'owner', label: 'Owner', width: '18%' },
          { key: 'priority', label: 'Priority', width: '14%' },
          { key: 'due', label: 'Due', width: '15%', render: (r) => (r.due ? fmtDate(r.due) : '') },
        ], doc.tasks || [])}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'weekly-planner', name: 'Weekly Planner', category: 'planning', icon: 'calendar',
    description: 'Week-at-a-glance plan with priorities and habits.',
    fields: [
      T.date('weekOf', 'Week of'),
      T.text('topPriorities', 'Top priorities'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'days', label: 'Days',
      columns: [
        { key: 'day', label: 'Day', width: '16%' },
        { key: 'plan', label: 'Plan' },
        { key: 'done', label: 'Done', type: 'checkbox', width: '8%' },
      ],
      defaults: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day) => ({ day, plan: '', done: false })),
    }],
    render(doc) {
      return shell(doc, `
        <h3>Week of ${esc(doc.weekOf ? fmtDate(doc.weekOf) : '—')}</h3>
        <div style="border:1px solid #999;padding:8px;margin-bottom:10px"><strong style="font-size:8.5pt">TOP PRIORITIES</strong><div style="white-space:pre-line;min-height:36px">${esc(doc.topPriorities || '')}</div></div>
        ${table([
          { key: 'day', label: 'Day', width: '16%' },
          { key: 'plan', label: 'Plan' },
          { key: 'done', label: '✓', width: '8%', render: (r) => (r.done ? '☑' : '☐') },
        ], doc.days || [])}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'contact-list', name: 'Contact List', category: 'planning', icon: 'users',
    description: 'Printable address book of important contacts.',
    fields: [T.text('title', 'List title')],
    tables: [{
      key: 'contacts', label: 'Contacts',
      columns: [
        { key: 'name', label: 'Name', width: '24%' },
        { key: 'phone', label: 'Phone', width: '20%' },
        { key: 'email', label: 'Email', width: '26%' },
        { key: 'company', label: 'Company', width: '18%' },
        { key: 'notes', label: 'Notes' },
      ],
      defaults: Array.from({ length: 10 }, () => ({ name: '', phone: '', email: '', company: '', notes: '' })),
    }],
    render(doc) {
      return shell(doc, `<h3>${esc(doc.title || 'Contact list')}</h3>${table([
        { key: 'name', label: 'Name', width: '24%' },
        { key: 'phone', label: 'Phone', width: '20%' },
        { key: 'email', label: 'Email', width: '26%' },
        { key: 'company', label: 'Company', width: '18%' },
        { key: 'notes', label: 'Notes' },
      ], doc.contacts || [])}`);
    },
  },
  {
    id: 'travel-itinerary', name: 'Travel Itinerary', category: 'planning', icon: 'globe',
    description: 'Trip schedule with bookings and emergency details.',
    fields: [
      T.text('traveler', 'Traveler'),
      T.text('destination', 'Destination'),
      T.date('fromDate', 'From'),
      T.date('toDate', 'To'),
      T.text('bookingRef', 'Booking reference'),
      T.text('emergencyContact', 'Emergency contact'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'entries', label: 'Schedule',
      columns: [
        { key: 'date', label: 'Date', type: 'date', width: '15%' },
        { key: 'time', label: 'Time', type: 'time', width: '12%' },
        { key: 'activity', label: 'Activity / booking' },
        { key: 'location', label: 'Location', width: '24%' },
        { key: 'confirmation', label: 'Confirmation', width: '18%' },
      ],
      defaults: [{ date: '', time: '', activity: '', location: '', confirmation: '' }],
    }],
    render(doc) {
      return shell(doc, `
        ${metaGrid([['Traveler', doc.traveler], ['Destination', doc.destination], ['From', doc.fromDate ? fmtDate(doc.fromDate) : '—'], ['To', doc.toDate ? fmtDate(doc.toDate) : '—'], ['Booking ref.', doc.bookingRef], ['Emergency contact', doc.emergencyContact]])}
        ${table([
          { key: 'date', label: 'Date', width: '15%', render: (r) => (r.date ? fmtDate(r.date) : '') },
          { key: 'time', label: 'Time', width: '12%' },
          { key: 'activity', label: 'Activity / booking' },
          { key: 'location', label: 'Location', width: '24%' },
          { key: 'confirmation', label: 'Confirmation', width: '18%' },
        ], doc.entries || [])}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },

  /* ---------------------------- Events & Labels -------------------------- */
  {
    id: 'event-invitation', name: 'Event Invitation', category: 'events', icon: 'mail',
    description: 'Elegant invitation with date, venue and RSVP.',
    fields: [
      T.text('eventName', 'Event name'),
      T.text('host', 'Hosted by'),
      T.date('eventDate', 'Date'),
      T.text('eventTime', 'Time'),
      T.text('venue', 'Venue'),
      T.text('dressCode', 'Dress code'),
      T.text('rsvp', 'RSVP contact'),
      T.area('message', 'Message', { rows: 4 }),
    ],
    render(doc) {
      return shell(doc, `
        <div style="text-align:center;padding:24px 10px 10px">
          <div style="font-size:9pt;letter-spacing:.24em;text-transform:uppercase;color:#666">You are invited</div>
          <div style="font-size:26pt;font-weight:700;margin:8px 0 4px">${esc(doc.eventName || 'Your event')}</div>
          <div style="font-size:10pt;color:#555">${esc(doc.host ? `Hosted by ${doc.host}` : '')}</div>
          <div style="margin:24px auto;width:60%;border-top:1px solid #999;border-bottom:1px solid #999;padding:14px 0">
            <div style="font-size:14pt;font-weight:600">${esc(doc.eventDate ? fmtDate(doc.eventDate) : 'Date to be confirmed')}</div>
            <div style="font-size:11pt;margin-top:3px">${esc(doc.eventTime || '')}</div>
            <div style="font-size:10pt;color:#444;margin-top:6px">${esc(doc.venue || '')}</div>
          </div>
          ${doc.message ? `<p style="max-width:75%;margin:0 auto 16px;white-space:pre-line">${esc(doc.message)}</p>` : ''}
          ${doc.dressCode ? `<div style="font-size:9pt;color:#555">Dress code: ${esc(doc.dressCode)}</div>` : ''}
          ${doc.rsvp ? `<div style="font-size:9pt;color:#555;margin-top:6px">RSVP: ${esc(doc.rsvp)}</div>` : ''}
        </div>`, { foot: false });
    },
  },
  {
    id: 'name-badge', name: 'Name Badge', category: 'events', icon: 'user',
    description: 'Fold-over event badge with name, role and company.',
    fields: [
      T.text('personName', 'Name'),
      T.text('role', 'Role / title'),
      T.text('organisation', 'Organisation'),
      T.text('event', 'Event'),
    ],
    render(doc) {
      return shell(doc, `
        <div style="border:2px solid #1a1a1a;padding:26px;text-align:center;margin:10px 0">
          <div style="font-size:9pt;letter-spacing:.2em;text-transform:uppercase;color:#666">${esc(doc.event || 'Event')}</div>
          <div style="font-size:30pt;font-weight:700;margin:14px 0 4px;line-height:1.1">${esc(doc.personName || 'Your Name')}</div>
          <div style="font-size:13pt;color:#333">${esc(doc.role || '')}</div>
          <div style="margin:16px auto 4px;border-top:1px solid #999;width:70%;padding-top:8px;font-size:10pt">${esc(doc.organisation || '')}</div>
        </div>
        <p style="text-align:center;font-size:7.5pt;color:#777">Fold along the line and wear facing forward.</p>`, { head: false, foot: false });
    },
  },
  {
    id: 'event-ticket', name: 'Event Ticket', category: 'events', icon: 'ticket',
    description: 'Admission ticket with seat and tear-off stub.',
    fields: [
      T.text('eventName', 'Event name'),
      T.text('holder', 'Ticket holder'),
      T.date('eventDate', 'Date'),
      T.text('eventTime', 'Time'),
      T.text('venue', 'Venue'),
      T.text('seat', 'Seat / section'),
      T.text('ticketNo', 'Ticket number'),
      T.text('price', 'Price'),
    ],
    render(doc) {
      return shell(doc, `
        <div style="display:flex;border:2px solid #1a1a1a;min-height:150px">
          <div style="flex:1;padding:16px">
            <div style="font-size:8pt;letter-spacing:.2em;text-transform:uppercase;color:#666">Admit one</div>
            <div style="font-size:18pt;font-weight:700;margin:4px 0 10px">${esc(doc.eventName || 'Event')}</div>
            <div style="font-size:10pt"><strong>${esc(doc.holder || 'Ticket holder')}</strong></div>
            <div style="font-size:9pt;color:#444;margin-top:4px">${esc(doc.eventDate ? fmtDate(doc.eventDate) : '')} ${esc(doc.eventTime || '')}</div>
            <div style="font-size:9pt;color:#444">${esc(doc.venue || '')}</div>
            <div style="font-size:9pt;margin-top:8px">Seat: <strong>${esc(doc.seat || 'General')}</strong></div>
          </div>
          <div style="width:30%;border-left:2px dashed #666;padding:16px;display:flex;flex-direction:column;justify-content:space-between">
            <div style="font-size:8pt;color:#666">TICKET</div>
            <div style="font-size:12pt;font-weight:700;word-break:break-all">${esc(doc.ticketNo || '—')}</div>
            <div style="font-size:10pt">${esc(doc.price || '')}</div>
          </div>
        </div>`, { head: false, foot: false });
    },
  },
  {
    id: 'certificate', name: 'Certificate', category: 'events', icon: 'award',
    description: 'Certificate of achievement with signature and seal.',
    fields: [
      T.text('recipient', 'Recipient'),
      T.text('achievement', 'Achievement'),
      T.text('event', 'Occasion'),
      T.text('signatory', 'Signatory'),
      T.text('signatoryTitle', 'Signatory title'),
      T.text('sealText', 'Seal text'),
    ],
    render(doc) {
      return shell(doc, `
        <div style="border:4px double #1a1a1a;padding:28px 24px;text-align:center;margin-top:8px">
          <div style="font-size:9pt;letter-spacing:.28em;text-transform:uppercase;color:#666">Certificate</div>
          <div style="font-size:15pt;font-weight:600;margin:10px 0 4px">of achievement</div>
          <div style="font-size:8.5pt;color:#555">This certificate is proudly presented to</div>
          <div style="font-size:26pt;font-weight:700;margin:16px 0 10px;border-bottom:1px solid #999;display:inline-block;padding:0 30px 4px">${esc(doc.recipient || 'Recipient name')}</div>
          <p style="max-width:78%;margin:8px auto 18px;font-size:10pt">${esc(doc.achievement || 'for outstanding achievement and dedication.')}</p>
          ${doc.event ? `<div style="font-size:9pt;color:#555;margin-bottom:22px">${esc(doc.event)}</div>` : ''}
          <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:30px">
            <div style="text-align:left;font-size:8.5pt">${esc(doc.docDate ? fmtDate(doc.docDate) : '')}</div>
            <div style="width:70px;height:70px;border:2px solid #999;border-radius:50%;display:grid;place-content:center;font-size:6.5pt;color:#666;text-transform:uppercase;letter-spacing:.05em;padding:6px">${esc(doc.sealText || 'Official Seal')}</div>
            <div style="text-align:center;font-size:8.5pt;min-width:150px"><div style="border-top:1px solid #333;padding-top:4px">${esc(doc.signatory || 'Signature')}<br><span style="color:#666">${esc(doc.signatoryTitle || '')}</span></div></div>
          </div>
        </div>`, { head: false, foot: false });
    },
  },
  {
    id: 'address-label', name: 'Address Labels', category: 'events', icon: 'mail',
    description: 'Six mailing labels on one sheet.',
    fields: [
      T.text('name', 'Name'),
      T.text('line1', 'Address line 1'),
      T.text('line2', 'Address line 2'),
      T.text('city', 'City / postal code'),
      T.text('country', 'Country'),
      T.number('copies', 'Copies', { default: 6 }),
    ],
    render(doc) {
      const count = Math.max(1, Math.min(12, numeric(doc.copies) || 6));
      const label = `<div style="border:1px dashed #bbb;padding:10px;min-height:28mm;font-size:10pt;line-height:1.35">
        <strong>${esc(doc.name || 'Name')}</strong><br>
        ${esc(doc.line1 || '')}<br>
        ${esc(doc.line2 || '')}<br>
        ${esc(doc.city || '')}<br>
        ${esc(doc.country || '')}
      </div>`;
      return shell(doc, `<h3>Address labels</h3><div style="display:grid;grid-template-columns:repeat(2,1fr);gap:6px">${label.repeat(count)}</div>`, { head: false, foot: false });
    },
  },
  {
    id: 'envelope', name: 'Envelope', category: 'events', icon: 'mail',
    description: 'Address an envelope with return address.',
    fields: [
      T.text('toName', 'Recipient name'),
      T.area('toAddress', 'Recipient address', { rows: 3 }),
      T.text('fromName', 'Return name'),
      T.area('fromAddress', 'Return address', { rows: 3 }),
    ],
    render(doc) {
      return shell(doc, `
        <div style="border:1px solid #999;min-height:180mm;padding:16mm;position:relative">
          <div style="font-size:8pt;color:#555;line-height:1.4"><strong>${esc(doc.fromName || '')}</strong><br><span style="white-space:pre-line">${esc(doc.fromAddress || '')}</span></div>
          <div style="position:absolute;left:45%;top:45%;transform:translate(-50%,-50%);font-size:13pt;line-height:1.5;min-width:45%">
            <strong>${esc(doc.toName || 'Recipient')}</strong><br><span style="white-space:pre-line">${esc(doc.toAddress || '')}</span>
          </div>
          <div style="position:absolute;right:16mm;bottom:16mm;width:35mm;height:35mm;border:1px dashed #bbb;display:grid;place-content:center;font-size:7pt;color:#aaa">STAMP</div>
        </div>`, { head: false, foot: false });
    },
  },
  /* --------------------------- Practical templates ------------------------ */
  {
    id: 'monthly-expense-tracker', name: 'Monthly Expense Tracker', category: 'finance', icon: 'calculator',
    description: 'Track a full month of spending by category against your income.',
    fields: [
      T.text('month', 'Month', { default: new Date().toLocaleString('en-US', { month: 'long', year: 'numeric' }) }),
      T.text('preparedBy', 'Prepared by'),
      T.number('monthlyIncome', 'Monthly income', { default: 0 }),
      T.number('savingsGoal', 'Savings goal', { default: 0 }),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'expenses', label: 'Expenses',
      columns: [
        { key: 'date', label: 'Date', type: 'date', width: '14%' },
        { key: 'description', label: 'Description' },
        { key: 'category', label: 'Category', type: 'select', options: ['Groceries', 'Rent', 'Utilities', 'Transport', 'Health', 'Education', 'Dining', 'Shopping', 'Entertainment', 'Other'], width: '18%' },
        { key: 'method', label: 'Paid by', type: 'select', options: ['Cash', 'Card', 'Bank', 'Wallet', 'Other'], width: '13%' },
        { key: 'amount', label: 'Amount', type: 'number', width: '13%' },
      ],
      defaults: Array.from({ length: 6 }, () => ({ date: todayISO(), description: '', category: 'Groceries', method: 'Card', amount: 0 })),
    }],
    render(doc) {
      const rows = doc.expenses || [];
      const total = rows.reduce((acc, row) => acc + numeric(row.amount), 0);
      const remaining = numeric(doc.monthlyIncome) - total;
      return shell(doc, `
        ${metaGrid([['Month', doc.month], ['Prepared by', doc.preparedBy], ['Monthly income', money(doc.monthlyIncome)], ['Savings goal', money(doc.savingsGoal)]])}
        ${table([
          { key: 'date', label: 'Date', width: '14%', render: (r) => (r.date ? fmtDate(r.date) : '') },
          { key: 'description', label: 'Description' },
          { key: 'category', label: 'Category', width: '18%' },
          { key: 'method', label: 'Paid by', width: '13%' },
          { key: 'amount', label: 'Amount', num: true, width: '13%', render: (r) => money(r.amount) },
        ], rows, { total: { label: 'Total spent', value: money(total) } })}
        <div class="budget-row" style="display:flex;justify-content:space-between;gap:16px;border:1px solid #999;padding:8px 10px;margin-top:10px;font-size:9.5pt">
          <span><strong>Income:</strong> ${money(doc.monthlyIncome)}</span>
          <span><strong>Spent:</strong> ${money(total)}</span>
          <span><strong>Remaining:</strong> ${money(remaining)}</span>
        </div>
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'daily-expense-list', name: 'Daily Expense List', category: 'finance', icon: 'receipt',
    description: 'Log every expense for a single day with payment method and total.',
    fields: [
      T.date('day', 'Date'),
      T.text('preparedBy', 'Prepared by'),
      T.number('cashOnHand', 'Cash on hand', { default: 0 }),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'expenses', label: 'Expenses',
      columns: [
        { key: 'time', label: 'Time', type: 'time', width: '14%' },
        { key: 'description', label: 'Description' },
        { key: 'category', label: 'Category', type: 'select', options: ['Food', 'Transport', 'Bills', 'Shopping', 'Health', 'Personal', 'Other'], width: '18%' },
        { key: 'method', label: 'Paid by', type: 'select', options: ['Cash', 'Card', 'UPI / Wallet', 'Bank', 'Other'], width: '15%' },
        { key: 'amount', label: 'Amount', type: 'number', width: '13%' },
      ],
      defaults: Array.from({ length: 8 }, () => ({ time: '', description: '', category: 'Food', method: 'Cash', amount: 0 })),
    }],
    render(doc) {
      const rows = doc.expenses || [];
      const total = rows.reduce((acc, row) => acc + numeric(row.amount), 0);
      return shell(doc, `
        ${metaGrid([['Date', doc.day ? fmtDate(doc.day) : '—'], ['Prepared by', doc.preparedBy], ['Cash on hand', money(doc.cashOnHand)], ['Cash after expenses', money(numeric(doc.cashOnHand) - total)]])}
        ${table([
          { key: 'time', label: 'Time', width: '14%' },
          { key: 'description', label: 'Description' },
          { key: 'category', label: 'Category', width: '18%' },
          { key: 'method', label: 'Paid by', width: '15%' },
          { key: 'amount', label: 'Amount', num: true, width: '13%', render: (r) => money(r.amount) },
        ], rows, { total: { label: 'Total for the day', value: money(total) } })}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'income-tracker', name: 'Income Tracker', category: 'finance', icon: 'banknote',
    description: 'Record income from every source across a month or period.',
    fields: [
      T.text('period', 'Period', { default: new Date().toLocaleString('en-US', { month: 'long', year: 'numeric' }) }),
      T.text('preparedBy', 'Prepared by'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'entries', label: 'Income entries',
      columns: [
        { key: 'date', label: 'Date', type: 'date', width: '14%' },
        { key: 'source', label: 'Source' },
        { key: 'category', label: 'Category', type: 'select', options: ['Salary', 'Freelance', 'Business', 'Investments', 'Rental', 'Gift', 'Other'], width: '18%' },
        { key: 'received', label: 'Received', type: 'checkbox', width: '10%' },
        { key: 'amount', label: 'Amount', type: 'number', width: '13%' },
      ],
      defaults: Array.from({ length: 6 }, () => ({ date: todayISO(), source: '', category: 'Salary', received: false, amount: 0 })),
    }],
    render(doc) {
      const rows = doc.entries || [];
      const total = rows.reduce((acc, row) => acc + numeric(row.amount), 0);
      const received = rows.filter((row) => row.received).reduce((acc, row) => acc + numeric(row.amount), 0);
      return shell(doc, `
        ${metaGrid([['Period', doc.period], ['Prepared by', doc.preparedBy], ['Total income', money(total)], ['Received so far', money(received)]])}
        ${table([
          { key: 'date', label: 'Date', width: '14%', render: (r) => (r.date ? fmtDate(r.date) : '') },
          { key: 'source', label: 'Source' },
          { key: 'category', label: 'Category', width: '18%' },
          { key: 'received', label: 'Received', width: '10%', render: (r) => (r.received ? '☑' : '☐') },
          { key: 'amount', label: 'Amount', num: true, width: '13%', render: (r) => money(r.amount) },
        ], rows, { total: { label: 'Total income', value: money(total) } })}
        <div class="budget-row" style="display:flex;justify-content:space-between;border:1px solid #999;padding:8px 10px;margin-top:10px;font-size:9.5pt">
          <span><strong>Pending:</strong> ${money(total - received)}</span>
          <span><strong>Received:</strong> ${money(received)}</span>
        </div>
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'budget-planner', name: 'Budget Planner', category: 'finance', icon: 'chart',
    description: 'Plan monthly spending by category and compare it with actuals.',
    fields: [
      T.text('month', 'Month', { default: new Date().toLocaleString('en-US', { month: 'long', year: 'numeric' }) }),
      T.text('preparedBy', 'Prepared by'),
      T.number('monthlyIncome', 'Expected income', { default: 0 }),
      T.number('savingsTarget', 'Savings target', { default: 0 }),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'categories', label: 'Budget categories',
      columns: [
        { key: 'category', label: 'Category' },
        { key: 'planned', label: 'Planned', type: 'number', width: '15%' },
        { key: 'actual', label: 'Actual', type: 'number', width: '15%' },
        { key: 'notes', label: 'Notes', width: '26%' },
      ],
      defaults: ['Housing', 'Groceries', 'Utilities', 'Transport', 'Healthcare', 'Savings', 'Entertainment', 'Other'].map((category) => ({ category, planned: 0, actual: 0, notes: '' })),
    }],
    render(doc) {
      const rows = doc.categories || [];
      const planned = rows.reduce((acc, row) => acc + numeric(row.planned), 0);
      const actual = rows.reduce((acc, row) => acc + numeric(row.actual), 0);
      return shell(doc, `
        ${metaGrid([['Month', doc.month], ['Prepared by', doc.preparedBy], ['Expected income', money(doc.monthlyIncome)], ['Savings target', money(doc.savingsTarget)]])}
        ${table([
          { key: 'category', label: 'Category' },
          { key: 'planned', label: 'Planned', num: true, width: '15%', render: (r) => money(r.planned) },
          { key: 'actual', label: 'Actual', num: true, width: '15%', render: (r) => money(r.actual) },
          { key: 'notes', label: 'Difference', num: true, width: '22%', render: (r) => money(numeric(r.planned) - numeric(r.actual)) },
        ], rows)}
        <div class="budget-row" style="display:flex;justify-content:space-between;gap:14px;border:1px solid #999;padding:8px 10px;margin-top:10px;font-size:9.5pt">
          <span><strong>Planned:</strong> ${money(planned)}</span>
          <span><strong>Actual:</strong> ${money(actual)}</span>
          <span><strong>Remaining:</strong> ${money(numeric(doc.monthlyIncome) - actual)}</span>
        </div>
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'purchase-list', name: 'Purchase List', category: 'planning', icon: 'clipboard',
    description: 'Plan purchases with quantities, estimated costs and bought status.',
    fields: [
      T.text('title', 'List title', { default: 'Purchase list' }),
      T.text('store', 'Store / supplier'),
      T.date('neededBy', 'Needed by'),
      T.number('budget', 'Budget', { default: 0 }),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'items', label: 'Items to purchase',
      columns: [
        { key: 'item', label: 'Item' },
        { key: 'qty', label: 'Qty', type: 'number', width: '10%' },
        { key: 'unit', label: 'Unit', type: 'select', options: ['pcs', 'kg', 'g', 'L', 'pack', 'box', 'set'], width: '11%' },
        { key: 'estimate', label: 'Est. price', type: 'number', width: '14%' },
        { key: 'bought', label: 'Bought', type: 'checkbox', width: '10%' },
        { key: 'actual', label: 'Actual', type: 'number', width: '13%' },
      ],
      defaults: Array.from({ length: 10 }, () => ({ item: '', qty: 1, unit: 'pcs', estimate: 0, bought: false, actual: 0 })),
    }],
    render(doc) {
      const rows = doc.items || [];
      const estimated = rows.reduce((acc, row) => acc + numeric(row.estimate) * Math.max(1, numeric(row.qty) || 1), 0);
      const actual = rows.reduce((acc, row) => acc + numeric(row.actual), 0);
      return shell(doc, `
        <h3>${esc(doc.title || 'Purchase list')}</h3>
        ${metaGrid([['Store / supplier', doc.store], ['Needed by', doc.neededBy ? fmtDate(doc.neededBy) : '—'], ['Budget', money(doc.budget)], ['Estimated total', money(estimated)]])}
        ${table([
          { key: 'item', label: 'Item' },
          { key: 'qty', label: 'Qty', num: true, width: '10%' },
          { key: 'unit', label: 'Unit', width: '11%' },
          { key: 'estimate', label: 'Est. price', num: true, width: '14%', render: (r) => money(r.estimate) },
          { key: 'bought', label: 'Bought', width: '10%', render: (r) => (r.bought ? '☑' : '☐') },
          { key: 'actual', label: 'Actual', num: true, width: '13%', render: (r) => money(r.actual) },
        ], rows, { total: { label: 'Actual spent', value: money(actual) } })}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'shopping-list', name: 'Shopping List', category: 'planning', icon: 'list',
    description: 'A simple grocery and household shopping list grouped by aisle.',
    fields: [
      T.text('title', 'Shopping for', { default: 'Weekly shopping list' }),
      T.number('budget', 'Budget', { default: 0 }),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'items', label: 'Shopping items',
      columns: [
        { key: 'item', label: 'Item' },
        { key: 'qty', label: 'Qty', width: '12%' },
        { key: 'group', label: 'Section', type: 'select', options: ['Produce', 'Dairy', 'Bakery', 'Meat & Fish', 'Pantry', 'Frozen', 'Household', 'Personal care', 'Other'], width: '22%' },
        { key: 'estimate', label: 'Est. cost', type: 'number', width: '14%' },
        { key: 'got', label: 'Got it', type: 'checkbox', width: '10%' },
      ],
      defaults: Array.from({ length: 12 }, () => ({ item: '', qty: '1', group: 'Produce', estimate: 0, got: false })),
    }],
    render(doc) {
      const rows = doc.items || [];
      const estimated = rows.reduce((acc, row) => acc + numeric(row.estimate), 0);
      const got = rows.filter((row) => row.got).length;
      return shell(doc, `
        <h3>${esc(doc.title || 'Shopping list')}</h3>
        ${metaGrid([['Budget', money(doc.budget)], ['Estimated total', money(estimated)], ['Items', `${rows.length} total · ${got} got`]])}
        ${table([
          { key: 'got', label: '✓', width: '8%', render: (r) => (r.got ? '☑' : '☐') },
          { key: 'item', label: 'Item' },
          { key: 'qty', label: 'Qty', width: '12%' },
          { key: 'group', label: 'Section', width: '22%' },
          { key: 'estimate', label: 'Est. cost', num: true, width: '14%', render: (r) => money(r.estimate) },
        ], rows, { total: { label: 'Estimated total', value: money(estimated) } })}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'todo-list', name: 'To-Do List', category: 'planning', icon: 'check-square',
    description: 'A clean printable to-do list with priorities and due dates.',
    fields: [
      T.text('title', 'List title', { default: 'To-do list' }),
      T.text('owner', 'Owner'),
      T.date('date', 'Date'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'tasks', label: 'Tasks',
      columns: [
        { key: 'done', label: '✓', type: 'checkbox', width: '8%' },
        { key: 'task', label: 'Task' },
        { key: 'priority', label: 'Priority', type: 'select', options: ['High', 'Medium', 'Low'], width: '14%' },
        { key: 'due', label: 'Due', type: 'date', width: '16%' },
      ],
      defaults: Array.from({ length: 12 }, () => ({ done: false, task: '', priority: 'Medium', due: '' })),
    }],
    render(doc) {
      const rows = doc.tasks || [];
      return shell(doc, `
        <h3>${esc(doc.title || 'To-do list')}</h3>
        ${metaGrid([['Owner', doc.owner], ['Date', doc.date ? fmtDate(doc.date) : '—']])}
        ${table([
          { key: 'done', label: '✓', width: '8%', render: (r) => (r.done ? '☑' : '☐') },
          { key: 'task', label: 'Task' },
          { key: 'priority', label: 'Priority', width: '14%' },
          { key: 'due', label: 'Due', width: '16%', render: (r) => (r.due ? fmtDate(r.due) : '') },
        ], rows)}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'meeting-notes', name: 'Meeting Notes', category: 'business', icon: 'users',
    description: 'Capture agenda, decisions, attendees and action items from a meeting.',
    fields: [
      T.text('meetingTitle', 'Meeting title', { default: 'Meeting notes' }),
      T.date('meetingDate', 'Date'),
      T.text('meetingTime', 'Time'),
      T.text('location', 'Location / link'),
      T.text('facilitator', 'Facilitator'),
      T.area('attendees', 'Attendees', { rows: 2 }),
      T.area('agenda', 'Agenda', { rows: 3 }),
      T.area('decisions', 'Decisions made', { rows: 3 }),
      T.area('notes', 'Discussion notes', { rows: 4 }),
    ],
    tables: [{
      key: 'actions', label: 'Action items',
      columns: [
        { key: 'action', label: 'Action item' },
        { key: 'owner', label: 'Owner', width: '20%' },
        { key: 'due', label: 'Due', type: 'date', width: '17%' },
        { key: 'status', label: 'Status', type: 'select', options: ['Open', 'In progress', 'Done'], width: '15%' },
      ],
      defaults: Array.from({ length: 5 }, () => ({ action: '', owner: '', due: '', status: 'Open' })),
    }],
    render(doc) {
      return shell(doc, `
        <h3>${esc(doc.meetingTitle || 'Meeting notes')}</h3>
        ${metaGrid([['Date', doc.meetingDate ? fmtDate(doc.meetingDate) : '—'], ['Time', doc.meetingTime], ['Location', doc.location], ['Facilitator', doc.facilitator]])}
        <h3>Attendees</h3><p style="white-space:pre-line;min-height:24px">${esc(doc.attendees || '')}</p>
        <h3>Agenda</h3><p style="white-space:pre-line;min-height:30px">${esc(doc.agenda || '')}</p>
        <h3>Discussion</h3><p style="white-space:pre-line;min-height:44px">${esc(doc.notes || '')}</p>
        <h3>Decisions</h3><p style="white-space:pre-line;min-height:30px">${esc(doc.decisions || '')}</p>
        <h3>Action items</h3>
        ${table([
          { key: 'action', label: 'Action item' },
          { key: 'owner', label: 'Owner', width: '20%' },
          { key: 'due', label: 'Due', width: '17%', render: (r) => (r.due ? fmtDate(r.due) : '') },
          { key: 'status', label: 'Status', width: '15%' },
        ], doc.actions || [])}`);
    },
  },
  {
    id: 'daily-task-sheet', name: 'Daily Task Sheet', category: 'planning', icon: 'clock',
    description: 'Hour-by-hour daily plan with a top priority and task checklist.',
    fields: [
      T.date('day', 'Date'),
      T.text('preparedBy', 'Name'),
      T.text('topPriority', 'Top priority for today'),
      T.area('notes', 'Notes / reflections', { rows: 2 }),
    ],
    tables: [{
      key: 'schedule', label: 'Daily schedule',
      columns: [
        { key: 'time', label: 'Time', type: 'time', width: '15%' },
        { key: 'task', label: 'Task' },
        { key: 'priority', label: 'Priority', type: 'select', options: ['High', 'Medium', 'Low'], width: '15%' },
        { key: 'done', label: 'Done', type: 'checkbox', width: '10%' },
      ],
      defaults: ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00'].map((time) => ({ time, task: '', priority: 'Medium', done: false })),
    }],
    render(doc) {
      return shell(doc, `
        <h3>Daily task sheet</h3>
        ${metaGrid([['Date', doc.day ? fmtDate(doc.day) : '—'], ['Name', doc.preparedBy]])}
        <div style="border:1px solid #999;padding:8px 10px;margin-bottom:10px"><strong style="font-size:8.5pt">TOP PRIORITY</strong><div style="min-height:22px;padding-top:4px">${esc(doc.topPriority || '')}</div></div>
        ${table([
          { key: 'time', label: 'Time', width: '15%' },
          { key: 'task', label: 'Task' },
          { key: 'priority', label: 'Priority', width: '15%' },
          { key: 'done', label: 'Done', width: '10%', render: (r) => (r.done ? '☑' : '☐') },
        ], doc.schedule || [])}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'weekly-task-planner', name: 'Weekly Task Planner', category: 'planning', icon: 'calendar',
    description: 'Plan key tasks for each day of the week with a focus area.',
    fields: [
      T.date('weekStart', 'Week starting'),
      T.text('preparedBy', 'Name'),
      T.text('focus', 'Weekly focus'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'days', label: 'Daily tasks',
      columns: [
        { key: 'day', label: 'Day', width: '14%' },
        { key: 'tasks', label: 'Tasks for the day' },
        { key: 'done', label: 'Done', type: 'checkbox', width: '10%' },
      ],
      defaults: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day) => ({ day, tasks: '', done: false })),
    }],
    render(doc) {
      return shell(doc, `
        <h3>Weekly task planner</h3>
        ${metaGrid([['Week starting', doc.weekStart ? fmtDate(doc.weekStart) : '—'], ['Name', doc.preparedBy]])}
        <div style="border:1px solid #999;padding:8px 10px;margin-bottom:10px"><strong style="font-size:8.5pt">WEEKLY FOCUS</strong><div style="min-height:22px;padding-top:4px">${esc(doc.focus || '')}</div></div>
        ${table([
          { key: 'day', label: 'Day', width: '14%' },
          { key: 'tasks', label: 'Tasks for the day' },
          { key: 'done', label: 'Done', width: '10%', render: (r) => (r.done ? '☑' : '☐') },
        ], doc.days || [])}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'contact-info-sheet', name: 'Contact Information Sheet', category: 'planning', icon: 'users',
    description: 'Detailed contact sheet with relationship, address and multiple numbers.',
    fields: [
      T.text('title', 'Sheet title', { default: 'Contact information' }),
      T.text('owner', 'Maintained by'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'contacts', label: 'Contacts',
      columns: [
        { key: 'name', label: 'Name', width: '18%' },
        { key: 'relationship', label: 'Relationship', width: '15%' },
        { key: 'phone', label: 'Phone', width: '16%' },
        { key: 'altPhone', label: 'Alt. phone', width: '15%' },
        { key: 'email', label: 'Email', width: '20%' },
        { key: 'address', label: 'Address' },
      ],
      defaults: Array.from({ length: 8 }, () => ({ name: '', relationship: '', phone: '', altPhone: '', email: '', address: '' })),
    }],
    render(doc) {
      return shell(doc, `
        <h3>${esc(doc.title || 'Contact information')}</h3>
        ${metaGrid([['Maintained by', doc.owner], ['Date', doc.docDate ? fmtDate(doc.docDate) : '—']])}
        ${table([
          { key: 'name', label: 'Name', width: '18%' },
          { key: 'relationship', label: 'Relationship', width: '15%' },
          { key: 'phone', label: 'Phone', width: '16%' },
          { key: 'altPhone', label: 'Alt. phone', width: '15%' },
          { key: 'email', label: 'Email', width: '20%' },
          { key: 'address', label: 'Address' },
        ], doc.contacts || [])}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}`);
    },
  },
  {
    id: 'personal-info-form', name: 'Personal Information Form', category: 'planning', icon: 'user',
    description: 'A structured personal details form for records and applications.',
    fields: [
      T.text('fullName', 'Full name'),
      T.date('dateOfBirth', 'Date of birth'),
      T.select('gender', 'Gender', ['Prefer not to say', 'Female', 'Male', 'Other'], { default: 'Prefer not to say' }),
      T.text('nationality', 'Nationality'),
      T.text('email', 'Email'),
      T.text('phone', 'Phone'),
      T.area('address', 'Address', { rows: 2 }),
      T.text('idNumber', 'ID / passport number'),
      T.text('occupation', 'Occupation'),
      T.text('bloodGroup', 'Blood group'),
      T.text('emergencyName', 'Emergency contact name'),
      T.text('emergencyPhone', 'Emergency contact phone'),
      T.text('emergencyRelation', 'Relationship'),
      T.area('notes', 'Additional notes', { rows: 3 }),
    ],
    render(doc) {
      const item = (label, value) => `<div class="info-form-field"><label>${esc(label)}</label>${esc(value || '')}</div>`;
      return shell(doc, `
        <h3>Personal information</h3>
        <div class="info-form-grid">
          ${item('Full name', doc.fullName)}
          ${item('Date of birth', doc.dateOfBirth ? fmtDate(doc.dateOfBirth) : '')}
          ${item('Gender', doc.gender)}
          ${item('Nationality', doc.nationality)}
          ${item('Email', doc.email)}
          ${item('Phone', doc.phone)}
          ${item('Occupation', doc.occupation)}
          ${item('Blood group', doc.bloodGroup)}
          ${item('ID / passport number', doc.idNumber)}
          ${item('Address', doc.address)}
        </div>
        <h3>Emergency contact</h3>
        <div class="info-form-grid">
          ${item('Name', doc.emergencyName)}
          ${item('Relationship', doc.emergencyRelation)}
          ${item('Phone', doc.emergencyPhone)}
          ${item('Date', doc.docDate ? fmtDate(doc.docDate) : '')}
        </div>
        ${doc.notes ? `<h3>Additional notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}
        <div style="margin-top:22px;display:flex;justify-content:space-between;gap:20px;font-size:8.5pt;color:#444">
          <span>I confirm the information above is accurate.<br><br>Signature: ______________________</span>
          <span>Date: ______________</span>
        </div>`);
    },
  },
  {
    id: 'inventory-checklist', name: 'Inventory Checklist', category: 'operations', icon: 'package',
    description: 'Count stock or assets and note condition, quantities and discrepancies.',
    fields: [
      T.text('location', 'Location / room'),
      T.text('countedBy', 'Counted by'),
      T.date('countDate', 'Count date'),
      T.area('notes', 'Notes', { rows: 2 }),
    ],
    tables: [{
      key: 'items', label: 'Inventory items',
      columns: [
        { key: 'item', label: 'Item', width: '24%' },
        { key: 'category', label: 'Category', width: '15%' },
        { key: 'expected', label: 'Expected', type: 'number', width: '10%' },
        { key: 'actual', label: 'Actual', type: 'number', width: '10%' },
        { key: 'condition', label: 'Condition', type: 'select', options: ['Good', 'Fair', 'Damaged', 'Missing'], width: '13%' },
        { key: 'checked', label: 'Checked', type: 'checkbox', width: '9%' },
        { key: 'notes', label: 'Notes' },
      ],
      defaults: Array.from({ length: 10 }, () => ({ item: '', category: '', expected: 0, actual: 0, condition: 'Good', checked: false, notes: '' })),
    }],
    render(doc) {
      const rows = doc.items || [];
      const discrepancy = rows.reduce((acc, row) => acc + (numeric(row.actual) - numeric(row.expected)), 0);
      return shell(doc, `
        <h3>Inventory checklist</h3>
        ${metaGrid([['Location / room', doc.location], ['Counted by', doc.countedBy], ['Count date', doc.countDate ? fmtDate(doc.countDate) : '—'], ['Variance', String(discrepancy)]])}
        ${table([
          { key: 'item', label: 'Item', width: '24%' },
          { key: 'category', label: 'Category', width: '15%' },
          { key: 'expected', label: 'Expected', num: true, width: '10%' },
          { key: 'actual', label: 'Actual', num: true, width: '10%' },
          { key: 'condition', label: 'Condition', width: '13%' },
          { key: 'checked', label: '✓', width: '9%', render: (r) => (r.checked ? '☑' : '☐') },
          { key: 'notes', label: 'Notes' },
        ], rows)}
        ${doc.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(doc.notes)}</p>` : ''}
        ${signatures(['Counted by', 'Verified by'])}`);
    },
  },
  /* --------------------------- Printable calendars ------------------------ */
  {
    id: 'monthly-calendar', name: 'Monthly Calendar', category: 'planning', icon: 'calendar',
    description: 'Classic month grid with writing space in every day, ready for the wall or fridge.',
    fields: [
      ...calendarMonthFields(),
      T.area('notes', 'Notes / focus for the month', { rows: 2 }),
    ],
    render(doc) {
      const { month, year, weekStart, label } = calendarMonthContext(doc);
      return shell(doc, `
        <div class="cal-title">${esc(label)}</div>
        ${calendarMonthGrid(year, month, weekStart)}
        ${doc.notes ? `<div class="cal-notes"><strong>Notes</strong><div style="white-space:pre-line">${esc(doc.notes)}</div></div>` : ''}`);
    },
  },
  {
    id: 'monthly-date-boxes', name: 'Monthly Date-Box Planner', category: 'planning', icon: 'calendar',
    description: 'Two-column date boxes with ruled lines for every day of the month — the printable planner layout.',
    fields: [
      ...calendarMonthFields(),
      T.area('notes', 'Monthly goals', { rows: 2 }),
    ],
    render(doc) {
      const { month, year, label } = calendarMonthContext(doc);
      return shell(doc, `
        <div class="cal-title">${esc(label)} · Daily date boxes</div>
        ${doc.notes ? `<div class="cal-notes"><strong>Monthly goals</strong><div style="white-space:pre-line">${esc(doc.notes)}</div></div>` : ''}
        ${calendarDateBoxes(year, month)}`);
    },
  },
  {
    id: 'weekly-calendar', name: 'Weekly Calendar', category: 'planning', icon: 'calendar',
    description: 'Seven-day calendar spread with a lined column for each day and a focus box.',
    fields: [
      T.date('weekOf', 'Week of'),
      calendarWeekStartOptions(),
      T.area('focus', 'Focus / top priorities', { rows: 2 }),
    ],
    render(doc) {
      const { days, markup } = calendarWeekGrid(doc);
      const range = `${fmtDate(days[0])} – ${fmtDate(days[6])}`;
      return shell(doc, `
        <div class="cal-title">Week of ${esc(range)}</div>
        ${doc.focus ? `<div class="cal-notes"><strong>Focus</strong><div style="white-space:pre-line">${esc(doc.focus)}</div></div>` : ''}
        ${markup}`);
    },
  },
  {
    id: 'yearly-calendar', name: 'Yearly Calendar', category: 'planning', icon: 'calendar',
    description: 'Twelve mini month grids on one landscape sheet for long-range planning.',
    orientation: 'landscape',
    fields: [
      T.number('year', 'Year', { default: () => new Date().getFullYear(), step: '1' }),
      calendarWeekStartOptions(),
    ],
    render(doc) {
      const now = new Date();
      const yearValue = Number(doc.year);
      const year = Number.isInteger(yearValue) && yearValue >= 1900 && yearValue <= 2200 ? yearValue : now.getFullYear();
      const weekStart = String(doc.weekStart) === '0' ? 0 : 1;
      return shell(doc, `
        <div class="cal-title">${year} · Year planner</div>
        <div class="cal-year">
          ${MONTHS.map((name, month) => `<section class="cal-mini-month">
            <div class="cal-mini-title">${esc(name)} ${year}</div>
            ${calendarMonthGrid(year, month, weekStart, { mini: true })}
          </section>`).join('')}
        </div>`);
    },
  },
];

const TEMPLATE_MAP = new Map(TEMPLATES.map((template) => [template.id, template]));

/* -------------------------------------------------------------------------- */
/* Draft state                                                                 */
/* -------------------------------------------------------------------------- */

const printState = {
  templateId: 'invoice',
  category: 'all',
  search: '',
  draft: null,
  previewTimer: null,
};

function resolveFieldDefault(field) {
  if (typeof field.default === 'function') return field.default();
  if (field.default !== undefined) return field.default;
  if (field.type === 'date') return todayISO();
  if (field.type === 'number') return 0;
  if (field.type === 'checkbox') return false;
  if (field.type === 'select') return field.options?.[0] || '';
  return '';
}

function blankValues(template) {
  const values = {};
  template.fields.forEach((field) => { values[field.key] = resolveFieldDefault(field); });
  (template.tables || []).forEach((tableDef) => {
    values[tableDef.key] = (tableDef.defaults || []).map((row) => ({ ...row }));
  });
  return values;
}

function newDraft(templateId) {
  const template = TEMPLATE_MAP.get(templateId) || TEMPLATES[0];
  const values = {
    ...BRAND,
    company: store.setting('userName') && store.setting('userName') !== 'Local user' ? store.setting('userName') : BRAND.company,
    docDate: todayISO(),
    docTitle: template.name,
    orientation: template.orientation || 'portrait',
    ...blankValues(template),
  };
  return { id: null, templateId: template.id, values };
}

function normalizeDraft(record) {
  const template = TEMPLATE_MAP.get(record.templateId) || TEMPLATES[0];
  return {
    id: record.id || null,
    templateId: template.id,
    values: { ...BRAND, ...blankValues(template), ...(record.values || {}), docTitle: record.values?.docTitle || record.name || template.name },
  };
}

/* -------------------------------------------------------------------------- */
/* Rendering helpers                                                           */
/* -------------------------------------------------------------------------- */

function paperMarkup(template, values) {
  return `<div class="paper" data-size="${esc(values.size || 'A4')}" data-orient="${esc(values.orientation || 'portrait')}">${template.render(values)}</div>`;
}

function templateItem(template) {
  return `<button class="template-item ${printState.templateId === template.id ? 'is-active' : ''}" data-template="${template.id}" title="${esc(template.description)}">
    <span class="t-icon">${icon(template.icon, 14)}</span>
    <span style="min-width:0"><strong style="display:block;font-size:11.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(template.name)}</strong><span style="display:block;font-size:10px;color:var(--text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(template.description)}</span></span>
  </button>`;
}

function fieldControl(field, value) {
  const id = `pf-${field.key}`;
  if (field.type === 'textarea') {
    return `<div class="field"><label for="${id}">${esc(field.label)}</label><textarea class="textarea" id="${id}" data-field="${field.key}" rows="${field.rows || 3}">${esc(value)}</textarea></div>`;
  }
  if (field.type === 'select') {
    return `<div class="field"><label for="${id}">${esc(field.label)}</label><select class="select" id="${id}" data-field="${field.key}">${selectOptions(field.options || [], value)}</select></div>`;
  }
  if (field.type === 'checkbox') {
    return `<label class="checkbox" style="margin:4px 0"><input type="checkbox" data-field="${field.key}" ${value ? 'checked' : ''} /><span>${esc(field.label)}</span></label>`;
  }
  return `<div class="field"><label for="${id}">${esc(field.label)}</label><input class="input" id="${id}" type="${field.type}" data-field="${field.key}" value="${esc(value)}" ${field.step ? `step="${field.step}"` : ''} ${field.placeholder ? `placeholder="${esc(field.placeholder)}"` : ''} /></div>`;
}

function tableEditor(tableDef, rows) {
  const columns = tableDef.columns;
  return `<div class="field" style="margin-top:4px">
    <div class="row-between" style="margin-bottom:6px"><label style="margin:0">${esc(tableDef.label)}</label><button class="btn btn-sm" data-add-row="${tableDef.key}">${icon('plus', 13)} Add row</button></div>
    <div class="stack-sm">
      ${rows.map((row, rowIndex) => `<div class="row-input" data-row-wrap="${tableDef.key}-${rowIndex}">
        ${columns.map((col) => {
          if (col.type === 'checkbox') return `<label class="checkbox" style="flex:none"><input type="checkbox" data-table="${tableDef.key}" data-row="${rowIndex}" data-col="${col.key}" ${row[col.key] ? 'checked' : ''} /></label>`;
          if (col.type === 'select') return `<select class="select" style="flex:1" data-table="${tableDef.key}" data-row="${rowIndex}" data-col="${col.key}">${selectOptions(col.options || [], row[col.key])}</select>`;
          return `<input class="input" style="flex:${col.width ? '1' : '2'};min-width:0" type="${col.type || 'text'}" ${col.step ? `step="${col.step}"` : ''} placeholder="${esc(col.label)}" data-table="${tableDef.key}" data-row="${rowIndex}" data-col="${col.key}" value="${esc(row[col.key])}" />`;
        }).join('')}
        <button class="icon-btn sm" data-remove-row="${tableDef.key}" data-row-index="${rowIndex}" aria-label="Remove row" title="Remove row">${icon('x', 13)}</button>
      </div>`).join('')}
    </div>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Main render                                                                 */
/* -------------------------------------------------------------------------- */

export async function renderPrints(view, ctx) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  if (ctx.query.template && TEMPLATE_MAP.has(ctx.query.template)) printState.templateId = ctx.query.template;
  printState.draft = newDraft(printState.templateId);
  if (ctx.query.saved) {
    const saved = store.get('prints', ctx.query.saved);
    if (saved) printState.draft = normalizeDraft(saved);
  }

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('prints', 13)} Office</div>
        <h1>Utility Prints</h1>
        <p class="page-sub">Professional, printable templates for finance, planning, operations and events. Edit, preview and print — everything stays on your device.</p>
      </div>
      <div class="page-actions">
        <button class="btn" data-action="new-draft">${icon('plus', 16)} New</button>
        <button class="btn" data-action="save">${icon('check', 16)} Save</button>
        <button class="btn btn-primary" data-action="print">${icon('prints', 16)} Print / PDF</button>
      </div>
    </div>

    <div class="prints-layout">
      <aside class="template-panel">
        <div class="template-search">
          <div class="input-group">
            <span class="ig-icon">${icon('search', 14)}</span>
            <input class="input" id="template-search" type="search" placeholder="Search templates…" value="${esc(printState.search)}" />
          </div>
        </div>
        <div class="template-cats" id="template-cats">
          <button class="chip ${printState.category === 'all' ? 'is-active' : ''}" data-category="all">All</button>
          ${CATEGORIES.map((cat) => `<button class="chip ${printState.category === cat.id ? 'is-active' : ''}" data-category="${cat.id}">${esc(cat.label)}</button>`).join('')}
        </div>
        <div class="template-list" id="template-list"></div>
      </aside>

      <div class="prints-main">
        <div class="card card-pad">
          <div class="print-config">
            <div class="field"><label for="pc-company">Company / your name</label><input class="input" id="pc-company" data-brand="company" value="${esc(printState.draft.values.company)}" /></div>
            <div class="field"><label for="pc-title">Document title</label><input class="input" id="pc-title" data-brand="docTitle" value="${esc(printState.draft.values.docTitle)}" /></div>
            <div class="field"><label for="pc-number">Document number</label><input class="input" id="pc-number" data-brand="docNumber" value="${esc(printState.draft.values.docNumber)}" placeholder="INV-001" /></div>
            <div class="field"><label for="pc-date">Date</label><input class="input" id="pc-date" type="date" data-brand="docDate" value="${esc(printState.draft.values.docDate)}" /></div>
            <div class="field"><label for="pc-size">Paper size</label><select class="select" id="pc-size" data-brand="size">${selectOptions(['A4', 'A5'], printState.draft.values.size)}</select></div>
            <div class="field"><label for="pc-orient">Orientation</label><select class="select" id="pc-orient" data-brand="orientation">${selectOptions([{ value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }], printState.draft.values.orientation)}</select></div>
            <div class="field"><label for="pc-tagline">Address / tagline</label><input class="input" id="pc-tagline" data-brand="tagline" value="${esc(printState.draft.values.tagline)}" /></div>
            <div class="field"><label for="pc-footer">Footer</label><input class="input" id="pc-footer" data-brand="footer" value="${esc(printState.draft.values.footer)}" /></div>
          </div>
          <div class="row wrap" style="margin-top:12px;gap:14px">
            <label class="checkbox"><input type="checkbox" data-brand="showHeader" ${printState.draft.values.showHeader ? 'checked' : ''} /><span>Show letterhead header</span></label>
            <label class="btn btn-sm" style="cursor:pointer">${icon('upload', 14)} Logo<input type="file" id="pc-logo" accept="image/*" hidden /></label>
            <button class="btn btn-sm" data-action="clear-logo" ${printState.draft.values.logo ? '' : 'disabled'}>${icon('x', 14)} Remove logo</button>
            <span class="spacer push"></span>
            <span class="tiny subtle" id="draft-status">${printState.draft.id ? 'Editing saved document' : 'Unsaved draft'}</span>
          </div>
        </div>

        <div class="two-col">
          <div class="card">
            <div class="card-head"><h3 id="fields-title">Template details</h3><span class="tiny subtle" id="fields-count"></span></div>
            <div class="card-body print-editor" id="print-fields"></div>
          </div>
          <div class="card">
            <div class="card-head"><h3>Saved documents</h3><button class="icon-btn sm" data-action="refresh-saved" aria-label="Refresh" title="Refresh">${icon('refresh', 14)}</button></div>
            <div class="card-body" id="saved-list"></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h3>Preview</h3>
            <div class="row" style="gap:6px">
              <span class="badge badge-neutral" id="paper-label"></span>
              <button class="btn btn-sm" data-action="print">${icon('prints', 14)} Print</button>
            </div>
          </div>
          <div class="paper-stage" id="paper-stage"></div>
        </div>
      </div>
    </div>`;

  const templateListEl = root.querySelector('#template-list');
  const fieldsEl = root.querySelector('#print-fields');
  const stageEl = root.querySelector('#paper-stage');
  const savedEl = root.querySelector('#saved-list');
  const statusEl = root.querySelector('#draft-status');

  const currentTemplate = () => TEMPLATE_MAP.get(printState.draft.templateId) || TEMPLATES[0];

  const renderTemplateList = () => {
    const q = printState.search.trim();
    const templates = TEMPLATES.filter((template) => {
      if (printState.category !== 'all' && template.category !== printState.category) return false;
      return !q || matchesQuery(`${template.name} ${template.description} ${template.category}`, q);
    });
    templateListEl.innerHTML = templates.length
      ? templates.map(templateItem).join('')
      : `<p class="tiny subtle" style="padding:12px">No templates match your search.</p>`;
  };

  const renderFields = () => {
    const template = currentTemplate();
    root.querySelector('#fields-title').textContent = `${template.name} details`;
    root.querySelector('#fields-count').textContent = pluralize(template.fields.length + (template.tables || []).length, 'section');
    fieldsEl.innerHTML = `
      ${template.fields.map((field) => fieldControl(field, printState.draft.values[field.key])).join('')}
      ${(template.tables || []).map((tableDef) => tableEditor(tableDef, printState.draft.values[tableDef.key] || [])).join('')}`;
  };

  const renderPreview = () => {
    const template = currentTemplate();
    const values = printState.draft.values;
    stageEl.innerHTML = paperMarkup(template, values);
    root.querySelector('#paper-label').textContent = `${values.size || 'A4'} · ${values.orientation === 'landscape' ? 'Landscape' : 'Portrait'}`;
  };

  const refreshPreview = () => {
    clearTimeout(printState.previewTimer);
    printState.previewTimer = setTimeout(renderPreview, 110);
  };

  const renderSaved = () => {
    const saved = store.all('prints').slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    if (!saved.length) {
      savedEl.innerHTML = `<p class="tiny subtle">Nothing saved yet. Edit a template and press <strong>Save</strong> to keep it here.</p>`;
      return;
    }
    savedEl.innerHTML = `<div class="stack-sm">${saved.map((record) => {
      const template = TEMPLATE_MAP.get(record.templateId);
      return `<div class="row" style="gap:8px;padding:8px;border:1px solid var(--border);border-radius:8px">
        <span class="t-icon" style="width:28px;height:28px;border-radius:7px;background:var(--surface-2);display:grid;place-content:center;flex:none">${icon(template?.icon || 'file-text', 14)}</span>
        <button class="btn btn-ghost btn-sm" style="flex:1;min-width:0;justify-content:flex-start;padding:0;height:auto;text-align:left" data-load="${record.id}">
          <span style="min-width:0"><strong style="display:block;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(record.name || template?.name || 'Document')}</strong><span style="display:block;font-size:10px;color:var(--text-3)">${esc(template?.name || '')} · ${esc(fmtRelative(record.updatedAt || record.createdAt))}</span></span>
        </button>
        <button class="icon-btn sm" data-duplicate="${record.id}" aria-label="Duplicate" title="Duplicate">${icon('copy', 13)}</button>
        <button class="icon-btn sm" data-delete-saved="${record.id}" aria-label="Delete" title="Delete">${icon('trash', 13)}</button>
      </div>`;
    }).join('')}</div>`;
  };

  const refreshAll = () => {
    renderTemplateList();
    renderFields();
    renderPreview();
    renderSaved();
    statusEl.textContent = printState.draft.id ? 'Editing saved document' : 'Unsaved draft';
  };

  const selectTemplate = (id) => {
    printState.templateId = id;
    printState.draft = newDraft(id);
    refreshAll();
  };

  const updateBrandInputs = () => {
    root.querySelectorAll('[data-brand]').forEach((input) => {
      const key = input.dataset.brand;
      if (input.type === 'checkbox') input.checked = Boolean(printState.draft.values[key]);
      else input.value = printState.draft.values[key] ?? '';
    });
  };

  const saveDraft = async () => {
    const values = printState.draft.values;
    const template = currentTemplate();
    const name = (values.docTitle || template.name).trim();
    try {
      const record = await store.save('prints', {
        id: printState.draft.id || undefined,
        templateId: template.id,
        name,
        values: JSON.parse(JSON.stringify(values)),
      });
      printState.draft.id = record.id;
      await store.logActivity('prints', 'saved', `Saved print document “${name}”`);
      toast(`“${name}” saved.`, { type: 'success' });
      renderSaved();
      statusEl.textContent = 'Editing saved document';
    } catch (error) {
      toastError(error);
    }
  };

  const printDocument = () => {
    const template = currentTemplate();
    const values = printState.draft.values;
    const size = values.size || 'A4';
    const orientation = values.orientation === 'landscape' ? 'landscape' : 'portrait';
    const printRoot = document.getElementById('print-root');
    if (!printRoot) return;
    printRoot.innerHTML = `<style>@media print { @page { size: ${size} ${orientation}; margin: 0; } }</style>${paperMarkup(template, values)}`;
    const cleanup = () => {
      printRoot.innerHTML = '';
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    toast('Opening the print dialog — choose “Save as PDF” to export.', { type: 'info', duration: 2600 });
    setTimeout(() => {
      try { window.print(); } catch (error) { toastError(error); cleanup(); }
    }, 80);
  };

  const loadSaved = (id) => {
    const record = store.get('prints', id);
    if (!record) { toast('This saved document no longer exists.', { type: 'warning' }); return; }
    printState.templateId = record.templateId;
    printState.draft = normalizeDraft(record);
    updateBrandInputs();
    refreshAll();
    toast(`Loaded “${record.name || 'document'}”.`, { type: 'info' });
  };

  const removeSaved = async (id) => {
    const record = store.get('prints', id);
    if (!record) return;
    const ok = await confirmDialog({ title: 'Delete saved document?', message: `“${escapeHtml(record.name || 'Document')}” will be removed. This cannot be undone.`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    await store.remove('prints', id);
    if (printState.draft.id === id) printState.draft.id = null;
    renderSaved();
    statusEl.textContent = printState.draft.id ? 'Editing saved document' : 'Unsaved draft';
    toast('Saved document deleted.', { type: 'success' });
  };

  const duplicateSaved = async (id) => {
    const record = store.get('prints', id);
    if (!record) return;
    const copy = await store.save('prints', {
      templateId: record.templateId,
      name: `${record.name || 'Document'} (copy)`,
      values: { ...record.values, docTitle: `${record.values?.docTitle || record.name || 'Document'} (copy)` },
    });
    printState.draft = normalizeDraft(copy);
    updateBrandInputs();
    refreshAll();
    toast('Saved document duplicated.', { type: 'success' });
  };

  /* -------------------------------- events -------------------------------- */

  const onClick = async (event) => {
    const templateBtn = event.target.closest('[data-template]');
    if (templateBtn) { selectTemplate(templateBtn.dataset.template); return; }

    const catBtn = event.target.closest('[data-category]');
    if (catBtn) {
      printState.category = catBtn.dataset.category;
      root.querySelectorAll('[data-category]').forEach((btn) => btn.classList.toggle('is-active', btn === catBtn));
      renderTemplateList();
      return;
    }

    if (event.target.closest('[data-action="new-draft"]')) { selectTemplate(printState.templateId); return; }
    if (event.target.closest('[data-action="save"]')) { await saveDraft(); return; }
    if (event.target.closest('[data-action="print"]')) { printDocument(); return; }
    if (event.target.closest('[data-action="refresh-saved"]')) { renderSaved(); toast('Saved documents refreshed.', { type: 'info' }); return; }
    if (event.target.closest('[data-action="clear-logo"]')) {
      printState.draft.values.logo = '';
      renderPreview();
      toast('Logo removed.', { type: 'info' });
      return;
    }

    const addRow = event.target.closest('[data-add-row]');
    if (addRow) {
      const key = addRow.dataset.addRow;
      const tableDef = currentTemplate().tables?.find((table) => table.key === key);
      if (!tableDef) return;
      const row = {};
      tableDef.columns.forEach((col) => { row[col.key] = col.type === 'number' ? 0 : col.type === 'checkbox' ? false : ''; });
      printState.draft.values[key] = [...(printState.draft.values[key] || []), row];
      renderFields();
      refreshPreview();
      return;
    }

    const removeRow = event.target.closest('[data-remove-row]');
    if (removeRow) {
      const key = removeRow.dataset.removeRow;
      const index = Number(removeRow.dataset.rowIndex);
      printState.draft.values[key] = (printState.draft.values[key] || []).filter((_, i) => i !== index);
      renderFields();
      refreshPreview();
      return;
    }

    const loadBtn = event.target.closest('[data-load]');
    if (loadBtn) { loadSaved(loadBtn.dataset.load); return; }
    const deleteBtn = event.target.closest('[data-delete-saved]');
    if (deleteBtn) { await removeSaved(deleteBtn.dataset.deleteSaved); return; }
    const duplicateBtn = event.target.closest('[data-duplicate]');
    if (duplicateBtn) { await duplicateSaved(duplicateBtn.dataset.duplicate); return; }
  };

  const onInput = (event) => {
    const brand = event.target.closest('[data-brand]');
    if (brand) {
      const key = brand.dataset.brand;
      printState.draft.values[key] = brand.type === 'checkbox' ? brand.checked : brand.value;
      if (key === 'orientation' || key === 'size') refreshPreview();
      else refreshPreview();
      if (key === 'docTitle') statusEl.textContent = printState.draft.id ? 'Editing saved document · modified' : 'Unsaved draft · modified';
      return;
    }

    const fieldInput = event.target.closest('[data-field]');
    if (fieldInput) {
      printState.draft.values[fieldInput.dataset.field] = fieldInput.type === 'checkbox' ? fieldInput.checked : fieldInput.value;
      refreshPreview();
      return;
    }

    const cell = event.target.closest('[data-table]');
    if (cell) {
      const { table, row, col } = cell.dataset;
      const rows = printState.draft.values[table] || [];
      if (!rows[Number(row)]) return;
      rows[Number(row)][col] = cell.type === 'checkbox' ? cell.checked : cell.value;
      refreshPreview();
    }
  };

  const onChange = (event) => {
    if (event.target.id === 'pc-logo') {
      const file = event.target.files?.[0];
      if (!file) return;
      if (!/^image\//i.test(file.type)) { toast('Choose an image file for the logo.', { type: 'warning' }); return; }
      if (file.size > 1.5 * 1024 * 1024) { toast('Please choose a logo smaller than 1.5 MB.', { type: 'warning' }); return; }
      const reader = new FileReader();
      reader.onload = () => {
        printState.draft.values.logo = String(reader.result || '');
        renderPreview();
        toast('Logo added to the letterhead.', { type: 'success' });
      };
      reader.onerror = () => toast('Could not read that image.', { type: 'error' });
      reader.readAsDataURL(file);
      event.target.value = '';
      return;
    }
    onInput(event);
  };

  const onSearch = (() => {
    let timer;
    return (event) => {
      if (event.target.id !== 'template-search') return;
      clearTimeout(timer);
      const value = event.target.value;
      timer = setTimeout(() => {
        printState.search = value;
        renderTemplateList();
        const search = root.querySelector('#template-search');
        if (search) { search.focus(); search.setSelectionRange(value.length, value.length); }
      }, 140);
    };
  })();

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onSearch);

  refreshAll();

  return () => {
    clearTimeout(printState.previewTimer);
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
    root.removeEventListener('input', onSearch);
    document.getElementById('print-root').innerHTML = '';
  };
}

/* -------------------------------------------------------------------------- */
/* Notifications helper (used by the shell)                                    */
/* -------------------------------------------------------------------------- */

export function printTemplates() {
  return TEMPLATES.map(({ id, name, category, description, icon: iconName }) => ({ id, name, category, description, icon: iconName }));
}
