import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { handleRequest } from "./server.mjs";
import { rehearse } from "./vibe.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { normalizeLanguage, languageFromAcceptLanguage, resolveLanguage, localeFor, atTimeWord,
  SUPPORTED_LANGUAGES, DEFAULT_LANGUAGE } from "../website/public/vibe/languages.mjs";
import { formatDate, formatTime, formatDateTime, formatRelativeTime } from "../website/public/vibe/datetime.mjs";

const web = join(import.meta.dirname, "../website/public/vibe");
const catalog = lang => JSON.parse(readFileSync(join(web, "locales", lang + ".json"), "utf8"));
const en = catalog("en");
const es = catalog("es");

const preview = readFileSync(join(web, "idea-preview.js"), "utf8");
const bundled = JSON.parse(preview.match(/const catalogs = (\{[\s\S]*?\n\});/)[1]);
for (const [language, strings] of Object.entries({ en, es })) {
  const expected = Object.fromEntries(Object.entries(strings).filter(([key]) => key.startsWith("idea.")));
  expected["coding.title"] = strings["coding.title"];
  assert.deepEqual(bundled[language], expected);
}

const informal = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?:tú|tu|tus|ti|contigo|tuy[oa]s?|te|puedes|quieres|tienes|decides|necesitas|debes|` +
  String.raw`sabes|haces|eliges|cambias|cambiáis|digas|puedas|quieras|tengas|hagas|necesites|pegues|inténtalo|pruébalo|conviértela)(?![\p{L}\p{N}_])`, "iu");
// Clause boundaries distinguish commands from descriptions like "El servidor vuelve".
const commands = [
  "empieza|crea|elige|configura|contacta|instala|abre|selecciona|escribe|haz|pon|revisa|guarda|pulsa|usa|vuelve",
  "lee|descubre|conoce|conecta|activa|cambia|añade|agrega|envía|ejecuta|conserva|toma|observa|espera|termina|ahorra|inicia",
  "comprueba|evita|anota|describe|mejora|verifica|pide|registra|comparte|fija|edita|olvida|indica|prepara|incluye",
  "resuelve|confirma|accede|diagnostica|elimina|ve a|pregunta (?:cómo|sobre)",
  // These also name things, e.g. "Prueba gratuita" and "Descarga completada".
  String.raw`(?:prueba|descarga|consulta)\s+(?:el|la|los|las|un|una|con|aquí|ahora|Blasto)`,
].join("|");
const informalCommand = new RegExp(
  String.raw`(?:^|[.!?¡:;,\n·]|\s(?:y|e|o)\s)\s*(?:${commands})(?![\p{L}\p{N}_])`, "iu");

function checkSpanish(key, value) {
  const copy = value.replace(/{{\w+}}|{\w+}/g, " ").trim();
  assert.doesNotMatch(copy, informal, key + " must use usted");
  assert.doesNotMatch(copy, informalCommand, key + " must use formal commands");
  assert.doesNotMatch(value, /\u2014/u, key + " contains an em dash");
}

// The catalog includes all frozen guides and Help Assistant fallbacks.
// The date/time connector is the only inline translation.
checkSpanish("atTimeWord", atTimeWord("es"));
const placeholders = text => [...text.matchAll(/{{(\w+)}}|{(\w+)}/g)].map(m => m[1] ?? m[2]).sort();
assert.deepEqual(Object.keys(en).sort(), Object.keys(es).sort());
for (const key of Object.keys(en)) {
  for (const value of [en[key], es[key]]) assert.ok(typeof value === "string" && value.trim(), key);
  assert.deepEqual(placeholders(en[key]), placeholders(es[key]), key);
  for (const value of [en[key], es[key]]) assert.doesNotMatch(value, /[\u2013\u2014]/u, key);
  checkSpanish(key, es[key]);
}
assert.equal(t("account", "es-MX", { service: "ABC" }), es.account.replace("{{service}}", "ABC"));

for (const root of [web, import.meta.dirname]) {
  for (const file of readdirSync(root, { recursive: true })) {
    if (!/\.(?:[cm]?js|html|tsx?|jsx)$/.test(file) || /^test-/.test(file)) continue;
    const source = readFileSync(join(root, file), "utf8");
    // The unmodified UI 2.1.0 runtime has its own t() and time fallback. Check the
    // exact upstream bytes here. Vibe supplies its strings and localized times.
    if (root === web && file === "blasto-ui.js") {
      assert.equal(createHash("sha256").update(source).digest("hex"), "5869dde415d893b622290c476608b72e79b72e8419dba4a2c48ebf0769a179e1");
      continue;
    }
    for (const [, key] of source.matchAll(/(?:data-(?:copy|placeholder|aria-label)="|\bcopy\(")([\w.]+)"(?!\s*\+)/g)) {
      assert.ok(Object.hasOwn(en, key), file + " " + key);
    }
    for (const [, , key] of source.matchAll(/\bt\s*\(\s*(["'`])([^"'`]+)\1\s*[,)]/g)) {
      for (const [lang, strings] of Object.entries({ en, es })) {
        assert.ok(Object.hasOwn(strings, key), file + " " + key);
        assert.equal(t(key, lang), strings[key], file + " " + key);
      }
    }
    if (join(root, file) !== join(web, "datetime.mjs")) {
      assert.doesNotMatch(source, /\b(?:toLocale(?:Date|Time)?String|Intl\.DateTimeFormat|toDateString|toTimeString)\s*\(/, file);
    }
    assert.doesNotMatch(source, /(?:toLocale\w*String|DateTimeFormat)\s*\(\s*["'`]en\b/i, file);
    assert.doesNotMatch(source, /["'`]Jan(?:uary)?["'`]\s*,\s*["'`]Feb(?:ruary)?["'`]/i, file);
  }
}

assert.deepEqual(SUPPORTED_LANGUAGES, ["en", "es"]);
assert.equal(DEFAULT_LANGUAGE, "en");
assert.equal(localeFor("en-GB"), "en-US");
assert.equal(localeFor("ES-419"), "es-ES");
assert.equal(normalizeLanguage("fr"), null);
assert.equal(languageFromAcceptLanguage("fr, en;q=0.2, es-MX;q=0.8"), "es");
assert.equal(languageFromAcceptLanguage("es;q=0.5, en;q=0.5"), "es");
assert.equal(languageFromAcceptLanguage("es;q=0, fr"), null);
assert.equal(resolveLanguage({ languages: ["fr", "ES"] }), "es");
assert.equal(resolveLanguage({ languages: ["fr"] }), "en");
assert.equal(resolveLanguage({ preferred_language: "en", locale: "es" }), "en");

assert.equal(formatDate("2026-07-04", "en", "long"), "July 4, 2026");
assert.equal(formatDate("2026-07-04", "es", "long"), "4 de julio de 2026");
assert.match(formatTime("17:05", "en"), /^5:05\sPM$/);
assert.equal(formatTime("17:05", "es"), "17:05");
const when = new Date(2026, 6, 4, 17, 5);
assert.match(formatDateTime(when, "en"), / at 5:05\sPM$/);
assert.match(formatDateTime(when, "es"), / a las 17:05$/);
assert.match(formatTime("17:05", "es", "12h"), /^5:05/);
assert.equal(formatTime("17:05", "en", "24h"), "17:05");
assert.equal(formatRelativeTime(0, "en", 120000), "2 minutes ago");
assert.equal(formatRelativeTime(0, "es", 120000), "hace 2 minutos");

function request(url, header) {
  const headers = {};
  return handleRequest({ url, headers: { "accept-language": header } }, {
    setHeader(name, value) { headers[name] = value; },
    end(body) { return { body, headers }; },
  });
}
assert.match(request("/vibe/", "es-419").body, /<html data-module="vibe" data-vibe-minimal lang="es"/);
const spanish = request("/vibe/api", "fr, es;q=0.9");
assert.equal(spanish.headers["Content-Language"], "es");
const { reviews, reviewed } = JSON.parse(spanish.body);
assert.match(reviewed, / a las /);
for (const review of reviews) assert.deepEqual(review.view, rehearse(review.id).view);
assert.match(reviews[0].questions[0], /^¿/);
assert.equal(reviews[0].stages[0].task, "Vista previa del menú");
for (const field of ["locale", "preferred_language"]) {
  const result = JSON.parse(request("/vibe/api?" + field + "=en-GB", "es").body);
  assert.equal(result.locale, "en");
  assert.deepEqual(result.reviews[0].questions, reviews[0].view.questions);
}
console.log("Vibe i18n checks passed");

for (const key of ["idea.starter.blasto", "idea.starter.guardrail", "idea.exportSpec", "idea.question.language",
  "idea.choice.blasto", "idea.choice.guardrail", "idea.choice.later", "coding.spec_present", "coding.spec_missing",
  "coding.spec_unknown", "coding.job_present", "coding.job_missing", "coding.write_rules", "help.example", "help.rule"]) {
  assert.notEqual(t(key, "en"), t(key, "es"), key);
}
