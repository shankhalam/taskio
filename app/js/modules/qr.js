/* ==========================================================================
   Taskio — modules/qr.js
   QR code and 1D barcode generator. Runs fully offline, generates live SVG
   previews and exports crisp PNG or SVG files.
   ========================================================================== */

import { icon } from '../core/icons.js';
import { escapeHtml, downloadBlob, downloadText, copyText, debounce } from '../core/utils.js';
import { toast, toastError, openModal } from '../core/ui.js';
import { encodeQR, qrToSvg, QR_MAX_BYTES } from '../core/qr.js';
import { BARCODE_FORMATS, encodeBarcode, barcodeToSvg } from '../core/barcode.js';

const state = {
  tab: 'qr',
  qr: {
    data: 'https://github.com/shankhalam/taskio',
    size: 320,
    margin: 4,
    ecc: 'M',
    foreground: '#111827',
    background: '#ffffff',
  },
  barcode: {
    format: 'code128',
    value: 'TASKIO-2026-001',
    moduleWidth: 2,
    barHeight: 96,
    foreground: '#111827',
    background: '#ffffff',
    showText: true,
  },
};

/** Build QR payloads for common data types. */
export function buildQrPayload(kind, values = {}) {
  switch (kind) {
    case 'wifi': {
      const escape = (value) => String(value || '').replace(/([\\;,:"])/g, '\\$1');
      const type = values.security || 'WPA';
      const hidden = values.hidden ? 'H:true;' : '';
      const password = type === 'nopass' ? '' : `P:${escape(values.password)};`;
      return `WIFI:T:${type};S:${escape(values.ssid)};${password}${hidden};`;
    }
    case 'email': {
      const params = [];
      if (values.subject) params.push(`subject=${encodeURIComponent(values.subject)}`);
      if (values.body) params.push(`body=${encodeURIComponent(values.body)}`);
      return `mailto:${values.address || ''}${params.length ? `?${params.join('&')}` : ''}`;
    }
    case 'phone':
      return `tel:${String(values.phone || '').replace(/[^\d+]/g, '')}`;
    case 'sms':
      return `SMSTO:${String(values.phone || '').replace(/[^\d+]/g, '')}:${values.message || ''}`;
    case 'vcard':
      return [
        'BEGIN:VCARD', 'VERSION:3.0',
        `N:${values.last || ''};${values.first || ''};;;`,
        `FN:${[values.first, values.last].filter(Boolean).join(' ')}`,
        values.org ? `ORG:${values.org}` : '',
        values.title ? `TITLE:${values.title}` : '',
        values.phone ? `TEL;TYPE=CELL:${values.phone}` : '',
        values.email ? `EMAIL:${values.email}` : '',
        values.url ? `URL:${values.url}` : '',
        'END:VCARD',
      ].filter(Boolean).join('\n');
    default:
      return String(values.text || '');
  }
}

function currentQrSvg() {
  const qr = state.qr;
  return qrToSvg(qr.data, {
    ecc: qr.ecc,
    size: qr.size,
    margin: Number(qr.margin),
    dark: qr.foreground,
    light: qr.background,
  });
}

function currentBarcodeSvg() {
  const bc = state.barcode;
  return barcodeToSvg(bc.format, bc.value, {
    moduleWidth: Number(bc.moduleWidth),
    barHeight: Number(bc.barHeight),
    foreground: bc.foreground,
    background: bc.background,
    showText: bc.showText,
  });
}

async function svgToPngBlob(svg, width, height, scale = 2) {
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('Could not rasterise the SVG preview.'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is not available in this browser.');
    context.imageSmoothingEnabled = false;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('PNG export is not supported by this browser.');
    return png;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function parseSvgDimensions(svg) {
  const width = Number(/\bwidth="(\d+(?:\.\d+)?)"/.exec(svg)?.[1]) || 320;
  const height = Number(/\bheight="(\d+(?:\.\d+)?)"/.exec(svg)?.[1]) || 320;
  return { width: Math.ceil(width), height: Math.ceil(height) };
}

export async function renderQr(view) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('qr', 13)} Tools</div>
        <h1>QR &amp; Barcode Generator</h1>
        <p class="page-sub">Create QR codes and scannable barcodes instantly. Everything is generated on this device — nothing is uploaded.</p>
      </div>
      <div class="page-actions">
        <div class="segmented" role="tablist" aria-label="Generator type">
          <button role="tab" data-gen-tab="qr" class="${state.tab === 'qr' ? 'is-active' : ''}" aria-selected="${state.tab === 'qr'}">${icon('qr', 14)} QR Code</button>
          <button role="tab" data-gen-tab="barcode" class="${state.tab === 'barcode' ? 'is-active' : ''}" aria-selected="${state.tab === 'barcode'}">${icon('barcode', 14)} Barcode</button>
        </div>
      </div>
    </div>

    <div class="gen-layout">
      <section class="card" id="gen-controls">
        <div class="card-head"><h3 id="gen-controls-title"></h3><span class="tiny subtle" id="gen-controls-hint"></span></div>
        <div class="card-body" id="gen-form"></div>
      </section>
      <section class="card">
        <div class="card-head">
          <h3>Live preview</h3>
          <span class="badge badge-neutral" id="gen-meta"></span>
        </div>
        <div class="card-body">
          <div class="gen-preview" id="gen-preview" aria-live="polite"></div>
          <div class="gen-actions">
            <button class="btn btn-primary" data-action="download-png">${icon('download', 15)} Download PNG</button>
            <button class="btn" data-action="download-svg">${icon('file-text', 15)} SVG</button>
            <button class="btn" data-action="copy-payload">${icon('copy', 15)} Copy data</button>
          </div>
          <p class="hint" id="gen-footnote"></p>
        </div>
      </section>
    </div>`;

  const formEl = root.querySelector('#gen-form');
  const previewEl = root.querySelector('#gen-preview');
  const metaEl = root.querySelector('#gen-meta');
  const titleEl = root.querySelector('#gen-controls-title');
  const hintEl = root.querySelector('#gen-controls-hint');
  const footnoteEl = root.querySelector('#gen-footnote');

  const qrPresets = [
    { kind: 'text', label: 'URL / Text', icon: 'link' },
    { kind: 'wifi', label: 'Wi-Fi', icon: 'wifi' },
    { kind: 'email', label: 'Email', icon: 'mail' },
    { kind: 'phone', label: 'Phone', icon: 'phone' },
    { kind: 'sms', label: 'SMS', icon: 'message-square' },
    { kind: 'vcard', label: 'Contact', icon: 'user' },
  ];

  const field = (id, label, value, extra = '') => `<div class="field"><label for="${id}">${escapeHtml(label)}</label>${extra || `<input class="input" id="${id}" value="${escapeHtml(value ?? '')}" />`}</div>`;

  let renderPreview = () => {};

  const renderQrForm = () => {
    const qr = state.qr;
    titleEl.textContent = 'QR code data';
    hintEl.textContent = 'Instant generation';
    formEl.innerHTML = `
      <div class="stack-sm">
        <div class="field">
          <label for="qr-data">Text or data</label>
          <textarea class="textarea" id="qr-data" rows="4" placeholder="Type anything, or paste a URL…" spellcheck="false">${escapeHtml(qr.data)}</textarea>
          <span class="hint">Up to ${QR_MAX_BYTES} bytes (UTF-8). Use a preset below to build structured data.</span>
        </div>
        <div class="row wrap" style="gap:6px">
          ${qrPresets.map((preset) => `<button class="chip" data-qr-preset="${preset.kind}">${icon(preset.icon, 13)} ${escapeHtml(preset.label)}</button>`).join('')}
        </div>
        <div class="grid grid-2" style="gap:12px">
          <div class="field"><label for="qr-ecc">Error correction</label>
            <select class="select" id="qr-ecc">
              ${[['L', 'L — Low (7%)'], ['M', 'M — Medium (15%)'], ['Q', 'Q — Quartile (25%)'], ['H', 'H — High (30%)']].map(([value, label]) => `<option value="${value}" ${qr.ecc === value ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label for="qr-margin">Quiet zone: <span id="qr-margin-val">${qr.margin}</span> modules</label>
            <input type="range" id="qr-margin" min="0" max="8" step="1" value="${qr.margin}" />
          </div>
          <div class="field"><label for="qr-size">Preview size: <span id="qr-size-val">${qr.size}px</span></label>
            <input type="range" id="qr-size" min="160" max="720" step="8" value="${qr.size}" />
          </div>
          <div class="field"><label>Colours</label>
            <div class="row" style="gap:10px">
              <label class="color-field"><input type="color" id="qr-fg" value="${escapeHtml(qr.foreground)}" aria-label="Foreground colour" /><span>Foreground</span></label>
              <label class="color-field"><input type="color" id="qr-bg" value="${escapeHtml(qr.background)}" aria-label="Background colour" /><span>Background</span></label>
            </div>
          </div>
        </div>
        <div class="row wrap" style="gap:8px">
          <button class="btn btn-sm btn-ghost" data-qr-colors="classic">Classic</button>
          <button class="btn btn-sm btn-ghost" data-qr-colors="indigo">Indigo</button>
          <button class="btn btn-sm btn-ghost" data-qr-colors="emerald">Emerald</button>
          <button class="btn btn-sm btn-ghost" data-qr-colors="midnight">Midnight</button>
        </div>
      </div>`;
    footnoteEl.textContent = 'QR codes are generated locally with a built-in encoder. PNG export is 2× for crisp printing. Standard colours keep the code easy to scan.';
  };

  const renderBarcodeForm = () => {
    const bc = state.barcode;
    const format = BARCODE_FORMATS.find((item) => item.id === bc.format) || BARCODE_FORMATS[0];
    titleEl.textContent = 'Barcode data';
    hintEl.textContent = format.label;
    formEl.innerHTML = `
      <div class="stack-sm">
        <div class="field">
          <label for="bc-format">Barcode format</label>
          <select class="select" id="bc-format">
            ${BARCODE_FORMATS.map((item) => `<option value="${item.id}" ${item.id === bc.format ? 'selected' : ''}>${escapeHtml(item.label)} — ${escapeHtml(item.hint)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="bc-value">Value</label>
          <input class="input" id="bc-value" value="${escapeHtml(bc.value)}" placeholder="${escapeHtml(format.placeholder)}" spellcheck="false" autocomplete="off" />
          <span class="hint">${escapeHtml(format.hint)}. Check digits are calculated or verified automatically.</span>
        </div>
        <div class="grid grid-2" style="gap:12px">
          <div class="field"><label for="bc-mw">Bar width: <span id="bc-mw-val">${bc.moduleWidth}</span>×</label>
            <input type="range" id="bc-mw" min="1" max="4" step="1" value="${bc.moduleWidth}" />
          </div>
          <div class="field"><label for="bc-height">Bar height: <span id="bc-height-val">${bc.barHeight}px</span></label>
            <input type="range" id="bc-height" min="48" max="180" step="4" value="${bc.barHeight}" />
          </div>
          <div class="field"><label>Colours</label>
            <div class="row" style="gap:10px">
              <label class="color-field"><input type="color" id="bc-fg" value="${escapeHtml(bc.foreground)}" aria-label="Bar colour" /><span>Bars</span></label>
              <label class="color-field"><input type="color" id="bc-bg" value="${escapeHtml(bc.background)}" aria-label="Background colour" /><span>Background</span></label>
            </div>
          </div>
          <div class="field"><label>Human-readable text</label>
            <label class="checkbox"><input type="checkbox" id="bc-text" ${bc.showText ? 'checked' : ''} /><span>Show value under bars</span></label>
          </div>
        </div>
      </div>`;
    footnoteEl.textContent = 'Barcodes are encoded locally. Keep good contrast and leave the white quiet zone around the bars when scanning.';
  };

  const showEmpty = (message) => {
    previewEl.innerHTML = `<div class="empty gen-empty"><span class="empty-icon">${icon('qr', 22)}</span><h3>Nothing to generate yet</h3><p>${escapeHtml(message)}</p></div>`;
    metaEl.textContent = 'Waiting for data';
  };

  const renderQrPreview = () => {
    const qr = state.qr;
    if (!qr.data.trim()) { showEmpty('Enter text or data to create a QR code instantly.'); return; }
    try {
      const svg = currentQrSvg();
      const encoded = encodeQR(qr.data, { ecc: qr.ecc });
      previewEl.innerHTML = svg;
      metaEl.textContent = `Version ${encoded.version} · ${encoded.size}×${encoded.size} modules · ${new TextEncoder().encode(qr.data).length} bytes`;
    } catch (error) {
      previewEl.innerHTML = `<div class="empty gen-empty is-error"><span class="empty-icon">${icon('alert', 22)}</span><h3>Could not generate this QR code</h3><p>${escapeHtml(error.message)}</p></div>`;
      metaEl.textContent = 'Too much data';
    }
  };

  const renderBarcodePreview = () => {
    const bc = state.barcode;
    if (!bc.value.trim()) { showEmpty('Enter a value to create a barcode instantly.'); return; }
    try {
      const svg = currentBarcodeSvg();
      const encoded = encodeBarcode(bc.format, bc.value);
      previewEl.innerHTML = svg;
      metaEl.textContent = `${encoded.display.length} characters · ${encoded.bits.length} modules`;
    } catch (error) {
      previewEl.innerHTML = `<div class="empty gen-empty is-error"><span class="empty-icon">${icon('alert', 22)}</span><h3>Invalid barcode value</h3><p>${escapeHtml(error.message)}</p></div>`;
      metaEl.textContent = 'Check the value';
    }
  };

  renderPreview = () => {
    if (state.tab === 'qr') renderQrPreview();
    else renderBarcodePreview();
  };

  const rerenderForm = () => {
    root.querySelectorAll('[data-gen-tab]').forEach((button) => {
      const active = button.dataset.genTab === state.tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    if (state.tab === 'qr') renderQrForm();
    else renderBarcodeForm();
    renderPreview();
  };

  const debouncedPreview = debounce(renderPreview, 80);

  /* ------------------------------- Events -------------------------------- */

  const onInput = (event) => {
    const target = event.target;
    if (!target?.id) return;
    if (state.tab === 'qr') {
      const qr = state.qr;
      if (target.id === 'qr-data') { qr.data = target.value; debouncedPreview(); }
      else if (target.id === 'qr-size') { qr.size = Number(target.value); const label = formEl.querySelector('#qr-size-val'); if (label) label.textContent = `${qr.size}px`; debouncedPreview(); }
      else if (target.id === 'qr-margin') { qr.margin = Number(target.value); const label = formEl.querySelector('#qr-margin-val'); if (label) label.textContent = String(qr.margin); debouncedPreview(); }
      else if (target.id === 'qr-fg') { qr.foreground = target.value; debouncedPreview(); }
      else if (target.id === 'qr-bg') { qr.background = target.value; debouncedPreview(); }
    } else {
      const bc = state.barcode;
      if (target.id === 'bc-value') { bc.value = target.value; debouncedPreview(); }
      else if (target.id === 'bc-mw') { bc.moduleWidth = Number(target.value); const label = formEl.querySelector('#bc-mw-val'); if (label) label.textContent = String(bc.moduleWidth); debouncedPreview(); }
      else if (target.id === 'bc-height') { bc.barHeight = Number(target.value); const label = formEl.querySelector('#bc-height-val'); if (label) label.textContent = `${bc.barHeight}px`; debouncedPreview(); }
      else if (target.id === 'bc-fg') { bc.foreground = target.value; debouncedPreview(); }
      else if (target.id === 'bc-bg') { bc.background = target.value; debouncedPreview(); }
    }
  };

  const onChange = (event) => {
    const target = event.target;
    if (!target?.id) return;
    if (target.id === 'qr-ecc') { state.qr.ecc = target.value; renderPreview(); }
    else if (target.id === 'bc-format') {
      state.barcode.format = target.value;
      const format = BARCODE_FORMATS.find((item) => item.id === state.barcode.format);
      const valueInput = formEl.querySelector('#bc-value');
      if (valueInput && format) valueInput.placeholder = format.placeholder;
      renderBarcodeForm();
      renderPreview();
    } else if (target.id === 'bc-text') { state.barcode.showText = target.checked; renderPreview(); }
  };

  const openQrPreset = (kind) => {
    if (kind === 'text') { formEl.querySelector('#qr-data')?.focus(); return; }
    const fields = {
      wifi: `<div class="field"><label for="p-ssid">Network name (SSID)</label><input class="input" id="p-ssid" placeholder="Home Wi-Fi" /></div>
        <div class="field"><label for="p-pass">Password</label><input class="input" id="p-pass" type="text" placeholder="Network password" autocomplete="off" /></div>
        <div class="grid grid-2"><div class="field"><label for="p-sec">Security</label><select class="select" id="p-sec"><option value="WPA">WPA/WPA2/WPA3</option><option value="WEP">WEP</option><option value="nopass">Open network</option></select></div>
        <label class="checkbox" style="margin-top:26px"><input type="checkbox" id="p-hidden" /><span>Hidden network</span></label></div>`,
      email: `<div class="field"><label for="p-address">Email address</label><input class="input" id="p-address" type="email" placeholder="name@example.com" /></div>
        <div class="field"><label for="p-subject">Subject</label><input class="input" id="p-subject" placeholder="Optional" /></div>
        <div class="field"><label for="p-body">Message</label><textarea class="textarea" id="p-body" rows="3" placeholder="Optional"></textarea></div>`,
      phone: `<div class="field"><label for="p-phone">Phone number</label><input class="input" id="p-phone" type="tel" placeholder="+1 555 0100" /></div>`,
      sms: `<div class="field"><label for="p-phone">Phone number</label><input class="input" id="p-phone" type="tel" placeholder="+1 555 0100" /></div>
        <div class="field"><label for="p-message">Message</label><textarea class="textarea" id="p-message" rows="3" placeholder="Pre-filled text message"></textarea></div>`,
      vcard: `<div class="grid grid-2"><div class="field"><label for="p-first">First name</label><input class="input" id="p-first" /></div><div class="field"><label for="p-last">Last name</label><input class="input" id="p-last" /></div></div>
        <div class="grid grid-2"><div class="field"><label for="p-org">Organisation</label><input class="input" id="p-org" /></div><div class="field"><label for="p-title">Job title</label><input class="input" id="p-title" /></div></div>
        <div class="grid grid-2"><div class="field"><label for="p-phone">Phone</label><input class="input" id="p-phone" type="tel" /></div><div class="field"><label for="p-email">Email</label><input class="input" id="p-email" type="email" /></div></div>
        <div class="field"><label for="p-url">Website</label><input class="input" id="p-url" type="url" placeholder="https://" /></div>`,
    };
    const labels = { wifi: 'Wi-Fi network', email: 'Email message', phone: 'Phone number', sms: 'SMS message', vcard: 'Contact card' };
    const handle = openModal({
      title: `Create ${labels[kind] || 'data'} QR`,
      subtitle: 'Fill the fields and the QR payload will be built for you.',
      size: 'sm',
      body: `<div class="stack-sm">${fields[kind] || ''}</div>`,
      footer: '<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-build>Use this data</button>',
    });
    handle.footer.querySelector('[data-cancel]').addEventListener('click', handle.close);
    handle.footer.querySelector('[data-build]').addEventListener('click', () => {
      const get = (id) => handle.body.querySelector(`#${id}`)?.value.trim() || '';
      const checked = (id) => Boolean(handle.body.querySelector(`#${id}`)?.checked);
      const values = {
        ssid: get('p-ssid'), password: get('p-pass'), security: get('p-sec') || 'WPA', hidden: checked('p-hidden'),
        address: get('p-address'), subject: get('p-subject'), body: get('p-body'),
        phone: get('p-phone'), message: get('p-message'),
        first: get('p-first'), last: get('p-last'), org: get('p-org'), title: get('p-title'), email: get('p-email'), url: get('p-url'),
      };
      if (kind === 'wifi' && !values.ssid) { toast('Enter the network name first.', { type: 'warning' }); return; }
      if (kind === 'email' && !values.address) { toast('Enter an email address first.', { type: 'warning' }); return; }
      if ((kind === 'phone' || kind === 'sms') && !values.phone) { toast('Enter a phone number first.', { type: 'warning' }); return; }
      if (kind === 'vcard' && !values.first && !values.last && !values.org) { toast('Enter at least a name or organisation.', { type: 'warning' }); return; }
      state.qr.data = buildQrPayload(kind, values);
      const textarea = formEl.querySelector('#qr-data');
      if (textarea) textarea.value = state.qr.data;
      renderPreview();
      handle.close();
      toast('QR payload updated.', { type: 'success', duration: 1600 });
    });
  };

  const onClick = async (event) => {
    const tab = event.target.closest('[data-gen-tab]');
    if (tab) { state.tab = tab.dataset.genTab; rerenderForm(); return; }
    const preset = event.target.closest('[data-qr-preset]');
    if (preset) { openQrPreset(preset.dataset.qrPreset); return; }
    const colors = event.target.closest('[data-qr-colors]');
    if (colors) {
      const schemes = {
        classic: ['#111827', '#ffffff'],
        indigo: ['#3730a3', '#eef2ff'],
        emerald: ['#065f46', '#ecfdf5'],
        midnight: ['#ffffff', '#111827'],
      };
      const [fg, bg] = schemes[colors.dataset.qrColors] || schemes.classic;
      state.qr.foreground = fg;
      state.qr.background = bg;
      const fgInput = formEl.querySelector('#qr-fg');
      const bgInput = formEl.querySelector('#qr-bg');
      if (fgInput) fgInput.value = fg;
      if (bgInput) bgInput.value = bg;
      renderPreview();
      return;
    }
    if (event.target.closest('[data-action="download-png"]')) {
      try {
        if (state.tab === 'qr') {
          if (!state.qr.data.trim()) throw new Error('Enter QR data first.');
          const svg = currentQrSvg();
          const dims = parseSvgDimensions(svg);
          const blob = await svgToPngBlob(svg, dims.width, dims.height, 2);
          downloadBlob(blob, `taskio-qr-${Date.now()}.png`);
        } else {
          if (!state.barcode.value.trim()) throw new Error('Enter a barcode value first.');
          const svg = currentBarcodeSvg();
          const dims = parseSvgDimensions(svg);
          const blob = await svgToPngBlob(svg, dims.width, dims.height, 2);
          downloadBlob(blob, `taskio-${state.barcode.format}-${Date.now()}.png`);
        }
        toast('PNG downloaded.', { type: 'success' });
      } catch (error) {
        toastError(error, 'Could not export PNG.');
      }
      return;
    }
    if (event.target.closest('[data-action="download-svg"]')) {
      try {
        if (state.tab === 'qr') {
          if (!state.qr.data.trim()) throw new Error('Enter QR data first.');
          downloadText(currentQrSvg(), `taskio-qr-${Date.now()}.svg`, 'image/svg+xml');
        } else {
          if (!state.barcode.value.trim()) throw new Error('Enter a barcode value first.');
          downloadText(currentBarcodeSvg(), `taskio-${state.barcode.format}-${Date.now()}.svg`, 'image/svg+xml');
        }
        toast('SVG downloaded.', { type: 'success' });
      } catch (error) {
        toastError(error, 'Could not export SVG.');
      }
      return;
    }
    if (event.target.closest('[data-action="copy-payload"]')) {
      const payload = state.tab === 'qr' ? state.qr.data : state.barcode.value;
      if (!payload.trim()) { toast('Nothing to copy yet.', { type: 'info' }); return; }
      const ok = await copyText(payload);
      toast(ok ? 'Data copied to clipboard.' : 'Could not copy to clipboard.', { type: ok ? 'success' : 'warning' });
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  rerenderForm();

  return () => {
    debouncedPreview.cancel?.();
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
  };
}
