/* ==========================================================================
   Taskio — modules/passwords.js
   Zero-knowledge style Password Manager.

   • Master password is never stored — only a PBKDF2 salt and an AES-GCM
     verifier ciphertext live in settings.
   • Every credential and folder is encrypted individually with AES-256-GCM.
   • Plaintext exists only in memory while the vault is unlocked.
   • The vault locks automatically after the configured idle period.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import {
  $, escapeHtml, fmtDate, fmtDateTime, fmtRelative, matchesQuery, parseTags, uid,
  copyText, downloadBlob, todayISO, truncate, hostname, normalizeUrl,
} from '../core/utils.js';
import {
  openModal, confirmDialog, promptDialog, toast, toastError, emptyState,
  formValues, validateRequired, selectOptions, field,
} from '../core/ui.js';
import {
  createVault, unlockVault, encryptJson, decryptJson, generatePassword,
  passwordStrength, encryptExport, decryptExport, PBKDF2_ITERATIONS,
} from '../core/crypto.js';
import { registerSearchProvider } from '../core/search.js';

const vaultState = {
  key: null,
  items: [],
  folders: [],
  meta: null,
  filter: 'all',
  search: '',
  sort: 'name',
  providerOff: null,
  lockTimer: null,
  activityAttached: false,
  clipboardTimer: null,
  unlockedAt: null,
};

const ROTATE_DAYS = 180;
const STRENGTH_LABELS = ['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'];

/* -------------------------------------------------------------------------- */
/* Vault lifecycle                                                             */
/* -------------------------------------------------------------------------- */

function vaultMeta() {
  return store.setting('vaultMeta') || null;
}

async function unlockWithKey(key) {
  const records = store.all('vault');
  const items = [];
  const folders = [];
  for (const record of records) {
    try {
      const payload = await decryptJson(key, record.cipher);
      if (record.type === 'folder') folders.push({ ...payload, id: record.id });
      else if (record.type === 'password') items.push({ ...payload, id: record.id });
    } catch (error) {
      console.warn('A vault record could not be decrypted and was skipped.', record.id);
    }
  }
  vaultState.key = key;
  vaultState.items = items;
  vaultState.folders = folders;
  const savedFilter = store.lastFolder('passwords', 'all');
  const validFilters = new Set(['all', 'weak', 'reused', 'expiring', ...folders.map((folder) => folder.id)]);
  vaultState.filter = validFilters.has(savedFilter) ? savedFilter : 'all';
  vaultState.meta = vaultMeta();
  vaultState.unlockedAt = new Date().toISOString();
  registerProvider();
  attachActivityTracking();
  scheduleLock();
}

function registerProvider() {
  if (vaultState.providerOff) vaultState.providerOff();
  vaultState.providerOff = registerSearchProvider('passwords', (query) => {
    if (!vaultState.key) return [];
    return vaultState.items
      .filter((item) => matchesQuery(`${item.name} ${item.username} ${item.url || ''} ${(item.tags || []).join(' ')}`, query))
      .slice(0, 5)
      .map((item) => ({
        iconName: 'key',
        title: item.name,
        sub: item.username || hostname(item.url || ''),
        hash: `#/passwords?item=${item.id}`,
        group: 'Passwords',
      }));
  });
}

function lockVault({ silent = false } = {}) {
  clearTimeout(vaultState.lockTimer);
  vaultState.lockTimer = null;
  detachActivityTracking();
  vaultState.key = null;
  vaultState.items = [];
  vaultState.folders = [];
  vaultState.unlockedAt = null;
  if (vaultState.providerOff) { vaultState.providerOff(); vaultState.providerOff = null; }
  if (!silent) toast('Password vault locked.', { type: 'info' });
  document.dispatchEvent(new CustomEvent('taskio:vault-locked'));
}

function scheduleLock() {
  clearTimeout(vaultState.lockTimer);
  const minutes = Number(store.setting('vaultAutoLock'));
  if (!vaultState.key || !minutes || minutes <= 0) return;
  vaultState.lockTimer = setTimeout(() => lockVault(), minutes * 60_000);
}

function attachActivityTracking() {
  if (vaultState.activityAttached) return;
  vaultState.activityAttached = true;
  const reset = () => { if (vaultState.key) scheduleLock(); };
  vaultState.activityHandler = reset;
  document.addEventListener('pointerdown', reset, { passive: true });
  document.addEventListener('keydown', reset, { passive: true });
  document.addEventListener('mousemove', reset, { passive: true });
}

function detachActivityTracking() {
  if (!vaultState.activityAttached) return;
  vaultState.activityAttached = false;
  document.removeEventListener('pointerdown', vaultState.activityHandler);
  document.removeEventListener('keydown', vaultState.activityHandler);
  document.removeEventListener('mousemove', vaultState.activityHandler);
}

document.addEventListener('taskio:lock-all', () => {
  if (vaultState.key) lockVault({ silent: true });
});

store.on('settings:changed', (patch) => {
  if ('vaultAutoLock' in patch) scheduleLock();
});

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function folderName(id) {
  return vaultState.folders.find((folder) => folder.id === id)?.name || '';
}

function weakItems() {
  return vaultState.items.filter((item) => passwordStrength(item.password).score <= 1);
}

function reusedPasswords() {
  const counts = new Map();
  vaultState.items.forEach((item) => counts.set(item.password, (counts.get(item.password) || 0) + 1));
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([password]) => password));
}

function expiringItems() {
  const now = Date.now();
  return vaultState.items.filter((item) => {
    const changed = new Date(item.passwordChangedAt || item.updatedAt || item.createdAt || 0).getTime();
    return changed && now - changed > ROTATE_DAYS * 86_400_000;
  });
}

function strengthMarkup(password) {
  const strength = passwordStrength(password);
  return `<div class="strength strength-${strength.score}">
    <div class="strength-track"><span></span><span></span><span></span><span></span></div>
    <div class="row-between"><span class="strength-label">${strength.label}</span><span class="tiny subtle">${strength.entropy} bits</span></div>
  </div>`;
}

function copySecret(value, label) {
  if (!value) return;
  copyText(value).then((ok) => {
    if (!ok) { toast('Could not access the clipboard.', { type: 'error' }); return; }
    const seconds = Number(store.setting('clipboardClear')) || 0;
    clearTimeout(vaultState.clipboardTimer);
    if (seconds > 0) {
      vaultState.clipboardTimer = setTimeout(async () => {
        try { await navigator.clipboard.writeText(''); } catch { /* clipboard may be unavailable */ }
      }, seconds * 1000);
      toast(`${label} copied. Clipboard clears in ${seconds}s.`, { type: 'success' });
    } else {
      toast(`${label} copied.`, { type: 'success' });
    }
  });
}

function saveMeta(meta) {
  return store.saveSettings({ vaultMeta: meta });
}

async function persistItem(item) {
  const cipher = await encryptJson(vaultState.key, item);
  const record = {
    id: item.id,
    type: 'password',
    cipher,
    createdAt: item.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await store.save('vault', record);
  const index = vaultState.items.findIndex((entry) => entry.id === item.id);
  const next = { ...item, updatedAt: record.updatedAt, createdAt: record.createdAt };
  if (index >= 0) vaultState.items[index] = next;
  else vaultState.items.push(next);
  return next;
}

async function persistFolder(folder) {
  const cipher = await encryptJson(vaultState.key, folder);
  const record = {
    id: folder.id,
    type: 'folder',
    cipher,
    createdAt: folder.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await store.save('vault', record);
  const index = vaultState.folders.findIndex((entry) => entry.id === folder.id);
  if (index >= 0) vaultState.folders[index] = folder;
  else vaultState.folders.push(folder);
  return folder;
}

async function deleteItem(item) {
  await store.remove('vault', item.id);
  vaultState.items = vaultState.items.filter((entry) => entry.id !== item.id);
}

/* -------------------------------------------------------------------------- */
/* Screen routing inside the module                                            */
/* -------------------------------------------------------------------------- */

export async function renderPasswords(view, ctx) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  vaultState.meta = vaultMeta();

  const renderApp = () => {
    if (!vaultState.meta) renderSetup(root, renderApp);
    else if (!vaultState.key) renderLock(root, renderApp);
    else renderVault(root, ctx, renderApp);
  };

  window.__taskioRenderVault = renderApp;
  renderApp();

  if (ctx.query.item && vaultState.key) {
    const item = vaultState.items.find((entry) => entry.id === ctx.query.item);
    if (item) setTimeout(() => openItemDetail(item, renderApp), 120);
  }

  const lockListener = () => { if (!vaultState.key) renderApp(); };
  document.addEventListener('taskio:vault-locked', lockListener);

  return () => {
    document.removeEventListener('taskio:vault-locked', lockListener);
  };
}

/* -------------------------------------------------------------------------- */
/* Setup & lock screens                                                        */
/* -------------------------------------------------------------------------- */

function renderSetup(root, rerender) {
  root.innerHTML = `
    <div class="lock-screen">
      <div class="lock-card">
        <div class="lock-icon">${icon('shield-check', 28)}</div>
        <h2>Create your password vault</h2>
        <p>Choose a strong master password. It encrypts every credential with AES-256-GCM and is never stored anywhere.</p>
        <form id="setup-form">
          <div class="field" style="text-align:left">
            <label for="setup-password">Master password</label>
            <div class="pw-field">
              <input class="input" id="setup-password" type="password" autocomplete="new-password" placeholder="At least 8 characters" />
              <button type="button" class="icon-btn" data-toggle-pw aria-label="Show password">${icon('eye', 17)}</button>
            </div>
          </div>
          <div id="setup-strength" style="margin:-4px 0 12px"></div>
          <div class="field" style="text-align:left">
            <label for="setup-confirm">Confirm master password</label>
            <input class="input" id="setup-confirm" type="password" autocomplete="new-password" placeholder="Repeat your master password" />
          </div>
          <label class="checkbox" style="text-align:left;margin:14px 0 4px;align-items:flex-start">
            <input type="checkbox" id="setup-ack" style="margin-top:2px" />
            <span class="tiny muted" style="line-height:1.5">I understand that if I lose my master password, my vault cannot be recovered by anyone — including Taskio.</span>
          </label>
          <span class="error-text" id="setup-error" hidden style="display:block;text-align:left;margin-bottom:8px"></span>
          <button class="btn btn-primary btn-lg" type="submit" style="margin-top:8px">${icon('lock', 17)} Create encrypted vault</button>
        </form>
        <div class="lock-warning">${icon('alert', 15)}<span>There is no password reset. Consider storing your master password in a safe place.</span></div>
        <p class="lock-foot">Key derivation: PBKDF2-HMAC-SHA-256 · 310,000 iterations<br>Encryption: AES-256-GCM · unique IV per record</p>
      </div>
    </div>`;

  const password = root.querySelector('#setup-password');
  const confirm = root.querySelector('#setup-confirm');
  const strength = root.querySelector('#setup-strength');
  const error = root.querySelector('#setup-error');
  strength.innerHTML = strengthMarkup('');

  password.addEventListener('input', () => { strength.innerHTML = strengthMarkup(password.value); });
  root.querySelector('[data-toggle-pw]').addEventListener('click', () => {
    password.type = password.type === 'password' ? 'text' : 'password';
  });

  root.querySelector('#setup-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const value = password.value;
    if (value.length < 8) { error.textContent = 'Use at least 8 characters.'; error.hidden = false; return; }
    if (value !== confirm.value) { error.textContent = 'The passwords do not match.'; error.hidden = false; return; }
    if (!root.querySelector('#setup-ack').checked) { error.textContent = 'Please acknowledge the recovery warning.'; error.hidden = false; return; }
    const button = root.querySelector('button[type="submit"]');
    button.disabled = true;
    button.innerHTML = '<span class="spinner" style="width:15px;height:15px;border-width:2px"></span> Deriving key…';
    try {
      const vault = await createVault(value);
      vaultState.meta = { salt: vault.salt, verifier: vault.verifier, iterations: vault.iterations, createdAt: new Date().toISOString() };
      await saveMeta(vaultState.meta);
      await unlockWithKey(vault.key);
      toast('Password vault created and unlocked.', { type: 'success' });
      rerender();
    } catch (err) {
      toastError(err);
      button.disabled = false;
      button.innerHTML = 'Create encrypted vault';
    }
  });

  password.focus();
}

function renderLock(root, rerender) {
  const meta = vaultState.meta || vaultMeta();
  root.innerHTML = `
    <div class="lock-screen">
      <div class="lock-card">
        <div class="lock-icon">${icon('lock', 28)}</div>
        <h2>Unlock Password Manager</h2>
        <p>Your credentials are encrypted. Enter your master password to decrypt them for this session.</p>
        <form id="unlock-form">
          <div class="field">
            <label for="unlock-password" class="sr-only">Master password</label>
            <div class="pw-field">
              <input class="input" id="unlock-password" type="password" autocomplete="current-password" placeholder="Master password" />
              <button type="button" class="icon-btn" data-toggle-pw aria-label="Show password">${icon('eye', 17)}</button>
            </div>
          </div>
          <span class="error-text" id="unlock-error" hidden style="display:block;text-align:left;margin:0 0 8px"></span>
          <button class="btn btn-primary btn-lg" type="submit" style="margin-top:8px">${icon('unlock', 17)} Unlock vault</button>
        </form>
        <p class="lock-foot">Vault created ${escapeHtml(fmtDate(meta?.createdAt))} · locks after ${escapeHtml(String(store.setting('vaultAutoLock')))} minutes of inactivity</p>
        <button class="btn btn-ghost btn-sm" id="forgot" style="margin-top:10px;color:var(--text-3)">I forgot my master password</button>
      </div>
    </div>`;

  const input = root.querySelector('#unlock-password');
  const error = root.querySelector('#unlock-error');
  root.querySelector('[data-toggle-pw]').addEventListener('click', () => {
    input.type = input.type === 'password' ? 'text' : 'password';
  });

  root.querySelector('#unlock-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const button = root.querySelector('button[type="submit"]');
    button.disabled = true;
    button.innerHTML = '<span class="spinner" style="width:15px;height:15px;border-width:2px"></span> Verifying…';
    try {
      const key = await unlockVault(input.value, meta);
      await unlockWithKey(key);
      await store.logActivity('passwords', 'unlocked', 'Password vault unlocked');
      toast('Vault unlocked.', { type: 'success' });
      rerender();
    } catch (err) {
      error.textContent = err.message || 'Incorrect master password.';
      error.hidden = false;
      input.select();
      button.disabled = false;
      button.innerHTML = `${icon('unlock', 17)} Unlock vault`;
    }
  });

  root.querySelector('#forgot').addEventListener('click', () => {
    const handle = openModal({
      title: 'Master password recovery',
      size: 'sm',
      iconName: 'alert',
      body: `<p class="small muted" style="line-height:1.7">Taskio cannot recover your master password because it is never stored. Without it, the encrypted vault data cannot be decrypted.</p>
        <p class="small muted" style="margin-top:10px;line-height:1.7">If you have an encrypted backup and remember its passphrase, you can restore it into a new vault after resetting this one. Resetting permanently deletes the current encrypted vault contents.</p>`,
      footer: '<button class="btn" data-close>Close</button><button class="btn btn-danger-soft" data-reset>Reset vault</button>',
    });
    handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
    handle.footer.querySelector('[data-reset]').addEventListener('click', async () => {
      handle.close();
      const typed = await promptDialog({
        title: 'Reset the password vault?',
        label: 'Type RESET to permanently delete all saved passwords',
        placeholder: 'RESET',
        confirmText: 'Reset vault',
        validate: (value) => (value === 'RESET' ? '' : 'Type RESET exactly to confirm.'),
      });
      if (typed !== 'RESET') return;
      await store.removeMany('vault', store.all('vault').map((record) => record.id));
      await store.saveSettings({ vaultMeta: null });
      vaultState.meta = null;
      vaultState.items = [];
      vaultState.folders = [];
      toast('Vault reset. You can create a new master password.', { type: 'success' });
      rerender();
    });
  });

  input.focus();
}

/* -------------------------------------------------------------------------- */
/* Main vault UI                                                               */
/* -------------------------------------------------------------------------- */

function renderVault(root, ctx, rerender) {
  const items = vaultState.items;
  const folders = vaultState.folders;
  const weak = weakItems();
  const reused = reusedPasswords();
  const expiring = expiringItems();

  const filterItems = () => {
    let list = [...items];
    if (vaultState.filter === 'weak') list = list.filter((item) => passwordStrength(item.password).score <= 1);
    else if (vaultState.filter === 'reused') list = list.filter((item) => reused.has(item.password));
    else if (vaultState.filter === 'expiring') list = list.filter((item) => expiring.some((entry) => entry.id === item.id));
    else if (vaultState.filter !== 'all') list = list.filter((item) => item.folderId === vaultState.filter);
    if (vaultState.search) list = list.filter((item) => matchesQuery(`${item.name} ${item.username} ${item.url || ''} ${(item.tags || []).join(' ')}`, vaultState.search));
    if (vaultState.sort === 'updated') return list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return list.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  };

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('key', 13)} Security</div>
        <h1>Password Manager</h1>
        <p class="page-sub">Credentials are encrypted with AES-256-GCM and stay only on this device. The vault locks when idle.</p>
      </div>
      <div class="page-actions">
        <button class="btn" data-action="lock">${icon('lock', 16)} Lock now</button>
        <button class="btn" data-action="generator">${icon('sparkles', 16)} Generator</button>
        <button class="btn btn-primary" data-action="new-item">${icon('plus', 16)} New credential</button>
        <div class="dropdown">
          <button class="icon-btn" data-dropdown-trigger aria-label="Vault options">${icon('more-vertical', 18)}</button>
          <div class="menu">
            <button class="menu-item" data-action="change-master">${icon('shield', 16)} Change master password</button>
            <button class="menu-item" data-action="backup">${icon('download', 16)} Encrypted backup</button>
            <button class="menu-item" data-action="restore">${icon('upload', 16)} Restore backup</button>
            <div class="menu-sep"></div>
            <button class="menu-item danger" data-action="reset-vault">${icon('trash', 16)} Reset vault</button>
          </div>
        </div>
      </div>
    </div>

    <div class="stat-grid" id="vault-stats">
      <div class="card stat"><div class="stat-top"><span class="stat-label">Credentials</span><span class="stat-icon">${icon('key', 17)}</span></div><div class="stat-value">${items.length}</div><div class="stat-meta">${folders.length} folders</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Weak passwords</span><span class="stat-icon red">${icon('alert', 17)}</span></div><div class="stat-value">${weak.length}</div><div class="stat-meta">${weak.length ? 'Consider strengthening' : 'All look strong'}</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Reused</span><span class="stat-icon amber">${icon('copy', 17)}</span></div><div class="stat-value">${items.filter((item) => reused.has(item.password)).length}</div><div class="stat-meta">Same password in several places</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Needs rotation</span><span class="stat-icon blue">${icon('refresh', 17)}</span></div><div class="stat-value">${expiring.length}</div><div class="stat-meta">Older than ${ROTATE_DAYS} days</div></div>
    </div>

    <div class="filebox-shell" style="margin-top:16px">
      <aside class="fb-sidebar">
        <div class="card-head"><h3>Vault</h3><button class="icon-btn sm" data-action="new-folder" aria-label="New folder" title="New folder">${icon('folder-plus', 15)}</button></div>
        <div style="padding:6px 0 10px">
          <button class="fb-folder ${vaultState.filter === 'all' ? 'is-active' : ''}" data-filter="all">${icon('key', 15)}<span>All credentials</span><span class="count">${items.length}</span></button>
          <button class="fb-folder ${vaultState.filter === 'weak' ? 'is-active' : ''}" data-filter="weak">${icon('shield-alert', 15)}<span>Weak</span><span class="count">${weak.length}</span></button>
          <button class="fb-folder ${vaultState.filter === 'reused' ? 'is-active' : ''}" data-filter="reused">${icon('copy', 15)}<span>Reused</span><span class="count">${items.filter((item) => reused.has(item.password)).length}</span></button>
          <button class="fb-folder ${vaultState.filter === 'expiring' ? 'is-active' : ''}" data-filter="expiring">${icon('refresh', 15)}<span>Needs rotation</span><span class="count">${expiring.length}</span></button>
          <div class="nav-section-label" style="padding:12px 12px 4px">Folders</div>
          ${folders.length ? folders.map((folder) => `
            <div class="fb-folder ${vaultState.filter === folder.id ? 'is-active' : ''}" data-filter="${folder.id}" role="button" tabindex="0">
              ${icon('folder', 15)}<span>${escapeHtml(folder.name)}</span>
              <span class="count">${items.filter((item) => item.folderId === folder.id).length}</span>
              <button class="icon-btn sm" data-edit-folder="${folder.id}" aria-label="Edit folder" style="margin-left:auto;width:22px;height:22px">${icon('more-horizontal', 13)}</button>
            </div>`).join('') : '<p class="tiny subtle" style="padding:6px 16px">No folders yet.</p>'}
        </div>
        <div class="card-foot" style="border-top:1px solid var(--border);margin-top:auto">
          <div class="row" style="gap:6px;font-size:10.5px;color:var(--text-3)">${icon('shield-check', 13)} AES-256-GCM · PBKDF2</div>
        </div>
      </aside>

      <div class="fb-main">
        <div class="fb-toolbar">
          <div class="input-group" style="flex:1;max-width:340px">
            <span class="ig-icon">${icon('search', 15)}</span>
            <input class="input" id="vault-search" type="search" placeholder="Search credentials…" value="${escapeHtml(vaultState.search)}" />
          </div>
          <span class="spacer"></span>
          <select class="select filter-select" id="vault-sort" aria-label="Sort">
            ${selectOptions([{ value: 'name', label: 'Sort: name' }, { value: 'updated', label: 'Sort: recently updated' }], vaultState.sort)}
          </select>
          <span class="tiny subtle">${escapeHtml(String(store.setting('vaultAutoLock')))} min auto-lock</span>
        </div>
        <div id="vault-items" style="padding:14px"></div>
      </div>
    </div>`;

  const itemsEl = root.querySelector('#vault-items');

  const renderItems = () => {
    const list = filterItems();
    if (!list.length) {
      itemsEl.innerHTML = emptyState({
        iconName: vaultState.search ? 'search' : 'key',
        title: vaultState.search ? 'No matching credentials' : 'No credentials here',
        text: vaultState.search ? 'Try another search.' : 'Add a website login, application password or secure note.',
        action: '<button class="btn btn-sm btn-primary" data-action="new-item">Add credential</button>',
      });
      return;
    }
    itemsEl.innerHTML = `<div class="vault-grid">${list.map((item) => {
      const strength = passwordStrength(item.password);
      const folder = folderName(item.folderId);
      const needsRotation = expiring.some((entry) => entry.id === item.id);
      return `<div class="vault-card" data-open-item="${item.id}" tabindex="0" role="button" aria-label="${escapeHtml(item.name)}">
        <span class="vault-logo" style="background:${colorForName(item.name)}">${escapeHtml((item.name || '?')[0])}</span>
        <span class="vault-card-main">
          <strong>${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(item.username || hostname(item.url || '') || 'No username')}</span>
        </span>
        <span class="stack-sm" style="gap:4px;align-items:flex-end">
          ${strength.score <= 1 ? `<span class="badge badge-danger" style="height:18px;font-size:9px">Weak</span>` : ''}
          ${needsRotation ? `<span class="badge badge-warning" style="height:18px;font-size:9px">Rotate</span>` : ''}
          ${folder ? `<span class="tiny subtle">${escapeHtml(folder)}</span>` : ''}
        </span>
      </div>`;
    }).join('')}</div>`;
  };

  renderItems();

  /* -------------------------------- events -------------------------------- */

  const onInput = (() => {
    let timer;
    return (event) => {
      if (event.target.id !== 'vault-search') return;
      clearTimeout(timer);
      const value = event.target.value;
      timer = setTimeout(() => { vaultState.search = value; renderItems(); }, 140);
    };
  })();

  const onChange = (event) => {
    if (event.target.id === 'vault-sort') { vaultState.sort = event.target.value; renderItems(); }
  };

  const onClick = async (event) => {
    const filter = event.target.closest('[data-filter]');
    if (filter) {
      vaultState.filter = filter.dataset.filter;
      store.setLastFolder('passwords', vaultState.filter);
      root.querySelectorAll('[data-filter]').forEach((node) => node.classList.toggle('is-active', node === filter));
      renderItems();
      return;
    }
    const editFolder = event.target.closest('[data-edit-folder]');
    if (editFolder) {
      event.stopPropagation();
      openFolderEditor(vaultState.folders.find((folder) => folder.id === editFolder.dataset.editFolder), rerender);
      return;
    }
    if (event.target.closest('[data-action="new-item"]')) { openItemEditor(null, rerender); return; }
    if (event.target.closest('[data-action="new-folder"]')) { openFolderEditor(null, rerender); return; }
    if (event.target.closest('[data-action="generator"]')) { openGenerator(); return; }
    if (event.target.closest('[data-action="lock"]')) { lockVault(); return; }
    if (event.target.closest('[data-action="change-master"]')) { openChangeMaster(rerender); return; }
    if (event.target.closest('[data-action="backup"]')) { openBackup(); return; }
    if (event.target.closest('[data-action="restore"]')) { openRestore(rerender); return; }
    if (event.target.closest('[data-action="reset-vault"]')) {
      const ok = await confirmDialog({ title: 'Reset the entire vault?', message: 'Every stored credential will be permanently deleted. This cannot be undone.', confirmText: 'Reset vault', danger: true });
      if (!ok) return;
      const typed = await promptDialog({ title: 'Final confirmation', label: 'Type RESET to delete all credentials', placeholder: 'RESET', confirmText: 'Delete everything', validate: (v) => (v === 'RESET' ? '' : 'Type RESET exactly.') });
      if (typed !== 'RESET') return;
      await store.removeMany('vault', store.all('vault').map((record) => record.id));
      await store.saveSettings({ vaultMeta: null });
      vaultState.meta = null;
      lockVault({ silent: true });
      toast('Vault reset.', { type: 'success' });
      rerender();
      return;
    }
    const open = event.target.closest('[data-open-item]');
    if (open) {
      const item = vaultState.items.find((entry) => entry.id === open.dataset.openItem);
      if (item) openItemDetail(item, rerender);
    }
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter') {
      const card = event.target.closest('[data-open-item]');
      if (card) {
        const item = vaultState.items.find((entry) => entry.id === card.dataset.openItem);
        if (item) openItemDetail(item, rerender);
      }
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('keydown', onKeyDown);

  // Store the cleanup on the module-level function for re-renders.
  const previous = window.__vaultCleanup;
  if (previous) previous();
  window.__vaultCleanup = () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
    root.removeEventListener('keydown', onKeyDown);
  };

  scheduleLock();
}

function colorForName(name) {
  const palette = ['#5b5bd6', '#0f9d9d', '#e14b76', '#d98a09', '#2b7fd4', '#8b5cf6', '#0f9d76'];
  let hash = 0;
  for (let i = 0; i < (name || '').length; i += 1) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return palette[Math.abs(hash) % palette.length];
}

/* -------------------------------------------------------------------------- */
/* Item editor                                                                 */
/* -------------------------------------------------------------------------- */

function openItemEditor(existing = null, onChange = null) {
  const isNew = !existing;
  const item = existing || {
    name: '', username: '', password: '', url: '', folderId: '', tags: [], notes: '',
    passwordChangedAt: todayISO(),
  };
  const handle = openModal({
    title: isNew ? 'New credential' : 'Edit credential',
    subtitle: isNew ? 'Encrypted before it is written to storage.' : `Last updated ${fmtRelative(item.updatedAt)}`,
    size: 'lg',
    body: `<form id="item-form" autocomplete="off">
      <div class="form-grid">
        <div class="field span-2"><label for="if-name">Name *</label>
          <input class="input" id="if-name" name="name" required maxlength="120" placeholder="e.g. GitHub, Company email" value="${escapeHtml(item.name)}" /></div>
        <div class="field"><label for="if-username">Username / email</label>
          <input class="input" id="if-username" name="username" maxlength="200" autocomplete="off" value="${escapeHtml(item.username || '')}" /></div>
        <div class="field"><label for="if-url">Website URL</label>
          <input class="input" id="if-url" name="url" type="url" placeholder="https://…" value="${escapeHtml(item.url || '')}" /></div>
        <div class="field span-2">
          <label for="if-password">Password *</label>
          <div class="row" style="gap:6px">
            <div class="pw-field" style="flex:1">
              <input class="input" id="if-password" name="password" type="password" required autocomplete="new-password" value="${escapeHtml(item.password || '')}" />
              <button type="button" class="icon-btn" data-toggle-pw aria-label="Show password">${icon('eye', 17)}</button>
            </div>
            <button type="button" class="btn" id="if-generate">${icon('sparkles', 15)} Generate</button>
          </div>
          <div id="if-strength" style="margin-top:6px"></div>
        </div>
        <div class="field"><label for="if-folder">Folder</label>
          <select class="select" id="if-folder" name="folderId">
            ${selectOptions(vaultState.folders.map((folder) => ({ value: folder.id, label: folder.name })), item.folderId, { placeholder: 'No folder' })}
          </select></div>
        <div class="field"><label for="if-tags">Tags</label>
          <input class="input" id="if-tags" name="tags" placeholder="Comma separated" value="${escapeHtml((item.tags || []).join(', '))}" /></div>
        <div class="field"><label for="if-changed">Password last changed</label>
          <input class="input" type="date" id="if-changed" name="passwordChangedAt" value="${escapeHtml(item.passwordChangedAt || todayISO())}" /></div>
        <div class="field"><label for="if-url">—</label>
          <div class="hint" style="padding-top:8px">Rotation reminder after ${ROTATE_DAYS} days.</div></div>
        <div class="field span-2"><label for="if-notes">Notes</label>
          <textarea class="textarea" id="if-notes" name="notes" rows="3" placeholder="Security questions, recovery codes, context…">${escapeHtml(item.notes || '')}</textarea></div>
      </div>
    </form>`,
    footer: `${!isNew ? `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button>` : ''}
      <button class="btn" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${isNew ? 'Save credential' : 'Save changes'}</button>`,
  });

  const form = handle.modal.querySelector('#item-form');
  const password = form.querySelector('#if-password');
  const strengthEl = form.querySelector('#if-strength');
  strengthEl.innerHTML = strengthMarkup(password.value);

  password.addEventListener('input', () => { strengthEl.innerHTML = strengthMarkup(password.value); });
  form.querySelector('[data-toggle-pw]').addEventListener('click', () => {
    password.type = password.type === 'password' ? 'text' : 'password';
  });
  form.querySelector('#if-generate').addEventListener('click', () => {
    openGenerator((generated) => {
      password.value = generated;
      password.type = 'text';
      strengthEl.innerHTML = strengthMarkup(generated);
    });
  });

  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this credential?', message: `“${escapeHtml(item.name)}” will be permanently removed from the encrypted vault.`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    await deleteItem(item);
    toast('Credential deleted.', { type: 'success' });
    handle.close();
    onChange?.();
  });

  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    if (password.value !== item.password) values.passwordChangedAt = todayISO();
    try {
      const record = {
        ...item,
        name: values.name.trim(),
        username: values.username.trim(),
        password: values.password,
        url: normalizeUrl(values.url) || values.url.trim(),
        folderId: values.folderId || '',
        tags: parseTags(values.tags),
        notes: values.notes.trim(),
        passwordChangedAt: values.passwordChangedAt || todayISO(),
      };
      await persistItem(record);
      await store.logActivity('passwords', isNew ? 'created' : 'updated', `${isNew ? 'Added' : 'Updated'} credential “${record.name}”`);
      toast(isNew ? 'Credential saved securely.' : 'Credential updated.', { type: 'success' });
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error);
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Item detail                                                                 */
/* -------------------------------------------------------------------------- */

function openItemDetail(item, onChange) {
  let revealed = false;
  const handle = openModal({
    title: item.name,
    subtitle: folderName(item.folderId) || 'Unfiled',
    size: 'lg',
    body: '<div id="item-detail"></div>',
    footer: `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button>
      <button class="btn" data-edit>${icon('edit', 15)} Edit</button>
      <button class="btn btn-primary" data-close>Close</button>`,
  });
  const body = handle.body;

  const render = () => {
    const strength = passwordStrength(item.password);
    const needsRotation = new Date(item.passwordChangedAt || 0).getTime() < Date.now() - ROTATE_DAYS * 86_400_000;
    body.innerHTML = `
      <div class="stack-sm">
        <div class="row-between" style="padding:10px 12px;background:var(--surface-2);border-radius:9px">
          <div style="min-width:0"><div class="tiny subtle">Username / email</div><div class="strong truncate">${escapeHtml(item.username || '—')}</div></div>
          <button class="icon-btn sm" data-copy="username" aria-label="Copy username">${icon('copy', 14)}</button>
        </div>
        <div style="padding:10px 12px;background:var(--surface-2);border-radius:9px">
          <div class="row-between">
            <div class="tiny subtle">Password</div>
            <div class="row" style="gap:0">
              <button class="icon-btn sm" data-reveal aria-label="${revealed ? 'Hide' : 'Show'} password">${icon(revealed ? 'eye-off' : 'eye', 14)}</button>
              <button class="icon-btn sm" data-copy="password" aria-label="Copy password">${icon('copy', 14)}</button>
            </div>
          </div>
          <div class="mono strong" style="font-size:14px;margin-top:2px;word-break:break-all">${revealed ? escapeHtml(item.password) : '••••••••••••'}</div>
          <div style="margin-top:8px">${strengthMarkup(item.password)}</div>
        </div>
        ${item.url ? `<div class="row-between" style="padding:10px 12px;background:var(--surface-2);border-radius:9px">
          <div style="min-width:0"><div class="tiny subtle">Website</div><a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" class="strong truncate">${escapeHtml(item.url)}</a></div>
          <a class="icon-btn sm" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open website">${icon('external-link', 14)}</a>
        </div>` : ''}
        ${(item.tags || []).length ? `<div class="tag-list">${item.tags.map((tag) => `<span class="chip">${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
        ${item.notes ? `<div class="detail-section"><h3>Notes</h3><p class="small" style="white-space:pre-wrap">${escapeHtml(item.notes)}</p></div>` : ''}
        <div class="detail-grid" style="margin-top:6px">
          <div><dt>Password changed</dt><dd>${escapeHtml(fmtDate(item.passwordChangedAt))}${needsRotation ? ' <span class="badge badge-warning" style="height:18px">Rotate</span>' : ''}</dd></div>
          <div><dt>Created</dt><dd>${escapeHtml(fmtDate(item.createdAt))}</dd></div>
          <div><dt>Last updated</dt><dd>${escapeHtml(fmtRelative(item.updatedAt))}</dd></div>
          <div><dt>Encryption</dt><dd>AES-256-GCM</dd></div>
        </div>
      </div>`;
  };
  render();

  body.addEventListener('click', (event) => {
    if (event.target.closest('[data-reveal]')) { revealed = !revealed; render(); return; }
    const copy = event.target.closest('[data-copy]');
    if (copy) {
      copySecret(copy.dataset.copy === 'password' ? item.password : item.username, copy.dataset.copy === 'password' ? 'Password' : 'Username');
    }
  });

  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-edit]').addEventListener('click', () => { handle.close(); openItemEditor(item, onChange); });
  handle.footer.querySelector('[data-delete]').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this credential?', message: `“${escapeHtml(item.name)}” will be permanently removed.`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    await deleteItem(item);
    handle.close();
    toast('Credential deleted.', { type: 'success' });
    onChange?.();
  });
}

/* -------------------------------------------------------------------------- */
/* Folder editor                                                               */
/* -------------------------------------------------------------------------- */

function openFolderEditor(existing, onChange) {
  const isNew = !existing;
  const folder = existing || { name: '', color: '#5b5bd6' };
  const handle = openModal({
    title: isNew ? 'New folder' : 'Edit folder',
    size: 'sm',
    body: `<form id="folder-form"><div class="stack-sm">
      <div class="field"><label for="ff-name">Folder name *</label>
        <input class="input" id="ff-name" name="name" required maxlength="80" value="${escapeHtml(folder.name)}" placeholder="e.g. Work, Banking, Social" /></div>
      <div class="field"><label for="ff-color">Colour</label>
        <input class="input" type="color" id="ff-color" name="color" value="${folder.color || '#5b5bd6'}" style="width:100%;min-height:38px" /></div>
    </div></form>`,
    footer: `${!isNew ? `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button>` : ''}
      <button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Save</button>`,
  });
  const form = handle.modal.querySelector('#folder-form');
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const count = vaultState.items.filter((item) => item.folderId === folder.id).length;
    const ok = await confirmDialog({ title: 'Delete this folder?', message: count ? `${count} credentials will be moved to “No folder”.` : 'This folder is empty.', confirmText: 'Delete folder', danger: true });
    if (!ok) return;
    for (const item of vaultState.items.filter((entry) => entry.folderId === folder.id)) await persistItem({ ...item, folderId: '' });
    await store.remove('vault', folder.id);
    vaultState.folders = vaultState.folders.filter((entry) => entry.id !== folder.id);
    if (vaultState.filter === folder.id) {
      vaultState.filter = 'all';
      store.setLastFolder('passwords', 'all');
    }
    toast('Folder deleted.', { type: 'success' });
    handle.close();
    onChange?.();
  });
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    const record = { ...folder, name: values.name.trim(), color: values.color };
    if (isNew) record.id = uid();
    await persistFolder(record);
    toast(isNew ? 'Folder created.' : 'Folder updated.', { type: 'success' });
    handle.close();
    onChange?.();
  });
}

/* -------------------------------------------------------------------------- */
/* Password generator                                                          */
/* -------------------------------------------------------------------------- */

function openGenerator(onUse = null) {
  let current = generatePassword({ length: 20 });
  const handle = openModal({
    title: 'Secure password generator',
    subtitle: 'Generated locally with the Web Crypto API. Nothing leaves this device.',
    size: 'sm',
    body: `<div class="stack-sm">
      <div class="gen-output" id="gen-output">${escapeHtml(current)}</div>
      <div id="gen-strength">${strengthMarkup(current)}</div>
      <div class="field">
        <label for="gen-length">Length: <span id="gen-length-value">20</span></label>
        <input type="range" id="gen-length" min="8" max="64" value="20" style="width:100%" />
      </div>
      <div class="row wrap" style="gap:12px">
        <label class="checkbox"><input type="checkbox" id="gen-lower" checked /> Lowercase</label>
        <label class="checkbox"><input type="checkbox" id="gen-upper" checked /> Uppercase</label>
        <label class="checkbox"><input type="checkbox" id="gen-digits" checked /> Numbers</label>
        <label class="checkbox"><input type="checkbox" id="gen-symbols" checked /> Symbols</label>
        <label class="checkbox"><input type="checkbox" id="gen-avoid" checked /> Avoid look-alikes</label>
      </div>
    </div>`,
    footer: `<button class="btn push" data-copy-gen>${icon('copy', 15)} Copy</button>
      <button class="btn" data-regen>${icon('refresh', 15)} Regenerate</button>
      ${onUse ? '<button class="btn btn-primary" data-use>Use password</button>' : '<button class="btn btn-primary" data-close>Done</button>'}`,
  });

  const output = handle.body.querySelector('#gen-output');
  const strength = handle.body.querySelector('#gen-strength');
  const length = handle.body.querySelector('#gen-length');
  const lengthValue = handle.body.querySelector('#gen-length-value');

  const options = () => ({
    length: Number(length.value),
    lower: handle.body.querySelector('#gen-lower').checked,
    upper: handle.body.querySelector('#gen-upper').checked,
    digits: handle.body.querySelector('#gen-digits').checked,
    symbols: handle.body.querySelector('#gen-symbols').checked,
    avoidAmbiguous: handle.body.querySelector('#gen-avoid').checked,
  });

  const regenerate = () => {
    current = generatePassword(options());
    output.textContent = current;
    strength.innerHTML = strengthMarkup(current);
    lengthValue.textContent = length.value;
  };

  length.addEventListener('input', regenerate);
  handle.body.querySelectorAll('input[type="checkbox"]').forEach((box) => box.addEventListener('change', regenerate));
  handle.footer.querySelector('[data-regen]').addEventListener('click', regenerate);
  handle.footer.querySelector('[data-copy-gen]').addEventListener('click', () => copySecret(current, 'Password'));
  handle.footer.querySelector('[data-use]')?.addEventListener('click', () => { onUse(current); handle.close(); });
  handle.footer.querySelector('[data-close]')?.addEventListener('click', handle.close);
}

/* -------------------------------------------------------------------------- */
/* Master password change                                                      */
/* -------------------------------------------------------------------------- */

function openChangeMaster(onChange) {
  const handle = openModal({
    title: 'Change master password',
    subtitle: 'All credentials will be re-encrypted with the new key.',
    body: `<form id="master-form" autocomplete="off"><div class="stack-sm">
      <div class="field"><label for="cm-current">Current master password</label>
        <input class="input" id="cm-current" type="password" required autocomplete="current-password" /></div>
      <div class="field"><label for="cm-new">New master password</label>
        <input class="input" id="cm-new" type="password" required autocomplete="new-password" />
        <div id="cm-strength" style="margin-top:6px"></div></div>
      <div class="field"><label for="cm-confirm">Confirm new master password</label>
        <input class="input" id="cm-confirm" type="password" required autocomplete="new-password" /></div>
      <span class="error-text" data-error hidden></span>
      <p class="hint">This may take a moment because every record is decrypted and re-encrypted locally.</p>
    </div></form>`,
    footer: '<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Change master password</button>',
  });
  const form = handle.modal.querySelector('#master-form');
  const newPassword = form.querySelector('#cm-new');
  const strengthEl = form.querySelector('#cm-strength');
  const error = form.querySelector('[data-error]');
  strengthEl.innerHTML = strengthMarkup('');
  newPassword.addEventListener('input', () => { strengthEl.innerHTML = strengthMarkup(newPassword.value); });

  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    error.hidden = true;
    const current = form.querySelector('#cm-current').value;
    const next = newPassword.value;
    const confirm = form.querySelector('#cm-confirm').value;
    if (next.length < 8) { error.textContent = 'Use at least 8 characters.'; error.hidden = false; return; }
    if (next !== confirm) { error.textContent = 'New passwords do not match.'; error.hidden = false; return; }
    const button = handle.footer.querySelector('[data-save]');
    button.disabled = true;
    button.textContent = 'Re-encrypting…';
    try {
      const oldKey = await unlockVault(current, vaultState.meta);
      const fresh = await createVault(next);
      for (const item of vaultState.items) {
        const cipher = await encryptJson(fresh.key, item);
        await store.save('vault', { id: item.id, type: 'password', cipher, createdAt: item.createdAt, updatedAt: new Date().toISOString() });
      }
      for (const folder of vaultState.folders) {
        const cipher = await encryptJson(fresh.key, folder);
        await store.save('vault', { id: folder.id, type: 'folder', cipher, createdAt: folder.createdAt, updatedAt: new Date().toISOString() });
      }
      vaultState.meta = { salt: fresh.salt, verifier: fresh.verifier, iterations: fresh.iterations, createdAt: new Date().toISOString() };
      await saveMeta(vaultState.meta);
      vaultState.key = fresh.key;
      await store.logActivity('passwords', 'security', 'Master password changed');
      toast('Master password changed. All credentials re-encrypted.', { type: 'success' });
      handle.close();
      onChange?.();
    } catch (err) {
      error.textContent = err.message || 'Could not change the master password.';
      error.hidden = false;
      button.disabled = false;
      button.textContent = 'Change master password';
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Encrypted backup & restore                                                  */
/* -------------------------------------------------------------------------- */

function openBackup() {
  const handle = openModal({
    title: 'Create encrypted vault backup',
    subtitle: 'The backup is encrypted with a passphrase you choose.',
    body: `<div class="stack-sm">
      <div class="field"><label for="bk-pass">Backup passphrase *</label>
        <input class="input" id="bk-pass" type="password" placeholder="At least 8 characters" autocomplete="new-password" /></div>
      <div class="field"><label for="bk-pass2">Confirm passphrase</label>
        <input class="input" id="bk-pass2" type="password" autocomplete="new-password" /></div>
      <div class="lock-warning">${icon('alert', 15)}<span>Store this passphrase safely. Without it, the backup cannot be restored.</span></div>
      <p class="hint">The file contains your decrypted credentials sealed with AES-256-GCM. Keep it offline.</p>
    </div>`,
    footer: '<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Download backup</button>',
  });
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    const pass = handle.body.querySelector('#bk-pass').value;
    const confirm = handle.body.querySelector('#bk-pass2').value;
    if (pass.length < 8) { toast('Use at least 8 characters.', { type: 'warning' }); return; }
    if (pass !== confirm) { toast('Passphrases do not match.', { type: 'warning' }); return; }
    const button = handle.footer.querySelector('[data-save]');
    button.disabled = true;
    button.textContent = 'Encrypting…';
    try {
      const envelope = await encryptExport({ items: vaultState.items, folders: vaultState.folders }, pass);
      downloadBlob(new Blob([envelope], { type: 'application/json' }), `taskio-vault-backup-${todayISO()}.taskio-vault`);
      await store.logActivity('passwords', 'backup', 'Encrypted vault backup created');
      toast('Encrypted vault backup downloaded.', { type: 'success' });
      handle.close();
    } catch (error) {
      toastError(error);
      button.disabled = false;
      button.textContent = 'Download backup';
    }
  });
}

function openRestore(onChange) {
  let file = null;
  const handle = openModal({
    title: 'Restore vault backup',
    subtitle: 'Imported credentials are re-encrypted with your current master password.',
    body: `<div class="stack-sm">
      <div class="field"><label for="rs-file">Backup file</label>
        <input class="input" type="file" id="rs-file" accept=".taskio-vault,.json,application/json" /></div>
      <div class="field"><label for="rs-pass">Backup passphrase</label>
        <input class="input" id="rs-pass" type="password" autocomplete="off" /></div>
      <p class="hint">Existing credentials with the same identifier are replaced. Others are merged.</p>
    </div>`,
    footer: '<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Restore credentials</button>',
  });
  handle.body.querySelector('#rs-file').addEventListener('change', (event) => { file = event.target.files?.[0] || null; });
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!file) { toast('Choose a backup file.', { type: 'warning' }); return; }
    const pass = handle.body.querySelector('#rs-pass').value;
    const button = handle.footer.querySelector('[data-save]');
    button.disabled = true;
    button.textContent = 'Decrypting…';
    try {
      const text = await file.text();
      const payload = await decryptExport(text, pass);
      const items = Array.isArray(payload.items) ? payload.items : [];
      const folders = Array.isArray(payload.folders) ? payload.folders : [];
      if (!items.length && !folders.length) throw new Error('The backup contains no credentials.');
      for (const folder of folders) await persistFolder(folder);
      for (const item of items) await persistItem(item);
      await store.logActivity('passwords', 'restore', `Restored ${items.length} credentials`);
      toast(`${items.length} credentials restored.`, { type: 'success' });
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error, 'Could not restore this backup.');
      button.disabled = false;
      button.textContent = 'Restore credentials';
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Notifications helper (used by the shell)                                    */
/* -------------------------------------------------------------------------- */

export function passwordAlerts() {
  if (!vaultState.key) return [];
  return expiringItems().slice(0, 4).map((item) => ({
    title: `Rotate password for ${item.name}`,
    sub: `Last changed ${fmtDate(item.passwordChangedAt)}`,
    hash: '#/passwords',
  }));
}
