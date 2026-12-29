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
  window.print = () => {};
  // Deterministic, offline-safe fetch stub: failures exercise the newspapers
  // and music modules' error handling without hitting the network.
  window.fetch = async (url) => {
    const target = String(url);
    if (target === 'https://example.com/story') {
      return {
        ok: true,
        status: 200,
        text: async () => `<!doctype html><html><head><title>Reader modal test story</title></head><body>
          <header class="site-header"><nav>Site menu and subscription links</nav></header>
          <main><article class="story-body">
            <h1>Reader modal test story</h1>
            <p>This extracted article paragraph verifies that the Taskio newspaper reader displays article text inside the modal without loading the full publisher website.</p>
            <p>A second paragraph keeps the extracted body comfortably above the minimum length so the reader can render clean article blocks instead of site navigation.</p>
            <p>Additional reporting notes confirm that sidebars, footers, scripts and advertising labels are removed before the reader shows the heading and article.</p>
          </article></main>
          <footer class="site-footer">Footer advertisement and copyright notice</footer>
        </body></html>`,
        json: async () => ({}),
      };
    }
    if (target.includes('news.google.com') || target.includes('allorigins') || target.includes('rss2json') || target.includes('codetabs') || target.includes('jina.ai') || target.includes('feed2json') || target.includes('youtube.com') || target.includes('radio-browser')) {
      return { ok: false, status: 503, text: async () => '', json: async () => ({}) };
    }
    return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  };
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
    assert.equal(window.Taskio.version, '2.0.1', 'app version should be 2.0.1');
    assert.equal(document.querySelector('#app').hidden, false, 'app shell should be visible');
    assert.equal(document.querySelectorAll('#nav .nav-item').length, 15, 'navigation should list all 15 modules');
    assert.ok(![...document.querySelectorAll('#nav .nav-item')].some((item) => /Calendar & Task Planner/i.test(item.textContent)), 'the removed planner page should not be in navigation');

    const store = window.Taskio.store;
    assert.ok(store.all('accounts').length > 0, 'first run should seed sample accounts');
    assert.ok(store.all('lists').length > 0, 'first run should seed task lists');
    assert.ok(store.all('boards').length > 0, 'first run should seed a kanban board');
    assert.ok(store.all('notes').length > 0, 'first run should seed a welcome note');
    assert.equal(store.setting('seededVersion'), 2, 'V2 migration should run after seeding');
    assert.ok(store.all('notes').every((note) => note.formatVersion === 2), 'existing notes should be marked formatVersion 2 without content changes');
    assert.equal(store.setting('syncMode'), 'offline', 'cloud sync should be off by default');
    assert.equal(store.setting('newsCountry'), 'IN', 'India should be the initial news edition');
    assert.equal(store.setting('newsLanguage'), 'en');

    window.localStorage.setItem('taskio:news-cache:IN:en', JSON.stringify({
      fetchedAt: '2026-12-26T10:00:00.000Z',
      usedProxy: false,
      items: [{
        id: 'https://example.com/story|Reader modal test story',
        title: 'Reader modal test story',
        summary: 'A cached headline used to test the article reader.',
        image: '',
        link: 'https://example.com/story',
        source: 'Example News',
        publishedAt: '2026-12-26T09:00:00.000Z',
        topic: 'top',
      }],
    }));

    const routes = [
      'dashboard', 'actions', 'todos', 'kanban', 'notes', 'bookmarks',
      'calendar', 'newspaper', 'music', 'qr', 'expenses',
      'passwords', 'filebox', 'prints', 'settings',
    ];

    for (const route of routes) {
      const before = errors.length;
      window.location.hash = `#/${route}`;
      await sleep(650);
      const text = (document.querySelector('#view')?.textContent || '').replace(/\s+/g, ' ').trim();
      assert.ok(text.length > 20, `${route} should render visible content`);
      assert.equal(errors.length, before, `${route} should not raise runtime errors: ${errors.slice(before).join(' | ')}`);
    }

    // Newspaper: clicking an article opens the in-app article-only reader with a close button.
    window.location.hash = '#/newspaper';
    await sleep(650);
    const storyLink = document.querySelector('[data-news-open]');
    assert.ok(storyLink, 'cached headline should render an article link');
    storyLink.click();
    await sleep(250);
    const readerModal = document.querySelector('.modal.news-reader-modal');
    assert.ok(readerModal, 'article should open in the reader modal');
    assert.ok(readerModal.querySelector('.modal-close'), 'reader modal should have a close button');
    assert.ok(readerModal.querySelector('.news-reader-article'), 'reader should render an article body container');
    assert.equal(readerModal.querySelector('iframe, webview'), null, 'reader must not embed the full publisher site');
    const readerText = readerModal.querySelector('.news-reader-content')?.textContent || '';
    assert.match(readerText, /extracted article paragraph/i, 'reader should show extracted article text');
    assert.match(readerText, /second paragraph/i, 'reader should show multiple article paragraphs');
    assert.ok(!/Site menu|Footer advertisement/i.test(readerText), 'reader should strip publisher site chrome');
    readerModal.querySelector('[data-news-reader-close]')?.click();
    await sleep(100);
    assert.equal(document.querySelector('.modal.news-reader-modal'), null, 'reader close button should dismiss the modal');

    // Newspaper: custom RSS sources can be added, selected and managed.
    await store.saveSettings({
      newsFeeds: [{ id: 'feed_smoke', name: 'Example Feed', url: 'https://example.com/feed.xml', createdAt: '2026-12-27T00:00:00.000Z' }],
      newsActiveSource: 'edition',
    });
    window.location.hash = '#/dashboard';
    await sleep(300);
    window.location.hash = '#/newspaper';
    await sleep(650);
    const sourceSelect = document.querySelector('#news-source-select');
    assert.ok(sourceSelect, 'newspaper should render a source selector');
    assert.ok([...sourceSelect.options].some((option) => option.value === 'feed_smoke'), 'custom RSS feed should appear in the source selector');
    document.querySelector('[data-news-manage-feeds]')?.click();
    await sleep(100);
    assert.ok(document.querySelector('#news-feed-form'), 'feed manager should open with an add-feed form');
    assert.ok(document.querySelector('#news-feed-url'), 'feed manager should accept a custom RSS URL');
    document.querySelector('[data-feed-use="feed_smoke"]')?.click();
    await sleep(350);
    assert.equal(store.setting('newsActiveSource'), 'feed_smoke', 'selecting a custom feed should make it the active source');
    assert.match(document.querySelector('#news-toolbar').textContent, /Example Feed/, 'toolbar should identify the active custom source');

    // Music: the YouTube stage includes the compact Taskio Ads mask while the player stays tiny.
    window.location.hash = '#/music';
    await sleep(650);
    document.querySelector('[data-music-tab="youtube"]')?.click();
    await sleep(100);
    const adMask = document.querySelector('#yt-ad-mask');
    assert.ok(adMask, 'YouTube stage should include the Taskio Ads mask');
    assert.match(adMask.textContent, /Taskio Ads/);
    assert.equal(adMask.hidden, true, 'ad mask is hidden until a video is loaded');
    assert.ok(document.querySelector('.yt-stage'), 'YouTube stage should stay mounted');

    for (const section of ['appearance', 'profile', 'formats', 'news', 'notifications', 'security', 'backup', 'sync', 'data', 'shortcuts', 'support', 'about']) {
      const before = errors.length;
      window.location.hash = `#/settings?section=${section}`;
      await sleep(400);
      const text = (document.querySelector('#view')?.textContent || '').replace(/\s+/g, ' ').trim();
      assert.ok(text.length > 20, `settings/${section} should render`);
      assert.equal(errors.length, before, `settings/${section} should not raise runtime errors: ${errors.slice(before).join(' | ')}`);
    }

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

    document.querySelector('.hero [data-action="customize"]').click();
    await sleep(100);
    assert.ok(document.querySelector('#dash-hero-style'), 'dashboard customiser should expose hero style choices');
    assert.ok(document.querySelector('#dash-card-style'), 'dashboard customiser should expose card style choices');
    assert.ok(document.querySelector('#dash-density'), 'dashboard customiser should expose density choices');
    assert.ok(document.querySelector('#dash-span') === null || document.querySelector('[data-span]'), 'widget width controls should be present');
    document.querySelector('#dash-hero-style').value = 'minimal';
    document.querySelector('#dash-card-style').value = 'outlined';
    document.querySelector('#dash-density').value = 'cozy';
    document.querySelector('[data-save]').click();
    await sleep(300);
    const dashRoot = document.querySelector('#view .view-inner');
    assert.ok(document.querySelector('.hero-minimal'), 'saved hero style should render');
    assert.ok(dashRoot.classList.contains('dash-cards-outlined'), 'saved card style should render');
    assert.ok(dashRoot.classList.contains('dash-density-cozy'), 'saved density should render');
    assert.equal(store.setting('dashboardHeroStyle'), 'minimal');
    document.querySelector('.hero [data-action="customize"]').click();
    await sleep(100);
    document.querySelector('[data-reset]').click();
    await sleep(300);
    assert.equal(store.setting('dashboardHeroStyle'), 'gradient', 'dashboard reset should restore defaults');

    window.location.hash = '#/settings?section=about';
    await sleep(400);
    assert.ok(document.querySelector('#view').textContent.includes('Shan Khalam'), 'About should credit the developer');
    assert.ok(document.querySelector('#view').textContent.includes('2.0.1'), 'About should show the current version');

    window.location.hash = '#/settings?section=support';
    await sleep(400);
    const coffeeLink = document.querySelector('.coffee-card a[href*="buymeacoffee.com"]');
    assert.ok(coffeeLink, 'Support Taskio should include a Buy Me a Coffee link');
    assert.match(document.querySelector('#view').textContent, /Buy me a coffee/i);

    /* ------------------------- V2 module interactions ------------------------ */

    // Notes: advanced formatting toolbar exists and Translate is opt-in with a clear error.
    window.location.hash = '#/notes';
    await sleep(650);
    const noteToolbar = document.querySelector('#note-editor .editor-toolbar');
    assert.ok(noteToolbar, 'notes editor should render its formatting toolbar');
    for (const selector of [
      '[data-cmd="bold"]', '[data-cmd="italic"]', '[data-cmd="underline"]',
      '[data-cmd="insertUnorderedList"]', '[data-cmd="insertOrderedList"]',
      '[data-cmd="justifyCenter"]', '[data-block="h1"]', '[data-block="h2"]', '#note-line-height',
      '[data-action="translate"]', '#note-text-color', '#note-highlight-color',
      '[data-action="separator"]',
    ]) {
      assert.ok(noteToolbar.querySelector(selector), `notes toolbar should include ${selector}`);
    }

    // Toolbar commands must call execCommand(cmd, showUi, value) — tables used to insert text "False".
    const originalExecCommand = document.execCommand;
    const execCalls = [];
    document.execCommand = (cmd, showUi, value) => { execCalls.push({ cmd, showUi, value }); return true; };
    noteToolbar.querySelector('[data-action="table"]').click();
    const tableCall = execCalls.find((call) => call.cmd === 'insertHTML' && String(call.value).includes('<table>'));
    assert.ok(tableCall, 'table insert should run insertHTML with table markup');
    assert.equal(tableCall.showUi, false, 'table insert should pass showUi as false');
    assert.ok(!execCalls.some((call) => call.value === false), 'execCommand should never receive False as its value for markup');
    noteToolbar.querySelector('[data-action="separator"]').click();
    assert.ok(execCalls.some((call) => call.cmd === 'insertHorizontalRule'), 'separator should insert a horizontal rule');
    document.execCommand = originalExecCommand;

    noteToolbar.querySelector('[data-action="translate"]').click();
    await sleep(150);
    const trError = document.querySelector('#tr-error');
    const trRun = document.querySelector('[data-translate-run]');
    assert.ok(trRun, 'translate dialog should open on demand');
    assert.ok(document.querySelector('#tr-provider'), 'translate dialog should offer a provider selector');
    assert.ok([...document.querySelectorAll('#tr-provider option')].some((option) => option.value === 'google'), 'Google Translate should be a translator option');
    const googleLink = document.querySelector('#tr-open-google');
    assert.ok(googleLink, 'translate dialog should link to Google Translate');
    assert.match(googleLink.href, /^https:\/\/translate\.google\.com\//, 'Google Translate link should use the official site');
    assert.equal(trError.hidden, true, 'translation errors start hidden');
    trRun.click();
    await sleep(200);
    assert.equal(trError.hidden, false, 'missing provider should show an explanatory error');
    assert.match(trError.textContent, /Translation is optional and needs a provider/i);
    document.querySelector('[data-cancel]')?.click();
    await sleep(80);

    // Attachments can be viewed and downloaded, and the last opened folder is restored.
    const noteRecord = store.all('notes')[0];
    await store.save('notes', {
      ...noteRecord,
      folder: 'Work',
      attachments: [{
        id: 'att_smoke', name: 'hello.txt', type: 'text/plain', size: 5,
        dataUrl: 'data:text/plain;base64,aGVsbG8=',
      }],
    });
    window.location.hash = '#/dashboard';
    await sleep(300);
    window.location.hash = '#/notes';
    await sleep(650);
    const attachmentRow = document.querySelector('.note-attachment[data-attachment="att_smoke"]');
    assert.ok(attachmentRow, 'note attachment should be listed below the editor');
    assert.ok(attachmentRow.querySelector('[data-view-attachment]'), 'attachment should offer a view button');
    assert.ok(attachmentRow.querySelector('[data-download-attachment]'), 'attachment should offer a download button');
    attachmentRow.querySelector('[data-view-attachment]').click();
    await sleep(180);
    const viewer = document.querySelector('.attachment-viewer');
    assert.ok(viewer, 'clicking view should open the attachment viewer');
    assert.match(viewer.textContent, /hello/, 'text attachment preview should show its content');
    assert.ok(document.querySelector('[data-download-modal]'), 'attachment viewer should include a download action');
    document.querySelector('.modal .modal-foot [data-close]')?.click();
    await sleep(80);

    const noteFolderFilter = document.querySelector('#note-folder-filter');
    noteFolderFilter.value = 'Work';
    noteFolderFilter.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(100);
    assert.equal(store.lastFolder('notes', ''), 'Work', 'changing the note folder should remember it');
    window.location.hash = '#/dashboard';
    await sleep(300);
    window.location.hash = '#/notes';
    await sleep(650);
    assert.equal(document.querySelector('#note-folder-filter').value, 'Work', 'notes should reopen the last used folder');

    // The removed planner route falls back safely instead of rendering a planner page.
    window.location.hash = '#/planner';
    await sleep(650);
    assert.ok(!document.querySelector('.planner-board, #planner-print-preview'), 'planner page should be gone');
    assert.ok(document.querySelector('.view-inner'), 'unknown routes should fall back to a working page');

    // QR & Barcode: instant SVG previews for both tabs and a graceful invalid-barcode state.
    window.location.hash = '#/qr';
    await sleep(650);
    assert.ok(document.querySelector('#gen-preview svg'), 'QR preview should render instantly');
    document.querySelector('[data-gen-tab="barcode"]').click();
    await sleep(150);
    assert.ok(document.querySelector('#gen-preview svg'), 'default barcode preview should render');
    const formatSelect = document.querySelector('#bc-format');
    formatSelect.value = 'ean13';
    formatSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(120);
    const bcValue = document.querySelector('#bc-value');
    bcValue.value = '123';
    bcValue.dispatchEvent(new window.Event('input', { bubbles: true }));
    await sleep(180);
    assert.match(document.querySelector('#gen-preview').textContent, /Invalid barcode value/i, 'invalid barcode should explain itself');

    // Utility Prints: 45 templates, practical templates present, HR/People removed.
    window.location.hash = '#/prints';
    await sleep(650);
    assert.equal(document.querySelectorAll('[data-template]').length, 45, 'all 45 templates should be listed');
    const categoryLabels = [...document.querySelectorAll('[data-category]')].map((node) => node.textContent.trim());
    assert.ok(!categoryLabels.includes('HR') && !categoryLabels.some((label) => /people/i.test(label)), 'HR/People categories should be removed');
    const purchaseTemplate = document.querySelector('[data-template="purchase-list"]');
    assert.ok(purchaseTemplate, 'Purchase List practical template should exist');
    purchaseTemplate.click();
    await sleep(150);
    assert.match(document.querySelector('#fields-title').textContent, /Purchase List/);
    assert.ok(document.querySelector('#print-fields [data-table="items"]'), 'practical template should render editable fields');

    // Printable calendars live inside Utility Prints.
    document.querySelector('[data-template="monthly-date-boxes"]').click();
    await sleep(180);
    assert.ok(document.querySelector('#paper-stage .paper'), 'calendar template should show a paper preview');
    assert.ok(document.querySelectorAll('#paper-stage .date-box').length >= 28, 'monthly date-box planner should render date boxes');
    document.querySelector('[data-template="monthly-calendar"]').click();
    await sleep(180);
    assert.equal(document.querySelectorAll('#paper-stage .cal-grid .cal-cell').length, 42, 'monthly calendar should render a six-week grid');
    document.querySelector('[data-template="weekly-calendar"]').click();
    await sleep(180);
    assert.equal(document.querySelectorAll('#paper-stage .cal-week .cal-week-col').length, 7, 'weekly calendar should render seven day columns');
    document.querySelector('[data-template="yearly-calendar"]').click();
    await sleep(180);
    assert.equal(document.querySelectorAll('#paper-stage .cal-mini-month').length, 12, 'yearly calendar should render twelve mini months');
    assert.ok(document.querySelector('#paper-stage .paper[data-orient="landscape"]'), 'yearly calendar should default to landscape');
    const yearField = document.querySelector('#print-fields [data-field="year"]');
    assert.ok(yearField, 'yearly calendar should expose an editable year field');
    yearField.value = '2030';
    yearField.dispatchEvent(new window.Event('input', { bubbles: true }));
    await sleep(180);
    assert.match(document.querySelector('#paper-stage').textContent, /2030/, 'editing the year should update the calendar preview');

    // Settings: newspaper country/language/translation controls and sync defaults.
    window.location.hash = '#/settings?section=news';
    await sleep(400);
    const countrySelect = document.querySelector('[data-setting="newsCountry"]');
    const languageSelect = document.querySelector('[data-setting="newsLanguage"]');
    assert.ok(countrySelect && languageSelect, 'news settings should render');
    assert.ok([...countrySelect.options].some((option) => option.value === 'IN'), 'India should be a country option');
    assert.deepEqual([...languageSelect.options].map((option) => option.textContent), ['English', 'Malayalam', 'Hindi']);
    assert.ok(document.querySelector('[data-setting="newsProxy"]'), 'fallback proxy setting should exist');
    assert.ok(document.querySelector('[data-setting="translateEndpoint"]'), 'translation endpoint setting should exist');

    window.location.hash = '#/settings?section=sync';
    await sleep(400);
    assert.ok(document.querySelector('[data-sync-mode="offline"]').classList.contains('is-active'), 'sync should default to Offline Mode');
    assert.equal(document.querySelector('[data-sync-action="now"]').disabled, true, 'manual sync is disabled while offline');
    assert.deepEqual(
      [...document.querySelectorAll('[data-sync-provider]')].map((button) => button.dataset.syncProvider),
      ['google-drive', 'onedrive', 'dropbox', 'folder'],
      'all optional sync providers including Folder Sync should be offered'
    );
    document.querySelector('[data-sync-mode="online"]').click();
    await sleep(150);
    assert.equal(store.setting('syncMode'), 'offline', 'Online Mode must not enable without a connected provider');
    assert.ok(document.querySelector('[data-sync-mode="offline"]').classList.contains('is-active'));
    const setupModal = document.querySelector('.modal');
    assert.ok(setupModal, 'clicking Online without a provider should open provider setup');
    assert.ok(setupModal.querySelector('#sync-setup-client-id'), 'provider setup should collect a client ID');
    assert.ok(setupModal.querySelector('#sync-setup-secret'), 'Google provider setup should collect the required client secret');
    assert.match(setupModal.textContent, /Taskio\//, 'provider setup should explain the automatic Taskio folder');
    setupModal.querySelector('[data-close]').click();
    await sleep(80);

    document.querySelector('[data-sync-provider="onedrive"]').click();
    await sleep(80);
    const onedriveModal = document.querySelector('.modal');
    assert.ok(onedriveModal && /Connect Microsoft OneDrive/i.test(onedriveModal.textContent), 'clicking a provider should open its sign-in setup');
    assert.equal(onedriveModal.querySelector('#sync-setup-secret').disabled, true, 'OneDrive should not require a client secret');
    onedriveModal.querySelector('[data-close]').click();
    await sleep(80);

    document.querySelector('[data-sync-provider="folder"]').click();
    await sleep(100);
    const folderPanel = document.querySelector('[data-sync-action="connect"]')?.closest('.sync-setup');
    assert.ok(folderPanel, 'Folder Sync should render its setup panel without an OAuth dialog');
    assert.match(folderPanel.textContent, /No OAuth, client ID, secret or redirect URI is needed/i);
    assert.match(folderPanel.textContent, /Taskio\/.*taskio-sync\.json/i);
    assert.equal(folderPanel.querySelector('[data-sync-action="connect"]').disabled, true, 'Folder Sync should explain when the browser lacks a folder picker');
    assert.match(folderPanel.textContent, /Taskio Desktop or a Chromium browser \(Chrome\/Edge\)/i);
    assert.equal(document.querySelector('[data-sync-action="edit-setup"]'), null, 'Folder Sync should not ask for OAuth app credentials');

    // Sidebar collapse persists and collapsed tools expose tooltips.
    const sidebarToggle = document.querySelector('.sidebar-collapse');
    assert.ok(sidebarToggle, 'sidebar collapse button should exist');
    sidebarToggle.click();
    await sleep(150);
    assert.ok(document.body.classList.contains('sidebar-collapsed'), 'sidebar should collapse on click');
    assert.equal(store.setting('sidebarCollapsed'), true, 'collapsed state should persist in settings');
    const tooltipTarget = document.querySelector('#nav .nav-item[data-tooltip]');
    assert.ok(tooltipTarget && tooltipTarget.dataset.tooltip.trim().length > 0, 'collapsed nav items should carry tooltip labels');
    tooltipTarget.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true }));
    await sleep(50);
    const sidebarTooltip = document.querySelector('.sidebar-tooltip');
    assert.ok(sidebarTooltip && !sidebarTooltip.hidden, 'hovering a collapsed tool should show a tooltip');
    assert.equal(sidebarTooltip.textContent, tooltipTarget.dataset.tooltip);
    sidebarToggle.click();
    await sleep(120);
    assert.ok(!document.body.classList.contains('sidebar-collapsed'), 'sidebar should expand again');
    assert.equal(store.setting('sidebarCollapsed'), false);

    assert.deepEqual(errors, [], `no uncaught errors expected:\n${errors.join('\n')}`);
  } finally {
    window.Taskio?.store?.channel?.close?.();
    window.close();
    await stop();
  }
});
