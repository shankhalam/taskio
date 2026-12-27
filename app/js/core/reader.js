/* ==========================================================================
   Taskio — core/reader.js
   Article-only extraction for the in-app Newspaper reader.

   Article pages are fetched as plain HTML (desktop: through the main-process
   news bridge; web: direct/proxy fetch) and reduced to clean blocks of text:
   subheadings, paragraphs, list items and quotes. Nothing from the publisher
   page is executed or inserted as raw HTML; every block is escaped when it is
   rendered by the module.
   ========================================================================== */

const REMOVE_SELECTOR = [
  'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe',
  'video', 'audio', 'object', 'embed', 'form', 'button', 'input', 'select',
  'textarea', 'nav', 'header', 'footer', 'aside', '[hidden]',
  '[aria-hidden="true"]', '[role="navigation"]', '[role="complementary"]',
  '[role="banner"]', '[role="contentinfo"]',
].join(',');

const JUNK_SIGNAL = /(?:^|[\s_-])(?:ad|ads|advert(?:isement|ising)?s?|promo(?:ted|tion)?|sponsor(?:ed)?|share|sharing|social|related|recommend(?:ed|ation)?|comment(?:s|ing)?|newsletter|subscribe|subscription|paywall|register|signin|signup|login|popup|cookie(?:s)?|consent|breadcrumb(?:s)?|toolbar|sidebar|menu|nav(?:igation)?|footer|header|banner|masthead|byline|author|meta|caption|credit|tags?|widget|trending|popular|outbrain|taboola|read[-_]more|more[-_]stories|more[-_]from|also[-_]read|disclaimer)(?=$|[\s_-])/i;

const STRONG_JUNK_SIGNAL = /(?:^|[\s_-])(?:comment(?:s|ing)?|related|recommend(?:ed|ation)?|newsletter|subscribe|subscription|sidebar|menu|nav(?:igation)?|footer|banner|advert(?:isement|ising)?s?|promo(?:ted|tion)?|sponsor(?:ed)?|outbrain|taboola|breadcrumb(?:s)?)(?=$|[\s_-])/i;

const POSITIVE_SIGNAL = /(?:^|[\s_-])(?:article|story|post|entry|content|body|main|text|detail|news|copy)(?=$|[\s_-])/i;

const BOILERPLATE_TEXT = /^(?:advertisement|sponsored|read more|also read|related stories|related articles|recommended(?: for you)?|subscribe|sign up|follow us|share this|share on|click here|download (?:the )?app|copyright\b|all rights reserved|skip to (?:main )?content|menu|home|news|sports|business|technology|entertainment|world|india|opinion|photos|videos?)(?:\b|$)/i;

const CONTENT_SELECTORS = [
  'article',
  '[itemprop="articleBody"]',
  '.article-body',
  '.article__body',
  '.article-content',
  '.article__content',
  '.story-body',
  '.story-content',
  '.post-content',
  '.entry-content',
  '.content-body',
  '.news-content',
  '.detail-content',
  'main',
];

function codePointChar(code) {
  const value = Number(code);
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return '';
  try { return String.fromCodePoint(value); } catch { return ''; }
}

function decodeReaderEntities(value) {
  let text = String(value || '');
  for (let pass = 0; pass < 2; pass += 1) {
    text = text
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => codePointChar(parseInt(code, 16)))
      .replace(/&#(\d+);/g, (_, code) => codePointChar(code))
      .replace(/&nbsp;/gi, ' ')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&amp;/gi, '&');
  }
  return text;
}

export function normalizeReaderText(value) {
  return decodeReaderEntities(value)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n+/g, ' ')
    .trim();
}

function linkTextLength(element) {
  let total = 0;
  for (const link of element.querySelectorAll('a')) {
    total += normalizeReaderText(link.textContent).length;
  }
  return total;
}

function elementSignal(element) {
  return `${element.getAttribute?.('class') || ''} ${element.id || ''}`.trim();
}

function removeJunk(doc) {
  for (const node of [...doc.querySelectorAll(REMOVE_SELECTOR)]) node.remove();
  for (const node of [...doc.querySelectorAll('[style]')]) {
    const style = String(node.getAttribute('style') || '');
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) node.remove();
  }
  for (const node of [...doc.querySelectorAll('[class], [id]')]) {
    if (!node.isConnected || node === doc.body || node === doc.documentElement) continue;
    const signal = elementSignal(node);
    if (!signal || !JUNK_SIGNAL.test(signal)) continue;
    const textLength = normalizeReaderText(node.textContent).length;
    const paragraphCount = node.querySelectorAll('p').length;
    // Never discard a wrapper that plainly holds the article body just because
    // its class also says "has-sidebar" or "ad-free".
    const looksLikeBody = paragraphCount >= 2 && textLength >= 500 && !STRONG_JUNK_SIGNAL.test(signal);
    if (looksLikeBody) continue;
    const tag = node.tagName?.toLowerCase();
    if ((tag === 'article' || tag === 'main' || node.getAttribute('itemprop') === 'articleBody') && paragraphCount >= 1) continue;
    node.remove();
  }
}

function splitLongText(value, maxLength = 900) {
  const normalized = String(value || '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];
  const rawParagraphs = normalized
    .split(/\n\s*\n|\n+/)
    .map(normalizeReaderText)
    .filter(Boolean);
  const result = [];
  for (const paragraph of rawParagraphs) {
    if (paragraph.length <= maxLength) {
      result.push(paragraph);
      continue;
    }
    let rest = paragraph;
    while (rest.length > maxLength) {
      let cut = rest.lastIndexOf('. ', maxLength);
      if (cut < 250) cut = rest.lastIndexOf(' ', maxLength);
      if (cut < 120) cut = maxLength;
      const piece = rest.slice(0, cut + (rest[cut] === '.' ? 1 : 0)).trim();
      if (piece) result.push(piece);
      rest = rest.slice(cut + (rest[cut] === '.' ? 1 : 0)).trim();
    }
    if (rest) result.push(rest);
  }
  return result;
}

function findJsonLdArticle(value, depth = 0) {
  if (!value || depth > 6) return null;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findJsonLdArticle(entry, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value !== 'object') return null;
  const types = Array.isArray(value['@type']) ? value['@type'] : [value['@type']];
  const isArticle = types.some((type) => typeof type === 'string'
    && /^(NewsArticle|Article|ReportageNewsArticle|AnalysisNewsArticle|BlogPosting|LiveBlogPosting)$/i.test(type));
  if (isArticle && typeof value.articleBody === 'string' && value.articleBody.trim().length >= 200) {
    return value;
  }
  for (const key of Object.keys(value)) {
    if (key === 'articleBody') continue;
    const child = value[key];
    if (child && typeof child === 'object') {
      const found = findJsonLdArticle(child, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function extractJsonLd(doc) {
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    const raw = String(script.textContent || '').replace(/^\uFEFF/, '').trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const article = findJsonLdArticle(parsed);
      if (article) return article;
    } catch { /* try the next JSON-LD block */ }
  }
  return null;
}

function blocksFromText(value) {
  return splitLongText(value).map((text) => ({ type: 'p', text }));
}

function extractBlocks(container) {
  const blocks = [];
  const seen = new Set();
  let total = 0;
  const pushBlock = (type, raw) => {
    const text = normalizeReaderText(raw);
    if (!text || text.length < 2) return;
    if (BOILERPLATE_TEXT.test(text)) return;
    if (type === 'p' && text.length < 25 && !/[.!?।。！？]$/.test(text)) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    blocks.push({ type, text });
    total += text.length;
  };

  const nodes = container.querySelectorAll('h2, h3, h4, p, li, blockquote, pre');
  for (const node of nodes) {
    if (total >= 32000) break;
    const tag = node.tagName.toLowerCase();
    if (tag !== 'li' && node.closest('li')) continue;
    if (tag !== 'blockquote' && node.closest('blockquote')) continue;
    const text = normalizeReaderText(node.textContent);
    if (!text) continue;
    const linkLength = linkTextLength(node);
    if (text.length >= 40 && linkLength / text.length > 0.55) continue;
    const type = tag === 'h2' || tag === 'h3' || tag === 'h4'
      ? 'h'
      : tag === 'li'
        ? 'li'
        : tag === 'blockquote'
          ? 'quote'
          : 'p';
    pushBlock(type, text);
  }
  return { blocks, total };
}

/**
 * Extract an article-only set of blocks from a publisher HTML document.
 * Returns `{ title, blocks, textLength }` or null when no usable content is
 * found. `url` is accepted for callers/tests but no network access happens.
 */
export function extractArticleFromHtml(html, { url = '' } = {}) {
  if (!html || typeof DOMParser === 'undefined') return null;
  let doc;
  try {
    doc = new DOMParser().parseFromString(String(html), 'text/html');
  } catch {
    return null;
  }
  if (!doc || !doc.body) return null;

  const jsonLd = extractJsonLd(doc);
  if (jsonLd?.articleBody) {
    const blocks = blocksFromText(jsonLd.articleBody);
    const textLength = blocks.reduce((sum, block) => sum + block.text.length, 0);
    if (textLength >= 200) {
      return {
        title: normalizeReaderText(jsonLd.headline || jsonLd.name || ''),
        blocks,
        textLength,
        url,
      };
    }
  }

  removeJunk(doc);
  const candidates = new Map();
  const bump = (element, add) => {
    if (!element || element.nodeType !== 1) return;
    candidates.set(element, (candidates.get(element) || 0) + add);
  };

  for (const node of doc.querySelectorAll('p, li, blockquote, pre')) {
    const text = normalizeReaderText(node.textContent);
    if (text.length < 20) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    const punctuation = (text.match(/[.!?।。！？]/g) || []).length;
    const base = Math.min(1800, text.length) + punctuation * 10;
    bump(parent, base);
    if (parent.parentElement) bump(parent.parentElement, base * 0.45);
    if (parent.parentElement?.parentElement) bump(parent.parentElement.parentElement, base * 0.2);
  }

  for (const selector of CONTENT_SELECTORS) {
    let elements;
    try { elements = doc.querySelectorAll(selector); } catch { continue; }
    for (const element of elements) {
      const textLength = normalizeReaderText(element.textContent).length;
      if (textLength < 120) continue;
      bump(element, 260 + Math.min(900, textLength / 4));
    }
  }

  let best = null;
  let bestScore = 0;
  for (const [element, rawScore] of candidates) {
    const text = normalizeReaderText(element.textContent);
    if (text.length < 120) continue;
    const linkDensity = Math.min(0.85, linkTextLength(element) / Math.max(1, text.length));
    const positiveBonus = POSITIVE_SIGNAL.test(elementSignal(element)) ? 220 : 0;
    const score = (rawScore + positiveBonus) * (1 - linkDensity);
    if (score > bestScore) {
      best = element;
      bestScore = score;
    }
  }

  if (!best) return null;
  let { blocks, total } = extractBlocks(best);
  if (total < 200 && doc.body !== best) {
    const bodyResult = extractBlocks(doc.body);
    if (bodyResult.total > total) {
      blocks = bodyResult.blocks;
      total = bodyResult.total;
    }
  }
  if (total < 180 || !blocks.length) return null;
  const h1 = doc.querySelector('h1');
  return {
    title: normalizeReaderText(h1?.textContent || doc.title || ''),
    blocks,
    textLength: total,
    url,
  };
}

function stripInlineMarkdown(value) {
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
}

/**
 * Convert Jina Reader-style markdown into the same clean block structure.
 */
export function parseReaderMarkdown(markdown, { title = '' } = {}) {
  let source = String(markdown || '').replace(/\r\n?/g, '\n');
  if (!source.trim()) return null;
  let pageTitle = title;
  const marker = /^Markdown Content:\s*$/im.exec(source);
  if (marker) {
    const head = source.slice(0, marker.index);
    source = source.slice(marker.index + marker[0].length);
    const titleMatch = /^Title:\s*(.+)$/im.exec(head);
    if (titleMatch && !pageTitle) pageTitle = titleMatch[1].trim();
  }

  const blocks = [];
  const seen = new Set();
  let paragraph = [];
  const pushBlock = (type, raw) => {
    const text = normalizeReaderText(stripInlineMarkdown(raw));
    if (!text || text.length < 2 || BOILERPLATE_TEXT.test(text)) return;
    if (type === 'p' && text.length < 25 && !/[.!?।。！？]$/.test(text)) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    blocks.push({ type, text });
  };
  const flush = () => {
    if (!paragraph.length) return;
    pushBlock('p', paragraph.join(' '));
    paragraph = [];
  };

  let inCode = false;
  for (const rawLine of source.split('\n')) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      flush();
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      if (line) paragraph.push(line);
      else flush();
      continue;
    }
    if (!line) {
      flush();
      continue;
    }
    if (/^!\[[^\]]*\]\([^)]*\)\s*$/.test(line) || /^\[!\[/.test(line)) continue;
    if (/^[-_*]{3,}$/.test(line) || /^https?:\/\/\S+$/.test(line)) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      flush();
      pushBlock('h', heading[2]);
      continue;
    }
    const bullet = /^[-*+]\s+(.+)$/.exec(line);
    if (bullet) {
      flush();
      pushBlock('li', bullet[1]);
      continue;
    }
    const numbered = /^\d+[.)]\s+(.+)$/.exec(line);
    if (numbered) {
      flush();
      pushBlock('li', numbered[1]);
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      if (quote[1].trim()) pushBlock('quote', quote[1]);
      continue;
    }
    paragraph.push(line);
  }
  flush();

  if (pageTitle && blocks.length) {
    const normTitle = normalizeReaderText(pageTitle).toLowerCase();
    while (blocks.length && blocks[0].type === 'h' && blocks[0].text.toLowerCase() === normTitle) {
      blocks.shift();
    }
  }
  const textLength = blocks.reduce((sum, block) => sum + block.text.length, 0);
  if (textLength < 80 || !blocks.length) return null;
  return { title: pageTitle, blocks, textLength };
}

function webArticleRelays(url) {
  return [
    { kind: 'html', url: `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}` },
    { kind: 'html', url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}` },
    { kind: 'markdown', url: `https://r.jina.ai/${url}` },
  ];
}

async function fetchReaderResponse(url, { fetchImpl, signal, headers = {} }) {
  const response = await fetchImpl(url, {
    method: 'GET',
    credentials: 'omit',
    redirect: 'follow',
    signal,
    headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      ...headers,
    },
  });
  if (!response?.ok) return null;
  return response;
}

/**
 * Browser-side article fetch. Tries the publisher directly, then CORS-friendly
 * relays (raw HTML and finally a markdown reader). Returns extracted blocks or
 * null; callers show the clean fallback when extraction is not possible.
 */
export async function fetchArticleForWeb(url, { fetchImpl = fetch, timeoutMs = 14000 } = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const direct = await fetchReaderResponse(url, { fetchImpl, signal: controller?.signal });
    if (direct) {
      const article = extractArticleFromHtml(await direct.text(), { url });
      if (article) return article;
    }
    for (const relay of webArticleRelays(url)) {
      if (controller?.signal?.aborted) break;
      try {
        const response = await fetchReaderResponse(relay.url, {
          fetchImpl,
          signal: controller?.signal,
        });
        if (!response) continue;
        const body = await response.text();
        const article = relay.kind === 'markdown'
          ? parseReaderMarkdown(body)
          : extractArticleFromHtml(body, { url });
        if (article) return article;
      } catch { /* try the next relay */ }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
