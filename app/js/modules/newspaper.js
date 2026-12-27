/* ==========================================================================
   Taskio — modules/newspaper.js
   Newspaper reader backed by public RSS headlines.

   • Country is chosen in Settings; language is chosen in this section.
   • Grid, cards and list layouts, five topic filters and manual refresh.
   • Headlines are cached locally so the last edition is readable offline.
   • Links open the original source article; nothing is rewritten or stored
     beyond the local headline cache.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import { escapeHtml, fmtDateTime, fmtRelative } from '../core/utils.js';
import { toast, toastError } from '../core/ui.js';
import {
  NEWS_TOPICS, getNewsCountry, getNewsLanguage, fetchNews,
  saveNewsCache, loadNewsCache, canonicalUrl, dedupeNews, sortNews,
} from '../core/news.js';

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
  };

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
    toolbarEl.innerHTML = `
      <div class="news-toolbar card">
        <div class="news-edition">
          <span class="news-edition-name">${icon('globe', 14)} ${escapeHtml(country.name)}</span>
          <label class="news-lang-label" for="news-language-select">Edition
            <select class="select" id="news-language-select" aria-label="Language">
              ${country.languages.map((entry) => `<option value="${escapeHtml(entry.code)}" ${entry.code === language.code ? 'selected' : ''}>${escapeHtml(entry.label)}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="news-topics" role="tablist" aria-label="News topics">
          ${NEWS_TOPICS.map((topic) => `<button class="chip ${state.topic === topic.id ? 'is-active' : ''}" data-news-topic="${topic.id}" role="tab" aria-selected="${state.topic === topic.id}">${escapeHtml(topic.label)}</button>`).join('')}
        </div>
        <div class="news-layouts segmented" role="group" aria-label="Layout">
          ${LAYOUTS.map((layout) => `<button data-news-layout="${layout.id}" class="${state.layout === layout.id ? 'is-active' : ''}" aria-pressed="${state.layout === layout.id}" title="${layout.label} layout">${icon(layout.icon, 13)} <span>${layout.label}</span></button>`).join('')}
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
    return `<a class="news-open" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Read article ${icon('external-link', 12)}</a>`;
  };

  const articleMarkup = (item) => {
    const link = canonicalUrl(item.link);
    if (!link) return '';
    const source = escapeHtml(item.source || 'Google News');
    const topic = topicLabel(item.topic);
    const title = escapeHtml(item.title || 'Untitled story');
    const summary = escapeHtml(item.summary || '');
    if (state.layout === 'list') {
      return `<article class="news-item news-row" data-news-item>
        <a class="news-thumb news-row-thumb" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true">
          <span class="news-thumb-fallback">${icon('newspaper', 22)}</span>
          ${/^https?:\/\//i.test(item.image || '') ? `<img src="${escapeHtml(item.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ''}
        </a>
        <div class="news-row-body">
          <div class="news-meta">
            <span class="news-source">${source}</span>
            ${item.publishedAt ? `<span class="news-dot">·</span>${dateMarkup(item)}` : ''}
            <span class="badge badge-neutral news-topic-badge">${escapeHtml(topic)}</span>
          </div>
          <h3 class="news-title"><a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${title}</a></h3>
          ${summary ? `<p class="news-summary">${summary}</p>` : ''}
          <div class="news-foot">${articleLink(item)}</div>
        </div>
      </article>`;
    }
    const rich = state.layout === 'cards';
    return `<article class="news-item news-card ${rich ? 'news-card-rich' : ''}" data-news-item>
      <a class="news-thumb news-card-thumb" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true">
        <span class="news-thumb-fallback">${icon('newspaper', rich ? 34 : 26)}</span>
        ${/^https?:\/\//i.test(item.image || '') ? `<img src="${escapeHtml(item.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ''}
      </a>
      <div class="news-card-body">
        <div class="news-meta">
          <span class="news-source">${source}</span>
          ${item.publishedAt ? `<span class="news-dot">·</span>${dateMarkup(item)}` : ''}
        </div>
        <h3 class="news-title"><a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${title}</a></h3>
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
          <p>Refresh to fetch the latest stories for ${escapeHtml(countryMeta().name)} (${escapeHtml(languageMeta().label)}).</p>
          <button class="btn btn-primary btn-sm" data-news-refresh>${icon('refresh', 14)} Load headlines</button>
        </div></div>`;
      updateRefreshButton();
      return;
    }

    const layoutClass = state.layout === 'cards' ? 'news-cards' : state.layout === 'list' ? 'news-list' : 'news-grid';
    contentEl.innerHTML = `
      <div class="news-meta-bar">
        <span class="tiny subtle">${escapeHtml(countryMeta().name)} · ${escapeHtml(languageMeta().label)} · ${items.length} ${items.length === 1 ? 'story' : 'stories'}${state.fetchedAt ? ` · Updated ${escapeHtml(fmtRelative(state.fetchedAt))}` : ''}</span>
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
    // Invalidate any in-flight request for the previous edition/language.
    state.requestSeq += 1;
    state.loading = false;
    const cached = loadNewsCache(state.country, state.language);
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
    state.loading = true;
    state.error = '';
    state.notice = '';
    renderContent();
    try {
      const result = await fetchNews({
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
      saveNewsCache(country, language, { ...result, items: merged });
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

  /* -------------------------------- events -------------------------------- */

  const onClick = async (event) => {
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
    if (event.target.id !== 'news-language-select') return;
    const next = event.target.value;
    if (next === state.language) return;
    try {
      await store.saveSettings({ newsLanguage: next });
    } catch (error) {
      toastError(error, 'Could not save the language preference.');
    }
  };

  const onImageError = (event) => {
    const img = event.target;
    if (img?.tagName === 'IMG' && img.closest('.news-thumb')) img.remove();
  };

  const onSettingChange = (patch) => {
    if (!patch || typeof patch !== 'object') return;
    if ('newsAutoRefresh' in patch) startAutoRefresh();
    const relevant = 'newsCountry' in patch || 'newsLanguage' in patch || 'newsLayout' in patch;
    if (!relevant) return;
    const previous = `${state.country}:${state.language}`;
    applySettings();
    const editionChanged = previous !== `${state.country}:${state.language}`;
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
