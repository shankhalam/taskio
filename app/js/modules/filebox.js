/* ==========================================================================
   Taskio — modules/filebox.js
   Encrypted private file safe.

   • FileBox has its own master password, independent of the Password Manager.
   • File names, notes, tags and folder names are encrypted metadata.
   • File bytes are encrypted with AES-256-GCM and stored as base64 in the
     `files` object store. The in-memory cache holds metadata only.
   • A separate auto-lock timer protects the vault when the app is idle.
   ========================================================================== */

import { store } from '../core/store.js';
import { db } from '../core/db.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, fmtDate, fmtRelative, fmtBytes, matchesQuery, parseTags, uid,
  downloadBlob, todayISO, truncate, pluralize,
} from '../core/utils.js';
import {
  openModal, confirmDialog, promptDialog, toast, toastError, emptyState,
  formValues, validateRequired, selectOptions,
} from '../core/ui.js';
import {
  createVault, unlockVault, encryptJson, decryptJson, encryptBytes, decryptBytes,
  encryptExport, decryptExport, passwordStrength,
} from '../core/crypto.js';
import { registerSearchProvider } from '../core/search.js';

const fileState = {
  key: null,
  meta: null,
  files: [],
  folders: [],
  filter: 'all',
  expanded: new Set(),
  search: '',
  sort: 'date',
  selectMode: false,
  selected: new Set(),
  lockTimer: null,
  activityAttached: false,
  activityHandler: null,
  providerOff: null,
  thumbUrls: new Map(),
  previewUrls: new Set(),
};

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const IMAGE_TYPES = /^image\//i;
const TEXT_TYPES = /^(text\/|application\/(json|xml|javascript|x-yaml|yaml|sql|csv))/i;

/* -------------------------------------------------------------------------- */
/* Vault lifecycle                                                             */
/* -------------------------------------------------------------------------- */

function vaultMeta() {
  return store.setting('fileboxMeta') || null;
}

async function unlockWithKey(key) {
  const [records, folderRecords] = await Promise.all([
    db.getAll('files'),
    Promise.resolve(store.all('folders').filter((folder) => folder.scope === 'filebox')),
  ]);

  const files = [];
  for (const record of records) {
    try {
      const meta = await decryptJson(key, record.cipher);
      files.push({
        ...meta,
        id: record.id,
        folderId: record.folderId || '',
        size: Number(meta.size || record.size || 0),
        deletedAt: record.deletedAt || null,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
    } catch (error) {
      console.warn('A FileBox entry could not be decrypted and was skipped.', record.id);
    }
  }

  const folders = [];
  for (const record of folderRecords) {
    try {
      const payload = await decryptJson(key, record.cipher);
      folders.push({ ...payload, id: record.id, parentId: record.parentId || '', createdAt: record.createdAt });
    } catch (error) {
      console.warn('A FileBox folder could not be decrypted and was skipped.', record.id);
    }
  }

  fileState.key = key;
  fileState.files = files;
  fileState.folders = folders;
  fileState.meta = vaultMeta();
  const savedFilter = store.lastFolder('filebox', 'all');
  const validFilters = new Set(['all', 'recent', 'trash', ...folders.map((folder) => folder.id)]);
  fileState.filter = validFilters.has(savedFilter) ? savedFilter : 'all';
  fileState.expanded = new Set(folderPathIds(fileState.filter));
  fileState.selected.clear();
  registerProvider();
  attachActivityTracking();
  scheduleLock();
}

function registerProvider() {
  if (fileState.providerOff) fileState.providerOff();
  fileState.providerOff = registerSearchProvider('filebox', (query) => {
    if (!fileState.key) return [];
    return fileState.files
      .filter((file) => !file.deletedAt && matchesQuery(`${file.name} ${(file.tags || []).join(' ')} ${file.notes || ''}`, query))
      .slice(0, 6)
      .map((file) => ({
        iconName: file.mime?.startsWith('image/') ? 'image' : 'file',
        title: file.name,
        sub: `${fmtBytes(file.size)} · FileBox`,
        hash: `#/filebox?file=${file.id}`,
        group: 'FileBox',
      }));
  });
}

function revokeAllUrls() {
  fileState.thumbUrls.forEach((url) => URL.revokeObjectURL(url));
  fileState.thumbUrls.clear();
  fileState.previewUrls.forEach((url) => URL.revokeObjectURL(url));
  fileState.previewUrls.clear();
}

function lockFilebox({ silent = false } = {}) {
  clearTimeout(fileState.lockTimer);
  fileState.lockTimer = null;
  detachActivityTracking();
  revokeAllUrls();
  fileState.key = null;
  fileState.files = [];
  fileState.folders = [];
  fileState.expanded = new Set();
  fileState.selected.clear();
  fileState.selectMode = false;
  if (fileState.providerOff) { fileState.providerOff(); fileState.providerOff = null; }
  if (!silent) toast('FileBox locked.', { type: 'info' });
  document.dispatchEvent(new CustomEvent('taskio:filebox-locked'));
}

function scheduleLock() {
  clearTimeout(fileState.lockTimer);
  const minutes = Number(store.setting('fileboxAutoLock'));
  if (!fileState.key || !minutes || minutes <= 0) return;
  fileState.lockTimer = setTimeout(() => lockFilebox(), minutes * 60_000);
}

function attachActivityTracking() {
  if (fileState.activityAttached) return;
  fileState.activityAttached = true;
  const reset = () => { if (fileState.key) scheduleLock(); };
  fileState.activityHandler = reset;
  document.addEventListener('pointerdown', reset, { passive: true });
  document.addEventListener('keydown', reset, { passive: true });
  document.addEventListener('mousemove', reset, { passive: true });
}

function detachActivityTracking() {
  if (!fileState.activityAttached) return;
  fileState.activityAttached = false;
  document.removeEventListener('pointerdown', fileState.activityHandler);
  document.removeEventListener('keydown', fileState.activityHandler);
  document.removeEventListener('mousemove', fileState.activityHandler);
}

document.addEventListener('taskio:lock-all', () => {
  if (fileState.key) lockFilebox({ silent: true });
});

store.on('settings:changed', (patch) => {
  if ('fileboxAutoLock' in patch) scheduleLock();
});

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function folderName(id) {
  return fileState.folders.find((folder) => folder.id === id)?.name || 'FileBox';
}

function currentFolderId() {
  return ['all', 'recent', 'trash'].includes(fileState.filter) ? '' : fileState.filter;
}

function childrenOf(parentId) {
  return fileState.folders
    .filter((folder) => (folder.parentId || '') === (parentId || ''))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function folderDepth(id) {
  let depth = 0;
  let current = fileState.folders.find((folder) => folder.id === id);
  const seen = new Set();
  while (current?.parentId && !seen.has(current.id)) {
    seen.add(current.id);
    current = fileState.folders.find((folder) => folder.id === current.parentId);
    depth += 1;
  }
  return Math.min(depth, 8);
}

function flattenFolders(parentId = '', depth = 0, out = []) {
  childrenOf(parentId).forEach((folder) => {
    out.push({ folder, depth });
    flattenFolders(folder.id, depth + 1, out);
  });
  return out;
}

/** Ancestor chain (inclusive) for a folder, used to expand only the last opened branch. */
function folderPathIds(folderId) {
  const ids = [];
  if (!folderId || ['all', 'recent', 'trash'].includes(folderId)) return ids;
  let current = fileState.folders.find((folder) => folder.id === folderId);
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    ids.unshift(current.id);
    current = current.parentId ? fileState.folders.find((folder) => folder.id === current.parentId) : null;
  }
  return ids;
}

/** Folder sidebar tree: only expanded branches are rendered. */
function visibleFolderTree(parentId = '', depth = 0, out = []) {
  childrenOf(parentId).forEach((folder) => {
    const hasChildren = fileState.folders.some((item) => (item.parentId || '') === folder.id);
    const expanded = fileState.expanded.has(folder.id);
    out.push({ folder, depth, hasChildren, expanded });
    if (hasChildren && expanded) visibleFolderTree(folder.id, depth + 1, out);
  });
  return out;
}

function isImage(file) {
  return IMAGE_TYPES.test(file.mime || '');
}

function fileIcon(file) {
  const mime = file.mime || '';
  if (isImage(file)) return 'image';
  if (/pdf/i.test(mime)) return 'file-pdf';
  if (/spreadsheet|excel|csv/i.test(mime)) return 'file-spreadsheet';
  if (/zip|compressed|tar|rar/i.test(mime)) return 'file-archive';
  if (/text|json|xml/i.test(mime)) return 'file-text';
  return 'file';
}

function visibleFiles() {
  let list = fileState.files.filter((file) => {
    if (fileState.filter === 'trash') return Boolean(file.deletedAt);
    if (file.deletedAt) return false;
    if (fileState.filter === 'recent') return true;
    if (fileState.filter === 'all') return true;
    return file.folderId === fileState.filter;
  });
  if (fileState.search) {
    list = list.filter((file) => matchesQuery(`${file.name} ${(file.tags || []).join(' ')} ${file.notes || ''}`, fileState.search));
  }
  if (fileState.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
  else if (fileState.sort === 'size') list.sort((a, b) => b.size - a.size);
  else list.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
  return list;
}

function totalBytes() {
  return fileState.files.filter((file) => !file.deletedAt).reduce((acc, file) => acc + Number(file.size || 0), 0);
}

function folderCipher(name) {
  return encryptJson(fileState.key, { name });
}

async function readFileBytes(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Could not read the file.'));
    reader.readAsArrayBuffer(file);
  });
}

async function updateFileRecord(id, patch) {
  const record = await db.get('files', id);
  if (!record) throw new Error('This file no longer exists.');
  const next = { ...record, ...patch, updatedAt: new Date().toISOString() };
  await db.put('files', next);
  return next;
}

async function downloadFile(file) {
  try {
    const record = await db.get('files', file.id);
    if (!record) throw new Error('The encrypted file could not be found.');
    const buffer = await decryptBytes(fileState.key, record.iv, record.data);
    downloadBlob(new Blob([buffer], { type: file.mime || 'application/octet-stream' }), file.name);
    toast(`${file.name} downloaded.`, { type: 'success' });
  } catch (error) {
    toastError(error, 'Could not decrypt this file.');
  }
}

async function patchFileMeta(file, patch) {
  const meta = {
    name: patch.name ?? file.name,
    mime: patch.mime ?? file.mime,
    size: patch.size ?? file.size,
    tags: patch.tags ?? file.tags ?? [],
    notes: patch.notes ?? file.notes ?? '',
  };
  const cipher = await encryptJson(fileState.key, meta);
  const record = await updateFileRecord(file.id, { cipher, folderId: patch.folderId ?? file.folderId ?? '' });
  const index = fileState.files.findIndex((entry) => entry.id === file.id);
  const next = { ...file, ...meta, folderId: record.folderId, updatedAt: record.updatedAt };
  if (index >= 0) fileState.files[index] = next;
  return next;
}

/* -------------------------------------------------------------------------- */
/* Screen routing                                                              */
/* -------------------------------------------------------------------------- */

export async function renderFilebox(view, ctx) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  fileState.meta = vaultMeta();

  const renderApp = () => {
    if (!fileState.meta) renderSetup(root, renderApp);
    else if (!fileState.key) renderLock(root, renderApp);
    else renderVault(root, ctx, renderApp);
  };

  window.__taskioRenderFilebox = renderApp;
  if (fileState.key) { attachActivityTracking(); scheduleLock(); }
  renderApp();

  if (ctx.query.file && fileState.key) {
    const file = fileState.files.find((entry) => entry.id === ctx.query.file && !entry.deletedAt);
    if (file) setTimeout(() => openPreview(file, renderApp), 120);
  }

  const lockListener = () => { if (!fileState.key) renderApp(); };
  document.addEventListener('taskio:filebox-locked', lockListener);

  return () => {
    document.removeEventListener('taskio:filebox-locked', lockListener);
    detachActivityTracking();
    window.__fileboxCleanup?.();
    window.__fileboxCleanup = null;
    if (window.__taskioRenderFilebox === renderApp) window.__taskioRenderFilebox = null;
  };
}

/* -------------------------------------------------------------------------- */
/* Setup & lock                                                               */
/* -------------------------------------------------------------------------- */

function renderSetup(root, rerender) {
  root.innerHTML = `
    <div class="lock-screen">
      <div class="lock-card">
        <div class="lock-icon">${icon('filebox', 28)}</div>
        <h2>Create your encrypted FileBox</h2>
        <p>FileBox is a private safe for documents and images. Choose a master password — it is never stored and cannot be recovered.</p>
        <form id="fb-setup-form">
          <div class="field" style="text-align:left">
            <label for="fb-setup-password">Master password</label>
            <div class="pw-field">
              <input class="input" id="fb-setup-password" type="password" autocomplete="new-password" placeholder="At least 8 characters" />
              <button type="button" class="icon-btn" data-toggle-pw aria-label="Show password">${icon('eye', 17)}</button>
            </div>
          </div>
          <div id="fb-setup-strength" style="margin:-4px 0 12px"></div>
          <div class="field" style="text-align:left">
            <label for="fb-setup-confirm">Confirm master password</label>
            <input class="input" id="fb-setup-confirm" type="password" autocomplete="new-password" placeholder="Repeat your master password" />
          </div>
          <label class="checkbox" style="text-align:left;margin:14px 0 4px;align-items:flex-start">
            <input type="checkbox" id="fb-setup-ack" style="margin-top:2px" />
            <span class="tiny muted" style="line-height:1.5">I understand that if I lose this password, the encrypted files cannot be recovered by anyone.</span>
          </label>
          <span class="error-text" id="fb-setup-error" hidden style="display:block;text-align:left;margin-bottom:8px"></span>
          <button class="btn btn-primary btn-lg" type="submit" style="margin-top:8px">${icon('lock', 17)} Create secure FileBox</button>
        </form>
        <div class="lock-warning">${icon('alert', 15)}<span>Use a unique password. FileBox and Password Manager have separate master passwords.</span></div>
        <p class="lock-foot">File contents: AES-256-GCM · unique IV per file<br>Key derivation: PBKDF2-HMAC-SHA-256 · 310,000 iterations</p>
      </div>
    </div>`;

  const password = root.querySelector('#fb-setup-password');
  const confirm = root.querySelector('#fb-setup-confirm');
  const strength = root.querySelector('#fb-setup-strength');
  const error = root.querySelector('#fb-setup-error');
  strength.innerHTML = strengthMarkup('');
  password.addEventListener('input', () => { strength.innerHTML = strengthMarkup(password.value); });
  root.querySelector('[data-toggle-pw]').addEventListener('click', () => {
    password.type = password.type === 'password' ? 'text' : 'password';
  });

  root.querySelector('#fb-setup-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const value = password.value;
    if (value.length < 8) { error.textContent = 'Use at least 8 characters.'; error.hidden = false; return; }
    if (value !== confirm.value) { error.textContent = 'The passwords do not match.'; error.hidden = false; return; }
    if (!root.querySelector('#fb-setup-ack').checked) { error.textContent = 'Please acknowledge the recovery warning.'; error.hidden = false; return; }
    const button = root.querySelector('button[type="submit"]');
    button.disabled = true;
    button.innerHTML = '<span class="spinner" style="width:15px;height:15px;border-width:2px"></span> Deriving key…';
    try {
      const vault = await createVault(value);
      fileState.meta = { salt: vault.salt, verifier: vault.verifier, iterations: vault.iterations, createdAt: new Date().toISOString() };
      await store.saveSettings({ fileboxMeta: fileState.meta });
      await unlockWithKey(vault.key);
      toast('FileBox created and unlocked.', { type: 'success' });
      rerender();
    } catch (err) {
      toastError(err);
      button.disabled = false;
      button.innerHTML = 'Create secure FileBox';
    }
  });
  password.focus();
}

function renderLock(root, rerender) {
  const meta = fileState.meta || vaultMeta();
  root.innerHTML = `
    <div class="lock-screen">
      <div class="lock-card">
        <div class="lock-icon">${icon('lock', 28)}</div>
        <h2>Unlock FileBox</h2>
        <p>Your files are encrypted at rest. Enter the FileBox master password to decrypt them for this session.</p>
        <form id="fb-unlock-form">
          <div class="field">
            <label for="fb-unlock-password" class="sr-only">Master password</label>
            <div class="pw-field">
              <input class="input" id="fb-unlock-password" type="password" autocomplete="current-password" placeholder="FileBox master password" />
              <button type="button" class="icon-btn" data-toggle-pw aria-label="Show password">${icon('eye', 17)}</button>
            </div>
          </div>
          <span class="error-text" id="fb-unlock-error" hidden style="display:block;text-align:left;margin:0 0 8px"></span>
          <button class="btn btn-primary btn-lg" type="submit" style="margin-top:8px">${icon('unlock', 17)} Unlock FileBox</button>
        </form>
        <p class="lock-foot">Created ${escapeHtml(fmtDate(meta?.createdAt))} · locks after ${escapeHtml(String(store.setting('fileboxAutoLock')))} minutes of inactivity</p>
      </div>
    </div>`;

  const input = root.querySelector('#fb-unlock-password');
  const error = root.querySelector('#fb-unlock-error');
  root.querySelector('[data-toggle-pw]').addEventListener('click', () => {
    input.type = input.type === 'password' ? 'text' : 'password';
  });
  root.querySelector('#fb-unlock-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const button = root.querySelector('button[type="submit"]');
    button.disabled = true;
    button.innerHTML = '<span class="spinner" style="width:15px;height:15px;border-width:2px"></span> Verifying…';
    try {
      const key = await unlockVault(input.value, meta);
      await unlockWithKey(key);
      await store.logActivity('filebox', 'unlocked', 'FileBox unlocked');
      toast('FileBox unlocked.', { type: 'success' });
      rerender();
    } catch (err) {
      error.textContent = err.message || 'Incorrect master password.';
      error.hidden = false;
      input.select();
      button.disabled = false;
      button.innerHTML = `${icon('unlock', 17)} Unlock FileBox`;
    }
  });
  input.focus();
}

/* -------------------------------------------------------------------------- */
/* Main vault UI                                                               */
/* -------------------------------------------------------------------------- */

function renderVault(root, ctx, rerender) {
  const render = () => {
    const files = visibleFiles();
    const folders = visibleFolderTree();
    const activeFolder = fileState.filter === 'trash' ? null : fileState.folders.find((folder) => folder.id === fileState.filter);
    const isRoot = ['all', 'recent'].includes(fileState.filter);

    root.innerHTML = `
      <div class="page-head">
        <div class="page-head-text">
          <div class="page-eyebrow">${icon('filebox', 13)} Security</div>
          <h1>FileBox</h1>
          <p class="page-sub">An encrypted private safe for documents and images. File names, folders and contents are encrypted on this device.</p>
        </div>
        <div class="page-actions">
          <button class="btn" data-action="lock">${icon('lock', 16)} Lock</button>
          <button class="btn" data-action="new-folder">${icon('folder-plus', 16)} Folder</button>
          <button class="btn btn-primary" data-action="upload">${icon('upload', 16)} Upload files</button>
          <div class="dropdown">
            <button class="icon-btn" data-dropdown-trigger aria-label="FileBox options">${icon('more-vertical', 18)}</button>
            <div class="menu">
              <button class="menu-item" data-action="change-master">${icon('shield', 16)} Change master password</button>
              <button class="menu-item" data-action="backup">${icon('download', 16)} Encrypted backup</button>
              <button class="menu-item" data-action="restore">${icon('upload', 16)} Restore backup</button>
              <div class="menu-sep"></div>
              <button class="menu-item" data-action="empty-trash">${icon('broom', 16)} Empty recycle bin</button>
            </div>
          </div>
        </div>
      </div>

      <div class="stat-grid">
        <div class="card stat"><div class="stat-top"><span class="stat-label">Files</span><span class="stat-icon">${icon('file', 17)}</span></div><div class="stat-value">${fileState.files.filter((f) => !f.deletedAt).length}</div><div class="stat-meta">${fileState.folders.length} folders</div></div>
        <div class="card stat"><div class="stat-top"><span class="stat-label">Storage used</span><span class="stat-icon blue">${icon('hard-drive', 17)}</span></div><div class="stat-value">${fmtBytes(totalBytes())}</div><div class="stat-meta">Encrypted on this device</div></div>
        <div class="card stat"><div class="stat-top"><span class="stat-label">Images</span><span class="stat-icon green">${icon('image', 17)}</span></div><div class="stat-value">${fileState.files.filter((f) => !f.deletedAt && isImage(f)).length}</div><div class="stat-meta">Preview available</div></div>
        <div class="card stat"><div class="stat-top"><span class="stat-label">Recycle bin</span><span class="stat-icon amber">${icon('trash', 17)}</span></div><div class="stat-value">${fileState.files.filter((f) => f.deletedAt).length}</div><div class="stat-meta">${fmtBytes(fileState.files.filter((f) => f.deletedAt).reduce((a, f) => a + Number(f.size || 0), 0))}</div></div>
      </div>

      <div class="filebox-shell" style="margin-top:16px">
        <aside class="fb-sidebar">
          <div class="card-head"><h3>Library</h3><button class="icon-btn sm" data-action="new-folder" aria-label="New folder" title="New folder">${icon('folder-plus', 15)}</button></div>
          <div style="padding:6px 0 10px">
            <button class="fb-folder ${fileState.filter === 'all' ? 'is-active' : ''}" data-filter="all">${icon('filebox', 15)}<span>All files</span><span class="count">${fileState.files.filter((f) => !f.deletedAt).length}</span></button>
            <button class="fb-folder ${fileState.filter === 'recent' ? 'is-active' : ''}" data-filter="recent">${icon('clock', 15)}<span>Recent</span><span class="count">${fileState.files.filter((f) => !f.deletedAt).slice(0, 20).length}</span></button>
            <button class="fb-folder ${fileState.filter === 'trash' ? 'is-active' : ''}" data-filter="trash">${icon('trash', 15)}<span>Recycle bin</span><span class="count">${fileState.files.filter((f) => f.deletedAt).length}</span></button>
            <div class="nav-section-label" style="padding:12px 12px 4px">Folders</div>
            ${folders.length ? folders.map(({ folder, depth, hasChildren, expanded }) => `
              <div class="fb-folder ${fileState.filter === folder.id ? 'is-active' : ''}" data-filter="${folder.id}" role="button" tabindex="0" style="padding-left:${8 + depth * 14}px">
                ${hasChildren
                  ? `<button class="fb-tree-toggle" data-folder-toggle="${folder.id}" aria-label="${expanded ? 'Collapse' : 'Expand'} ${escapeHtml(folder.name)}" aria-expanded="${expanded}">${icon(expanded ? 'chevron-down' : 'chevron-right', 12)}</button>`
                  : '<span class="fb-tree-spacer" aria-hidden="true"></span>'}
                ${icon('folder', 15)}<span>${escapeHtml(folder.name)}</span>
                <span class="count">${fileState.files.filter((f) => !f.deletedAt && f.folderId === folder.id).length}</span>
                <button class="icon-btn sm" data-folder-menu="${folder.id}" aria-label="Folder options" style="margin-left:auto;width:22px;height:22px">${icon('more-horizontal', 13)}</button>
              </div>`).join('') : '<p class="tiny subtle" style="padding:6px 16px">No folders yet.</p>'}
          </div>
          <div class="card-foot" style="border-top:1px solid var(--border);margin-top:auto">
            <div class="row" style="gap:6px;font-size:10.5px;color:var(--text-3)">${icon('shield-check', 13)} AES-256-GCM · ${escapeHtml(String(store.setting('fileboxAutoLock')))} min auto-lock</div>
          </div>
        </aside>

        <div class="fb-main" id="fb-main">
          <div class="fb-toolbar">
            <div class="fb-breadcrumb">
              <button data-filter="all">FileBox</button>
              ${activeFolder ? `<span class="sep">/</span><span>${escapeHtml(folderName(activeFolder.id))}</span>` : ''}
              ${fileState.filter === 'trash' ? '<span class="sep">/</span><span>Recycle bin</span>' : ''}
              ${fileState.filter === 'recent' ? '<span class="sep">/</span><span>Recent</span>' : ''}
            </div>
            <span class="spacer"></span>
            <div class="input-group" style="max-width:220px">
              <span class="ig-icon">${icon('search', 14)}</span>
              <input class="input" id="fb-search" type="search" placeholder="Search files…" value="${escapeHtml(fileState.search)}" />
            </div>
            <select class="select filter-select" id="fb-sort" aria-label="Sort files">
              ${selectOptions([{ value: 'date', label: 'Newest' }, { value: 'name', label: 'Name A–Z' }, { value: 'size', label: 'Largest' }], fileState.sort)}
            </select>
            <button class="btn btn-sm ${fileState.selectMode ? 'btn-soft' : ''}" data-action="select">${icon('check-square', 14)} ${fileState.selectMode ? 'Done' : 'Select'}</button>
          </div>

          ${fileState.selectMode && fileState.selected.size ? `<div class="fb-bulkbar">
            <strong>${fileState.selected.size} selected</strong>
            <span class="spacer"></span>
            ${fileState.filter === 'trash'
              ? `<button class="btn btn-sm" data-bulk="restore">${icon('rotate-ccw', 14)} Restore</button><button class="btn btn-sm btn-danger-soft" data-bulk="purge">${icon('trash', 14)} Delete forever</button>`
              : `<select class="select" id="fb-move-select" style="height:30px;font-size:11px;width:auto">${selectOptions([{ value: '', label: 'Move to…' }, { value: '__root__', label: 'FileBox (root)' }, ...fileState.folders.map((f) => ({ value: f.id, label: f.name }))], '')}</select><button class="btn btn-sm" data-bulk="download">${icon('download', 14)} Download</button><button class="btn btn-sm btn-danger-soft" data-bulk="trash">${icon('trash', 14)} Delete</button>`}
            <button class="icon-btn sm" data-action="clear-selection" aria-label="Clear selection">${icon('x', 14)}</button>
          </div>` : ''}

          <div class="fb-dropzone" data-dropzone>
            ${icon('upload', 26)}
            <strong>Drop files here to encrypt and store them</strong>
            <div class="tiny subtle" style="margin-top:4px">or click to choose files · up to ${fmtBytes(MAX_FILE_BYTES)} each</div>
          </div>

          <div id="fb-content"></div>
          <input type="file" id="fb-file-input" multiple hidden />
        </div>
      </div>`;

    const contentEl = root.querySelector('#fb-content');
    renderFiles(contentEl, files, rerender);
    bindThumbnails(contentEl);
  };

  const renderFiles = (container, files, rerenderFn) => {
    if (!files.length) {
      container.innerHTML = emptyState({
        iconName: fileState.search ? 'search' : fileState.filter === 'trash' ? 'trash' : 'filebox',
        title: fileState.search ? 'No matching files' : fileState.filter === 'trash' ? 'Recycle bin is empty' : 'No files here yet',
        text: fileState.search ? 'Try another search term.' : fileState.filter === 'trash' ? 'Deleted files will appear here until the bin is emptied.' : 'Upload documents or images to keep them encrypted and private.',
        action: fileState.filter === 'trash' ? '' : '<button class="btn btn-sm btn-primary" data-action="upload">Upload files</button>',
      });
      return;
    }
    container.innerHTML = `<div class="fb-grid">${files.map((file) => {
      const selected = fileState.selected.has(file.id);
      return `<div class="fb-file ${selected ? 'is-selected' : ''}" data-file="${file.id}" tabindex="0" role="button" aria-label="${escapeHtml(file.name)}">
        ${fileState.selectMode ? `<label class="fb-check checkbox"><input type="checkbox" data-select-file="${file.id}" ${selected ? 'checked' : ''} aria-label="Select ${escapeHtml(file.name)}" /></label>` : ''}
        <div class="fb-thumb" data-thumb-box="${file.id}">
          ${isImage(file) ? `<img data-thumb="${file.id}" alt="" hidden />` : ''}
          ${icon(fileIcon(file), 30)}
        </div>
        <strong title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</strong>
        <small>${fmtBytes(file.size)} · ${escapeHtml(fmtRelative(file.updatedAt || file.createdAt))}</small>
        ${(file.tags || []).length ? `<div class="tag-list" style="margin-top:5px">${file.tags.slice(0, 2).map((tag) => `<span class="chip" style="height:18px;font-size:9px">${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
      </div>`;
    }).join('')}</div>`;
  };

  const bindThumbnails = async (container) => {
    const images = Array.from(container.querySelectorAll('[data-thumb]')).slice(0, 18);
    for (const img of images) {
      const id = img.dataset.thumb;
      try {
        let url = fileState.thumbUrls.get(id);
        if (!url) {
          const file = fileState.files.find((entry) => entry.id === id);
          if (!file || file.size > 6 * 1024 * 1024) continue;
          const record = await db.get('files', id);
          if (!record) continue;
          const buffer = await decryptBytes(fileState.key, record.iv, record.data);
          url = URL.createObjectURL(new Blob([buffer], { type: file.mime || 'application/octet-stream' }));
          fileState.thumbUrls.set(id, url);
        }
        img.src = url;
        img.hidden = false;
        img.closest('.fb-thumb')?.querySelector('svg')?.remove();
      } catch {
        /* leave the generic icon in place */
      }
    }
  };

  render();

  /* -------------------------------- events -------------------------------- */

  const importFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let imported = 0;
    const folderId = currentFolderId();
    for (const file of files) {
      if (file.size > MAX_FILE_BYTES) {
        toast(`${file.name} is larger than ${fmtBytes(MAX_FILE_BYTES)} and was skipped.`, { type: 'warning' });
        continue;
      }
      try {
        const buffer = await readFileBytes(file);
        const encrypted = await encryptBytes(fileState.key, buffer);
        const meta = { name: file.name, mime: file.type || 'application/octet-stream', size: file.size, tags: [], notes: '' };
        const cipher = await encryptJson(fileState.key, meta);
        const now = new Date().toISOString();
        const record = {
          id: uid('file_'), type: 'file', folderId,
          cipher, iv: encrypted.iv, data: encrypted.data, size: file.size,
          deletedAt: null, createdAt: now, updatedAt: now,
        };
        await db.put('files', record);
        fileState.files.unshift({ ...meta, id: record.id, folderId, deletedAt: null, createdAt: now, updatedAt: now });
        imported += 1;
      } catch (error) {
        toastError(error, `Could not import ${file.name}.`);
      }
    }
    if (imported) {
      await store.logActivity('filebox', 'imported', `Encrypted ${pluralize(imported, 'file')} in FileBox`);
      toast(`${pluralize(imported, 'file')} encrypted and stored.`, { type: 'success' });
      render();
    }
  };

  const trashFiles = async (ids) => {
    const now = new Date().toISOString();
    for (const id of ids) {
      await updateFileRecord(id, { deletedAt: now });
      const file = fileState.files.find((entry) => entry.id === id);
      if (file) file.deletedAt = now;
    }
    fileState.selected.clear();
    await store.logActivity('filebox', 'deleted', `Moved ${pluralize(ids.length, 'file')} to the recycle bin`);
    toast(`${pluralize(ids.length, 'file')} moved to the recycle bin.`, { type: 'success' });
    render();
  };

  const restoreFiles = async (ids) => {
    for (const id of ids) {
      await updateFileRecord(id, { deletedAt: null });
      const file = fileState.files.find((entry) => entry.id === id);
      if (file) file.deletedAt = null;
    }
    fileState.selected.clear();
    toast(`${pluralize(ids.length, 'file')} restored.`, { type: 'success' });
    render();
  };

  const purgeFiles = async (ids) => {
    await db.removeMany('files', ids);
    const set = new Set(ids);
    fileState.files = fileState.files.filter((file) => !set.has(file.id));
    ids.forEach((id) => {
      const url = fileState.thumbUrls.get(id);
      if (url) { URL.revokeObjectURL(url); fileState.thumbUrls.delete(id); }
    });
    fileState.selected.clear();
    await store.logActivity('filebox', 'deleted', `Permanently deleted ${pluralize(ids.length, 'file')}`);
    toast(`${pluralize(ids.length, 'file')} permanently deleted.`, { type: 'success' });
    render();
  };

  const moveFiles = async (ids, folderId) => {
    for (const id of ids) {
      await updateFileRecord(id, { folderId });
      const file = fileState.files.find((entry) => entry.id === id);
      if (file) file.folderId = folderId;
    }
    fileState.selected.clear();
    toast(`${pluralize(ids.length, 'file')} moved${folderId ? ` to ${folderName(folderId)}` : ' to the root'}.`, { type: 'success' });
    render();
  };

  const onClick = async (event) => {
    const treeToggle = event.target.closest('[data-folder-toggle]');
    if (treeToggle) {
      event.stopPropagation();
      const id = treeToggle.dataset.folderToggle;
      if (fileState.expanded.has(id)) fileState.expanded.delete(id);
      else fileState.expanded.add(id);
      render();
      return;
    }
    const filterBtn = event.target.closest('[data-filter]');
    if (filterBtn) {
      fileState.filter = filterBtn.dataset.filter;
      fileState.search = '';
      fileState.selected.clear();
      store.setLastFolder('filebox', fileState.filter);
      if (!['all', 'recent', 'trash'].includes(fileState.filter)) {
        folderPathIds(fileState.filter).forEach((id) => fileState.expanded.add(id));
      }
      render();
      return;
    }
    const folderMenu = event.target.closest('[data-folder-menu]');
    if (folderMenu) {
      event.stopPropagation();
      openFolderMenu(fileState.folders.find((folder) => folder.id === folderMenu.dataset.folderMenu), render);
      return;
    }
    if (event.target.closest('[data-action="upload"]') || event.target.closest('[data-dropzone]')) {
      root.querySelector('#fb-file-input')?.click();
      return;
    }
    if (event.target.closest('[data-action="new-folder"]')) { openFolderEditor(null, currentFolderId(), render); return; }
    if (event.target.closest('[data-action="lock"]')) { lockFilebox(); return; }
    if (event.target.closest('[data-action="change-master"]')) { openChangeMaster(render); return; }
    if (event.target.closest('[data-action="backup"]')) { openBackup(); return; }
    if (event.target.closest('[data-action="restore"]')) { openRestore(render); return; }
    if (event.target.closest('[data-action="empty-trash"]')) {
      const deleted = fileState.files.filter((file) => file.deletedAt);
      if (!deleted.length) { toast('The recycle bin is already empty.', { type: 'info' }); return; }
      const ok = await confirmDialog({ title: 'Empty the recycle bin?', message: `${pluralize(deleted.length, 'file')} will be permanently deleted and cannot be recovered.`, confirmText: 'Delete permanently', danger: true });
      if (!ok) return;
      await purgeFiles(deleted.map((file) => file.id));
      return;
    }
    if (event.target.closest('[data-action="select"]')) {
      fileState.selectMode = !fileState.selectMode;
      if (!fileState.selectMode) fileState.selected.clear();
      render();
      return;
    }
    if (event.target.closest('[data-action="clear-selection"]')) {
      fileState.selected.clear();
      render();
      return;
    }

    const bulk = event.target.closest('[data-bulk]');
    if (bulk) {
      const ids = [...fileState.selected];
      if (!ids.length) return;
      if (bulk.dataset.bulk === 'trash') await trashFiles(ids);
      else if (bulk.dataset.bulk === 'restore') await restoreFiles(ids);
      else if (bulk.dataset.bulk === 'purge') {
        const ok = await confirmDialog({ title: 'Delete permanently?', message: `${pluralize(ids.length, 'file')} will be removed for good.`, confirmText: 'Delete permanently', danger: true });
        if (ok) await purgeFiles(ids);
      } else if (bulk.dataset.bulk === 'download') {
        for (const id of ids) {
          const file = fileState.files.find((entry) => entry.id === id);
          if (file) await downloadFile(file);
        }
      }
      return;
    }

    const selectBox = event.target.closest('[data-select-file]');
    if (selectBox) {
      const id = selectBox.dataset.selectFile;
      if (selectBox.checked) fileState.selected.add(id);
      else fileState.selected.delete(id);
      selectBox.closest('.fb-file')?.classList.toggle('is-selected', selectBox.checked);
      const count = root.querySelector('.fb-bulkbar strong');
      if (count) count.textContent = `${fileState.selected.size} selected`;
      return;
    }

    const card = event.target.closest('[data-file]');
    if (card) {
      const file = fileState.files.find((entry) => entry.id === card.dataset.file);
      if (!file) return;
      if (fileState.selectMode) {
        if (fileState.selected.has(file.id)) fileState.selected.delete(file.id);
        else fileState.selected.add(file.id);
        render();
      } else if (file.deletedAt) {
        openPreview(file, render);
      } else {
        openPreview(file, render);
      }
    }
  };

  const onInput = (() => {
    let timer;
    return (event) => {
      if (event.target.id !== 'fb-search') return;
      clearTimeout(timer);
      const value = event.target.value;
      timer = setTimeout(() => {
        fileState.search = value;
        render();
        const search = root.querySelector('#fb-search');
        if (search) { search.focus(); search.setSelectionRange(value.length, value.length); }
      }, 160);
    };
  })();

  const onChange = async (event) => {
    if (event.target.id === 'fb-sort') { fileState.sort = event.target.value; render(); return; }
    if (event.target.id === 'fb-move-select') {
      const value = event.target.value;
      if (!value) return;
      await moveFiles([...fileState.selected], value === '__root__' ? '' : value);
      return;
    }
    if (event.target.id === 'fb-file-input') {
      await importFiles(event.target.files);
      event.target.value = '';
    }
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter') {
      const card = event.target.closest('[data-file]');
      if (card) {
        const file = fileState.files.find((entry) => entry.id === card.dataset.file);
        if (file) openPreview(file, render);
      }
    }
    if (event.key === 'Escape' && fileState.selectMode) {
      fileState.selectMode = false;
      fileState.selected.clear();
      render();
    }
  };

  const onDragOver = (event) => {
    const zone = event.target.closest('[data-dropzone]');
    if (!zone) return;
    event.preventDefault();
    zone.classList.add('drag-over');
  };
  const onDragLeave = (event) => {
    const zone = event.target.closest('[data-dropzone]');
    if (zone) zone.classList.remove('drag-over');
  };
  const onDrop = async (event) => {
    const zone = event.target.closest('[data-dropzone]');
    if (!zone) return;
    event.preventDefault();
    zone.classList.remove('drag-over');
    await importFiles(event.dataTransfer?.files);
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('dragover', onDragOver);
  root.addEventListener('dragleave', onDragLeave);
  root.addEventListener('drop', onDrop);

  const previous = window.__fileboxCleanup;
  if (previous) previous();
  window.__fileboxCleanup = () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
    root.removeEventListener('keydown', onKeyDown);
    root.removeEventListener('dragover', onDragOver);
    root.removeEventListener('dragleave', onDragLeave);
    root.removeEventListener('drop', onDrop);
  };

  scheduleLock();
}

/* -------------------------------------------------------------------------- */
/* Folder management                                                           */
/* -------------------------------------------------------------------------- */

function openFolderEditor(existing, parentId, onChange) {
  const isNew = !existing;
  const folder = existing || { name: '', parentId: parentId || '' };
  const handle = openModal({
    title: isNew ? 'New folder' : 'Rename folder',
    size: 'sm',
    body: `<form id="fb-folder-form"><div class="stack-sm">
      <div class="field"><label for="fbf-name">Folder name *</label>
        <input class="input" id="fbf-name" name="name" required maxlength="80" value="${escapeHtml(folder.name)}" placeholder="e.g. Contracts, IDs, Photos" /></div>
      ${isNew ? `<div class="field"><label for="fbf-parent">Parent folder</label>
        <select class="select" id="fbf-parent" name="parentId">${selectOptions([{ value: '', label: 'FileBox (root)' }, ...flattenFolders().map(({ folder: item, depth }) => ({ value: item.id, label: `${'— '.repeat(depth)}${item.name}` }))], folder.parentId)}</select></div>` : ''}
    </div></form>`,
    footer: `${!isNew ? `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button>` : ''}
      <button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Save</button>`,
  });
  const form = handle.modal.querySelector('#fb-folder-form');
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const count = fileState.files.filter((file) => file.folderId === folder.id && !file.deletedAt).length;
    const subfolders = fileState.folders.filter((item) => item.parentId === folder.id);
    const ok = await confirmDialog({
      title: `Delete “${escapeHtml(folder.name)}”?`,
      message: `${count ? `${pluralize(count, 'file')} and ` : ''}${subfolders.length ? `${pluralize(subfolders.length, 'subfolder')} ` : ''}will be moved to the parent folder.`,
      confirmText: 'Delete folder', danger: true,
    });
    if (!ok) return;
    const parent = folder.parentId || '';
    for (const file of fileState.files.filter((entry) => entry.folderId === folder.id)) {
      await updateFileRecord(file.id, { folderId: parent });
      file.folderId = parent;
    }
    for (const sub of subfolders) {
      sub.parentId = parent;
      await store.save('folders', { id: sub.id, type: 'folder', scope: 'filebox', parentId: parent, cipher: await folderCipher(sub.name) });
    }
    await store.remove('folders', folder.id);
    fileState.folders = fileState.folders.filter((item) => item.id !== folder.id);
    fileState.expanded.delete(folder.id);
    if (fileState.filter === folder.id) {
      fileState.filter = 'all';
      store.setLastFolder('filebox', 'all');
    }
    toast('Folder deleted.', { type: 'success' });
    handle.close();
    onChange?.();
  });
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    const name = values.name.trim();
    try {
      if (isNew) {
        const record = await store.save('folders', {
          type: 'folder', scope: 'filebox', parentId: values.parentId || '',
          cipher: await folderCipher(name),
        });
        fileState.folders.push({ id: record.id, name, parentId: values.parentId || '' });
        if (values.parentId) fileState.expanded.add(values.parentId);
        toast('Folder created.', { type: 'success' });
      } else {
        await store.save('folders', { id: folder.id, type: 'folder', scope: 'filebox', parentId: folder.parentId || '', cipher: await folderCipher(name) });
        const target = fileState.folders.find((item) => item.id === folder.id);
        if (target) target.name = name;
        toast('Folder renamed.', { type: 'success' });
      }
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error);
    }
  });
}

function openFolderMenu(folder, onChange) {
  if (!folder) return;
  const handle = openModal({
    title: folder.name,
    size: 'sm',
    body: `<div class="stack-sm">
      <button class="btn" data-folder-action="new" style="justify-content:flex-start">${icon('folder-plus', 16)} New subfolder</button>
      <button class="btn" data-folder-action="rename" style="justify-content:flex-start">${icon('edit', 16)} Rename folder</button>
      <button class="btn btn-danger-soft" data-folder-action="delete" style="justify-content:flex-start">${icon('trash', 16)} Delete folder</button>
    </div>`,
    footer: '<button class="btn" data-close>Close</button>',
  });
  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.body.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-folder-action]');
    if (!btn) return;
    handle.close();
    if (btn.dataset.folderAction === 'new') openFolderEditor(null, folder.id, onChange);
    else openFolderEditor(folder, folder.parentId, onChange);
  });
}

/* -------------------------------------------------------------------------- */
/* Preview                                                                     */
/* -------------------------------------------------------------------------- */

async function openPreview(file, onChange) {
  const handle = openModal({
    title: file.name,
    subtitle: `${fmtBytes(file.size)} · ${folderName(file.folderId)}${file.deletedAt ? ' · in recycle bin' : ''}`,
    size: 'xl',
    body: '<div class="fb-preview"><span class="spinner"></span></div>',
    footer: `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} ${file.deletedAt ? 'Delete forever' : 'Move to bin'}</button>
      ${file.deletedAt ? '<button class="btn" data-restore>Restore</button>' : '<button class="btn" data-edit>Edit details</button>'}
      <button class="btn" data-download>${icon('download', 15)} Download</button>
      <button class="btn btn-primary" data-close>Close</button>`,
    onClose: () => {
      handle.body.querySelectorAll('img,video,audio,iframe').forEach((node) => {
        if (node.dataset.url) { URL.revokeObjectURL(node.dataset.url); fileState.previewUrls.delete(node.dataset.url); }
      });
    },
  });

  const preview = handle.body.querySelector('.fb-preview');
  try {
    const record = await db.get('files', file.id);
    if (!record) throw new Error('The encrypted file could not be found.');
    const buffer = await decryptBytes(fileState.key, record.iv, record.data);
    const mime = file.mime || 'application/octet-stream';
    if (isImage(file)) {
      const url = URL.createObjectURL(new Blob([buffer], { type: mime }));
      fileState.previewUrls.add(url);
      preview.innerHTML = `<img src="${url}" alt="${escapeHtml(file.name)}" data-url="${url}" style="max-width:100%;max-height:65vh;object-fit:contain" />`;
    } else if (/^application\/pdf/i.test(mime)) {
      const url = URL.createObjectURL(new Blob([buffer], { type: mime }));
      fileState.previewUrls.add(url);
      preview.innerHTML = `<iframe src="${url}" title="${escapeHtml(file.name)}" data-url="${url}"></iframe>`;
    } else if (/^(video|audio)\//i.test(mime)) {
      const url = URL.createObjectURL(new Blob([buffer], { type: mime }));
      fileState.previewUrls.add(url);
      preview.innerHTML = mime.startsWith('video')
        ? `<video src="${url}" controls data-url="${url}" style="max-width:100%;max-height:65vh"></video>`
        : `<audio src="${url}" controls data-url="${url}" style="width:100%"></audio>`;
    } else if (TEXT_TYPES.test(mime) || buffer.byteLength < 512 * 1024) {
      const text = new TextDecoder().decode(buffer);
      preview.innerHTML = `<pre>${escapeHtml(text.slice(0, 200_000))}</pre>`;
    } else {
      preview.innerHTML = `<div class="empty" style="padding:40px"><span class="empty-icon">${icon(fileIcon(file), 23)}</span><h3>Preview not available</h3><p>This file type cannot be previewed in the browser. Download it to open it with the right application.</p></div>`;
    }
  } catch (error) {
    preview.innerHTML = `<div class="empty" style="padding:40px"><span class="empty-icon">${icon('alert', 23)}</span><h3>Could not decrypt this file</h3><p>${escapeHtml(error.message || 'Unknown error')}</p></div>`;
  }

  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-download]').addEventListener('click', () => downloadFile(file));
  handle.footer.querySelector('[data-edit]')?.addEventListener('click', () => { handle.close(); openFileDetails(file, onChange); });
  handle.footer.querySelector('[data-delete]').addEventListener('click', async () => {
    if (file.deletedAt) {
      const ok = await confirmDialog({ title: 'Delete permanently?', message: `“${escapeHtml(file.name)}” cannot be recovered after deletion.`, confirmText: 'Delete forever', danger: true });
      if (!ok) return;
      await db.remove('files', file.id);
      fileState.files = fileState.files.filter((entry) => entry.id !== file.id);
      toast('File permanently deleted.', { type: 'success' });
    } else {
      const ok = await confirmDialog({ title: 'Move to recycle bin?', message: `“${escapeHtml(file.name)}” will be moved to the recycle bin.`, confirmText: 'Move to bin' });
      if (!ok) return;
      await updateFileRecord(file.id, { deletedAt: new Date().toISOString() });
      file.deletedAt = new Date().toISOString();
      toast('File moved to the recycle bin.', { type: 'success' });
    }
    handle.close();
    onChange?.();
  });
  handle.footer.querySelector('[data-restore]')?.addEventListener('click', async () => {
    await updateFileRecord(file.id, { deletedAt: null });
    file.deletedAt = null;
    toast('File restored.', { type: 'success' });
    handle.close();
    onChange?.();
  });
}

function openFileDetails(file, onChange) {
  const handle = openModal({
    title: 'File details',
    subtitle: 'Metadata is encrypted together with the file.',
    body: `<form id="fb-detail-form"><div class="stack-sm">
      <div class="field"><label for="fbd-name">File name</label>
        <input class="input" id="fbd-name" name="name" required maxlength="200" value="${escapeHtml(file.name)}" /></div>
      <div class="field"><label for="fbd-folder">Folder</label>
        <select class="select" id="fbd-folder" name="folderId">${selectOptions([{ value: '', label: 'FileBox (root)' }, ...flattenFolders().map(({ folder, depth }) => ({ value: folder.id, label: `${'— '.repeat(depth)}${folder.name}` }))], file.folderId)}</select></div>
      <div class="field"><label for="fbd-tags">Tags</label>
        <input class="input" id="fbd-tags" name="tags" value="${escapeHtml((file.tags || []).join(', '))}" placeholder="Comma separated" /></div>
      <div class="field"><label for="fbd-notes">Notes</label>
        <textarea class="textarea" id="fbd-notes" name="notes" rows="3" placeholder="Optional private notes…">${escapeHtml(file.notes || '')}</textarea></div>
      <div class="hint">Type: ${escapeHtml(file.mime || 'unknown')} · Size: ${fmtBytes(file.size)}</div>
    </div></form>`,
    footer: '<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Save details</button>',
  });
  const form = handle.modal.querySelector('#fb-detail-form');
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    try {
      await patchFileMeta(file, {
        name: values.name.trim(),
        folderId: values.folderId || '',
        tags: parseTags(values.tags),
        notes: values.notes.trim(),
      });
      toast('File details updated.', { type: 'success' });
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error);
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Change master password                                                      */
/* -------------------------------------------------------------------------- */

function openChangeMaster(onChange) {
  const handle = openModal({
    title: 'Change FileBox master password',
    subtitle: 'Every file and folder will be re-encrypted with the new key.',
    body: `<form id="fb-master-form"><div class="stack-sm">
      <div class="field"><label for="fbm-current">Current master password</label>
        <input class="input" id="fbm-current" type="password" required autocomplete="current-password" /></div>
      <div class="field"><label for="fbm-new">New master password</label>
        <input class="input" id="fbm-new" type="password" required autocomplete="new-password" />
        <div id="fbm-strength" style="margin-top:6px"></div></div>
      <div class="field"><label for="fbm-confirm">Confirm new master password</label>
        <input class="input" id="fbm-confirm" type="password" required autocomplete="new-password" /></div>
      <span class="error-text" data-error hidden></span>
      <p class="hint">Large files take longer because each one is decrypted and re-encrypted locally. Keep this tab open until it finishes.</p>
    </div></form>`,
    footer: '<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Change master password</button>',
  });
  const form = handle.modal.querySelector('#fb-master-form');
  const newPassword = form.querySelector('#fbm-new');
  const strengthEl = form.querySelector('#fbm-strength');
  const error = form.querySelector('[data-error]');
  strengthEl.innerHTML = strengthMarkup('');
  newPassword.addEventListener('input', () => { strengthEl.innerHTML = strengthMarkup(newPassword.value); });

  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    error.hidden = true;
    const current = form.querySelector('#fbm-current').value;
    const next = newPassword.value;
    const confirm = form.querySelector('#fbm-confirm').value;
    if (next.length < 8) { error.textContent = 'Use at least 8 characters.'; error.hidden = false; return; }
    if (next !== confirm) { error.textContent = 'New passwords do not match.'; error.hidden = false; return; }
    const button = handle.footer.querySelector('[data-save]');
    button.disabled = true;
    button.textContent = 'Re-encrypting…';
    try {
      const oldKey = await unlockVault(current, fileState.meta);
      const fresh = await createVault(next);
      for (const folder of fileState.folders) {
        await store.save('folders', { id: folder.id, type: 'folder', scope: 'filebox', parentId: folder.parentId || '', cipher: await encryptJson(fresh.key, { name: folder.name }) });
      }
      for (const file of fileState.files) {
        const record = await db.get('files', file.id);
        if (!record) continue;
        const plain = await decryptBytes(oldKey, record.iv, record.data);
        const encrypted = await encryptBytes(fresh.key, plain);
        const cipher = await encryptJson(fresh.key, { name: file.name, mime: file.mime, size: file.size, tags: file.tags || [], notes: file.notes || '' });
        await db.put('files', { ...record, cipher, iv: encrypted.iv, data: encrypted.data, updatedAt: new Date().toISOString() });
      }
      fileState.meta = { salt: fresh.salt, verifier: fresh.verifier, iterations: fresh.iterations, createdAt: new Date().toISOString() };
      await store.saveSettings({ fileboxMeta: fileState.meta });
      fileState.key = fresh.key;
      await store.logActivity('filebox', 'security', 'FileBox master password changed');
      toast('FileBox re-encrypted with the new master password.', { type: 'success' });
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

async function openBackup() {
  const handle = openModal({
    title: 'Create encrypted FileBox backup',
    subtitle: 'The backup contains your files and folders sealed with a passphrase.',
    body: `<div class="stack-sm">
      <div class="field"><label for="fbb-pass">Backup passphrase *</label>
        <input class="input" id="fbb-pass" type="password" placeholder="At least 8 characters" autocomplete="new-password" /></div>
      <div class="field"><label for="fbb-pass2">Confirm passphrase</label>
        <input class="input" id="fbb-pass2" type="password" autocomplete="new-password" /></div>
      <div class="lock-warning">${icon('alert', 15)}<span>Without this passphrase the backup cannot be restored. Keep it somewhere safe.</span></div>
      <p class="hint">The backup is decrypted in memory, re-encrypted with your passphrase and downloaded. Keep it offline.</p>
    </div>`,
    footer: '<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Download backup</button>',
  });
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    const pass = handle.body.querySelector('#fbb-pass').value;
    const confirm = handle.body.querySelector('#fbb-pass2').value;
    if (pass.length < 8) { toast('Use at least 8 characters.', { type: 'warning' }); return; }
    if (pass !== confirm) { toast('Passphrases do not match.', { type: 'warning' }); return; }
    const button = handle.footer.querySelector('[data-save]');
    button.disabled = true;
    button.textContent = 'Encrypting…';
    try {
      const files = [];
      for (const file of fileState.files) {
        const record = await db.get('files', file.id);
        if (!record) continue;
        const buffer = await decryptBytes(fileState.key, record.iv, record.data);
        files.push({
          id: file.id, name: file.name, mime: file.mime, size: file.size,
          tags: file.tags || [], notes: file.notes || '', folderId: file.folderId || '',
          deletedAt: file.deletedAt || null, createdAt: file.createdAt, updatedAt: file.updatedAt,
          dataBase64: bytesToBase64(new Uint8Array(buffer)),
        });
      }
      const payload = { folders: fileState.folders, files };
      const envelope = await encryptExport(payload, pass);
      downloadBlob(new Blob([envelope], { type: 'application/json' }), `taskio-filebox-backup-${todayISO()}.taskio-filebox`);
      await store.logActivity('filebox', 'backup', 'Encrypted FileBox backup created');
      toast('Encrypted FileBox backup downloaded.', { type: 'success' });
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
    title: 'Restore FileBox backup',
    subtitle: 'Restored files are re-encrypted with your current FileBox master password.',
    body: `<div class="stack-sm">
      <div class="field"><label for="fbr-file">Backup file</label>
        <input class="input" type="file" id="fbr-file" accept=".taskio-filebox,.json,application/json" /></div>
      <div class="field"><label for="fbr-pass">Backup passphrase</label>
        <input class="input" id="fbr-pass" type="password" autocomplete="off" /></div>
      <p class="hint">Existing files with the same identifier are replaced. Others are merged.</p>
    </div>`,
    footer: '<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Restore files</button>',
  });
  handle.body.querySelector('#fbr-file').addEventListener('change', (event) => { file = event.target.files?.[0] || null; });
  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!file) { toast('Choose a backup file.', { type: 'warning' }); return; }
    const pass = handle.body.querySelector('#fbr-pass').value;
    const button = handle.footer.querySelector('[data-save]');
    button.disabled = true;
    button.textContent = 'Decrypting…';
    try {
      const text = await file.text();
      const payload = await decryptExport(text, pass);
      const incomingFolders = Array.isArray(payload.folders) ? payload.folders : [];
      const incomingFiles = Array.isArray(payload.files) ? payload.files : [];
      if (!incomingFolders.length && !incomingFiles.length) throw new Error('The backup contains no files.');
      for (const folder of incomingFolders) {
        await store.save('folders', {
          id: folder.id, type: 'folder', scope: 'filebox', parentId: folder.parentId || '',
          cipher: await encryptJson(fileState.key, { name: folder.name }),
        });
        if (!fileState.folders.some((entry) => entry.id === folder.id)) fileState.folders.push(folder);
      }
      for (const entry of incomingFiles) {
        const bytes = base64ToBytes(entry.dataBase64 || '');
        const encrypted = await encryptBytes(fileState.key, bytes.buffer);
        const cipher = await encryptJson(fileState.key, {
          name: entry.name, mime: entry.mime, size: entry.size, tags: entry.tags || [], notes: entry.notes || '',
        });
        const record = {
          id: entry.id || uid('file_'), type: 'file', folderId: entry.folderId || '',
          cipher, iv: encrypted.iv, data: encrypted.data, size: entry.size || bytes.byteLength,
          deletedAt: entry.deletedAt || null, createdAt: entry.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        await db.put('files', record);
        const existing = fileState.files.findIndex((item) => item.id === record.id);
        const meta = { ...entry, id: record.id, size: record.size, deletedAt: record.deletedAt };
        if (existing >= 0) fileState.files[existing] = meta;
        else fileState.files.push(meta);
      }
      await store.logActivity('filebox', 'restore', `Restored ${pluralize(incomingFiles.length, 'file')}`);
      toast(`${pluralize(incomingFiles.length, 'file')} restored.`, { type: 'success' });
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error, 'Could not restore this backup.');
      button.disabled = false;
      button.textContent = 'Restore files';
    }
  });
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/* -------------------------------------------------------------------------- */
/* Strength meter (matches the Password Manager visual language)               */
/* -------------------------------------------------------------------------- */

function strengthMarkup(password) {
  const strength = passwordStrength(password);
  return `<div class="strength strength-${strength.score}">
    <div class="strength-track"><span></span><span></span><span></span><span></span></div>
    <div class="row-between"><span class="strength-label">${strength.label}</span><span class="tiny subtle">${strength.entropy} bits</span></div>
  </div>`;
}
