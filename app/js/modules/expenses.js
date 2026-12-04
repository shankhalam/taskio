/* ==========================================================================
   Taskio — modules/expenses.js
   Expense Tracker: income & expenses, multiple accounts, monthly budgets,
   recurring entries, charts, reports and CSV / Excel / PDF export.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import {
  $, $$, escapeHtml, fmtDate, fmtMoney, fmtNumber, todayISO, addDays, addMonths,
  parseDate, toISODate, matchesQuery, sum, uid, sortBy, downloadText, fmtBytes,
} from '../core/utils.js';
import {
  openModal, confirmDialog, toast, toastError, emptyState, formValues,
  validateRequired, selectOptions, field, promptDialog,
} from '../core/ui.js';
import { barChart, donutChart, chartColor } from '../core/charts.js';
import { exportCSV } from '../core/backup.js';

const DEFAULT_CATEGORIES = [
  'Food & Dining', 'Groceries', 'Transport', 'Housing', 'Utilities', 'Shopping',
  'Health', 'Entertainment', 'Education', 'Travel', 'Subscriptions', 'Salary',
  'Freelance', 'Investment', 'Gifts', 'Other',
];
const METHODS = ['Cash', 'Debit card', 'Credit card', 'Bank transfer', 'Mobile wallet', 'Other'];
const RECURRING = [
  { value: 'none', label: 'One-time' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
];

const state = {
  tab: 'overview',
  search: '',
  type: '',
  category: '',
  account: '',
  month: new Date().toISOString().slice(0, 7),
  budgetMonth: new Date().toISOString().slice(0, 7),
};
let recurringChecked = false;

const categories = () => [...new Set([...DEFAULT_CATEGORIES, ...store.all('expenses').map((x) => x.category).filter(Boolean)])].sort();
const accounts = () => store.all('accounts');

function accountName(id) {
  return store.get('accounts', id)?.name || 'Unassigned';
}

function periodMonth(date = new Date()) {
  return date.toISOString().slice(0, 7);
}

function inMonth(transaction, month) {
  return String(transaction.date || '').startsWith(month);
}

function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function advance(dateKey, recurring) {
  const date = parseDate(dateKey) || new Date();
  if (recurring === 'weekly') return toISODate(addDays(date, 7));
  if (recurring === 'monthly') return toISODate(addMonths(date, 1));
  if (recurring === 'yearly') return toISODate(addMonths(date, 12));
  return toISODate(date);
}

/** Create due occurrences of recurring transactions once per session. */
async function ensureRecurring() {
  if (recurringChecked) return;
  recurringChecked = true;
  const today = todayISO();
  const recurring = store.all('expenses').filter((x) => x.recurring && x.recurring !== 'none');
  for (const template of recurring) {
    let last = template.lastGenerated || template.date;
    let guard = 0;
    while (last && advance(last, template.recurring) <= today && guard < 24) {
      const nextDate = advance(last, template.recurring);
      await store.save('expenses', {
        ...template,
        id: uid(),
        date: nextDate,
        recurring: 'none',
        recurringSource: template.id,
        lastGenerated: null,
        notes: template.notes ? `${template.notes} (recurring)` : 'Recurring entry',
      });
      last = nextDate;
      guard += 1;
    }
    if (last !== (template.lastGenerated || template.date)) {
      await store.save('expenses', { ...template, lastGenerated: last });
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Aggregations                                                                */
/* -------------------------------------------------------------------------- */

function totals(list) {
  return {
    income: sum(list.filter((x) => x.type === 'income'), (x) => x.amount),
    expense: sum(list.filter((x) => x.type !== 'income'), (x) => x.amount),
  };
}

function accountBalance(account) {
  const list = store.all('expenses').filter((x) => x.accountId === account.id);
  const { income, expense } = totals(list);
  return Number(account.openingBalance || 0) + income - expense;
}

function totalBalance() {
  return accounts().reduce((acc, account) => acc + accountBalance(account), 0);
}

function budgetSpent(category, month) {
  return sum(store.all('expenses').filter((x) => x.type !== 'income' && x.category === category && inMonth(x, month)), (x) => x.amount);
}

export function budgetAlerts() {
  const month = periodMonth();
  return store.all('budgets').filter((b) => b.month === month).map((budget) => {
    const spent = budgetSpent(budget.category, month);
    return { ...budget, spent, over: spent > Number(budget.amount), percent: Number(budget.amount) ? (spent / Number(budget.amount)) * 100 : 0 };
  }).filter((b) => b.over);
}

function lastMonths(count = 6) {
  const months = [];
  const now = new Date();
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({ key: periodMonth(d), label: d.toLocaleDateString(undefined, { month: 'short' }) });
  }
  return months;
}

/* -------------------------------------------------------------------------- */
/* Render                                                                      */
/* -------------------------------------------------------------------------- */

export async function renderExpenses(view, ctx) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  await ensureRecurring();
  state.search = ctx.query.q || '';
  if (ctx.query.new === '1') setTimeout(() => openTransactionEditor(null, renderAll), 120);

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('wallet', 13)} Personal</div>
        <h1>Expense Tracker</h1>
        <p class="page-sub">Understand where your money goes with accounts, budgets, trends and exportable reports.</p>
      </div>
      <div class="page-actions">
        <button class="btn" data-action="export">${icon('download', 16)} Export</button>
        <button class="btn" data-action="accounts">${icon('credit-card', 16)} Accounts</button>
        <button class="btn btn-primary" data-action="new-transaction">${icon('plus', 16)} Add transaction</button>
      </div>
    </div>

    <div class="stat-grid" id="exp-stats"></div>

    <div class="tabs" id="exp-tabs" style="margin-top:20px">
      <button class="tab" data-tab="overview">Overview</button>
      <button class="tab" data-tab="transactions">Transactions</button>
      <button class="tab" data-tab="budgets">Budgets</button>
      <button class="tab" data-tab="accounts">Accounts</button>
    </div>
    <div id="exp-content"></div>`;

  const statsEl = root.querySelector('#exp-stats');
  const contentEl = root.querySelector('#exp-content');

  const renderStats = () => {
    const month = periodMonth();
    const monthList = store.all('expenses').filter((x) => inMonth(x, month));
    const { income, expense } = totals(monthList);
    const rate = income > 0 ? Math.round(((income - expense) / income) * 100) : 0;
    statsEl.innerHTML = `
      <div class="card stat"><div class="stat-top"><span class="stat-label">Total balance</span><span class="stat-icon">${icon('wallet', 17)}</span></div><div class="stat-value">${fmtMoney(totalBalance())}</div><div class="stat-meta">${accounts().length} accounts</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Income this month</span><span class="stat-icon green">${icon('trending-up', 17)}</span></div><div class="stat-value text-success">${fmtMoney(income)}</div><div class="stat-meta">${monthList.filter((x) => x.type === 'income').length} deposits</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Spent this month</span><span class="stat-icon red">${icon('trending-down', 17)}</span></div><div class="stat-value">${fmtMoney(expense)}</div><div class="stat-meta">${monthList.filter((x) => x.type !== 'income').length} transactions</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Savings rate</span><span class="stat-icon ${rate >= 20 ? 'green' : 'amber'}">${icon('target', 17)}</span></div><div class="stat-value">${income ? `${rate}%` : '—'}</div><div class="stat-meta">${income - expense >= 0 ? 'Surplus' : 'Deficit'} ${fmtMoney(Math.abs(income - expense))}</div></div>`;
  };

  const renderTabs = () => {
    root.querySelectorAll('#exp-tabs .tab').forEach((tab) => tab.classList.toggle('is-active', tab.dataset.tab === state.tab));
  };

  /* -------------------------------- overview ------------------------------ */

  const renderOverview = () => {
    const month = periodMonth();
    const monthList = store.all('expenses').filter((x) => inMonth(x, month));
    const { income, expense } = totals(monthList);
    const months = lastMonths(6);
    const incomeSeries = months.map((m) => totals(store.all('expenses').filter((x) => inMonth(x, m.key))).income);
    const expenseSeries = months.map((m) => totals(store.all('expenses').filter((x) => inMonth(x, m.key))).expense);
    const catMap = {};
    monthList.filter((x) => x.type !== 'income').forEach((x) => {
      const key = x.category || 'Uncategorised';
      catMap[key] = (catMap[key] || 0) + Number(x.amount || 0);
    });
    const catItems = Object.entries(catMap).sort((a, b) => b[1] - a[1]).slice(0, 7).map(([label, value], i) => ({ label, value, color: chartColor(i) }));
    const budgets = store.all('budgets').filter((b) => b.month === month);
    const recent = sortBy(store.all('expenses'), (x) => `${x.date}${x.createdAt}`, 'desc').slice(0, 7);
    const alerts = budgetAlerts();

    contentEl.innerHTML = `
      <div class="two-col">
        <div class="stack">
          <div class="card">
            <div class="card-head"><h3>Income vs expenses · last 6 months</h3><span class="badge ${income >= expense ? 'badge-success' : 'badge-danger'}">${income >= expense ? 'Surplus' : 'Deficit'} ${fmtMoney(Math.abs(income - expense))}</span></div>
            <div class="card-body">
              ${barChart({
                labels: months.map((m) => m.label),
                series: [
                  { name: 'Income', values: incomeSeries, color: '#0f9d76' },
                  { name: 'Expenses', values: expenseSeries, color: '#e14b76' },
                ],
                format: (v) => fmtMoney(v).replace(/\.00$/, ''),
                height: 230,
              })}
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h3>Recent transactions</h3><button class="btn btn-sm btn-ghost" data-tab="transactions">View all →</button></div>
            ${recent.length ? `<div>${recent.map(transactionRow).join('')}</div>` : emptyState({ iconName: 'receipt', title: 'No transactions yet', text: 'Record your first income or expense to see reports.', action: '<button class="btn btn-sm btn-primary" data-action="new-transaction">Add transaction</button>' })}
          </div>
        </div>
        <div class="stack">
          <div class="card">
            <div class="card-head"><h3>Spending by category</h3><span class="tiny subtle">${monthLabel(month)}</span></div>
            <div class="card-body">
              ${catItems.length ? donutChart({ items: catItems, size: 150, thickness: 16, centerValue: fmtMoney(expense).replace(/\.00$/, ''), centerLabel: 'spent', format: (v) => fmtMoney(v) }) : `<p class="muted small">No expenses this month.</p>`}
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h3>Budgets</h3><button class="btn btn-sm btn-ghost" data-tab="budgets">Manage</button></div>
            <div class="card-body">
              ${alerts.length ? `<div class="badge badge-danger" style="margin-bottom:10px">${icon('alert', 12)} ${alerts.length} budget${alerts.length > 1 ? 's' : ''} exceeded</div>` : ''}
              ${budgets.length ? budgets.slice(0, 5).map((budget) => {
                const spent = budgetSpent(budget.category, month);
                const percent = Number(budget.amount) ? Math.min(100, (spent / Number(budget.amount)) * 100) : 0;
                return `<div class="budget-row">
                  <div class="budget-top"><strong>${escapeHtml(budget.category)}</strong><span>${fmtMoney(spent)} / ${fmtMoney(budget.amount)}</span></div>
                  <div class="progress ${percent >= 100 ? 'danger' : percent >= 80 ? 'warning' : ''}"><span style="width:${percent}%"></span></div>
                </div>`;
              }).join('') : `<p class="muted small">No budgets set for ${monthLabel(month)}.</p><button class="btn btn-sm btn-soft" data-tab="budgets" style="margin-top:8px">Create a budget</button>`}
            </div>
          </div>
        </div>
      </div>`;
  };

  /* ------------------------------ transactions ---------------------------- */

  const filteredTransactions = () => {
    let list = [...store.all('expenses')];
    if (state.month !== 'all') list = list.filter((x) => inMonth(x, state.month));
    if (state.type) list = list.filter((x) => (state.type === 'income' ? x.type === 'income' : x.type !== 'income'));
    if (state.category) list = list.filter((x) => x.category === state.category);
    if (state.account) list = list.filter((x) => x.accountId === state.account);
    if (state.search) list = list.filter((x) => matchesQuery(`${x.description || ''} ${x.category || ''} ${x.notes || ''} ${x.method || ''}`, state.search));
    return sortBy(list, (x) => `${x.date} ${x.createdAt || ''}`, 'desc');
  };

  const transactionRow = (tx) => {
    const income = tx.type === 'income';
    return `<div class="item-row">
      <span class="tx-icon ${income ? 'income' : ''}">${icon(income ? 'trending-up' : 'trending-down', 16)}</span>
      <div class="item-main">
        <div class="item-title">${escapeHtml(tx.description || tx.category || 'Transaction')}${tx.recurring && tx.recurring !== 'none' ? ` <span class="subtle" title="Recurring">${icon('repeat', 11)}</span>` : ''}</div>
        <div class="item-meta">
          <span class="meta">${icon('calendar', 12)}${escapeHtml(fmtDate(tx.date))}</span>
          <span class="meta">${escapeHtml(tx.category || 'Uncategorised')}</span>
          <span class="meta">${escapeHtml(accountName(tx.accountId))}</span>
          ${tx.method ? `<span class="meta">${escapeHtml(tx.method)}</span>` : ''}
        </div>
      </div>
      <div class="row-actions">
        <span class="money ${income ? 'income' : ''}">${income ? '+' : '−'}${fmtMoney(tx.amount)}</span>
        <button class="icon-btn sm" data-edit-tx="${tx.id}" aria-label="Edit transaction">${icon('edit', 15)}</button>
        <button class="icon-btn sm danger" data-delete-tx="${tx.id}" aria-label="Delete transaction">${icon('trash', 15)}</button>
      </div>
    </div>`;
  };

  const renderTransactions = () => {
    const list = filteredTransactions();
    const { income, expense } = totals(list);
    contentEl.innerHTML = `
      <div class="card" style="overflow:hidden">
        <div class="toolbar">
          <div class="input-group" style="max-width:280px">
            <span class="ig-icon">${icon('search', 15)}</span>
            <input class="input" id="tx-search" type="search" placeholder="Search transactions…" value="${escapeHtml(state.search)}" />
          </div>
          <select class="select filter-select" id="tx-type">
            ${selectOptions([{ value: '', label: 'All types' }, { value: 'expense', label: 'Expenses' }, { value: 'income', label: 'Income' }], state.type)}
          </select>
          <select class="select filter-select" id="tx-category">
            ${selectOptions([{ value: '', label: 'All categories' }, ...categories().map((c) => ({ value: c, label: c }))], state.category)}
          </select>
          <select class="select filter-select" id="tx-account">
            ${selectOptions([{ value: '', label: 'All accounts' }, ...accounts().map((a) => ({ value: a.id, label: a.name }))], state.account)}
          </select>
          <input class="input filter-select" type="month" id="tx-month" value="${state.month === 'all' ? '' : state.month}" style="width:140px" aria-label="Filter by month" />
          <button class="chip ${state.month === 'all' ? 'is-active' : ''}" data-action="all-time">All time</button>
          <span class="spacer"></span>
          <span class="result-count">${list.length} records</span>
        </div>
        <div class="table-wrap">
          ${list.length ? `<table class="table">
            <thead><tr><th>Date</th><th>Description</th><th>Category</th><th>Account</th><th>Method</th><th class="num">Amount</th><th></th></tr></thead>
            <tbody>${list.map((tx) => `<tr>
              <td class="nowrap">${escapeHtml(fmtDate(tx.date))}</td>
              <td><span class="row" style="gap:6px">${tx.recurring && tx.recurring !== 'none' ? `<span title="Recurring">${icon('repeat', 12)}</span>` : ''}<span class="truncate">${escapeHtml(tx.description || '—')}</span></span>${tx.notes ? `<div class="tiny subtle truncate">${escapeHtml(tx.notes)}</div>` : ''}</td>
              <td><span class="chip" style="height:20px;font-size:10px">${escapeHtml(tx.category || 'Uncategorised')}</span></td>
              <td>${escapeHtml(accountName(tx.accountId))}</td>
              <td>${escapeHtml(tx.method || '—')}</td>
              <td class="num"><span class="money ${tx.type === 'income' ? 'income' : ''}">${tx.type === 'income' ? '+' : '−'}${fmtMoney(tx.amount)}</span></td>
              <td><div class="cell-actions">
                <button class="icon-btn sm" data-edit-tx="${tx.id}" aria-label="Edit">${icon('edit', 14)}</button>
                <button class="icon-btn sm danger" data-delete-tx="${tx.id}" aria-label="Delete">${icon('trash', 14)}</button>
              </div></td>
            </tr>`).join('')}</tbody>
          </table>` : emptyState({ iconName: 'receipt', title: 'No transactions match', text: 'Adjust the filters or add a new transaction.', action: '<button class="btn btn-sm btn-primary" data-action="new-transaction">Add transaction</button>' })}
        </div>
        <div class="card-foot row-between">
          <span class="small muted">Income <strong class="text-success">${fmtMoney(income)}</strong> · Expenses <strong>${fmtMoney(expense)}</strong></span>
          <span class="small strong">Net ${fmtMoney(income - expense)}</span>
        </div>
      </div>`;
  };

  /* --------------------------------- budgets ------------------------------ */

  const renderBudgets = () => {
    const month = state.budgetMonth;
    const monthBudgets = store.all('budgets').filter((b) => b.month === month);
    const monthExpenses = store.all('expenses').filter((x) => x.type !== 'income' && inMonth(x, month));
    const totalSpent = sum(monthExpenses, (x) => x.amount);
    const totalBudget = sum(monthBudgets, (b) => b.amount);
    contentEl.innerHTML = `
      <div class="card" style="overflow:hidden">
        <div class="toolbar">
          <input class="input filter-select" type="month" id="budget-month" value="${month}" style="width:150px" aria-label="Budget month" />
          <span class="small muted">${monthBudgets.length} budgets · ${fmtMoney(totalSpent)} spent of ${fmtMoney(totalBudget)}</span>
          <span class="spacer"></span>
          <button class="btn btn-sm btn-primary" data-action="new-budget">${icon('plus', 14)} Add budget</button>
        </div>
        <div class="card-body">
          ${monthBudgets.length ? `<div class="stack">${monthBudgets.map((budget) => {
            const spent = budgetSpent(budget.category, month);
            const amount = Number(budget.amount) || 0;
            const percent = amount ? Math.min(100, (spent / amount) * 100) : 0;
            const remaining = amount - spent;
            return `<div class="budget-row" style="padding:12px 0">
              <div class="budget-top">
                <strong>${escapeHtml(budget.category)}</strong>
                <span>${fmtMoney(spent)} of ${fmtMoney(amount)} <span class="badge ${remaining >= 0 ? 'badge-success' : 'badge-danger'}" style="margin-left:6px">${remaining >= 0 ? `${fmtMoney(remaining)} left` : `${fmtMoney(Math.abs(remaining))} over`}</span></span>
              </div>
              <div class="progress ${percent >= 100 ? 'danger' : percent >= 80 ? 'warning' : 'success'}"><span style="width:${percent}%"></span></div>
              <div class="row" style="justify-content:flex-end;gap:2px">
                <button class="icon-btn sm" data-edit-budget="${budget.id}" aria-label="Edit budget">${icon('edit', 13)}</button>
                <button class="icon-btn sm danger" data-delete-budget="${budget.id}" aria-label="Delete budget">${icon('trash', 13)}</button>
              </div>
            </div>`;
          }).join('')}</div>` : emptyState({ iconName: 'target', title: 'No budgets for this month', text: 'Set spending limits per category to keep your finances on track.', action: '<button class="btn btn-sm btn-primary" data-action="new-budget">Create budget</button>' })}
        </div>
      </div>`;
  };

  /* --------------------------------- accounts ----------------------------- */

  const renderAccounts = () => {
    contentEl.innerHTML = `
      <div class="grid grid-auto">
        ${accounts().map((account) => {
          const balance = accountBalance(account);
          const txCount = store.all('expenses').filter((x) => x.accountId === account.id).length;
          return `<div class="card card-pad">
            <div class="row-between">
              <span class="stat-icon" style="background:color-mix(in srgb, ${account.color || 'var(--accent)'} 15%, transparent);color:${account.color || 'var(--accent)'}">${icon(account.type === 'cash' ? 'banknote' : 'credit-card', 18)}</span>
              <div class="row" style="gap:0">
                <button class="icon-btn sm" data-edit-account="${account.id}" aria-label="Edit account">${icon('edit', 14)}</button>
                <button class="icon-btn sm danger" data-delete-account="${account.id}" aria-label="Delete account">${icon('trash', 14)}</button>
              </div>
            </div>
            <div style="margin-top:12px"><div class="stat-label">${escapeHtml(account.type || 'account')}</div><div class="stat-value">${fmtMoney(balance)}</div></div>
            <div class="stat-meta">${escapeHtml(account.name)} · ${txCount} transactions</div>
          </div>`;
        }).join('')}
        <button class="card card-pad" data-action="new-account" style="border-style:dashed;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:var(--text-3);min-height:150px">
          ${icon('plus', 20)}<span class="small">Add account</span>
        </button>
      </div>`;
  };

  const renderAll = () => {
    renderStats();
    renderTabs();
    if (state.tab === 'transactions') renderTransactions();
    else if (state.tab === 'budgets') renderBudgets();
    else if (state.tab === 'accounts') renderAccounts();
    else renderOverview();
  };

  renderAll();

  /* -------------------------------- events -------------------------------- */

  const onClick = async (event) => {
    const tab = event.target.closest('[data-tab]');
    if (tab) { state.tab = tab.dataset.tab; renderAll(); return; }
    if (event.target.closest('[data-action="new-transaction"]')) { openTransactionEditor(null, renderAll); return; }
    if (event.target.closest('[data-action="accounts"]')) { state.tab = 'accounts'; renderAll(); return; }
    if (event.target.closest('[data-action="export"]')) { openExport(); return; }
    if (event.target.closest('[data-action="all-time"]')) {
      state.month = 'all';
      renderTransactions();
      return;
    }
    if (event.target.closest('[data-action="new-account"]')) { openAccountEditor(null, renderAll); return; }
    if (event.target.closest('[data-action="new-budget"]')) { openBudgetEditor(null, state.budgetMonth, renderAll); return; }

    const editTx = event.target.closest('[data-edit-tx]');
    if (editTx) { openTransactionEditor(store.get('expenses', editTx.dataset.editTx), renderAll); return; }
    const delTx = event.target.closest('[data-delete-tx]');
    if (delTx) {
      const tx = store.get('expenses', delTx.dataset.deleteTx);
      const ok = await confirmDialog({ title: 'Delete this transaction?', message: `“${escapeHtml(tx.description || tx.category)}” (${fmtMoney(tx.amount)}) will be permanently removed.`, confirmText: 'Delete', danger: true });
      if (!ok) return;
      await store.remove('expenses', tx.id);
      toast('Transaction deleted.', { type: 'success' });
      renderAll();
      return;
    }
    const editAccount = event.target.closest('[data-edit-account]');
    if (editAccount) { openAccountEditor(store.get('accounts', editAccount.dataset.editAccount), renderAll); return; }
    const delAccount = event.target.closest('[data-delete-account]');
    if (delAccount) {
      const account = store.get('accounts', delAccount.dataset.deleteAccount);
      const count = store.all('expenses').filter((x) => x.accountId === account.id).length;
      if (accounts().length <= 1) { toast('Keep at least one account.', { type: 'warning' }); return; }
      const ok = await confirmDialog({
        title: `Delete “${escapeHtml(account.name)}”?`,
        message: count ? `${count} transactions will be moved to another account.` : 'This account has no transactions.',
        confirmText: 'Delete account', danger: true,
      });
      if (!ok) return;
      const fallback = accounts().find((a) => a.id !== account.id);
      for (const tx of store.all('expenses').filter((x) => x.accountId === account.id)) {
        await store.save('expenses', { ...tx, accountId: fallback.id });
      }
      await store.remove('accounts', account.id);
      toast('Account deleted.', { type: 'success' });
      renderAll();
      return;
    }
    const editBudget = event.target.closest('[data-edit-budget]');
    if (editBudget) { openBudgetEditor(store.get('budgets', editBudget.dataset.editBudget), state.budgetMonth, renderAll); return; }
    const delBudget = event.target.closest('[data-delete-budget]');
    if (delBudget) {
      const budget = store.get('budgets', delBudget.dataset.deleteBudget);
      const ok = await confirmDialog({ title: 'Delete this budget?', message: `The ${escapeHtml(budget.category)} budget will be removed. Transactions are not affected.`, confirmText: 'Delete', danger: true });
      if (!ok) return;
      await store.remove('budgets', budget.id);
      toast('Budget deleted.', { type: 'success' });
      renderAll();
    }
  };

  const onInput = (() => {
    let timer;
    return (event) => {
      if (event.target.id !== 'tx-search') return;
      clearTimeout(timer);
      const value = event.target.value;
      timer = setTimeout(() => { state.search = value; renderTransactions(); }, 150);
    };
  })();

  const onChange = (event) => {
    if (event.target.id === 'tx-type') { state.type = event.target.value; renderTransactions(); }
    if (event.target.id === 'tx-category') { state.category = event.target.value; renderTransactions(); }
    if (event.target.id === 'tx-account') { state.account = event.target.value; renderTransactions(); }
    if (event.target.id === 'tx-month') { state.month = event.target.value || 'all'; renderTransactions(); }
    if (event.target.id === 'budget-month') { state.budgetMonth = event.target.value || periodMonth(); renderBudgets(); }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);

  const unsubscribe = store.on('change', (payload) => {
    if (['expenses', 'accounts', 'budgets'].includes(payload.store)) renderAll();
  });

  return () => {
    unsubscribe();
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
  };

  /* -------------------------------- export -------------------------------- */

  function openExport() {
    const handle = openModal({
      title: 'Export financial records',
      subtitle: 'Choose a format for your transactions.',
      size: 'sm',
      body: `<div class="stack-sm">
        <button class="btn" data-export="csv" style="justify-content:flex-start">${icon('file-spreadsheet', 16)} CSV (.csv)</button>
        <button class="btn" data-export="xls" style="justify-content:flex-start">${icon('file-spreadsheet', 16)} Excel-compatible (.xls)</button>
        <button class="btn" data-export="pdf" style="justify-content:flex-start">${icon('prints', 16)} PDF report / Print</button>
      </div>
      <p class="hint" style="margin-top:10px">Exports include all transactions. PDF uses the currently selected month.</p>`,
      footer: '<button class="btn" data-close>Close</button>',
    });
    handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
    handle.body.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-export]');
      if (!btn) return;
      const list = sortBy(store.all('expenses'), (x) => x.date, 'asc');
      if (!list.length) { toast('There are no transactions to export.', { type: 'info' }); return; }
      if (btn.dataset.export === 'csv') {
        exportCSV(`taskio-expenses-${todayISO()}.csv`, list, [
          { label: 'Date', value: (x) => x.date },
          { label: 'Type', value: (x) => x.type },
          { label: 'Description', value: (x) => x.description || '' },
          { label: 'Category', value: (x) => x.category || '' },
          { label: 'Account', value: (x) => accountName(x.accountId) },
          { label: 'Method', value: (x) => x.method || '' },
          { label: 'Amount', value: (x) => x.amount },
          { label: 'Notes', value: (x) => x.notes || '' },
          { label: 'Recurring', value: (x) => x.recurring || 'none' },
        ]);
        toast('CSV exported.', { type: 'success' });
      } else if (btn.dataset.export === 'xls') {
        const rows = list.map((x) => `<tr><td>${escapeHtml(x.date)}</td><td>${escapeHtml(x.type)}</td><td>${escapeHtml(x.description || '')}</td><td>${escapeHtml(x.category || '')}</td><td>${escapeHtml(accountName(x.accountId))}</td><td>${escapeHtml(x.method || '')}</td><td>${x.amount}</td></tr>`).join('');
        const html = `<html><head><meta charset="utf-8"></head><body><table border="1"><tr><th>Date</th><th>Type</th><th>Description</th><th>Category</th><th>Account</th><th>Method</th><th>Amount</th></tr>${rows}</table></body></html>`;
        downloadText(html, `taskio-expenses-${todayISO()}.xls`, 'application/vnd.ms-excel');
        toast('Excel-compatible file exported.', { type: 'success' });
      } else {
        printReport(state.month);
      }
      handle.close();
    });
  }

  function printReport(month) {
    const list = month === 'all' ? store.all('expenses') : store.all('expenses').filter((x) => inMonth(x, month));
    const { income, expense } = totals(list);
    const printRoot = $('#print-root');
    printRoot.innerHTML = `<div class="paper" data-size="A4">
      <div class="paper-head">
        <div class="paper-head-text"><div class="paper-company">Expense Report</div><div class="paper-doc-title">${escapeHtml(month === 'all' ? 'All transactions' : monthLabel(month))}</div></div>
        <div class="paper-meta">Taskio<br>${escapeHtml(fmtDate(new Date()))}</div>
      </div>
      <table>
        <thead><tr><th>Date</th><th>Description</th><th>Category</th><th>Account</th><th style="text-align:right">Amount</th></tr></thead>
        <tbody>${list.map((x) => `<tr><td>${escapeHtml(fmtDate(x.date))}</td><td>${escapeHtml(x.description || '—')}</td><td>${escapeHtml(x.category || '—')}</td><td>${escapeHtml(accountName(x.accountId))}</td><td style="text-align:right">${x.type === 'income' ? '+' : '−'}${escapeHtml(fmtMoney(x.amount))}</td></tr>`).join('')}</tbody>
      </table>
      <p style="margin-top:12px;font-size:10pt"><strong>Income:</strong> ${escapeHtml(fmtMoney(income))} &nbsp; <strong>Expenses:</strong> ${escapeHtml(fmtMoney(expense))} &nbsp; <strong>Net:</strong> ${escapeHtml(fmtMoney(income - expense))}</p>
      <div class="paper-foot"><span>Generated by Taskio · Local data</span><span>${escapeHtml(fmtDate(new Date()))}</span></div>
    </div>`;
    const cleanup = () => { printRoot.innerHTML = ''; window.removeEventListener('afterprint', cleanup); };
    window.addEventListener('afterprint', cleanup);
    setTimeout(() => window.print(), 80);
  }
}

/* -------------------------------------------------------------------------- */
/* Transaction editor                                                          */
/* -------------------------------------------------------------------------- */

function openTransactionEditor(existing = null, onChange = null) {
  const isNew = !existing;
  const tx = existing || {
    type: 'expense', amount: '', category: '', accountId: accounts()[0]?.id || '',
    date: todayISO(), method: 'Cash', notes: '', description: '', recurring: 'none',
  };
  const handle = openModal({
    title: isNew ? 'Add transaction' : 'Edit transaction',
    subtitle: 'Record income or an expense. Amounts use your default currency.',
    size: 'lg',
    body: `<form id="tx-form" autocomplete="off">
      <div class="segmented" style="margin-bottom:16px;width:100%" role="group" aria-label="Transaction type">
        <button type="button" data-type="expense" class="${tx.type !== 'income' ? 'is-active' : ''}" style="flex:1">${icon('trending-down', 14)} Expense</button>
        <button type="button" data-type="income" class="${tx.type === 'income' ? 'is-active' : ''}" style="flex:1">${icon('trending-up', 14)} Income</button>
      </div>
      <input type="hidden" name="type" id="tx-type-value" value="${tx.type || 'expense'}" />
      <div class="form-grid">
        <div class="field"><label for="tx-amount">Amount *</label>
          <input class="input" id="tx-amount" name="amount" type="number" min="0.01" step="0.01" required placeholder="0.00" value="${escapeHtml(tx.amount)}" /></div>
        <div class="field"><label for="tx-date">Date</label>
          <input class="input" type="date" id="tx-date" name="date" required value="${escapeHtml(tx.date)}" /></div>
        <div class="field span-2"><label for="tx-desc">Description</label>
          <input class="input" id="tx-desc" name="description" maxlength="160" placeholder="e.g. Weekly grocery shop" value="${escapeHtml(tx.description || '')}" /></div>
        <div class="field"><label for="tx-category">Category</label>
          <input class="input" id="tx-category" name="category" list="tx-categories" placeholder="Choose or type a category" value="${escapeHtml(tx.category || '')}" />
          <datalist id="tx-categories">${categories().map((c) => `<option value="${escapeHtml(c)}"></option>`).join('')}</datalist></div>
        <div class="field"><label for="tx-account">Account</label>
          <select class="select" id="tx-account" name="accountId">${selectOptions(accounts().map((a) => ({ value: a.id, label: a.name })), tx.accountId, { placeholder: 'Unassigned' })}</select></div>
        <div class="field"><label for="tx-method">Payment method</label>
          <select class="select" id="tx-method" name="method">${selectOptions(METHODS, tx.method)}</select></div>
        <div class="field"><label for="tx-recurring">Repeat</label>
          <select class="select" id="tx-recurring" name="recurring">${selectOptions(RECURRING, tx.recurring || 'none')}</select></div>
        <div class="field span-2"><label for="tx-notes">Notes</label>
          <textarea class="textarea" id="tx-notes" name="notes" rows="2" placeholder="Optional notes…">${escapeHtml(tx.notes || '')}</textarea></div>
      </div>
    </form>`,
    footer: `${!isNew ? `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button>` : ''}
      <button class="btn" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${isNew ? 'Add transaction' : 'Save changes'}</button>`,
  });

  const form = handle.modal.querySelector('#tx-form');
  const typeValue = form.querySelector('#tx-type-value');
  handle.modal.querySelectorAll('[data-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      typeValue.value = btn.dataset.type;
      handle.modal.querySelectorAll('[data-type]').forEach((b) => b.classList.toggle('is-active', b === btn));
    });
  });

  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this transaction?', message: 'This record will be permanently removed.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    await store.remove('expenses', tx.id);
    toast('Transaction deleted.', { type: 'success' });
    handle.close();
    onChange?.();
  });

  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    const amount = Number(values.amount);
    if (!Number.isFinite(amount) || amount <= 0) { toast('Enter a valid amount greater than zero.', { type: 'error' }); return; }
    try {
      const record = {
        ...tx,
        type: typeValue.value,
        amount: Math.round(amount * 100) / 100,
        date: values.date,
        description: values.description.trim(),
        category: values.category.trim() || 'Other',
        accountId: values.accountId || '',
        method: values.method,
        notes: values.notes.trim(),
        recurring: values.recurring || 'none',
        lastGenerated: values.recurring && values.recurring !== 'none' ? values.date : null,
      };
      await store.save('expenses', record);
      await store.logActivity('expenses', isNew ? 'created' : 'updated', `${isNew ? 'Recorded' : 'Updated'} ${record.type} ${fmtMoney(record.amount)}`);
      toast(isNew ? 'Transaction added.' : 'Transaction updated.', { type: 'success' });
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error);
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Accounts                                                                    */
/* -------------------------------------------------------------------------- */

function openAccountEditor(existing = null, onChange = null) {
  const isNew = !existing;
  const account = existing || { name: '', type: 'bank', openingBalance: 0, color: '#2b7fd4' };
  const handle = openModal({
    title: isNew ? 'Add account' : 'Edit account',
    subtitle: 'Accounts can represent bank accounts, wallets, cards or cash.',
    body: `<form id="account-form">
      <div class="stack-sm">
        <div class="field"><label for="ac-name">Account name *</label>
          <input class="input" id="ac-name" name="name" required maxlength="80" value="${escapeHtml(account.name)}" placeholder="e.g. Main bank account" /></div>
        <div class="field"><label for="ac-type">Type</label>
          <select class="select" id="ac-type" name="type">${selectOptions([
            { value: 'bank', label: 'Bank account' }, { value: 'cash', label: 'Cash wallet' },
            { value: 'card', label: 'Credit / debit card' }, { value: 'savings', label: 'Savings' },
            { value: 'other', label: 'Other' },
          ], account.type)}</select></div>
        <div class="field"><label for="ac-opening">Opening balance</label>
          <input class="input" id="ac-opening" name="openingBalance" type="number" step="0.01" value="${escapeHtml(account.openingBalance)}" /></div>
        <div class="field"><label for="ac-color">Colour</label>
          <input class="input" type="color" id="ac-color" name="color" value="${account.color || '#2b7fd4'}" style="width:100%;min-height:38px" /></div>
      </div>
    </form>`,
    footer: `${!isNew ? `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button>` : ''}
      <button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Save</button>`,
  });
  const form = handle.modal.querySelector('#account-form');
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-delete]')?.addEventListener('click', async () => {
    if (accounts().length <= 1) { toast('Keep at least one account.', { type: 'warning' }); return; }
    const ok = await confirmDialog({ title: 'Delete this account?', message: 'Its transactions will be moved to another account.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    const fallback = accounts().find((a) => a.id !== account.id);
    for (const tx of store.all('expenses').filter((x) => x.accountId === account.id)) await store.save('expenses', { ...tx, accountId: fallback.id });
    await store.remove('accounts', account.id);
    handle.close();
    toast('Account deleted.', { type: 'success' });
    onChange?.();
  });
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    await store.save('accounts', {
      ...account,
      name: values.name.trim(),
      type: values.type,
      openingBalance: Number(values.openingBalance) || 0,
      color: values.color,
    });
    toast(isNew ? 'Account added.' : 'Account updated.', { type: 'success' });
    handle.close();
    onChange?.();
  });
}

/* -------------------------------------------------------------------------- */
/* Budgets                                                                     */
/* -------------------------------------------------------------------------- */

function openBudgetEditor(existing = null, month, onChange = null) {
  const isNew = !existing;
  const budget = existing || { category: '', amount: '', month };
  const handle = openModal({
    title: isNew ? 'Create budget' : 'Edit budget',
    subtitle: `Monthly spending limit for ${monthLabel(month)}`,
    size: 'sm',
    body: `<form id="budget-form">
      <div class="stack-sm">
        <div class="field"><label for="bg-category">Category *</label>
          <input class="input" id="bg-category" name="category" list="bg-categories" required placeholder="e.g. Groceries" value="${escapeHtml(budget.category)}" />
          <datalist id="bg-categories">${categories().map((c) => `<option value="${escapeHtml(c)}"></option>`).join('')}</datalist></div>
        <div class="field"><label for="bg-amount">Monthly limit *</label>
          <input class="input" id="bg-amount" name="amount" type="number" min="0.01" step="0.01" required value="${escapeHtml(budget.amount)}" placeholder="0.00" /></div>
        <div class="field"><label for="bg-month">Month</label>
          <input class="input" id="bg-month" name="month" type="month" value="${escapeHtml(budget.month || month)}" /></div>
      </div>
    </form>`,
    footer: `${!isNew ? `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button>` : ''}
      <button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Save budget</button>`,
  });
  const form = handle.modal.querySelector('#budget-form');
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-delete]')?.addEventListener('click', async () => {
    await store.remove('budgets', budget.id);
    toast('Budget deleted.', { type: 'success' });
    handle.close();
    onChange?.();
  });
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    const duplicate = store.all('budgets').find((b) => b.id !== budget.id && b.category === values.category.trim() && b.month === values.month);
    if (duplicate) { toast('A budget for that category and month already exists.', { type: 'warning' }); return; }
    await store.save('budgets', {
      ...budget,
      category: values.category.trim(),
      amount: Math.round(Number(values.amount) * 100) / 100,
      month: values.month,
    });
    state.budgetMonth = values.month;
    toast(isNew ? 'Budget created.' : 'Budget updated.', { type: 'success' });
    handle.close();
    onChange?.();
  });
}
