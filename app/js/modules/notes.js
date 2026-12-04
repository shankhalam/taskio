/* ==========================================================================
   Taskio — modules/notes.js
   Rich-text notes with folders, tags, pinning, autosave, search, attachments
   and export to Markdown, plain text or PDF (via the print dialog).
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import {
  $, $$, escapeHtml, fmtDate, fmtRelative, sanitizeHtml, stripHtml, matchesQuery,
  uid, downloadText, truncate, debounce, fmtDateTime, todayISO,
} from '../core/utils.js';
import { openModal, confirmDialog, toast, toastError, emptyState, promptDialog } from '../core/ui.js';

const state = {
  selectedId: null,
  search: '',
  folder: '',
  saveTimer: null,
  dirty: false,
};

const FOLDERS = () => [...new Set(store.all('notes').map((n) => n.folder).filter(Boolean))].sort();

const COLOR_CHOICES = ['#5b5bd6', '#0f9d9d', '#e14b76', '#d98a09', '#2b7fd4', '#8b5cf6', '#0f9d76', '#868ca6'];

export async function renderNotes(view, ctx) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  state.search = ctx.query.q || '';
  state.folder = ctx.query.folder || '';

  const notes = () => [...store.all('notes')].sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const visibleNotes = () => notes().filter((note) => {
    if (state.folder === '__unfiled__' && note.folder) return false;
    if (state.folder && state.folder !== '__unfiled__' && note.folder !== state.folder) return false;
    if (state.search && !matchesQuery(`${note.title} ${stripHtml(note.content)} ${(note.tags || []).join(' ')}`, state.search)) return false;
    return true;
  });

  const initialId = ctx.query.note || notes()[0]?.id || null;
  state.selectedId = initialId && store.get('notes', initialId) ? initialId : notes()[0]?.id || null;

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('notes', 13)} Knowledge</div>
        <h1>Notes</h1>
        <p class="page-sub">Write, format and organise notes. Everything saves automatically to this device.</p>
      </div>
      <div class="page-actions">
        <button class="btn" data-action="new-folder">${icon('folder-plus', 16)} New folder</button>
        <button class="btn btn-primary" data-action="new">${icon('plus', 16)} New note</button>
      </div>
    </div>
    <div class="notes-layout">
      <div class="notes-panel">
        <div class="toolbar" style="padding:10px">
          <div class="input-group" style="max-width:none">
            <span class="ig-icon">${icon('search', 15)}</span>
            <input class="input" id="note-search" type="search" placeholder="Search notes…" value="${escapeHtml(state.search)}" />
          </div>
        </div>
        <div style="padding:0 10px 10px">
          <select class="select filter-select" id="note-folder-filter" style="width:100%">
            <option value="">All folders</option>
            ${FOLDERS().map((folder) => `<option value="${escapeHtml(folder)}" ${state.folder === folder ? 'selected' : ''}>${escapeHtml(folder)}</option>`).join('')}
            <option value="__unfiled__" ${state.folder === '__unfiled__' ? 'selected' : ''}>Unfiled</option>
          </select>
        </div>
        <div class="notes-list" id="note-list"></div>
      </div>
      <div class="note-editor" id="note-editor"></div>
    </div>`;

  const listEl = root.querySelector('#note-list');
  const editorEl = root.querySelector('#note-editor');

  const renderList = () => {
    const items = visibleNotes();
    if (!items.length) {
      listEl.innerHTML = `<div class="empty" style="padding:28px 16px"><span class="empty-icon">${icon('notes', 22)}</span><h3>${state.search ? 'No matching notes' : 'No notes yet'}</h3><p>${state.search ? 'Try another search.' : 'Create your first note.'}</p></div>`;
      return;
    }
    listEl.innerHTML = items.map((note) => `
      <div class="note-item ${note.id === state.selectedId ? 'is-active' : ''}" data-select="${note.id}">
        <strong>${note.pinned ? `<span class="pin">${icon('pin', 12)}</span>` : ''}${escapeHtml(note.title || 'Untitled note')}</strong>
        <p>${escapeHtml(truncate(stripHtml(note.content), 96) || 'Empty note')}</p>
        <div class="note-date">
          <span class="tag-dot" style="background:${note.color || 'var(--accent)'}"></span>
          ${note.folder ? `<span>${escapeHtml(note.folder)}</span><span>·</span>` : ''}
          <span>${escapeHtml(fmtRelative(note.updatedAt))}</span>
        </div>
      </div>`).join('');
  };

  const renderEditor = () => {
    const note = state.selectedId ? store.get('notes', state.selectedId) : null;
    if (!note) {
      editorEl.innerHTML = emptyState({
        iconName: 'notes',
        title: 'No note selected',
        text: 'Choose a note from the list or create a new one. Notes autosave as you type.',
        action: '<button class="btn btn-primary btn-sm" data-action="new">Create a note</button>',
      });
      return;
    }
    editorEl.innerHTML = `
      <div class="note-editor-head">
        <input class="note-title-input" id="note-title" placeholder="Untitled note" value="${escapeHtml(note.title || '')}" maxlength="180" />
        <button class="icon-btn ${note.pinned ? 'is-active' : ''}" data-action="pin" aria-label="${note.pinned ? 'Unpin' : 'Pin'} note" title="${note.pinned ? 'Unpin' : 'Pin'}" style="${note.pinned ? 'color:var(--warning)' : ''}">${icon('pin', 17)}</button>
        <button class="icon-btn" data-action="export" aria-label="Export note" title="Export">${icon('download', 17)}</button>
        <button class="icon-btn danger" data-action="delete" aria-label="Delete note" title="Delete">${icon('trash', 17)}</button>
      </div>
      <div class="editor-toolbar" role="toolbar" aria-label="Text formatting">
        <button class="icon-btn" data-cmd="bold" title="Bold (Ctrl+B)">${icon('bold', 15)}</button>
        <button class="icon-btn" data-cmd="italic" title="Italic (Ctrl+I)">${icon('italic', 15)}</button>
        <button class="icon-btn" data-cmd="underline" title="Underline">${icon('underline', 15)}</button>
        <button class="icon-btn" data-cmd="strikeThrough" title="Strikethrough">${icon('strikethrough', 15)}</button>
        <span class="tb-sep"></span>
        <button class="icon-btn" data-block="h2" title="Heading 2">H2</button>
        <button class="icon-btn" data-block="h3" title="Heading 3">H3</button>
        <button class="icon-btn" data-block="p" title="Paragraph">¶</button>
        <span class="tb-sep"></span>
        <button class="icon-btn" data-cmd="insertUnorderedList" title="Bullet list">${icon('list', 15)}</button>
        <button class="icon-btn" data-cmd="insertOrderedList" title="Numbered list">${icon('list-ordered', 15)}</button>
        <button class="icon-btn" data-action="checklist" title="Checklist">${icon('check-square', 15)}</button>
        <button class="icon-btn" data-action="quote" title="Quote">${icon('quote', 15)}</button>
        <button class="icon-btn" data-action="code" title="Code block">${icon('code', 15)}</button>
        <span class="tb-sep"></span>
        <button class="icon-btn" data-action="link" title="Insert link">${icon('link', 15)}</button>
        <button class="icon-btn" data-action="table" title="Insert table">${icon('table', 15)}</button>
        <button class="icon-btn" data-action="attach" title="Attach a file">${icon('paperclip', 15)}</button>
        <span class="push"></span>
        <span class="tiny subtle" id="word-count">${wordCount(note.content)}</span>
      </div>
      <div class="note-content" id="note-content" contenteditable="true" spellcheck="true" data-placeholder="Start writing…">${sanitizeHtml(note.content || '')}</div>
      <div class="note-editor-foot">
        <span class="save-state" id="save-state">${icon('check', 11)} Saved</span>
        <span>·</span>
        <select class="select" id="note-folder" style="height:26px;min-height:26px;padding:2px 24px 2px 7px;font-size:11px;width:auto">
          <option value="">Unfiled</option>
          ${FOLDERS().map((folder) => `<option value="${escapeHtml(folder)}" ${note.folder === folder ? 'selected' : ''}>${escapeHtml(folder)}</option>`).join('')}
        </select>
        <input class="input" id="note-tags" placeholder="tags, comma separated" value="${escapeHtml((note.tags || []).join(', '))}" style="height:26px;min-height:26px;font-size:11px;width:170px" />
        <input type="color" class="input" id="note-color" value="${note.color || '#5b5bd6'}" title="Note colour" style="width:30px;min-height:26px;height:26px;padding:2px" />
        <span class="push"></span>
        <span>${escapeHtml(fmtDateTime(note.updatedAt))}</span>
        ${note.attachments?.length ? `<span>·</span><span>${note.attachments.length} attachment${note.attachments.length > 1 ? 's' : ''}</span>` : ''}
      </div>
      <input type="file" id="note-file" hidden multiple />`;

    const content = editorEl.querySelector('#note-content');
    const title = editorEl.querySelector('#note-title');

    const save = debounce(async () => {
      const current = store.get('notes', state.selectedId);
      if (!current) return;
      syncCheckboxes();
      const updated = {
        ...current,
        title: title.value.trim(),
        content: sanitizeHtml(content.innerHTML),
        folder: editorEl.querySelector('#note-folder').value,
        tags: editorEl.querySelector('#note-tags').value.split(',').map((t) => t.trim()).filter(Boolean),
        color: editorEl.querySelector('#note-color').value,
      };
      const stateEl = editorEl.querySelector('#save-state');
      if (stateEl) stateEl.innerHTML = '<span class="spinner" style="width:10px;height:10px;border-width:1.5px"></span> Saving…';
      try {
        await store.save('notes', updated);
        state.dirty = false;
        if (stateEl) stateEl.innerHTML = `${icon('check', 11)} Saved`;
        const wc = editorEl.querySelector('#word-count');
        if (wc) wc.textContent = wordCount(updated.content);
      } catch (error) {
        toastError(error);
      }
    }, 700);

    const syncCheckboxes = () => {
      content.querySelectorAll('input[type="checkbox"]').forEach((box) => {
        if (box.checked) box.setAttribute('checked', '');
        else box.removeAttribute('checked');
      });
    };

    const onEdit = () => {
      state.dirty = true;
      const stateEl = editorEl.querySelector('#save-state');
      if (stateEl) stateEl.textContent = 'Editing…';
      save();
    };

    title.addEventListener('input', onEdit);
    content.addEventListener('input', onEdit);
    editorEl.querySelector('#note-folder').addEventListener('change', onEdit);
    editorEl.querySelector('#note-tags').addEventListener('input', onEdit);
    editorEl.querySelector('#note-color').addEventListener('change', onEdit);

    // Save on blur so switching notes never loses the last keystrokes.
    content.addEventListener('blur', () => save.flush());
    title.addEventListener('blur', () => save.flush());

    editorEl.querySelector('.editor-toolbar').addEventListener('mousedown', (event) => {
      // Keep the selection in the editor when using the toolbar.
      if (event.target.closest('button')) event.preventDefault();
    });

    editorEl.querySelector('.editor-toolbar').addEventListener('click', async (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      content.focus();
      if (button.dataset.cmd) {
        document.execCommand(button.dataset.cmd, false, null);
      } else if (button.dataset.block) {
        document.execCommand('formatBlock', false, `<${button.dataset.block}>`);
      } else if (button.dataset.action === 'checklist') {
        document.execCommand('insertHTML', false, '<ul><li><input type="checkbox"> List item</li></ul><p><br></p>');
      } else if (button.dataset.action === 'quote') {
        document.execCommand('formatBlock', false, '<blockquote>');
      } else if (button.dataset.action === 'code') {
        document.execCommand('insertHTML', false, '<pre><code>code goes here</code></pre><p><br></p>');
      } else if (button.dataset.action === 'link') {
        const url = await promptDialog({ title: 'Insert link', label: 'URL', placeholder: 'https://example.com', type: 'url' });
        if (url) document.execCommand('createLink', false, url);
      } else if (button.dataset.action === 'table') {
        const rows = Array.from({ length: 3 }, () => `<tr>${'<td>&nbsp;</td>'.repeat(3)}</tr>`).join('');
        document.execCommand('insertHTML', false, `<table><thead><tr><th>Column</th><th>Column</th><th>Column</th></tr></thead><tbody>${rows}</tbody></table><p><br></p>`);
      } else if (button.dataset.action === 'attach') {
        editorEl.querySelector('#note-file').click();
      }
      onEdit();
    });

    editorEl.querySelector('#note-file').addEventListener('change', async (event) => {
      const files = Array.from(event.target.files || []);
      for (const file of files) {
        if (file.size > 1.5 * 1024 * 1024) { toast(`${file.name} is larger than 1.5 MB and was skipped.`, { type: 'warning' }); continue; }
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const current = store.get('notes', state.selectedId);
        const attachments = [...(current.attachments || []), { id: uid('att_'), name: file.name, type: file.type, size: file.size, dataUrl }];
        await store.save('notes', { ...current, attachments });
        if (file.type.startsWith('image/')) {
          content.focus();
          document.execCommand('insertHTML', false, `<img src="${dataUrl}" alt="${escapeHtml(file.name)}" style="max-width:100%">`);
          onEdit();
        }
        toast(`${file.name} attached.`, { type: 'success' });
      }
      event.target.value = '';
      renderEditor();
    });
  };

  const renderAll = () => {
    renderList();
    renderEditor();
  };

  renderAll();

  if (ctx.query.new === '1') {
    setTimeout(() => root.querySelector('[data-action="new"]')?.click(), 60);
  }

  /* -------------------------------- events -------------------------------- */

  const selectNote = async (id) => {
    if (state.dirty) {
      // Force an immediate save of the note we are leaving.
      editorEl.querySelector('#note-content')?.blur();
      editorEl.querySelector('#note-title')?.blur();
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    state.selectedId = id;
    renderAll();
  };

  const onClick = async (event) => {
    const select = event.target.closest('[data-select]');
    if (select) { await selectNote(select.dataset.select); return; }
    if (event.target.closest('[data-action="new"]')) {
      const note = await store.save('notes', {
        title: '', content: '', folder: state.folder && state.folder !== '__unfiled__' ? state.folder : '',
        tags: [], color: '#5b5bd6', pinned: false,
      });
      state.selectedId = note.id;
      renderAll();
      setTimeout(() => editorEl.querySelector('#note-title')?.focus(), 30);
      return;
    }
    if (event.target.closest('[data-action="new-folder"]')) {
      const name = await promptDialog({ title: 'New folder', label: 'Folder name', placeholder: 'e.g. Work, Ideas, Meetings' });
      if (!name) return;
      if (FOLDERS().includes(name)) { toast('That folder already exists.', { type: 'warning' }); return; }
      const current = state.selectedId ? store.get('notes', state.selectedId) : null;
      if (current) await store.save('notes', { ...current, folder: name });
      else await store.save('notes', { title: '', content: '', folder: name, tags: [], color: '#5b5bd6' });
      state.folder = name;
      root.querySelector('#note-folder-filter').innerHTML = `<option value="">All folders</option>${FOLDERS().map((f) => `<option value="${escapeHtml(f)}" ${state.folder === f ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('')}<option value="__unfiled__">Unfiled</option>`;
      renderAll();
      toast('Folder created.', { type: 'success' });
      return;
    }
    const note = state.selectedId ? store.get('notes', state.selectedId) : null;
    if (!note) return;

    if (event.target.closest('[data-action="pin"]')) {
      await store.save('notes', { ...note, pinned: !note.pinned });
      renderAll();
      return;
    }
    if (event.target.closest('[data-action="delete"]')) {
      const ok = await confirmDialog({ title: 'Delete this note?', message: `“${escapeHtml(note.title || 'Untitled note')}” will be permanently deleted.`, confirmText: 'Delete note', danger: true });
      if (!ok) return;
      await store.remove('notes', note.id);
      state.selectedId = visibleNotes()[0]?.id || null;
      renderAll();
      toast('Note deleted.', { type: 'success' });
      return;
    }
    if (event.target.closest('[data-action="export"]')) {
      openExport(note);
    }
  };

  const onInput = (() => {
    let timer;
    return (event) => {
      if (event.target.id !== 'note-search') return;
      clearTimeout(timer);
      const value = event.target.value;
      timer = setTimeout(() => { state.search = value; renderList(); }, 140);
    };
  })();

  const onChange = (event) => {
    if (event.target.id === 'note-folder-filter') {
      state.folder = event.target.value;
      renderList();
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);

  const unsubscribe = store.on('change', (payload) => {
    if (payload.store === 'notes') renderList();
  });

  const beforeUnload = () => {
    if (state.dirty) editorEl.querySelector('#note-content')?.blur();
  };
  window.addEventListener('beforeunload', beforeUnload);

  return () => {
    if (state.dirty) {
      editorEl.querySelector('#note-content')?.blur();
      editorEl.querySelector('#note-title')?.blur();
    }
    unsubscribe();
    window.removeEventListener('beforeunload', beforeUnload);
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
  };
}

function wordCount(html) {
  const text = stripHtml(html).trim();
  if (!text) return '0 words';
  const words = text.split(/\s+/).length;
  return `${words} ${words === 1 ? 'word' : 'words'}`;
}

/* -------------------------------------------------------------------------- */
/* Export                                                                      */
/* -------------------------------------------------------------------------- */

function openExport(note) {
  const handle = openModal({
    title: 'Export note',
    subtitle: note.title || 'Untitled note',
    size: 'sm',
    body: `<div class="stack-sm">
      <button class="btn" data-export="md" style="justify-content:flex-start">${icon('file-text', 16)} Markdown (.md)</button>
      <button class="btn" data-export="txt" style="justify-content:flex-start">${icon('file', 16)} Plain text (.txt)</button>
      <button class="btn" data-export="html" style="justify-content:flex-start">${icon('globe', 16)} HTML (.html)</button>
      <button class="btn" data-export="pdf" style="justify-content:flex-start">${icon('prints', 16)} PDF / Print</button>
    </div>`,
    footer: '<button class="btn" data-close>Close</button>',
  });
  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.body.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-export]');
    if (!btn) return;
    const safeName = (note.title || 'note').replace(/[^\w\d\- ]+/g, '').trim() || 'note';
    if (btn.dataset.export === 'md') downloadText(htmlToMarkdown(note.content), `${safeName}.md`, 'text/markdown');
    else if (btn.dataset.export === 'txt') downloadText(stripHtml(note.content), `${safeName}.txt`);
    else if (btn.dataset.export === 'html') downloadText(noteHtml(note), `${safeName}.html`, 'text/html');
    else printNote(note);
    handle.close();
    if (btn.dataset.export !== 'pdf') toast('Note exported.', { type: 'success' });
  });
}

function noteHtml(note) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(note.title || 'Note')}</title>
  <style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:760px;margin:48px auto;padding:0 24px;line-height:1.7;color:#1a1a1a}h1,h2,h3{line-height:1.25}code{background:#f2f2f2;padding:2px 5px;border-radius:4px}pre{background:#f7f7f7;padding:14px;border-radius:8px;overflow:auto}blockquote{border-left:3px solid #888;padding-left:14px;color:#555}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 9px}img{max-width:100%}</style>
  </head><body><h1>${escapeHtml(note.title || 'Untitled note')}</h1><p style="color:#777;font-size:13px">${escapeHtml(fmtDateTime(note.updatedAt))}${note.folder ? ` · ${escapeHtml(note.folder)}` : ''}</p>${sanitizeHtml(note.content)}</body></html>`;
}

function printNote(note) {
  const printRoot = $('#print-root');
  printRoot.innerHTML = `<div class="paper" data-size="A4">
    <div class="paper-head">
      <div class="paper-head-text">
        <div class="paper-company">${escapeHtml(note.title || 'Untitled note')}</div>
        <div class="paper-doc-title">${escapeHtml(note.folder || 'Note')} · ${escapeHtml(fmtDate(note.updatedAt))}</div>
      </div>
      <div class="paper-meta">Taskio Notes</div>
    </div>
    ${sanitizeHtml(note.content)}
    <div class="paper-foot"><span>Taskio · Private notes</span><span>${escapeHtml(fmtDateTime(new Date()))}</span></div>
  </div>`;
  const cleanup = () => { printRoot.innerHTML = ''; window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  setTimeout(() => window.print(), 80);
}

function htmlToMarkdown(html) {
  const div = document.createElement('div');
  div.innerHTML = sanitizeHtml(html);
  const walk = (node) => {
    let out = '';
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) { out += child.textContent; return; }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      const tag = child.tagName.toLowerCase();
      const inner = walk(child);
      if (tag === 'h1') out += `\n# ${inner}\n`;
      else if (tag === 'h2') out += `\n## ${inner}\n`;
      else if (tag === 'h3') out += `\n### ${inner}\n`;
      else if (tag === 'h4') out += `\n#### ${inner}\n`;
      else if (tag === 'p') out += `\n${inner}\n`;
      else if (tag === 'br') out += '\n';
      else if (tag === 'strong' || tag === 'b') out += `**${inner}**`;
      else if (tag === 'em' || tag === 'i') out += `*${inner}*`;
      else if (tag === 'u') out += `<u>${inner}</u>`;
      else if (tag === 's' || tag === 'del' || tag === 'strike') out += `~~${inner}~~`;
      else if (tag === 'code') out += `\`${inner}\``;
      else if (tag === 'pre') out += `\n\`\`\`\n${child.textContent}\n\`\`\`\n`;
      else if (tag === 'blockquote') out += `\n> ${inner.trim().replace(/\n/g, '\n> ')}\n`;
      else if (tag === 'ul') out += `\n${Array.from(child.children).map((li) => `- ${walk(li).trim()}`).join('\n')}\n`;
      else if (tag === 'ol') out += `\n${Array.from(child.children).map((li, i) => `${i + 1}. ${walk(li).trim()}`).join('\n')}\n`;
      else if (tag === 'a') out += `[${inner}](${child.getAttribute('href') || ''})`;
      else if (tag === 'img') out += `![${child.getAttribute('alt') || ''}](${child.getAttribute('src') || ''})`;
      else if (tag === 'hr') out += '\n---\n';
      else if (tag === 'table') out += `\n${markdownTable(child)}\n`;
      else if (tag === 'input') out += child.hasAttribute('checked') ? '[x] ' : '[ ] ';
      else out += inner;
    });
    return out;
  };
  return walk(div).replace(/\n{3,}/g, '\n\n').trim();
}

function markdownTable(table) {
  const rows = Array.from(table.querySelectorAll('tr')).map((tr) => Array.from(tr.children).map((cell) => cell.textContent.trim()));
  if (!rows.length) return '';
  const header = `| ${rows[0].join(' | ')} |`;
  const divider = `| ${rows[0].map(() => '---').join(' | ')} |`;
  const body = rows.slice(1).map((row) => `| ${row.join(' | ')} |`).join('\n');
  return `${header}\n${divider}${body ? `\n${body}` : ''}`;
}
