import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { capabilities } from "./bridge.mjs";
import { articlesFor, retrieve } from "./help.mjs";
import { createVibe } from "./server.mjs";

export async function checkHelp() {
  const en = articlesFor("en");
  const es = articlesFor("es");
  assert.equal(en.length, 6);
  assert.deepEqual(en.map(a => a.id), es.map(a => a.id));
  for (const [i, article] of en.entries()) {
    for (const field of ["title", "category", "summary", "body", "keywords"]) {
      assert.ok(article[field].length && es[i][field].length);
      assert.notDeepEqual(article[field], es[i][field]);
    }
  }
  assert.equal(retrieve(es, "¿Cómo uso la aplicación MOVIL?")[0].id, "apps");
  assert.equal(retrieve(en, "git branch")[0].id, "git");
  assert.deepEqual(retrieve(en, "what is the xyzzy"), en.slice(0, 3));
  const weighted = ["body", "title"].map(field => ({
    title: "", summary: "", body: "", keywords: [], [field]: "example",
  }));
  assert.equal(retrieve(weighted, "example")[0], weighted[1]);
  assert.ok(capabilities.capabilities.in_app_docs && capabilities.capabilities.help_assistant);

  const email = "owner@example.org";
  const env = { BLASTO_INVITE_CODES: "CI-CODE", VIBE_OWNER_KEY: "bootstrap", CORE_API_TOKEN: "heartbeat",
    CORE_URL: "https://core.example.org/", VIBE_CORE_URL: "https://legacy.example.org/",
    VIBE_CORE_USER_TOKENS: JSON.stringify({ [email]: "personal" }) };
  const calls = [];
  let mode = "ready";
  const { server, mail } = createVibe({ env, async sendCore(url, options) {
    if (url.pathname === "/api/capabilities") return Response.json({ capabilities: {} });
    if (url.pathname === "/api/state" || url.pathname === "/api/setup/walkthrough/progress") {
      return Response.json({ ok: true });
    }
    calls.push({ url: String(url), auth: options.headers.Authorization, body: JSON.parse(options.body) });
    if (mode === "pending") return Response.json({ ok: false, api_version: "v1",
      code: "approval_required", approval: { id: "pending", status: "pending" } }, { status: 409 });
    if (mode === "offline") throw Error("private failure");
    return Response.json({ ok: true, ai_configured: mode === "ready", answer: "Review the diff.",
      provider: "local", model: "demo", citations: [{ id: "git" }, { id: "unknown" }] });
  } });
  async function call(path, data, status = 200, headers = {}) {
    const req = Readable.from(data ? [JSON.stringify(data)] : []);
    req.url = "/api/" + path;
    req.method = data ? "POST" : "GET";
    req.headers = { "content-type": "application/json", "accept-language": "es-MX", ...headers };
    const res = { statusCode: 200, setHeader() {}, end(text) { this.body = JSON.parse(text); } };
    await server.listeners("request")[0](req, res);
    assert.equal(res.statusCode, status, path);
    return res.body;
  }
  const discovery = await call("capabilities");
  assert.ok(discovery.help_assistant && discovery.in_app_docs);
  await call("help/docs", null, 401, { "x-blasto-user-id": email });
  await call("help/ask", {}, 401);
  const login = { email, password: "a long test password", mobile: true };
  const { token } = await call("auth/signup", { ...login, token: "bootstrap", invite_code: "ci-code" });
  const auth = { authorization: "Bearer " + token };
  const verification = mail.outbox.find(item => item.type === "email_verification");
  await call("auth/verify-email/confirm", { token: verification.text.split("#email_verification=")[1] });
  const docs = await call("help/docs", null, 200, auth);
  assert.deepEqual(docs.articles, es);
  assert.equal(docs.rule_example.article, "planning");
  assert.match(docs.rule_example.test, /valid\(0\) === false/);
  assert.ok(docs.app_version && docs.categories.includes(es[0].category));
  await call("auth/login", { ...login, preferred_language: "en-US" });
  assert.equal((await call("help/docs", null, 200, auth)).language, "en");
  assert.equal((await call("help/docs?lang=es", null, 200, auth)).language, "es");

  const question = { role: "user", content: " git " };
  const ask = (messages, status = 200, extra = {}) =>
    call("help/ask", { messages, ...extra }, status, auth);
  for (const messages of [null, [], Array(25).fill(question), [null], [{ role: "assistant", content: "hi" }],
    [{ role: "system", content: "hi" }, question], ...[" ", 42, "a".repeat(4001)].map(content => [{ ...question, content }])]) {
    await ask(messages, 400);
  }
  await call("help/ask", { messages: [question] }, 403, { ...auth, "x-vibe-help-user": "stale" });
  assert.equal(calls.length, 0);
  const answer = await ask([question], 200, { platform: "desktop", page: "/vibe/", docs: [], product: "other" });
  assert.deepEqual(calls[0], { url: "https://core.example.org/api/help/ask", auth: "Bearer personal",
    body: { product: "vibe", language: "en", platform: "desktop", page: "/vibe/",
      messages: [{ role: "user", content: "git" }], docs: retrieve(en, "git") } });
  assert.equal(answer.answer, "Review the diff.");
  assert.ok(answer.ai_configured && answer.provider === "local" && answer.model === "demo");
  assert.deepEqual(answer.citations, [{ id: "git", title: en[3].title, category: en[3].category }]);
  delete env.CORE_URL;
  mode = "pending";
  assert.equal((await ask([question], 409)).approval.id, "pending");
  assert.equal(calls[1].url, "https://legacy.example.org/api/help/ask");
  mode = "ready";
  await ask([question], 200, { approval_id: "pending" });
  assert.deepEqual(calls[2].body, { ...calls[1].body, approval_id: "pending" });
  assert.ok(calls.every(call => call.url.endsWith("/api/help/ask")));
  for (mode of ["unconfigured", "offline", "disconnected"]) {
    if (mode === "disconnected") delete env.VIBE_CORE_USER_TOKENS;
    const fallback = await ask([question], 200, { language: "es" });
    assert.equal(fallback.ai_configured, false);
    assert.equal(fallback.provider, null);
    assert.equal(fallback.model, null);
    assert.ok(fallback.answer.includes(es[3].body.split("\n")[0]));
    assert.deepEqual(fallback.citations, [{ id: "git", title: es[3].title, category: es[3].category }]);
  }
  assert.equal(calls.length, 5);
  await ask(Array(24).fill({ role: "user", content: "x".repeat(4000) }));
}
