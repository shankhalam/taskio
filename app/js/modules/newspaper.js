/* ==========================================================================
   Taskio — modules/newspaper.js
   Newspaper reader backed by public RSS headlines.

   • Country is chosen in Settings; language is chosen in this section.
   • Grid, cards and list layouts, five topic filters and manual refresh.
   • Headlines are cached locally so the last edition is readable offline.
   • Links open in an in-app article reader with a close button. The reader
     extracts and shows only the article heading and text (never the full
     publisher site); nothing is rewritten or stored beyond the local headline
     cache.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import { escapeHtml, fmtDateTime, fmtRelative, uid } from '../core/utils.js';
import { toast, toastError, openModal, confirmDialog } from '../core/ui.js';
import {
  NEWS_TOPICS, getNewsCountry, getNewsLanguage, fetchNews, fetchCustomNews,
  normalizeFeedUrl, saveNewsCache, loadNewsCache, canonicalUrl, dedupeNews, sortNews,
} from '../core/news.js';
import { extractArticleFromHtml, parseReaderMarkdown, fetchArticleForWeb } from '../core/reader.js';

const LAYOUTS = [
  { id: 'grid', label: 'Grid', icon: 'layout' },
  { id: 'cards', label: 'Cards', icon: 'newspaper' },
  { id: 'list', label: 'List', icon: 'list' },
];

function normalizeLayout(value) {
  return LAYOUTS.some((layout) => layout.id === value) ? value : 'grid';
}

function topicLabel(id) {
  return NEWS_TOPICS.find((topic) => topic.id === id)?.label || 'News';
}

export async function renderNewspaper(view) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  const state = {
    country: 'IN',
    language: 'en',
    layout: 'grid',
    topic: 'top',
    items: [],
    fetchedAt: '',
    cached: false,
    loading: false,
    error: '',
    notice: '',
    usedProxy: false,
    failedTopics: [],
    requestSeq: 0,
    autoTimer: null,
    source: 'edition',
    feeds: [],
    customFeed: null,
  };

  const countryMeta = () => getNewsCountry(state.country);
  const languageMeta = () => getNewsLanguage(state.country, state.language);
  const isOffline = () => (typeof navigator !== 'undefined' && navigator.onLine === false);

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('newspaper', 13)} Stay informed</div>
        <h1>Newspaper</h1>
        <p class="page-sub">Headlines, summaries and sources from public RSS feeds. Choose your country in Settings and your language here.</p>
      </div>
      <div class="page-actions">
        <a class="btn" href="#/settings?section=news">${icon('globe', 16)} News settings</a>
        <button class="btn btn-primary" data-news-refresh>${icon('refresh', 16)} Refresh</button>
      </div>
    </div>
    <div id="news-toolbar"></div>
    <div id="news-content" aria-live="polite"></div>`;

  const toolbarEl = root.querySelector('#news-toolbar');
  const contentEl = root.querySelector('#news-content');
  const refreshBtn = root.querySelector('[data-news-refresh]');

  const applySettings = () => {
    const country = getNewsCountry(store.setting('newsCountry') || 'IN');
    const language = getNewsLanguage(country.code, store.setting('newsLanguage') || country.languages[0].code);
    state.country = country.code;
    state.language = language.code;
    state.layout = normalizeLayout(store.setting('newsLayout'));
    state.feeds = Array.isArray(store.setting('newsFeeds'))
      ? store.setting('newsFeeds').filter((feed) => feed && feed.id && normalizeFeedUrl(feed.url))
      : [];
    const requested = store.setting('newsActiveSource') || 'edition';
    const custom = state.feeds.find((feed) => feed.id === requested);
    state.source = custom ? custom.id : 'edition';
    state.customFeed = custom || null;
    if (custom) state.topic = 'top';
  };

  const sourceKey = () => (state.customFeed ? state.customFeed.id : '');
  const sourceName = () => (state.customFeed ? state.customFeed.name : `${countryMeta().name} · ${languageMeta().label}`);

  const updateRefreshButton = () => {
    if (!refreshBtn) return;
    refreshBtn.disabled = state.loading;
    refreshBtn.innerHTML = state.loading
      ? `<span class="spinner" style="width:14px;height:14px;border-width:2px"></span> Refreshing…`
      : `${icon('refresh', 16)} Refresh`;
    refreshBtn.setAttribute('aria-busy', String(state.loading));
  };

  const renderToolbar = () => {
    const country = countryMeta();
    const language = languageMeta();
    const custom = state.customFeed;
    toolbarEl.innerHTML = `
      <div class="news-toolbar card">
        <div class="news-edition">
          <label class="news-source-label" for="news-source-select">Source
            <select class="select" id="news-source-select" aria-label="Newspaper source">
              <option value="edition" ${state.source === 'edition' ? 'selected' : ''}>${escapeHtml(country.name)} edition</option>
              ${state.feeds.map((feed) => `<option value="${escapeHtml(feed.id)}" ${state.source === feed.id ? 'selected' : ''}>${escapeHtml(feed.name || feed.url)}</option>`).join('')}
            </select>
          </label>
          ${custom
            ? `<span class="news-edition-name">${icon('rss', 14)} ${escapeHtml(custom.name)}</span><span class="tiny subtle news-feed-url" title="${escapeHtml(custom.url)}">${escapeHtml(custom.url)}</span>`
            : `<span class="news-edition-name">${icon('globe', 14)} ${escapeHtml(country.name)}</span>
          <label class="news-lang-label" for="news-language-select">Edition
            <select class="select" id="news-language-select" aria-label="Language">
              ${country.languages.map((entry) => `<option value="${escapeHtml(entry.code)}" ${entry.code === language.code ? 'selected' : ''}>${escapeHtml(entry.label)}</option>`).join('')}
            </select>
          </label>`}
        </div>
        ${custom
          ? `<div class="news-topics"><span class="badge badge-accent">${icon('rss', 12)} Custom RSS feed</span><button class="btn btn-sm" data-news-manage-feeds>${icon('sliders', 13)} Manage feeds</button></div>`
          : `<div class="news-topics" role="tablist" aria-label="News topics">
          ${NEWS_TOPICS.map((topic) => `<button class="chip ${state.topic === topic.id ? 'is-active' : ''}" data-news-topic="${topic.id}" role="tab" aria-selected="${state.topic === topic.id}">${escapeHtml(topic.label)}</button>`).join('')}
        </div>`}
        <div class="news-toolbar-actions">
          <button class="btn btn-sm" data-news-manage-feeds title="Add or manage custom RSS feeds">${icon('plus', 13)} RSS</button>
          <div class="news-layouts segmented" role="group" aria-label="Layout">
            ${LAYOUTS.map((layout) => `<button data-news-layout="${layout.id}" class="${state.layout === layout.id ? 'is-active' : ''}" aria-pressed="${state.layout === layout.id}" title="${layout.label} layout">${icon(layout.icon, 13)} <span>${layout.label}</span></button>`).join('')}
          </div>
        </div>
      </div>`;
    updateRefreshButton();
  };

  const filteredItems = () => state.items.filter((item) => item.topic === state.topic);

  const dateMarkup = (item, extraClass = '') => {
    if (!item.publishedAt) return '';
    return `<time class="${extraClass}" datetime="${escapeHtml(item.publishedAt)}" title="${escapeHtml(fmtDateTime(item.publishedAt))}">${escapeHtml(fmtRelative(item.publishedAt))}</time>`;
  };

  const thumbMarkup = (item) => {
    const safeImage = /^https?:\/\//i.test(item.image || '') ? item.image : '';
    return `<span class="news-thumb">
      <span class="news-thumb-fallback" aria-hidden="true">${icon('newspaper', 26)}</span>
      ${safeImage ? `<img src="${escapeHtml(safeImage)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ''}
    </span>`;
  };

  const articleLink = (item) => {
    const link = canonicalUrl(item.link);
    if (!link) return '';
    return `<a class="news-open" href="${escapeHtml(link)}" data-news-open="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Read article ${icon('external-link', 12)}</a>`;
  };

  const articleMarkup = (item) => {
    const link = canonicalUrl(item.link);
    if (!link) return '';
    const source = escapeHtml(item.source || 'Google News');
    const topic = topicLabel(item.topic);
    const title = escapeHtml(item.title || 'Untitled story');
    const summary = escapeHtml(item.summary || '');
    if (state.layout === 'list') {
      return `<article class="news-item news-row" data-news-item data-news-open="${escapeHtml(link)}">
        <a class="news-thumb news-row-thumb" href="${escapeHtml(link)}" data-news-open="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true">
          <span class="news-thumb-fallback">${icon('newspaper', 22)}</span>
          ${/^https?:\/\//i.test(item.image || '') ? `<img src="${escapeHtml(item.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ''}
        </a>
        <div class="news-row-body">
          <div class="news-meta">
            <span class="news-source">${source}</span>
            ${item.publishedAt ? `<span class="news-dot">·</span>${dateMarkup(item)}` : ''}
            <span class="badge badge-neutral news-topic-badge">${escapeHtml(topic)}</span>
          </div>
          <h3 class="news-title"><a href="${escapeHtml(link)}" data-news-open="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${title}</a></h3>
          ${summary ? `<p class="news-summary">${summary}</p>` : ''}
          <div class="news-foot">${articleLink(item)}</div>
        </div>
      </article>`;
    }
    const rich = state.layout === 'cards';
    return `<article class="news-item news-card ${rich ? 'news-card-rich' : ''}" data-news-item data-news-open="${escapeHtml(link)}">
      <a class="news-thumb news-card-thumb" href="${escapeHtml(link)}" data-news-open="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true">
        <span class="news-thumb-fallback">${icon('newspaper', rich ? 34 : 26)}</span>
        ${/^https?:\/\//i.test(item.image || '') ? `<img src="${escapeHtml(item.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ''}
      </a>
      <div class="news-card-body">
        <div class="news-meta">
          <span class="news-source">${source}</span>
          ${item.publishedAt ? `<span class="news-dot">·</span>${dateMarkup(item)}` : ''}
        </div>
        <h3 class="news-title"><a href="${escapeHtml(link)}" data-news-open="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${title}</a></h3>
        ${summary ? `<p class="news-summary">${summary}</p>` : ''}
        <div class="news-foot">
          <span class="badge badge-neutral news-topic-badge">${escapeHtml(topic)}</span>
          ${articleLink(item)}
        </div>
      </div>
    </article>`;
  };

  const skeletonMarkup = () => `
    <div class="news-grid news-skeleton-grid" aria-hidden="true">
      ${Array.from({ length: 6 }, () => `<div class="news-skeleton card">
        <div class="news-skeleton-thumb"></div>
        <div class="news-skeleton-lines"><span></span><span></span><span></span></div>
      </div>`).join('')}
    </div>
    <p class="news-loading-note"><span class="spinner" style="width:14px;height:14px;border-width:2px"></span> Loading headlines for ${escapeHtml(countryMeta().name)}…</p>`;

  const renderContent = () => {
    updateRefreshButton();
    if (state.error && !state.items.length) {
      contentEl.innerHTML = `<div class="card news-state-card">
        <div class="empty">
          <span class="empty-icon" style="background:var(--danger-soft);color:var(--danger)">${icon('alert', 23)}</span>
          <h3>Could not load the newspaper</h3>
          <p>${escapeHtml(state.error)}</p>
          <div class="row" style="gap:8px;justify-content:center;flex-wrap:wrap;margin-top:8px">
            <button class="btn btn-primary btn-sm" data-news-retry>${icon('refresh', 14)} Try again</button>
            <a class="btn btn-sm" href="#/settings?section=news">${icon('settings', 14)} News settings</a>
          </div>
          <p class="tiny subtle" style="margin-top:10px">Some networks block direct RSS requests. Taskio automatically retries through its news relay, and you can configure a custom relay in Settings → News.</p>
        </div>
      </div>`;
      return;
    }
    const items = filteredItems();
    if (state.loading && !items.length) {
      contentEl.innerHTML = skeletonMarkup();
      return;
    }
    const notices = [];
    if (state.notice) notices.push(`<div class="news-banner news-banner-warn" role="status">${icon('info', 15)}<span>${escapeHtml(state.notice)}</span></div>`);
    else if (state.cached && state.fetchedAt) notices.push(`<div class="news-banner" role="status">${icon('cloud-off', 15)}<span>Showing saved headlines from ${escapeHtml(fmtDateTime(state.fetchedAt))}${state.loading ? ' · refreshing…' : ''}</span></div>`);
    if (state.failedTopics.length && state.items.length) notices.push(`<div class="tiny subtle news-partial-note">${icon('info', 12)} Some sections could not refresh: ${escapeHtml(state.failedTopics.map(topicLabel).join(', '))}.</div>`);

    if (!state.items.length) {
      contentEl.innerHTML = `
        ${notices.join('')}
        <div class="card news-state-card"><div class="empty">
          <span class="empty-icon">${icon('newspaper', 23)}</span>
          <h3>No headlines yet</h3>
          <p>Refresh to fetch the latest stories for ${escapeHtml(sourceName())}.</p>
          <button class="btn btn-primary btn-sm" data-news-refresh>${icon('refresh', 14)} Load headlines</button>
        </div></div>`;
      updateRefreshButton();
      return;
    }

    const layoutClass = state.layout === 'cards' ? 'news-cards' : state.layout === 'list' ? 'news-list' : 'news-grid';
    contentEl.innerHTML = `
      <div class="news-meta-bar">
        <span class="tiny subtle">${escapeHtml(sourceName())} · ${items.length} ${items.length === 1 ? 'story' : 'stories'}${state.fetchedAt ? ` · Updated ${escapeHtml(fmtRelative(state.fetchedAt))}` : ''}</span>
      </div>
      ${notices.join('')}
      ${items.length
        ? `<div class="${layoutClass}">${items.map(articleMarkup).join('')}</div>`
        : `<div class="card news-state-card"><div class="empty">
            <span class="empty-icon">${icon('newspaper', 23)}</span>
            <h3>No ${escapeHtml(topicLabel(state.topic).toLowerCase())} stories right now</h3>
            <p>Try another topic or refresh the edition.</p>
            <button class="btn btn-sm" data-news-topic="top">Show top stories</button>
          </div></div>`}`;
  };

  const loadEdition = ({ fetch = true } = {}) => {
    // Invalidate any in-flight request for the previous edition/language/source.
    state.requestSeq += 1;
    state.loading = false;
    const cached = loadNewsCache(state.country, state.language, sourceKey());
    state.items = cached?.items || [];
    state.fetchedAt = cached?.fetchedAt || '';
    state.cached = Boolean(state.items.length);
    state.error = '';
    state.notice = '';
    state.failedTopics = [];
    renderToolbar();
    if (!fetch) { renderContent(); return; }
    if (isOffline()) {
      state.loading = false;
      if (state.items.length) {
        state.notice = 'You are offline. Showing saved headlines.';
        renderContent();
      } else {
        state.error = 'You are offline. Connect to the internet to load headlines. Saved editions stay readable when you return.';
        renderContent();
      }
      return;
    }
    renderContent();
    loadNews();
  };

  async function loadNews({ manual = false } = {}) {
    if (state.loading) return;
    if (isOffline()) {
      if (state.items.length) {
        state.notice = 'You are offline. Showing saved headlines.';
        state.loading = false;
        renderContent();
      } else {
        state.error = 'You are offline. Connect to the internet to load headlines.';
        state.loading = false;
        renderContent();
      }
      if (manual) toast('You are offline. Headlines will refresh when you reconnect.', { type: 'info' });
      return;
    }
    state.requestSeq += 1;
    const seq = state.requestSeq;
    const country = state.country;
    const language = state.language;
    const activeFeed = state.customFeed ? { ...state.customFeed } : null;
    state.loading = true;
    state.error = '';
    state.notice = '';
    renderContent();
    try {
      const result = activeFeed
        ? await fetchCustomNews({
            feed: activeFeed,
            proxy: store.setting('newsProxy') ?? undefined,
          })
        : await fetchNews({
            country,
            language,
            topics: [state.topic],
            proxy: store.setting('newsProxy') ?? undefined,
          });
      if (seq !== state.requestSeq) return;
      const merged = sortNews(dedupeNews([
        ...state.items.filter((item) => item.topic !== state.topic),
        ...result.items,
      ]));
      state.items = merged;
      state.fetchedAt = result.fetchedAt;
      state.cached = false;
      state.usedProxy = Boolean(result.usedProxy);
      state.failedTopics = result.failedTopics || [];
      state.loading = false;
      state.error = '';
      saveNewsCache(country, language, { ...result, items: merged }, activeFeed ? activeFeed.id : '');
      renderContent();
      if (manual) toast(`Loaded ${result.items.length} headlines.`, { type: 'success', duration: 2200 });
    } catch (error) {
      if (seq !== state.requestSeq) return;
      state.loading = false;
      if (state.items.length) {
        state.notice = `Could not refresh headlines (${error.message || 'network error'}). Showing saved headlines from ${fmtDateTime(state.fetchedAt)}.`;
        renderContent();
      } else {
        state.error = error.message || 'The news feeds could not be reached.';
        renderContent();
      }
      if (manual) toastError(error, 'Could not refresh headlines.');
    }
  }

  let searchInterval = null;
  const startAutoRefresh = () => {
    clearInterval(searchInterval);
    if (!store.setting('newsAutoRefresh')) return;
    searchInterval = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (state.loading || isOffline()) return;
      loadNews();
    }, 5 * 60 * 1000);
  };

  /* ------------------------------ reader modal ----------------------------- */

  let readerHandle = null;
  let readerRequestSeq = 0;

  const closeReader = () => {
    const handle = readerHandle;
    readerHandle = null;
    readerRequestSeq += 1;
    if (handle) handle.close();
  };

  const renderReaderBlocks = (blocks) => {
    const parts = [];
    let inList = false;
    const closeList = () => {
      if (!inList) return;
      parts.push('</ul>');
      inList = false;
    };
    for (const block of blocks || []) {
      const type = block?.type || 'p';
      const text = escapeHtml(block?.text || '');
      if (!text) continue;
      if (type === 'li') {
        if (!inList) { parts.push('<ul class="news-reader-list">'); inList = true; }
        parts.push(`<li>${text}</li>`);
        continue;
      }
      closeList();
      if (type === 'h') parts.push(`<h2 class="news-reader-subhead">${text}</h2>`);
      else if (type === 'quote') parts.push(`<blockquote class="news-reader-quote">${text}</blockquote>`);
      else parts.push(`<p>${text}</p>`);
    }
    closeList();
    return parts.join('');
  };

  const loadReaderArticle = async (url) => {
    const bridge = window.taskioDesktop?.news;
    if (bridge?.fetchArticle) {
      try {
        const result = await bridge.fetchArticle(url);
        if (result?.ok) {
          if (result.html) {
            const article = extractArticleFromHtml(result.html, { url: result.url || url });
            if (article) return article;
          }
          if (result.markdown) {
            const article = parseReaderMarkdown(result.markdown);
            if (article) return article;
          }
        }
      } catch { /* try the markdown fallback below */ }
      try {
        const fallback = await bridge.fetchArticleMarkdown?.(url);
        if (fallback?.ok && fallback.markdown) {
          const article = parseReaderMarkdown(fallback.markdown);
          if (article) return article;
        }
      } catch { /* fall through to the clean reader fallback */ }
      return null;
    }
    return fetchArticleForWeb(url);
  };

  const openArticleReader = (item) => {
    const link = canonicalUrl(item?.link);
    if (!link) return;
    closeReader();

    const requestId = ++readerRequestSeq;
    const body = document.createElement('div');
    body.className = 'news-reader-body';
    body.innerHTML = `
      <article class="news-reader-article" data-news-reader-article>
        <div class="news-reader-content" data-news-reader-content>
          <div class="news-reader-loading" role="status">
            <span class="spinner" style="width:16px;height:16px;border-width:2px"></span>
            <span>Loading article…</span>
          </div>
        </div>
      </article>`;

    let handle = null;
    const isCurrent = () => requestId === readerRequestSeq && body.isConnected;
    const setReaderTitle = (title) => {
      const clean = String(title || '').trim();
      if (!clean) return;
      const heading = handle?.modal?.querySelector('.modal-head h2');
      if (heading) heading.textContent = clean;
      handle?.modal?.setAttribute('aria-label', clean);
    };

    handle = openModal({
      title: item.title || 'Article',
      subtitle: [item.source || 'News', item.publishedAt ? fmtDateTime(item.publishedAt) : ''].filter(Boolean).join(' · '),
      className: 'news-reader-modal',
      body,
      footer: `
        <span class="news-reader-source">${icon('newspaper', 14)} ${escapeHtml(item.source || 'News')}</span>
        <a class="btn btn-sm" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" title="Open the original article in your browser">${icon('external-link', 14)} Open original</a>
        <button class="btn btn-primary btn-sm" data-news-reader-close>Close</button>`,
      onMount: ({ footer }) => {
        footer?.querySelector('[data-news-reader-close]')?.addEventListener('click', () => handle?.close());
      },
      onClose: () => {
        if (readerHandle === handle) readerHandle = null;
        readerRequestSeq += 1;
      },
    });
    readerHandle = handle;

    const contentEl = body.querySelector('[data-news-reader-content]');
    const showFallback = (message) => {
      if (!isCurrent() || !contentEl) return;
      body.setAttribute('data-reader-state', 'fallback');
      const summary = String(item.summary || '').trim();
      contentEl.innerHTML = `
        <div class="news-reader-fallback">
          ${summary ? `<p class="news-reader-fallback-summary">${escapeHtml(summary)}</p>` : ''}
          <p class="news-reader-fallback-text">
            ${escapeHtml(message || 'The article text could not be extracted from this publisher.')}
            <a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Open the original article</a>.
          </p>
        </div>`;
    };

    (async () => {
      if (isOffline()) {
        showFallback('You are offline. Headlines stay readable, but the full article needs a connection.');
        return;
      }
      let article = null;
      try {
        article = await loadReaderArticle(link);
      } catch { article = null; }
      if (!isCurrent() || !contentEl) return;
      if (!article || !Array.isArray(article.blocks) || !article.blocks.length) {
        showFallback();
        return;
      }
      setReaderTitle(article.title || item.title);
      contentEl.innerHTML = renderReaderBlocks(article.blocks);
      body.setAttribute('data-reader-state', 'ready');
    })();
  };

  /* ---------------------------- custom RSS feeds --------------------------- */

  const saveFeeds = async (feeds, activeSource = state.source) => {
    await store.saveSettings({
      newsFeeds: feeds,
      newsActiveSource: activeSource,
    });
  };

  const openFeedManager = () => {
    const rendered = () => {
      const feeds = Array.isArray(store.setting('newsFeeds')) ? store.setting('newsFeeds') : [];
      return feeds.length
        ? `<div class="news-feed-list">${feeds.map((feed) => `<div class="news-feed-row" data-feed-row="${escapeHtml(feed.id)}">
            <span class="news-feed-row-main"><strong>${escapeHtml(feed.name || feed.url)}</strong><span class="tiny subtle">${escapeHtml(feed.url)}</span></span>
            <button class="btn btn-sm" data-feed-use="${escapeHtml(feed.id)}" ${state.source === feed.id ? 'disabled' : ''}>${state.source === feed.id ? 'Active' : 'Use'}</button>
            <button class="icon-btn sm danger" data-feed-delete="${escapeHtml(feed.id)}" title="Delete feed" aria-label="Delete feed">${icon('trash', 14)}</button>
          </div>`).join('')}</div>`
        : '<p class="tiny subtle">No custom feeds yet. Add any public RSS or Atom feed URL below.</p>';
    };
    const handle = openModal({
      title: 'Newspaper sources',
      subtitle: 'Add a custom RSS/Atom feed or switch the newspaper source.',
      size: 'md',
      body: `<div class="stack-sm">
        <div id="news-feed-list-wrap">${rendered()}</div>
        <form id="news-feed-form" class="news-feed-form">
          <div class="field"><label for="news-feed-name">Feed name</label><input class="input" id="news-feed-name" maxlength="60" placeholder="e.g. TechCrunch, BBC World" autocomplete="off" /></div>
          <div class="field"><label for="news-feed-url">RSS feed URL *</label><input class="input" id="news-feed-url" type="url" placeholder="https://example.com/feed.xml" autocomplete="off" required /></div>
          <button class="btn btn-primary btn-sm" type="submit">${icon('plus', 14)} Add feed</button>
        </form>
        <p class="hint">Feeds are fetched only when you open or refresh the Newspaper module and are cached locally for offline reading.</p>
      </div>`,
      footer: '<button class="btn" data-close>Close</button>',
    });
    const listWrap = handle.modal.querySelector('#news-feed-list-wrap');
    const refreshList = () => {
      listWrap.innerHTML = rendered();
    };
    handle.footer.querySelector('[data-close]').addEventListener('click', handle.close);
    handle.modal.addEventListener('click', async (event) => {
      const use = event.target.closest('[data-feed-use]');
      if (use) {
        await saveFeeds(Array.isArray(store.setting('newsFeeds')) ? store.setting('newsFeeds') : [], use.dataset.feedUse);
        toast('Newspaper source changed.', { type: 'success', duration: 1600 });
        handle.close();
        return;
      }
      const del = event.target.closest('[data-feed-delete]');
      if (del) {
        const feeds = Array.isArray(store.setting('newsFeeds')) ? store.setting('newsFeeds') : [];
        const target = feeds.find((feed) => feed.id === del.dataset.feedDelete);
        const ok = await confirmDialog({
          title: 'Delete this feed?',
          message: `“${escapeHtml(target?.name || target?.url || 'Feed')}” will be removed from your sources.`,
          confirmText: 'Delete feed',
          danger: true,
        });
        if (!ok) return;
        const next = feeds.filter((feed) => feed.id !== del.dataset.feedDelete);
        const active = store.setting('newsActiveSource') === del.dataset.feedDelete ? 'edition' : (store.setting('newsActiveSource') || 'edition');
        await saveFeeds(next, active);
        state.feeds = next;
        if (active !== state.source) { applySettings(); loadEdition(); } else { renderToolbar(); }
        refreshList();
        toast('Feed removed.', { type: 'success', duration: 1600 });
      }
    });
    handle.modal.querySelector('#news-feed-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const nameInput = handle.modal.querySelector('#news-feed-name');
      const urlInput = handle.modal.querySelector('#news-feed-url');
      const url = normalizeFeedUrl(urlInput.value);
      if (!url) { toast('Enter a valid http(s) RSS feed URL.', { type: 'warning' }); urlInput.focus(); return; }
      const feeds = Array.isArray(store.setting('newsFeeds')) ? store.setting('newsFeeds') : [];
      const name = nameInput.value.trim() || (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'Custom feed'; } })();
      if (feeds.some((feed) => normalizeFeedUrl(feed.url) === url)) {
        toast('That feed is already in your sources.', { type: 'info' });
        return;
      }
      const feed = { id: uid('feed_'), name, url, createdAt: new Date().toISOString() };
      const next = [...feeds, feed];
      await saveFeeds(next, feed.id);
      handle.close();
      toast(`${name} added as a newspaper source.`, { type: 'success' });
    });
  };

  /* -------------------------------- events -------------------------------- */

  const onClick = async (event) => {
    const articleTrigger = event.target.closest?.('[data-news-open]');
    if (articleTrigger) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (typeof event.button === 'number' && event.button !== 0)) return;
      const selection = window.getSelection?.();
      if (selection && !selection.isCollapsed && selection.toString().trim()) return;
      event.preventDefault();
      const link = canonicalUrl(articleTrigger.dataset.newsOpen || articleTrigger.getAttribute('href') || '');
      if (!link) return;
      const card = articleTrigger.closest('[data-news-item]');
      const item = state.items.find((entry) => canonicalUrl(entry.link) === link) || {
        link,
        title: card?.querySelector('.news-title')?.textContent?.trim() || 'Article',
        source: card?.querySelector('.news-source')?.textContent?.trim() || '',
        publishedAt: '',
      };
      openArticleReader(item);
      return;
    }
    if (event.target.closest('[data-news-manage-feeds]')) {
      openFeedManager();
      return;
    }
    if (event.target.closest('[data-news-refresh], [data-news-retry]')) {
      loadNews({ manual: true });
      return;
    }
    const topicBtn = event.target.closest('[data-news-topic]');
    if (topicBtn) {
      state.topic = topicBtn.dataset.newsTopic;
      toolbarEl.querySelectorAll('[data-news-topic]').forEach((button) => {
        const active = button.dataset.newsTopic === state.topic;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', String(active));
      });
      const cachedTopic = state.items.some((item) => item.topic === state.topic);
      if (!cachedTopic && !state.loading) {
        if (isOffline()) {
          state.notice = 'You are offline. Connect to the internet to load this section.';
          renderContent();
        } else {
          state.notice = '';
          loadNews();
        }
      } else {
        renderContent();
      }
      contentEl.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const layoutBtn = event.target.closest('[data-news-layout]');
    if (layoutBtn) {
      const layout = normalizeLayout(layoutBtn.dataset.newsLayout);
      if (layout === state.layout) return;
      state.layout = layout;
      renderToolbar();
      renderContent();
      try {
        await store.saveSettings({ newsLayout: layout });
        toast(`${layout === 'cards' ? 'Cards' : layout === 'list' ? 'List' : 'Grid'} layout saved.`, { type: 'info', duration: 1600 });
      } catch (error) {
        toastError(error, 'Could not save the layout preference.');
      }
    }
  };

  const onChange = async (event) => {
    if (event.target.id === 'news-language-select') {
      const next = event.target.value;
      if (next === state.language) return;
      try {
        await store.saveSettings({ newsLanguage: next });
      } catch (error) {
        toastError(error, 'Could not save the language preference.');
      }
      return;
    }
    if (event.target.id === 'news-source-select') {
      const next = event.target.value || 'edition';
      if (next === state.source) return;
      try {
        await store.saveSettings({ newsActiveSource: next });
        applySettings();
        loadEdition();
        toast(`Source: ${sourceName()}`, { type: 'info', duration: 1800 });
      } catch (error) {
        toastError(error, 'Could not change the newspaper source.');
      }
    }
  };

  const onImageError = (event) => {
    const img = event.target;
    if (img?.tagName === 'IMG' && img.closest('.news-thumb')) img.remove();
  };

  const onSettingChange = (patch) => {
    if (!patch || typeof patch !== 'object') return;
    if ('newsAutoRefresh' in patch) startAutoRefresh();
    const relevant = 'newsCountry' in patch || 'newsLanguage' in patch || 'newsLayout' in patch
      || 'newsFeeds' in patch || 'newsActiveSource' in patch;
    if (!relevant) return;
    const previous = `${state.country}:${state.language}:${state.source}`;
    applySettings();
    const editionChanged = previous !== `${state.country}:${state.language}:${state.source}`;
    if (editionChanged) {
      state.topic = state.topic || 'top';
      loadEdition();
    } else {
      renderToolbar();
      renderContent();
    }
  };

  const onOnline = () => {
    if (!state.items.length || state.cached) {
      if (!state.loading) loadNews();
    } else { state.notice = ''; renderContent(); }
  };
  const onOffline = () => {
    if (state.items.length) {
      state.notice = 'You are offline. Showing saved headlines.';
      renderContent();
    }
  };
  const onVisibility = () => {
    if (document.visibilityState === 'visible' && store.setting('newsAutoRefresh') && !state.loading && !isOffline() && state.cached) loadNews();
  };

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('error', onImageError, true);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisibility);
  const unsubscribe = store.on('settings:changed', onSettingChange);

  applySettings();
  startAutoRefresh();
  loadEdition();

  return () => {
    state.requestSeq += 1;
    closeReader();
    clearInterval(searchInterval);
    unsubscribe();
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('error', onImageError, true);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
