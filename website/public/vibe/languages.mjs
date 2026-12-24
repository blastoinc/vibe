export const SUPPORTED_LANGUAGES = ['en', 'es'];
export const DEFAULT_LANGUAGE = 'en';
export const INTL_LOCALES = { en: 'en-US', es: 'es-ES' };

export function normalizeLanguage(tag) {
  if (typeof tag !== 'string') return null;
  const primary = tag.trim().toLowerCase().split('-')[0];
  return SUPPORTED_LANGUAGES.includes(primary) ? primary : null;
}

export const localeFor = lang => INTL_LOCALES[normalizeLanguage(lang) ?? DEFAULT_LANGUAGE];
export const atTimeWord = lang => normalizeLanguage(lang) === 'es' ? 'a las' : 'at';

export function* languagePreferences(header) {
  for (const entry of (header ?? '').split(',')) {
    const [tag, ...params] = entry.split(';');
    const quality = params.find(p => /^\s*q\s*=/i.test(p));
    const q = quality ? Number(quality.slice(quality.indexOf('=') + 1)) : 1;
    if (Number.isFinite(q)) yield { tag, weight: q };
  }
}

export function languageFromAcceptLanguage(header = '') {
  let best = null;
  let weight = 0;
  for (const { tag, weight: q } of languagePreferences(header)) {
    const language = normalizeLanguage(tag);
    if (language && q > weight && q <= 1) {
      best = language;
      weight = q;
    }
  }
  return best;
}

export function resolveLanguage({ preferred_language, locale, languages = [], acceptLanguage } = {}) {
  return normalizeLanguage(preferred_language) ?? normalizeLanguage(locale)
    ?? languages.map(normalizeLanguage).find(Boolean)
    ?? languageFromAcceptLanguage(acceptLanguage) ?? DEFAULT_LANGUAGE;
}

export function browserLanguage() {
  const params = new URLSearchParams(location.search);
  let saved;
  try { saved = localStorage.getItem("vibe.preferred_language"); } catch { /* Storage disabled */ }
  return resolveLanguage({
    preferred_language: normalizeLanguage(params.get("preferred_language")) ?? normalizeLanguage(params.get("locale")),
    locale: saved,
    languages: navigator.languages?.length ? navigator.languages : [navigator.language],
    acceptLanguage: document.documentElement.lang,
  });
}
