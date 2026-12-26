import { browserLanguage, DEFAULT_LANGUAGE, normalizeLanguage, SUPPORTED_LANGUAGES } from './languages.mjs';

const sources = {
  en: () => import('./locales/en.json', { with: { type: 'json' } }),
  es: () => import('./locales/es.json', { with: { type: 'json' } }),
};
const catalogs = {}, loading = {};

/** Loads one language once. Call it before a page switches to another language. */
export function loadLanguage(lang) {
  const name = normalizeLanguage(lang) ?? DEFAULT_LANGUAGE;
  return loading[name] ??= sources[name]().then(module => { catalogs[name] = module.default; },
    error => { delete loading[name]; throw error; });
}
export const loadedLanguages = () => SUPPORTED_LANGUAGES.filter(name => catalogs[name]);

// A page reads its own language only, and the other one if that fails. Servers answer in every language.
if (typeof document === 'undefined') await Promise.all(SUPPORTED_LANGUAGES.map(loadLanguage));
else {
  const own = browserLanguage();
  await loadLanguage(own).catch(() => loadLanguage(SUPPORTED_LANGUAGES.find(name => name !== own)));
}

// A language or text that is not here yet starts loading. Until then the loaded language answers.
function catalogFor(name, key) {
  if (catalogs[name] && Object.hasOwn(catalogs[name], key)) return catalogs[name];
  const missing = catalogs[name] ? SUPPORTED_LANGUAGES.find(other => !catalogs[other]) : name;
  if (missing) loadLanguage(missing).catch(() => {});
  return Object.values(catalogs).find(catalog => Object.hasOwn(catalog, key));
}

export function t(key, lang, values = {}) {
  const catalog = catalogFor(normalizeLanguage(lang) ?? DEFAULT_LANGUAGE, key);
  if (!catalog) throw new Error(`Missing translation: ${key}`);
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
  return Object.values(catalogs).some(catalog => Object.hasOwn(catalog, key)) ? t(key, lang) : fallback;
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
