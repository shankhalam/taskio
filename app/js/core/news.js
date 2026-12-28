/* ==========================================================================
   Taskio — core/news.js
   Offline-first newspaper reader powered by public RSS feeds.

   The feed catalogue is data-driven: add a country or language here and it
   immediately appears in Settings and in the Newspaper module. Headlines are
   fetched directly from Google News RSS when the browser allows it; if CORS
   blocks the direct request, a JSON/RSS relay is used as a fallback (RSS2JSON
   by default, with public relay backups). No Taskio API keys, accounts or
   analytics are involved.
   ========================================================================== */

export const NEWS_TOPICS = [
  { id: 'top', label: 'Top stories' },
  { id: 'world', label: 'World' },
  { id: 'business', label: 'Business' },
  { id: 'technology', label: 'Technology' },
  { id: 'sports', label: 'Sports' },
];

export const NEWS_COUNTRIES = [
  {
    code: 'IN', name: 'India', gl: 'IN',
    languages: [
      { code: 'en', label: 'English', hl: 'en-IN', ceid: 'IN:en' },
      { code: 'ml', label: 'Malayalam', hl: 'ml-IN', ceid: 'IN:ml' },
      { code: 'hi', label: 'Hindi', hl: 'hi-IN', ceid: 'IN:hi' },
    ],
  },
  {
    code: 'US', name: 'United States', gl: 'US',
    languages: [
      { code: 'en', label: 'English', hl: 'en-US', ceid: 'US:en' },
      { code: 'es', label: 'Spanish', hl: 'es-419', ceid: 'US:es' },
    ],
  },
  {
    code: 'GB', name: 'United Kingdom', gl: 'GB',
    languages: [{ code: 'en', label: 'English', hl: 'en-GB', ceid: 'GB:en' }],
  },
  {
    code: 'AU', name: 'Australia', gl: 'AU',
    languages: [{ code: 'en', label: 'English', hl: 'en-AU', ceid: 'AU:en' }],
  },
  {
    code: 'CA', name: 'Canada', gl: 'CA',
    languages: [
      { code: 'en', label: 'English', hl: 'en-CA', ceid: 'CA:en' },
      { code: 'fr', label: 'French', hl: 'fr-CA', ceid: 'CA:fr' },
    ],
  },
  {
    code: 'AE', name: 'United Arab Emirates', gl: 'AE',
    languages: [
      { code: 'en', label: 'English', hl: 'en-AE', ceid: 'AE:en' },
      { code: 'ar', label: 'Arabic', hl: 'ar-AE', ceid: 'AE:ar' },
    ],
  },
  {
    code: 'SG', name: 'Singapore', gl: 'SG',
    languages: [{ code: 'en', label: 'English', hl: 'en-SG', ceid: 'SG:en' }],
  },
  {
    code: 'PK', name: 'Pakistan', gl: 'PK',
    languages: [
      { code: 'en', label: 'English', hl: 'en-PK', ceid: 'PK:en' },
      { code: 'ur', label: 'Urdu', hl: 'ur-PK', ceid: 'PK:ur' },
    ],
  },
  {
    code: 'BD', name: 'Bangladesh', gl: 'BD',
    languages: [
      { code: 'bn', label: 'Bengali', hl: 'bn-BD', ceid: 'BD:bn' },
      { code: 'en', label: 'English', hl: 'en-BD', ceid: 'BD:en' },
    ],
  },
];

export const DEFAULT_NEWS_PROXY = 'https://api.rss2json.com/v1/api.json?rss_url={url}';

// Public CORS-friendly relays tried after the configured proxy when it is
// unreachable or rate-limited. Clearing the News proxy setting disables all
// proxy fallbacks, leaving direct requests only.
export const BUILTIN_NEWS_PROXIES = [
  DEFAULT_NEWS_PROXY,
  'https://api.allorigins.win/raw?url={url}',
  'https://r.jina.ai/{url}',
  'https://api.codetabs.com/v1/proxy?quest={url}',
];

export function getNewsCountry(code) {
  return NEWS_COUNTRIES.find((country) => country.code === code) || NEWS_COUNTRIES[0];
}

export function getNewsLanguage(countryCode, langCode) {
  const country = getNewsCountry(countryCode);
  return country.languages.find((language) => language.code === langCode) || country.languages[0];
}

/**
 * Build the RSS URL for a topic in a country/language edition.
 * `topic` is one of NEWS_TOPICS; unknown values fall back to top stories.
 */
export function buildFeedUrl(countryCode, langCode, topic = 'top') {
  const country = getNewsCountry(countryCode);
  const language = getNewsLanguage(country.code, langCode);
  const query = `hl=${encodeURIComponent(language.hl)}&gl=${encodeURIComponent(country.gl)}&ceid=${encodeURIComponent(language.ceid)}`;
  if (!topic || topic === 'top') return `https://news.google.com/rss?${query}`;
  const safeTopic = NEWS_TOPICS.some((entry) => entry.id === topic) ? topic : 'top';
  if (safeTopic === 'top') return `https://news.google.com/rss?${query}`;
  return `https://news.google.com/rss/headlines/section/topic/${safeTopic.toUpperCase()}?${query}`;
}

export function applyNewsProxy(proxyTemplate, url) {
  const template = String(proxyTemplate || '').trim();
  if (!template) return null;
  if (template.includes('{url}')) return template.replace('{url}', encodeURIComponent(url));
  return `${template}${encodeURIComponent(url)}`;
}

/**
 * Build the ordered list of proxy URLs for a feed. The configured proxy is
 * tried first; public fallbacks cover outages and rate limits. An empty
 * configured proxy disables the fallback entirely.
 */
export function buildNewsProxyCandidates(proxyTemplate, url) {
  if (!String(proxyTemplate || '').trim()) return [];
  const urls = [];
  const add = (template) => {
    const proxied = applyNewsProxy(template, url);
    if (proxied && !urls.includes(proxied)) urls.push(proxied);
  };
  add(proxyTemplate);
  BUILTIN_NEWS_PROXIES.forEach(add);
  return urls;
}

/* -------------------------------------------------------------------------- */
/* Parsing                                                                     */
/* -------------------------------------------------------------------------- */

const TRACKING_PARAMS = /^(utm_|fbclid|gclid|mc_cid|mc_eid|ref|oc)/i;

export function canonicalUrl(url) {
  try {
    const parsed = new URL(String(url || '').trim());
    if (!/^https?:$/.test(parsed.protocol)) return '';
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_PARAMS.test(key)) parsed.searchParams.delete(key);
    }
    parsed.hash = '';
    return parsed.href;
  } catch {
    return '';
  }
}

function codePointChar(code) {
  const value = Number(code);
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return '';
  try { return String.fromCodePoint(value); } catch { return ''; }
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code) => codePointChar(code))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => codePointChar(parseInt(code, 16)));
}

function stripMarkup(html) {
  return decodeEntities(String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTitle(title) {
  return String(title || '').replace(/\s+/g, ' ').replace(/\s+-\s+[^-]{2,60}$/, '').trim();
}

function pickImage(descriptionHtml) {
  const match = /<img[^>]+src=["']([^"']+)["']/i.exec(String(descriptionHtml || ''));
  if (!match) return '';
  const src = decodeEntities(match[1]);
  return /^https?:\/\//i.test(src) ? src : '';
}

function validImage(url) {
  try {
    const parsed = new URL(String(url || ''));
    return /^https?:$/.test(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

function childText(node, names) {
  for (const name of names) {
    const found = Array.from(node.children || []).find((child) => child.localName?.toLowerCase() === name.toLowerCase());
    if (found) return found;
  }
  return null;
}

function parseFeedDate(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  // RSS2JSON returns "YYYY-MM-DD HH:mm:ss" in UTC without a timezone marker.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
    ? `${text.replace(' ', 'T')}Z`
    : text;
  const time = Date.parse(normalized);
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

function sourceFromTitle(rawTitle) {
  const suffix = /\s+-\s+([^-]{2,60})$/.exec(String(rawTitle || '').trim());
  return suffix ? stripMarkup(suffix[1]) : '';
}

function summaryFromHtml(html, title, { plainText = '' } = {}) {
  const raw = String(html || '');
  // Google News descriptions are lists of related-article links, not summaries.
  if (/^\s*<(ol|ul)[\s>]/i.test(raw) && !/<p[\s>]/i.test(raw)) return '';
  const plain = String(plainText || '').replace(/\s+/g, ' ').trim();
  const text = raw ? stripMarkup(raw) : plain;
  if (!text) return '';
  const normTitle = titleKey(title);
  const normText = titleKey(text);
  if (normTitle && normText === normTitle) return '';
  return text.slice(0, 320);
}

function parseFeedXml(xmlText, { topic = 'top', feedUrl = '' } = {}) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('The news feed returned invalid XML.');
  const entries = [...doc.querySelectorAll('item')];
  if (!entries.length) entries.push(...doc.querySelectorAll('entry'));

  return entries.map((entry) => {
    const titleNode = childText(entry, ['title']);
    const rawTitle = titleNode?.textContent || '';
    const title = cleanTitle(stripMarkup(rawTitle));
    const linkNode = childText(entry, ['link']);
    let link = '';
    if (linkNode) {
      link = linkNode.getAttribute('href') || linkNode.textContent || '';
    }
    if (!link) {
      const guid = childText(entry, ['guid']);
      if (guid && guid.getAttribute('isPermaLink') !== 'false') link = guid.textContent || '';
    }
    link = canonicalUrl(link);
    if (!title || !link) return null;

    const descriptionNode = childText(entry, ['description', 'summary', 'content']);
    const contentNode = childText(entry, ['encoded', 'content']);
    const descriptionHtml = descriptionNode?.textContent || '';
    const contentHtml = contentNode?.textContent || '';
    const summary = summaryFromHtml(descriptionHtml || contentHtml, title);

    let image = '';
    const mediaContent = childText(entry, ['content']);
    if (mediaContent?.getAttribute('url')) image = validImage(mediaContent.getAttribute('url'));
    if (!image) {
      const thumbnail = childText(entry, ['thumbnail']);
      if (thumbnail?.getAttribute('url')) image = validImage(thumbnail.getAttribute('url'));
    }
    if (!image) {
      const enclosure = childText(entry, ['enclosure']);
      if (enclosure && /^image\//i.test(enclosure.getAttribute('type') || '')) image = validImage(enclosure.getAttribute('url'));
    }
    if (!image) image = pickImage(descriptionHtml) || pickImage(contentHtml);

    const dateNode = childText(entry, ['pubDate', 'published', 'updated', 'date']);
    const publishedAt = parseFeedDate(dateNode?.textContent || '');

    const sourceNode = childText(entry, ['source']);
    let source = sourceNode?.textContent ? stripMarkup(sourceNode.textContent) : '';
    if (!source) source = sourceFromTitle(rawTitle);
    if (!source && feedUrl) {
      try { source = new URL(link).hostname.replace(/^www\./, ''); } catch { source = 'News'; }
    }

    return {
      id: `${canonicalUrl(link)}|${title}`,
      title,
      summary,
      image,
      link,
      source: source || 'Google News',
      publishedAt,
      topic,
    };
  }).filter(Boolean);
}

function parseJsonFeed(payload, { topic = 'top', feedUrl = '' } = {}) {
  if (!payload || typeof payload !== 'object') throw new Error('The news proxy returned invalid JSON.');
  if (payload.status && String(payload.status).toLowerCase() !== 'ok') {
    throw new Error(payload.message || `The news proxy reported an error (${payload.status}).`);
  }
  if (!Array.isArray(payload.items)) throw new Error('The news proxy returned no items list.');

  return payload.items.map((item) => {
    if (!item || typeof item !== 'object') return null;
    const rawTitle = item.title || item.name || '';
    const title = cleanTitle(stripMarkup(rawTitle));
    let link = item.link || item.url || item.external_url || item.id || '';
    if (typeof link !== 'string' || link.startsWith('urn:')) link = '';
    link = canonicalUrl(link);
    if (!title || !link) return null;

    const descriptionHtml = String(item.description || item.summary || '');
    const contentHtml = String(item.content_html || item.content || '');
    const plainText = String(item.content_text || '');
    const summary = summaryFromHtml(descriptionHtml || contentHtml, title, { plainText });

    const enclosures = Array.isArray(item.enclosure) ? item.enclosure : [item.enclosure];
    const imageCandidates = [
      item.thumbnail, item.image, item.image_url, item.imageUrl,
      ...enclosures.flatMap((entry) => (entry && typeof entry === 'object' ? [entry.link, entry.url, entry.thumbnail] : [])),
    ];
    let image = '';
    for (const candidate of imageCandidates) {
      if (!candidate || !/^https?:\/\//i.test(String(candidate))) continue;
      image = validImage(String(candidate));
      if (image) break;
    }
    if (!image) image = pickImage(descriptionHtml) || pickImage(contentHtml);

    const publishedAt = parseFeedDate(item.pubDate || item.published || item.date_published || item.publishedAt || item.isoDate || item.updated || '');
    const rawSource = typeof item.source === 'string'
      ? stripMarkup(item.source)
      : (item.source && typeof item.source === 'object' ? stripMarkup(item.source.title || item.source.name || '') : '');
    let source = rawSource || sourceFromTitle(rawTitle);
    if (!source && typeof item.author === 'string') source = stripMarkup(item.author);
    if (!source && feedUrl) {
      try { source = new URL(link).hostname.replace(/^www\./, ''); } catch { source = 'News'; }
    }

    return {
      id: `${link}|${title}`,
      title,
      summary,
      image,
      link,
      source: source || 'Google News',
      publishedAt,
      topic,
    };
  }).filter(Boolean);
}

function parseFeedPayload(text, { topic = 'top', feedUrl = '' } = {}) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('The feed was empty.');
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let payload;
    try { payload = JSON.parse(trimmed); } catch { throw new Error('The news proxy returned invalid JSON.'); }
    if (Array.isArray(payload)) payload = { items: payload };
    // AllOrigins /get wraps the fetched document in { contents }.
    if (payload && typeof payload.contents === 'string' && !Array.isArray(payload.items)) {
      return parseFeedPayload(payload.contents, { topic, feedUrl });
    }
    return parseJsonFeed(payload, { topic, feedUrl });
  }
  return parseFeedXml(trimmed, { topic, feedUrl });
}


/* -------------------------------------------------------------------------- */
/* Custom RSS / Atom / JSON feeds                                              */
/* -------------------------------------------------------------------------- */

/**
 * Validate and normalise a user-supplied feed URL. Only http(s) URLs are
 * accepted so local files and script URLs can never be requested.
 */
export function normalizeFeedUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (!/^https?:$/.test(parsed.protocol)) return '';
    return parsed.href;
  } catch {
    return '';
  }
}

export function customFeedCacheKey(feedId) {
  return `${CACHE_PREFIX}custom:${String(feedId || '')}`;
}

/**
 * Fetch a user-added RSS/Atom/JSON feed. Direct requests are tried first and
 * the configured/built-in CORS relays are used as fallback, just like the
 * built-in Google News editions.
 */
export async function fetchCustomNews({
  feed,
  proxy = DEFAULT_NEWS_PROXY,
  fetchImpl = fetch,
  timeoutMs = 9000,
} = {}) {
  const url = normalizeFeedUrl(feed?.url);
  if (!url) throw new Error('Enter a valid http(s) RSS feed URL.');
  let usedProxy = false;
  const attempts = [];
  let directError = null;
  try {
    const body = await fetchText(url, { timeoutMs, fetchImpl });
    const items = parseFeedPayload(body, { topic: 'top', feedUrl: url });
    if (items.length) {
      return finalizeCustomFeed(items, feed, url, { usedProxy: false });
    }
    directError = new Error('The feed was empty.');
  } catch (error) {
    directError = error;
  }
  let proxyError = null;
  for (const proxied of buildNewsProxyCandidates(proxy, url)) {
    try {
      const body = await fetchText(proxied, { timeoutMs: Math.max(timeoutMs, 7000), fetchImpl });
      const items = parseFeedPayload(body, { topic: 'top', feedUrl: url });
      if (items.length) {
        usedProxy = true;
        return finalizeCustomFeed(items, feed, url, { usedProxy });
      }
      if (!proxyError) proxyError = new Error('The news proxy returned an empty feed.');
    } catch (error) {
      if (!proxyError) proxyError = error;
    }
  }
  const detail = proxyError?.message || directError?.message || '';
  throw new Error(detail
    ? `Could not load this RSS feed (${detail}). Check the URL or the news proxy in Settings.`
    : 'Could not load this RSS feed.');
}

function finalizeCustomFeed(items, feed, url, { usedProxy }) {
  const name = String(feed?.name || '').trim() || (() => {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'Custom feed'; }
  })();
  const stamped = sortNews(dedupeNews(items.map((item) => ({
    ...item,
    source: item.source && item.source !== 'Google News' ? item.source : name,
    topic: 'top',
  })))).slice(0, 90);
  return {
    items: stamped,
    fetchedAt: new Date().toISOString(),
    usedProxy: Boolean(usedProxy),
    failedTopics: [],
    source: { id: feed?.id || 'custom', name, url },
    edition: { country: 'custom', language: 'rss' },
  };
}

/* -------------------------------------------------------------------------- */
/* Deduplication & sorting                                                     */
/* -------------------------------------------------------------------------- */

function titleKey(title) {
  return cleanTitle(title).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Remove duplicate stories, keeping the first occurrence. Duplicates are
 * detected by canonical URL and by normalised headline.
 */
export function dedupeNews(items) {
  const seenLinks = new Set();
  const seenTitles = new Set();
  const result = [];
  for (const item of items || []) {
    if (!item || !item.title || !item.link) continue;
    const linkKey = canonicalUrl(item.link) || item.link;
    const title = titleKey(item.title);
    if (seenLinks.has(linkKey) || (title && seenTitles.has(title))) continue;
    seenLinks.add(linkKey);
    seenTitles.add(title);
    result.push(item);
  }
  return result;
}

export function sortNews(items) {
  return [...items].sort((a, b) => {
    const da = Date.parse(a.publishedAt || '') || 0;
    const db = Date.parse(b.publishedAt || '') || 0;
    return db - da;
  });
}

/* -------------------------------------------------------------------------- */
/* Fetching                                                                    */
/* -------------------------------------------------------------------------- */

async function fetchText(url, { timeoutMs = 9000, fetchImpl = fetch } = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const headers = { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' };
    // Jina Reader returns feed XML verbatim in text mode; other relays ignore
    // the header (and avoiding it there keeps their CORS requests simple).
    try {
      if (new URL(url).hostname === 'r.jina.ai') headers['X-Return-Format'] = 'text';
    } catch { /* non-standard URL in tests */ }
    const response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller?.signal,
    });
    if (!response.ok) {
      if (response.status === 429) throw new Error('The news relay is busy (HTTP 429). Try again shortly.');
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.text();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Fetch and merge headlines for a country/language from public RSS feeds.
 * Tries a direct request first and falls back to `proxy` when CORS blocks it.
 * Returns `{ items, fetchedAt, usedProxy, failedTopics }`.
 */
export async function fetchNews({
  country = 'IN',
  language,
  topics = NEWS_TOPICS.map((entry) => entry.id),
  proxy = DEFAULT_NEWS_PROXY,
  fetchImpl = fetch,
  timeoutMs = 9000,
} = {}) {
  const countryMeta = getNewsCountry(country);
  const langMeta = getNewsLanguage(countryMeta.code, language);
  const safeTopics = Array.from(new Set((topics || ['top']).filter((topic) => NEWS_TOPICS.some((entry) => entry.id === topic))));
  if (!safeTopics.length) safeTopics.push('top');

  let usedProxy = false;
  const failures = [];
  const parsed = [];

  const loadOne = async (topic) => {
    const url = buildFeedUrl(countryMeta.code, langMeta.code, topic);
    let directError = null;
    // 1. Direct request (works when the feed permits CORS or in desktop contexts).
    try {
      const xml = await fetchText(url, { timeoutMs, fetchImpl });
      const items = parseFeedPayload(xml, { topic, feedUrl: url });
      if (items.length) return items;
      directError = new Error('The feed was empty.');
    } catch (error) {
      directError = error;
    }
    // 2. Configured proxy first, then built-in CORS-friendly backups. Keep the
    // first relay error (for example HTTP 429) rather than a backup's timeout.
    let proxyError = null;
    const candidates = buildNewsProxyCandidates(proxy, url);
    for (const proxied of candidates) {
      try {
        const body = await fetchText(proxied, { timeoutMs: Math.max(timeoutMs, 7000), fetchImpl });
        const items = parseFeedPayload(body, { topic, feedUrl: url });
        if (items.length) { usedProxy = true; return items; }
        if (!proxyError) proxyError = new Error('The news proxy returned an empty feed.');
      } catch (error) {
        if (!proxyError) proxyError = error;
      }
    }
    throw proxyError || directError || new Error('Could not load this feed.');
  };

  // Fetch topics one at a time so public relays do not rate-limit a burst of
  // parallel requests.
  for (const topic of safeTopics) {
    try {
      parsed.push(...await loadOne(topic));
    } catch (error) {
      failures.push({ topic, message: error?.message || String(error) });
    }
  }

  const items = sortNews(dedupeNews(parsed)).slice(0, 90);
  if (!items.length) {
    const detail = failures.map((failure) => failure.message).filter(Boolean)[0];
    throw new Error(detail
      ? `Could not load news feeds (${detail}). Check your connection or the news proxy in Settings.`
      : 'No headlines were returned by the news feeds.');
  }
  return {
    items,
    fetchedAt: new Date().toISOString(),
    usedProxy,
    failedTopics: failures.map((failure) => failure.topic),
    edition: { country: countryMeta.code, language: langMeta.code },
  };
}

/* -------------------------------------------------------------------------- */
/* Offline cache (localStorage; headlines only, capped)                        */
/* -------------------------------------------------------------------------- */

const CACHE_PREFIX = 'taskio:news-cache:';
const CACHE_LIMIT = 60;

export function newsCacheKey(country, language, sourceKey = '') {
  if (sourceKey) return `${CACHE_PREFIX}custom:${sourceKey}`;
  return `${CACHE_PREFIX}${country}:${language}`;
}

export function saveNewsCache(country, language, payload, sourceKey = '') {
  try {
    const trimmed = {
      fetchedAt: payload.fetchedAt,
      usedProxy: Boolean(payload.usedProxy),
      items: (payload.items || []).slice(0, CACHE_LIMIT),
    };
    localStorage.setItem(newsCacheKey(country, language, sourceKey), JSON.stringify(trimmed));
    return true;
  } catch {
    return false;
  }
}

export function loadNewsCache(country, language, sourceKey = '') {
  try {
    const raw = localStorage.getItem(newsCacheKey(country, language, sourceKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return { ...parsed, stale: true };
  } catch {
    return null;
  }
}
