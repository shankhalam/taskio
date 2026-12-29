/* ==========================================================================
   Taskio — core/sync.js
   Optional, offline-first cloud sync.

   Default mode is Offline: nothing ever leaves the device. When the user
   explicitly enables Online Mode and connects a provider, Taskio uses the
   provider's official OAuth 2.0 (PKCE) API to store one sync snapshot in a
   private app folder:

     • Google Drive  — appDataFolder (drive.appdata scope)
     • Microsoft OneDrive — App Folder (Files.ReadWrite.AppFolder)
     • Dropbox — App Folder (files.content.read / files.content.write)
     • Folder Sync — any local folder you already sync (no OAuth/sign-in)

   Local changes are tracked while offline and merged on the next sync using
   stable record IDs, updatedAt timestamps, per-record tombstones and an
   explicit conflict policy. Disconnecting or switching back to Offline Mode
   never deletes local data. OAuth tokens are kept only in this device's
   localStorage and are never included in snapshots, backups or exports.
   ========================================================================== */

import { store } from './store.js';
import { db } from './db.js';

export const SYNC_FORMAT = 'taskio-cloud-sync';
export const SYNC_VERSION = 1;
export const SYNC_FILE_NAME = 'taskio-sync.json';
export const SYNC_FOLDER_NAME = 'Taskio';
// The desktop build intercepts this redirect inside its own sign-in window.
// Using a stable HTTPS URI keeps it compatible with all three OAuth consoles.
export const DESKTOP_REDIRECT_URI = 'https://shankhalam.github.io/taskio/app/';

export const SYNC_COLLECTIONS = [
  'actions', 'expenses', 'accounts', 'budgets', 'todos', 'lists', 'boards',
  'notes', 'bookmarks', 'events', 'vault', 'folders', 'prints', 'files',
];

// Portable preferences. Appearance and device-specific/sync settings stay local.
export const SYNC_SETTING_KEYS = [
  'userName', 'userEmail', 'dateFormat', 'timeFormat', 'currency', 'locale', 'weekStart',
  'notifications', 'dueReminders', 'budgetAlerts', 'clipboardClear', 'vaultAutoLock',
  'fileboxAutoLock', 'vaultMeta', 'fileboxMeta', 'newsCountry', 'newsLanguage',
  'newsLayout', 'newsAutoRefresh', 'musicVolume',
];

export const SYNC_PROVIDERS = {
  'google-drive': {
    id: 'google-drive',
    label: 'Google Drive',
    icon: 'hard-drive',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/drive.appdata',
    redirectHint: 'Authorised redirect URI: this app’s URL (for example https://your-site/app/).',
    consoleUrl: 'https://console.cloud.google.com/apis/credentials',
    dataFolder: 'Taskio (Google Drive private app data folder)',
    pkce: true,
    requiresSecret: false,
    secretOptional: true,
    setupHint: 'Create an OAuth 2.0 Client ID (Web application) in Google Cloud Console, enable the Google Drive API, and add this app’s URL as an authorised redirect URI. Google web clients also require the client secret in the token exchange; it is stored only on this device.',
  },
  onedrive: {
    id: 'onedrive',
    label: 'Microsoft OneDrive',
    icon: 'cloud',
    authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'offline_access Files.ReadWrite.AppFolder',
    redirectHint: 'Authorised redirect URI: this app’s URL. Register it as a Single-page application (SPA) platform.',
    consoleUrl: 'https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
    dataFolder: 'Taskio/ inside the OneDrive app folder',
    pkce: true,
    requiresSecret: false,
    secretOptional: false,
    setupHint: 'Register an app in Microsoft Entra ID, add this app’s URL as a SPA redirect URI, and copy the Application (client) ID. No client secret is required.',
  },
  dropbox: {
    id: 'dropbox',
    label: 'Dropbox',
    icon: 'package',
    authUrl: 'https://www.dropbox.com/oauth2/authorize',
    tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
    scope: 'files.content.read files.content.write',
    redirectHint: 'Authorised redirect URI: paste the exact value above into the Dropbox app’s OAuth 2 redirect URIs. Use App folder access, not Full Dropbox.',
    consoleUrl: 'https://www.dropbox.com/developers/apps',
    dataFolder: 'Taskio/ inside the Dropbox app folder (Apps → your app → Taskio/taskio-sync.json)',
    pkce: true,
    requiresSecret: false,
    secretOptional: false,
    setupHint: 'Create a Dropbox app with App folder access and copy the App key. In the app’s Settings → OAuth 2 section, add the exact redirect URI below and turn on Allow public clients (this also enables PKCE). Under Permissions, make sure files.content.read and files.content.write are enabled. No app secret is required.',
  },
  folder: {
    id: 'folder',
    label: 'Folder Sync',
    icon: 'folder',
    kind: 'folder',
    dataFolder: 'Taskio/ inside the folder you choose (for example your Google Drive, Dropbox or OneDrive desktop folder)',
    pkce: false,
    requiresSecret: false,
    secretOptional: false,
    setupHint: 'Choose a folder already synced by Google Drive, Dropbox, OneDrive, Syncthing, Nextcloud, iCloud Drive or a shared drive. Taskio writes Taskio/taskio-sync.json inside it. No sign-in, OAuth app or API setup is needed.',
  },
};

export const SYNC_STRATEGIES = [
  { id: 'newest', label: 'Keep the newest edit (recommended)' },
  { id: 'keep-both', label: 'Keep both versions as duplicate copies' },
];

const TOKEN_PREFIX = 'taskio:sync-token:';
const CLIENT_SECRET_PREFIX = 'taskio:sync-secret:';
const PENDING_KEY = 'taskio:sync-pending';
const PENDING_FLOW_KEY = 'taskio:sync-oauth-flow';
const OAUTH_ERROR_KEY = 'taskio:sync-oauth-error';
// Refresh shortly before expiry so a long pull/push does not start with a
// token that expires mid-request (Dropbox access tokens last ~4 hours).
const TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;
const RECONNECT_ERROR_CODES = new Set([
  'invalid_grant', 'invalid_client', 'invalid_token', 'expired_access_token', 'unauthorized',
]);
let localRevision = 0;

/* -------------------------------------------------------------------------- */
/* Small helpers                                                               */
/* -------------------------------------------------------------------------- */

const iso = (value) => {
  if (!value) return '';
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
};

function recordTime(record) {
  return iso(record?.updatedAt || record?.createdAt || '') || '1970-01-01T00:00:00.000Z';
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

function shortHash(text) {
  let hash = 0x811c9dc5;
  const str = String(text);
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

function base64Url(bytes) {
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomString(bytes = 48) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return base64Url(data);
}

function getTokenKey(providerId) {
  return `${TOKEN_PREFIX}${providerId}`;
}

/* -------------------------------------------------------------------------- */
/* OAuth tokens (device-local only)                                            */
/* -------------------------------------------------------------------------- */

export function getStoredToken(providerId) {
  try {
    const raw = localStorage.getItem(getTokenKey(providerId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveStoredToken(providerId, token) {
  const existing = getStoredToken(providerId) || {};
  const next = { ...existing, ...token };
  try { localStorage.setItem(getTokenKey(providerId), JSON.stringify(next)); } catch { /* ignore quota */ }
  return next;
}

export function clearStoredToken(providerId) {
  try { localStorage.removeItem(getTokenKey(providerId)); } catch { /* ignore */ }
}

export function isFolderProvider(providerId) {
  return SYNC_PROVIDERS[providerId]?.kind === 'folder';
}

export function isProviderConnected(providerId) {
  if (isFolderProvider(providerId)) {
    const config = getProviderConfig(providerId);
    return Boolean(config?.connected && (config.folderPath || config.folderName));
  }
  const token = getStoredToken(providerId);
  return Boolean(token && (token.accessToken || token.refreshToken));
}

/* -------------------------------------------------------------------------- */
/* PKCE & OAuth                                                                */
/* -------------------------------------------------------------------------- */

export async function createPkcePair() {
  const verifier = randomString(64);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

export function getStoredClientSecret(providerId) {
  try { return localStorage.getItem(`${CLIENT_SECRET_PREFIX}${providerId}`) || ''; } catch { return ''; }
}

export function saveStoredClientSecret(providerId, secret) {
  try {
    if (secret) localStorage.setItem(`${CLIENT_SECRET_PREFIX}${providerId}`, String(secret));
    else localStorage.removeItem(`${CLIENT_SECRET_PREFIX}${providerId}`);
  } catch { /* ignore quota/private mode */ }
}

export function getProviderConfig(providerId) {
  const config = store.setting('syncConfigs')?.[providerId] || {};
  return { ...config, clientSecret: getStoredClientSecret(providerId) };
}

export function defaultRedirectUri() {
  try {
    const win = typeof window !== 'undefined' ? window : null;
    const loc = win?.location || (typeof location !== 'undefined' ? location : null);
    const desktop = Boolean(win?.taskioDesktop?.isDesktop) || loc?.protocol === 'app:';
    if (desktop) return DESKTOP_REDIRECT_URI;
    if (!loc?.href) return '';
    const url = new URL(loc.href);
    url.hash = '';
    url.search = '';
    return url.toString();
  } catch {
    return DESKTOP_REDIRECT_URI;
  }
}

export function buildAuthUrl(providerId, { clientId, redirectUri, codeChallenge, state }) {
  const provider = SYNC_PROVIDERS[providerId];
  if (!provider) throw new Error('Unknown sync provider.');
  if (!clientId) throw new Error('Enter an OAuth client ID first.');
  if (!redirectUri) throw new Error('A redirect URI is required.');
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  });
  if (providerId === 'google-drive') {
    params.set('scope', provider.scope);
    params.set('access_type', 'offline');
    params.set('prompt', 'consent');
    params.set('include_granted_scopes', 'true');
  } else if (providerId === 'onedrive') {
    params.set('scope', provider.scope);
    params.set('response_mode', 'query');
  } else if (providerId === 'dropbox') {
    params.set('token_access_type', 'offline');
    params.set('scope', provider.scope);
  }
  return `${provider.authUrl}?${params.toString()}`;
}

/* Session storage is unavailable in a few test environments; keep the OAuth
   flow helpers tolerant while still using sessionStorage in the app. */
function readPendingFlow() {
  try {
    const storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    return storage ? JSON.parse(storage.getItem(PENDING_FLOW_KEY) || 'null') : null;
  } catch {
    return null;
  }
}

function clearPendingFlow() {
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(PENDING_FLOW_KEY); } catch { /* ignore */ }
}

/**
 * Start Authorization Code + PKCE. Saves the client configuration in local
 * settings. Desktop builds sign in inside a dedicated Electron window and
 * finish immediately; the web app redirects this tab to the provider.
 */
export async function beginOAuth(providerId, config) {
  const provider = SYNC_PROVIDERS[providerId];
  if (!provider) throw new Error('Unknown sync provider.');
  const clientId = String(config?.clientId || '').trim();
  const redirectUri = String(config?.redirectUri || '').trim() || defaultRedirectUri();
  const clientSecret = String(config?.clientSecret || '').trim();
  if (!clientId) throw new Error('Enter the OAuth client ID from your provider app.');
  if (!/^https?:\/\//i.test(redirectUri)) throw new Error('The redirect URI must be an http(s) URL.');
  if (providerId === 'google-drive' && !clientSecret) {
    throw new Error('Google web OAuth clients require the client secret for the token exchange. Add it to continue.');
  }
  const { verifier, challenge } = await createPkcePair();
  const state = randomString(24);
  saveStoredClientSecret(providerId, clientSecret);
  await store.saveSettings({
    syncConfigs: {
      ...(store.setting('syncConfigs') || {}),
      [providerId]: { clientId, redirectUri },
    },
  });
  const authUrl = buildAuthUrl(providerId, { clientId, redirectUri, codeChallenge: challenge, state });
  const flow = { providerId, clientId, redirectUri, verifier, state, startedAt: Date.now() };
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(PENDING_FLOW_KEY, JSON.stringify(flow)); } catch { /* ignore */ }
  const desktopOAuth = typeof window !== 'undefined' ? window.taskioDesktop?.oauth : null;
  if (desktopOAuth?.start) {
    let callback = null;
    try {
      callback = await desktopOAuth.start({ authUrl, redirectUri });
    } catch (error) {
      clearPendingFlow();
      return { ok: false, providerId, message: error?.message || 'Could not open the sign-in window.' };
    }
    if (!callback || callback.canceled) {
      clearPendingFlow();
      return { ok: false, canceled: true, providerId, message: callback?.message || '' };
    }
    if (callback.ok === false) {
      clearPendingFlow();
      return { ok: false, providerId, message: callback.message || 'Could not complete sign-in.' };
    }
    const completed = await completeOAuthCallback(callback);
    if (!completed?.ok) {
      // The desktop flow shows the returned error immediately, so do not leave
      // a stale error behind for the next app boot.
      try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(OAUTH_ERROR_KEY); } catch { /* ignore */ }
    }
    return completed;
  }
  location.assign(authUrl);
  return { ok: true, redirecting: true, providerId };
}

async function tokenRequest(providerId, form) {
  const provider = SYNC_PROVIDERS[providerId];
  const response = await fetch(provider.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
  });
  let payload = null;
  try { payload = await response.json(); } catch { /* handled below */ }
  if (!response.ok) {
    const code = String(payload?.error || '');
    const detail = payload?.error_description || code || `HTTP ${response.status}`;
    const error = new Error(`The provider rejected the token request: ${detail}`);
    error.code = code;
    error.detail = detail;
    error.status = response.status;
    throw error;
  }
  return payload;
}

function tokenPayloadToStore(payload) {
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token || '',
    expiresAt: payload.expires_in ? Date.now() + Number(payload.expires_in) * 1000 : null,
    scope: payload.scope || '',
    tokenType: payload.token_type || 'Bearer',
    accountId: payload.account_id || payload.user_id || payload.id_token?.slice?.(0, 16) || '',
    connectedAt: new Date().toISOString(),
  };
}

/**
 * Finish Authorization Code + PKCE using callback parameters obtained either
 * from the web redirect URL or from the desktop sign-in window.
 */
export async function completeOAuthCallback(params = {}) {
  const code = String(params.code || '');
  const state = String(params.state || '');
  const oauthError = String(params.error || '');
  const errorDescription = String(params.errorDescription || params.error_description || '');
  const flow = readPendingFlow();
  if (!flow || flow.providerId == null) return { ok: false, message: 'No pending sign-in was found. Start Connect again.' };
  if (oauthError) {
    clearPendingFlow();
    const message = errorDescription || oauthError;
    try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(OAUTH_ERROR_KEY, message); } catch { /* ignore */ }
    return { ok: false, providerId: flow.providerId, message: `Authorization was not completed: ${message}` };
  }
  if (!code || state !== flow.state) {
    clearPendingFlow();
    return { ok: false, providerId: flow.providerId, message: 'The sign-in response did not match this session. Start Connect again.' };
  }
  if (Date.now() - Number(flow.startedAt || 0) > 15 * 60 * 1000) {
    clearPendingFlow();
    return { ok: false, providerId: flow.providerId, message: 'The sign-in attempt expired. Start Connect again.' };
  }

  try {
    const provider = SYNC_PROVIDERS[flow.providerId];
    const form = {
      grant_type: 'authorization_code',
      code,
      client_id: flow.clientId,
      redirect_uri: flow.redirectUri,
      code_verifier: flow.verifier,
    };
    if (provider.secretOptional) {
      const clientSecret = getStoredClientSecret(flow.providerId);
      if (clientSecret) form.client_secret = clientSecret;
    }
    const payload = await tokenRequest(flow.providerId, form);
    if (!payload.access_token) throw new Error('The provider did not return an access token.');
    const nextToken = tokenPayloadToStore(payload);
    // Some providers omit a rotated refresh token on re-authorisation; keep the old one.
    if (!nextToken.refreshToken) nextToken.refreshToken = getStoredToken(flow.providerId)?.refreshToken || '';
    saveStoredToken(flow.providerId, nextToken);
    clearPendingFlow();
    try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(OAUTH_ERROR_KEY); } catch { /* ignore */ }
    await store.saveSettings({
      syncProvider: flow.providerId,
      syncMode: 'online',
      syncConnectedAt: new Date().toISOString(),
    });
    emitStatus();
    return { ok: true, connected: true, providerId: flow.providerId };
  } catch (error) {
    try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(OAUTH_ERROR_KEY, error.message); } catch { /* ignore */ }
    return { ok: false, providerId: flow.providerId, message: error.message || 'Could not complete sign-in.' };
  }
}

/**
 * Handle the OAuth redirect query string if present. Returns a result object
 * or null when there is nothing to process. Safe to call at every boot.
 */
export async function completeOAuthFromUrl() {
  let search;
  try { search = new URLSearchParams(location.search); } catch { return null; }
  const code = search.get('code');
  const state = search.get('state');
  const oauthError = search.get('error');
  if (!code && !state && !oauthError) return null;

  // Clean the callback parameters from the address bar immediately.
  try {
    const url = new URL(location.href);
    for (const key of ['code', 'state', 'error', 'error_description', 'error_reason']) url.searchParams.delete(key);
    history.replaceState(null, '', `${url.pathname}${url.search}${url.hash || '#/settings?section=sync'}`);
  } catch { /* ignore */ }

  return completeOAuthCallback({
    code,
    state,
    error: oauthError,
    errorDescription: search.get('error_description') || search.get('error_reason') || '',
  });
}

export function consumeOAuthError() {
  try {
    if (typeof sessionStorage === 'undefined') return '';
    const message = sessionStorage.getItem(OAUTH_ERROR_KEY);
    sessionStorage.removeItem(OAUTH_ERROR_KEY);
    return message || '';
  } catch {
    return '';
  }
}

export async function ensureAccessToken(providerId, { forceRefresh = false } = {}) {
  const provider = SYNC_PROVIDERS[providerId];
  if (!provider) throw new Error('Choose a cloud provider.');
  if (isFolderProvider(providerId)) throw new Error('Folder Sync does not use a cloud access token.');
  const token = getStoredToken(providerId);
  if (!token) throw new Error('Connect a cloud provider first.');
  const expiresSoon = token.expiresAt ? Number(token.expiresAt) <= Date.now() + TOKEN_REFRESH_SKEW_MS : false;
  if (!forceRefresh && token.accessToken && (!token.expiresAt || !expiresSoon)) return token.accessToken;
  if (!token.refreshToken) {
    throw new Error(`Your ${provider.label} session has expired. Click Reconnect ${provider.label} in Settings → Cloud sync.`);
  }
  const config = getProviderConfig(providerId);
  if (!config.clientId) {
    throw new Error(`The ${provider.label} OAuth client ID is missing from Settings. Click Reconnect ${provider.label} or add its app credentials again.`);
  }
  const form = {
    grant_type: 'refresh_token',
    refresh_token: token.refreshToken,
    client_id: config.clientId,
  };
  if (providerId === 'google-drive' && config.clientSecret) form.client_secret = config.clientSecret;
  let payload;
  try {
    payload = await tokenRequest(providerId, form);
  } catch (error) {
    const code = String(error?.code || '').toLowerCase();
    if (RECONNECT_ERROR_CODES.has(code) || Number(error?.status) === 401) {
      const wrapped = new Error(
        `${provider.label} could not refresh the saved session (${error.detail || error.message}). Click Reconnect ${provider.label} in Settings → Cloud sync.`,
      );
      wrapped.code = error.code;
      wrapped.status = error.status;
      wrapped.needsReconnect = true;
      throw wrapped;
    }
    throw error;
  }
  if (!payload.access_token) throw new Error(`${provider.label} did not return a new access token when refreshing the session.`);
  const next = saveStoredToken(providerId, {
    ...tokenPayloadToStore(payload),
    refreshToken: payload.refresh_token || token.refreshToken,
    connectedAt: token.connectedAt || new Date().toISOString(),
  });
  return next.accessToken;
}

/** Force a refresh-token exchange (used when a provider returns HTTP 401). */
export function refreshAccessToken(providerId) {
  return ensureAccessToken(providerId, { forceRefresh: true });
}

/* -------------------------------------------------------------------------- */
/* Provider file adapters (official APIs)                                      */
/* -------------------------------------------------------------------------- */

const GOOGLE_API = 'https://www.googleapis.com/drive/v3/files';
const GOOGLE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const GOOGLE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const ONEDRIVE_APPROOT = 'https://graph.microsoft.com/v1.0/me/drive/special/approot';
const ONEDRIVE_FOLDER_URL = `${ONEDRIVE_APPROOT}:/${SYNC_FOLDER_NAME}`;
const ONEDRIVE_FILE = `${ONEDRIVE_APPROOT}:/${SYNC_FOLDER_NAME}/${SYNC_FILE_NAME}`;
const ONEDRIVE_LEGACY_FILE = `${ONEDRIVE_APPROOT}:/${SYNC_FILE_NAME}`;
const DROPBOX_CREATE_FOLDER = 'https://api.dropboxapi.com/2/files/create_folder_v2';
const DROPBOX_DOWNLOAD = 'https://content.dropboxapi.com/2/files/download';
const DROPBOX_UPLOAD = 'https://content.dropboxapi.com/2/files/upload';
const DROPBOX_FOLDER = `/${SYNC_FOLDER_NAME}`;
const DROPBOX_PATH = `${DROPBOX_FOLDER}/${SYNC_FILE_NAME}`;
const DROPBOX_LEGACY_PATH = `/${SYNC_FILE_NAME}`;

/* Each provider stores its data in a dedicated Taskio folder that is created
   automatically the first time you sync. Older root-level snapshots are still
   read once so existing data is never lost when migrating. */

async function responseErrorDetail(response) {
  let text = '';
  try { text = await response.text(); } catch { /* ignore */ }
  if (!text) return `HTTP ${response.status}`;
  try {
    const data = JSON.parse(text);
    const detail = data?.error_summary || data?.error?.message || data?.message
      || (typeof data?.error === 'string' ? data.error : '');
    if (detail) return `HTTP ${response.status}: ${String(detail).replace(/\s+/g, ' ').slice(0, 220)}`;
  } catch {
    const clean = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (clean) return `HTTP ${response.status}: ${clean}`;
  }
  return `HTTP ${response.status}`;
}

async function providerHttpError(label, response, trailing = '') {
  const detail = await responseErrorDetail(response);
  const error = new Error(`${label} (${detail})${trailing}`);
  error.status = response.status;
  return error;
}

async function googleEnsureFolder(accessToken) {
  const query = encodeURIComponent(`name='${SYNC_FOLDER_NAME}' and mimeType='${GOOGLE_FOLDER_MIME}' and 'appDataFolder' in parents and trashed=false`);
  const url = `${GOOGLE_API}?spaces=appDataFolder&q=${query}&fields=${encodeURIComponent('files(id,name)')}&pageSize=10`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw await providerHttpError('Google Drive folder lookup failed', response, '.');
  const payload = await response.json();
  if (payload.files?.[0]?.id) return payload.files[0].id;
  const create = await fetch(GOOGLE_API, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: SYNC_FOLDER_NAME, mimeType: GOOGLE_FOLDER_MIME, parents: ['appDataFolder'] }),
  });
  if (!create.ok) throw await providerHttpError(`Google Drive could not create the ${SYNC_FOLDER_NAME} folder`, create, '.');
  const meta = await create.json();
  if (!meta.id) throw new Error('Google Drive did not return the new folder ID.');
  return meta.id;
}

async function googleFindFileId(accessToken, parentClause) {
  const q = `name='${SYNC_FILE_NAME}' and ${parentClause} and trashed=false`;
  const url = `${GOOGLE_API}?spaces=appDataFolder&q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id,name,modifiedTime)')}&pageSize=10`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw await providerHttpError('Google Drive request failed', response, '.');
  const payload = await response.json();
  return payload.files?.[0]?.id || '';
}

async function googleDownload(accessToken, fileId) {
  const response = await fetch(`${GOOGLE_API}/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw await providerHttpError('Google Drive download failed', response, '.');
  return response.text();
}

async function googleUpload(accessToken, fileId, body, folderId) {
  if (!fileId) {
    const metaResponse = await fetch(GOOGLE_API, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: SYNC_FILE_NAME, parents: [folderId || 'appDataFolder'] }),
    });
    if (!metaResponse.ok) throw await providerHttpError('Google Drive could not create the sync file', metaResponse, '.');
    const meta = await metaResponse.json();
    fileId = meta.id;
  }
  const upload = await fetch(`${GOOGLE_UPLOAD}/${encodeURIComponent(fileId)}?uploadType=media`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body,
  });
  if (!upload.ok) throw await providerHttpError('Google Drive upload failed', upload, '.');
  return { fileId, folderId };
}

async function onedriveEnsureFolder(accessToken) {
  const probe = await fetch(ONEDRIVE_FOLDER_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (probe.ok) return;
  if (probe.status !== 404) throw await providerHttpError('OneDrive folder lookup failed', probe, '.');
  const create = await fetch(`${ONEDRIVE_APPROOT}/children`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: SYNC_FOLDER_NAME, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }),
  });
  if (create.ok || create.status === 409) return;
  throw await providerHttpError(`OneDrive could not create the ${SYNC_FOLDER_NAME} folder`, create, '.');
}

async function dropboxEnsureFolder(accessToken) {
  const response = await fetch(DROPBOX_CREATE_FOLDER, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: DROPBOX_FOLDER, autorename: false }),
  });
  if (response.ok) return;
  if (response.status === 409) {
    let summary = '';
    try {
      const payload = await response.json();
      summary = String(payload?.error_summary || payload?.error?.['.tag'] || '');
    } catch { /* handled below */ }
    // Already exists: create_folder_v2 reports path/conflict/folder.
    if (summary.includes('conflict') && summary.includes('folder')) return;
    const error = new Error(`Dropbox could not create the ${SYNC_FOLDER_NAME} folder (HTTP 409${summary ? `: ${summary.replace(/\s+/g, ' ').slice(0, 200)}` : ''}).`);
    error.status = 409;
    throw error;
  }
  throw await providerHttpError(`Dropbox could not create the ${SYNC_FOLDER_NAME} folder`, response, '.');
}

async function dropboxDownload(accessToken, path) {
  const response = await fetch(DROPBOX_DOWNLOAD, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Dropbox-API-Arg': JSON.stringify({ path }),
    },
  });
  if (response.status === 409) {
    let payload = null;
    try { payload = await response.json(); } catch { /* handled below */ }
    const summary = String(payload?.error_summary || '');
    const pathTag = payload?.error?.path?.['.tag'] || '';
    const errorTag = payload?.error?.['.tag'] || '';
    if (summary.includes('not_found') || pathTag === 'not_found' || errorTag === 'not_found') return { missing: true };
    const error = new Error(`Dropbox download failed (HTTP 409${summary ? `: ${summary.replace(/\s+/g, ' ').slice(0, 200)}` : ''}).`);
    error.status = 409;
    throw error;
  }
  if (!response.ok) throw await providerHttpError('Dropbox download failed', response, '.');
  return { missing: false, text: await response.text() };
}

/* -------------------------------------------------------------------------- */
/* Folder Sync driver (desktop IPC or File System Access API)                  */
/* -------------------------------------------------------------------------- */

const FOLDER_CONFIG_ID = 'folder';
const FOLDER_HANDLE_DB = 'taskio-folder-sync';
const FOLDER_HANDLE_STORE = 'handles';
const FOLDER_HANDLE_KEY = 'folder';

function desktopFolderBridge() {
  if (typeof window === 'undefined') return null;
  return window.taskioDesktop?.folderSync || null;
}

export function isFolderSyncSupported() {
  const bridge = desktopFolderBridge();
  if (bridge?.choose && bridge?.pull && bridge?.push) return true;
  return typeof window !== 'undefined'
    && typeof window.showDirectoryPicker === 'function'
    && typeof indexedDB !== 'undefined';
}

function openFolderHandleDB() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Browser folder storage is not available.'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(FOLDER_HANDLE_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(FOLDER_HANDLE_STORE)) {
        request.result.createObjectStore(FOLDER_HANDLE_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open browser folder storage.'));
  });
}

async function saveFolderHandle(handle) {
  const database = await openFolderHandleDB();
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(FOLDER_HANDLE_STORE, 'readwrite');
      transaction.objectStore(FOLDER_HANDLE_STORE).put(handle, FOLDER_HANDLE_KEY);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Could not save folder permission.'));
      transaction.onabort = () => reject(transaction.error || new Error('Could not save folder permission.'));
    });
  } finally {
    database.close();
  }
}

async function loadFolderHandle() {
  const database = await openFolderHandleDB();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(FOLDER_HANDLE_STORE, 'readonly');
      const request = transaction.objectStore(FOLDER_HANDLE_STORE).get(FOLDER_HANDLE_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('Could not read folder permission.'));
    });
  } finally {
    database.close();
  }
}

async function clearFolderHandle() {
  if (typeof indexedDB === 'undefined') return;
  const database = await openFolderHandleDB();
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(FOLDER_HANDLE_STORE, 'readwrite');
      transaction.objectStore(FOLDER_HANDLE_STORE).delete(FOLDER_HANDLE_KEY);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Could not clear folder permission.'));
    });
  } finally {
    database.close();
  }
}

async function saveFolderSyncConfig(config) {
  const configs = { ...(store.setting('syncConfigs') || {}) };
  if (config) configs[FOLDER_CONFIG_ID] = config;
  else delete configs[FOLDER_CONFIG_ID];
  await store.saveSettings({ syncConfigs: configs });
}

function folderApiErrorMessage(error, action) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return 'Folder permission was not granted. Click Change folder in Settings → Cloud sync to allow access again.';
  }
  if (error?.name === 'NotFoundError') {
    return 'The selected sync folder could not be found. Choose the folder again in Settings → Cloud sync.';
  }
  return error?.message || `Folder Sync could not ${action} the sync file.`;
}

async function requireWebFolderHandle() {
  if (typeof window === 'undefined' || typeof window.showDirectoryPicker !== 'function') {
    throw new Error('Folder Sync needs Taskio Desktop or a Chromium browser (Chrome/Edge). In other browsers use Backup & restore to move data manually.');
  }
  const handle = await loadFolderHandle();
  if (!handle) {
    throw new Error('The sync folder is not connected in this browser. Choose the folder again in Settings → Cloud sync.');
  }
  if (handle.queryPermission) {
    let permission = await handle.queryPermission({ mode: 'readwrite' });
    if (permission !== 'granted' && handle.requestPermission) {
      try { permission = await handle.requestPermission({ mode: 'readwrite' }); } catch { permission = 'denied'; }
    }
    if (permission !== 'granted') {
      throw new Error('Folder permission was not granted. Choose the folder again in Settings → Cloud sync.');
    }
  }
  return handle;
}

export async function chooseFolderSyncFolder() {
  const bridge = desktopFolderBridge();
  try {
    if (bridge?.choose && bridge?.pull && bridge?.push) {
      const result = await bridge.choose();
      if (result?.canceled) return { ok: false, canceled: true, providerId: FOLDER_CONFIG_ID, message: '' };
      if (!result || result.ok === false) throw new Error(result?.message || 'Could not select that folder.');
      const folderPath = String(result.path || '');
      const folderName = String(result.name || folderPath.split(/[\\/]/).filter(Boolean).pop() || 'Selected folder');
      await saveFolderSyncConfig({ connected: true, folderPath, folderName });
      await store.saveSettings({
        syncProvider: FOLDER_CONFIG_ID,
        syncMode: 'online',
        syncConnectedAt: new Date().toISOString(),
        syncLastError: '',
      });
      emitStatus();
      return { ok: true, connected: true, providerId: FOLDER_CONFIG_ID, folderPath, folderName };
    }
    if (typeof window === 'undefined' || typeof window.showDirectoryPicker !== 'function') {
      throw new Error('Folder Sync is available in Taskio Desktop or a Chromium browser (Chrome/Edge). In other browsers use Backup & restore to move data manually.');
    }
    const handle = await window.showDirectoryPicker({ id: 'taskio-sync', mode: 'readwrite' });
    let permission = 'granted';
    if (handle.queryPermission) permission = await handle.queryPermission({ mode: 'readwrite' });
    if (permission !== 'granted' && handle.requestPermission) permission = await handle.requestPermission({ mode: 'readwrite' });
    if (permission !== 'granted') throw new Error('Folder write permission was not granted.');
    await saveFolderHandle(handle);
    const folderName = String(handle.name || 'Selected folder');
    await saveFolderSyncConfig({ connected: true, folderName });
    await store.saveSettings({
      syncProvider: FOLDER_CONFIG_ID,
      syncMode: 'online',
      syncConnectedAt: new Date().toISOString(),
      syncLastError: '',
    });
    emitStatus();
    return { ok: true, connected: true, providerId: FOLDER_CONFIG_ID, folderName };
  } catch (error) {
    if (error?.name === 'AbortError') return { ok: false, canceled: true, providerId: FOLDER_CONFIG_ID, message: '' };
    throw error;
  }
}

async function folderPull() {
  const bridge = desktopFolderBridge();
  if (bridge?.pull) {
    const result = await bridge.pull();
    if (!result || result.ok === false) throw new Error(result?.message || 'Folder Sync could not read the sync file.');
    return result.text ? { text: result.text, meta: {} } : { text: null, meta: {} };
  }
  const handle = await requireWebFolderHandle();
  try {
    const directory = await handle.getDirectoryHandle(SYNC_FOLDER_NAME);
    const fileHandle = await directory.getFileHandle(SYNC_FILE_NAME);
    const file = await fileHandle.getFile();
    return { text: await file.text(), meta: {} };
  } catch (error) {
    if (error?.name === 'NotFoundError') return { text: null, meta: {} };
    throw new Error(folderApiErrorMessage(error, 'read'));
  }
}

async function folderPush(text) {
  const bridge = desktopFolderBridge();
  if (bridge?.push) {
    const result = await bridge.push(text);
    if (!result || result.ok === false) throw new Error(result?.message || 'Folder Sync could not write the sync file.');
    return {};
  }
  const handle = await requireWebFolderHandle();
  try {
    const directory = await handle.getDirectoryHandle(SYNC_FOLDER_NAME, { create: true });
    const fileHandle = await directory.getFileHandle(SYNC_FILE_NAME, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(text);
      await writable.close();
    } catch (error) {
      try { await writable.abort(); } catch { /* ignore */ }
      throw error;
    }
    return {};
  } catch (error) {
    throw new Error(folderApiErrorMessage(error, 'write'));
  }
}

async function forgetFolderSync() {
  const bridge = desktopFolderBridge();
  if (bridge?.forget) {
    try { await bridge.forget(); } catch { /* ignore */ }
  } else {
    try { await clearFolderHandle(); } catch { /* ignore */ }
  }
  await saveFolderSyncConfig(null);
}

const adapters = {
  'google-drive': {
    async pull(accessToken, meta = {}) {
      let folderId = meta.folderId || '';
      if (!folderId) {
        try { folderId = await googleEnsureFolder(accessToken); } catch { folderId = ''; }
      }
      let fileId = meta.fileId || '';
      let legacy = false;
      if (!fileId) {
        if (folderId) fileId = await googleFindFileId(accessToken, `'${folderId}' in parents`);
        if (!fileId) {
          const rootId = await googleFindFileId(accessToken, `'appDataFolder' in parents`);
          if (rootId) { fileId = rootId; legacy = true; }
        }
      }
      if (!fileId) return { text: null, meta: folderId ? { folderId } : {} };
      const text = await googleDownload(accessToken, fileId);
      if (text == null) return { text: null, meta: folderId ? { folderId } : {} };
      return { text, meta: { fileId, folderId, legacy } };
    },
    async push(accessToken, text, meta = {}) {
      let folderId = meta.folderId || '';
      if (!folderId) {
        try { folderId = await googleEnsureFolder(accessToken); } catch { folderId = ''; }
      }
      // A legacy root-level file is migrated into the Taskio folder on push.
      const fileId = meta.legacy && folderId ? '' : (meta.fileId || '');
      return googleUpload(accessToken, fileId, text, folderId);
    },
  },
  onedrive: {
    async pull(accessToken) {
      const response = await fetch(`${ONEDRIVE_FILE}:/content`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (response.ok) return { text: await response.text(), meta: { folderReady: true } };
      if (response.status !== 404) throw await providerHttpError('OneDrive download failed', response, '.');
      // Fall back to a pre-folder snapshot at the app folder root.
      const legacy = await fetch(`${ONEDRIVE_LEGACY_FILE}:/content`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (legacy.ok) return { text: await legacy.text(), meta: { legacy: true } };
      if (legacy.status !== 404) throw await providerHttpError('OneDrive download failed', legacy, '.');
      return { text: null, meta: {} };
    },
    async push(accessToken, text) {
      await onedriveEnsureFolder(accessToken);
      const response = await fetch(`${ONEDRIVE_FILE}:/content`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: text,
      });
      if (!response.ok) throw await providerHttpError('OneDrive upload failed', response, '.');
      return { folderReady: true };
    },
  },
  dropbox: {
    async pull(accessToken) {
      const current = await dropboxDownload(accessToken, DROPBOX_PATH);
      if (!current.missing) return { text: current.text, meta: {} };
      // Fall back to a pre-folder snapshot at the app folder root.
      const legacy = await dropboxDownload(accessToken, DROPBOX_LEGACY_PATH);
      if (!legacy.missing) return { text: legacy.text, meta: { legacy: true } };
      return { text: null, meta: {} };
    },
    async push(accessToken, text) {
      await dropboxEnsureFolder(accessToken);
      const response = await fetch(DROPBOX_UPLOAD, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': JSON.stringify({
            path: DROPBOX_PATH, mode: 'overwrite', autorename: false, mute: true,
          }),
        },
        body: text,
      });
      if (!response.ok) throw await providerHttpError('Dropbox upload failed', response, '.');
      return {};
    },
  },
  folder: {
    async pull() {
      return folderPull();
    },
    async push(_token, text) {
      return folderPush(text);
    },
  },
};

/* -------------------------------------------------------------------------- */
/* Snapshot build & merge (pure, deterministic)                                */
/* -------------------------------------------------------------------------- */

export function portableSettingsRows(settings) {
  const rows = [];
  for (const key of SYNC_SETTING_KEYS) {
    if (settings[key] === undefined) continue;
    rows.push({ key, value: settings[key], updatedAt: iso(settings._updated?.[key]) || '2026-01-01T00:00:00.000Z' });
  }
  return rows;
}

export async function buildLocalSnapshot() {
  const data = {};
  for (const name of SYNC_COLLECTIONS) {
    data[name] = store.all(name).map((record) => JSON.parse(JSON.stringify(record)));
  }
  const portableRows = [];
  const settingsRows = await db.getAll('settings');
  const byKey = new Map(settingsRows.map((row) => [row.key, row]));
  for (const key of SYNC_SETTING_KEYS) {
    if (store.setting(key) === undefined) continue;
    portableRows.push({ key, value: store.setting(key), updatedAt: iso(byKey.get(key)?.updatedAt) || '2026-01-01T00:00:00.000Z' });
  }
  return {
    format: SYNC_FORMAT,
    version: SYNC_VERSION,
    updatedAt: new Date().toISOString(),
    deviceId: store.setting('syncDeviceId') || '',
    data: { ...data, settings: portableRows },
    deleted: cleanDeleted(store.setting('syncTombstones') || {}),
  };
}

export function cleanDeleted(deleted) {
  const out = {};
  for (const [collection, entries] of Object.entries(deleted || {})) {
    if (!entries || typeof entries !== 'object') continue;
    for (const [id, at] of Object.entries(entries)) {
      const time = iso(at);
      if (time) {
        if (!out[collection]) out[collection] = {};
        out[collection][id] = time;
      }
    }
  }
  return out;
}

export function isSyncSnapshot(value) {
  return Boolean(value && value.format === SYNC_FORMAT && value.version === SYNC_VERSION && value.data && typeof value.data === 'object');
}

function mergeDeleted(localDeleted, remoteDeleted) {
  const merged = cleanDeleted(localDeleted);
  for (const [collection, entries] of Object.entries(cleanDeleted(remoteDeleted))) {
    if (!merged[collection]) merged[collection] = {};
    for (const [id, at] of Object.entries(entries)) {
      if (!merged[collection][id] || merged[collection][id] < at) merged[collection][id] = at;
    }
  }
  return merged;
}

function conflictCopy(record, id, seed) {
  const copy = JSON.parse(JSON.stringify(record));
  const suffix = ` (conflict copy ${seed.slice(0, 4)})`;
  if (typeof copy.title === 'string') copy.title = `${copy.title || 'Untitled'}${suffix}`;
  else if (typeof copy.name === 'string') copy.name = `${copy.name || 'Untitled'}${suffix}`;
  else copy.title = `Conflict copy${suffix}`;
  return copy;
}

/**
 * Merge two snapshots purely (no I/O). Records are matched by id; deletions
 * use per-record tombstones. `strategy` is 'newest' (default) or 'keep-both'.
 */
export function mergeSnapshots(localSnapshot, remoteSnapshot, { strategy = 'newest' } = {}) {
  const local = isSyncSnapshot(localSnapshot) ? localSnapshot : { data: {}, deleted: {} };
  const remote = isSyncSnapshot(remoteSnapshot) ? remoteSnapshot : { data: {}, deleted: {} };
  const deleted = mergeDeleted(local.deleted, remote.deleted);
  const data = {};
  const stats = { added: 0, updated: 0, removed: 0, conflicts: 0, keptBoth: 0, collections: 0 };
  const collections = new Set([
    ...SYNC_COLLECTIONS,
    'settings',
    ...Object.keys(local.data || {}),
    ...Object.keys(remote.data || {}),
  ]);

  for (const collection of collections) {
    stats.collections += 1;
    const isSettings = collection === 'settings';
    const keyOf = (row) => (isSettings ? row?.key : row?.id);
    const localRows = Array.isArray(local.data?.[collection]) ? local.data[collection] : [];
    const remoteRows = Array.isArray(remote.data?.[collection]) ? remote.data[collection] : [];
    const localMap = new Map(localRows.filter(Boolean).map((row) => [keyOf(row), row]));
    const remoteMap = new Map(remoteRows.filter(Boolean).map((row) => [keyOf(row), row]));
    const ids = new Set([...localMap.keys(), ...remoteMap.keys()]);
    const rows = [];
    const tombstones = deleted[collection] || {};

    for (const id of ids) {
      if (id === undefined || id === null || id === '') continue;
      const localRow = localMap.get(id);
      const remoteRow = remoteMap.get(id);
      const localTime = recordTime(localRow);
      const remoteTime = recordTime(remoteRow);
      let chosen = null;
      let same = false;

      if (localRow && remoteRow) {
        const localJson = stableJson(localRow);
        const remoteJson = stableJson(remoteRow);
        same = localJson === remoteJson;
        if (same) chosen = localRow;
        else {
          stats.conflicts += 1;
          if (localTime > remoteTime) chosen = localRow;
          else if (remoteTime > localTime) chosen = remoteRow;
          else chosen = remoteJson >= localJson ? remoteRow : localRow;
          if (strategy === 'keep-both' && !isSettings) {
            const loser = chosen === localRow ? remoteRow : localRow;
            if (loser) {
              const seed = `${localJson}|${remoteJson}`;
              const copy = conflictCopy(loser, id, seed);
              copy.id = `${String(id).slice(0, 28)}-conflict-${shortHash(seed)}`;
              copy.updatedAt = new Date().toISOString();
              if (!rows.some((row) => row.id === copy.id)) {
                rows.push(copy);
                stats.keptBoth += 1;
              }
            }
          }
        }
      } else {
        chosen = localRow || remoteRow;
      }

      const chosenTime = recordTime(chosen);
      const tombstone = tombstones[id];
      if (tombstone && tombstone >= chosenTime) {
        stats.removed += 1;
        continue;
      }
      if (tombstone && tombstone < chosenTime && deleted[collection]) {
        delete deleted[collection][id];
      }
      if (!same && localRow && !remoteRow) stats.updated += 1;
      if (!localRow && remoteRow && !isSettings) stats.added += 1;
      rows.push(chosen);
    }
    data[collection] = rows;
  }

  return {
    snapshot: {
      format: SYNC_FORMAT,
      version: SYNC_VERSION,
      updatedAt: new Date().toISOString(),
      deviceId: local.deviceId || remote.deviceId || '',
      data,
      deleted,
    },
    stats,
  };
}

/* -------------------------------------------------------------------------- */
/* Applying merged snapshot locally                                            */
/* -------------------------------------------------------------------------- */

async function applyMergedSnapshot(merged) {
  const report = { added: 0, updated: 0, removed: 0, deferred: false };
  const mergedAt = iso(merged.updatedAt) || new Date().toISOString();
  for (const collection of SYNC_COLLECTIONS) {
    const rows = Array.isArray(merged.data?.[collection]) ? merged.data[collection] : [];
    const current = store.all(collection);
    const currentById = new Map(current.map((row) => [row.id, row]));
    const nextIds = new Set(rows.map((row) => row.id));
    const toPut = [];
    for (const row of rows) {
      const existing = currentById.get(row.id);
      if (!existing) { report.added += 1; toPut.push(row); }
      else if (stableJson(existing) !== stableJson(row)) {
        // Never overwrite a local edit that happened after the merge was built.
        if (recordTime(existing) > recordTime(row)) { report.deferred = true; continue; }
        report.updated += 1;
        toPut.push(row);
      }
    }
    const toRemove = [];
    for (const row of current) {
      if (nextIds.has(row.id)) continue;
      // Never remove a record created/edited locally while sync was running.
      if (recordTime(row) > mergedAt) { report.deferred = true; continue; }
      toRemove.push(row.id);
    }
    if (toPut.length) await db.putMany(collection, toPut);
    if (toRemove.length) { await db.removeMany(collection, toRemove); report.removed += toRemove.length; }
    if (toPut.length || toRemove.length) await store.reload(collection);
  }
  // Portable settings merge by key timestamp.
  const settingsRows = Array.isArray(merged.data?.settings) ? merged.data.settings : [];
  const localSettingsRows = await db.getAll('settings');
  const localByKey = new Map(localSettingsRows.map((row) => [row.key, row]));
  const patch = {};
  for (const row of settingsRows) {
    if (!row || !SYNC_SETTING_KEYS.includes(row.key)) continue;
    const localRow = localByKey.get(row.key);
    const mergedTime = recordTime(row);
    const localTime = recordTime(localRow ? { updatedAt: localRow.updatedAt } : null);
    const localValue = store.setting(row.key);
    if (!localRow || (mergedTime >= localTime && stableJson(localValue) !== stableJson(row.value))) {
      if (stableJson(localValue) !== stableJson(row.value)) patch[row.key] = row.value;
    }
  }
  if (Object.keys(patch).length) await store.saveSettings(patch);
  return report;
}

/* -------------------------------------------------------------------------- */
/* Pending-change tracking                                                     */
/* -------------------------------------------------------------------------- */

function readPending() {
  try {
    const value = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
    if (value && typeof value === 'object') return { dirty: Boolean(value.dirty), since: value.since || null, count: Number(value.count) || 0 };
  } catch { /* ignore */ }
  return { dirty: false, since: null, count: 0 };
}

function writePending(pending) {
  try {
    if (pending.dirty) localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    else localStorage.removeItem(PENDING_KEY);
  } catch { /* ignore */ }
}

export function getPendingState() {
  return readPending();
}

export function markLocalChange({ count = 1 } = {}) {
  localRevision += 1;
  const pending = readPending();
  writePending({ dirty: true, since: new Date().toISOString(), count: pending.count + count });
  emitStatus({ pending: true });
}

export function clearPending() {
  writePending({ dirty: false, since: null, count: 0 });
}

/* -------------------------------------------------------------------------- */
/* Sync engine                                                                 */
/* -------------------------------------------------------------------------- */

const listeners = new Set();

function emitStatus(extra = {}) {
  const detail = { ...getSyncState(), ...extra };
  listeners.forEach((handler) => { try { handler(detail); } catch (error) { console.error(error); } });
  try { document.dispatchEvent(new CustomEvent('taskio:sync-status', { detail })); } catch { /* ignore */ }
}

export function onSyncStatus(handler) {
  listeners.add(handler);
  return () => listeners.delete(handler);
}

export function getSyncState() {
  const providerId = store.setting('syncProvider') || '';
  const pending = readPending();
  const mode = store.setting('syncMode') || 'offline';
  const online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  const requiresNetwork = providerId ? !isFolderProvider(providerId) : true;
  const folderConfig = providerId === FOLDER_CONFIG_ID ? getProviderConfig(FOLDER_CONFIG_ID) : {};
  return {
    mode,
    providerId,
    connected: providerId ? isProviderConnected(providerId) : false,
    auto: store.setting('syncAuto') !== false,
    strategy: store.setting('syncConflict') || 'newest',
    pending: pending.dirty,
    pendingCount: pending.count,
    pendingSince: pending.since,
    lastSyncAt: store.setting('syncLastAt') || null,
    lastResult: store.setting('syncLastResult') || null,
    lastError: store.setting('syncLastError') || '',
    running: Boolean(runningSync),
    online,
    requiresNetwork,
    folder: SYNC_FOLDER_NAME,
    folderName: folderConfig?.folderName || '',
    folderPath: folderConfig?.folderPath || '',
    localFallback: mode === 'online' && requiresNetwork && !online,
  };
}

let runningSync = null;
let applyingMerged = false;
let listening = false;
let autoTimer = null;
let tombstoneSaveTimer = null;
let pendingTombstones = null;

function getTombstones() {
  // Include debounced tombstone writes that have not reached settings yet, so
  // rapid consecutive deletes never overwrite one another.
  return cleanDeleted(pendingTombstones || store.setting('syncTombstones') || {});
}

function persistTombstones(map) {
  pendingTombstones = map;
  clearTimeout(tombstoneSaveTimer);
  tombstoneSaveTimer = setTimeout(() => {
    const toSave = pendingTombstones;
    pendingTombstones = null;
    if (!toSave) return;
    store.saveSettings({ syncTombstones: toSave }, { silent: true }).catch((error) => console.warn('Could not save sync tombstones', error));
  }, 250);
}

async function flushTombstones() {
  clearTimeout(tombstoneSaveTimer);
  if (!pendingTombstones) return;
  const toSave = pendingTombstones;
  pendingTombstones = null;
  await store.saveSettings({ syncTombstones: toSave }, { silent: true });
}

function installLocalTracking() {
  if (listening) return;
  listening = true;
  store.on('change', (detail) => {
    if (!detail || !SYNC_COLLECTIONS.includes(detail.store)) return;
    const now = new Date().toISOString();
    const collection = detail.store;
    if (detail.type === 'delete') {
      const ids = detail.ids || (detail.id ? [detail.id] : []);
      const tombstones = getTombstones();
      if (!tombstones[collection]) tombstones[collection] = {};
      ids.forEach((id) => { if (id) tombstones[collection][id] = now; });
      persistTombstones(tombstones);
    } else if (detail.type === 'update' || detail.type === 'create') {
      const record = detail.record;
      if (record?.id) {
        const tombstones = getTombstones();
        if (tombstones[collection]?.[record.id]) {
          delete tombstones[collection][record.id];
          if (!Object.keys(tombstones[collection]).length) delete tombstones[collection];
          persistTombstones(tombstones);
        }
      }
    }
    markLocalChange({ count: detail.type === 'bulk' ? (detail.records?.length || 1) : (detail.ids?.length || 1) });
    scheduleAutoSync();
  });
  store.on('settings:changed', (patch) => {
    if (applyingMerged || !patch || typeof patch !== 'object') return;
    if (!Object.keys(patch).some((key) => SYNC_SETTING_KEYS.includes(key))) return;
    markLocalChange();
    scheduleAutoSync();
  });
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
      emitStatus();
      if (getSyncState().mode === 'online' && getSyncState().auto && getSyncState().connected) {
        scheduleAutoSync(400);
      }
    });
    window.addEventListener('offline', () => emitStatus());
  }
  window.addEventListener('beforeunload', () => { if (pendingTombstones) flushTombstones(); });
}

export function scheduleAutoSync(delay = 2500) {
  clearTimeout(autoTimer);
  const state = getSyncState();
  if (state.mode !== 'online' || !state.auto || !state.connected) return;
  if (state.requiresNetwork && !state.online) return;
  autoTimer = setTimeout(() => { syncNow().catch(() => {}); }, delay);
}

/**
 * Run a full two-way sync: pull, merge, upload, apply locally.
 * Returns a report. Never deletes local data on failure or disconnect.
 */
export async function syncNow({ providerId } = {}) {
  if (runningSync) return runningSync;
  const state = getSyncState();
  if (state.mode !== 'online') {
    throw new Error('Turn on Online Mode to sync. Offline Mode keeps all data on this device.');
  }
  const activeProvider = providerId || state.providerId;
  if (!activeProvider || !SYNC_PROVIDERS[activeProvider]) {
    throw new Error('Choose and connect a cloud provider first.');
  }
  if (!isProviderConnected(activeProvider)) {
    throw new Error(isFolderProvider(activeProvider) ? 'Choose a sync folder before syncing.' : 'Connect your cloud provider before syncing.');
  }
  const requiresNetwork = !isFolderProvider(activeProvider);
  if (requiresNetwork && typeof navigator !== 'undefined' && navigator.onLine === false) {
    emitStatus({ lastError: 'You are offline. Using the local database; changes are queued and will sync when you reconnect.' });
    throw new Error('You are offline. Using the local database; changes are queued and will sync when you reconnect.');
  }
  runningSync = (async () => {
    const startedAt = new Date().toISOString();
    emitStatus({ running: true, lastError: '' });
    try {
      await flushTombstones();
      const adapter = adapters[activeProvider];
      if (!adapter) throw new Error('This sync provider is not available.');
      const runAdapter = async (method, ...args) => {
        if (!requiresNetwork) return adapter[method]('', ...args);
        let accessToken = await ensureAccessToken(activeProvider);
        try {
          return await adapter[method](accessToken, ...args);
        } catch (error) {
          if (Number(error?.status) !== 401) throw error;
          // The provider rejected the access token (for example Dropbox's
          // 4-hour expiry): refresh once with the refresh token and retry.
          accessToken = await ensureAccessToken(activeProvider, { forceRefresh: true });
          return adapter[method](accessToken, ...args);
        }
      };
      const remoteResult = await runAdapter('pull', {});
      let remoteSnapshot = null;
      if (remoteResult.text) {
        try {
          const parsed = JSON.parse(remoteResult.text);
          if (!isSyncSnapshot(parsed)) throw new Error('The remote sync file is not a Taskio sync snapshot.');
          remoteSnapshot = parsed;
        } catch (error) {
          if (error.message.includes('not a Taskio sync snapshot')) throw error;
          throw new Error('The remote sync file could not be read. It may be corrupted.');
        }
      }
      const revisionAtBuild = localRevision;
      const localSnapshot = await buildLocalSnapshot();
      const { snapshot: merged, stats } = mergeSnapshots(localSnapshot, remoteSnapshot, { strategy: state.strategy });
      merged.deviceId = store.setting('syncDeviceId') || merged.deviceId;

      // Persist tombstones locally after merge (remote deletions are now known),
      // keeping any deletions queued while the pull was in flight.
      clearTimeout(tombstoneSaveTimer);
      tombstoneSaveTimer = null;
      const tombstonesToSave = pendingTombstones ? mergeDeleted(merged.deleted, pendingTombstones) : merged.deleted;
      pendingTombstones = null;
      await store.saveSettings({ syncTombstones: tombstonesToSave }, { silent: true });

      const mergedText = JSON.stringify(merged);
      const needPush = !remoteSnapshot || stableJson(merged.data) !== stableJson(remoteSnapshot.data)
        || stableJson(merged.deleted) !== stableJson(remoteSnapshot.deleted);
      let newMeta = remoteResult.meta || {};
      if (needPush) newMeta = await runAdapter('push', mergedText, newMeta);

      // If the user edited data while this sync was in flight, keep those local
      // edits untouched, leave them queued, and merge them on the next pass.
      if (localRevision !== revisionAtBuild) {
        scheduleAutoSync(400);
        emitStatus({ running: false, lastError: '' });
        return {
          ...stats, added: 0, updated: 0, removed: 0,
          pushed: needPush, pulled: Boolean(remoteSnapshot), deferred: true,
        };
      }

      applyingMerged = true;
      let applied;
      try {
        applied = await applyMergedSnapshot(merged);
      } finally {
        applyingMerged = false;
      }
      const pendingAgain = applied.deferred || localRevision !== revisionAtBuild;
      if (pendingAgain) scheduleAutoSync(400);
      else clearPending();
      await store.saveSettings({
        syncLastAt: new Date().toISOString(),
        syncLastError: '',
        syncLastResult: {
          ...stats,
          pushed: needPush,
          pulled: Boolean(remoteSnapshot),
          remoteUpdatedAt: remoteSnapshot?.updatedAt || null,
          startedAt,
        },
      });
      const report = { ...stats, ...applied, pushed: needPush, pulled: Boolean(remoteSnapshot) };
      emitStatus({ running: false, lastError: '' });
      return report;
    } catch (error) {
      const message = error?.message || String(error);
      try { await store.saveSettings({ syncLastError: message }, { silent: true }); } catch { /* ignore */ }
      emitStatus({ running: false, lastError: message });
      throw error;
    } finally {
      runningSync = null;
    }
  })();
  return runningSync;
}

export async function connectProviderAfterOAuth(providerId) {
  await store.saveSettings({ syncProvider: providerId, syncMode: 'online' });
  emitStatus();
}

export async function disconnectProvider(providerId) {
  const active = providerId || store.setting('syncProvider');
  if (active) {
    if (isFolderProvider(active)) await forgetFolderSync();
    clearStoredToken(active);
    saveStoredClientSecret(active, '');
  }
  await store.saveSettings({
    syncProvider: '',
    syncMode: 'offline',
    syncConnectedAt: null,
    syncLastError: '',
  });
  clearTimeout(autoTimer);
  emitStatus();
  return active;
}

export async function setOfflineMode() {
  clearTimeout(autoTimer);
  await store.saveSettings({ syncMode: 'offline' });
  clearTimeout(autoTimer);
  emitStatus();
}

export async function setOnlineMode(providerId) {
  const active = providerId || store.setting('syncProvider');
  if (!active) throw new Error('Connect a provider to use Online Mode.');
  await store.saveSettings({ syncMode: 'online', syncProvider: active });
  emitStatus();
  if (getSyncState().auto) scheduleAutoSync(250);
}

export function startSync() {
  installLocalTracking();
  emitStatus();
}

export function stopSyncForTests() {
  clearTimeout(autoTimer);
  clearTimeout(tombstoneSaveTimer);
  autoTimer = null;
  tombstoneSaveTimer = null;
}
