/* ==========================================================================
   Taskio — modules/bookmarks.js
   Bookmark manager with folders, tags, favourites, duplicate detection,
   best-effort metadata fetching and HTML/JSON import & export.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import {
  $, escapeHtml, fmtDate, matchesQuery, normalizeUrl, parseTags, hostname, uid,
  downloadText, sortBy, todayISO, truncate,
} from '../core/utils.js';
import {
  openModal, confirmDialog, toast, toastError, emptyState, formValues,
  validateRequired, selectOptions, promptDialog, field,
} from '../core/ui.js';

const state = { search: '', folder: '', tag: '', favorites: false, sort: 'newest' };

const folders = () => [...new Set(store.all('bookmarks').map((b) => b.folder).filter(Boolean))].sort();
const tags = () => [...new Set(store.all('bookmarks').flatMap((b) => b.tags || []))].sort();

function faviconFor(url) {
  try {
    return `${new URL(url).origin}/favicon.ico`;
  } catch {
    return '';
  }
}

function visible() {
  let list = [...store.all('bookmarks')];
  if (state.folder) list = list.filter((b) => b.folder === state.folder);
  if (state.tag) list = list.filter((b) => (b.tags || []).includes(state.tag));
  if (state.favorites) list = list.filter((b) => b.favorite);
  if (state.search) list = list.filter((b) => matchesQuery(`${b.title} ${b.url} ${b.description || ''} ${b.notes || ''} ${(b.tags || []).join(' ')} ${b.folder || ''}`, state.search));
  if (state.sort === 'title') return sortBy(list, (b) => (b.title || '').toLowerCase());
  if (state.sort === 'oldest') return sortBy(list, (b) => b.createdAt || '');
  return sortBy(list, (b) => b.createdAt || '', 'desc');
}

export async function renderBookmarks(view, ctx) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);
  state.search = ctx.query.q || '';
  const savedFolder = ctx.query.folder || store.lastFolder('bookmarks', '');
  state.folder = savedFolder && folders().includes(savedFolder) ? savedFolder : '';
  if (ctx.query.folder && state.folder === ctx.query.folder) store.setLastFolder('bookmarks', state.folder);
  if (ctx.query.new === '1') setTimeout(() => openBookmarkEditor(), 120);

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('bookmark', 13)} Personal</div>
        <h1>Bookmark Manager</h1>
        <p class="page-sub">Save, organise and quickly reach the websites and resources you use most.</p>
      </div>
      <div class="page-actions">
        <button class="btn" data-action="import-export">${icon('download', 16)} Import / Export</button>
        <button class="btn btn-primary" data-action="new">${icon('plus', 16)} New bookmark</button>
      </div>
    </div>

    <div class="stat-grid" id="bm-stats"></div>

    <div class="filters-bar" style="margin-top:18px">
      <div class="input-group search-box">
        <span class="ig-icon">${icon('search', 15)}</span>
        <input class="input" id="bm-search" type="search" placeholder="Search bookmarks…" value="${escapeHtml(state.search)}" />
      </div>
      <select class="select filter-select" id="bm-folder">
        ${selectOptions([{ value: '', label: 'All folders' }, ...folders().map((f) => ({ value: f, label: f }))], state.folder)}
      </select>
      <select class="select filter-select" id="bm-tag">
        ${selectOptions([{ value: '', label: 'All tags' }, ...tags().map((t) => ({ value: t, label: t }))], state.tag)}
      </select>
      <button class="chip ${state.favorites ? 'is-active' : ''}" data-action="toggle-favorites">${icon('star', 13)} Favourites</button>
      <span class="spacer"></span>
      <select class="select filter-select" id="bm-sort">
        ${selectOptions([
          { value: 'newest', label: 'Newest first' },
          { value: 'oldest', label: 'Oldest first' },
          { value: 'title', label: 'Title A–Z' },
        ], state.sort)}
      </select>
    </div>
    <div id="bm-grid"></div>`;

  const statsEl = root.querySelector('#bm-stats');
  const gridEl = root.querySelector('#bm-grid');

  const renderStats = () => {
    const all = store.all('bookmarks');
    statsEl.innerHTML = `
      <div class="card stat"><div class="stat-top"><span class="stat-label">Bookmarks</span><span class="stat-icon">${icon('bookmark', 17)}</span></div><div class="stat-value">${all.length}</div><div class="stat-meta">${folders().length} folders</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Favourites</span><span class="stat-icon amber">${icon('star', 17)}</span></div><div class="stat-value">${all.filter((b) => b.favorite).length}</div><div class="stat-meta">Quick access</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Tags</span><span class="stat-icon blue">${icon('tag', 17)}</span></div><div class="stat-value">${tags().length}</div><div class="stat-meta">Across all bookmarks</div></div>
      <div class="card stat"><div class="stat-top"><span class="stat-label">Added this month</span><span class="stat-icon green">${icon('plus', 17)}</span></div><div class="stat-value">${all.filter((b) => String(b.createdAt || '').slice(0, 7) === new Date().toISOString().slice(0, 7)).length}</div><div class="stat-meta">Keep collecting</div></div>`;
  };

  const renderGrid = () => {
    renderStats();
    const list = visible();
    if (!list.length) {
      gridEl.innerHTML = `<div class="card">${emptyState({
        iconName: state.search ? 'search' : 'bookmark',
        title: state.search ? 'No matching bookmarks' : state.favorites ? 'No favourites yet' : 'No bookmarks yet',
        text: state.search ? 'Try a different search term.' : 'Save a website to build your quick-access library.',
        action: '<button class="btn btn-sm btn-primary" data-action="new">Add bookmark</button>',
      })}</div>`;
      return;
    }
    gridEl.innerHTML = `<div class="bookmark-grid">${list.map((bm) => `
      <article class="bookmark-card" data-open="${bm.id}" tabindex="0" aria-label="${escapeHtml(bm.title)}">
        <div class="bookmark-card-top">
          <span class="favicon">${bm.favicon || faviconFor(bm.url) ? `<img src="${escapeHtml(bm.favicon || faviconFor(bm.url))}" alt="" loading="lazy" onerror="this.remove()">` : ''}<span>${escapeHtml((bm.title || hostname(bm.url) || '?')[0].toUpperCase())}</span></span>
          <div style="min-width:0;flex:1">
            <h4>${escapeHtml(bm.title || hostname(bm.url))}</h4>
            <div class="bm-url">${escapeHtml(hostname(bm.url))}</div>
          </div>
          <button class="icon-btn sm" data-fav="${bm.id}" aria-label="${bm.favorite ? 'Remove from favourites' : 'Add to favourites'}" title="Favourite" style="${bm.favorite ? 'color:var(--warning)' : ''}">${icon('star', 15)}</button>
        </div>
        ${bm.description ? `<p>${escapeHtml(truncate(bm.description, 110))}</p>` : ''}
        <div class="bm-foot">
          ${bm.folder ? `<span class="chip" style="height:19px;font-size:10px">${icon('folder', 10)} ${escapeHtml(bm.folder)}</span>` : ''}
          ${(bm.tags || []).slice(0, 2).map((tag) => `<span class="chip" style="height:19px;font-size:10px">${escapeHtml(tag)}</span>`).join('')}
          <span class="push"></span>
          <button class="icon-btn sm" data-edit="${bm.id}" aria-label="Edit bookmark">${icon('edit', 14)}</button>
        </div>
      </article>`).join('')}</div>`;
  };

  renderGrid();

  const onClick = async (event) => {
    if (event.target.closest('[data-action="new"]')) { openBookmarkEditor(null, renderGrid); return; }
    if (event.target.closest('[data-action="import-export"]')) { openImportExport(renderGrid); return; }
    if (event.target.closest('[data-action="toggle-favorites"]')) {
      state.favorites = !state.favorites;
      root.querySelector('[data-action="toggle-favorites"]').classList.toggle('is-active', state.favorites);
      renderGrid();
      return;
    }
    const fav = event.target.closest('[data-fav]');
    if (fav) {
      event.stopPropagation();
      const bm = store.get('bookmarks', fav.dataset.fav);
      await store.save('bookmarks', { ...bm, favorite: !bm.favorite });
      renderGrid();
      return;
    }
    const edit = event.target.closest('[data-edit]');
    if (edit) {
      event.stopPropagation();
      openBookmarkEditor(store.get('bookmarks', edit.dataset.edit), renderGrid);
      return;
    }
    const card = event.target.closest('[data-open]');
    if (card) {
      const bm = store.get('bookmarks', card.dataset.open);
      if (bm) window.open(bm.url, '_blank', 'noopener,noreferrer');
    }
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter') {
      const card = event.target.closest('[data-open]');
      if (card) {
        const bm = store.get('bookmarks', card.dataset.open);
        if (bm) window.open(bm.url, '_blank', 'noopener,noreferrer');
      }
    }
  };

  const onInput = (() => {
    let timer;
    return (event) => {
      if (event.target.id !== 'bm-search') return;
      clearTimeout(timer);
      const value = event.target.value;
      timer = setTimeout(() => { state.search = value; renderGrid(); }, 140);
    };
  })();

  const onChange = (event) => {
    if (event.target.id === 'bm-folder') {
      state.folder = event.target.value;
      store.setLastFolder('bookmarks', state.folder);
      renderGrid();
    }
    if (event.target.id === 'bm-tag') { state.tag = event.target.value; renderGrid(); }
    if (event.target.id === 'bm-sort') { state.sort = event.target.value; renderGrid(); }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);

  const unsubscribe = store.on('change', (payload) => {
    if (payload.store === 'bookmarks') {
      renderGrid();
      const folderSelect = root.querySelector('#bm-folder');
      if (folderSelect) folderSelect.innerHTML = selectOptions([{ value: '', label: 'All folders' }, ...folders().map((f) => ({ value: f, label: f }))], folderSelect.value);
      const tagSelect = root.querySelector('#bm-tag');
      if (tagSelect) tagSelect.innerHTML = selectOptions([{ value: '', label: 'All tags' }, ...tags().map((t) => ({ value: t, label: t }))], tagSelect.value);
    }
  });

  return () => {
    unsubscribe();
    root.removeEventListener('click', onClick);
    root.removeEventListener('keydown', onKeyDown);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
  };
}

/* -------------------------------------------------------------------------- */
/* Editor                                                                      */
/* -------------------------------------------------------------------------- */

async function fetchMetadata(url) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const response = await fetch(url, { signal: controller.signal, mode: 'cors', credentials: 'omit' });
    clearTimeout(timer);
    if (!response.ok) return null;
    const type = response.headers.get('content-type') || '';
    if (!type.includes('text/html')) return null;
    const text = (await response.text()).slice(0, 400_000);
    const doc = new DOMParser().parseFromString(text, 'text/html');
    const title = doc.querySelector('meta[property="og:title"]')?.content || doc.querySelector('title')?.textContent || '';
    const description = doc.querySelector('meta[property="og:description"]')?.content
      || doc.querySelector('meta[name="description"]')?.content || '';
    const iconHref = doc.querySelector('link[rel~="icon"]')?.getAttribute('href') || '';
    let favicon = '';
    try { favicon = iconHref ? new URL(iconHref, url).href : ''; } catch { favicon = ''; }
    return { title: title.trim(), description: description.trim(), favicon };
  } catch {
    return null;
  }
}

function openBookmarkEditor(existing = null, onChange = null) {
  const bm = existing || { url: '', title: '', description: '', folder: state.folder || '', tags: [], notes: '', favorite: false, favicon: '' };
  const handle = openModal({
    title: existing ? 'Edit bookmark' : 'New bookmark',
    subtitle: existing ? `Added ${fmtDate(existing.createdAt)}` : 'Save a useful website to your library.',
    size: 'lg',
    body: `<form id="bm-form" autocomplete="off">
      <div class="form-grid">
        <div class="field span-2">
          <label for="bmf-url">Website URL *</label>
          <div class="row" style="gap:6px">
            <input class="input" id="bmf-url" name="url" type="url" required placeholder="https://example.com" value="${escapeHtml(bm.url)}" />
            <button type="button" class="btn" id="bmf-fetch" title="Fetch page title and description">${icon('refresh', 15)} Fetch</button>
          </div>
          <span class="hint" id="bmf-fetch-status">Best-effort: some sites block browser requests. You can always edit the title manually.</span>
        </div>
        <div class="field span-2">
          <label for="bmf-title">Title</label>
          <input class="input" id="bmf-title" name="title" maxlength="200" placeholder="Leave blank to use the site name" value="${escapeHtml(bm.title)}" />
        </div>
        <div class="field span-2">
          <label for="bmf-desc">Description</label>
          <textarea class="textarea" id="bmf-desc" name="description" rows="2" placeholder="Why is this useful?">${escapeHtml(bm.description || '')}</textarea>
        </div>
        <div class="field">
          <label for="bmf-folder">Folder</label>
          <input class="input" id="bmf-folder" name="folder" list="bm-folders" placeholder="e.g. Work" value="${escapeHtml(bm.folder || '')}" />
          <datalist id="bm-folders">${folders().map((f) => `<option value="${escapeHtml(f)}"></option>`).join('')}</datalist>
        </div>
        <div class="field">
          <label for="bmf-tags">Tags</label>
          <input class="input" id="bmf-tags" name="tags" placeholder="Comma separated" value="${escapeHtml((bm.tags || []).join(', '))}" />
        </div>
        <div class="field span-2">
          <label for="bmf-notes">Notes</label>
          <textarea class="textarea" id="bmf-notes" name="notes" rows="3" placeholder="Personal notes about this resource…">${escapeHtml(bm.notes || '')}</textarea>
        </div>
        <label class="checkbox span-2"><input type="checkbox" name="favorite" ${bm.favorite ? 'checked' : ''} /> Add to favourites</label>
      </div>
    </form>`,
    footer: `${existing ? `<button class="btn btn-danger-soft push" data-delete>${icon('trash', 15)} Delete</button>` : ''}
      <button class="btn" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${existing ? 'Save changes' : 'Save bookmark'}</button>`,
  });

  const form = handle.modal.querySelector('#bm-form');
  const urlInput = form.querySelector('#bmf-url');
  const titleInput = form.querySelector('#bmf-title');
  const descInput = form.querySelector('#bmf-desc');
  const status = form.querySelector('#bmf-fetch-status');

  const fetchMeta = async () => {
    const url = normalizeUrl(urlInput.value);
    if (!url) { toast('Enter a valid URL first.', { type: 'warning' }); return; }
    urlInput.value = url;
    status.textContent = 'Fetching page information…';
    const meta = await fetchMetadata(url);
    if (meta) {
      if (meta.title && !titleInput.value.trim()) titleInput.value = meta.title;
      if (meta.description && !descInput.value.trim()) descInput.value = meta.description;
      status.textContent = meta.title ? 'Page information fetched.' : 'Connected, but no metadata was found.';
    } else {
      status.textContent = 'Could not fetch page information (the site may block cross-origin requests). Enter details manually.';
      if (!titleInput.value.trim()) titleInput.value = hostname(url);
    }
  };

  form.querySelector('#bmf-fetch').addEventListener('click', fetchMeta);
  urlInput.addEventListener('blur', () => {
    const url = normalizeUrl(urlInput.value);
    if (url) urlInput.value = url;
    if (!titleInput.value.trim() && url) titleInput.value = hostname(url);
  });

  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);

  handle.footer.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this bookmark?', message: 'The bookmark and its notes will be permanently removed.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    await store.remove('bookmarks', bm.id);
    toast('Bookmark deleted.', { type: 'success' });
    handle.close();
    onChange?.();
  });

  handle.footer.querySelector('[data-save]').addEventListener('click', async () => {
    if (!validateRequired(form)) return;
    const values = formValues(form);
    const url = normalizeUrl(values.url);
    if (!url) { toast('Please enter a valid URL.', { type: 'error' }); return; }
    const duplicate = store.all('bookmarks').find((other) => other.id !== bm.id && normalizeUrl(other.url) === url);
    if (duplicate) {
      toast(`This URL is already saved as “${duplicate.title}”.`, { type: 'warning' });
      return;
    }
    const record = {
      ...bm,
      url,
      title: values.title.trim() || hostname(url),
      description: values.description.trim(),
      folder: values.folder.trim(),
      tags: parseTags(values.tags),
      notes: values.notes.trim(),
      favorite: Boolean(values.favorite),
      favicon: bm.favicon || faviconFor(url),
    };
    try {
      await store.save('bookmarks', record);
      await store.logActivity('bookmarks', existing ? 'updated' : 'created', `${existing ? 'Updated' : 'Saved'} “${record.title}”`);
      toast(existing ? 'Bookmark updated.' : 'Bookmark saved.', { type: 'success' });
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error);
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Import / export                                                             */
/* -------------------------------------------------------------------------- */

function openImportExport(onChange) {
  const handle = openModal({
    title: 'Import & export bookmarks',
    subtitle: 'Move your bookmarks in and out of Taskio. Duplicates are skipped.',
    body: `<div class="stack">
      <div>
        <h3 class="small strong" style="margin-bottom:6px">Export</h3>
        <div class="row wrap">
          <button class="btn" data-export="html">${icon('globe', 15)} Bookmarks HTML</button>
          <button class="btn" data-export="json">${icon('file', 15)} JSON</button>
        </div>
        <p class="hint" style="margin-top:6px">The HTML format can be imported into most browsers.</p>
      </div>
      <hr />
      <div>
        <h3 class="small strong" style="margin-bottom:6px">Import</h3>
        <div class="row wrap">
          <label class="btn" style="cursor:pointer">${icon('upload', 15)} Choose file
            <input type="file" id="bm-import-file" accept=".html,.htm,.json,application/json,text/html" hidden />
          </label>
          <span class="tiny subtle" id="bm-import-name">No file selected</span>
        </div>
        <p class="hint" style="margin-top:6px">Supports Netscape bookmark HTML and Taskio JSON exports.</p>
      </div>
    </div>`,
    footer: '<button class="btn" data-close>Close</button>',
  });

  const fileInput = handle.body.querySelector('#bm-import-file');
  const nameEl = handle.body.querySelector('#bm-import-name');

  handle.body.addEventListener('click', (event) => {
    const exp = event.target.closest('[data-export]');
    if (!exp) return;
    const list = store.all('bookmarks');
    if (!list.length) { toast('There are no bookmarks to export.', { type: 'info' }); return; }
    if (exp.dataset.export === 'json') {
      downloadText(JSON.stringify({ format: 'taskio-bookmarks', version: 1, exportedAt: new Date().toISOString(), bookmarks: list }, null, 2), `taskio-bookmarks-${todayISO()}.json`, 'application/json');
    } else {
      downloadText(bookmarksHtml(list), `taskio-bookmarks-${todayISO()}.html`, 'text/html');
    }
    toast('Bookmarks exported.', { type: 'success' });
  });

  fileInput.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    nameEl.textContent = file.name;
    try {
      const text = await file.text();
      let incoming = [];
      if (file.name.toLowerCase().endsWith('.json') || text.trim().startsWith('{')) {
        const parsed = JSON.parse(text);
        incoming = Array.isArray(parsed) ? parsed : parsed.bookmarks || parsed.data?.bookmarks || [];
      } else {
        incoming = parseBookmarksHtml(text);
      }
      const existingUrls = new Set(store.all('bookmarks').map((b) => normalizeUrl(b.url)));
      const records = [];
      for (const item of incoming) {
        const url = normalizeUrl(item.url || item.href || '');
        if (!url || existingUrls.has(url)) continue;
        existingUrls.add(url);
        records.push({
          id: uid(),
          url,
          title: String(item.title || item.name || hostname(url)).slice(0, 200),
          description: String(item.description || '').slice(0, 500),
          folder: String(item.folder || 'Imported').slice(0, 100),
          tags: Array.isArray(item.tags) ? item.tags : [],
          notes: String(item.notes || ''),
          favorite: Boolean(item.favorite),
          favicon: faviconFor(url),
          createdAt: item.createdAt || new Date().toISOString(),
        });
      }
      if (!records.length) {
        toast('No new bookmarks found (they may all be duplicates).', { type: 'info' });
        return;
      }
      await store.saveMany('bookmarks', records);
      await store.logActivity('bookmarks', 'imported', `Imported ${records.length} bookmarks`);
      toast(`${records.length} bookmarks imported.`, { type: 'success' });
      handle.close();
      onChange?.();
    } catch (error) {
      toastError(error, 'Could not import this file.');
    }
  });

  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
}

function bookmarksHtml(list) {
  const byFolder = new Map();
  list.forEach((bm) => {
    const folder = bm.folder || 'Unsorted';
    if (!byFolder.has(folder)) byFolder.set(folder, []);
    byFolder.get(folder).push(bm);
  });
  const folderBlocks = Array.from(byFolder.entries()).map(([folder, items]) => `
    <DT><H3>${escapeHtml(folder)}</H3>
    <DL><p>
      ${items.map((bm) => `<DT><A HREF="${escapeHtml(bm.url)}" ADD_DATE="${Math.floor(new Date(bm.createdAt || Date.now()).getTime() / 1000)}">${escapeHtml(bm.title || bm.url)}</A>${bm.description ? `<DD>${escapeHtml(bm.description)}` : ''}`).join('\n      ')}
    </DL><p>`).join('\n');
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Taskio Bookmarks</TITLE>
<H1>Taskio Bookmarks</H1>
<DL><p>
${folderBlocks}
</DL><p>`;
}

function parseBookmarksHtml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const results = [];
  doc.querySelectorAll('a[href]').forEach((anchor) => {
    const href = anchor.getAttribute('href') || '';
    if (!/^https?:/i.test(href)) return;
    let folder = 'Imported';
    let node = anchor.parentElement;
    while (node) {
      const heading = node.previousElementSibling?.querySelector?.('h3');
      if (heading) { folder = heading.textContent.trim(); break; }
      node = node.parentElement;
    }
    const addDate = Number(anchor.getAttribute('add_date')) || 0;
    results.push({
      url: href,
      title: anchor.textContent.trim(),
      description: anchor.nextElementSibling?.tagName === 'DD' ? anchor.nextElementSibling.textContent.trim() : '',
      folder,
      createdAt: addDate ? new Date(addDate * 1000).toISOString() : new Date().toISOString(),
    });
  });
  return results;
}
