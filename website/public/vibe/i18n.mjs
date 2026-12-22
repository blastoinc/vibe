import en from './locales/en.json' with { type: 'json' };
import es from './locales/es.json' with { type: 'json' };
import { DEFAULT_LANGUAGE, normalizeLanguage } from './languages.mjs';

const catalogs = { en, es };

export function t(key, lang, values = {}) {
  const catalog = catalogs[normalizeLanguage(lang) ?? DEFAULT_LANGUAGE];
  if (!Object.hasOwn(catalog, key)) throw new Error(`Missing translation: ${key}`);
  return catalog[key].replace(/{{(\w+)}}|{(\w+)}/g, (match, a, b) => values[a ?? b] ?? match);
}
