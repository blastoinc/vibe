import assert from "node:assert/strict";
import { accounts, digest } from "./accounts.mjs";
import { createVibeStore, handleVibeRequest } from "./bridge.mjs";
import { discoverCore, discoveryWithTrust } from "./trust.mjs";
import { catalog } from "../blasto/facts.mjs";

// Loads the browser module with the few globals it reads.
async function checkGuardedFetch() {
  const globals = { location: { search: "?locale=en" }, document: { documentElement: { lang: "en" } } };
  const names = [...Object.keys(globals), "fetch"];
  const previous = names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  const set = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  for (const [name, value] of Object.entries(globals)) set(name, value);
  try {
    const { guardedFetch, trustCodes } = await import("../website/public/vibe/trust.mjs");
    assert.deepEqual(trustCodes, catalog("trustCatalog").codes);
    const reply = (status, body) => {
      set("fetch", async () => Response.json(body, { status }));
      return guardedFetch("/api/coding/state");
    };
    for (const code of trustCodes) {
      await assert.rejects(reply(409, { ok: false, api_version: "v1", code }), { trust: true, code });
    }
    await assert.rejects(reply(409, { ok: false, api_version: "2026-12-22", trust: true, error: { code: "paused" } }),
      { trust: true, code: "paused" });
    for (const [status, body] of [
      [403, { ok: false, api_version: "v1", code: "archived", error: "Other" }],
      [403, { ok: false, api_version: "2026-12-23", code: "forbidden", error: "Coding" }],
      [500, { error: "No code" }],
    ]) {
      const response = await reply(status, body);
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), body); // The body is still unread for the caller.
    }
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

export async function checkTrust() {
  await checkGuardedFetch();
  const database = accounts(null, Date.now);
  const email = "test@example.org";
  database.state.users.push({ email, verified: true });
  database.state.sessions.push({ email, hash: digest("session"), expires: Date.now() + 60000 });
  const env = { CORE_URL: "https://core.example.org", VIBE_CORE_USER_TOKENS: JSON.stringify({ [email]: "personal" }) };
  const features = { api_version: "v1", base: "/api/trust", approvals: true, risk_tiers: true, dry_run: true,
    hard_caps: true, audit: true, undo: true, scoped_leases: true, secret_redaction: true,
    circuit_breakers: true, kill_switch: true, future: true };
  const store = createVibeStore();
  const calls = [];
  let block, respond;
  const ok = data => Response.json({ ok: true, api_version: "v1", ...data });
  const options = { env, database, async send(url, init) {
    assert.equal(url.origin, "https://core.example.org");
    if (url.pathname === "/api/capabilities") {
      assert.equal(init.headers.Authorization, undefined);
      return Response.json({ api_version: "2026-12-22", capabilities: { trust_guardrails: block } });
    }
    assert.equal(init.headers.Authorization, "Bearer personal");
    assert.equal(init.headers["X-Blasto-Surface"], "vibe");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers["X-Blasto-User-Id"], undefined);
    const path = url.pathname.slice("/api/trust/".length) + url.search;
    const body = init.body && JSON.parse(init.body);
    calls.push({ path, body });
    return respond(path, body);
  } };
  function request(path, body, headers) {
    return new Request("https://vibe.example.org/api/" + path, {
      method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
      headers: { authorization: "Bearer session", "content-type": "application/json",
        "x-blasto-user-id": "other", "accept-language": "es", ...headers },
    });
  }
  const api = (path, body, headers) => handleVibeRequest(request(path, body, headers), store, options);
  const projects = "vibe/projects";
  const project = (await (await api(projects, { name: "Legacy" })).json()).project;
  assert.equal((await (await api("capabilities")).json()).capabilities.trust_guardrails, undefined);
  block = { ...features, api_version: "v2" };
  assert.equal((await api(projects, { name: "Blocked" })).status, 502);
  env.VIBE_CORE_URL = "https://legacy.example.org";
  block = { ...features, approvals: false };
  assert.equal((await api("trust/approvals")).status, 404);
  block = features;
  const discovery = await (await api("capabilities")).json();
  assert.equal(discovery.api_version, "2026-12-22");
  assert.equal(discovery.capabilities.trust_guardrails.future, undefined);
  env.VIBE_CORE_URL = env.CORE_URL;
  delete env.CORE_URL;
  assert.deepEqual(await (await api("capabilities")).json(), discovery);
  assert.equal((await api("trust/audit", null, { authorization: "" })).status, 401);
  assert.equal((await api("trust/leases", {})).status, 404);
  assert.equal((await api("trust/actions/commit", {})).status, 404);
  assert.equal((await api("trust/breakers/1/reset", { reason: " " })).status, 400);
  assert.equal((await api("trust/kill-switch/resume", { scope: "bot", reason: "ok" })).status, 400);
  assert.equal((await api("trust/kill-switch/pause", { scope: "user" }, { origin: "https://other.example" })).status, 403);
  assert.equal(calls.length, 0);

  respond = () => ok({});
  await api("trust/kill-switch/pause", { scope: "user", scope_id: "other", actor: "other" });
  assert.deepEqual(calls.pop().body, { scope: "user", surface: "vibe" });
  await api("trust/kill-switch/resume", { scope: "org", scope_id: "a/b", reason: "fixed" });
  assert.deepEqual(calls.pop().body, { scope: "org", scope_id: "a/b", surface: "vibe", reason: "fixed" });
  await api("trust/breakers/a%2Fb/reset", { reason: "fixed" });
  assert.deepEqual(calls.pop(), { path: "breakers/a%2Fb/reset", body: { surface: "vibe", reason: "fixed" } });
  await api("trust/approvals/a%2Fb/approve", { actor: "other" });
  assert.deepEqual(calls.pop(), { path: "approvals/a%2Fb/approve", body: { surface: "vibe" } });
  await api("trust/approvals/a%2Fb/deny", { actor: "other", surface: "admin" });
  assert.deepEqual(calls.pop(), { path: "approvals/a%2Fb/deny", body: { surface: "vibe" } });
  await api("trust/audit/a%2Fb/undo", { undo: { code: "invalid" } });
  assert.deepEqual(calls.pop(), { path: "audit/a%2Fb/undo", body: { surface: "vibe" } });
  await api("trust/usage?bot_id=a%2Fb&actor=other");
  assert.equal(calls.pop().path, "usage?bot_id=a%2Fb");
  respond = () => new Response("id,at", { headers: { "Content-Type": "text/csv" } });
  assert.equal(await (await api("trust/audit/export?q=jobs.submit&format=csv")).text(), "id,at");
  assert.equal(calls.pop().path, "audit/export?q=jobs.submit&format=csv");
  respond = () => ok({ preview: "[redacted]", decision: "deny", code: "paused" });
  const dry = await api("trust/dry-run", { action: "github.merge", actor: "other", lease_token: "hidden" });
  assert.equal((await dry.json()).preview, "[redacted]");
  assert.deepEqual(calls.pop(), { path: "dry-run", body: { action: "github.merge", surface: "vibe" } });

  const before = store.projects.length;
  const write = extra => api(projects, { name: "Guarded", ...extra });
  respond = () => ok({ decision: "approval_required", approval: { id: "once", status: "pending", preview: "safe" } });
  const pending = await write();
  assert.equal(pending.status, 409);
  assert.equal((await pending.json()).approval.id, "once");
  const evaluated = calls.pop();
  assert.equal(evaluated.path, "evaluate");
  assert.equal(evaluated.body.action, "tasks.write");
  assert.equal(store.projects.length, before);
  respond = () => ok({ decision: "allow", audit_id: "audit" });
  assert.equal((await write({ approval_id: "once" })).status, 201);
  assert.deepEqual(calls.pop(), { path: "actions/commit", body: { ...evaluated.body, approval_id: "once" } });
  assert.equal(store.projects.length, before + 1);
  respond = () => Response.json({ ok: false, api_version: "v1", code: "cap_exceeded", frozen: true,
    error: "private", alerts: [{ threshold: 75 }, { threshold: 90 }] }, { status: 429 });
  const frozen = await write();
  assert.equal(frozen.status, 429);
  const failure = await frozen.json();
  assert.ok(failure.frozen && failure.alerts.length === 2 && !JSON.stringify(failure).includes("private"));
  for (const code of ["paused", "breaker_open", "approval_invalid"]) {
    respond = () => ok({ decision: "deny", code });
    const denied = await write({ approval_id: "spent" });
    assert.equal(denied.status, 409);
    assert.equal((await denied.json()).error.code, code);
  }
  respond = () => ok({ decision: "allow" });
  assert.equal((await write()).status, 502); // Missing commit audit ID.
  assert.equal(store.projects.length, before + 1);
  calls.length = 0;

  env.VIBE_CORE_BOTS = JSON.stringify({ [email]: "builder" });
  const path = projects + "/" + project.id + "/actions";
  const action = { type: "create_task", title: "Task", task_id: "job", bot_id: "builder" };
  respond = (path, body) => {
    if (path === "redact") return ok({ value: { ...body.value, title: "[redacted]" } });
    if (path === "leases") return ok({ lease_token: "private", lease: { id: "a/b" } });
    if (path === "leases/verify") return ok({ valid: true });
    return ok({ decision: "allow", audit_id: "audit" });
  };
  assert.equal((await api(path, { ...action, type: "invalid" })).status, 400);
  assert.deepEqual(calls.splice(0), [{ path: "breakers/signals", body: {
    bot_id: "builder", service: "vibe", signal: "invariant", source: "vibe" } }]);
  const normal = respond;
  respond = (path, body) => path === "leases/verify" ? ok({ valid: false }) : normal(path, body);
  assert.equal((await api(path, action)).status, 403);
  assert.equal(store.projects[0].actions.length, 0);
  assert.deepEqual(calls.splice(0).map(c => c.path), ["redact", "evaluate", "leases", "leases/verify",
    "leases/a%2Fb/revoke"]);
  respond = normal;
  const result = await api(path, action);
  assert.equal(result.status, 201);
  assert.deepEqual(calls.map(c => c.path), ["redact", "evaluate", "leases", "leases/verify", "actions/commit",
    "leases/a%2Fb/revoke"]);
  const lease = { bot_id: "builder", task_id: "job", surface: "vibe", scopes: ["tasks:write"] };
  assert.deepEqual(calls[2].body, { ...lease, ttl_seconds: 60 });
  assert.deepEqual(calls[3].body, { ...lease, lease_token: "private" });
  assert.deepEqual(calls[4].body, { ...calls[1].body, lease_token: "private" });
  assert.equal(store.projects[0].actions[0].title, "[redacted]");
  assert.ok(!(await result.text()).includes("private") && !JSON.stringify(store).includes("private"));
  calls.length = 0;

  const ownerDb = accounts(null, Date.now);
  ownerDb.state.users.push({ email, verified: true, role: "owner" });
  ownerDb.state.sessions.push({ email, hash: digest("session"), expires: Date.now() + 60000 });
  const memberDb = accounts(null, Date.now);
  memberDb.state.users.push({ email: "member@example.org", verified: true, role: "member" });
  memberDb.state.sessions.push({ email: "member@example.org", hash: digest("member"), expires: Date.now() + 60000 });
  const delegated = [];
  const fallbackEnv = { CORE_URL: "https://core.example.org", CORE_API_TOKEN: "service" };
  const fallback = { env: fallbackEnv, database: ownerDb, async send(url, init) {
    if (url.pathname === "/api/capabilities") {
      return Response.json({ api_version: "2026-12-22", capabilities: { trust_guardrails: features } });
    }
    assert.equal(init.headers.Authorization, "Bearer service");
    assert.equal(init.headers["X-Blasto-User-Id"], email);
    delegated.push(url.pathname);
    return ok({});
  } };
  const { capabilities: shown } = await discoveryWithTrust({ capabilities: {} }, fallback);
  assert.deepEqual([shown.trust_guardrails.api_version, shown.trust_guardrails.base], ["v1", "/api/trust"]);
  const ownerApi = (path, headers) => handleVibeRequest(request(path, null, headers), store, fallback);
  assert.equal((await ownerApi("trust/approvals")).status, 200);
  assert.deepEqual(delegated, ["/api/trust/approvals"]);

  // Core keeps an approval with the person who asked for it, so their own sign-in answers it first.
  Object.assign(fallbackEnv, { CORE_SSO_URL: "https://core.example.org", CORE_SSO_CLIENT_SECRET: "test-secret" });
  Object.assign(ownerDb.state.sessions[0], { core_sid: "s-owner", checked_at: Date.now() });
  const service = fallback.send, asPerson = [];
  let answer = 200;
  fallback.send = async (url, init) => {
    if (!init.headers["X-Blasto-Session"]) return service(url, init);
    asPerson.push([url.pathname, init.headers["X-Blasto-Session"], init.headers["X-Blasto-User-Id"], init.headers.Authorization.split(" ")[0]]);
    return answer === 200 ? ok({}) : Response.json({ ok: false, api_version: "v1", code: "denied" }, { status: answer });
  };
  const decide = () => handleVibeRequest(request("trust/approvals/a/approve", {}), store, fallback).then(response => response.status);
  delegated.length = 0;
  assert.equal(await decide(), 200);
  assert.deepEqual(asPerson.pop(), ["/api/trust/approvals/a/approve", "s-owner", undefined, "Basic"]);
  assert.deepEqual(delegated, []);
  for (answer of [401, 403, 404]) assert.equal(await decide(), 200, "the service credential from before still answers");
  assert.equal(delegated.length, 3);
  answer = 409;
  assert.equal(await decide(), 409);
  assert.equal(delegated.length, 3, "any other refusal is final");
  asPerson.length = 0;
  assert.equal((await ownerApi("trust/approvals")).status, 200);
  assert.deepEqual(asPerson, [], "the rest of Trust keeps its credential");

  // With only Core sign-in set up, the approvals flag comes from that Core, and nothing secret goes along.
  const { CORE_URL } = fallbackEnv;
  delete fallbackEnv.CORE_URL;
  fallbackEnv.CORE_SSO_URL = "https://signin.example.org";
  let approvals = true;
  const urls = [];
  fallback.send = async (url, { headers }) => {
    urls.push([String(url), headers["X-Blasto-Session"], headers.Authorization?.split(" ")[0]]);
    return url.pathname === "/api/capabilities" ?
      Response.json({ capabilities: { trust_guardrails: { api_version: "v1", base: "/api/trust", audit: true, approvals } } }) : ok({});
  };
  const capabilities = ["https://signin.example.org/api/capabilities", undefined, undefined];
  assert.equal(await decide(), 200);
  assert.deepEqual(urls.splice(0), [capabilities, ["https://signin.example.org/api/trust/approvals/a/approve", "s-owner", "Basic"]]);
  approvals = false;
  assert.equal(await decide(), 404);
  assert.deepEqual(urls.splice(0), [capabilities], "Core does not offer approvals");
  assert.equal((await ownerApi("trust/audit")).status, 403, "the rest of Trust still needs a Core address");
  assert.deepEqual(urls, []);

  // With two Cores, the flag counts of the one that gets the request.
  Object.assign(fallbackEnv, { CORE_URL });
  const steps = () => urls.splice(0).map(([url]) => url.replace("https://", "").replace(".example.org/api", "").replace("trust/approvals/a/", ""));
  const offers = {};
  let refusal;
  fallback.send = async (url, { headers }) => {
    urls.push([String(url)]);
    const at = url.hostname.split(".")[0];
    if (url.pathname === "/api/capabilities") {
      return Response.json({ capabilities: { trust_guardrails: { api_version: "v1", base: "/api/trust", approvals: offers[at] } } });
    }
    assert.equal(headers.Authorization.split(" ")[0], at === "signin" ? "Basic" : "Bearer");
    return at === "signin" && refusal ? Response.json({ ok: false, api_version: "v1", code: "not_found" }, { status: refusal }) : ok({});
  };
  offers.signin = true;
  assert.equal((await discoverCore(fallback, "s-owner")).trust_guardrails.base, "/api/trust");
  urls.length = 0;
  const signIn = ["signin/capabilities", "signin/approve"], other = ["core/capabilities", "core/approve"];
  Object.assign(offers, { signin: true, core: false });
  assert.equal(await decide(), 200);
  assert.deepEqual(steps(), signIn);
  refusal = 404;
  assert.equal(await decide(), 404, "the other Core has no approvals");
  assert.deepEqual(steps(), [...signIn, "core/capabilities"]);
  offers.core = true;
  assert.equal(await decide(), 200);
  assert.deepEqual(steps(), [...signIn, ...other]);
  offers.signin = false;
  assert.equal(await decide(), 200);
  assert.deepEqual(steps(), ["signin/capabilities", ...other]);
  delete fallbackEnv.CORE_SSO_URL;
  fallback.send = service;

  fallback.database = memberDb;
  assert.equal((await handleVibeRequest(request("trust/approvals", null, { authorization: "Bearer member" }),
    store, fallback)).status, 403);
}
