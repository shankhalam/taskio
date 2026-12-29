/* ==========================================================================
   Taskio — service worker
   Offline-first cache for the complete web app shell. No data is cached here:
   IndexedDB already holds user records on the device.
   ========================================================================== */

const VERSION = 'v2.0.1';
// Bump the cache revision (not the app version) when shell assets change.
const CACHE_REVISION = '2026-12-29-1';
const STATIC_CACHE = `taskio-static-${VERSION}-${CACHE_REVISION}`;
const RUNTIME_CACHE = `taskio-runtime-${VERSION}-${CACHE_REVISION}`;

const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/icons/favicon.svg',
  './assets/icons/icon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './css/base.css',
  './css/layout.css',
  './css/components.css',
  './css/modules.css',
  './css/print.css',
  './js/app.js',
  './js/core/utils.js',
  './js/core/crypto.js',
  './js/core/db.js',
  './js/core/icons.js',
  './js/core/ui.js',
  './js/core/store.js',
  './js/core/theme.js',
  './js/core/router.js',
  './js/core/charts.js',
  './js/core/backup.js',
  './js/core/search.js',
  './js/core/qr.js',
  './js/core/barcode.js',
  './js/core/news.js',
  './js/core/sync.js',
  './js/core/translate.js',
  './js/modules/dashboard.js',
  './js/modules/actions.js',
  './js/modules/expenses.js',
  './js/modules/passwords.js',
  './js/modules/todos.js',
  './js/modules/kanban.js',
  './js/modules/notes.js',
  './js/modules/bookmarks.js',
  './js/modules/calendar.js',
  './js/modules/filebox.js',
  './js/modules/prints.js',
  './js/modules/qr.js',
  './js/modules/music.js',
  './js/modules/newspaper.js',
  './js/modules/settings.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('taskio-') && key !== STATIC_CACHE && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          return response;
        })
        .catch(async () => (await caches.match(request)) || (await caches.match('./index.html')) || Response.error()),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      });
    }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
