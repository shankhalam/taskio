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
      webviewTag: true,
    },
  });

  // Article reader webviews: lock them down to remote http(s) pages with no
  // preload, no Node.js and no nested webviews. Popups open in the browser.
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!/^https?:\/\//i.test(params.src || '')) {
      event.preventDefault();
      return;
    }
    delete webPreferences.preload;
    delete webPreferences.preloadURL;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;
    webPreferences.webviewTag = false;
  });
  mainWindow.webContents.on('did-attach-webview', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!/^https?:/i.test(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!/^https?:/i.test(url)) event.preventDefault();
    });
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
