/* ==========================================================================
   Taskio — retired root service worker
   Earlier builds served the app from the site root and registered a worker
   from this URL. The app now lives at /app/ with its own worker, so this file
   exists only to let browsers update the old worker, clear its caches and
   remove it. It does not register itself for the download page.
   ========================================================================== */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith('taskio-'))
        .map((key) => caches.delete(key))
    );

    const clients = await self.clients.matchAll({ type: 'window' });
    await self.registration.unregister();

    // Reload any open tabs so they pick up the site from the network.
    await Promise.all(
      clients.map((client) => client.navigate(client.url).catch(() => {}))
    );
  })());
});
