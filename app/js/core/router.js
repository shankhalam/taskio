/* ==========================================================================
   Taskio — core/router.js
   Hash-based router. Each module registers a render function; the router
   handles cleanup, scroll restoration, titles and active navigation state.
   ========================================================================== */

const routes = new Map();
let current = { name: null, query: {}, handler: null, cleanup: null };
let container = null;
const listeners = new Set();

export const router = {
  register(name, handler) {
    routes.set(name, handler);
    return router;
  },

  start(viewElement, fallback = 'dashboard') {
    container = viewElement;
    window.addEventListener('hashchange', () => router.handle());
    if (!location.hash || !location.hash.startsWith('#/')) {
      history.replaceState(null, '', `#/${fallback}`);
    }
    router.handle();
  },

  parse() {
    const raw = location.hash.replace(/^#\/?/, '');
    const [path, queryString = ''] = raw.split('?');
    const [name] = path.split('/').filter(Boolean);
    const query = Object.fromEntries(new URLSearchParams(queryString));
    return { name: name || 'dashboard', query };
  },

  async handle() {
    const { name, query } = router.parse();
    const handler = routes.get(name) || routes.get('dashboard');
    if (!handler) return;
    const routeName = routes.has(name) ? name : 'dashboard';

    if (typeof current.cleanup === 'function') {
      try { current.cleanup(); } catch (error) { console.error(error); }
    }
    current = { name: routeName, query, handler, cleanup: null };

    listeners.forEach((listener) => listener({ name: routeName, query }));
    document.dispatchEvent(new CustomEvent('taskio:navigate', { detail: { name: routeName, query } }));

    container.innerHTML = '';
    container.scrollTop = 0;
    try {
      const cleanup = await handler(container, { query, route: routeName });
      current.cleanup = typeof cleanup === 'function' ? cleanup : null;
    } catch (error) {
      console.error(error);
      container.innerHTML = `<div class="view-inner"><div class="empty">
        <span class="empty-icon">!</span>
        <h3>This module could not be opened</h3>
        <p>${String(error?.message || error)}</p>
        <button class="btn btn-primary" onclick="location.reload()">Reload Taskio</button>
      </div></div>`;
    }
    container.focus({ preventScroll: true });
  },

  navigate(path, { replace = false } = {}) {
    const target = path.startsWith('#') ? path : `#/${path.replace(/^\/+/, '')}`;
    if (location.hash === target) {
      router.handle();
      return;
    }
    if (replace) history.replaceState(null, '', target);
    else location.hash = target;
  },

  current() {
    return current.name;
  },

  onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
