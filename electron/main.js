/* ==========================================================================
   Taskio Desktop — electron/main.js
   Electron main process with a local SQLite database.

   The renderer is served from a privileged `app://` scheme instead of
   `file://` so native ES modules and fetch work exactly as they do on the web.
   All renderer access to the database goes through a narrow, validated IPC
   bridge exposed by preload.js.
   ========================================================================== */

const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const APP_ROOT = path.join(__dirname, '..', 'app');
const SCHEME = 'app';
const HOST = 'taskio';

const ALLOWED_STORES = new Set([
  'actions', 'expenses', 'accounts', 'budgets', 'todos', 'lists', 'boards',
  'notes', 'bookmarks', 'events', 'files', 'folders', 'vault', 'prints',
  'activity', 'syncQueue', 'settings',
]);

let mainWindow = null;
let database = null;
let folderSyncPath = '';
let folderSyncLoaded = false;

/* -------------------------------------------------------------------------- */
/* Protocol                                                                    */
/* -------------------------------------------------------------------------- */

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/* -------------------------------------------------------------------------- */
/* YouTube embed referrer                                                      */
/* -------------------------------------------------------------------------- */

// YouTube's embedded player rejects custom-scheme pages (for example app://)
// with error 153 when no HTTP Referer header is present. Supply a stable HTTPS
// referrer for YouTube requests so playback works in the desktop app too.
const YOUTUBE_REFERER = 'https://shankhalam.github.io/taskio/';
const YOUTUBE_URLS = [
  'https://youtube.com/*',
  'https://*.youtube.com/*',
  'https://youtube-nocookie.com/*',
  'https://*.youtube-nocookie.com/*',
  'https://*.ytimg.com/*',
  'https://*.googlevideo.com/*',
];

function installYouTubeReferer() {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: YOUTUBE_URLS },
    (details, callback) => {
      const headers = details.requestHeaders;
      const existingKey = Object.keys(headers).find((name) => name.toLowerCase() === 'referer');
      const current = existingKey ? headers[existingKey] : '';
      if (!current || !/^https?:\/\//i.test(current)) {
        if (existingKey && existingKey !== 'Referer') delete headers[existingKey];
        headers.Referer = YOUTUBE_REFERER;
      }
      callback({ requestHeaders: headers });
    },
  );
}

function registerAppProtocol() {
  protocol.handle(SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      let pathname = decodeURIComponent(url.pathname || '/');
      if (pathname === '/' || pathname === '') pathname = '/index.html';
      const resolved = path.resolve(APP_ROOT, `.${pathname}`);
      if (!resolved.startsWith(APP_ROOT + path.sep) && resolved !== path.join(APP_ROOT, 'index.html')) {
        return new Response('Forbidden', { status: 403 });
      }
      const data = await fs.promises.readFile(resolved);
      const ext = path.extname(resolved).toLowerCase();
      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        },
      });
    } catch (error) {
      if (error.code === 'ENOENT') return new Response('Not found', { status: 404 });
      console.error('Protocol error', error);
      return new Response('Internal error', { status: 500 });
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Newspaper article reader                                                    */
/* -------------------------------------------------------------------------- */

const READER_MAX_HTML_BYTES = 3_500_000;
const READER_MAX_TEXT_BYTES = 900_000;
const READER_TIMEOUT_MS = 16_000;
const READER_JINA_TIMEOUT_MS = 22_000;
const READER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};
const googleNewsUrlCache = new Map();

function isPrivateIpv4(host) {
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) || /^0\./.test(host)) return true;
  const private172 = /^172\.(\d+)\./.exec(host);
  if (private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31) return true;
  const carrierNat = /^100\.(\d+)\./.exec(host);
  return Boolean(carrierNat && Number(carrierNat[1]) >= 64 && Number(carrierNat[1]) <= 127);
}

function isPrivateReaderHost(hostname) {
  const raw = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!raw) return true;
  if (raw === 'localhost' || raw.endsWith('.localhost') || raw.endsWith('.local')) return true;
  if (!raw.includes(':')) return isPrivateIpv4(raw);
  // IPv6 literals: loopback, unspecified, unique-local (fc00::/7),
  // link-local (fe80::/10) and IPv4-mapped addresses.
  if (raw === '::' || raw === '::1' || /^(0:){7}0*1$/.test(raw)) return true;
  if (/^f[cd][0-9a-f]{0,2}:/.test(raw)) return true;
  if (/^fe[89ab][0-9a-f]?:/.test(raw)) return true;
  const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(raw);
  if (mappedDotted) return isPrivateIpv4(mappedDotted[1]);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(raw);
  if (mappedHex) {
    const high = parseInt(mappedHex[1], 16);
    const low = parseInt(mappedHex[2], 16);
    const ipv4 = `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
    return isPrivateIpv4(ipv4);
  }
  return false;
}

function normalizeReaderUrl(value) {
  try {
    const parsed = new URL(String(value || '').trim());
    if (!/^https?:$/.test(parsed.protocol)) return '';
    if (parsed.username || parsed.password) return '';
    if (isPrivateReaderHost(parsed.hostname)) return '';
    if (parsed.href.length > 2048) return '';
    return parsed.href;
  } catch {
    return '';
  }
}

function isGoogleNewsArticleUrl(value) {
  try {
    const parsed = new URL(value);
    return /(^|\.)news\.google\.com$/i.test(parsed.hostname) && /\/articles\//.test(parsed.pathname);
  } catch {
    return false;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = READER_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readResponseText(response, maxBytes = READER_MAX_HTML_BYTES) {
  if (!response) return '';
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    const text = await response.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let total = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.length) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        try { await reader.cancel(); } catch { /* ignore */ }
        break;
      }
      const slice = value.length > remaining ? value.subarray(0, remaining) : value;
      text += decoder.decode(slice, { stream: true });
      total += slice.length;
      if (slice.length < value.length) {
        try { await reader.cancel(); } catch { /* ignore */ }
        break;
      }
    }
  } catch { /* return what was read */ }
  text += decoder.decode();
  return text;
}

async function fetchPublicPage(url, maxBytes = READER_MAX_HTML_BYTES) {
  let current = normalizeReaderUrl(url);
  if (!current) return null;
  for (let hop = 0; hop <= 5; hop += 1) {
    const response = await fetchWithTimeout(current, {
      method: 'GET',
      redirect: 'manual',
      headers: READER_HEADERS,
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) return null;
      let next = '';
      try { next = new URL(location, current).href; } catch { return null; }
      current = normalizeReaderUrl(next);
      if (!current) return null;
      continue;
    }
    if (!response.ok) return { response, url: current, status: response.status };
    const type = String(response.headers.get('content-type') || '').toLowerCase();
    if (type && !/html|xml/.test(type)) return { response, url: current, status: response.status };
    const html = await readResponseText(response, maxBytes);
    return { response, url: current, status: response.status, html };
  }
  return null;
}

function parseBatchExecuteUrl(text) {
  const source = String(text || '');
  const candidates = [];
  const firstBracket = source.indexOf('[');
  if (firstBracket >= 0) candidates.push(source.slice(firstBracket).trim());
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[[')) candidates.push(trimmed);
  }
  const visit = (value) => {
    if (!value) return '';
    if (typeof value === 'string') {
      if (!value.includes('garturlres')) return '';
      try {
        const found = visit(JSON.parse(value));
        if (found) return found;
      } catch { /* fall through to regex */ }
      const match = /garturlres[^\w]+?(https?:\/\/[^"\\]+)/.exec(value);
      return match ? match[1].replace(/\\\//g, '/').replace(/\\u0026/gi, '&') : '';
    }
    if (Array.isArray(value)) {
      if (value[0] === 'garturlres' && typeof value[1] === 'string' && /^https?:\/\//.test(value[1])) return value[1];
      for (const entry of value) {
        const found = visit(entry);
        if (found) return found;
      }
      return '';
    }
    if (typeof value === 'object') {
      for (const entry of Object.values(value)) {
        const found = visit(entry);
        if (found) return found;
      }
    }
    return '';
  };
  for (const candidate of candidates) {
    try {
      const found = visit(JSON.parse(candidate));
      if (found) return found;
    } catch { /* try the next candidate */ }
  }
  const match = /garturlres(?:\\?"|\s)*[:,]?(?:\\?"|\s)*\"(https?:\/\/[^"\\]+)/.exec(source);
  return match ? match[1].replace(/\\\//g, '/').replace(/\\u0026/gi, '&') : '';
}

async function resolveGoogleNewsUrl(inputUrl) {
  if (!isGoogleNewsArticleUrl(inputUrl)) return inputUrl;
  if (googleNewsUrlCache.has(inputUrl)) return googleNewsUrlCache.get(inputUrl);
  try {
    const parsed = new URL(inputUrl);
    const articleId = parsed.pathname.split('/').filter(Boolean).pop();
    if (!articleId) return inputUrl;
    const hl = parsed.searchParams.get('hl') || 'en-US';
    const gl = parsed.searchParams.get('gl') || 'US';
    const ceid = parsed.searchParams.get('ceid') || 'US:en';
    const pageUrl = new URL(`https://news.google.com/rss/articles/${encodeURIComponent(articleId)}`);
    pageUrl.searchParams.set('hl', hl);
    pageUrl.searchParams.set('gl', gl);
    pageUrl.searchParams.set('ceid', ceid);
    const page = await fetchPublicPage(pageUrl.href, 1_400_000);
    const html = page?.html || '';
    const signature = /data-n-a-sg="([^"]+)"/.exec(html)?.[1];
    const timestamp = /data-n-a-ts="([^"]+)"/.exec(html)?.[1];
    if (!signature || !timestamp) return inputUrl;
    const context = [
      ['X', 'X', ['X', 'X'], null, null, 1, 1, ceid, null, 1, null, null, null, null, null, 0, 1],
      'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0,
    ];
    const inner = ['garturlreq', context, articleId, Number(timestamp), signature];
    const envelope = [['Fbv4je', JSON.stringify(inner), null, '0']];
    const body = `f.req=${encodeURIComponent(JSON.stringify([envelope]))}`;
    const response = await fetchWithTimeout('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        ...READER_HEADERS,
      },
      body,
    }, READER_TIMEOUT_MS);
    if (!response.ok) return inputUrl;
    const text = await readResponseText(response, 200_000);
    const decoded = normalizeReaderUrl(parseBatchExecuteUrl(text));
    if (!decoded) return inputUrl;
    googleNewsUrlCache.set(inputUrl, decoded);
    if (googleNewsUrlCache.size > 200) {
      const oldest = googleNewsUrlCache.keys().next().value;
      googleNewsUrlCache.delete(oldest);
    }
    return decoded;
  } catch {
    return inputUrl;
  }
}

async function fetchJinaReader(url) {
  try {
    const response = await fetchWithTimeout(`https://r.jina.ai/${url}`, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'curl/8.0',
        Accept: 'text/plain',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    }, READER_JINA_TIMEOUT_MS);
    if (!response.ok) return '';
    const text = await readResponseText(response, READER_MAX_TEXT_BYTES);
    const trimmed = text.trim();
    if (trimmed.length < 120) return '';
    return /Markdown Content:/i.test(trimmed) || trimmed.length > 200 ? trimmed : '';
  } catch {
    return '';
  }
}

async function fetchArticleHtml(inputUrl) {
  const safeUrl = normalizeReaderUrl(inputUrl);
  if (!safeUrl) return { ok: false, error: 'Only public http(s) article links can be opened.' };
  let targetUrl = safeUrl;
  try { targetUrl = await resolveGoogleNewsUrl(safeUrl); } catch { targetUrl = safeUrl; }
  if (isGoogleNewsArticleUrl(targetUrl)) {
    return { ok: false, error: 'Could not resolve the Google News article link.' };
  }
  try {
    const page = await fetchPublicPage(targetUrl);
    if (page?.html) {
      return { ok: true, url: page.url || targetUrl, html: page.html };
    }
    const markdown = await fetchJinaReader(targetUrl);
    if (markdown) return { ok: true, url: targetUrl, html: '', markdown };
    return { ok: false, error: 'The article could not be downloaded.' };
  } catch (error) {
    try {
      const markdown = await fetchJinaReader(targetUrl);
      if (markdown) return { ok: true, url: targetUrl, html: '', markdown };
    } catch { /* ignore */ }
    return { ok: false, error: error?.message || 'The article could not be downloaded.' };
  }
}

async function fetchArticleMarkdown(inputUrl) {
  const safeUrl = normalizeReaderUrl(inputUrl);
  if (!safeUrl) return { ok: false, error: 'Only public http(s) article links can be opened.' };
  let targetUrl = safeUrl;
  try { targetUrl = await resolveGoogleNewsUrl(safeUrl); } catch { targetUrl = safeUrl; }
  if (isGoogleNewsArticleUrl(targetUrl)) {
    return { ok: false, error: 'Could not resolve the Google News article link.' };
  }
  const markdown = await fetchJinaReader(targetUrl);
  if (!markdown) return { ok: false, error: 'The article text could not be extracted.' };
  return { ok: true, url: targetUrl, markdown };
}

function registerNewsHandlers() {
  ipcMain.handle('taskio:news:fetchArticle', async (_event, url) => fetchArticleHtml(url));
  ipcMain.handle('taskio:news:fetchArticleMarkdown', async (_event, url) => fetchArticleMarkdown(url));
}

/* -------------------------------------------------------------------------- */
/* Cloud sync sign-in window                                                   */
/* -------------------------------------------------------------------------- */

const OAUTH_ALLOWED_HOSTS = new Set([
  'accounts.google.com',
  'login.microsoftonline.com',
  'www.dropbox.com',
]);
const OAUTH_WINDOW_TIMEOUT_MS = 10 * 60 * 1000;
let activeOAuthWindow = null;

function oauthRedirectMatches(urlString, redirectUri) {
  try {
    const current = new URL(urlString);
    const expected = new URL(redirectUri);
    const normalizePath = (value) => (value.replace(/\/+$/, '') || '/');
    return current.origin === expected.origin
      && normalizePath(current.pathname) === normalizePath(expected.pathname);
  } catch {
    return false;
  }
}

function oauthCallbackPayload(urlString) {
  const params = new URL(urlString).searchParams;
  return {
    code: params.get('code') || '',
    state: params.get('state') || '',
    error: params.get('error') || '',
    errorDescription: params.get('error_description') || params.get('error_reason') || '',
  };
}

function openOAuthWindow(authUrl, redirectUri) {
  return new Promise((resolve) => {
    let settled = false;
    let child = null;
    let timer = null;
    const popups = new Set();

    const closePopups = () => {
      for (const popup of popups) {
        try { if (!popup.isDestroyed()) popup.close(); } catch { /* ignore */ }
      }
      popups.clear();
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeOAuthWindow === child) activeOAuthWindow = null;
      closePopups();
      if (child && !child.isDestroyed()) child.close();
      resolve(result);
    };

    let auth;
    try { auth = new URL(authUrl); } catch { resolve({ ok: false, message: 'Invalid sign-in address.' }); return; }
    if (auth.protocol !== 'https:' || !OAUTH_ALLOWED_HOSTS.has(auth.hostname)) {
      resolve({ ok: false, message: 'Unsupported sign-in provider address.' });
      return;
    }
    if (!/^https?:\/\//i.test(redirectUri)) {
      resolve({ ok: false, message: 'Invalid OAuth redirect URI.' });
      return;
    }

    if (activeOAuthWindow && !activeOAuthWindow.isDestroyed()) {
      try { activeOAuthWindow.close(); } catch { /* ignore */ }
    }

    const safeWebPreferences = () => ({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      webviewTag: false,
    });

    const interceptCallback = (event, url) => {
      if (!oauthRedirectMatches(url, redirectUri)) return false;
      event.preventDefault();
      finish(oauthCallbackPayload(url));
      return true;
    };

    // Keep provider sign-in (and any account-chooser popup it opens) inside
    // hardened windows whose navigation stays on HTTPS. When any window
    // reaches the configured redirect URI, intercept it before the network
    // request so the callback code is handed straight back to the renderer.
    const guardWebContents = (webContents, { primary = false } = {}) => {
      webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
        if (isMainFrame === false) return;
        interceptCallback(event, url);
      });
      webContents.on('will-navigate', (event, url) => {
        if (interceptCallback(event, url)) return;
        if (!/^https:\/\//i.test(url)) event.preventDefault();
      });
      if (primary) {
        webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
          if (isMainFrame === false || errorCode === -3) return;
          finish({ ok: false, message: `Could not load the sign-in page (${errorDescription || errorCode}).` });
        });
      }
      webContents.setWindowOpenHandler(({ url }) => {
        if (!/^https:\/\//i.test(url)) return { action: 'deny' };
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            parent: mainWindow || undefined,
            width: 560,
            height: 720,
            minWidth: 420,
            minHeight: 560,
            show: false,
            autoHideMenuBar: true,
            backgroundColor: '#ffffff',
            title: 'Sign in to Taskio',
            webPreferences: safeWebPreferences(),
          },
        };
      });
      webContents.on('did-create-window', (popup) => {
        popups.add(popup);
        popup.once('ready-to-show', () => {
          if (!popup.isDestroyed()) popup.show();
        });
        popup.on('closed', () => popups.delete(popup));
        guardWebContents(popup.webContents);
      });
    };

    child = new BrowserWindow({
      parent: mainWindow || undefined,
      modal: Boolean(mainWindow),
      width: 560,
      height: 720,
      minWidth: 420,
      minHeight: 560,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      title: 'Sign in to Taskio',
      webPreferences: safeWebPreferences(),
    });
    activeOAuthWindow = child;

    // Some providers reject embedded Electron user agents; present as the
    // bundled Chromium browser instead.
    try {
      const agent = child.webContents.getUserAgent().replace(/\sElectron\/\S+/i, '');
      child.webContents.setUserAgent(agent);
    } catch { /* ignore */ }

    child.once('ready-to-show', () => {
      if (child && !child.isDestroyed()) child.show();
    });
    child.on('closed', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (activeOAuthWindow === child) activeOAuthWindow = null;
        closePopups();
        resolve({ canceled: true });
      }
    });
    guardWebContents(child.webContents, { primary: true });

    timer = setTimeout(() => finish({ canceled: true, message: 'Sign-in timed out.' }), OAUTH_WINDOW_TIMEOUT_MS);
    child.loadURL(authUrl).catch((error) => {
      if (error?.code === 'ERR_ABORTED') return;
      finish({ ok: false, message: error?.message || 'Could not open the sign-in page.' });
    });
  });
}

function registerOAuthHandler() {
  ipcMain.handle('taskio:oauth:start', async (event, payload) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Sign-in is only available from the main Taskio window.');
    if (!payload || typeof payload !== 'object') throw new Error('Invalid sign-in request.');
    const authUrl = String(payload.authUrl || '');
    const redirectUri = String(payload.redirectUri || '');
    if (!/^https:\/\//i.test(authUrl)) throw new Error('Invalid sign-in URL.');
    if (!/^https?:\/\//i.test(redirectUri)) throw new Error('Invalid OAuth redirect URI.');
    return openOAuthWindow(authUrl, redirectUri);
  });
}

/* -------------------------------------------------------------------------- */
/* Folder Sync (no OAuth)                                                      */
/* -------------------------------------------------------------------------- */

function folderSyncConfigPath() {
  return path.join(app.getPath('userData'), 'folder-sync.json');
}

function loadFolderSyncPath() {
  if (folderSyncLoaded) return folderSyncPath;
  folderSyncLoaded = true;
  try {
    const data = JSON.parse(fs.readFileSync(folderSyncConfigPath(), 'utf8'));
    if (data && typeof data.path === 'string' && path.isAbsolute(data.path)) folderSyncPath = data.path;
  } catch { /* first run or no saved folder */ }
  return folderSyncPath;
}

async function persistFolderSyncPath() {
  const configFile = folderSyncConfigPath();
  try {
    if (!folderSyncPath) {
      await fs.promises.rm(configFile, { force: true });
      return;
    }
    await fs.promises.mkdir(path.dirname(configFile), { recursive: true });
    await fs.promises.writeFile(configFile, JSON.stringify({ path: folderSyncPath }), 'utf8');
  } catch (error) {
    console.warn('Could not save the Folder Sync preference', error);
  }
}

function assertMainWindowSender(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Folder Sync is only available from the main Taskio window.');
  }
}

async function readFolderSyncRoot() {
  const root = loadFolderSyncPath();
  if (!root) return { error: 'Choose a sync folder in Settings → Cloud sync first.' };
  try {
    const stat = await fs.promises.stat(root);
    if (!stat.isDirectory()) return { error: 'The selected sync folder is not available. Choose it again in Settings → Cloud sync.' };
  } catch (error) {
    if (error.code === 'ENOENT') return { error: 'The selected sync folder could not be found. Choose it again in Settings → Cloud sync.' };
    return { error: error.message || 'Could not access the selected sync folder.' };
  }
  return { root };
}

function registerFolderSyncHandlers() {
  ipcMain.handle('taskio:folderSync:status', async (event) => {
    assertMainWindowSender(event);
    const current = loadFolderSyncPath();
    return { ok: true, path: current, name: current ? path.basename(current) : '' };
  });

  ipcMain.handle('taskio:folderSync:choose', async (event) => {
    assertMainWindowSender(event);
    const current = loadFolderSyncPath();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a folder for Taskio sync',
      buttonLabel: 'Use this folder',
      defaultPath: current && fs.existsSync(current) ? current : app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths?.length) return { ok: false, canceled: true };
    const selected = path.resolve(result.filePaths[0]);
    try {
      const stat = await fs.promises.stat(selected);
      if (!stat.isDirectory()) return { ok: false, message: 'The selected path is not a folder.' };
    } catch (error) {
      return { ok: false, message: error.message || 'Could not read that folder.' };
    }
    folderSyncPath = selected;
    folderSyncLoaded = true;
    await persistFolderSyncPath();
    return { ok: true, path: selected, name: path.basename(selected) };
  });

  ipcMain.handle('taskio:folderSync:pull', async (event) => {
    assertMainWindowSender(event);
    const access = await readFolderSyncRoot();
    if (access.error) return { ok: false, message: access.error };
    const file = path.join(access.root, 'Taskio', 'taskio-sync.json');
    try {
      const text = await fs.promises.readFile(file, 'utf8');
      return { ok: true, text };
    } catch (error) {
      if (error.code === 'ENOENT') return { ok: true, text: null };
      return { ok: false, message: `Could not read the Taskio sync file (${error.message}).` };
    }
  });

  ipcMain.handle('taskio:folderSync:push', async (event, text) => {
    assertMainWindowSender(event);
    if (typeof text !== 'string' || !text) return { ok: false, message: 'Invalid sync data.' };
    const access = await readFolderSyncRoot();
    if (access.error) return { ok: false, message: access.error };
    const directory = path.join(access.root, 'Taskio');
    const file = path.join(directory, 'taskio-sync.json');
    const temp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
    try {
      await fs.promises.mkdir(directory, { recursive: true });
      await fs.promises.writeFile(temp, text, 'utf8');
      try {
        await fs.promises.rename(temp, file);
      } catch (renameError) {
        if (!['EEXIST', 'EPERM', 'ENOTEMPTY'].includes(renameError.code)) throw renameError;
        await fs.promises.rm(file, { force: true });
        await fs.promises.rename(temp, file);
      }
      return { ok: true };
    } catch (error) {
      try { await fs.promises.rm(temp, { force: true }); } catch { /* ignore */ }
      return { ok: false, message: `Could not write the Taskio sync file (${error.message}).` };
    }
  });

  ipcMain.handle('taskio:folderSync:forget', async (event) => {
    assertMainWindowSender(event);
    folderSyncPath = '';
    folderSyncLoaded = true;
    await persistFolderSyncPath();
    return { ok: true };
  });
}

/* -------------------------------------------------------------------------- */
/* SQLite                                                                      */
/* -------------------------------------------------------------------------- */

function databasePath() {
  return path.join(app.getPath('userData'), 'taskio.db');
}

function openDatabase() {
  const Database = require('better-sqlite3');
  database = new Database(databasePath());
  database.pragma('journal_mode = WAL');
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE IF NOT EXISTS records (
      store TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (store, id)
    );
    CREATE INDEX IF NOT EXISTS idx_records_store ON records (store);
  `);
  return database;
}

function recordKey(store, record) {
  return String(store === 'settings' ? record?.key : record?.id);
}

function assertStore(store) {
  if (!ALLOWED_STORES.has(store)) throw new Error(`Unknown store: ${store}`);
  return store;
}

function registerDatabaseHandlers() {
  ipcMain.handle('taskio:db:getAll', (_event, store) => {
    assertStore(store);
    return database.prepare('SELECT data FROM records WHERE store = ? ORDER BY updated_at ASC').all(store)
      .map((row) => JSON.parse(row.data));
  });

  ipcMain.handle('taskio:db:get', (_event, store, id) => {
    assertStore(store);
    const row = database.prepare('SELECT data FROM records WHERE store = ? AND id = ?').get(store, String(id));
    return row ? JSON.parse(row.data) : undefined;
  });

  ipcMain.handle('taskio:db:put', (_event, store, record) => {
    assertStore(store);
    const id = recordKey(store, record);
    if (!id || id === 'undefined') throw new Error('Record is missing an identifier.');
    database.prepare(`
      INSERT INTO records (store, id, data, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(store, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
    `).run(store, id, JSON.stringify(record), new Date().toISOString());
    return record;
  });

  ipcMain.handle('taskio:db:putMany', (_event, store, records) => {
    assertStore(store);
    const statement = database.prepare(`
      INSERT INTO records (store, id, data, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(store, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
    `);
    const insertMany = database.transaction((rows) => {
      const now = new Date().toISOString();
      rows.forEach((record) => {
        const id = recordKey(store, record);
        if (!id || id === 'undefined') return;
        statement.run(store, id, JSON.stringify(record), now);
      });
    });
    insertMany(Array.isArray(records) ? records : []);
    return records;
  });

  ipcMain.handle('taskio:db:remove', (_event, store, id) => {
    assertStore(store);
    database.prepare('DELETE FROM records WHERE store = ? AND id = ?').run(store, String(id));
  });

  ipcMain.handle('taskio:db:removeMany', (_event, store, ids) => {
    assertStore(store);
    const statement = database.prepare('DELETE FROM records WHERE store = ? AND id = ?');
    database.transaction((values) => values.forEach((id) => statement.run(store, String(id))))(Array.isArray(ids) ? ids : []);
  });

  ipcMain.handle('taskio:db:clear', (_event, store) => {
    assertStore(store);
    database.prepare('DELETE FROM records WHERE store = ?').run(store);
  });

  ipcMain.handle('taskio:db:count', (_event, store) => {
    assertStore(store);
    return database.prepare('SELECT COUNT(*) AS n FROM records WHERE store = ?').get(store).n;
  });

  ipcMain.handle('taskio:app:info', () => ({
    name: 'Taskio',
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    database: databasePath(),
    desktop: true,
  }));
}

/* -------------------------------------------------------------------------- */
/* Window                                                                      */
/* -------------------------------------------------------------------------- */

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 620,
    show: false,
    backgroundColor: '#f5f6fa',
    title: 'Taskio',
    icon: path.join(APP_ROOT, 'assets', 'icons', 'icon-512.png'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
      webviewTag: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadURL(`${SCHEME}://${HOST}/index.html`);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${SCHEME}://${HOST}/`)) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

/* -------------------------------------------------------------------------- */
/* Menu                                                                        */
/* -------------------------------------------------------------------------- */

function buildMenu() {
  const isMac = process.platform === 'darwin';

  const backupDatabase = async () => {
    try {
      database.pragma('wal_checkpoint(TRUNCATE)');
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Back up Taskio database',
        defaultPath: `taskio-database-${new Date().toISOString().slice(0, 10)}.db`,
        filters: [{ name: 'SQLite database', extensions: ['db', 'sqlite'] }],
      });
      if (result.canceled || !result.filePath) return;
      fs.copyFileSync(databasePath(), result.filePath);
      await dialog.showMessageBox(mainWindow, { type: 'info', message: 'Database backup created.', detail: result.filePath });
    } catch (error) {
      dialog.showErrorBox('Backup failed', error.message);
    }
  };

  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Back up database…', accelerator: 'CmdOrCtrl+Shift+B', click: backupDatabase },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'forceReload' },
        ...(process.env.TASKIO_DEVTOOLS === '1' ? [{ role: 'toggleDevTools' }] : []),
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' }, { role: 'zoom' },
        ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : [{ role: 'close' }]),
      ],
    },
    {
      role: 'help',
      submenu: [
        {
          label: 'About Taskio',
          click: () => dialog.showMessageBox(mainWindow, {
            type: 'info',
            title: 'About Taskio',
            message: `Taskio ${app.getVersion()}`,
            detail: 'A private, offline-first productivity suite.\n\nDeveloped by Shan Khalam.\nAll data stays on this device. Password Manager and FileBox use AES-256-GCM encryption.',
          }),
        },
        {
          label: 'Open data folder',
          click: () => shell.openPath(app.getPath('userData')),
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* -------------------------------------------------------------------------- */
/* Lifecycle                                                                   */
/* -------------------------------------------------------------------------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    try {
      openDatabase();
    } catch (error) {
      dialog.showErrorBox('Taskio could not open its database', `${error.message}\n\nRun “npm install” inside the Taskio folder and try again.`);
      app.quit();
      return;
    }

    registerAppProtocol();
    installYouTubeReferer();
    registerDatabaseHandlers();
    registerNewsHandlers();
    registerOAuthHandler();
    registerFolderSyncHandlers();
    buildMenu();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    try {
      if (database) {
        database.pragma('wal_checkpoint(TRUNCATE)');
        database.close();
        database = null;
      }
    } catch (error) {
      console.error('Could not close the database cleanly', error);
    }
  });
}
