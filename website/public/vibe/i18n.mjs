import en from './locales/en.json' with { type: 'json' };
import es from './locales/es.json' with { type: 'json' };
import { browserLanguage, DEFAULT_LANGUAGE, normalizeLanguage } from './languages.mjs';

const catalogs = { en, es };

export function t(key, lang, values = {}) {
  const catalog = catalogs[normalizeLanguage(lang) ?? DEFAULT_LANGUAGE];
  if (!Object.hasOwn(catalog, key)) throw new Error(`Missing translation: ${key}`);
  return catalog[key].replace(/{{(\w+)}}|{(\w+)}/g, (match, a, b) => values[a ?? b] ?? match);
}

export function showSuspension(node, data, language) {
  if (data?.code !== "LICENSE_SUSPENDED") return false;
  globalThis.dispatchEvent?.(new Event("vibe-suspended"));
  node.textContent = t("license.unpaid", language);
  const link = document.createElement("a");
  link.href = data.renewUrl;
  link.textContent = t("license.renew", language);
  if (link.protocol === "https:") node.append(" ", link);
  return true;
}

export function translatedValue(key, lang, fallback) {
  return Object.hasOwn(en, key) ? t(key, lang) : fallback;
}

export function localizePage() {
  const lang = browserLanguage();
  const copy = (key, values) => t(key, lang, values);
  document.documentElement.lang = lang;
  for (const node of document.querySelectorAll("[data-copy]")) node.textContent = copy(node.dataset.copy);
  for (const attr of ["placeholder", "aria-label"]) {
    for (const node of document.querySelectorAll("[data-" + attr + "]")) {
      node.setAttribute(attr, copy(node.getAttribute("data-" + attr)));
    }
  }
  return { copy, lang };
}
