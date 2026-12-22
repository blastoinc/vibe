import en from './locales/en.json' with { type: 'json' };
import es from './locales/es.json' with { type: 'json' };
import { DEFAULT_LANGUAGE, normalizeLanguage } from './languages.mjs';

const catalogs = { en, es };

export function t(key, lang, values = {}) {
  const catalog = catalogs[normalizeLanguage(lang) ?? DEFAULT_LANGUAGE];
  if (!Object.hasOwn(catalog, key)) throw new Error(`Missing translation: ${key}`);
  return catalog[key].replace(/{{(\w+)}}|{(\w+)}/g, (match, a, b) => values[a ?? b] ?? match);
}

export function showSuspension(node, data, language) {
  if (data?.code !== "LICENSE_SUSPENDED") return false;
  node.textContent = t("license.unpaid", language);
  const link = document.createElement("a");
  link.href = data.renewUrl;
  link.textContent = t("license.renew", language);
  if (link.protocol === "https:") node.append(" ", link);
  return true;
}
