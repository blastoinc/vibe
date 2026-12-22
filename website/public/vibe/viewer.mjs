import { localizeReview } from "./review.mjs";
import { normalizeLanguage, resolveLanguage, SUPPORTED_LANGUAGES } from "./languages.mjs";
import { formatDateTime } from "./datetime.mjs";
import { t } from "./i18n.mjs";

const language = document.querySelector("#language");
const sample = document.querySelector("#sample");
const panel = document.querySelector("section");
const footer = document.querySelector("footer");
const query = new URLSearchParams(location.search);
let saved;
try { saved = localStorage.getItem("vibe.preferred_language"); } catch { /* Storage disabled */ }
const initial = resolveLanguage({
  preferred_language: normalizeLanguage(query.get("preferred_language")) ?? normalizeLanguage(query.get("locale")),
  locale: saved,
  languages: navigator.languages?.length ? navigator.languages : [navigator.language],
  acceptLanguage: document.documentElement.lang,
});
for (const code of SUPPORTED_LANGUAGES) language.add(new Option(t(code, code), code));

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function render(review) {
  panel.replaceChildren();
  for (const row of review.stages) {
    const card = document.createElement("article");
    card.append(element("small", row.stage), element("h2", row.task),
      element("p", row.service), element("span", row.status));
    panel.append(card);
  }
  for (const question of review.questions) panel.append(element("aside", question));
}

let data;
function switchLanguage(locale) {
  document.documentElement.lang = language.value = locale;
  document.documentElement.dir = "ltr";
  document.querySelector("#language-label").textContent = t("language", locale);
  document.querySelector("#sample-label").textContent = t("sample", locale);
  document.querySelector("h1").textContent = t("mode", locale);
  if (!data) {
    panel.textContent = data === null ? t("failure", locale) : "";
    return;
  }
  const selected = sample.value;
  const reviews = data.reviews.map(review => localizeReview(review, locale));
  sample.replaceChildren(...reviews.map(row => new Option(row.title, row.id)));
  if (selected) sample.value = selected;
  sample.onchange = () => render(reviews[sample.selectedIndex]);
  sample.onchange();
  footer.textContent = t("reviewed", locale, { when: formatDateTime(data.reviewedAt, locale) });
}

language.onchange = () => {
  try { localStorage.setItem("vibe.preferred_language", language.value); } catch { /* Session only */ }
  query.delete("locale");
  query.delete("preferred_language");
  history.replaceState(null, "", location.pathname + (query.size ? "?" + query : "") + location.hash);
  switchLanguage(language.value);
};
switchLanguage(initial);

sample.disabled = true;
try {
  const response = await fetch("./api?locale=" + initial);
  if (!response.ok) throw new Error();
  data = await response.json();
  sample.disabled = false;
} catch {
  data = null;
}
switchLanguage(language.value);
