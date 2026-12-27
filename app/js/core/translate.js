/* ==========================================================================
   Taskio — core/translate.js
   Optional translation for notes.

   Nothing is sent anywhere unless the user explicitly asks to translate.
   Two real providers are supported, with no placeholders or fake results:
     1. The browser's built-in Translator API (when the browser exposes it).
     2. A LibreTranslate-compatible endpoint configured by the user in
        Settings (for example a self-hosted LibreTranslate server).

   If neither is available, a clear explanatory error is returned.
   ========================================================================== */

export const TRANSLATE_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'hi', label: 'Hindi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'mr', label: 'Marathi' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'kn', label: 'Kannada' },
  { code: 'pa', label: 'Punjabi' },
  { code: 'ur', label: 'Urdu' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'ar', label: 'Arabic' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ru', label: 'Russian' },
];

export function languageLabel(code) {
  return TRANSLATE_LANGUAGES.find((language) => language.code === code)?.label || code;
}

export function hasBrowserTranslator() {
  const api = globalThis.Translator || globalThis.translation;
  return Boolean(api && typeof api.create === 'function');
}

function cleanEndpoint(endpoint) {
  return String(endpoint || '').trim().replace(/\/+$/, '');
}

async function translateWithBrowser(text, { source, target }) {
  const api = globalThis.Translator || globalThis.translation;
  if (!api || typeof api.create !== 'function') throw new Error('The browser Translator API is not available.');
  const languagePair = { sourceLanguage: source && source !== 'auto' ? source : undefined, targetLanguage: target };
  if (!languagePair.sourceLanguage) {
    const nav = String(globalThis.navigator?.language || 'en').slice(0, 2);
    languagePair.sourceLanguage = nav !== target ? nav : 'en';
  }
  if (typeof api.availability === 'function') {
    const availability = await api.availability(languagePair);
    if (availability === 'unavailable') throw new Error('This browser cannot translate that language pair yet.');
    if (availability === 'downloadable' || availability === 'downloading') {
      throw new Error('The browser translation model for this language pair is not ready yet. Try again shortly or configure a LibreTranslate endpoint in Settings.');
    }
  }
  const translator = await api.create(languagePair);
  try {
    return await translator.translate(text);
  } finally {
    try { translator.destroy?.(); } catch { /* ignore */ }
  }
}

async function translateWithEndpoint(text, { source, target, endpoint, apiKey }) {
  const base = cleanEndpoint(endpoint);
  if (!base) throw new Error('No translation endpoint is configured. Add a LibreTranslate-compatible URL in Settings → News & translation.');
  let url;
  try {
    url = new URL(`${base}/translate`);
  } catch {
    throw new Error('The translation endpoint is not a valid URL. Update it in Settings → News & translation.');
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('Translation endpoints must use http or https.');
  const response = await fetch(url.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      q: text,
      source: source || 'auto',
      target,
      format: 'text',
      ...(apiKey ? { api_key: apiKey } : {}),
    }),
  });
  let payload = null;
  try { payload = await response.json(); } catch { /* handled below */ }
  if (!response.ok) {
    const detail = payload?.error || payload?.message || `HTTP ${response.status}`;
    throw new Error(`Translation service error: ${detail}`);
  }
  const translated = payload?.translatedText;
  if (typeof translated !== 'string') throw new Error('The translation service returned an unexpected response.');
  return translated;
}

/**
 * Translate plain text. Uses the browser Translator API when available,
 * otherwise the configured LibreTranslate-compatible endpoint.
 * @param {string} text
 * @param {{ source?: string, target: string, endpoint?: string, apiKey?: string, preferEndpoint?: boolean }} options
 */
export async function translateText(text, options = {}) {
  const input = String(text ?? '').trim();
  if (!input) throw new Error('There is no text to translate.');
  const target = options.target;
  if (!target) throw new Error('Choose a target language.');
  if (input.length > 12000) throw new Error('This text is longer than 12,000 characters. Select a shorter passage to translate.');

  const endpoint = cleanEndpoint(options.endpoint);
  const errors = [];

  if (hasBrowserTranslator() && !options.preferEndpoint) {
    try {
      return { text: await translateWithBrowser(input, { source: options.source, target }), provider: 'browser' };
    } catch (error) {
      errors.push(error.message);
      if (!endpoint) throw error;
    }
  }
  if (endpoint) {
    try {
      return {
        text: await translateWithEndpoint(input, {
          source: options.source, target, endpoint, apiKey: options.apiKey,
        }),
        provider: 'endpoint',
      };
    } catch (error) {
      errors.push(error.message);
      throw new Error(error.message || 'Could not translate the text.');
    }
  }
  if (hasBrowserTranslator()) {
    // Already attempted above; surface the original error.
    throw new Error(errors[0] || 'Translation is not available right now.');
  }
  throw new Error('Translation is optional and needs a provider. Use a browser with the built-in Translator API or set a LibreTranslate-compatible endpoint in Settings → News & translation.');
}

/** Convert plain translated text to safe paragraph HTML for insertion into a note. */
export function textToNoteHtml(text, escapeHtml) {
  const esc = escapeHtml || ((value) => String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;'));
  return String(text || '')
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${esc(paragraph.trim()).replace(/\n/g, '<br>')}</p>`)
    .join('');
}
