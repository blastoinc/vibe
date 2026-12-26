import { uiAssets } from "./app-switcher.mjs";
import { denial, suspension } from "./check-in.mjs";
import { coreUrl, TrustError, trustFailure } from "./trust.mjs";
import { sessionUser, digest } from "./accounts.mjs";
import { ask, catalog, holds, plain } from "../blasto/facts.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { normalizeLanguage, resolveLanguage } from "../website/public/vibe/languages.mjs";

export const helpCapabilities = { in_app_docs: true, help_assistant: true };
export const helpAssets = new Map([
  ...uiAssets,
  ["trust.mjs", "text/javascript"], ["trust.css", "text/css"], ["datetime.mjs", "text/javascript"],
  ["help.mjs", "text/javascript"], ["help.css", "text/css"], ["markdown.mjs", "text/javascript"],
  ["i18n.mjs", "text/javascript"], ["languages.mjs", "text/javascript"], ["core-home.mjs", "text/javascript"],
  ["auth-alert.mjs", "text/javascript"],
  ["locales/en.json", "application/json"], ["locales/es.json", "application/json"],
]);
export const helpScope = user => digest("vibe.help." + user.email);
const release = "2026-12-26";
// blasto/help.blasto owns the article IDs, question checks and ranking.
const ids = catalog("helpArticles");

export function articlesFor(language) {
  return ids.map(id => {
    const field = name => t("help." + id + "." + name, language);
    return { id, title: field("title"), category: field("category"), summary: field("summary"),
      body: field("body"), keywords: field("keywords").split(", ") };
  });
}

const stop = new Set(("a an and are as at be by can do does for from how i in is it my of on or that the to " +
  "what where with you your de del la las el los un una unos unas en por para al con como que cual donde " +
  "es se mi mis me puedo y o su sus lo le si blasto vibe").split(" "));
function tokens(text) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").split(/[^\p{L}\p{N}]+/u)
    .filter(word => word && !stop.has(word));
}

export function retrieve(articles, query) {
  const terms = new Set(tokens(query));
  const rows = articles.map(article => {
    const words = tokens([article.title, article.title, article.title, article.summary,
      article.body, ...article.keywords].join(" "));
    const counts = new Map();
    for (const word of words) {
      if (terms.has(word)) counts.set(word, (counts.get(word) || 0) + 1);
    }
    return { counts, length: words.length };
  });
  // Words in no article score nothing.
  const found = [...terms].filter(word => rows.some(row => row.counts.has(word)));
  const lines = [rows.map(row => row.length), ...found.map(word => rows.map(row => row.counts.get(word) || 0))];
  return JSON.parse(plain("helpRank", lines.map(line => line.join(" ")).join("\n"))).map(index => articles[index]);
}

// Only the server maps a signed-in account to its private Core credential.
async function askCore(env, email, payload, send) {
  try {
    const base = coreUrl(env);
    if (!base || !env.VIBE_CORE_USER_TOKENS) return;
    const token = JSON.parse(env.VIBE_CORE_USER_TOKENS)[email];
    if (typeof token !== "string" || !token.trim()) return;
    const url = new URL(base.replace(/\/+$/, "") + "/api/help/ask");
    if (!holds("serviceUrl", { protocol: url.protocol, hostname: url.hostname, local: true })) return;
    const response = await send(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { "X-Blasto-Surface": payload.surface || "vibe", Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    const reply = ask("helpReply", { status: response.status, api_version: result?.api_version, refused: result?.ok === false,
      state: result?.status, code: result?.code, ok: !!result?.ok, ai_configured: result?.ai_configured,
      answer: typeof result?.answer === "string" && !!result.answer.trim() });
    if (reply === "suspended") return suspension(result);
    if (reply === "refused") return new TrustError(response.status, result.code, result);
    if (reply === "answer") return result;
  } catch { /* A missing connection or provider must leave local help available. */ }
}

export async function handleHelp(req, { database, env = process.env, send = fetch } = {}) {
  const url = new URL(req.url);
  const user = await sessionUser(req.headers, database, env, send);
  const service = { api_version: release, service: "vibe" };
  const headers = { "Cache-Control": "no-store" };
  let language = normalizeLanguage(url.searchParams.get("lang")) ?? resolveLanguage({
    preferred_language: user?.preferred_language, locale: user?.locale,
    acceptLanguage: req.headers.get("accept-language"),
  });
  const fail = (status, key) => Response.json({ ok: false, ...service, error: t(key, language) }, { status, headers });
  if (!user) return fail(401, "help.signin");
  const scope = helpScope(user);
  headers["X-Vibe-Help-User"] = scope;
  const success = data => Response.json({ ok: true, ...service, language, ...data }, { headers });
  const route = ask("helpRoute", { method: req.method, path: url.pathname });
  if (route === "docs") {
    const articles = articlesFor(language);
    return success({ app_version: release, rule_example: catalog("ruleExample"), categories: [...new Set(articles.map(a => a.category))], articles });
  }
  if (route !== "ask") return fail(405, "help.invalid");
  if (req.headers.get("sec-fetch-site") === "cross-site" ||
      (req.headers.has("x-vibe-help-user") && req.headers.get("x-vibe-help-user") !== scope)) {
    return fail(403, "help.signin");
  }
  const body = await req.json().catch(() => null);
  const invalid = () => fail(400, "help.invalid");
  language = normalizeLanguage(body?.language) ?? language;
  const { platform = "web", page = "" } = body ?? {};
  const content = item => typeof item?.content === "string" ? item.content.trim() : "";
  const asked = Array.isArray(body?.messages) ? body.messages : [];
  if (!holds("helpQuestion", { platform, page: typeof page === "string", language: body?.language,
    messages: asked.map(item => ({ role: item?.role, length: content(item).length })) })) return invalid();
  const messages = asked.map(item => ({ role: item.role, content: content(item) }));
  const docs = retrieve(articlesFor(language), messages.at(-1).content);
  const product = "vibe";
  const payload = { product, messages, language, platform, page, docs };
  if (req.headers.get("x-blasto-surface") === "carplay" || body.surface === "carplay") payload.surface = "carplay";
  if (typeof body.approval_id === "string" && body.approval_id) payload.approval_id = body.approval_id;
  const answerFromCore = user.verified && await askCore(env, user.email, payload, send);
  if (answerFromCore?.code === "LICENSE_SUSPENDED") {
    return Response.json({ ...denial(answerFromCore, language).body, ...service }, { status: 402, headers });
  }
  const blocked = answerFromCore instanceof TrustError;
  if (blocked && answerFromCore.code === "approval_required") return trustFailure(answerFromCore, req.headers);
  const result = blocked ? null : answerFromCore;
  const sources = Array.isArray(result?.citations)
    ? docs.filter(doc => result.citations.some(c => c?.id === doc.id)) : [];
  const citations = (sources.length ? sources : docs).map(({ id, title, category }) => ({ id, title, category }));
  const answer = result?.answer ?? [blocked ? t("trust." + answerFromCore.code, language) : t("help.fallback", language),
    ...docs.map(doc => doc.title + "\n" + doc.body.split("\n")[0])].join("\n\n");
  return success({ product, answer, citations, ai_configured: !!result,
    provider: typeof result?.provider === "string" ? result.provider : null,
    model: typeof result?.model === "string" ? result.model : null });
}

export async function serveHelp(req, res, url, options) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > 640000) {
      res.statusCode = 413;
      return res.end(JSON.stringify({ ok: false, code: "too_large" }));
    }
    chunks.push(Buffer.from(chunk));
  }
  const request = new Request(url, { method: req.method, headers: req.headers,
    body: req.method === "POST" ? Buffer.concat(chunks) : undefined });
  const response = await handleHelp(request, options);
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.end(await response.text());
}
