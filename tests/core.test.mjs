/* ==========================================================================
   Taskio — core unit tests
   Covers the dependency-free V2 engines: QR/barcode encoders, newspaper feed
   helpers, optional translation providers, cloud-sync merge/tombstones,
   Utility Prints template coverage, date helpers and notes sanitisation.

   Run with: npm test
   ========================================================================== */

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { JSDOM } from 'jsdom';

import { encodeQR, qrToSvg, QR_ECC_LEVELS, QR_MAX_BYTES } from '../app/js/core/qr.js';
import {
  encodeBarcode, barcodeToSvg, eanChecksum, BARCODE_FORMATS,
} from '../app/js/core/barcode.js';
import {
  NEWS_TOPICS, NEWS_COUNTRIES, DEFAULT_NEWS_PROXY, getNewsCountry, getNewsLanguage,
  buildFeedUrl, applyNewsProxy, canonicalUrl, dedupeNews, sortNews, fetchNews,
  newsCacheKey, saveNewsCache, loadNewsCache, normalizeFeedUrl, customFeedCacheKey,
  fetchCustomNews,
} from '../app/js/core/news.js';
import {
  TRANSLATE_LANGUAGES, languageLabel, hasBrowserTranslator, translateText, textToNoteHtml,
  googleTranslateUrl, GOOGLE_TRANSLATE_TEXT_LIMIT, GOOGLE_TRANSLATE_API,
} from '../app/js/core/translate.js';
import {
  fmtDate, monthMatrix, startOfWeek, weekDays, addMonths, toISODate, parseDate,
  sanitizeHtml, todayISO,
} from '../app/js/core/utils.js';
import { extractArticleFromHtml, parseReaderMarkdown } from '../app/js/core/reader.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* jsdom globals required by modules that touch DOM at import time (ui.js). */
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:8080/app/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.DOMParser = dom.window.DOMParser;
globalThis.Node = dom.window.Node;

/* Minimal in-memory localStorage for sync/news/translate helpers. */
function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(String(key)) ? map.get(String(key)) : null),
    setItem: (key, value) => { map.set(String(key), String(value)); },
    removeItem: (key) => { map.delete(String(key)); },
    clear: () => { map.clear(); },
    key: (index) => Array.from(map.keys())[index] ?? null,
    get length() { return map.size; },
  };
}
const memoryStorage = createMemoryStorage();
globalThis.localStorage = memoryStorage;

const sync = await import('../app/js/core/sync.js');
const { printTemplates } = await import('../app/js/modules/prints.js');
const { parseYouTubeId, CURATED_STATIONS, renderMusic } = await import('../app/js/modules/music.js');
const { buildQrPayload } = await import('../app/js/modules/qr.js');
const { store } = await import('../app/js/core/store.js');
const { db } = await import('../app/js/core/db.js');

after(() => {
  sync.stopSyncForTests?.();
  store.channel?.close?.();
  delete globalThis.Translator;
  delete globalThis.translation;
  delete globalThis.fetch;
  dom.window.close();
});

/* ========================================================================== */
/* QR encoder                                                                 */
/* ========================================================================== */

test('QR encoder builds valid matrices for every ECC level and picks versions automatically', () => {
  assert.deepEqual(QR_ECC_LEVELS.map((level) => level.name).sort(), ['H', 'L', 'M', 'Q']);
  assert.equal(QR_MAX_BYTES, 271);

  const qr = encodeQR('hello');
  assert.equal(qr.version, 1);
  assert.equal(qr.size, 21);
  assert.equal(qr.ecc, 'M');
  assert.equal(qr.modules.length, 21);
  assert.ok(qr.modules.every((row) => row.length === 21));

  // Finder patterns: 7x7 dark border with a light ring and 3x3 dark centre.
  for (let i = 0; i < 7; i += 1) {
    assert.equal(qr.modules[0][i], true);
    assert.equal(qr.modules[6][i], true);
    assert.equal(qr.modules[i][0], true);
    assert.equal(qr.modules[i][6], true);
  }
  assert.equal(qr.modules[1][1], false);
  assert.equal(qr.modules[3][3], true);

  for (const ecc of ['L', 'M', 'Q', 'H']) {
    const encoded = encodeQR(`Taskio ${ecc} test`, { ecc });
    assert.equal(encoded.ecc, ecc);
    assert.equal(encoded.modules.length, encoded.size);
    assert.ok(encoded.size >= 21 && (encoded.size - 17) % 4 === 0);
  }

  const long = encodeQR('a'.repeat(200), { ecc: 'L' });
  assert.ok(long.version > 1, 'longer payloads should move to a larger version');
  assert.equal(long.size, 17 + 4 * long.version);

  const deterministicA = encodeQR('same input');
  const deterministicB = encodeQR('same input');
  assert.equal(deterministicA.mask, deterministicB.mask);
  assert.deepEqual(deterministicA.modules, deterministicB.modules);
  assert.notEqual(encodeQR('different input').modules.flat().join(''), deterministicA.modules.flat().join(''));

  assert.throws(
    () => encodeQR('x'.repeat(272), { ecc: 'L' }),
    /too long/i,
    'payloads above the version 10 ceiling should fail clearly'
  );
  assert.throws(() => encodeQR('a'.repeat(240), { ecc: 'H' }), /too long/i);

  // Unknown ECC levels fall back safely to M.
  assert.equal(encodeQR('fallback', { ecc: 'Z' }).ecc, 'M');
});

test('QR SVG renderer outputs a self-contained scalable SVG', () => {
  const svg = qrToSvg('https://example.com', {
    ecc: 'Q', size: 280, margin: 2, dark: '#112233', light: '#ffffff',
  });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(svg.includes('viewBox="0 0 '), 'viewBox should be present');
  assert.ok(svg.includes('width="280"') && svg.includes('height="280"'));
  assert.ok(svg.includes('fill="#112233"'));
  assert.ok(svg.includes('<path d="M'));
  assert.ok(svg.includes('aria-label="QR code"'));
  assert.ok(!svg.includes('NaN'));
});

/* ========================================================================== */
/* Barcode encoders                                                           */
/* ========================================================================== */

test('barcode encoders validate input and calculate check digits', () => {
  assert.deepEqual(BARCODE_FORMATS.map((format) => format.id), ['code128', 'code39', 'ean13', 'ean8', 'upca']);
  assert.equal(eanChecksum('590123412345'), 7);
  assert.equal(eanChecksum('9638507'), 4);
  assert.equal(eanChecksum('03600029145'), 2);

  const code128 = encodeBarcode('code128', 'TASKIO-2026-001');
  assert.equal(code128.format, 'code128');
  assert.equal(code128.display, 'TASKIO-2026-001');
  assert.ok(code128.bits.startsWith('11010010000'), 'Code 128B start code');
  assert.ok(code128.bits.endsWith('1100011101011'), 'Code 128 stop pattern');
  assert.match(code128.bits, /^[01]+$/);

  const code39 = encodeBarcode('code39', 'taskio 2026');
  assert.equal(code39.display, 'TASKIO 2026', 'Code 39 normalises to upper case');
  assert.ok(code39.bits.startsWith('100010111011101'), 'Code 39 start pattern');
  assert.match(code39.bits, /^[01]+$/);

  const ean13 = encodeBarcode('ean13', '590123412345');
  assert.equal(ean13.display, '5901234123457', 'check digit is appended');
  assert.equal(ean13.bits.length, 95);
  assert.ok(ean13.bits.startsWith('101') && ean13.bits.endsWith('101'));
  assert.ok(ean13.bits.includes('01010'));
  assert.equal(encodeBarcode('ean13', '5901234123457').display, '5901234123457');

  const ean8 = encodeBarcode('ean8', '9638507');
  assert.equal(ean8.display, '96385074');
  assert.equal(ean8.bits.length, 67);

  const upc = encodeBarcode('upca', '03600029145');
  assert.equal(upc.display, '036000291452');
  assert.equal(upc.bits.length, 95);
  assert.equal(encodeBarcode('upca', '036000291452').display, '036000291452');

  assert.throws(() => encodeBarcode('code128', ''), /Enter a value/i);
  assert.throws(() => encodeBarcode('code128', 'café'), /printable ASCII/i);
  assert.throws(() => encodeBarcode('code39', 'bad_underscore'), /CODE39 accepts/i);
  assert.throws(() => encodeBarcode('ean13', '5901234123450'), /check digit is invalid/i);
  assert.throws(() => encodeBarcode('ean13', '12345'), /needs 12 or 13 digits/i);
  assert.throws(() => encodeBarcode('ean8', '12345678'), /check digit is invalid/i);
  assert.throws(() => encodeBarcode('ean8', '12345'), /needs 7 or 8 digits/i);
  assert.throws(() => encodeBarcode('upca', '0360002914'), /needs 11 or 12 digits/i);
  assert.throws(() => encodeBarcode('upca', '036000291451'), /check digit is invalid/i);
  assert.throws(() => encodeBarcode('unknown', '123'), /supported barcode format/i);
});

test('barcode SVG renderer includes bars, quiet zone and escaped label', () => {
  const svg = barcodeToSvg('code128', 'TASKIO-2026', {
    moduleWidth: 2, barHeight: 72, foreground: '#111827', background: '#ffffff',
    showText: true, fontSize: 12,
  });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(svg.includes('TASKIO-2026'));
  assert.ok(svg.includes('<rect '));
  assert.ok(svg.includes('fill="#111827"'));
  assert.ok(svg.includes('shape-rendering="crispEdges"'));

  const noText = barcodeToSvg('ean13', '590123412345', { showText: false });
  assert.ok(!noText.includes('<text'), 'text can be hidden');
  assert.throws(() => barcodeToSvg('ean13', 'not-digits'), /digits/i);
});

/* ========================================================================== */
/* Newspaper core                                                             */
/* ========================================================================== */

test('news catalogue and feed URLs are data-driven and extensible', () => {
  assert.ok(NEWS_COUNTRIES.length >= 5);
  const india = getNewsCountry('IN');
  assert.equal(india.name, 'India');
  assert.deepEqual(india.languages.map((lang) => lang.code), ['en', 'ml', 'hi']);
  assert.deepEqual(india.languages.map((lang) => lang.label), ['English', 'Malayalam', 'Hindi']);
  assert.equal(getNewsCountry('ZZ').code, india.code, 'unknown countries fall back to India');
  assert.equal(getNewsLanguage('IN', 'ml').hl, 'ml-IN');
  assert.equal(getNewsLanguage('IN', 'zz').code, 'en', 'unknown languages fall back to the first edition');
  assert.ok(NEWS_TOPICS.some((topic) => topic.id === 'top'));
  assert.ok(NEWS_TOPICS.some((topic) => topic.id === 'technology'));

  const top = buildFeedUrl('IN', 'ml', 'top');
  assert.ok(top.startsWith('https://news.google.com/rss?'));
  assert.ok(top.includes('hl=ml-IN') && top.includes('gl=IN') && top.includes('ceid=IN%3Aml'));

  const business = buildFeedUrl('US', 'es', 'business');
  assert.ok(business.includes('/rss/headlines/section/topic/BUSINESS?'));
  assert.ok(business.includes('hl=es-419') && business.includes('gl=US') && business.includes('ceid=US%3Aes'));

  assert.equal(buildFeedUrl('IN', 'en', 'nonsense'), buildFeedUrl('IN', 'en', 'top'));
  assert.equal(buildFeedUrl('ZZ', 'zz'), buildFeedUrl('IN', 'en', 'top'));

  assert.equal(applyNewsProxy('', top), null);
  assert.equal(applyNewsProxy('   ', top), null);
  const encoded = encodeURIComponent(top);
  assert.equal(applyNewsProxy('https://proxy.example/raw?url={url}', top), `https://proxy.example/raw?url=${encoded}`);
  assert.equal(applyNewsProxy('https://proxy.example/?u=', top), `https://proxy.example/?u=${encoded}`);
  assert.ok(DEFAULT_NEWS_PROXY.includes('{url}'));
});

test('canonical URLs strip tracking parameters and reject unsafe schemes', () => {
  assert.equal(
    canonicalUrl('https://example.com/story?utm_source=x&id=7&fbclid=abc#top'),
    'https://example.com/story?id=7'
  );
  assert.equal(canonicalUrl('http://example.com/path?gclid=1&ref=feed'), 'http://example.com/path');
  assert.equal(canonicalUrl('javascript:alert(1)'), '');
  assert.equal(canonicalUrl('ftp://example.com/file'), '');
  assert.equal(canonicalUrl('not a url'), '');
  assert.equal(canonicalUrl(''), '');
});

test('news dedupe and sorting remove repeats and order newest first', () => {
  const base = [
    { link: 'https://example.com/a?utm_source=one', title: 'Markets rally on Monday', publishedAt: '2026-12-24T08:00:00.000Z' },
    { link: 'https://example.com/a', title: 'Different headline, same link', publishedAt: '2026-12-25T08:00:00.000Z' },
    { link: 'https://example.com/b', title: 'Markets Rally on Monday!', publishedAt: '2026-12-23T08:00:00.000Z' },
    { link: 'https://example.com/c', title: 'Weather warning issued', publishedAt: '2026-12-26T08:00:00.000Z' },
    { link: 'https://example.com/d', title: '', publishedAt: '2026-12-26T08:00:00.000Z' },
    null,
  ];
  const deduped = dedupeNews(base);
  assert.equal(deduped.length, 2);
  assert.deepEqual(deduped.map((item) => item.link), ['https://example.com/a?utm_source=one', 'https://example.com/c']);

  const sorted = sortNews(deduped);
  assert.equal(sorted[0].title, 'Weather warning issued');
  assert.equal(sorted[1].link, 'https://example.com/a?utm_source=one');

  const missingDates = sortNews([{ title: 'No date', publishedAt: '' }, { title: 'Dated', publishedAt: '2026-01-01T00:00:00.000Z' }]);
  assert.deepEqual(missingDates.map((item) => item.title), ['Dated', 'No date']);
  assert.deepEqual(dedupeNews(null), []);
});

test('news offline cache stores a capped, stale-marked edition', () => {
  const items = Array.from({ length: 75 }, (_, index) => ({
    id: `i${index}`, title: `Story ${index}`, link: `https://example.com/${index}`, topic: 'top',
  }));
  assert.equal(saveNewsCache('IN', 'en', { fetchedAt: '2026-12-26T10:00:00.000Z', usedProxy: true, items }), true);
  const cached = loadNewsCache('IN', 'en');
  assert.ok(cached);
  assert.equal(cached.stale, true);
  assert.equal(cached.usedProxy, true);
  assert.equal(cached.items.length, 60, 'cache is capped at 60 headlines');
  assert.equal(cached.fetchedAt, '2026-12-26T10:00:00.000Z');
  assert.equal(newsCacheKey('IN', 'en'), 'taskio:news-cache:IN:en');

  memoryStorage.setItem(newsCacheKey('US', 'en'), '{broken');
  assert.equal(loadNewsCache('US', 'en'), null, 'corrupt cache is ignored');
  assert.equal(loadNewsCache('GB', 'en'), null, 'missing cache returns null');
  saveNewsCache('IN', 'ml', { fetchedAt: 'x', items: [{ title: 'A' }] });
  assert.equal(loadNewsCache('IN', 'ml')?.items.length, 1, 'editions are cached separately');
  memoryStorage.removeItem(newsCacheKey('IN', 'ml'));
});

function rssFeed(items) {
  const rows = items.map((item) => `
    <item>
      <title>${item.title}</title>
      <link>${item.link}</link>
      <pubDate>${item.date}</pubDate>
      <description><![CDATA[${item.description || ''}]]></description>
      ${item.source ? `<source url="https://example.com">${item.source}</source>` : ''}
    </item>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Test News</title>${rows}</channel></rss>`;
}

test('fetchNews parses feeds, falls back to the proxy on CORS-style failures and dedupes', async () => {
  const storyA = {
    title: 'Markets rally - Example News',
    link: 'https://example.com/story-a?utm_source=feed',
    date: 'Sat, 26 Dec 2026 09:00:00 GMT',
    description: '<p>Markets rose <img src="https://cdn.example.com/chart.jpg" alt="chart"></p>',
    source: 'Example News',
  };
  const storyB = {
    title: 'New metro line opens',
    link: 'https://example.com/story-b',
    date: 'Fri, 25 Dec 2026 09:00:00 GMT',
    description: '<p>Line opened today.</p>',
    source: 'City Daily',
  };
  const duplicate = {
    title: 'Markets rally',
    link: 'https://example.com/story-a',
    date: 'Sat, 26 Dec 2026 08:00:00 GMT',
    source: 'Example News',
  };

  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    const xml = String(url).includes('/topic/BUSINESS')
      ? rssFeed([storyB, duplicate])
      : rssFeed([storyA, duplicate]);
    return { ok: true, status: 200, text: async () => xml };
  };

  const result = await fetchNews({
    country: 'IN', language: 'en', topics: ['top', 'business'],
    proxy: '', fetchImpl: fakeFetch, timeoutMs: 200,
  });
  assert.equal(result.items.length, 2, 'duplicate stories are removed');
  assert.equal(result.items[0].link, 'https://example.com/story-a', 'newer story first');
  assert.equal(result.items[0].title, 'Markets rally');
  assert.equal(result.items[0].summary, 'Markets rose');
  assert.equal(result.items[0].image, 'https://cdn.example.com/chart.jpg');
  assert.equal(result.items[0].source, 'Example News');
  assert.equal(result.items[0].publishedAt, '2026-12-26T09:00:00.000Z');
  assert.equal(result.items[1].link, 'https://example.com/story-b');
  assert.equal(result.usedProxy, false);
  assert.equal(result.edition.country, 'IN');
  assert.equal(result.edition.language, 'en');
  assert.ok(calls.every((url) => url.startsWith('https://news.google.com/rss')), 'direct requests tried first');

  // Direct requests fail (simulating CORS) — the proxy fallback supplies the feed.
  const proxiedCalls = [];
  const proxyFetch = async (url) => {
    proxiedCalls.push(String(url));
    if (String(url).startsWith('https://news.google.com/')) throw new Error('Blocked by CORS');
    return { ok: true, status: 200, text: async () => rssFeed([storyB]) };
  };
  const proxied = await fetchNews({
    country: 'US', language: 'en', topics: ['top'],
    proxy: 'https://proxy.example/raw?url={url}', fetchImpl: proxyFetch, timeoutMs: 200,
  });
  assert.equal(proxied.usedProxy, true);
  assert.equal(proxied.items.length, 1);
  assert.equal(proxied.items[0].title, 'New metro line opens');
  assert.ok(proxiedCalls.some((url) => url.startsWith('https://proxy.example/raw?url=https%3A%2F%2Fnews.google.com')));

  // JSON-returning relays (RSS2JSON / JSON Feed) are parsed too.
  const jsonPayload = {
    status: 'ok',
    items: [
      {
        title: 'City opens new library - Daily Local',
        link: 'https://example.org/library?utm_medium=rss',
        pubDate: '2026-12-26 07:30:00',
        description: '<p>Residents welcomed the new branch.</p>',
        thumbnail: 'https://cdn.example.org/library.jpg',
      },
      {
        title: 'Plain text story',
        link: 'https://example.org/plain',
        pubDate: '2026-12-25 12:00:00',
        content_text: 'A short summary from a JSON Feed relay.',
      },
    ],
  };
  const jsonFetch = async (url) => {
    if (String(url).startsWith('https://news.google.com/')) throw new Error('Blocked by CORS');
    return { ok: true, status: 200, text: async () => JSON.stringify(jsonPayload) };
  };
  const jsonResult = await fetchNews({
    country: 'IN', language: 'en', topics: ['top'],
    proxy: 'https://relay.example/api?rss_url={url}', fetchImpl: jsonFetch, timeoutMs: 200,
  });
  assert.equal(jsonResult.usedProxy, true);
  assert.equal(jsonResult.items.length, 2);
  assert.equal(jsonResult.items[0].title, 'City opens new library');
  assert.equal(jsonResult.items[0].source, 'Daily Local');
  assert.equal(jsonResult.items[0].image, 'https://cdn.example.org/library.jpg');
  assert.equal(jsonResult.items[0].summary, 'Residents welcomed the new branch.');
  assert.equal(jsonResult.items[0].link, 'https://example.org/library', 'tracking params are removed');
  assert.equal(jsonResult.items[0].publishedAt, '2026-12-26T07:30:00.000Z');
  const plain = jsonResult.items.find((item) => item.link === 'https://example.org/plain');
  assert.equal(plain.summary, 'A short summary from a JSON Feed relay.', 'plain-text JSON Feed summaries are kept');
  assert.equal(plain.source, 'example.org');

  // Both paths fail — a clear error is thrown.
  const failingFetch = async () => ({ ok: false, status: 503, text: async () => '' });
  await assert.rejects(
    () => fetchNews({ country: 'IN', language: 'en', topics: ['top'], proxy: DEFAULT_NEWS_PROXY, fetchImpl: failingFetch, timeoutMs: 200 }),
    /Could not load news feeds/i
  );
  const busyFetch = async () => ({ ok: false, status: 429, text: async () => '' });
  await assert.rejects(
    () => fetchNews({ country: 'IN', language: 'en', topics: ['top'], proxy: DEFAULT_NEWS_PROXY, fetchImpl: busyFetch, timeoutMs: 200 }),
    /news relay is busy|Could not load news feeds/i
  );
});

test('custom RSS feed URLs are validated, cached separately and parsed for source switching', async () => {
  assert.equal(normalizeFeedUrl('  https://example.com/feed.xml  '), 'https://example.com/feed.xml');
  assert.equal(normalizeFeedUrl('http://example.com/rss'), 'http://example.com/rss');
  assert.equal(normalizeFeedUrl('ftp://example.com/feed.xml'), '');
  assert.equal(normalizeFeedUrl('javascript:alert(1)'), '');
  assert.equal(normalizeFeedUrl('file:///etc/passwd'), '');
  assert.equal(normalizeFeedUrl('not a feed'), '');
  assert.equal(normalizeFeedUrl(''), '');
  assert.equal(customFeedCacheKey('feed-1'), 'taskio:news-cache:custom:feed-1');
  assert.equal(newsCacheKey('IN', 'en', 'feed-1'), 'taskio:news-cache:custom:feed-1');

  let calls = 0;
  const direct = await fetchCustomNews({
    feed: { id: 'custom-1', name: 'My Daily', url: 'https://example.com/feed.xml' },
    fetchImpl: async (url) => {
      calls += 1;
      assert.equal(url, 'https://example.com/feed.xml');
      return {
        ok: true,
        status: 200,
        text: async () => rssFeed([{
          title: 'Custom feed story',
          link: 'https://example.com/story-1?utm_source=feed',
          date: 'Sun, 27 Dec 2026 09:00:00 GMT',
          description: '<p>Custom summary</p>',
          source: 'Example Source',
        }]),
      };
    },
  });
  assert.equal(calls, 1);
  assert.equal(direct.usedProxy, false);
  assert.equal(direct.source.name, 'My Daily');
  assert.equal(direct.source.url, 'https://example.com/feed.xml');
  assert.equal(direct.items.length, 1);
  assert.equal(direct.items[0].title, 'Custom feed story');
  assert.equal(direct.items[0].source, 'Example Source');
  assert.equal(direct.items[0].topic, 'top');

  const proxied = await fetchCustomNews({
    feed: { id: 'custom-2', url: 'https://blocked.example/rss' },
    proxy: 'https://proxy.example/raw?url={url}',
    fetchImpl: async (url) => {
      if (String(url).startsWith('https://blocked.example/')) throw new Error('Blocked by CORS');
      return {
        ok: true,
        status: 200,
        text: async () => rssFeed([{
          title: 'Relayed story',
          link: 'https://blocked.example/story',
          date: 'Sun, 27 Dec 2026 10:00:00 GMT',
          description: '<p>Relayed</p>',
        }]),
      };
    },
  });
  assert.equal(proxied.usedProxy, true);
  assert.equal(proxied.source.name, 'blocked.example', 'unnamed feeds fall back to the hostname');
  assert.equal(proxied.items[0].title, 'Relayed story');

  let fetched = false;
  await assert.rejects(
    () => fetchCustomNews({ feed: { url: 'javascript:alert(1)' }, fetchImpl: async () => { fetched = true; } }),
    /valid http\(s\) RSS feed URL/i
  );
  assert.equal(fetched, false, 'unsafe feed URLs are rejected before any request');

  saveNewsCache('custom', 'rss', { fetchedAt: '2026-12-27T10:00:00.000Z', items: direct.items }, 'custom-1');
  const cached = loadNewsCache('custom', 'rss', 'custom-1');
  assert.equal(cached.items.length, 1);
  assert.equal(cached.stale, true);
  assert.equal(loadNewsCache('ZZ', 'xx'), null, 'custom feed cache does not collide with the edition cache');
  memoryStorage.removeItem(customFeedCacheKey('custom-1'));
});

test('newspaper reader extracts only the article heading and body blocks', () => {
  const html = `<!doctype html><html><head>
    <title>City opens new library - Daily Local</title>
    <script>window.ads = 'do not include';</script>
    <style>.ad { display: block; }</style>
  </head><body>
    <header class="site-header"><nav>Home World Sports Subscribe</nav></header>
    <aside class="sidebar"><h3>Trending</h3><a href="/x">Another story</a></aside>
    <main>
      <article class="story-body">
        <h1>City opens new library</h1>
        <p>Residents welcomed the new public library on Saturday, with more than two hundred people attending the opening ceremony in the city centre.</p>
        <h2>Longer opening hours</h2>
        <p>The library will stay open until late in the evening on weekdays and will offer free internet access, study rooms and a dedicated children&#39;s reading area.</p>
        <p>Officials said the branch was built with local funding and will host weekly author talks, literacy classes and community meetings throughout the year.</p>
      </article>
    </main>
    <div class="advertisement">Advertisement: buy now</div>
    <footer class="site-footer">Copyright Daily Local — all rights reserved</footer>
  </body></html>`;
  const article = extractArticleFromHtml(html, { url: 'https://example.org/story' });
  assert.ok(article, 'article should be extracted');
  assert.equal(article.title, 'City opens new library');
  assert.match(article.blocks[0].text, /Residents welcomed the new public library/);
  assert.ok(article.blocks.some((block) => block.type === 'h' && /Longer opening hours/.test(block.text)));
  const text = article.blocks.map((block) => block.text).join(' ');
  assert.ok(!/Subscribe|Advertisement|Copyright|Trending/.test(text), 'site chrome must be removed');
  assert.ok(article.textLength >= 180);
});

test('newspaper reader parses Jina-style markdown into clean blocks', () => {
  const markdown = `Title: Quiet streets after the storm

URL Source: https://example.org/storm

Markdown Content:
The storm passed before dawn and left the coastal road covered in branches and debris, forcing commuters to find longer routes into the city.

## Repairs begin

Crews started clearing the main road at first light, while engineers checked bridges and power lines for hidden damage along the coast.

- Ferry service remains suspended
- Schools open two hours late

[Read more](https://example.org/more)
`;
  const article = parseReaderMarkdown(markdown);
  assert.ok(article);
  assert.equal(article.title, 'Quiet streets after the storm');
  assert.match(article.blocks[0].text, /The storm passed before dawn/);
  assert.ok(article.blocks.some((block) => block.type === 'h' && block.text === 'Repairs begin'));
  assert.ok(article.blocks.some((block) => block.type === 'li' && /Ferry service/.test(block.text)));
  assert.ok(!article.blocks.some((block) => /Read more/.test(block.text)));
});

/* ========================================================================== */
/* Translation core                                                           */
/* ========================================================================== */

test('translation helpers validate input and explain when no provider is configured', async () => {
  assert.ok(TRANSLATE_LANGUAGES.some((lang) => lang.code === 'ml' && lang.label === 'Malayalam'));
  assert.ok(TRANSLATE_LANGUAGES.some((lang) => lang.code === 'hi' && lang.label === 'Hindi'));
  assert.equal(languageLabel('ml'), 'Malayalam');
  assert.equal(languageLabel('xx'), 'xx');

  delete globalThis.Translator;
  delete globalThis.translation;
  assert.equal(hasBrowserTranslator(), false);

  await assert.rejects(() => translateText('   ', { target: 'hi' }), /no text/i);
  await assert.rejects(() => translateText('Hello', {}), /Choose a target/i);
  await assert.rejects(() => translateText('a'.repeat(12001), { target: 'hi' }), /12,000 characters/i);
  await assert.rejects(
    () => translateText('Hello', { target: 'hi' }),
    /Translation is optional and needs a provider/i
  );
});

test('translation uses a configured LibreTranslate-compatible endpoint only when asked', async () => {
  delete globalThis.Translator;
  delete globalThis.translation;
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ translatedText: 'नमस्ते' }) };
  };
  try {
    const result = await translateText('Hello', {
      source: 'en', target: 'hi', endpoint: 'https://translate.example.com/', apiKey: 'secret-key',
    });
    assert.equal(result.provider, 'endpoint');
    assert.equal(result.text, 'नमस्ते');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://translate.example.com/translate');
    assert.equal(calls[0].options.method, 'POST');
    const body = JSON.parse(calls[0].options.body);
    assert.equal(body.q, 'Hello');
    assert.equal(body.source, 'en');
    assert.equal(body.target, 'hi');
    assert.equal(body.format, 'text');
    assert.equal(body.api_key, 'secret-key');

    globalThis.fetch = async () => ({ ok: false, status: 429, json: async () => ({ error: 'Too many requests' }) });
    await assert.rejects(
      () => translateText('Hello', { target: 'hi', endpoint: 'https://translate.example.com' }),
      /Translation service error: Too many requests/
    );

    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ unexpected: true }) });
    await assert.rejects(
      () => translateText('Hello', { target: 'hi', endpoint: 'https://translate.example.com' }),
      /unexpected response/i
    );

    let fetched = false;
    globalThis.fetch = async () => { fetched = true; return { ok: true, json: async () => ({ translatedText: 'x' }) }; };
    await assert.rejects(
      () => translateText('Hello', { target: 'hi', endpoint: 'ftp://translate.example.com' }),
      /must use http or https/i
    );
    assert.equal(fetched, false, 'invalid endpoints are rejected before any network call');

    await assert.rejects(
      () => translateText('Hello', { target: 'hi', endpoint: 'not a url' }),
      /not a valid URL/i
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Google Translate opens a language-aware link and translates through the public endpoint', async () => {
  const link = googleTranslateUrl('Hello world & friends', { source: 'en', target: 'ml' });
  const parsed = new URL(link);
  assert.equal(parsed.origin + parsed.pathname, 'https://translate.google.com/');
  assert.equal(parsed.searchParams.get('sl'), 'en');
  assert.equal(parsed.searchParams.get('tl'), 'ml');
  assert.equal(parsed.searchParams.get('text'), 'Hello world & friends');
  assert.equal(parsed.searchParams.get('op'), 'translate');
  assert.equal(new URL(googleTranslateUrl('', { target: 'hi' })).searchParams.get('sl'), 'auto');
  const longLink = new URL(googleTranslateUrl('a'.repeat(GOOGLE_TRANSLATE_TEXT_LIMIT + 250), { target: 'hi' }));
  assert.equal(longLink.searchParams.get('text').length, GOOGLE_TRANSLATE_TEXT_LIMIT);

  delete globalThis.Translator;
  delete globalThis.translation;
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => [[['नमस्ते', 'Hello', null, null, 10]], null, 'en'] };
  };
  try {
    const result = await translateText('Hello', { target: 'hi', provider: 'google' });
    assert.equal(result.provider, 'google');
    assert.equal(result.text, 'नमस्ते');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.startsWith(`${GOOGLE_TRANSLATE_API}?`));
    const request = new URL(calls[0].url);
    assert.equal(request.searchParams.get('client'), 'gtx');
    assert.equal(request.searchParams.get('sl'), 'auto');
    assert.equal(request.searchParams.get('tl'), 'hi');
    assert.equal(request.searchParams.get('q'), 'Hello');

    globalThis.fetch = async () => ({
      ok: false, status: 429, json: async () => ({ error: { message: 'Too many requests' } }),
    });
    await assert.rejects(
      () => translateText('Hello', { target: 'hi', provider: 'google' }),
      /Google Translate could not translate the text \(Too many requests\)/i
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('browser Translator API is preferred when available and reports readiness errors', async () => {
  delete globalThis.translation;
  const originalFetch = globalThis.fetch;
  let createdPair = null;
  let destroyed = false;
  let fetchCalled = false;
  globalThis.fetch = async () => { fetchCalled = true; return { ok: false, status: 500, json: async () => ({}) }; };
  globalThis.Translator = {
    availability: async () => 'available',
    create: async (pair) => {
      createdPair = pair;
      return {
        translate: async (text) => `translated:${text}`,
        destroy: () => { destroyed = true; },
      };
    },
  };
  try {
    assert.equal(hasBrowserTranslator(), true);
    const result = await translateText('Hello', { source: 'en', target: 'ml', endpoint: 'https://translate.example.com' });
    assert.equal(result.provider, 'browser');
    assert.equal(result.text, 'translated:Hello');
    assert.deepEqual(createdPair, { sourceLanguage: 'en', targetLanguage: 'ml' });
    assert.equal(destroyed, true);
    assert.equal(fetchCalled, false, 'the browser API is used without calling the remote endpoint');

    globalThis.Translator = {
      availability: async () => 'unavailable',
      create: async () => { throw new Error('should not create'); },
    };
    await assert.rejects(
      () => translateText('Hello', { target: 'hi' }),
      /cannot translate that language pair/i
    );
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.Translator;
  }
});

test('translated plain text becomes escaped paragraph HTML', () => {
  const html = textToNoteHtml('Hello <world>\nsecond line\n\nSecond & paragraph', (value) => String(value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  assert.equal(html, '<p>Hello &lt;world&gt;<br>second line</p><p>Second &amp; paragraph</p>');
  assert.equal(textToNoteHtml(''), '<p></p>');
});

/* ========================================================================== */
/* Cloud sync core (pure logic + local storage helpers)                       */
/* ========================================================================== */

const snapshot = (data, deleted = {}) => ({
  format: 'taskio-cloud-sync',
  version: 1,
  updatedAt: '2026-12-26T10:00:00.000Z',
  deviceId: 'dev-test',
  data,
  deleted,
});

test('sync snapshot validation and tombstone cleanup', () => {
  assert.equal(sync.isSyncSnapshot(snapshot({})), true);
  assert.equal(sync.isSyncSnapshot({ format: 'other', version: 1, data: {} }), false);
  assert.equal(sync.isSyncSnapshot({ format: 'taskio-cloud-sync', version: 2, data: {} }), false);
  assert.equal(sync.isSyncSnapshot(null), false);

  const cleaned = sync.cleanDeleted({
    notes: { bad: 'not-a-date', good: '2026-12-26T00:00:00.000Z' },
    junk: 'nope',
  });
  assert.deepEqual(cleaned, { notes: { good: '2026-12-26T00:00:00.000Z' } });
  assert.deepEqual(sync.cleanDeleted(null), {});
});

test('mergeSnapshots chooses the newest record and applies tombstones', () => {
  const local = snapshot({
    notes: [
      { id: 'n1', title: 'Local newer', updatedAt: '2026-12-26T10:00:00.000Z' },
      { id: 'n2', title: 'Deleted locally', updatedAt: '2026-12-26T09:00:00.000Z' },
      { id: 'n3', title: 'Local only', updatedAt: '2026-12-26T08:00:00.000Z' },
    ],
  }, { notes: { n2: '2026-12-26T11:00:00.000Z' } });
  const remote = snapshot({
    notes: [
      { id: 'n1', title: 'Remote older', updatedAt: '2026-12-26T09:00:00.000Z' },
      { id: 'n2', title: 'Deleted locally', updatedAt: '2026-12-26T09:00:00.000Z' },
      { id: 'n4', title: 'Remote only', updatedAt: '2026-12-26T07:00:00.000Z' },
    ],
    settings: [
      { key: 'currency', value: 'INR', updatedAt: '2026-12-26T10:00:00.000Z' },
    ],
  });

  const { snapshot: merged, stats } = sync.mergeSnapshots(local, remote, { strategy: 'newest' });
  assert.equal(merged.format, 'taskio-cloud-sync');
  const ids = merged.data.notes.map((row) => row.id).sort();
  assert.deepEqual(ids, ['n1', 'n3', 'n4'], 'tombstoned n2 removed; local n1 wins the conflict');
  assert.equal(merged.data.notes.find((row) => row.id === 'n1').title, 'Local newer');
  assert.equal(merged.data.settings[0].key, 'currency');
  assert.equal(merged.data.settings[0].value, 'INR');
  assert.equal(stats.conflicts, 1);
  assert.equal(stats.removed, 1);
  assert.equal(merged.deleted.notes.n2, '2026-12-26T11:00:00.000Z');

  // Re-creating a record after its tombstone should survive and clear the tombstone.
  const recreated = sync.mergeSnapshots(
    snapshot({ notes: [] }, { notes: { old: '2026-12-24T00:00:00.000Z' } }),
    snapshot({ notes: [{ id: 'old', title: 'Back again', updatedAt: '2026-12-26T09:00:00.000Z' }] }),
    { strategy: 'newest' }
  );
  assert.equal(recreated.snapshot.data.notes.length, 1);
  assert.equal(Object.keys(recreated.snapshot.deleted.notes || {}).length, 0);
});

test('mergeSnapshots keeps both versions as conflict copies without duplicate ids', () => {
  const local = snapshot({
    notes: [{ id: 'n1', title: 'Local wording', body: 'local', updatedAt: '2026-12-26T10:00:00.000Z' }],
  });
  const remote = snapshot({
    notes: [{ id: 'n1', title: 'Remote wording', body: 'remote', updatedAt: '2026-12-26T09:00:00.000Z' }],
  });

  const { snapshot: merged, stats } = sync.mergeSnapshots(local, remote, { strategy: 'keep-both' });
  assert.equal(merged.data.notes.length, 2);
  const ids = merged.data.notes.map((row) => row.id);
  assert.equal(new Set(ids).size, 2, 'conflict copies must have unique ids');
  assert.equal(stats.conflicts, 1);
  assert.equal(stats.keptBoth, 1);

  const original = merged.data.notes.find((row) => row.id === 'n1');
  const copy = merged.data.notes.find((row) => row.id !== 'n1');
  assert.equal(original.title, 'Local wording');
  assert.match(copy.id, /^n1-conflict-[a-z0-9]+$/);
  assert.match(copy.title, /Remote wording \(conflict copy /);
  assert.equal(copy.body, 'remote');

  // Identical snapshots merge with no conflicts and no duplicates.
  const same = sync.mergeSnapshots(remote, remote, { strategy: 'keep-both' });
  assert.equal(same.stats.conflicts, 0);
  assert.equal(same.stats.keptBoth, 0);
  assert.equal(same.snapshot.data.notes.length, 1);

  // Malformed inputs degrade to an empty snapshot rather than throwing.
  const empty = sync.mergeSnapshots(null, null);
  assert.equal(empty.snapshot.format, 'taskio-cloud-sync');
  assert.ok(Array.isArray(empty.snapshot.data.notes));
});

test('sync settings allow-list keeps secrets, tokens and device preferences out of snapshots', () => {
  assert.ok(sync.SYNC_SETTING_KEYS.includes('newsCountry'));
  assert.ok(sync.SYNC_SETTING_KEYS.includes('currency'));
  for (const forbidden of ['translateEndpoint', 'translateApiKey', 'syncConfigs', 'syncProvider', 'syncMode', 'syncAuto', 'syncTombstones', 'syncDeviceId', 'theme', 'sidebarCollapsed']) {
    assert.ok(!sync.SYNC_SETTING_KEYS.includes(forbidden), `${forbidden} must never sync`);
  }
  for (const collection of ['actions', 'expenses', 'notes', 'events', 'vault', 'files', 'prints']) {
    assert.ok(sync.SYNC_COLLECTIONS.includes(collection), `${collection} should sync`);
  }
  assert.ok(!sync.SYNC_COLLECTIONS.includes('activity'));
  assert.ok(!sync.SYNC_COLLECTIONS.includes('syncQueue'));

  const rows = sync.portableSettingsRows({
    currency: 'INR',
    newsCountry: 'IN',
    theme: 'dark',
    translateEndpoint: 'https://translate.example.com',
    translateApiKey: 'secret',
    syncConfigs: { 'google-drive': { clientId: 'x' } },
    _updated: { currency: '2026-12-26T09:00:00.000Z' },
  });
  assert.deepEqual(rows.map((row) => row.key).sort(), ['currency', 'newsCountry']);
  assert.ok(!JSON.stringify(rows).includes('translate.example.com'));
  const currency = rows.find((row) => row.key === 'currency');
  assert.equal(currency.value, 'INR');
  assert.equal(currency.updatedAt, '2026-12-26T09:00:00.000Z');
  assert.ok(!JSON.stringify(rows).includes('secret'));
  assert.ok(!JSON.stringify(rows).includes('google-drive'));
});

test('pending-change tracking and provider token/secret storage stay local', () => {
  sync.clearPending();
  assert.deepEqual(sync.getPendingState(), { dirty: false, since: null, count: 0 });

  sync.markLocalChange({ count: 2 });
  let pending = sync.getPendingState();
  assert.equal(pending.dirty, true);
  assert.equal(pending.count, 2);
  assert.ok(pending.since);
  sync.markLocalChange();
  assert.equal(sync.getPendingState().count, 3);
  sync.clearPending();
  assert.equal(sync.getPendingState().dirty, false);
  assert.equal(sync.getPendingState().count, 0);

  // Provider credentials/tokens live only in localStorage helpers.
  memoryStorage.clear();
  sync.saveStoredToken('google-drive', { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: null });
  assert.equal(sync.isProviderConnected('google-drive'), true);
  assert.equal(sync.isProviderConnected('dropbox'), false);
  assert.ok(memoryStorage.getItem('taskio:sync-token:google-drive').includes('refresh-1'));
  assert.equal(memoryStorage.getItem('taskio:sync-secret:google-drive'), null);

  sync.saveStoredClientSecret('google-drive', 'top-secret');
  assert.equal(sync.getStoredClientSecret('google-drive'), 'top-secret');
  assert.equal(memoryStorage.getItem('taskio:sync-secret:google-drive'), 'top-secret');
  sync.saveStoredClientSecret('google-drive', '');
  assert.equal(sync.getStoredClientSecret('google-drive'), '');

  sync.clearStoredToken('google-drive');
  assert.equal(sync.isProviderConnected('google-drive'), false);
  assert.equal(memoryStorage.getItem('taskio:sync-token:google-drive'), null);
  memoryStorage.clear();
});

test('OAuth helpers build PKCE authorization URLs for all three providers', async () => {
  const pair = await sync.createPkcePair();
  assert.ok(pair.verifier.length >= 43, 'PKCE verifier should be long enough');
  assert.match(pair.challenge, /^[A-Za-z0-9_-]+$/, 'challenge should be base64url');
  assert.equal(pair.verifier.includes('='), false);

  const google = new URL(sync.buildAuthUrl('google-drive', {
    clientId: 'client-1', redirectUri: 'https://app.example/app/', codeChallenge: pair.challenge, state: 'state-1',
  }));
  assert.equal(google.origin + google.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(google.searchParams.get('response_type'), 'code');
  assert.equal(google.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(google.searchParams.get('code_challenge'), pair.challenge);
  assert.equal(google.searchParams.get('client_id'), 'client-1');
  assert.equal(google.searchParams.get('redirect_uri'), 'https://app.example/app/');
  assert.equal(google.searchParams.get('state'), 'state-1');
  assert.ok(google.searchParams.get('scope').includes('drive.appdata'));
  assert.equal(google.searchParams.get('access_type'), 'offline');

  const onedrive = new URL(sync.buildAuthUrl('onedrive', {
    clientId: 'client-2', redirectUri: 'https://app.example/app/', codeChallenge: pair.challenge, state: 's2',
  }));
  assert.ok(onedrive.hostname.includes('microsoftonline.com'));
  assert.ok(onedrive.searchParams.get('scope').includes('Files.ReadWrite.AppFolder'));

  const dropbox = new URL(sync.buildAuthUrl('dropbox', {
    clientId: 'client-3', redirectUri: 'https://app.example/app/', codeChallenge: pair.challenge, state: 's3',
  }));
  assert.ok(dropbox.hostname.includes('dropbox.com'));
  assert.equal(dropbox.searchParams.get('token_access_type'), 'offline');
  assert.equal(dropbox.searchParams.get('scope'), 'files.content.read files.content.write');

  assert.throws(() => sync.buildAuthUrl('unknown', { clientId: 'x', redirectUri: 'https://a/', codeChallenge: 'c', state: 's' }), /Unknown sync provider/i);
  assert.throws(() => sync.buildAuthUrl('google-drive', { clientId: '', redirectUri: 'https://a/', codeChallenge: 'c', state: 's' }), /client ID/i);
  assert.throws(() => sync.buildAuthUrl('google-drive', { clientId: 'x', redirectUri: '', codeChallenge: 'c', state: 's' }), /redirect URI/i);
});

test('default redirect URI follows the web app URL and uses a stable HTTPS callback on desktop', () => {
  const previousDesktop = window.taskioDesktop;
  try {
    delete window.taskioDesktop;
    assert.equal(sync.defaultRedirectUri(), 'http://localhost:8080/app/');
    window.taskioDesktop = { isDesktop: true };
    assert.equal(sync.defaultRedirectUri(), sync.DESKTOP_REDIRECT_URI);
    assert.equal(sync.DESKTOP_REDIRECT_URI, 'https://shankhalam.github.io/taskio/app/');
  } finally {
    if (previousDesktop === undefined) delete window.taskioDesktop;
    else window.taskioDesktop = previousDesktop;
  }
});

test('desktop OAuth completes in-app and hands the callback to the PKCE token exchange', async () => {
  const originalFetch = globalThis.fetch;
  const originalSaveSettings = store.saveSettings;
  const originalSettings = store.settings;
  const previousDesktop = window.taskioDesktop;
  const prevSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const session = createMemoryStorage();
  let seen = null;
  const tokenCalls = [];

  Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true });
  store.saveSettings = async (patch) => {
    store.settings = { ...store.settings, ...patch };
    return store.settings;
  };
  globalThis.fetch = async (url, options) => {
    tokenCalls.push({ url: String(url), options });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'dropbox-access',
        refresh_token: 'dropbox-refresh',
        expires_in: 3600,
        token_type: 'bearer',
      }),
    };
  };
  try {
    memoryStorage.clear();
    window.taskioDesktop = {
      isDesktop: true,
      oauth: {
        start: async (request) => {
          seen = request;
          const auth = new URL(request.authUrl);
          assert.equal(auth.hostname, 'www.dropbox.com');
          assert.equal(auth.searchParams.get('redirect_uri'), sync.DESKTOP_REDIRECT_URI);
          assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
          assert.equal(auth.searchParams.get('token_access_type'), 'offline');
          assert.equal(request.redirectUri, sync.DESKTOP_REDIRECT_URI);
          return {
            code: 'dropbox-auth-code',
            state: auth.searchParams.get('state'),
            error: '',
            errorDescription: '',
          };
        },
      },
    };

    const result = await sync.beginOAuth('dropbox', {
      clientId: 'dropbox-app-key',
      clientSecret: '',
    });
    assert.equal(result.ok, true);
    assert.equal(result.connected, true);
    assert.equal(result.providerId, 'dropbox');
    assert.ok(seen, 'desktop bridge should receive the authorization URL');
    assert.equal(store.setting('syncProvider'), 'dropbox');
    assert.equal(store.setting('syncMode'), 'online');
    assert.equal(sync.getStoredToken('dropbox')?.accessToken, 'dropbox-access');
    assert.equal(sync.getStoredToken('dropbox')?.refreshToken, 'dropbox-refresh');
    assert.equal(session.getItem('taskio:sync-oauth-flow'), null);
    assert.equal(tokenCalls.length, 1);
    assert.equal(tokenCalls[0].url, sync.SYNC_PROVIDERS.dropbox.tokenUrl);
    const form = new URLSearchParams(tokenCalls[0].options.body);
    assert.equal(form.get('grant_type'), 'authorization_code');
    assert.equal(form.get('code'), 'dropbox-auth-code');
    assert.equal(form.get('client_id'), 'dropbox-app-key');
    assert.equal(form.get('redirect_uri'), sync.DESKTOP_REDIRECT_URI);
    assert.ok(form.get('code_verifier'), 'PKCE verifier must be sent to the token endpoint');
    assert.equal(form.get('client_secret'), null);
  } finally {
    globalThis.fetch = originalFetch;
    store.saveSettings = originalSaveSettings;
    store.settings = originalSettings;
    memoryStorage.clear();
    if (prevSession) Object.defineProperty(globalThis, 'sessionStorage', prevSession);
    else delete globalThis.sessionStorage;
    if (previousDesktop === undefined) delete window.taskioDesktop;
    else window.taskioDesktop = previousDesktop;
  }
});

test('OAuth callback errors, state mismatches and cancellations fail clearly', async () => {
  const originalFetch = globalThis.fetch;
  const originalSaveSettings = store.saveSettings;
  const originalSettings = store.settings;
  const prevSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const session = createMemoryStorage();
  let fetchCount = 0;
  const seedFlow = () => {
    session.setItem('taskio:sync-oauth-flow', JSON.stringify({
      providerId: 'dropbox',
      clientId: 'client-1',
      redirectUri: 'https://shankhalam.github.io/taskio/app/',
      verifier: 'v'.repeat(64),
      state: 'expected-state',
      startedAt: Date.now(),
    }));
  };

  Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true });
  store.saveSettings = async (patch) => {
    store.settings = { ...store.settings, ...patch };
    return store.settings;
  };
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error('unexpected token request');
  };
  try {
    memoryStorage.clear();

    assert.equal((await sync.completeOAuthCallback({ code: 'c', state: 'expected-state' })).ok, false, 'missing pending flow should fail');
    assert.match((await sync.completeOAuthCallback({ code: 'c', state: 'expected-state' })).message, /No pending sign-in/i);

    seedFlow();
    const denied = await sync.completeOAuthCallback({ error: 'access_denied', errorDescription: 'User denied access' });
    assert.equal(denied.ok, false);
    assert.equal(denied.providerId, 'dropbox');
    assert.match(denied.message, /User denied access/);
    assert.equal(session.getItem('taskio:sync-oauth-flow'), null, 'failed flow should be cleared');
    assert.equal(sync.consumeOAuthError(), 'User denied access');

    seedFlow();
    const mismatch = await sync.completeOAuthCallback({ code: 'c', state: 'wrong-state' });
    assert.equal(mismatch.ok, false);
    assert.match(mismatch.message, /did not match/i);
    assert.equal(session.getItem('taskio:sync-oauth-flow'), null, 'state mismatch should be cleared');
    assert.equal(fetchCount, 0, 'invalid callbacks must not reach the token endpoint');

    // Desktop cancellation returns a clear canceled result without throwing.
    memoryStorage.clear();
    const previousDesktop = window.taskioDesktop;
    window.taskioDesktop = { isDesktop: true, oauth: { start: async () => ({ canceled: true }) } };
    try {
      const canceled = await sync.beginOAuth('dropbox', { clientId: 'client-1' });
      assert.equal(canceled.ok, false);
      assert.equal(canceled.canceled, true);
      assert.equal(session.getItem('taskio:sync-oauth-flow'), null);
    } finally {
      if (previousDesktop === undefined) delete window.taskioDesktop;
      else window.taskioDesktop = previousDesktop;
    }
  } finally {
    globalThis.fetch = originalFetch;
    store.saveSettings = originalSaveSettings;
    store.settings = originalSettings;
    memoryStorage.clear();
    if (prevSession) Object.defineProperty(globalThis, 'sessionStorage', prevSession);
    else delete globalThis.sessionStorage;
  }
});

test('default sync state is offline with no provider connected', () => {
  const state = sync.getSyncState();
  assert.equal(state.mode, 'offline');
  assert.equal(state.providerId, '');
  assert.equal(state.connected, false);
  assert.equal(state.pending, false);
  assert.equal(state.folder, 'Taskio');
  assert.equal(state.localFallback, false);
  // Offline mode is the default in store settings too.
  assert.equal(store.setting('syncMode'), 'offline');
  assert.equal(store.setting('syncAuto'), true);
  assert.equal(store.setting('syncConflict'), 'newest');
});

test('sync providers each create a dedicated Taskio folder and online mode falls back when offline', () => {
  assert.equal(sync.SYNC_FOLDER_NAME, 'Taskio');
  assert.equal(sync.SYNC_FILE_NAME, 'taskio-sync.json');
  for (const provider of Object.values(sync.SYNC_PROVIDERS)) {
    assert.match(provider.dataFolder, /Taskio/, `${provider.id} should document the dedicated Taskio folder`);
    assert.equal(provider.requiresSecret, false, 'no OAuth client secrets are bundled or required for PKCE providers');
  }
  assert.equal(sync.SYNC_PROVIDERS['google-drive'].secretOptional, true, 'Google web OAuth clients can supply a client secret');
  assert.equal(sync.SYNC_PROVIDERS.onedrive.secretOptional, false);
  assert.equal(sync.SYNC_PROVIDERS.dropbox.secretOptional, false);
  assert.equal(sync.SYNC_PROVIDERS.folder.kind, 'folder');
  assert.equal(sync.isFolderProvider('folder'), true);
  assert.equal(sync.isFolderProvider('dropbox'), false);

  const originalSettings = store.settings;
  const navDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false, language: 'en' }, configurable: true });
    store.settings = { ...store.settings, syncMode: 'online', syncProvider: '' };
    const fallbackState = sync.getSyncState();
    assert.equal(fallbackState.mode, 'online');
    assert.equal(fallbackState.online, false);
    assert.equal(fallbackState.folder, 'Taskio');
    assert.equal(fallbackState.localFallback, true, 'Online Mode uses local fallback while offline');
  } finally {
    store.settings = originalSettings;
    if (navDescriptor) Object.defineProperty(globalThis, 'navigator', navDescriptor);
    else delete globalThis.navigator;
  }
});

test('Dropbox token refresh runs before expiry and preserves or rotates refresh tokens', async () => {
  const originalFetch = globalThis.fetch;
  const originalSettings = store.settings;
  const calls = [];
  try {
    memoryStorage.clear();
    store.settings = {
      ...store.settings,
      syncConfigs: { ...(store.settings.syncConfigs || {}), dropbox: { clientId: 'app-key', redirectUri: sync.DESKTOP_REDIRECT_URI } },
    };
    sync.saveStoredToken('dropbox', {
      accessToken: 'old-token',
      refreshToken: 'refresh-old',
      expiresAt: Date.now() + 60_000, // inside the 5-minute proactive refresh window
      connectedAt: '2026-01-01T00:00:00.000Z',
    });
    globalThis.fetch = async (url, options) => {
      calls.push({ url: String(url), options });
      return { ok: true, status: 200, json: async () => ({ access_token: 'new-token', expires_in: 14400, token_type: 'bearer' }) };
    };
    const token = await sync.ensureAccessToken('dropbox');
    assert.equal(token, 'new-token');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, sync.SYNC_PROVIDERS.dropbox.tokenUrl);
    const form = new URLSearchParams(calls[0].options.body);
    assert.equal(form.get('grant_type'), 'refresh_token');
    assert.equal(form.get('refresh_token'), 'refresh-old');
    assert.equal(form.get('client_id'), 'app-key');
    assert.equal(form.get('client_secret'), null);
    const stored = sync.getStoredToken('dropbox');
    assert.equal(stored.accessToken, 'new-token');
    assert.equal(stored.refreshToken, 'refresh-old', 'missing rotated refresh token keeps the existing one');
    assert.equal(stored.connectedAt, '2026-01-01T00:00:00.000Z');
    assert.ok(stored.expiresAt > Date.now() + 3 * 3600_000);

    // A rotated refresh token returned by the provider replaces the old one.
    sync.saveStoredToken('dropbox', { accessToken: 'old-token', refreshToken: 'refresh-old', expiresAt: Date.now() - 1000 });
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ access_token: 'rotated-access', refresh_token: 'refresh-new', expires_in: 14400 }),
    });
    assert.equal(await sync.refreshAccessToken('dropbox'), 'rotated-access');
    assert.equal(sync.getStoredToken('dropbox').refreshToken, 'refresh-new');
  } finally {
    globalThis.fetch = originalFetch;
    store.settings = originalSettings;
    memoryStorage.clear();
  }
});

test('token refresh failures give a clear Reconnect action for revoked sessions', async () => {
  const originalFetch = globalThis.fetch;
  const originalSettings = store.settings;
  try {
    memoryStorage.clear();
    store.settings = {
      ...store.settings,
      syncConfigs: { ...(store.settings.syncConfigs || {}), dropbox: { clientId: 'app-key' } },
    };
    sync.saveStoredToken('dropbox', { accessToken: 'old-token', refreshToken: 'revoked-refresh', expiresAt: Date.now() - 1000 });
    globalThis.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'invalid_grant', error_description: 'refresh token is invalid or revoked' }),
    });
    await assert.rejects(() => sync.ensureAccessToken('dropbox'), (error) => {
      assert.equal(error.code, 'invalid_grant');
      assert.equal(error.status, 400);
      assert.equal(error.needsReconnect, true);
      assert.match(error.message, /Dropbox could not refresh the saved session/i);
      assert.match(error.message, /Click Reconnect Dropbox/i);
      assert.match(error.message, /invalid or revoked/i);
      return true;
    });

    sync.clearStoredToken('dropbox');
    sync.saveStoredToken('dropbox', { accessToken: '', refreshToken: '', expiresAt: null });
    await assert.rejects(() => sync.ensureAccessToken('dropbox'), /Your Dropbox session has expired.*Reconnect Dropbox/i);
  } finally {
    globalThis.fetch = originalFetch;
    store.settings = originalSettings;
    memoryStorage.clear();
  }
});

test('syncNow forces a refresh and retries once when Dropbox rejects an access token with 401', async () => {
  const originalFetch = globalThis.fetch;
  const originalSaveSettings = store.saveSettings;
  const originalSettings = store.settings;
  const originalCache = store.cache;
  const originalReload = store.reload;
  const originalGetAll = db.getAll;
  const originalPutMany = db.putMany;
  const originalRemoveMany = db.removeMany;
  const calls = [];
  let uploaded = null;
  try {
    memoryStorage.clear();
    sync.clearPending();
    sync.stopSyncForTests();
    store.settings = {
      ...store.settings,
      syncMode: 'online',
      syncProvider: 'dropbox',
      syncAuto: false,
      syncConflict: 'newest',
      syncTombstones: {},
      syncLastError: '',
      syncDeviceId: 'device-test',
      syncConfigs: { dropbox: { clientId: 'app-key' } },
    };
    store.cache = {};
    store.saveSettings = async (patch) => { store.settings = { ...store.settings, ...patch }; return store.settings; };
    store.reload = async () => {};
    db.getAll = async () => [];
    db.putMany = async () => {};
    db.removeMany = async () => {};
    sync.saveStoredToken('dropbox', {
      accessToken: 'stale-access',
      refreshToken: 'refresh-keep',
      expiresAt: Date.now() + 3600_000, // looks valid, so only the 401 retry refreshes it
      connectedAt: '2026-01-01T00:00:00.000Z',
    });
    globalThis.fetch = async (url, options = {}) => {
      const target = String(url);
      calls.push({ target, options });
      if (target === sync.SYNC_PROVIDERS.dropbox.tokenUrl) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'fresh-access', expires_in: 14400, token_type: 'bearer' }) };
      }
      if (target.includes('/2/files/download')) {
        if (options.headers?.Authorization === 'Bearer stale-access') {
          return {
            ok: false,
            status: 401,
            text: async () => JSON.stringify({ error_summary: 'expired_access_token/', error: { '.tag': 'expired_access_token' } }),
          };
        }
        assert.equal(options.headers?.Authorization, 'Bearer fresh-access');
        return {
          ok: false,
          status: 409,
          json: async () => ({ error_summary: 'path/not_found/', error: { '.tag': 'path', path: { '.tag': 'not_found' } } }),
        };
      }
      if (target.includes('/2/files/create_folder_v2')) {
        return { ok: false, status: 409, json: async () => ({ error_summary: 'path/conflict/folder/' }) };
      }
      if (target.includes('/2/files/upload')) {
        uploaded = options.body;
        return { ok: true, status: 200, json: async () => ({ name: 'taskio-sync.json' }) };
      }
      throw new Error(`unexpected sync request: ${target}`);
    };

    const report = await sync.syncNow();
    assert.equal(report.pushed, true);
    const downloadCalls = calls.filter((call) => call.target.includes('/2/files/download'));
    assert.equal(downloadCalls.filter((call) => call.options.headers?.Authorization === 'Bearer stale-access').length, 1);
    assert.equal(downloadCalls.filter((call) => call.options.headers?.Authorization === 'Bearer fresh-access').length, 2, 'current and legacy download probes should use the refreshed token');
    const refreshCalls = calls.filter((call) => call.target === sync.SYNC_PROVIDERS.dropbox.tokenUrl);
    assert.equal(refreshCalls.length, 1);
    assert.equal(new URLSearchParams(refreshCalls[0].options.body).get('grant_type'), 'refresh_token');
    assert.ok(uploaded && JSON.parse(uploaded).format === 'taskio-cloud-sync');
    const stored = sync.getStoredToken('dropbox');
    assert.equal(stored.accessToken, 'fresh-access');
    assert.equal(stored.refreshToken, 'refresh-keep', 'refresh token is preserved when Dropbox does not rotate it');
    assert.equal(store.setting('syncLastError'), '');
    assert.equal(sync.getSyncState().pending, false);
  } finally {
    globalThis.fetch = originalFetch;
    store.saveSettings = originalSaveSettings;
    store.settings = originalSettings;
    store.cache = originalCache;
    store.reload = originalReload;
    db.getAll = originalGetAll;
    db.putMany = originalPutMany;
    db.removeMany = originalRemoveMany;
    sync.clearPending();
    memoryStorage.clear();
  }
});

test('Folder Sync connects a desktop folder, syncs offline, merges remote data and disconnects cleanly', async () => {
  const previousDesktop = window.taskioDesktop;
  const originalSaveSettings = store.saveSettings;
  const originalSettings = store.settings;
  const originalCache = store.cache;
  const originalReload = store.reload;
  const originalGetAll = db.getAll;
  const originalPutMany = db.putMany;
  const originalRemoveMany = db.removeMany;
  const navDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const files = new Map();
  const putCalls = [];
  let forgetCount = 0;
  try {
    memoryStorage.clear();
    sync.clearPending();
    sync.stopSyncForTests();
    window.taskioDesktop = {
      isDesktop: true,
      folderSync: {
        choose: async () => ({ ok: true, path: '/home/user/Google Drive', name: 'Google Drive' }),
        pull: async () => ({ ok: true, text: files.get('Taskio/taskio-sync.json') ?? null }),
        push: async (text) => { files.set('Taskio/taskio-sync.json', text); return { ok: true }; },
        forget: async () => { forgetCount += 1; return { ok: true }; },
      },
    };
    assert.equal(sync.isFolderSyncSupported(), true);
    store.settings = {
      ...store.settings,
      syncMode: 'offline',
      syncProvider: '',
      syncAuto: false,
      syncConflict: 'newest',
      syncTombstones: {},
      syncLastError: '',
      syncConfigs: {},
    };
    store.cache = {};
    store.saveSettings = async (patch) => { store.settings = { ...store.settings, ...patch }; return store.settings; };
    store.reload = async () => {};
    db.getAll = async () => [];
    db.putMany = async (name, rows) => { putCalls.push({ name, rows }); };
    db.removeMany = async () => {};

    const result = await sync.chooseFolderSyncFolder();
    assert.equal(result.ok, true);
    assert.equal(result.folderName, 'Google Drive');
    assert.equal(store.setting('syncProvider'), 'folder');
    assert.equal(store.setting('syncMode'), 'online');
    assert.equal(sync.isProviderConnected('folder'), true);
    assert.equal(sync.getSyncState().folderName, 'Google Drive');

    // A snapshot already in the folder is pulled and merged even while offline.
    files.set('Taskio/taskio-sync.json', JSON.stringify({
      format: 'taskio-cloud-sync',
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deviceId: 'other-device',
      data: { notes: [{ id: 'remote-note', title: 'From folder', updatedAt: '2026-01-01T00:00:00.000Z' }] },
      deleted: {},
    }));
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false, language: 'en' }, configurable: true });
    const report = await sync.syncNow();
    assert.equal(report.pushed, true);
    assert.equal(report.added, 1, 'remote folder data is merged locally');
    const savedNotes = putCalls.find((entry) => entry.name === 'notes');
    assert.ok(savedNotes && savedNotes.rows.some((row) => row.id === 'remote-note'));
    const snapshot = JSON.parse(files.get('Taskio/taskio-sync.json'));
    assert.equal(snapshot.format, 'taskio-cloud-sync');
    assert.equal(snapshot.data.notes[0].id, 'remote-note');
    assert.equal(store.setting('syncLastError'), '');
    assert.equal(sync.getSyncState().localFallback, false, 'Folder Sync works without network connectivity');

    const disconnected = await sync.disconnectProvider();
    assert.equal(disconnected, 'folder');
    assert.equal(forgetCount, 1);
    assert.equal(store.setting('syncProvider'), '');
    assert.equal(store.setting('syncMode'), 'offline');
    assert.equal(sync.isProviderConnected('folder'), false);
    assert.equal(files.has('Taskio/taskio-sync.json'), true, 'disconnecting leaves the folder snapshot untouched');
  } finally {
    if (navDescriptor) Object.defineProperty(globalThis, 'navigator', navDescriptor);
    else delete globalThis.navigator;
    if (previousDesktop === undefined) delete window.taskioDesktop;
    else window.taskioDesktop = previousDesktop;
    store.saveSettings = originalSaveSettings;
    store.settings = originalSettings;
    store.cache = originalCache;
    store.reload = originalReload;
    db.getAll = originalGetAll;
    db.putMany = originalPutMany;
    db.removeMany = originalRemoveMany;
    sync.clearPending();
    memoryStorage.clear();
  }
});

test('Folder Sync reports a clear message when no folder picker is available', async () => {
  const previousDesktop = window.taskioDesktop;
  const previousPicker = window.showDirectoryPicker;
  try {
    delete window.taskioDesktop;
    delete window.showDirectoryPicker;
    assert.equal(sync.isFolderSyncSupported(), false);
    await assert.rejects(() => sync.chooseFolderSyncFolder(), /Taskio Desktop or a Chromium browser \(Chrome\/Edge\)/i);
  } finally {
    if (previousDesktop !== undefined) window.taskioDesktop = previousDesktop;
    if (previousPicker !== undefined) window.showDirectoryPicker = previousPicker;
  }
});

test('last opened folders are remembered per module with safe fallbacks', async () => {
  const originalSettings = store.settings;
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    store.settings = { ...store.settings, lastFolders: {} };
    assert.equal(store.lastFolder('notes', 'fallback'), 'fallback');
    store.setLastFolder('notes', 'Work');
    store.setLastFolder('bookmarks', 'Reading');
    assert.equal(store.lastFolder('notes', ''), 'Work');
    assert.equal(store.lastFolder('bookmarks', ''), 'Reading');
    assert.equal(store.lastFolder('passwords', 'all'), 'all');
    store.setLastFolder('notes', '');
    assert.equal(store.lastFolder('notes', 'fallback'), 'fallback', 'clearing restores the fallback');
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    store.settings = originalSettings;
    console.warn = originalWarn;
  }
});

/* ========================================================================== */
/* Utility Prints template coverage                                           */
/* ========================================================================== */

test('Utility Prints exposes 45 unique templates without the removed HR/People set', () => {
  const templates = printTemplates();
  assert.equal(templates.length, 45);
  assert.equal(new Set(templates.map((template) => template.id)).size, 45, 'template ids must be unique');
  for (const template of templates) {
    assert.ok(template.id && template.name && template.category && template.description && template.icon, 'template metadata is complete');
  }

  const removedIds = ['offer-letter', 'leave-request', 'timesheet', 'employee-record', 'warning-letter', 'experience-certificate'];
  for (const id of removedIds) {
    assert.ok(!templates.some((template) => template.id === id), `${id} should be removed`);
  }
  const categories = new Set(templates.map((template) => template.category));
  assert.ok(!categories.has('hr') && !categories.has('people'), 'HR/People categories are removed');
  for (const name of ['Offer Letter', 'Leave Request', 'Timesheet', 'Employee Record', 'Warning Letter', 'Experience Certificate']) {
    assert.ok(!templates.some((template) => template.name === name), `${name} should be removed`);
  }

  const required = [
    ['purchase-list', 'Purchase List'],
    ['shopping-list', 'Shopping List'],
    ['monthly-expense-tracker', 'Monthly Expense Tracker'],
    ['daily-expense-list', 'Daily Expense List'],
    ['income-tracker', 'Income Tracker'],
    ['budget-planner', 'Budget Planner'],
    ['todo-list', 'To-Do List'],
    ['meeting-notes', 'Meeting Notes'],
    ['daily-task-sheet', 'Daily Task Sheet'],
    ['weekly-task-planner', 'Weekly Task Planner'],
    ['contact-info-sheet', 'Contact Information Sheet'],
    ['personal-info-form', 'Personal Information Form'],
    ['inventory-checklist', 'Inventory Checklist'],
    ['monthly-calendar', 'Monthly Calendar'],
    ['monthly-date-boxes', 'Monthly Date-Box Planner'],
    ['weekly-calendar', 'Weekly Calendar'],
    ['yearly-calendar', 'Yearly Calendar'],
  ];
  for (const [id, name] of required) {
    const template = templates.find((item) => item.id === id);
    assert.ok(template, `missing practical template ${id}`);
    assert.equal(template.name, name);
  }
});

test('Dashboard notes overflow guard and print helpers exist in the stylesheet', () => {
  const css = fs.readFileSync(path.join(ROOT, 'app', 'css', 'modules.css'), 'utf8');
  assert.match(css, /\.notes-widget\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /\.notes-widget\s*\.list-item\s*\{[^}]*overflow:\s*hidden/);
  assert.match(css, /\.notes-widget\s*\.list-item-main\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /\.notes-widget\s*\.list-item-title[\s\S]*?text-overflow:\s*ellipsis/);
  assert.match(css, /\.notes-widget\s*\.list-item-time[\s\S]*?text-overflow:\s*ellipsis/);
  const printCss = fs.readFileSync(path.join(ROOT, 'app', 'css', 'print.css'), 'utf8');
  assert.match(printCss, /\.print-root\s*\{[^}]*display:\s*none/);
  assert.match(printCss, /@media print[\s\S]*?\.print-root\s*\{[^}]*display:\s*block/);
  assert.match(css, /\.date-box-sheet\s*\{/);
  assert.match(css, /\.cal-grid\s*\{/);
  assert.match(css, /\.cal-week\s*\{/);
  assert.match(css, /\.cal-year\s*\{/);
});

/* ========================================================================== */
/* Date helpers, sanitisation and generator payloads                          */
/* ========================================================================== */

test('date helpers handle month grids, weeks and day names', () => {
  const grid = monthMatrix(2026, 11, 1); // December 2026, weeks start Monday
  assert.equal(grid.length, 42);
  assert.equal(toISODate(grid[0]), '2026-11-30');
  assert.equal(toISODate(grid[0]), toISODate(startOfWeek('2026-12-02', 1)));
  assert.equal(grid.filter((day) => day.getMonth() === 11).length, 31);

  const week = weekDays('2026-12-26', 1);
  assert.equal(week.length, 7);
  assert.equal(toISODate(week[0]), '2026-12-21');
  assert.equal(toISODate(week[6]), '2026-12-27');
  assert.equal(toISODate(weekDays('2026-12-26', 0)[0]), '2026-12-20');

  assert.equal(toISODate(addMonths('2026-01-31', 1)), '2026-02-28');
  assert.equal(toISODate(addMonths('2024-01-31', 1)), '2024-02-29');
  assert.equal(fmtDate('2026-12-26', 'dddd, MMM D'), 'Saturday, Dec 26');
  assert.equal(fmtDate('2026-12-26', 'ddd'), 'Sat');
  assert.equal(fmtDate('', 'MMM D'), '—');
  assert.equal(parseDate('2026-02-30') instanceof Date, true);
  assert.ok(todayISO().match(/^\d{4}-\d{2}-\d{2}$/));
});

test('notes sanitizer allows safe formatting styles and strips scripts/unsafe CSS', () => {
  const safe = sanitizeHtml('<p style="text-align: center; color: #112233; margin-left: 20px; line-height: 1.5">Aligned</p>');
  assert.ok(safe.includes('text-align: center'));
  assert.ok(safe.includes('color: #112233'));
  assert.ok(safe.includes('margin-left: 20px'));
  assert.ok(safe.includes('line-height: 1.5'));

  const blocked = sanitizeHtml('<p style="background-image: url(javascript:alert(1)); color: red">Hi<script>alert(1)</script></p>');
  assert.ok(!blocked.includes('<script'));
  assert.ok(!blocked.includes('javascript:'));
  assert.ok(!blocked.includes('url('));
  assert.ok(blocked.includes('color: red'));

  const formatting = sanitizeHtml('<p><span style="color: #123456; position: fixed">Coloured</span> <mark style="background-color: #ffe58a">highlighted</mark></p><hr><script>alert(1)</script>');
  assert.ok(formatting.includes('color: #123456'));
  assert.ok(formatting.includes('background-color: #ffe58a'));
  assert.ok(formatting.includes('<hr>'));
  assert.ok(!formatting.includes('position: fixed'));
  assert.ok(!formatting.includes('<script'));

  const links = sanitizeHtml('<a href="javascript:alert(1)" onclick="evil()">bad</a><a href="https://example.com" target="_blank">good</a>');
  assert.ok(!links.includes('javascript:'));
  assert.ok(!links.includes('onclick'));
  assert.ok(links.includes('rel="noopener noreferrer"'));
  assert.ok(links.includes('href="https://example.com"'));
  assert.ok(sanitizeHtml('<input type="text">').includes('type="checkbox"'), 'inputs are coerced to disabled checkboxes');
});

test('QR payload presets and YouTube link parsing support expected formats', () => {
  const wifi = buildQrPayload('wifi', { ssid: 'Home;Net', password: 'p:a,ss', security: 'WPA', hidden: true });
  assert.equal(wifi, 'WIFI:T:WPA;S:Home\\;Net;P:p\\:a\\,ss;H:true;;');
  assert.equal(buildQrPayload('wifi', { ssid: 'Open', security: 'nopass' }), 'WIFI:T:nopass;S:Open;;');
  assert.equal(buildQrPayload('email', { address: 'a@example.com', subject: 'Hi there', body: 'A & B' }), 'mailto:a@example.com?subject=Hi%20there&body=A%20%26%20B');
  assert.equal(buildQrPayload('phone', { phone: '+1 (555) 010-0200' }), 'tel:+15550100200');
  assert.equal(buildQrPayload('sms', { phone: '+1 555', message: 'hello' }), 'SMSTO:+1555:hello');
  const vcard = buildQrPayload('vcard', { first: 'Ada', last: 'Lovelace', org: 'Analytical Engines', email: 'ada@example.com' });
  assert.ok(vcard.startsWith('BEGIN:VCARD\nVERSION:3.0'));
  assert.ok(vcard.includes('FN:Ada Lovelace') && vcard.endsWith('END:VCARD'));
  assert.equal(buildQrPayload('text', { text: ' https://example.com ' }), ' https://example.com ');
  assert.equal(buildQrPayload('unknown', { text: 'fallback' }), 'fallback');

  assert.equal(parseYouTubeId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://example.com/watch?v=dQw4w9WgXcQ'), '');
  assert.equal(parseYouTubeId('too-short'), '');
  assert.equal(parseYouTubeId(''), '');
});

test('music module ships curated radio stations and exposes a renderer', () => {
  assert.ok(Array.isArray(CURATED_STATIONS) && CURATED_STATIONS.length >= 5);
  const ids = new Set();
  for (const station of CURATED_STATIONS) {
    assert.ok(station.id && station.name && station.url, 'station metadata is complete');
    assert.match(station.url, /^https?:\/\//, 'stations use streaming URLs only');
    assert.ok(!ids.has(station.id), 'station ids are unique');
    ids.add(station.id);
  }
  assert.equal(typeof renderMusic, 'function');
});

test('desktop shell supplies a YouTube HTTPS referrer and a locked-down article reader bridge', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /onBeforeSendHeaders/);
  assert.match(main, /https:\/\/shankhalam\.github\.io\/taskio\//);
  assert.match(main, /taskio:news:fetchArticle/);
  assert.match(main, /DotsSplashUi\/data\/batchexecute/);
  assert.match(main, /garturlreq/);
  assert.match(main, /isPrivateReaderHost/);
  assert.doesNotMatch(main, /webviewTag:\s*true/);
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  assert.match(preload, /news:\s*\{/);
  assert.match(preload, /fetchArticle:/);
  assert.match(main, /taskio:oauth:start/);
  assert.match(main, /oauthRedirectMatches/);
  assert.match(main, /will-redirect/);
  assert.match(main, /will-navigate/);
  assert.match(main, /event\.sender !== mainWindow\.webContents/);
  assert.match(preload, /oauth:\s*\{/);
  assert.match(preload, /taskio:oauth:start/);
  assert.match(main, /taskio:folderSync:choose/);
  assert.match(main, /taskio:folderSync:pull/);
  assert.match(main, /taskio:folderSync:push/);
  assert.match(main, /taskio:folderSync:forget/);
  assert.match(main, /showOpenDialog/);
  assert.match(main, /assertMainWindowSender/);
  assert.match(main, /'Taskio', 'taskio-sync\.json'/);
  assert.match(preload, /folderSync:\s*\{/);
  assert.match(preload, /taskio:folderSync:choose/);
  assert.match(preload, /taskio:folderSync:pull/);
  assert.match(preload, /taskio:folderSync:push/);
  const css = fs.readFileSync(path.join(ROOT, 'app', 'css', 'modules.css'), 'utf8');
  assert.match(css, /\.yt-frame[^{]*\{[^}]*width:\s*2px/);
  assert.match(css, /\.yt-frame[^{]*\{[^}]*height:\s*2px/);
  assert.match(css, /\.yt-frame[^{]*\{[^}]*opacity:\s*0/);
  assert.match(css, /\.modal\.news-reader-modal\s*\{[^}]*width:\s*75vw/);
  assert.match(css, /\.modal\.news-reader-modal\s*\{[^}]*height:\s*75vh/);
  assert.match(css, /\.modal\.news-reader-modal \.modal-body\s*\{[^}]*flex:\s*1/);
  assert.match(css, /\.news-reader-article\s*\{[^}]*flex:\s*1/);
  assert.match(css, /\.news-reader-article\s*\{[^}]*overflow-y:\s*auto/);
  const html = fs.readFileSync(path.join(ROOT, 'app', 'index.html'), 'utf8');
  assert.match(html, /<meta name="referrer" content="strict-origin-when-cross-origin"/);
  assert.match(html, /frame-src 'self' https: http:/);
});
