/* ==========================================================================
   Taskio — modules/notes.js
   Rich-text notes with folders, tags, pinning, autosave, search, attachments
   and export to Markdown, plain text or PDF (via the print dialog).
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import {
  $, $$, escapeHtml, fmtDate, fmtRelative, sanitizeHtml, stripHtml, matchesQuery,
  uid, downloadText, truncate, debounce, fmtDateTime, todayISO, fmtBytes, downloadBlob,
} from '../core/utils.js';
import { openModal, confirmDialog, toast, toastError, emptyState, promptDialog } from '../core/ui.js';
import {
  TRANSLATE_LANGUAGES, languageLabel, hasBrowserTranslator, translateText, textToNoteHtml,
  googleTranslateUrl, GOOGLE_TRANSLATE_TEXT_LIMIT,
} from '../core/translate.js';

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
  const savedFolder = ctx.query.folder || store.lastFolder('notes', '');
  const validFolders = new Set(['', '__unfiled__', ...FOLDERS()]);
  state.folder = validFolders.has(savedFolder) ? savedFolder : '';
  if (ctx.query.folder && state.folder === ctx.query.folder) store.setLastFolder('notes', state.folder);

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
  let flushEditor = async () => {};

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
        <button class="icon-btn" data-cmd="undo" title="Undo (Ctrl+Z)" aria-label="Undo">${icon('rotate-ccw', 15)}</button>
        <button class="icon-btn" data-cmd="redo" title="Redo (Ctrl+Y)" aria-label="Redo">${icon('rotate', 15)}</button>
        <span class="tb-sep"></span>
        <button class="icon-btn" data-cmd="bold" title="Bold (Ctrl+B)" aria-label="Bold">${icon('bold', 15)}</button>
        <button class="icon-btn" data-cmd="italic" title="Italic (Ctrl+I)" aria-label="Italic">${icon('italic', 15)}</button>
        <button class="icon-btn" data-cmd="underline" title="Underline (Ctrl+U)" aria-label="Underline">${icon('underline', 15)}</button>
        <button class="icon-btn" data-cmd="strikeThrough" title="Strikethrough" aria-label="Strikethrough">${icon('strikethrough', 15)}</button>
        <label class="icon-btn tb-color-pick" title="Text colour" aria-label="Text colour">
          ${icon('palette', 15)}
          <input type="color" id="note-text-color" value="#d92d20" aria-label="Text colour" />
        </label>
        <label class="icon-btn tb-color-pick" title="Highlight colour" aria-label="Highlight colour">
          ${icon('highlighter', 15)}
          <input type="color" id="note-highlight-color" value="#ffe58a" aria-label="Highlight colour" />
        </label>
        <span class="tb-sep"></span>
        <button class="icon-btn" data-block="h1" title="Heading 1" aria-label="Heading 1">H1</button>
        <button class="icon-btn" data-block="h2" title="Heading 2">H2</button>
        <button class="icon-btn" data-block="h3" title="Heading 3">H3</button>
        <button class="icon-btn" data-block="p" title="Paragraph">¶</button>
        <span class="tb-sep"></span>
        <button class="icon-btn" data-cmd="insertUnorderedList" title="Bullet list" aria-label="Bullet list">${icon('list', 15)}</button>
        <button class="icon-btn" data-cmd="insertOrderedList" title="Numbered list" aria-label="Numbered list">${icon('list-ordered', 15)}</button>
        <button class="icon-btn" data-action="checklist" title="Checklist">${icon('check-square', 15)}</button>
        <button class="icon-btn" data-cmd="indent" title="Increase indent" aria-label="Increase indent">${icon('indent', 15)}</button>
        <button class="icon-btn" data-cmd="outdent" title="Decrease indent" aria-label="Decrease indent">${icon('outdent', 15)}</button>
        <span class="tb-sep"></span>
        <button class="icon-btn" data-cmd="justifyLeft" title="Align left" aria-label="Align left">${icon('align-left', 15)}</button>
        <button class="icon-btn" data-cmd="justifyCenter" title="Align centre" aria-label="Align centre">${icon('align-center', 15)}</button>
        <button class="icon-btn" data-cmd="justifyRight" title="Align right" aria-label="Align right">${icon('align-right', 15)}</button>
        <button class="icon-btn" data-cmd="justifyFull" title="Justify" aria-label="Justify">${icon('align-justify', 15)}</button>
        <select class="select tb-select" id="note-line-height" title="Line spacing" aria-label="Line spacing">
          <option value="">Spacing</option>
          <option value="1.2">1.2</option>
          <option value="1.5">1.5</option>
          <option value="1.8">1.8</option>
          <option value="2">2.0</option>
        </select>
        <span class="tb-sep"></span>
        <button class="icon-btn" data-block="blockquote" title="Quote">${icon('quote', 15)}</button>
        <button class="icon-btn" data-action="code" title="Code block">${icon('code', 15)}</button>
        <button class="icon-btn" data-action="link" title="Insert link">${icon('link', 15)}</button>
        <button class="icon-btn" data-action="table" title="Insert table">${icon('table', 15)}</button>
        <button class="icon-btn" data-action="separator" title="Insert separator" aria-label="Insert separator">${icon('separator', 15)}</button>
        <button class="icon-btn" data-action="attach" title="Attach a file">${icon('paperclip', 15)}</button>
        <span class="tb-sep"></span>
        <button class="icon-btn" data-action="clear-format" title="Clear formatting" aria-label="Clear formatting">${icon('remove-formatting', 15)}</button>
        <button class="btn btn-sm btn-ghost" data-action="translate" title="Translate selection or whole note">${icon('translate', 14)} Translate</button>
        <span class="push"></span>
        <span class="tiny subtle" id="word-count">${wordCount(note.content)}</span>
      </div>
      <div class="note-content" id="note-content" contenteditable="true" spellcheck="true" data-placeholder="Start writing…">${sanitizeHtml(note.content || '')}</div>
      ${note.attachments?.length ? `<div class="note-attachments" id="note-attachments">
        <div class="note-attachments-head"><span>${icon('paperclip', 13)} Attachments</span><span class="tiny subtle">${note.attachments.length}</span></div>
        <div class="note-attachment-list">
          ${note.attachments.map((att) => `
            <div class="note-attachment" data-attachment="${escapeHtml(att.id)}">
              <span class="note-attachment-icon">${icon(attachmentIconName(att), 16)}</span>
              <span class="note-attachment-main">
                <strong>${escapeHtml(att.name || 'Attachment')}</strong>
                <span>${escapeHtml(fmtBytes(Number(att.size) || 0))} · ${escapeHtml(attachmentKindLabel(att))}</span>
              </span>
              <button class="icon-btn sm" data-view-attachment="${escapeHtml(att.id)}" title="View ${escapeHtml(att.name || 'attachment')}" aria-label="View ${escapeHtml(att.name || 'attachment')}">${icon('eye', 14)}</button>
              <button class="icon-btn sm" data-download-attachment="${escapeHtml(att.id)}" title="Download ${escapeHtml(att.name || 'attachment')}" aria-label="Download ${escapeHtml(att.name || 'attachment')}">${icon('download', 14)}</button>
              <button class="icon-btn sm danger" data-remove-attachment="${escapeHtml(att.id)}" title="Remove attachment" aria-label="Remove ${escapeHtml(att.name || 'attachment')}">${icon('x', 14)}</button>
            </div>`).join('')}
        </div>
      </div>` : ''}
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
    const folderField = editorEl.querySelector('#note-folder');
    const tagsField = editorEl.querySelector('#note-tags');
    const colorField = editorEl.querySelector('#note-color');
    const noteId = note.id;
    let writeChain = Promise.resolve();
    let editVersion = 0;

    const syncCheckboxes = () => {
      content.querySelectorAll('input[type="checkbox"]').forEach((box) => {
        if (box.checked) box.setAttribute('checked', '');
        else box.removeAttribute('checked');
      });
    };

    const captureNote = () => {
      const current = store.get('notes', noteId);
      if (!current) return null;
      syncCheckboxes();
      return {
        ...current,
        id: noteId,
        title: title.value.trim(),
        content: sanitizeHtml(content.innerHTML),
        folder: folderField.value,
        tags: tagsField.value.split(',').map((t) => t.trim()).filter(Boolean),
        color: colorField.value,
        formatVersion: 2,
      };
    };

    const persist = () => {
      const updated = captureNote();
      if (!updated) return writeChain;
      const versionAtSave = editVersion;
      const stateEl = editorEl.querySelector('#save-state');
      if (stateEl?.isConnected) stateEl.innerHTML = '<span class="spinner" style="width:10px;height:10px;border-width:1.5px"></span> Saving…';
      writeChain = writeChain.then(async () => {
        const current = store.get('notes', noteId);
        if (!current) return;
        await store.save('notes', { ...updated, id: noteId, createdAt: current.createdAt || updated.createdAt });
        if (state.selectedId === noteId && versionAtSave === editVersion && editorEl.contains(content)) {
          state.dirty = false;
          const liveState = editorEl.querySelector('#save-state');
          if (liveState) liveState.innerHTML = `${icon('check', 11)} Saved`;
          const wc = editorEl.querySelector('#word-count');
          if (wc) wc.textContent = wordCount(updated.content);
        }
      }).catch((error) => {
        toastError(error);
      });
      return writeChain;
    };

    const save = debounce(persist, 700);
    const flushSave = async () => {
      save.cancel();
      await persist();
    };
    flushEditor = flushSave;

    const onEdit = () => {
      editVersion += 1;
      state.dirty = true;
      const stateEl = editorEl.querySelector('#save-state');
      if (stateEl) stateEl.textContent = 'Editing…';
      save();
    };

    const flushIfDirty = () => { if (state.dirty) flushSave().catch(() => {}); };
    title.addEventListener('input', onEdit);
    content.addEventListener('input', onEdit);
    folderField.addEventListener('change', onEdit);
    tagsField.addEventListener('input', onEdit);
    colorField.addEventListener('change', onEdit);

    // Save on blur so switching notes never loses the last keystrokes.
    content.addEventListener('blur', flushIfDirty);
    title.addEventListener('blur', flushIfDirty);
    folderField.addEventListener('blur', flushIfDirty);
    tagsField.addEventListener('blur', flushIfDirty);
    colorField.addEventListener('blur', flushIfDirty);

    const toolbar = editorEl.querySelector('.editor-toolbar');
    let toolbarRange = null;

    const rangeInsideContent = () => {
      const selection = window.getSelection();
      if (!selection || !selection.rangeCount) return null;
      const range = selection.getRangeAt(0);
      if (!range || !content.contains(range.commonAncestorContainer)) return null;
      return range.cloneRange();
    };

    const restoreContentSelection = (range = toolbarRange) => {
      content.focus({ preventScroll: true });
      if (!range || !range.startContainer?.isConnected || !content.contains(range.commonAncestorContainer)) return false;
      const selection = window.getSelection();
      if (!selection) return false;
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    };

    const rememberSelection = () => {
      const range = rangeInsideContent();
      if (range) toolbarRange = range;
    };
    content.addEventListener('keyup', rememberSelection);
    content.addEventListener('mouseup', rememberSelection);

    toolbar.addEventListener('mousedown', (event) => {
      rememberSelection();
      // Keep the selection in the editor when using toolbar buttons.
      if (event.target.closest('button')) event.preventDefault();
    });

    const runCommand = (cmd, showUi = false, value = null) => {
      if (typeof document.execCommand !== 'function') return false;
      try { return document.execCommand(cmd, Boolean(showUi), value); } catch { return false; }
    };
    const runStyled = (cmd, value = null) => {
      runCommand('styleWithCSS', false, true);
      const ok = runCommand(cmd, false, value);
      runCommand('styleWithCSS', false, false);
      return ok;
    };

    const applyInlineStyle = (prop, value, { command, fallbackTag }) => {
      restoreContentSelection();
      const selection = window.getSelection();
      const hasSelection = Boolean(selection && selection.rangeCount);
      if (!hasSelection || selection.isCollapsed) {
        toast('Select some text in the note first.', { type: 'info', duration: 2200 });
        return false;
      }
      const ok = runStyled(command, value);
      if (ok) return true;
      const range = selection.getRangeAt(0);
      if (!content.contains(range.commonAncestorContainer)) return false;
      const wrapper = document.createElement(fallbackTag);
      if (prop === 'color') wrapper.style.color = value;
      else wrapper.style.backgroundColor = value;
      try {
        range.surroundContents(wrapper);
      } catch {
        wrapper.append(range.extractContents());
        range.insertNode(wrapper);
      }
      selection.removeAllRanges();
      const next = document.createRange();
      next.selectNodeContents(wrapper);
      selection.addRange(next);
      toolbarRange = next.cloneRange();
      return true;
    };

    editorEl.querySelector('#note-text-color')?.addEventListener('change', (event) => {
      const value = event.target.value;
      if (applyInlineStyle('color', value, { command: 'foreColor', fallbackTag: 'span' })) onEdit();
    });
    editorEl.querySelector('#note-highlight-color')?.addEventListener('change', (event) => {
      const value = event.target.value;
      if (applyInlineStyle('background-color', value, { command: 'hiliteColor', fallbackTag: 'mark' })) onEdit();
    });

    toolbar.addEventListener('click', async (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      content.focus();

      if (button.dataset.cmd) {
        const cmd = button.dataset.cmd;
        if (['justifyLeft', 'justifyCenter', 'justifyRight', 'justifyFull', 'indent', 'outdent'].includes(cmd)) runStyled(cmd);
        else runCommand(cmd);
      } else if (button.dataset.block) {
        runCommand('formatBlock', false, `<${button.dataset.block}>`);
      } else if (button.dataset.action === 'checklist') {
        runCommand('insertHTML', false, '<ul><li><input type="checkbox"> List item</li></ul><p><br></p>');
      } else if (button.dataset.action === 'code') {
        runCommand('insertHTML', false, '<pre><code>code goes here</code></pre><p><br></p>');
      } else if (button.dataset.action === 'separator') {
        if (!runCommand('insertHorizontalRule', false)) {
          runCommand('insertHTML', false, '<hr><p><br></p>');
        }
      } else if (button.dataset.action === 'clear-format') {
        runCommand('removeFormat');
        const selection = window.getSelection();
        const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
        if (range && content.contains(range.commonAncestorContainer)) {
          content.querySelectorAll('[style]').forEach((el) => {
            try { if (range.intersectsNode(el)) el.removeAttribute('style'); } catch { /* ignore */ }
          });
        }
      } else if (button.dataset.action === 'link') {
        const linkRange = rangeInsideContent();
        const url = await promptDialog({ title: 'Insert link', label: 'URL', placeholder: 'https://example.com', type: 'url' });
        if (url) {
          restoreContentSelection(linkRange || toolbarRange);
          runCommand('createLink', false, url);
        }
      } else if (button.dataset.action === 'table') {
        const rows = Array.from({ length: 3 }, () => `<tr>${'<td>&nbsp;</td>'.repeat(3)}</tr>`).join('');
        runCommand('insertHTML', false, `<table><thead><tr><th>Column</th><th>Column</th><th>Column</th></tr></thead><tbody>${rows}</tbody></table><p><br></p>`);
      } else if (button.dataset.action === 'attach') {
        editorEl.querySelector('#note-file').click();
        return;
      } else if (button.dataset.action === 'translate') {
        const selection = window.getSelection();
        let savedRange = null;
        if (selection && selection.rangeCount) {
          const range = selection.getRangeAt(0);
          if (content.contains(range.commonAncestorContainer)) savedRange = range.cloneRange();
        }
        openTranslateModal(store.get('notes', state.selectedId), content, savedRange, () => {
          onEdit();
          save.flush();
        });
        return;
      }
      onEdit();
    });

    editorEl.querySelector('#note-line-height')?.addEventListener('change', (event) => {
      const value = event.target.value;
      content.focus();
      const selection = window.getSelection();
      const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
      const blocks = [];
      if (range && content.contains(range.commonAncestorContainer)) {
        content.querySelectorAll('p,div,li,h1,h2,h3,h4,blockquote,pre').forEach((block) => {
          try { if (range.intersectsNode(block)) blocks.push(block); } catch { /* ignore */ }
        });
      }
      if (!blocks.length) content.querySelectorAll('p,div,li,h1,h2,h3,h4,blockquote,pre').forEach((block) => blocks.push(block));
      blocks.forEach((block) => {
        if (value) block.style.lineHeight = value;
        else block.style.removeProperty('line-height');
        if (block.getAttribute('style') === '') block.removeAttribute('style');
      });
      onEdit();
    });

    editorEl.querySelector('#note-file').addEventListener('change', async (event) => {
      const files = Array.from(event.target.files || []);
      let attached = false;
      for (const file of files) {
        if (file.size > 1.5 * 1024 * 1024) { toast(`${file.name} is larger than 1.5 MB and was skipped.`, { type: 'warning' }); continue; }
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        // Persist any edits to the note body before appending the attachment
        // record so neither change overwrites the other.
        await flushSave();
        const current = store.get('notes', noteId);
        if (!current) break;
        const attachments = [...(current.attachments || []), { id: uid('att_'), name: file.name, type: file.type, size: file.size, dataUrl }];
        await store.save('notes', { ...current, attachments });
        if (file.type.startsWith('image/')) {
          content.focus();
          document.execCommand?.('insertHTML', false, `<img src="${dataUrl}" alt="${escapeHtml(file.name)}" style="max-width:100%">`);
          onEdit();
        }
        attached = true;
        toast(`${file.name} attached.`, { type: 'success' });
      }
      event.target.value = '';
      if (state.dirty) await flushSave();
      if (attached) renderEditor();
    });

    const attachmentsEl = editorEl.querySelector('#note-attachments');
    if (attachmentsEl) {
      const findAttachment = (id) => (store.get('notes', noteId)?.attachments || []).find((item) => item.id === id);
      attachmentsEl.addEventListener('click', async (event) => {
        const viewBtn = event.target.closest('[data-view-attachment]');
        if (viewBtn) {
          const att = findAttachment(viewBtn.dataset.viewAttachment);
          if (att) openAttachmentViewer(att, store.get('notes', noteId)?.title || 'Note');
          return;
        }
        const downloadBtn = event.target.closest('[data-download-attachment]');
        if (downloadBtn) {
          const att = findAttachment(downloadBtn.dataset.downloadAttachment);
          if (att) downloadAttachment(att);
          return;
        }
        const removeBtn = event.target.closest('[data-remove-attachment]');
        if (removeBtn) {
          const att = findAttachment(removeBtn.dataset.removeAttachment);
          if (!att) return;
          const ok = await confirmDialog({
            title: 'Remove attachment?',
            message: `“${escapeHtml(att.name || 'Attachment')}” will be removed from this note. Existing content in the note is not changed.`,
            confirmText: 'Remove attachment',
            danger: true,
          });
          if (!ok) return;
          await flushSave();
          const current = store.get('notes', noteId);
          if (!current) return;
          const remaining = (current.attachments || []).filter((item) => item.id !== att.id);
          await store.save('notes', { ...current, attachments: remaining });
          toast('Attachment removed.', { type: 'success' });
          renderEditor();
        }
      });
    }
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
    if (state.dirty) await flushEditor();
    state.selectedId = id;
    renderAll();
  };

  const onClick = async (event) => {
    const select = event.target.closest('[data-select]');
    if (select) { await selectNote(select.dataset.select); return; }
    if (event.target.closest('[data-action="new"]')) {
      if (state.dirty) await flushEditor();
      const note = await store.save('notes', {
        title: '', content: '', folder: state.folder && state.folder !== '__unfiled__' ? state.folder : '',
        tags: [], color: '#5b5bd6', pinned: false,
      });
      state.dirty = false;
      state.selectedId = note.id;
      renderAll();
      setTimeout(() => editorEl.querySelector('#note-title')?.focus(), 30);
      return;
    }
    if (event.target.closest('[data-action="new-folder"]')) {
      const name = await promptDialog({ title: 'New folder', label: 'Folder name', placeholder: 'e.g. Work, Ideas, Meetings' });
      if (!name) return;
      if (FOLDERS().includes(name)) { toast('That folder already exists.', { type: 'warning' }); return; }
      if (state.dirty) await flushEditor();
      const current = state.selectedId ? store.get('notes', state.selectedId) : null;
      if (current) await store.save('notes', { ...current, folder: name });
      else await store.save('notes', { title: '', content: '', folder: name, tags: [], color: '#5b5bd6' });
      state.dirty = false;
      state.folder = name;
      store.setLastFolder('notes', name);
      root.querySelector('#note-folder-filter').innerHTML = `<option value="">All folders</option>${FOLDERS().map((f) => `<option value="${escapeHtml(f)}" ${state.folder === f ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('')}<option value="__unfiled__">Unfiled</option>`;
      renderAll();
      toast('Folder created.', { type: 'success' });
      return;
    }
    if (!state.selectedId || !store.get('notes', state.selectedId)) return;
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (['pin', 'delete', 'export'].includes(action) && state.dirty) await flushEditor();
    const note = store.get('notes', state.selectedId);
    if (!note) return;

    if (action === 'pin') {
      await store.save('notes', { ...note, pinned: !note.pinned });
      renderAll();
      return;
    }
    if (action === 'delete') {
      const ok = await confirmDialog({ title: 'Delete this note?', message: `“${escapeHtml(note.title || 'Untitled note')}” will be permanently deleted.`, confirmText: 'Delete note', danger: true });
      if (!ok) return;
      await store.remove('notes', note.id);
      state.dirty = false;
      state.selectedId = visibleNotes()[0]?.id || null;
      renderAll();
      toast('Note deleted.', { type: 'success' });
      return;
    }
    if (action === 'export') {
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
      store.setLastFolder('notes', state.folder);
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
    if (state.dirty) flushEditor().catch(() => {});
  };
  window.addEventListener('beforeunload', beforeUnload);

  return () => {
    if (state.dirty) flushEditor().catch(() => {});
    flushEditor = async () => {};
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
/* Optional translation (explicit user action only)                            */
/* -------------------------------------------------------------------------- */

function htmlToPlainText(html) {
  const container = document.createElement('div');
  container.innerHTML = sanitizeHtml(html);
  const parts = [];
  const blockTags = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'pre', 'tr']);
  const walk = (node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) { parts.push(child.textContent); return; }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      const tag = child.tagName.toLowerCase();
      if (tag === 'br') { parts.push('\n'); return; }
      if (tag === 'input' && String(child.type).toLowerCase() === 'checkbox') {
        parts.push(child.hasAttribute('checked') ? '[x] ' : '[ ] ');
        return;
      }
      const block = blockTags.has(tag);
      if (block) {
        if (parts.length && !String(parts[parts.length - 1]).endsWith('\n')) parts.push('\n');
        if (tag === 'li') parts.push('- ');
      }
      walk(child);
      if (block && !String(parts[parts.length - 1]).endsWith('\n')) parts.push('\n');
    });
  };
  walk(container);
  return parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function openTranslateModal(note, contentEl, savedRange, onApplied) {
  const hasRangeSelection = Boolean(
    savedRange
    && !savedRange.collapsed
    && savedRange.startContainer.isConnected
    && contentEl.contains(savedRange.commonAncestorContainer)
  );
  const selectedText = hasRangeSelection ? String(savedRange.toString()) : '';
  const text = hasRangeSelection && selectedText.trim() ? selectedText : htmlToPlainText(contentEl.innerHTML);
  if (!text.trim()) {
    toast('Add some text to the note before translating.', { type: 'warning' });
    return;
  }
  const mode = hasRangeSelection && selectedText.trim() ? 'selection' : 'whole';
  const navLang = String(navigator.language || 'en').slice(0, 2).toLowerCase();
  const defaultTarget = TRANSLATE_LANGUAGES.some((lang) => lang.code === navLang) ? 'hi' : 'en';
  const endpoint = String(store.setting('translateEndpoint') || '').trim();
  const apiKey = String(store.setting('translateApiKey') || '').trim();
  const browserAvailable = hasBrowserTranslator();
  const providerHint = browserAvailable
    ? 'Your browser’s built-in Translator API is available and will be used first in Auto mode. Google Translate can also translate inside the note or open in a new tab.'
    : endpoint
      ? 'Your browser has no built-in Translator API, so Auto mode uses the LibreTranslate-compatible endpoint from Settings. Google Translate can also translate inside the note or open in a new tab.'
      : 'Translation is optional and requires a provider in Auto mode: use the built-in Translator API or configure a LibreTranslate-compatible endpoint in Settings → News & translation. You can also choose Google Translate or open Google Translate in a new tab.';

  let translatedText = '';
  let activeTarget = defaultTarget;

  const optionList = (items, selected) => items.map((item) => `<option value="${escapeHtml(item.value)}" ${item.value === selected ? 'selected' : ''}>${escapeHtml(item.label)}</option>`).join('');

  const handle = openModal({
    title: 'Translate note',
    subtitle: mode === 'selection' ? `Selected passage · ${selectedText.trim().length} characters` : `Whole note · ${text.length} characters`,
    iconName: 'translate',
    size: 'lg',
    body: `<div class="translate-panel">
      <p class="hint" style="display:flex;gap:6px;align-items:flex-start">${icon('info', 14)}<span>${escapeHtml(providerHint)} Nothing is sent anywhere until you press Translate.</span></p>
      <div class="form-grid">
        <div class="field"><label for="tr-source">From</label><select class="select" id="tr-source">${optionList([{ value: 'auto', label: 'Auto-detect' }, ...TRANSLATE_LANGUAGES.map((l) => ({ value: l.code, label: l.label }))], 'auto')}</select></div>
        <div class="field"><label for="tr-target">To</label><select class="select" id="tr-target">${optionList(TRANSLATE_LANGUAGES.map((l) => ({ value: l.code, label: l.label })), defaultTarget)}</select></div>
        <div class="field span-2"><label for="tr-provider">Translator</label><select class="select" id="tr-provider">${optionList([
          { value: 'auto', label: 'Auto — browser translator or configured endpoint' },
          { value: 'google', label: 'Google Translate (translate inside this note)' },
        ], 'auto')}</select></div>
      </div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <button class="btn btn-primary" data-translate-run>${icon('translate', 15)} Translate</button>
        <a class="btn" id="tr-open-google" href="${escapeHtml(googleTranslateUrl(text, { source: 'auto', target: defaultTarget }))}" target="_blank" rel="noopener noreferrer">${icon('external-link', 15)} Open Google Translate</a>
        <span class="tiny subtle" id="tr-meta"></span>
      </div>
      <div class="sync-error" id="tr-error" role="alert" hidden></div>
      <div class="translate-preview" id="tr-preview" hidden></div>
      <p class="translate-meta" id="tr-extra"></p>
    </div>`,
    footer: `<button class="btn" data-cancel>Close</button>
      <button class="btn" data-translate-copy disabled>${icon('copy', 14)} Copy</button>
      <button class="btn" data-translate-insert disabled>${icon('plus', 14)} Insert at end</button>
      <button class="btn btn-primary" data-translate-apply disabled>${mode === 'selection' ? 'Replace selection' : 'Replace note content'}</button>`,
  });

  const sourceEl = handle.modal.querySelector('#tr-source');
  const targetEl = handle.modal.querySelector('#tr-target');
  const providerEl = handle.modal.querySelector('#tr-provider');
  const googleLink = handle.modal.querySelector('#tr-open-google');
  const runBtn = handle.modal.querySelector('[data-translate-run]');
  const errorEl = handle.modal.querySelector('#tr-error');
  const previewEl = handle.modal.querySelector('#tr-preview');
  const metaEl = handle.modal.querySelector('#tr-meta');
  const copyBtn = handle.footer.querySelector('[data-translate-copy]');
  const insertBtn = handle.footer.querySelector('[data-translate-insert]');
  const applyBtn = handle.footer.querySelector('[data-translate-apply]');

  handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);

  const updateGoogleLink = () => {
    if (!googleLink) return;
    googleLink.href = googleTranslateUrl(text, { source: sourceEl.value, target: targetEl.value });
    googleLink.title = text.length > GOOGLE_TRANSLATE_TEXT_LIMIT
      ? `Google Translate accepts up to ${GOOGLE_TRANSLATE_TEXT_LIMIT.toLocaleString()} characters in the link; the first ${GOOGLE_TRANSLATE_TEXT_LIMIT.toLocaleString()} are included.`
      : 'Open Google Translate in a new tab';
  };
  sourceEl.addEventListener('change', updateGoogleLink);
  targetEl.addEventListener('change', updateGoogleLink);
  updateGoogleLink();
  const extraEl = handle.modal.querySelector('#tr-extra');
  if (extraEl && text.length > GOOGLE_TRANSLATE_TEXT_LIMIT) {
    extraEl.textContent = `This note is longer than ${GOOGLE_TRANSLATE_TEXT_LIMIT.toLocaleString()} characters. Google Translate opened in a new tab receives the first ${GOOGLE_TRANSLATE_TEXT_LIMIT.toLocaleString()} characters; translating inside the note handles the full text (up to 12,000 characters).`;
  }

  const showError = (message) => {
    errorEl.hidden = false;
    errorEl.textContent = message;
  };

  runBtn.addEventListener('click', async () => {
    errorEl.hidden = true;
    translatedText = '';
    copyBtn.disabled = true;
    insertBtn.disabled = true;
    applyBtn.disabled = true;
    previewEl.hidden = true;
    previewEl.innerHTML = '';
    metaEl.textContent = '';
    runBtn.disabled = true;
    runBtn.innerHTML = '<span class="spinner" style="width:13px;height:13px;border-width:2px"></span> Translating…';
    activeTarget = targetEl.value;
    try {
      const source = sourceEl.value === 'auto' ? undefined : sourceEl.value;
      const result = await translateText(text, {
        source,
        target: activeTarget,
        endpoint,
        apiKey,
        provider: providerEl?.value || 'auto',
      });
      translatedText = result.text;
      previewEl.innerHTML = textToNoteHtml(translatedText, escapeHtml);
      previewEl.hidden = false;
      const providerLabel = result.provider === 'google'
        ? 'Google Translate'
        : result.provider === 'browser'
          ? 'browser translator'
          : 'configured endpoint';
      metaEl.textContent = `Translated to ${languageLabel(activeTarget)} · ${providerLabel}`;
      copyBtn.disabled = false;
      insertBtn.disabled = false;
      applyBtn.disabled = false;
    } catch (error) {
      showError(error.message || 'Translation is not available right now.');
      previewEl.hidden = true;
    } finally {
      runBtn.disabled = false;
      runBtn.innerHTML = `${icon('translate', 15)} Translate`;
    }
  });

  const afterApply = async (message) => {
    try { await store.saveSettings({ notesLastTranslation: activeTarget }, { silent: true }); } catch { /* ignore */ }
    onApplied?.();
    toast(message, { type: 'success' });
    handle.close();
  };

  copyBtn.addEventListener('click', async () => {
    if (!translatedText) return;
    try {
      await navigator.clipboard.writeText(translatedText);
      toast('Translated text copied.', { type: 'success' });
    } catch {
      const area = document.createElement('textarea');
      area.value = translatedText;
      area.style.cssText = 'position:fixed;opacity:0';
      document.body.append(area);
      area.select();
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      area.remove();
      toast(ok ? 'Translated text copied.' : 'Could not access the clipboard.', { type: ok ? 'success' : 'warning' });
    }
  });

  const safeTranslatedHtml = () => sanitizeHtml(textToNoteHtml(translatedText, escapeHtml));

  insertBtn.addEventListener('click', async () => {
    if (!translatedText) return;
    contentEl.insertAdjacentHTML('beforeend', safeTranslatedHtml());
    await afterApply('Translated text added at the end of the note.');
  });

  applyBtn.addEventListener('click', async () => {
    if (!translatedText) return;
    if (mode === 'whole') {
      contentEl.innerHTML = safeTranslatedHtml();
      await afterApply('Note content replaced with the translation.');
      return;
    }
    if (!savedRange || !savedRange.startContainer.isConnected || !contentEl.contains(savedRange.commonAncestorContainer)) {
      showError('The original selection is no longer available. Choose “Insert at end” or reopen the note and translate again.');
      return;
    }
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(savedRange);
    savedRange.deleteContents();
    const temp = document.createElement('div');
    temp.innerHTML = safeTranslatedHtml();
    const fragment = document.createDocumentFragment();
    while (temp.firstChild) fragment.append(temp.firstChild);
    savedRange.insertNode(fragment);
    if (selection) selection.collapseToEnd?.();
    await afterApply('Selected text replaced with the translation.');
  });

  setTimeout(() => handle.modal.querySelector('[data-translate-run]')?.focus(), 40);
}

/* -------------------------------------------------------------------------- */
/* Attachments                                                                 */
/* -------------------------------------------------------------------------- */

function attachmentKind(att) {
  const type = String(att?.type || '').toLowerCase();
  const name = String(att?.name || '').toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('text/') || /\.(txt|md|csv|json|xml|log|js|ts|css|html|yml|yaml)$/i.test(name)) return 'text';
  return 'file';
}

function attachmentIconName(att) {
  const kind = attachmentKind(att);
  if (kind === 'image') return 'image';
  if (kind === 'pdf') return 'file-pdf';
  if (kind === 'text') return 'file-text';
  if (kind === 'audio') return 'music';
  return 'file';
}

function attachmentKindLabel(att) {
  const kind = attachmentKind(att);
  if (kind === 'image') return 'Image';
  if (kind === 'pdf') return 'PDF';
  if (kind === 'text') return 'Text';
  if (kind === 'audio') return 'Audio';
  if (kind === 'video') return 'Video';
  return att?.type || 'File';
}

function dataUrlToBlob(dataUrl) {
  const value = String(dataUrl || '');
  const comma = value.indexOf(',');
  if (!value.startsWith('data:') || comma < 0) throw new Error('The attachment data is invalid.');
  const meta = value.slice(5, comma);
  const isBase64 = /;base64/i.test(meta);
  const mime = meta.split(';')[0] || 'application/octet-stream';
  const payload = value.slice(comma + 1);
  if (!isBase64) return new Blob([decodeURIComponent(payload)], { type: mime });
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function decodeDataUrlText(dataUrl) {
  const value = String(dataUrl || '');
  const comma = value.indexOf(',');
  if (!value.startsWith('data:') || comma < 0) return '';
  const meta = value.slice(5, comma);
  const payload = value.slice(comma + 1);
  try {
    if (!/;base64/i.test(meta)) return decodeURIComponent(payload);
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    if (typeof TextDecoder === 'function') return new TextDecoder('utf-8').decode(bytes);
    return decodeURIComponent(Array.from(bytes, (byte) => `%${byte.toString(16).padStart(2, '0')}`).join(''));
  } catch {
    return '';
  }
}

function downloadAttachment(att) {
  if (!att?.dataUrl) {
    toast('This attachment has no stored file data.', { type: 'warning' });
    return;
  }
  const name = att.name || 'attachment';
  try {
    downloadBlob(dataUrlToBlob(att.dataUrl), name);
  } catch {
    const link = document.createElement('a');
    link.href = att.dataUrl;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
  }
  toast(`${name} downloaded.`, { type: 'success', duration: 1800 });
}

async function openAttachmentViewer(att, noteTitle) {
  if (!att?.dataUrl) {
    toast('This attachment has no stored file data.', { type: 'warning' });
    return;
  }
  const kind = attachmentKind(att);
  let preview = '';
  if (kind === 'image') {
    preview = `<div class="attachment-preview attachment-preview-image"><img src="${escapeHtml(att.dataUrl)}" alt="${escapeHtml(att.name || 'Image attachment')}" /></div>`;
  } else if (kind === 'pdf') {
    preview = `<div class="attachment-preview attachment-preview-pdf"><iframe src="${escapeHtml(att.dataUrl)}" title="${escapeHtml(att.name || 'PDF attachment')}"></iframe></div>
      <p class="hint">If the PDF does not display in your browser, use Download PDF.</p>`;
  } else if (kind === 'text') {
    const content = await decodeDataUrlText(att.dataUrl);
    preview = `<pre class="attachment-preview attachment-preview-text">${escapeHtml(content.slice(0, 100_000) || 'This file is empty.')}</pre>
      ${content.length > 100_000 ? '<p class="hint">Preview truncated at 100,000 characters. Download the file to see the whole content.</p>' : ''}`;
  } else if (kind === 'audio') {
    preview = `<div class="attachment-preview attachment-preview-media"><audio controls src="${escapeHtml(att.dataUrl)}"></audio></div>`;
  } else if (kind === 'video') {
    preview = `<div class="attachment-preview attachment-preview-media"><video controls src="${escapeHtml(att.dataUrl)}"></video></div>`;
  } else {
    preview = `<div class="attachment-preview attachment-preview-generic">
      <span class="note-attachment-icon">${icon(attachmentIconName(att), 28)}</span>
      <strong>${escapeHtml(att.name || 'Attachment')}</strong>
      <span>${escapeHtml(fmtBytes(Number(att.size) || 0))} · ${escapeHtml(attachmentKindLabel(att))}</span>
      <p class="hint">This file type cannot be previewed here. Download it to open it with a compatible app.</p>
    </div>`;
  }
  const handle = openModal({
    title: att.name || 'Attachment',
    subtitle: `${noteTitle || 'Note'} · ${fmtBytes(Number(att.size) || 0)}`,
    iconName: attachmentIconName(att),
    size: 'lg',
    body: `<div class="attachment-viewer">${preview}<div id="attachment-preview-error" class="sync-error" role="alert" hidden></div></div>`,
    footer: `<button class="btn" data-close>Close</button>
      <button class="btn btn-primary" data-download-modal>${icon('download', 15)} Download</button>`,
  });
  handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
  handle.footer.querySelector('[data-download-modal]').addEventListener('click', () => downloadAttachment(att));
  handle.body.querySelector('img')?.addEventListener('error', () => {
    const error = handle.body.querySelector('#attachment-preview-error');
    if (!error) return;
    error.hidden = false;
    error.textContent = 'The image preview could not be loaded. Download the attachment to open it.';
  });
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
      else if (tag === 'mark') out += `==${inner}==`;
      else if (tag === 'span' && (child.style.color || child.style.backgroundColor)) {
        const style = [];
        if (child.style.color) style.push(`color:${child.style.color}`);
        if (child.style.backgroundColor) style.push(`background-color:${child.style.backgroundColor}`);
        out += `<span style="${style.join(';')}">${inner}</span>`;
      }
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
