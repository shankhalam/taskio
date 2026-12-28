/* ==========================================================================
   Taskio — modules/music.js
   Music Player: public internet radio streams plus official YouTube embeds.

   • Radio plays directly from public stream URLs (curated stations, search
     via the community Radio Browser directory, or your own stream URL).
   • YouTube uses the official embedded player. YouTube's official API does
     not allow audio-only/background playback, so the player remains mounted
     in a tiny transparent hidden area behind a compact Taskio Ads panel while
     audio plays. Taskio never extracts, downloads or stores copyrighted audio.
   • Audio is streamed only. Nothing is recorded or saved to disk.
   ========================================================================== */

import { store } from '../core/store.js';
import { icon } from '../core/icons.js';
import { escapeHtml, local, debounce, truncate } from '../core/utils.js';
import { toast } from '../core/ui.js';

export const CURATED_STATIONS = [
  { id: 'soma-groove-salad', name: 'Groove Salad', genre: 'Ambient downtempo', country: 'SomaFM', url: 'https://ice1.somafm.com/groovesalad-128-mp3', homepage: 'https://somafm.com/groovesalad/' },
  { id: 'soma-drone-zone', name: 'Drone Zone', genre: 'Atmospheric ambient', country: 'SomaFM', url: 'https://ice1.somafm.com/dronezone-128-mp3', homepage: 'https://somafm.com/dronezone/' },
  { id: 'soma-defcon', name: 'DEF CON Radio', genre: 'Electronic / hacker', country: 'SomaFM', url: 'https://ice1.somafm.com/defcon-128-mp3', homepage: 'https://somafm.com/defcon/' },
  { id: 'soma-secret-agent', name: 'Secret Agent', genre: 'Spy jazz / lounge', country: 'SomaFM', url: 'https://ice1.somafm.com/secretagent-128-mp3', homepage: 'https://somafm.com/secretagent/' },
  { id: 'soma-indie-pop', name: 'Indie Pop Rocks!', genre: 'Indie pop', country: 'SomaFM', url: 'https://ice1.somafm.com/indiepop-128-mp3', homepage: 'https://somafm.com/indiepop/' },
  { id: 'soma-u80s', name: 'Underground 80s', genre: '80s new wave', country: 'SomaFM', url: 'https://ice1.somafm.com/u80s-128-mp3', homepage: 'https://somafm.com/u80s/' },
  { id: 'soma-lush', name: 'Lush', genre: 'Dream pop / shoegaze', country: 'SomaFM', url: 'https://ice1.somafm.com/lush-128-mp3', homepage: 'https://somafm.com/lush/' },
  { id: 'soma-metal', name: 'Metal Detector', genre: 'Heavy metal', country: 'SomaFM', url: 'https://ice1.somafm.com/metal-128-mp3', homepage: 'https://somafm.com/metal/' },
  { id: 'radio-paradise', name: 'Radio Paradise', genre: 'Eclectic rock / world', country: 'Independent', url: 'https://stream.radioparadise.com/mp3-128', homepage: 'https://radioparadise.com/' },
];

const YT_PLAYLIST_KEY = 'music:yt-playlist';
const CUSTOM_STATIONS_KEY = 'music:custom-stations';
const RADIO_BROWSER_API = 'https://de1.api.radio-browser.info/json/stations/search';

/** Extract a YouTube video ID from common URL formats or a bare ID. */
export function parseYouTubeId(input) {
  const value = String(input || '').trim();
  if (!value) return '';
  if (/^[a-zA-Z0-9_-]{11}$/.test(value)) return value;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    const host = url.hostname.replace(/^www\.|^m\./i, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0] || '';
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : '';
    }
    if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'music.youtube.com') {
      const queryId = url.searchParams.get('v');
      if (queryId && /^[a-zA-Z0-9_-]{11}$/.test(queryId)) return queryId;
      const parts = url.pathname.split('/').filter(Boolean);
      if (['embed', 'shorts', 'live', 'v'].includes(parts[0]) && /^[a-zA-Z0-9_-]{11}$/.test(parts[1] || '')) return parts[1];
    }
  } catch { /* not a URL */ }
  return '';
}

function loadCustomStations() {
  const saved = local.get(CUSTOM_STATIONS_KEY, []);
  if (!Array.isArray(saved)) return [];
  return saved.filter((station) => station && station.id && station.name && /^https?:\/\//i.test(station.url || ''))
    .map((station) => ({ ...station, custom: true }));
}

function saveCustomStations(list) {
  local.set(CUSTOM_STATIONS_KEY, list.map(({ id, name, genre, country, url, homepage, custom }) => ({ id, name, genre, country, url, homepage, custom })));
}

function loadYtPlaylist() {
  const saved = local.get(YT_PLAYLIST_KEY, []);
  if (!Array.isArray(saved)) return [];
  return saved.filter((item) => item && /^[a-zA-Z0-9_-]{11}$/.test(item.id || '')).slice(0, 40);
}

function saveYtPlaylist(list) {
  local.set(YT_PLAYLIST_KEY, list.slice(0, 40).map(({ id, title, author }) => ({ id, title, author })));
}

function fmtClock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, '0');
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}:${String(m % 60).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export async function renderMusic(view) {
  const root = document.createElement('div');
  root.className = 'view-inner';
  view.append(root);

  const state = {
    tab: 'radio',
    customStations: loadCustomStations(),
    radioIndex: 0,
    radioStatus: 'idle',
    radioError: '',
    radioPlaying: false,
    radioTime: 0,
    radioDuration: NaN,
    searchResults: [],
    searchStatus: 'idle',
    searchError: '',
    ytPlaylist: loadYtPlaylist(),
    ytIndex: 0,
    ytPlaying: false,
    ytLoadedId: '',
    ytStatus: 'idle',
    ytError: '',
    ytTime: 0,
    ytDuration: 0,
    ytTitle: '',
    ytAuthor: '',
    ytVolume: Number(store.setting('musicVolume') ?? 0.8),
    ytMuted: false,
    searchTimer: null,
    searchSeq: 0,
  };
  if (!Number.isFinite(state.ytVolume)) state.ytVolume = 0.8;
  state.ytVolume = Math.min(1, Math.max(0, state.ytVolume));
  let ytLastVolume = state.ytVolume || 0.8;

  const stations = () => [...state.customStations, ...CURATED_STATIONS];
  const currentStation = () => stations()[state.radioIndex] || stations()[0];
  const currentYt = () => state.ytPlaylist[state.ytIndex] || null;

  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-text">
        <div class="page-eyebrow">${icon('music', 13)} Entertainment</div>
        <h1>Music Player</h1>
        <p class="page-sub">Stream public internet radio and YouTube in one place. Audio is streamed live — never downloaded or stored.</p>
      </div>
      <div class="page-actions">
        <div class="segmented" role="tablist" aria-label="Player type">
          <button role="tab" data-music-tab="radio" class="is-active" aria-selected="true">${icon('radio', 14)} Radio</button>
          <button role="tab" data-music-tab="youtube" aria-selected="false">${icon('play', 14)} YouTube</button>
        </div>
      </div>
    </div>

    <div class="music-layout">
      <section class="card music-player-card">
        <div data-music-panel="radio">
          <div class="music-art" id="radio-art">${icon('radio', 52)}</div>
          <div class="music-now">
            <div class="music-eyebrow">Internet radio</div>
            <h2 id="radio-title">Choose a station</h2>
            <p id="radio-sub" class="muted small"></p>
            <div class="music-status" id="radio-status" role="status"></div>
            <div class="music-error" id="radio-error" role="alert" hidden></div>
          </div>
          <div class="music-seek">
            <span id="radio-current">0:00</span>
            <input type="range" id="radio-seek" min="0" max="100" value="0" step="1" disabled aria-label="Seek radio stream" />
            <span id="radio-duration">LIVE</span>
          </div>
          <div class="music-controls">
            <button class="icon-btn" data-action="radio-prev" aria-label="Previous station" title="Previous station">${icon('skip-back', 20)}</button>
            <button class="btn btn-primary music-play" id="radio-play-btn" data-action="radio-toggle" aria-label="Play radio">${icon('play', 22)}</button>
            <button class="icon-btn" data-action="radio-next" aria-label="Next station" title="Next station">${icon('skip-forward', 20)}</button>
          </div>
          <div class="music-volume">
            <button class="icon-btn" id="radio-mute-btn" data-action="radio-mute" aria-label="Mute radio">${icon('volume-2', 18)}</button>
            <input type="range" id="radio-volume" min="0" max="1" step="0.01" value="${state.ytVolume}" aria-label="Radio volume" />
            <span class="tiny subtle" id="radio-volume-label">${Math.round(state.ytVolume * 100)}%</span>
          </div>
          <p class="hint music-note">${icon('info', 13)} Live streams can’t be seeked; recorded streams can. If a station is offline, try another one.</p>
        </div>

        <div data-music-panel="youtube" hidden>
          <div class="yt-stage" id="yt-stage">
            <div class="yt-placeholder" id="yt-placeholder">${icon('play', 42)}<strong>Paste a YouTube link to begin</strong><span>Playback stays inside the official embedded player.</span></div>
            <div id="yt-frame-host"></div>
            <div class="yt-ad-mask" id="yt-ad-mask" hidden aria-hidden="true">
              <span class="yt-ad-kicker">Audio mode</span>
              <strong>Taskio Ads</strong>
              <span class="yt-ad-note">Video hidden</span>
            </div>
          </div>
          <div class="music-now">
            <div class="music-eyebrow">YouTube · official embed</div>
            <h2 id="yt-title">Nothing playing</h2>
            <p id="yt-sub" class="muted small"></p>
            <div class="music-status" id="yt-status" role="status"></div>
            <div class="music-error" id="yt-error" role="alert" hidden></div>
          </div>
          <div class="music-seek">
            <span id="yt-current">0:00</span>
            <input type="range" id="yt-seek" min="0" max="100" value="0" step="1" disabled aria-label="Seek YouTube video" />
            <span id="yt-duration">0:00</span>
          </div>
          <div class="music-controls">
            <button class="icon-btn" data-action="yt-prev" aria-label="Previous video" title="Previous video">${icon('skip-back', 20)}</button>
            <button class="btn btn-primary music-play" id="yt-play-btn" data-action="yt-toggle" aria-label="Play video">${icon('play', 22)}</button>
            <button class="icon-btn" data-action="yt-next" aria-label="Next video" title="Next video">${icon('skip-forward', 20)}</button>
          </div>
          <div class="music-volume">
            <button class="icon-btn" id="yt-mute-btn" data-action="yt-mute" aria-label="Mute YouTube player">${icon('volume-2', 18)}</button>
            <input type="range" id="yt-volume" min="0" max="1" step="0.01" value="${state.ytVolume}" aria-label="YouTube volume" />
            <span class="tiny subtle" id="yt-volume-label">${Math.round(state.ytVolume * 100)}%</span>
          </div>
          <p class="hint music-note">${icon('info', 13)} Audio plays through YouTube’s official embedded player while the video stays mounted in a tiny hidden area and a compact Taskio Ads panel is shown. Taskio does not extract, download or store YouTube audio.</p>
        </div>
      </section>

      <section class="music-library">
        <div class="card music-library-card" data-music-panel="radio">
          <div class="card-head"><h3>Radio stations</h3><span class="tiny subtle">${stations().length} saved</span></div>
          <div class="card-body stack-sm">
            <div class="music-library-tools">
              <div class="field" style="margin:0">
                <label for="radio-search">Search stations</label>
                <div class="input-group">
                  <span class="ig-icon">${icon('search', 14)}</span>
                  <input class="input" id="radio-search" type="search" placeholder="Jazz, news, classical…" autocomplete="off" />
                </div>
                <span class="hint">Searches the public Radio Browser directory while online.</span>
              </div>
              <details class="music-add">
                <summary>${icon('plus', 14)} Add a stream URL</summary>
                <div class="stack-sm" style="margin-top:10px">
                  <div class="field"><label for="custom-station-name">Station name</label><input class="input" id="custom-station-name" placeholder="My station" maxlength="60" /></div>
                  <div class="field"><label for="custom-station-url">Stream URL</label><input class="input" id="custom-station-url" type="url" placeholder="https://…" autocomplete="off" /></div>
                  <button class="btn btn-sm btn-primary" data-action="add-station">${icon('plus', 14)} Add station</button>
                </div>
              </details>
            </div>
            <div id="radio-search-results" class="music-card-grid"></div>
            <div id="station-list" class="music-card-grid"></div>
          </div>
        </div>

        <div class="card music-library-card" data-music-panel="youtube" hidden>
          <div class="card-head"><h3>YouTube videos</h3><span class="tiny subtle">${state.ytPlaylist.length} video${state.ytPlaylist.length === 1 ? '' : 's'}</span></div>
          <div class="card-body stack-sm">
            <div class="field" style="margin:0">
              <label for="yt-url">YouTube link or video ID</label>
              <div class="row" style="gap:6px">
                <input class="input" id="yt-url" placeholder="https://youtu.be/…" autocomplete="off" style="min-width:0" />
                <button class="btn btn-sm btn-primary" data-action="add-yt">${icon('plus', 14)} Add</button>
              </div>
              <span class="hint">Playback uses the official YouTube embed; videos must be public or embeddable.</span>
            </div>
            <div id="yt-list" class="music-card-grid"></div>
          </div>
        </div>
      </section>
    </div>`;

  const $id = (id) => root.querySelector(`#${id}`);
  const stationListEl = $id('station-list');
  const searchResultsEl = $id('radio-search-results');
  const ytListEl = $id('yt-list');
  const ytStage = $id('yt-stage');
  const ytFrameHost = $id('yt-frame-host');
  const ytPlaceholder = $id('yt-placeholder');
  const ytAdMask = $id('yt-ad-mask');

  /* -------------------------------- Radio DOM ------------------------------ */

  function renderStationList() {
    const list = stations();
    if (!stationListEl) return;
    stationListEl.innerHTML = list.map((station, index) => {
      const active = index === state.radioIndex;
      return `<div class="music-card ${active ? 'is-active' : ''}">
        <button class="music-card-btn ${active ? 'is-active' : ''}" data-station-index="${index}" aria-pressed="${active}">
          <span class="music-card-icon">${icon(active ? 'volume-2' : 'radio', 18)}</span>
          <span class="music-card-text"><strong>${escapeHtml(station.name)}</strong><span>${escapeHtml([station.genre, station.country].filter(Boolean).join(' · ') || 'Stream')}</span></span>
        </button>
        ${station.custom ? `<button class="icon-btn sm music-card-remove" data-remove-station="${escapeHtml(station.id)}" aria-label="Remove ${escapeHtml(station.name)}" title="Remove">${icon('x', 12)}</button>` : ''}
      </div>`;
    }).join('');
    const count = root.querySelector('[data-music-panel="radio"] .card-head .tiny');
    if (count) count.textContent = `${list.length} saved`;
  }

  function renderSearchResults() {
    if (!searchResultsEl) return;
    if (state.searchStatus === 'loading') {
      searchResultsEl.innerHTML = `<div class="music-search-note"><span class="spinner" style="width:12px;height:12px"></span> Searching stations…</div>`;
    } else if (state.searchStatus === 'error') {
      searchResultsEl.innerHTML = `<div class="music-error" role="alert">${escapeHtml(state.searchError)}</div>`;
    } else if (state.searchStatus === 'done' && !state.searchResults.length) {
      searchResultsEl.innerHTML = `<div class="music-search-note">No stations matched that search.</div>`;
    } else if (state.searchResults.length) {
      searchResultsEl.innerHTML = `<div class="music-search-head">Search results</div>${state.searchResults.map((station, index) => `
        <div class="music-card">
          <button class="music-card-btn" data-play-result="${index}">
            <span class="music-card-icon">${icon('plus', 16)}</span>
            <span class="music-card-text"><strong>${escapeHtml(station.name)}</strong><span>${escapeHtml([station.genre, station.country].filter(Boolean).join(' · ') || 'Stream')}</span></span>
          </button>
        </div>`).join('')}`;
    } else {
      searchResultsEl.innerHTML = '';
    }
  }

  function renderRadioMeta() {
    const station = currentStation();
    if (!station) return;
    $id('radio-title').textContent = station.name;
    $id('radio-sub').textContent = [station.genre, station.country].filter(Boolean).join(' · ') || 'Internet stream';
    const statusText = {
      idle: 'Ready to play', loading: 'Connecting…', playing: 'Playing live', paused: 'Paused', buffering: 'Buffering…', error: 'Playback error', ended: 'Stream ended',
    }[state.radioStatus] || '';
    const statusEl = $id('radio-status');
    if (statusEl) statusEl.textContent = statusText;
    const errorEl = $id('radio-error');
    if (errorEl) {
      errorEl.hidden = !state.radioError;
      errorEl.textContent = state.radioError || '';
    }
    $id('radio-play-btn').innerHTML = icon(state.radioPlaying ? 'pause' : 'play', 22);
    $id('radio-play-btn').setAttribute('aria-label', state.radioPlaying ? 'Pause radio' : 'Play radio');
    $id('radio-art').innerHTML = icon(state.radioPlaying ? 'volume-2' : 'radio', 52);
    $id('radio-art').classList.toggle('is-playing', state.radioPlaying);
    const listButtons = stationListEl?.querySelectorAll('[data-station-index]') || [];
    listButtons.forEach((button) => {
      const active = Number(button.dataset.stationIndex) === state.radioIndex;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
      button.closest('.music-card')?.classList.toggle('is-active', active);
      const cardIcon = button.querySelector('.music-card-icon');
      if (cardIcon) cardIcon.innerHTML = icon(active ? 'volume-2' : 'radio', 18);
    });
  }

  function updateRadioProgress() {
    const seek = $id('radio-seek');
    if (!seek) return;
    const finite = Number.isFinite(state.radioDuration) && state.radioDuration > 0;
    seek.disabled = !finite;
    seek.max = finite ? String(Math.floor(state.radioDuration)) : '100';
    seek.value = finite ? String(Math.min(Math.floor(state.radioTime), Math.floor(state.radioDuration))) : '0';
    $id('radio-current').textContent = finite ? fmtClock(state.radioTime) : 'LIVE';
    $id('radio-duration').textContent = finite ? fmtClock(state.radioDuration) : 'LIVE';
  }

  function updateRadioVolumeUI() {
    const volumeSlider = $id('radio-volume');
    const volumeLabel = $id('radio-volume-label');
    if (volumeSlider) volumeSlider.value = String(state.ytVolume);
    if (volumeLabel) volumeLabel.textContent = `${Math.round(state.ytVolume * 100)}%`;
    const btn = $id('radio-mute-btn');
    if (btn) {
      btn.innerHTML = icon(state.ytVolume === 0 ? 'volume-x' : 'volume-2', 18);
      btn.setAttribute('aria-label', state.ytVolume === 0 ? 'Unmute radio' : 'Mute radio');
    }
    if (audio) audio.volume = state.ytVolume;
  }

  /* -------------------------------- Audio ---------------------------------- */

  let audio = null;
  let switchingStation = false;

  function ensureAudio() {
    if (audio) return audio;
    audio = document.createElement('audio');
    audio.preload = 'none';
    audio.volume = state.ytVolume;
    audio.addEventListener('playing', () => {
      state.radioPlaying = true;
      state.radioStatus = 'playing';
      state.radioError = '';
      renderRadioMeta();
      updateMediaSession('radio');
    });
    audio.addEventListener('pause', () => {
      if (switchingStation) return;
      state.radioPlaying = false;
      if (state.radioStatus === 'playing') state.radioStatus = 'paused';
      renderRadioMeta();
      updateMediaSession('radio');
    });
    audio.addEventListener('waiting', () => {
      if (!state.radioPlaying) return;
      state.radioStatus = 'buffering';
      renderRadioMeta();
    });
    audio.addEventListener('loadstart', () => {
      state.radioStatus = 'loading';
      renderRadioMeta();
    });
    audio.addEventListener('loadedmetadata', () => {
      state.radioDuration = audio.duration;
      updateRadioProgress();
    });
    audio.addEventListener('durationchange', () => {
      state.radioDuration = audio.duration;
      updateRadioProgress();
    });
    audio.addEventListener('timeupdate', () => {
      state.radioTime = audio.currentTime || 0;
      if (!audio.paused) state.radioPlaying = true;
      updateRadioProgress();
    });
    audio.addEventListener('ended', () => {
      state.radioPlaying = false;
      state.radioStatus = 'ended';
      renderRadioMeta();
    });
    audio.addEventListener('error', () => {
      const code = audio.error?.code;
      const reason = code === 1 ? 'Playback was aborted.' : code === 2 ? 'A network error interrupted the stream.' : code === 3 ? 'The stream could not be decoded.' : code === 4 ? 'This station’s stream is unavailable or does not allow browser playback.' : 'The stream could not be played.';
      state.radioError = `${reason} Try another station.`;
      state.radioStatus = 'error';
      state.radioPlaying = false;
      renderRadioMeta();
    });
    return audio;
  }

  function stopRadio({ keepStatus = false } = {}) {
    if (!audio) return;
    switchingStation = true;
    try { audio.pause(); } catch { /* ignore */ }
    audio.removeAttribute('src');
    try { audio.load(); } catch { /* ignore */ }
    switchingStation = false;
    state.radioPlaying = false;
    state.radioTime = 0;
    state.radioDuration = NaN;
    if (!keepStatus) { state.radioStatus = 'idle'; state.radioError = ''; }
    renderRadioMeta();
    updateRadioProgress();
  }

  function selectStation(index, { autoplay = true } = {}) {
    const list = stations();
    if (!list.length) return;
    if (state.tab === 'youtube') pauseYouTube();
    stopRadio({ keepStatus: true });
    state.radioIndex = ((Number(index) % list.length) + list.length) % list.length;
    state.radioStatus = 'idle';
    state.radioError = '';
    renderRadioMeta();
    renderStationList();
    updateRadioProgress();
    if (autoplay) playRadio();
    const station = currentStation();
    if (station) store.saveSettings({ musicLastStation: station.id }, { silent: true }).catch(() => {});
  }

  function playRadio() {
    const station = currentStation();
    if (!station) return;
    const player = ensureAudio();
    if (!player.getAttribute('src') || player.dataset.stationId !== station.id) {
      switchingStation = true;
      player.pause();
      player.dataset.stationId = station.id;
      player.src = station.url;
      player.load();
      switchingStation = false;
    }
    player.volume = state.ytVolume;
    state.radioStatus = 'loading';
    state.radioError = '';
    renderRadioMeta();
    const promise = player.play();
    if (promise?.catch) {
      promise.catch((error) => {
        if (error?.name === 'AbortError') return;
        state.radioError = error?.name === 'NotAllowedError'
          ? 'Your browser blocked playback. Press Play again to allow audio.'
          : `${error?.message || 'This stream could not be played.'} Try another station.`;
        state.radioStatus = 'error';
        state.radioPlaying = false;
        renderRadioMeta();
      });
    }
  }

  function toggleRadio() {
    if (state.radioPlaying || state.radioStatus === 'loading' || state.radioStatus === 'buffering') {
      if (audio) { try { audio.pause(); } catch { /* ignore */ } }
      state.radioPlaying = false;
      state.radioStatus = 'paused';
      renderRadioMeta();
    } else {
      playRadio();
    }
  }

  /* -------------------------------- YouTube -------------------------------- */

  let ytIframe = null;
  let ytInfoTimer = null;

  function renderYtList() {
    if (!ytListEl) return;
    if (!state.ytPlaylist.length) {
      ytListEl.innerHTML = `<div class="music-search-note">No videos yet. Paste a YouTube link above to start your playlist.</div>`;
      return;
    }
    ytListEl.innerHTML = state.ytPlaylist.map((item, index) => {
      const active = index === state.ytIndex;
      return `<div class="music-card ${active ? 'is-active' : ''}">
        <button class="music-card-btn ${active ? 'is-active' : ''}" data-yt-index="${index}" aria-pressed="${active}">
          <span class="music-card-icon">${icon('play', 16)}</span>
          <span class="music-card-text"><strong>${escapeHtml(item.title || `YouTube · ${item.id}`)}</strong><span>${escapeHtml(item.author || item.id)}</span></span>
        </button>
        <button class="icon-btn sm music-card-remove" data-yt-remove="${index}" aria-label="Remove video" title="Remove">${icon('x', 12)}</button>
      </div>`;
    }).join('');
    const count = root.querySelector('[data-music-panel="youtube"] .card-head .tiny');
    if (count) count.textContent = `${state.ytPlaylist.length} video${state.ytPlaylist.length === 1 ? '' : 's'}`;
  }

  function renderYtMeta() {
    if (!$id('yt-title')) return;
    const item = currentYt();
    $id('yt-title').textContent = state.ytTitle || item?.title || (item ? `YouTube video · ${item.id}` : 'Nothing playing');
    $id('yt-sub').textContent = state.ytAuthor || item?.author || (item ? 'Official YouTube embed' : 'Add a link from the playlist panel.');
    const statusText = {
      idle: 'Ready to play', loading: 'Loading embedded player…', playing: 'Playing in embedded player', paused: 'Paused', buffering: 'Buffering…', ended: 'Video ended', error: 'Playback error',
    }[state.ytStatus] || '';
    $id('yt-status').textContent = statusText;
    const errorEl = $id('yt-error');
    errorEl.hidden = !state.ytError;
    errorEl.textContent = state.ytError || '';
    $id('yt-play-btn').innerHTML = icon(state.ytPlaying ? 'pause' : 'play', 22);
    $id('yt-play-btn').setAttribute('aria-label', state.ytPlaying ? 'Pause video' : 'Play video');
    const seek = $id('yt-seek');
    const finite = state.ytDuration > 0 && Number.isFinite(state.ytDuration);
    seek.disabled = !finite;
    seek.max = finite ? String(Math.floor(state.ytDuration)) : '100';
    seek.value = finite ? String(Math.min(Math.floor(state.ytTime), Math.floor(state.ytDuration))) : '0';
    $id('yt-current').textContent = fmtClock(state.ytTime);
    $id('yt-duration').textContent = finite ? fmtClock(state.ytDuration) : '0:00';
    const volumeSlider = $id('yt-volume');
    if (volumeSlider) volumeSlider.value = String(state.ytVolume);
    $id('yt-volume-label').textContent = `${Math.round(state.ytVolume * 100)}%`;
    $id('yt-mute-btn').innerHTML = icon(state.ytVolume === 0 ? 'volume-x' : 'volume-2', 18);
    ytListEl?.querySelectorAll('[data-yt-index]').forEach((button) => {
      const active = Number(button.dataset.ytIndex) === state.ytIndex;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
      button.closest('.music-card')?.classList.toggle('is-active', active);
    });
  }

  function postYt(func, args = []) {
    try {
      ytIframe?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), 'https://www.youtube-nocookie.com');
    } catch { /* iframe may not be ready yet */ }
  }

  function sendYtListening() {
    try {
      ytIframe?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 'taskio-yt', channel: 'widget' }), 'https://www.youtube-nocookie.com');
    } catch { /* ignore */ }
  }

  function destroyYtIframe() {
    clearInterval(ytInfoTimer);
    ytInfoTimer = null;
    if (ytIframe) {
      try { ytIframe.src = 'about:blank'; } catch { /* ignore */ }
      ytIframe.remove();
      ytIframe = null;
    }
    if (ytAdMask) ytAdMask.hidden = true;
    ytStage?.classList.remove('is-active');
    state.ytLoadedId = '';
    state.ytPlaying = false;
  }

  function pauseYouTube() {
    if (ytIframe) postYt('pauseVideo');
    state.ytPlaying = false;
    if (state.ytStatus === 'playing') state.ytStatus = 'paused';
    renderYtMeta();
  }

  function loadYouTube(index, { autoplay = true } = {}) {
    if (!state.ytPlaylist.length) return;
    state.ytIndex = ((Number(index) % state.ytPlaylist.length) + state.ytPlaylist.length) % state.ytPlaylist.length;
    const item = currentYt();
    if (!item) return;
    if (state.tab === 'radio') stopRadio();
    destroyYtIframe();
    state.ytTitle = item.title || '';
    state.ytAuthor = item.author || '';
    state.ytTime = 0;
    state.ytDuration = 0;
    state.ytError = '';
    state.ytStatus = 'loading';
    renderYtMeta();
    renderYtList();

    ytPlaceholder.hidden = true;
    const origin = encodeURIComponent(location.origin || 'null');
    const iframe = document.createElement('iframe');
    iframe.className = 'yt-frame';
    iframe.title = `YouTube player: ${item.title || item.id}`;
    iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(item.id)}?enablejsapi=1&playsinline=1&rel=0&modestbranding=1&autoplay=0&origin=${origin}`;
    iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    iframe.setAttribute('allowfullscreen', '');
    iframe.setAttribute('tabindex', '-1');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    iframe.addEventListener('load', () => {
      if (ytIframe !== iframe) return;
      sendYtListening();
      postYt('setVolume', [Math.round(state.ytVolume * 100)]);
      if (autoplay && state.tab === 'youtube' && state.ytLoadedId === item.id) {
        // Ask the official player to start; its infoDelivery messages confirm
        // the real play/pause state (autoplay can be blocked by the browser).
        postYt('playVideo');
      }
      // Poll for metadata/time updates when the embed's infoDelivery is quiet.
      let ticks = 0;
      ytInfoTimer = setInterval(() => {
        if (!ytIframe) return;
        ticks += 1;
        if (ticks % 2 === 0) sendYtListening();
        if (state.ytPlaying && state.ytDuration > 0) {
          state.ytTime = Math.min(state.ytDuration, state.ytTime + 1);
          renderYtMeta();
        }
      }, 1000);
    });
    ytFrameHost.append(iframe);
    ytIframe = iframe;
    if (ytAdMask) ytAdMask.hidden = false;
    ytStage?.classList.add('is-active');
    state.ytLoadedId = item.id;
    const fallback = $id('yt-fallback');
    if (fallback) fallback.href = `https://www.youtube.com/watch?v=${encodeURIComponent(item.id)}`;
    fetchYouTubeMeta(item.id);
  }

  async function fetchYouTubeMeta(id) {
    try {
      const response = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`);
      if (!response.ok) return;
      const meta = await response.json();
      const item = state.ytPlaylist.find((entry) => entry.id === id);
      if (!item) return;
      if (meta.title) item.title = meta.title;
      if (meta.author_name) item.author = meta.author_name;
      saveYtPlaylist(state.ytPlaylist);
      if (currentYt()?.id === id) {
        state.ytTitle = item.title || state.ytTitle;
        state.ytAuthor = item.author || state.ytAuthor;
      }
      renderYtList();
      renderYtMeta();
    } catch { /* title lookup is optional */ }
  }

  function addYouTube() {
    const input = $id('yt-url');
    if (!input) return;
    const raw = input.value.trim();
    const id = parseYouTubeId(raw);
    if (!id) {
      toast('Paste a valid YouTube link or 11-character video ID.', { type: 'warning' });
      input.focus();
      return;
    }
    let existingIndex = state.ytPlaylist.findIndex((item) => item.id === id);
    if (existingIndex === -1) {
      state.ytPlaylist.push({ id, title: '', author: '' });
      saveYtPlaylist(state.ytPlaylist);
      existingIndex = state.ytPlaylist.length - 1;
      fetchYouTubeMeta(id);
    } else {
      toast('That video is already in your playlist.', { type: 'info', duration: 1800 });
    }
    input.value = '';
    state.ytIndex = existingIndex;
    renderYtList();
    loadYouTube(existingIndex, { autoplay: true });
  }

  function toggleYouTube() {
    if (!state.ytPlaylist.length) { toast('Add a YouTube link first.', { type: 'info' }); return; }
    if (!ytIframe || state.ytLoadedId !== currentYt()?.id) {
      loadYouTube(state.ytIndex, { autoplay: true });
      return;
    }
    if (state.ytPlaying) {
      postYt('pauseVideo');
      state.ytPlaying = false;
      state.ytStatus = 'paused';
    } else {
      postYt('playVideo');
      state.ytPlaying = true;
      state.ytStatus = 'playing';
    }
    renderYtMeta();
  }

  function onYouTubeMessage(event) {
    if (!/^https:\/\/(www\.)?(youtube\.com|youtube-nocookie\.com)$/i.test(event.origin || '')) return;
    if (ytIframe && event.source && event.source !== ytIframe.contentWindow) return;
    let data = event.data;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch { return; }
    }
    if (!data || typeof data !== 'object') return;
    const info = data.info;
    if (!info || typeof info !== 'object') return;
    if (typeof info.playerState === 'number') {
      const map = { 0: 'ended', 1: 'playing', 2: 'paused', 3: 'buffering', 5: 'idle' };
      const next = map[info.playerState] || state.ytStatus;
      if (next === 'ended') { state.ytPlaying = false; state.ytStatus = 'ended'; state.ytTime = state.ytDuration || state.ytTime; }
      else { state.ytStatus = next; state.ytPlaying = next === 'playing' || next === 'buffering'; }
    }
    if (typeof info.currentTime === 'number') state.ytTime = info.currentTime;
    if (typeof info.duration === 'number' && info.duration > 0) state.ytDuration = info.duration;
    if (info.videoData && typeof info.videoData === 'object') {
      if (info.videoData.title) state.ytTitle = info.videoData.title;
      if (info.videoData.author) state.ytAuthor = info.videoData.author;
      const item = currentYt();
      if (item) {
        if (state.ytTitle && !item.title) item.title = state.ytTitle;
        if (state.ytAuthor && !item.author) item.author = state.ytAuthor;
      }
    }
    if (typeof info.errorCode === 'string' || typeof info.errorCode === 'number') {
      const code = String(info.errorCode);
      state.ytError = code === '153'
        ? 'YouTube could not verify the embedded player in this app (error 153). Check your connection and try again.'
        : 'This video could not be played in the embedded player. It may be private, age-restricted or not embeddable.';
      state.ytStatus = 'error';
      state.ytPlaying = false;
    }
    renderYtMeta();
    renderYtList();
  }

  /* ---------------------------- Media Session ------------------------------ */

  function updateMediaSession(kind) {
    if (!('mediaSession' in navigator)) return;
    try {
      if (kind === 'radio') {
        const station = currentStation();
        if (!station) return;
        navigator.mediaSession.metadata = new MediaMetadata({
          title: station.name,
          artist: station.genre || 'Internet radio',
          album: station.country || 'Radio',
        });
        const playing = state.radioPlaying;
        try {
          navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
          navigator.mediaSession.setActionHandler('play', () => playRadio());
          navigator.mediaSession.setActionHandler('pause', () => { state.radioPlaying = false; state.radioStatus = 'paused'; audio?.pause(); renderRadioMeta(); });
          navigator.mediaSession.setActionHandler('previoustrack', () => selectStation(state.radioIndex - 1));
          navigator.mediaSession.setActionHandler('nexttrack', () => selectStation(state.radioIndex + 1));
        } catch { /* action handlers are optional */ }
      } else {
        const item = currentYt();
        if (!item) return;
        navigator.mediaSession.metadata = new MediaMetadata({ title: state.ytTitle || item.id, artist: state.ytAuthor || 'YouTube' });
        try { navigator.mediaSession.playbackState = state.ytPlaying ? 'playing' : 'paused'; } catch { /* ignore */ }
      }
    } catch { /* media session is optional */ }
  }

  /* ------------------------------ Radio search ----------------------------- */

  async function searchStations(query) {
    const q = query.trim();
    state.searchSeq += 1;
    const seq = state.searchSeq;
    if (!q) { state.searchResults = []; state.searchStatus = 'idle'; state.searchError = ''; renderSearchResults(); return; }
    state.searchStatus = 'loading';
    state.searchError = '';
    renderSearchResults();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 9000) : null;
    try {
      const url = `${RADIO_BROWSER_API}?limit=18&hidebroken=true&order=clickcount&reverse=true&name=${encodeURIComponent(q)}`;
      const response = await fetch(url, { signal: controller?.signal, headers: { Accept: 'application/json' } });
      if (seq !== state.searchSeq) return;
      if (!response.ok) throw new Error(`Radio Browser returned HTTP ${response.status}.`);
      const rows = await response.json();
      if (seq !== state.searchSeq) return;
      state.searchResults = (Array.isArray(rows) ? rows : [])
        .filter((row) => row && /^https?:\/\//i.test(row.url_resolved || row.url || ''))
        .map((row) => ({
          id: `rb-${row.stationuuid || row.changeuuid || Math.random().toString(36).slice(2)}`,
          name: (row.name || 'Unnamed station').trim(),
          genre: String(row.tags || '').split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 3).join(', '),
          country: row.country || row.countrycode || '',
          url: row.url_resolved || row.url,
          homepage: row.homepage || '',
          custom: true,
        }));
      state.searchStatus = 'done';
    } catch (error) {
      if (seq !== state.searchSeq) return;
      if (error?.name === 'AbortError') {
        state.searchStatus = 'error';
        state.searchError = 'The station search timed out. You can still use the built-in stations.';
      } else {
        state.searchStatus = 'error';
        state.searchError = `Station search is unavailable right now (${error?.message || 'network error'}). Built-in stations still work.`;
      }
    } finally {
      if (timer) clearTimeout(timer);
      if (seq === state.searchSeq) renderSearchResults();
    }
  }

  /* --------------------------------- Events -------------------------------- */

  const onSearchInput = debounce((value) => searchStations(value), 420);
  const onVolumeInput = (value) => {
    const volume = Math.min(1, Math.max(0, Number(value)));
    state.ytVolume = volume;
    if (volume > 0) ytLastVolume = volume;
    if (audio) audio.volume = volume;
    updateRadioVolumeUI();
    if (ytIframe) postYt('setVolume', [Math.round(volume * 100)]);
    renderYtMeta();
  };
  const saveVolume = debounce(() => store.saveSettings({ musicVolume: state.ytVolume }, { silent: true }).catch(() => {}), 400);

  const onInput = (event) => {
    const target = event.target;
    if (!target?.id) return;
    if (target.id === 'radio-search') onSearchInput(target.value);
    else if (target.id === 'radio-volume' || target.id === 'yt-volume') {
      onVolumeInput(target.value);
      saveVolume();
    } else if (target.id === 'radio-seek') {
      if (audio && Number.isFinite(audio.duration)) {
        audio.currentTime = Number(target.value);
        state.radioTime = Number(target.value);
        updateRadioProgress();
      }
    } else if (target.id === 'yt-seek') {
      if (ytIframe && state.ytDuration > 0) {
        const time = Number(target.value);
        postYt('seekTo', [time, true]);
        state.ytTime = time;
        renderYtMeta();
      }
    }
  };

  const onChange = (event) => {
    if (event.target?.id === 'yt-seek' && ytIframe && state.ytDuration > 0) {
      postYt('seekTo', [Number(event.target.value), true]);
    }
  };

  const onClick = (event) => {
    const tab = event.target.closest('[data-music-tab]');
    if (tab) {
      const next = tab.dataset.musicTab;
      if (next === state.tab) return;
      state.tab = next;
      if (next === 'youtube') stopRadio();
      else pauseYouTube();
      root.querySelectorAll('[data-music-tab]').forEach((button) => {
        const active = button.dataset.musicTab === next;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', String(active));
      });
      root.querySelectorAll('[data-music-panel]').forEach((panel) => { panel.hidden = panel.dataset.musicPanel !== next; });
      if (next === 'youtube') renderYtMeta();
      else renderRadioMeta();
      return;
    }

    const removeStation = event.target.closest('[data-remove-station]');
    if (removeStation) {
      const id = removeStation.dataset.removeStation;
      const activeId = currentStation()?.id;
      state.customStations = state.customStations.filter((station) => station.id !== id);
      saveCustomStations(state.customStations);
      const nextIndex = stations().findIndex((station) => station.id === activeId);
      if (nextIndex >= 0) {
        state.radioIndex = nextIndex;
      } else {
        stopRadio();
        state.radioIndex = 0;
      }
      state.radioIndex = Math.max(0, Math.min(state.radioIndex, stations().length - 1));
      renderStationList();
      renderRadioMeta();
      updateRadioProgress();
      toast('Station removed.', { type: 'info', duration: 1600 });
      return;
    }

    const stationButton = event.target.closest('[data-station-index]');
    if (stationButton) {
      selectStation(Number(stationButton.dataset.stationIndex));
      return;
    }

    const resultButton = event.target.closest('[data-play-result]');
    if (resultButton) {
      const station = state.searchResults[Number(resultButton.dataset.playResult)];
      if (!station) return;
      let existing = state.customStations.find((item) => item.url === station.url);
      if (!existing) {
        existing = { ...station, id: station.id || `custom-${Date.now()}` };
        state.customStations.unshift(existing);
        saveCustomStations(state.customStations);
      }
      renderStationList();
      const index = stations().findIndex((item) => item.url === existing.url);
      selectStation(index >= 0 ? index : 0);
      return;
    }

    if (event.target.closest('[data-action="add-station"]')) {
      const nameInput = $id('custom-station-name');
      const urlInput = $id('custom-station-url');
      const name = nameInput?.value.trim() || '';
      const url = urlInput?.value.trim() || '';
      if (!name || !/^https?:\/\//i.test(url)) {
        toast('Enter a station name and an http(s) stream URL.', { type: 'warning' });
        return;
      }
      if (state.customStations.some((station) => station.url === url)) {
        toast('That stream URL is already saved.', { type: 'info' });
        return;
      }
      const station = { id: `custom-${Date.now()}`, name, genre: 'Custom stream', country: '', url, homepage: '', custom: true };
      state.customStations.unshift(station);
      saveCustomStations(state.customStations);
      if (nameInput) nameInput.value = '';
      if (urlInput) urlInput.value = '';
      renderStationList();
      selectStation(stations().findIndex((item) => item.id === station.id));
      return;
    }

    if (event.target.closest('[data-action="radio-toggle"]')) { toggleRadio(); return; }
    if (event.target.closest('[data-action="radio-next"]')) { selectStation(state.radioIndex + 1); return; }
    if (event.target.closest('[data-action="radio-prev"]')) { selectStation(state.radioIndex - 1); return; }
    if (event.target.closest('[data-action="radio-mute"]')) {
      if (state.ytVolume === 0) state.ytVolume = ytLastVolume || 0.8;
      else { ytLastVolume = state.ytVolume; state.ytVolume = 0; }
      onVolumeInput(state.ytVolume);
      saveVolume();
      return;
    }

    if (event.target.closest('[data-action="add-yt"]')) { addYouTube(); return; }
    if (event.target.closest('[data-action="yt-toggle"]')) { toggleYouTube(); return; }
    if (event.target.closest('[data-action="yt-next"]')) {
      if (!state.ytPlaylist.length) { toast('Add a YouTube link first.', { type: 'info' }); return; }
      loadYouTube(state.ytIndex + 1, { autoplay: true });
      return;
    }
    if (event.target.closest('[data-action="yt-prev"]')) {
      if (!state.ytPlaylist.length) { toast('Add a YouTube link first.', { type: 'info' }); return; }
      loadYouTube(state.ytIndex - 1, { autoplay: true });
      return;
    }
    if (event.target.closest('[data-action="yt-mute"]')) {
      if (state.ytVolume === 0) state.ytVolume = ytLastVolume || 0.8;
      else { ytLastVolume = state.ytVolume; state.ytVolume = 0; }
      onVolumeInput(state.ytVolume);
      saveVolume();
      return;
    }

    const ytItem = event.target.closest('[data-yt-index]');
    if (ytItem) { loadYouTube(Number(ytItem.dataset.ytIndex), { autoplay: true }); return; }
    const ytRemove = event.target.closest('[data-yt-remove]');
    if (ytRemove) {
      const index = Number(ytRemove.dataset.ytRemove);
      const removed = state.ytPlaylist[index];
      if (!removed) return;
      state.ytPlaylist.splice(index, 1);
      saveYtPlaylist(state.ytPlaylist);
      if (state.ytLoadedId === removed.id) {
        destroyYtIframe();
        if (ytPlaceholder) ytPlaceholder.hidden = false;
        state.ytTitle = '';
        state.ytAuthor = '';
        state.ytStatus = 'idle';
        state.ytError = '';
        state.ytTime = 0;
        state.ytDuration = 0;
      }
      state.ytIndex = Math.min(state.ytIndex, Math.max(0, state.ytPlaylist.length - 1));
      renderYtList();
      renderYtMeta();
      toast('Video removed from playlist.', { type: 'info', duration: 1600 });
    }
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && event.target?.id === 'yt-url') {
      event.preventDefault();
      addYouTube();
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('keydown', onKeyDown);
  window.addEventListener('message', onYouTubeMessage);

  // Ensure the saved last station is highlighted but not auto-played (browsers block autoplay).
  const lastStation = store.setting('musicLastStation');
  const lastIndex = stations().findIndex((station) => station.id === lastStation);
  if (lastIndex >= 0) state.radioIndex = lastIndex;
  renderStationList();
  renderSearchResults();
  renderRadioMeta();
  updateRadioProgress();
  updateRadioVolumeUI();
  renderYtList();
  renderYtMeta();

  return () => {
    onSearchInput.cancel?.();
    saveVolume.cancel?.();
    state.searchTimer && clearTimeout(state.searchTimer);
    destroyYtIframe();
    state.searchSeq += 1;
    if (audio) {
      switchingStation = true;
      try { audio.pause(); } catch { /* ignore */ }
      audio.removeAttribute('src');
      try { audio.load(); } catch { /* ignore */ }
      audio = null;
    }
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.playbackState = 'none';
        ['play', 'pause', 'previoustrack', 'nexttrack'].forEach((action) => navigator.mediaSession.setActionHandler(action, null));
      } catch { /* optional */ }
    }
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
    root.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('message', onYouTubeMessage);
  };
}
