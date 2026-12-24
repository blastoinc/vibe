import { uiAssets } from "./app-switcher.mjs";
import { denial, suspension } from "./check-in.mjs";
import { coreUrl, TrustError, trustFailure } from "./trust.mjs";
import { accounts, sessionUser, digest } from "./accounts.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { normalizeLanguage, resolveLanguage } from "../website/public/vibe/languages.mjs";

export const helpCapabilities = { in_app_docs: true, help_assistant: true };
export const helpAssets = new Map([
  ...uiAssets,
  ["trust.mjs", "text/javascript"], ["trust.css", "text/css"], ["datetime.mjs", "text/javascript"],
  ["help.mjs", "text/javascript"], ["help.css", "text/css"],
  ["i18n.mjs", "text/javascript"], ["languages.mjs", "text/javascript"],
  ["auth-alert.mjs", "text/javascript"],
  ["locales/en.json", "application/json"], ["locales/es.json", "application/json"],
]);
export const helpScope = user => digest("vibe.help." + user.email);
const release = "2026-12-24";
const ids = ["start", "core", "planning", "git", "apps", "support"];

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
    return { article, counts, length: words.length, score: 0 };
  });
  const average = rows.reduce((sum, row) => sum + row.length, 0) / rows.length || 1;
  for (const word of terms) {
    const frequency = rows.filter(row => row.counts.has(word)).length;
    const weight = Math.log((rows.length + 1) / (frequency + 0.5));
    for (const row of rows) {
      const count = row.counts.get(word) || 0;
      const k = 1.2 * (0.25 + 0.75 * row.length / average);
      row.score += weight * 2.2 * count / (count + k);
    }
  }
  rows.sort((a, b) => b.score - a.score);
  const hits = rows.filter(row => row.score >= 0.3).slice(0, 6);
  return (hits.length ? hits : rows.slice(0, 3)).map(row => row.article);
}

// Only the server maps a signed-in account to its private Core credential.
async function askCore(env, email, payload, send) {
  try {
    const base = coreUrl(env);
    if (!base || !env.VIBE_CORE_USER_TOKENS) return;
    const token = JSON.parse(env.VIBE_CORE_USER_TOKENS)[email];
    if (typeof token !== "string" || !token.trim()) return;
    const url = new URL(base.replace(/\/+$/, "") + "/api/help/ask");
    if (url.protocol !== "https:" && !(url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return;
    const response = await send(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { "X-Blasto-Surface": payload.surface || "vibe", Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (response.status === 402) return suspension(await response.json().catch(() => ({})));
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (result?.api_version === "v1" && result.ok === false) {
        return new TrustError(response.status, result.code, result);
      }
      return;
    }
    if (result.status === "suspended_unpaid" || result.code === "LICENSE_SUSPENDED") return suspension(result);
    if (result.ok && result.ai_configured === true && typeof result.answer === "string" &&
        result.answer.trim()) return result;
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
  if (req.method === "GET" && url.pathname === "/api/help/docs") {
    const articles = articlesFor(language);
    return success({ app_version: release, categories: [...new Set(articles.map(a => a.category))], articles });
  }
  if (req.method !== "POST" || url.pathname !== "/api/help/ask") return fail(405, "help.invalid");
  if (req.headers.get("sec-fetch-site") === "cross-site" ||
      (req.headers.has("x-vibe-help-user") && req.headers.get("x-vibe-help-user") !== scope)) {
    return fail(403, "help.signin");
  }
  const body = await req.json().catch(() => null);
  const invalid = () => fail(400, "help.invalid");
  language = normalizeLanguage(body?.language) ?? language;
  if (!Array.isArray(body?.messages) || !body.messages.length || body.messages.length > 24 ||
      body.messages.at(-1)?.role !== "user") return invalid();
  const { platform = "web", page = "" } = body;
  if (!["web", "mobile", "desktop"].includes(platform) || typeof page !== "string" ||
      (body.language !== undefined && !["en", "es"].includes(body.language))) return invalid();
  const messages = [];
  for (const item of body.messages) {
    if (!["user", "assistant"].includes(item?.role) || typeof item.content !== "string") return invalid();
    const content = item.content.trim();
    if (!content || content.length > 4000) return invalid();
    messages.push({ role: item.role, content });
  }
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
