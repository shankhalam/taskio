/* ==========================================================================
   Taskio — headless smoke test
   Boots the real application in jsdom with a fake IndexedDB, visits every
   module and fails on uncaught runtime errors.

   Run with: npm test
   ========================================================================== */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

import { JSDOM, VirtualConsole } from 'jsdom';
import 'fake-indexeddb/auto';
import { build, stop } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function bundleApp() {
  const result = await build({
    entryPoints: [path.join(ROOT, 'app', 'js', 'app.js')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

function createDom(bundle, errors) {
  const html = fs.readFileSync(path.join(ROOT, 'app', 'index.html'), 'utf8')
    .replace(/<script type="module"[^>]*><\/script>/, '');

  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => errors.push(`jsdomError: ${error.message}`));
  virtualConsole.on('error', (...args) => errors.push(`console.error: ${args.join(' ')}`));

  const dom = new JSDOM(html, {
    url: 'http://localhost:8080/app/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole,
  });

  const { window } = dom;
  window.indexedDB = globalThis.indexedDB;
  window.IDBKeyRange = globalThis.IDBKeyRange;
  Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
  window.BroadcastChannel = globalThis.BroadcastChannel;
  window.TextEncoder = TextEncoder;
  window.TextDecoder = TextDecoder;
  window.structuredClone = globalThis.structuredClone;
  window.matchMedia = () => ({
    matches: false, media: '', addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, dispatchEvent() { return false; },
  });
  window.scrollTo = () => {};
  window.Element.prototype.scrollIntoView = function () {};
  window.URL.createObjectURL = () => 'blob:mock';
  window.URL.revokeObjectURL = () => {};
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText: async () => {}, readText: async () => '' }, configurable: true,
  });
  Object.defineProperty(window.navigator, 'storage', {
    value: {
      estimate: async () => ({ usage: 1024 * 1024, quota: 100 * 1024 * 1024 }),
      persist: async () => true,
    }, configurable: true,
  });
  class MockNotification {
    static permission = 'default';
    static async requestPermission() { this.permission = 'granted'; return 'granted'; }
    constructor() {}
  }
  window.Notification = MockNotification;
  window.addEventListener('unhandledrejection', (event) => {
    errors.push(`unhandledrejection: ${event.reason?.stack || event.reason}`);
  });

  window.eval(bundle);
  return window;
}

test('the full Taskio app boots and every module renders without errors', { timeout: 60_000 }, async () => {
  const errors = [];
  const bundle = await bundleApp();
  const window = createDom(bundle, errors);
  try {
    await sleep(1800);

    const { document } = window;
    assert.ok(window.Taskio, 'app bootstrap should expose window.Taskio');
    assert.equal(document.querySelector('#app').hidden, false, 'app shell should be visible');
    assert.ok(document.querySelectorAll('#nav .nav-item').length >= 12, 'navigation should be populated');

    const store = window.Taskio.store;
    assert.ok(store.all('accounts').length > 0, 'first run should seed sample accounts');
    assert.ok(store.all('lists').length > 0, 'first run should seed task lists');
    assert.ok(store.all('boards').length > 0, 'first run should seed a kanban board');
    assert.ok(store.all('notes').length > 0, 'first run should seed a welcome note');

    const routes = [
      'dashboard', 'actions', 'todos', 'kanban', 'notes', 'bookmarks',
      'calendar', 'expenses', 'passwords', 'filebox', 'prints', 'settings',
    ];

    for (const route of routes) {
      const before = errors.length;
      window.location.hash = `#/${route}`;
      await sleep(500);
      const text = (document.querySelector('#view')?.textContent || '').replace(/\s+/g, ' ').trim();
      assert.ok(text.length > 20, `${route} should render visible content`);
      assert.equal(errors.length, before, `${route} should not raise runtime errors: ${errors.slice(before).join(' | ')}`);
    }

    for (const section of ['appearance', 'profile', 'formats', 'notifications', 'security', 'backup', 'data', 'shortcuts', 'about']) {
      const before = errors.length;
      window.location.hash = `#/settings?section=${section}`;
      await sleep(400);
      const text = (document.querySelector('#view')?.textContent || '').replace(/\s+/g, ' ').trim();
      assert.ok(text.length > 20, `settings/${section} should render`);
      assert.equal(errors.length, before, `settings/${section} should not raise runtime errors`);
    }

    assert.deepEqual(errors, [], `no uncaught errors expected:\n${errors.join('\n')}`);

    window.location.hash = '#/settings?section=formats';
    await sleep(400);
    const dateOptions = [...document.querySelectorAll('[data-setting="dateFormat"] option')]
      .map((option) => option.textContent).join('|');
    assert.ok(dateOptions.includes('Jan 31, 2026'), 'date format options should have readable labels');
    assert.ok(!dateOptions.includes('[object Object]'), 'date format options must not render as objects');

    window.location.hash = '#/dashboard';
    await sleep(600);
    const widgetIds = [...document.querySelectorAll('[data-widget]')].map((node) => node.dataset.widget);
    assert.deepEqual(widgetIds, ['tasks', 'events'], 'welcome dashboard should stay focused by default');
    assert.equal(document.querySelectorAll('.quick-tile').length, 6, 'quick access should stay concise');
    assert.equal(document.querySelectorAll('.dash-stats .stat').length, 3, 'dashboard should show three key stats');

    window.location.hash = '#/settings?section=about';
    await sleep(400);
    assert.ok(document.querySelector('#view').textContent.includes('Shan Khalam'), 'About should credit the developer');
  } finally {
    window.Taskio?.store?.channel?.close?.();
    window.close();
    await stop();
  }
});
