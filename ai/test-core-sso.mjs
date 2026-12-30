import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign as signBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createVibe } from "./server.mjs";
import { accounts, coreSession } from "./accounts.mjs";
import { createVibeServer } from "./vibe-server.mjs";

const core = "https://core.example.org";
const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const newKey = () => crypto.subtle.generateKey(
  { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"]);
const pair = await newKey();
const publicJwk = { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid: "k1" };
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
async function sign(claims, typ = "JWT", key = pair.privateKey) {
  const data = encode({ alg: "RS256", kid: "k1", typ }) + "." + encode(claims);
  return data + "." + Buffer.from(await crypto.subtle.sign(algorithm, key, Buffer.from(data))).toString("base64url");
}

const roles = { admin: ["vibe:read", "vibe:chat", "vibe:code", "vibe:admin"],
  developer: ["vibe:read", "vibe:chat", "vibe:code"], viewer: ["vibe:read"], none: [] };
const user = (sub, app_role, extra) => ({ sub, email: sub + "@example.org", username: sub, core_role: "member",
  app_role, permissions: roles[app_role], ...extra });

const servers = [];
after(() => {
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
});
async function serve(server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const base = "http://127.0.0.1:" + server.address().port;
  return async (path, { body, form, method = body || form ? "POST" : "GET", status = 200, ...headers } = {}) => {
    const response = await fetch(base + path, { method, redirect: "manual",
      body: form ? new URLSearchParams(form) : body && JSON.stringify(body),
      headers: { ...(!form && { "Content-Type": "application/json" }), ...headers } });
    const text = await response.text();
    assert.equal(response.status, status, path + " " + text);
    return { headers: response.headers, cookies: response.headers.getSetCookie(), text,
      get data() { return JSON.parse(text); } };
  };
}

// A small Core with the behavior of cloudflare/src/idp.ts, plus the two Vibe servers that share its accounts.
async function setup(extra) {
  let time = Date.now();
  const now = () => time;
  const idp = { down: false, calls: [], sessions: {}, codes: {}, users: {
    owner: user("owner", "admin", { core_role: "owner" }), dev: user("dev", "developer"),
    viewer: user("viewer", "viewer"), stranger: user("stranger", "none") } };
  let count = 0;
  const open = name => {
    const sid = "sid-" + name + "-" + ++count;
    idp.sessions[sid] = name;
    return sid;
  };
  const claims = (sid, more) => ({ iss: core, aud: "vibe", azp: "vibe", app: "vibe", sid, sub: idp.sessions[sid],
    iat: Math.floor(time / 1000), exp: Math.floor(time / 1000) + 300, ...more });
  async function send(url, { method = "GET", body, headers } = {}) {
    const { origin, pathname: path } = new URL(url);
    assert.equal(origin, core);
    if (path === "/api/profile/theme") {
      idp.calls.push({ path, method, headers, body: body && JSON.parse(body) });
      if (idp.down) return Response.json({ error: "offline" }, { status: 503 });
      if (body) idp.theme = JSON.parse(body).theme_preference;
      return Response.json({ theme_preference: idp.theme ?? "system", private: "never forward" });
    }
    const data = Object.fromEntries(body ?? []);
    idp.calls.push({ path, data });
    if (idp.down) throw new Error("offline");
    if (path === "/.well-known/jwks.json") return Response.json({ keys: [publicJwk] });
    assert.equal(method, "POST");
    assert.equal(data.client_id, "vibe");
    if (data.client_secret !== "test-secret") return Response.json({ error: "invalid_client" }, { status: 401 });
    if (path === "/revoke") {
      delete idp.sessions[data.token];
      return Response.json({ ok: true });
    }
    if (path === "/introspect") {
      await idp.slow;
      assert.equal(data.app, "vibe");
      const sid = data.token.includes(".") ? JSON.parse(Buffer.from(data.token.split(".")[1], "base64url")).sid : data.token;
      const found = idp.users[idp.sessions[sid]];
      return Response.json(found ? { active: true, sid, ...found } : { active: false });
    }
    assert.equal(path, "/token");
    let sid, nonce;
    if (data.grant_type === "password") {
      const found = Object.values(idp.users).find(row => [row.email, row.username].includes(data.username));
      if (!found || data.password !== "core password") return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (found.mfa && data.mfa_code !== "123456") return Response.json({ error: "mfa_required" }, { status: 403 });
      sid = open(found.sub);
    } else {
      const grant = idp.codes[data.code];
      delete idp.codes[data.code];
      if (!grant || grant.redirect_uri !== data.redirect_uri ||
          grant.code_challenge !== createHash("sha256").update(data.code_verifier).digest("base64url")) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      ({ sid, nonce } = grant);
    }
    return Response.json({ sid, token_type: "Bearer", id_token: await sign(claims(sid, { token_use: "id", nonce, ...idp.claims })) });
  }

  const document = { text: undefined, onRestore() {}, async ready() {}, async flush() {}, write(text) { this.text = text; } };
  const env = { CORE_SSO_URL: core + "/", CORE_SSO_CLIENT_SECRET: "test-secret", CORE_API_TOKEN: "core.heartbeat.key",
    VIBE_WORKER_TOKEN: "worker-key", VIBE_OWNER_KEY: "bootstrap", BLASTO_INVITE_CODES: "CI-CODE", ...extra };
  const publicOrigin = () => "https://vibe.example.org";
  const app = await serve(createVibe({ env, document, now, publicOrigin, sendCore: send }).server);
  const workspace = await serve(createVibeServer(undefined, { env, send,
    database: () => accounts({ text: document.text }, now, true) }));

  // Follows the browser to Core and back.
  async function authorize(name, more) {
    const start = await app("/api/auth/sso/login", { status: 302 });
    const query = Object.fromEntries(new URL(start.headers.get("location")).searchParams);
    idp.codes.code = { sid: open(name), ...query, ...more };
    return { start, query, state: start.cookies[0].split(";")[0] };
  }
  async function signIn(name) {
    const { query, state } = await authorize(name);
    const done = await app("/api/auth/sso/callback?code=code&state=" + query.state, { status: 302, cookie: state });
    return { cookie: done.cookies[0].split(";")[0], sid: Object.keys(idp.sessions).at(-1), done };
  }
  const me = async headers => (await app("/api/auth/me", headers)).data.user;
  return { idp, app, workspace, authorize, signIn, me, claims, open, env, send,
    state: () => JSON.parse(document.text), wait(ms) { time += ms; } };
}

test("sign-in uses PKCE, state and nonce and creates a session tied to Core", async () => {
  const { app, idp, authorize, signIn, me, state } = await setup();
  const { start, query, state: cookie } = await authorize("owner");
  assert.ok(start.headers.get("location").startsWith(core + "/authorize?"));
  assert.equal(query.redirect_uri, "https://vibe.example.org/api/auth/sso/callback");
  assert.equal(query.response_type, "code");
  assert.equal(query.scope, "openid profile email");
  assert.equal(query.code_challenge_method, "S256");
  assert.match(query.code_challenge, /^[\w-]{43}$/);
  for (const part of ["HttpOnly", "SameSite=Lax", "Max-Age=300", "Path=/", "Secure"]) assert.ok(start.cookies[0].includes(part));

  const callback = "/api/auth/sso/callback?code=code&state=";
  await app(callback + "other", { status: 400, cookie });
  await app(callback + query.state, { status: 400 });
  assert.equal(idp.calls.length, 0);

  const { cookie: session, done, sid } = await signIn("owner");
  assert.equal(done.headers.get("location"), "/");
  assert.match(done.cookies[0], /^vibe=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Lax;.*Secure$/);
  assert.match(done.cookies[1], /^blasto_sso_state=;.*Max-Age=0/);
  assert.ok(done.cookies.some(value => /^blasto_sso_auto=;.*Max-Age=0/.test(value)));
  assert.ok(done.cookies.some(value => /^blasto_sso_skip=;.*Max-Age=0/.test(value)));
  assert.deepEqual(await me({ cookie: session }), { email: "owner@example.org", role: "owner", verified: true,
    app_role: "admin", permissions: roles.admin, read_only: false });
  const saved = state();
  assert.equal(saved.sessions[0].core_sid, sid);
  assert.equal(saved.users[0].core_sub, "owner");

  // Signing in again, also after an email change in Core, keeps the account.
  idp.users.owner.email = "new@example.org";
  await signIn("owner");
  assert.deepEqual(state().users.map(row => row.email), ["owner@example.org"]);
  // Another Core user cannot take over a linked account.
  idp.users.dev.email = "owner@example.org";
  const other = await authorize("dev");
  await app(callback + other.query.state, { status: 409, cookie: other.state });
});

test("sign-in returns to the checked page the visitor asked for", async () => {
  const { app, idp, signIn, open } = await setup();
  const page = "/vibe/index.html?project=a-1";
  const asked = "?next=" + encodeURIComponent(page);
  const start = async (query, name = "dev") => {
    const login = await app("/api/auth/sso/login" + query, { status: 302 });
    const params = Object.fromEntries(new URL(login.headers.get("location")).searchParams);
    idp.codes.code = { sid: open(name), ...params };
    return { path: "/api/auth/sso/callback?code=code&state=" + params.state, cookie: login.cookies[0].split(";")[0] };
  };
  const { path, cookie } = await start(asked);
  assert.equal((await app(path, { status: 302, cookie })).headers.get("location"), page);
  // A refusal keeps the page for the next attempt.
  const refused = await start(asked, "stranger");
  assert.equal((await app(refused.path, { status: 302, cookie: refused.cookie, accept: "text/html" })).headers.get("location"),
    "/?sso_error=ACCESS_DENIED&next=" + encodeURIComponent(page));

  const session = (await signIn("dev")).cookie;
  for (const headers of [{}, { cookie: session }]) {
    assert.equal((await app("/api/auth/me" + asked, headers)).data.return_path, page);
    assert.ok(!("return_path" in (await app("/api/auth/me", headers)).data));
  }
  for (const target of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil.com", "/vibe//evil.com",
    "/vibe/../api/projects", "/vibe/%2e%2e/", "/vibe/?project=//evil.com", "/api/auth/logout", "/vibe/\r\nX: 1", "\0"]) {
    const query = "?next=" + encodeURIComponent(target);
    assert.ok(!("return_path" in (await app("/api/auth/me" + query)).data), target);
    const attempt = await start(query);
    assert.equal(attempt.cookie.split(".").length, 3, target);
    assert.equal((await app(attempt.path, { status: 302, cookie: attempt.cookie })).headers.get("location"), "/", target);
    // The cookie is checked too.
    const { path, cookie } = await start("");
    const changed = cookie + "." + Buffer.from(target).toString("base64url");
    assert.equal((await app(path, { status: 302, cookie: changed })).headers.get("location"), "/", target);
  }
});

async function launchDocker(t, accountState) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const admin = createServer((req, res) => {
    const time = hours => new Date(Date.now() + hours * 3600000).toISOString();
    const payload = encode({ plan: "team", issuedAt: time(-1), nextCheckInAt: time(1), expires_at: null, offlineGraceHours: 72,
      state: "active", access: "active", entitlements: { products: ["vibe"] } });
    res.end(JSON.stringify({ ok: true, signed: payload + "." + signBytes(null, Buffer.from(payload), privateKey).toString("base64url") }));
  }).listen(0, "127.0.0.1");
  const spare = createServer().listen(0, "127.0.0.1");
  await Promise.all([once(admin, "listening"), once(spare, "listening")]);
  const port = spare.address().port;
  await new Promise(resolve => spare.close(resolve));
  const dir = mkdtempSync(join(tmpdir(), "vibe-docker-"));
  if (accountState) writeFileSync(join(dir, "accounts.json"), JSON.stringify(accountState), { mode: 0o600 });
  const child = spawn(process.execPath, [fileURLToPath(new URL("docker-entry.mjs", import.meta.url))], { cwd: dir, stdio: "ignore",
    env: { PATH: process.env.PATH, PORT: port, BLASTO_LOCAL_MODE: "true", BLASTO_LICENSE_KEY: "test", CORE_SSO_URL: core,
      BLASTO_ADMIN_URL: "http://127.0.0.1:" + admin.address().port, VIBE_DB: join(dir, "accounts.json"),
      VIBE_STATE: join(dir, "state.json"), VIBE_URL: "http://localhost:" + port,
      LICENSE_ED25519_PUBLIC_KEY: publicKey.export({ type: "spki", format: "der" }).toString("base64url") } });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
    admin.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (let attempt = 0; ; attempt++) {
    // A signed-out visit may start a silent Core check (302), which still means the launcher is up.
    if (await fetch("http://localhost:" + port + "/", { redirect: "manual" }).then(response => response.status < 500, () => false)) break;
    assert.ok(attempt < 100 && child.exitCode === null, "The launcher did not start");
    await sleep(100);
  }
  return port;
}

test("the Docker launcher keeps a project link through sign-in", async t => {
  const port = await launchDocker(t);
  const visit = async (path, host = "localhost") => (await fetch("http://" + host + ":" + port + path,
    { headers: { Accept: "text/html" }, redirect: "manual" })).headers.get("location");
  const page = "/vibe/index.html?project=a-1";
  const next = "?next=" + encodeURIComponent(page);
  assert.equal(await visit(page), "/" + next);
  assert.equal(await visit("/vibe/"), "/");
  // Since the silent Core SSO change, / on another host moves to the public address, so this lands on /.
  assert.equal(await visit("//evil.com"), "http://localhost:" + port + "/");
  assert.equal(await visit("/vibe/?project=//evil.com"), "/");
  // Sign-in moves to the public address first and takes the page along.
  assert.equal(await visit("/api/auth/sso/login" + next, "127.0.0.1"), "http://localhost:" + port + "/api/auth/sso/login" + next);
  assert.ok((await visit("/api/auth/sso/login" + next)).startsWith(core + "/authorize?"));
});

test("Docker forwards signed-in context requests and accepts peer tokens only for sync", async t => {
  const { signIn, state } = await setup();
  const owner = { cookie: (await signIn("owner")).cookie };
  const member = { cookie: (await signIn("dev")).cookie, "x-blasto-user-id": "owner@example.org" };
  const origin = "http://localhost:" + await launchDocker(t, state());
  const path = "/api/context/system";
  const start = await fetch(origin + "/api/auth/sso/login?next=%2Fvibe%2Fidea-generator.html", { redirect: "manual" });
  assert.ok(start.headers.getSetCookie().some(cookie => cookie.startsWith("blasto_sso_state=")));
  async function call(url, headers, body, status = 200, method = body ? "POST" : "GET") {
    const response = await fetch(origin + url, { method, headers: { "Content-Type": "application/json", ...headers },
      body: body && JSON.stringify(body), redirect: "manual" });
    assert.equal(response.status, status, method + " " + url);
    return response.json();
  }
  // Vibe Desktop and Vibe Mobile check this before anyone signs in. It says nothing else.
  assert.deepEqual(await call("/api/health"), { ok: true });
  await call("/api/health/details", {}, undefined, 401);
  const setupFlags = (await call("/api/capabilities")).capabilities;
  const workspaceFlags = (await call("/api/capabilities?view=workspace", owner)).capabilities;
  for (const flag of ["system_context", "context_global"]) {
    assert.ok(setupFlags.includes(flag));
    assert.equal(workspaceFlags[flag], true);
  }
  await call(path, {}, undefined, 401);
  const settings = { peer_tokens: { core_token: "test-context-peer" } };
  await call(path + "/settings", member, settings, 403, "PUT");
  const saved = await call(path + "/settings", { ...owner, origin }, settings, 200, "PUT");
  assert.equal(saved.peer_auth.core, true);
  assert.ok(!JSON.stringify(saved).includes(settings.peer_tokens.core_token));
  const body = { entry: { category: "goal", content: "Publish a field guide" } };
  await call(path + "/learn", { ...member, origin: "https://foreign.test" }, body, 403);
  const { learned, api_version } = await call(path + "/learn", { ...member, origin }, body);
  assert.equal(api_version, "2026-12-22");
  assert.deepEqual((await call(path, owner)).entries, []);
  const peer = { authorization: "Bearer " + settings.peer_tokens.core_token };
  const snapshot = { source_service: "core", entries: [], user_ref: "dev" };
  await call(path, peer, undefined, 401);
  await call(path + "/sync", { authorization: "Bearer wrong" }, snapshot, 401);
  await call(path + "/sync", peer, { entries: [] }, 400);
  assert.deepEqual((await call(path + "/sync", peer, snapshot)).entries, learned);
});

test("a tampered token or a missing role is refused", async () => {
  const { app, idp, authorize, signIn, me } = await setup();
  const attempt = async (name, status, headers) => {
    const { query, state } = await authorize(name);
    const result = await app("/api/auth/sso/callback?code=code&state=" + query.state, { status, cookie: state, ...headers });
    assert.ok(result.cookies.every(value => !value.startsWith("vibe=")));
    return result;
  };
  for (const claims of [{ nonce: "other" }, { aud: "bots" }, { iss: "https://other.example.org" }, { exp: 1 }]) {
    idp.claims = claims;
    await attempt("dev", 400);
  }
  delete idp.claims;
  assert.equal((await attempt("stranger", 403)).data.code, "ACCESS_DENIED");
  const page = await attempt("stranger", 302, { accept: "text/html", "accept-language": "es" });
  assert.equal(page.headers.get("location"), "/?sso_error=ACCESS_DENIED");
  const pageHtml = await app("/?sso_error=ACCESS_DENIED", { status: 200, accept: "text/html" });
  assert.match(pageHtml.text, /id="authAlert"/);
  assert.match(pageHtml.text, /id="ssoOther"/);
  // A single Vibe permission is enough without a role.
  idp.users.stranger.permissions = ["vibe:chat"];
  assert.equal((await me({ cookie: (await signIn("stranger")).cookie })).role, "member");
});

test("viewers can read but not change workspaces or coding", async () => {
  const { signIn, workspace, idp, wait } = await setup();
  const viewer = { cookie: (await signIn("viewer")).cookie };
  const dev = { cookie: (await signIn("dev")).cookie };
  await workspace("/api/projects", { status: 401, "x-blasto-user-id": "dev@example.org" });
  const { data } = await workspace("/api/projects", { ...dev, body: { name: "One" }, "x-blasto-user-id": "owner@example.org" });
  assert.equal(data.project.owner_user_id, "dev@example.org");
  assert.deepEqual((await workspace("/api/projects", viewer)).data.projects, []);
  assert.equal((await workspace("/api/projects", { ...viewer, body: { name: "No" }, status: 403 })).data.code, "READ_ONLY");
  await workspace("/api/settings", { ...viewer, method: "PUT", body: { settings: {} }, status: 403 });

  // A changed role applies within 15 seconds without signing in again.
  Object.assign(idp.users.dev, { app_role: "viewer", permissions: roles.viewer });
  wait(15000);
  await workspace("/api/projects", { ...dev, body: { name: "Two" }, status: 403 });
});

test("System Context uses the current Core subject and refreshes global access within 15 seconds", async () => {
  const { workspace, signIn, idp, wait } = await setup();
  const path = "/api/context/system";
  const owner = { cookie: (await signIn("owner")).cookie };
  const member = { cookie: (await signIn("dev")).cookie, "x-blasto-user-id": "owner@example.org",
    "x-blasto-workspace-id": "owner", "x-blasto-role": "owner" };
  const viewer = { cookie: (await signIn("viewer")).cookie };
  const personal = { entry: { category: "interest", content: "Gardening" }, user_ref: "owner" };
  const company = { scope: "global", entry: { category: "goal", content: "Launch in March" } };
  await workspace(path, { "x-blasto-user-id": "owner@example.org", status: 401 });
  const added = (await workspace(path + "/learn", { ...owner, body: company })).data;
  assert.equal(added.can_edit_global, true);
  assert.equal(added.learned[0].updated_by, "owner");
  await workspace(path + "/learn", { ...member, body: personal });
  assert.deepEqual((await workspace(path, owner)).data.entries, []);
  assert.deepEqual((await workspace(path + "?user_ref=owner", member)).data.entries.map(row => row.content), ["Gardening"]);
  for (const caller of [member, viewer]) {
    const { data } = await workspace(path + "?scope=global", caller);
    assert.equal(data.can_edit_global, false);
    assert.equal(data.entries[0].content, company.entry.content);
    assert.equal(data.entries[0].updated_by, undefined);
    await workspace(path + "/learn", { ...caller, body: company, status: 403 });
  }
  await workspace(path + "/learn", { ...viewer, body: personal, status: 403 });

  Object.assign(idp.users.dev, { app_role: "admin", permissions: roles.admin });
  wait(15000);
  const pin = path + "/" + added.learned[0].id + "/pin?scope=global";
  assert.equal((await workspace(pin, { ...member, body: {} })).data.entry.updated_by, "dev");
  Object.assign(idp.users.dev, { app_role: "developer", permissions: roles.developer });
  wait(15000);
  const denied = await workspace(pin, { ...member, body: { pinned: false }, status: 403 });
  assert.equal(denied.data.error.code, "forbidden");
  wait(15000);
  idp.down = true;
  await workspace(path, { ...member, status: 503 });
});

test("a service imports for a Core account without asking Core about its token", async () => {
  const { idp, workspace, signIn, state } = await setup({ VIBE_API_TOKEN: "service-secret" });
  await signIn("dev");
  await signIn("viewer");
  idp.down = true;
  const calls = idp.calls.length;
  const { email, core_sub } = state().users[0];
  const body = { api_version: "1", project: { title: "Shop" }, markdown: "Plan" };
  const send = (headers, status) => workspace("/api/projects/import", { body, status,
    Authorization: "Bearer service-secret", ...headers });
  const { data } = await send({ "X-Blasto-User-Id": core_sub }, 201);
  assert.equal(data.project.owner_user_id, email);
  await send({ "X-Blasto-User-Id": core_sub, Authorization: "Bearer wrong" }, 401);
  const viewer = state().users.find(user => user.role === "viewer");
  assert.equal((await send({ "X-Blasto-User-Id": viewer.core_sub }, 403)).data.code, "READ_ONLY");
  assert.equal(idp.calls.length, calls);
});

test("schedules follow Core sign-in and per-app permissions", async () => {
  const { signIn, workspace, idp, wait } = await setup();
  const viewer = { cookie: (await signIn("viewer")).cookie };
  const dev = { cookie: (await signIn("dev")).cookie };
  const { project } = (await workspace("/api/projects", { ...dev, body: { name: "One" } })).data;
  const path = "/api/projects/" + project.id + "/schedules";
  assert.equal((await workspace("/api/schedules", { status: 401 })).data.code, "SIGN_IN_REQUIRED");
  assert.equal((await workspace(path, { ...viewer, body: { preset: "daily_bug_review" }, status: 403 })).data.code, "READ_ONLY");
  // Signed in and allowed, but this Core has no schedules.
  await workspace("/api/schedules", { ...dev, status: 503 });
  await workspace(path, { ...viewer, status: 404 });
  wait(15000);
  idp.down = true;
  assert.equal((await workspace("/api/schedules", { ...dev, status: 503 })).data.code, "CORE_UNAVAILABLE");
});

test("Core is asked at most every 15 seconds and ends or keeps sessions", async () => {
  const { signIn, me, idp, state, wait, app, workspace } = await setup();
  const { cookie } = await signIn("dev");
  const checks = () => idp.calls.filter(call => call.path === "/introspect").length;
  const before = checks();
  await me({ cookie });
  await me({ cookie });
  assert.equal(checks(), before);
  wait(15000);
  await Promise.all([me({ cookie }), me({ cookie })]);
  assert.equal(checks(), before + 1);

  // An outage admits nobody and signs nobody out.
  wait(15000);
  idp.down = true;
  assert.equal((await app("/api/auth/me", { cookie, status: 503 })).data.code, "CORE_UNAVAILABLE");
  await workspace("/api/projects", { cookie, status: 503 });
  idp.down = false;
  assert.equal((await me({ cookie })).role, "member");

  idp.users.dev = user("dev", "none");
  wait(15000);
  assert.equal(await me({ cookie }), null);
  assert.equal(state().sessions.length, 0);
});

// Holds Core's next answers about sessions until the test lets them go.
function holdCore(idp) {
  let release;
  idp.slow = new Promise(resolve => { release = resolve; });
  return async () => {
    idp.slow = undefined;
    release();
    await sleep(20);
  };
}

test("only the person of a request can use its Core session", async () => {
  const { signIn, me, claims, open, state } = await setup();
  const { cookie } = await signIn("dev");
  const sid = open("viewer"), token = { authorization: "Bearer " + await sign(claims(sid, { token_use: "access" })) };
  await me(token);
  const env = { CORE_SSO_URL: core, CORE_SSO_CLIENT_SECRET: "test-secret" }, database = accounts({ text: JSON.stringify(state()) }, Date.now, true);
  const [dev, viewer] = ["dev", "viewer"].map(name => database.state.users.find(row => row.core_sub === name));
  const session = (user, headers, more) => coreSession(user, headers && new Headers(headers), database, { ...env, ...more });
  const own = database.state.sessions.find(row => row.email === dev.email).core_sid;
  assert.ok(own);
  assert.equal(await session(dev, { cookie }), own);
  assert.equal(await session(dev), own);
  // The mobile and desktop apps send an access token that Core issued.
  assert.equal(await session(viewer, token), sid);
  assert.equal(await session(dev, token), undefined);
  assert.equal(await session(viewer, { cookie }), undefined);
  assert.equal(await session(dev, {}), undefined);
  assert.equal(await session(dev, { cookie }, { CORE_SSO_CLIENT_SECRET: "" }), undefined);
  assert.equal(await session(dev, { cookie }, { CORE_SSO_URL: "" }), undefined);
});

test("the Core session of an app stays available until it signs out", async () => {
  const { me, claims, open, app, state, wait } = await setup();
  const env = { CORE_SSO_URL: core, CORE_SSO_CLIENT_SECRET: "test-secret" };
  const rows = () => state().sessions.map(({ email, core_sid, hash }) => [email, core_sid, hash]);
  const stored = () => { const database = accounts({ text: JSON.stringify(state()) }, Date.now, true);
    return coreSession(database.state.users[0], undefined, database, env); };
  const sid = open("dev");
  const token = async () => ({ authorization: "Bearer " + await sign(claims(sid, { token_use: "access" })) });
  assert.equal(await me({ authorization: "Bearer " + await sign(claims(open("viewer"), { token_use: "id" })) }), null);
  assert.deepEqual(rows(), []);
  await me(await token());
  await me(await token());
  assert.deepEqual(rows(), [["dev@example.org", sid, undefined]]);
  assert.equal(await stored(), sid);
  assert.equal(JSON.stringify(state()).includes((await token()).authorization.slice(7)), false);
  // An app in use keeps it, and it never becomes a second entry.
  const { expires } = state().sessions[0];
  wait(2 * 86400000);
  await me(await token());
  assert.equal(rows().length, 1);
  assert.equal(state().sessions[0].expires, expires + 2 * 86400000);
  // It signs nobody in to Vibe by itself.
  assert.equal(await me({ authorization: "Bearer " + sid }), null);
  await app("/api/auth/logout", { ...await token(), body: {} });
  assert.deepEqual(rows(), []);
  assert.equal(await stored(), undefined);
});

test("a session is confirmed in the background shortly before the limit, and nobody waits", async () => {
  const { signIn, me, idp, wait, app, workspace, claims, open } = await setup();
  const { cookie } = await signIn("dev");
  const token = { authorization: "Bearer " + await sign(claims(open("viewer"), { token_use: "access" })) };
  await me(token);
  const checks = () => idp.calls.filter(call => call.path === "/introspect").length;
  let before = checks();
  wait(9999);
  await me({ cookie });
  await me(token);
  assert.equal(checks(), before);

  // Core takes its time, and every request is answered meanwhile. Each session has one check on its way.
  wait(1);
  let release = holdCore(idp);
  for (const caller of [{ cookie }, { cookie }, token, token]) assert.ok(await me(caller));
  await workspace("/api/projects", { cookie });
  assert.equal(checks(), before + 2);
  wait(4999);
  assert.ok(await me({ cookie }));

  // At the limit a request waits for that same check.
  wait(1);
  let answered = false;
  const waiting = Promise.all([app("/api/auth/me", { cookie }), app("/api/auth/me", token), workspace("/api/projects", { cookie })])
    .then(() => { answered = true; });
  await sleep(50);
  assert.equal(answered, false);
  await release();
  await waiting;
  assert.equal(checks(), before + 2);

  // The answer counts from the moment of the question, so the next check starts 10 seconds after that.
  wait(4999);
  await me({ cookie });
  assert.equal(checks(), before + 2);
  wait(1);
  await workspace("/api/projects", { cookie });
  await sleep(20);
  assert.equal(checks(), before + 3);

  // A session that nobody uses is not checked. Its next request waits.
  before = checks();
  wait(60000);
  await sleep(20);
  assert.equal(checks(), before);
  release = holdCore(idp);
  answered = false;
  const back = app("/api/auth/me", { cookie }).then(() => { answered = true; });
  await sleep(50);
  assert.equal(answered, false);
  await release();
  await back;
});

test("a refusal in the background ends the session at once, an outage does not", async () => {
  const { signIn, me, idp, state, wait, app, workspace, claims, open } = await setup();
  const { cookie } = await signIn("dev"), other = await signIn("viewer"), appSid = open("viewer");
  const token = { authorization: "Bearer " + await sign(claims(appSid, { token_use: "access" })) };
  await me(token);

  wait(10000);
  idp.down = true;
  for (const caller of [{ cookie }, token]) assert.ok(await me(caller));
  await sleep(20);
  await workspace("/api/projects", { cookie });
  wait(5000);
  for (const caller of [{ cookie }, token]) await app("/api/auth/me", { ...caller, status: 503 });
  idp.down = false;
  for (const caller of [{ cookie }, token]) assert.ok(await me(caller));

  idp.users.dev = user("dev", "none");
  idp.users.viewer = user("viewer", "none");
  wait(10000);
  for (const caller of [{ cookie }, token]) assert.ok(await me(caller));
  await sleep(20);
  await workspace("/api/projects", { cookie, status: 401 });
  for (const caller of [{ cookie }, token]) assert.equal(await me(caller), null);
  // A refused app token may only have expired, so its Core session stays. Core checks it on every use.
  const [apps, browsers] = [false, true].map(hash => state().sessions.filter(row => !!row.hash === hash).map(row => row.core_sid));
  assert.deepEqual(browsers, [other.sid]);
  assert.deepEqual(apps, [appSid]);
});

test("a changed role from a background check applies to the next request", async () => {
  const { signIn, me, idp, wait, workspace } = await setup();
  const { cookie } = await signIn("dev");
  const create = status => workspace("/api/projects", { cookie, body: { name: "One" }, status });
  Object.assign(idp.users.dev, { app_role: "viewer", permissions: roles.viewer });
  wait(10000);
  await create(200);
  await sleep(20);
  assert.equal((await create(403)).data.code, "READ_ONLY");
  assert.equal((await me({ cookie })).role, "viewer");
});

test("back-channel logout ends the sessions of a verified token only", async () => {
  const { signIn, me, app, claims, state, workspace } = await setup();
  const { cookie, sid } = await signIn("dev");
  const path = "/api/auth/sso/backchannel-logout";
  const events = { "http://schemas.openid.net/event/backchannel-logout": {} };
  const notice = claims(sid, { events });
  const forged = (await newKey()).privateKey;
  for (const logout_token of ["", "a.b.c", await sign(notice), await sign(notice, "logout+jwt", forged),
    await sign({ ...notice, events: {} }, "logout+jwt"), await sign({ ...notice, aud: "bots" }, "logout+jwt")]) {
    await app(path, { form: { logout_token }, status: 400 });
  }
  assert.ok(await me({ cookie }));
  assert.deepEqual((await app(path, { form: { logout_token: await sign(notice, "logout+jwt") } })).data, { ok: true });
  assert.equal(await me({ cookie }), null);
  await workspace("/api/projects", { cookie, status: 401 });
  assert.deepEqual(state().revoked_sids.map(row => row.sid), [sid]);
});

test("sign-out revokes the Core session and returns the global sign-out address", async () => {
  const { signIn, me, app, idp } = await setup();
  const logout_url = core + "/logout?post_logout_redirect_uri=" + encodeURIComponent("https://vibe.example.org/");
  const { cookie, sid } = await signIn("dev");
  const result = await app("/api/auth/logout", { cookie, body: {} });
  assert.deepEqual(result.data, { ok: true, logout_url });
  assert.match(result.cookies[0], /^vibe=;.*Max-Age=0/);
  assert.ok(result.cookies.some(value => /^blasto_sso_skip=1;.*Max-Age=604800/.test(value)));
  assert.equal(idp.sessions[sid], undefined);
  assert.equal(await me({ cookie }), null);

  // An outage does not stop anyone from signing out here, and the same Core session can come back.
  const second = await signIn("dev");
  idp.down = true;
  assert.equal((await app("/api/auth/logout", { cookie: second.cookie, body: {} })).data.logout_url, logout_url);
  idp.down = false;
  assert.equal(await me({ cookie: second.cookie }), null);
});

test("older apps sign in with a password that Core checks", async () => {
  const { app, me, idp, signIn } = await setup();
  const login = (body, status = 200) => app("/api/auth/login", { body: { password: "core password", ...body }, status });
  const { data, cookies } = await login({ email: "dev@example.org", mobile: true });
  assert.equal(data.ok, true);
  assert.equal(data.user.email, "dev@example.org");
  assert.equal(data.user.role, "member");
  assert.equal(cookies[0].split(";")[0], "vibe=" + data.token);
  assert.ok(cookies.some(value => /^blasto_sso_auto=;.*Max-Age=0/.test(value)));
  assert.equal((await me({ authorization: "Bearer " + data.token })).email, "dev@example.org");
  const { data: sent } = idp.calls.find(call => call.path === "/token");
  assert.equal(sent.grant_type, "password");
  assert.equal(sent.scope, "openid profile email");
  assert.equal((await login({ username: "dev" })).data.user.email, "dev@example.org");
  assert.equal((await login({ email: "dev@example.org", password: "wrong" }, 401)).data.code, "INVALID_LOGIN");
  assert.equal((await login({ email: "stranger@example.org" }, 403)).data.code, "ACCESS_DENIED");
  idp.users.viewer.mfa = true;
  assert.equal((await login({ email: "viewer@example.org" }, 403)).data.code, "MFA_REQUIRED");
  await login({ email: "viewer@example.org", mfa_code: "123456" });

  for (const path of ["auth/signup", "auth/forgot-password", "auth/reset-password"]) {
    assert.equal((await app("/api/" + path, { body: {}, status: 403 })).data.code, "MANAGED_BY_CORE");
  }
  const { cookie } = await signIn("owner");
  await app("/api/invites", { cookie, body: { email: "new@example.org" }, status: 403 });
});

test("Core access tokens work as bearers for Vibe apps only", async () => {
  const { me, claims, open, app, idp, workspace } = await setup();
  const sid = open("dev");
  const bearer = async more => ({ authorization: "Bearer " + await sign(claims(sid, { token_use: "access", ...more })) });
  const mobile = await bearer();
  assert.equal((await me(mobile)).email, "dev@example.org");
  const result = await workspace("/api/context/system/sync", { ...mobile, body: { user_ref: "owner", entries: [] } });
  assert.equal(result.data.user_ref, "dev");
  assert.equal(await me(await bearer({ app: "bots" })), null);
  assert.equal(await me(await bearer({ token_use: "id" })), null);
  await app("/api/auth/logout", { ...await bearer(), body: {} });
  assert.equal(idp.sessions[sid], undefined);
  assert.equal(await me(await bearer()), null);
});

test("server calls use the CORE binding when it is present", async () => {
  const binding = {};
  const { signIn, idp, send, env } = await setup({ CORE: binding });
  let used = 0;
  binding.fetch = async request => {
    used++;
    return send(request.url, { method: request.method,
      body: request.method === "POST" ? new URLSearchParams(await request.text()) : undefined });
  };
  assert.equal(env.CORE, binding);
  await signIn("dev");
  assert.equal(used, idp.calls.length);
});

test("heartbeats keep working while Core is down", async () => {
  const { app, idp } = await setup();
  idp.down = true;
  for (const [service, token] of [["core", "core.heartbeat.key"], ["worker", "worker-key"]]) {
    await app("/api/setup/heartbeat", { authorization: "Bearer " + token, body: { service } });
  }
  await app("/api/setup/heartbeat", { authorization: "Bearer wrong", body: { service: "core" }, status: 403 });
  assert.equal(idp.calls.length, 0);
});

test("without CORE_SSO_URL the local accounts work as before", async () => {
  const { app, idp, workspace } = await setup({ CORE_SSO_URL: "" });
  const info = (await app("/api/auth/me")).data;
  assert.equal(info.sso_enabled, false);
  assert.equal(info.sso_login_url, undefined);
  assert.equal(info.ownerNeeded, true);
  const account = { email: "owner@example.org", password: "correct horse battery" };
  const signup = await app("/api/auth/signup", { body: { ...account, token: "bootstrap", invite_code: "CI-CODE" } });
  assert.deepEqual(signup.data, { ok: true });
  assert.match(signup.cookies[0], /SameSite=Strict/);
  const { data } = await app("/api/auth/login", { body: { ...account, mobile: true } });
  assert.deepEqual(Object.keys(data), ["ok", "token"]);
  const session = { authorization: "Bearer " + data.token };
  assert.deepEqual((await app("/api/auth/me", session)).data.user, { email: account.email, role: "owner", verified: false });
  assert.deepEqual((await app("/api/auth/logout", { ...session, body: {} })).data, { ok: true });
  await app("/api/auth/sso/login", { status: 401 });
  await workspace("/api/projects");
  assert.equal(idp.calls.length, 0);
  const start = await app("/", { status: 200, accept: "text/html" });
  assert.match(start.text, /id="auth"[^>]*hidden/);
  const local = await app("/api/auth/login", { body: { ...account, mobile: true } });
  const signed = await app("/", { status: 200, accept: "text/html", cookie: "vibe=" + local.data.token });
  assert.equal(signed.headers.get("location"), null);
  assert.match(signed.text, /id="sso" hidden/);
});

test("discovery tells clients about Core sign-in", async () => {
  const { app, workspace } = await setup();
  for (const [server, path] of [[app, "auth/me"], [app, "auth/session"], [app, "capabilities"], [workspace, "capabilities"]]) {
    const { data } = await server("/api/" + path);
    assert.equal(data.sso_enabled, true);
    assert.equal(data.sso_login_url, "/api/auth/sso/login");
    assert.equal(data.password_reset_url, core + "/");
  }
  assert.equal((await app("/api/auth/me")).data.sso_logout_url,
    core + "/logout?post_logout_redirect_uri=" + encodeURIComponent("https://vibe.example.org/"));
});

test("unauthenticated visits show Vibe sign-in and password recovery", async () => {
  const { app, signIn } = await setup();
  const start = await app("/", { status: 302, accept: "text/html" });
  const silent = new URL(start.headers.get("location"));
  assert.equal(silent.origin + silent.pathname, core + "/authorize");
  assert.equal(silent.searchParams.get("prompt"), "none");
  assert.ok(!start.cookies.some(value => value.startsWith("blasto_sso_auto=")));
  const login = await app("/api/auth/sso/login", { status: 302 });
  assert.ok(login.headers.get("location").startsWith(core + "/authorize?"));
  assert.equal(new URL(login.headers.get("location")).searchParams.get("prompt"), null);
  const { cookie } = await signIn("dev");
  const home = await app("/", { status: 200, cookie, accept: "text/html" });
  assert.match(home.text, /id="auth"[^>]*hidden/);
  assert.match(home.text, /id="authAlert"/);
  assert.doesNotMatch(home.text, /id="auth" class="card"(?! hidden)/);
});

test("a Core outage keeps a signed-in session and does not start silent sign-in", async () => {
  const { app, signIn, idp, wait } = await setup();
  const { cookie } = await signIn("dev");
  wait(15000);
  idp.down = true;
  const home = await app("/", { status: 200, cookie, accept: "text/html" });
  assert.equal(home.headers.get("location"), null);
  assert.match(home.text, /id="auth"[^>]*hidden/);
  assert.match(home.text, /id="retry"/);
  assert.equal((await app("/api/auth/me", { cookie, status: 503 })).data.code, "CORE_UNAVAILABLE");
});

test("a signed-in session never starts silent Core sign-in", async () => {
  const { app, signIn } = await setup();
  const { cookie } = await signIn("dev");
  const home = await app("/", { status: 200, cookie, accept: "text/html" });
  assert.equal(home.headers.get("location"), null);
  assert.match(home.text, /id="loading"/);
  assert.match(home.text, /id="sso" hidden/);
  const page = await app("/vibe/setup.html", { status: 200, cookie, accept: "text/html" });
  assert.equal(page.headers.get("location"), null);
});

test("silent Core sign-in falls back to the sign-in card without looping", async () => {
  const { app, authorize } = await setup();
  const failed = await app("/?sso_error=ACCESS_DENIED", { status: 200, accept: "text/html" });
  assert.match(failed.text, /id="ssoOther"/);

  const { query, state } = await authorize("dev");
  const silent = await app("/api/auth/sso/login?prompt=none", { status: 302 });
  assert.equal(new URL(silent.headers.get("location")).searchParams.get("prompt"), "none");
  const silentState = silent.cookies[0].split(";")[0];
  const silentQuery = Object.fromEntries(new URL(silent.headers.get("location")).searchParams);
  const refused = await app("/api/auth/sso/callback?error=login_required&state=" + silentQuery.state, {
    status: 302, cookie: silentState, accept: "text/html" });
  assert.equal(refused.headers.get("location"), "/");
  const markers = refused.cookies.filter(value => value.startsWith("blasto_sso_auto="));
  assert.equal(markers.length, 1);
  assert.match(markers[0], /^blasto_sso_auto=1; /);
  const age = Number(markers[0].match(/Max-Age=(\d+)/)[1]);
  assert.ok(age >= 60 && age <= 120, "a short pause of " + age + " seconds");
  const page = await app("/", { status: 200, accept: "text/html",
    cookie: refused.cookies.map(value => value.split(";")[0]).join("; ") });
  assert.match(page.text, /data-copy="signup.forgot"/);
  assert.match(page.text, /data-copy="sso.button"/);
  // Once the marker expires, the next visit checks Core again.
  await app("/", { status: 302, accept: "text/html" });

  const denied = await app("/api/auth/sso/callback?error=interaction_required&state=" + query.state, {
    status: 302, cookie: state, accept: "text/html" });
  assert.equal(denied.headers.get("location"), "/?sso_error=MFA_REQUIRED");
});

test("only a silent check that finds no Core session pauses the next one, and signing in ends the pause", async () => {
  const { app, authorize } = await setup();
  const auto = response => response.cookies.filter(value => value.startsWith("blasto_sso_auto="));
  // A check that never came back leaves nothing behind, so the next visit checks again.
  for (let visit = 0; visit < 2; visit++) assert.deepEqual(auto(await app("/", { status: 302, accept: "text/html" })), []);
  // Other answers do not pause it either.
  for (const error of ["temporarily_unavailable", "interaction_required"]) {
    const start = await app("/api/auth/sso/login?prompt=none", { status: 302 });
    assert.deepEqual(auto(start), []);
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    const failed = await app("/api/auth/sso/callback?error=" + error + "&state=" + state, {
      status: 302, cookie: start.cookies[0].split(";")[0], accept: "text/html" });
    assert.deepEqual(auto(failed), [], error);
  }
  // Choosing to sign in and signing in both clear the marker.
  const marker = "blasto_sso_auto=1";
  const click = await app("/api/auth/sso/login", { status: 302, cookie: marker });
  assert.match(auto(click)[0], /^blasto_sso_auto=;.*Max-Age=0/);
  const { query, state } = await authorize("dev");
  const done = await app("/api/auth/sso/callback?code=code&state=" + query.state, {
    status: 302, cookie: state + "; " + marker, accept: "text/html" });
  assert.match(auto(done)[0], /^blasto_sso_auto=;.*Max-Age=0/);
});

test("explicit sign-out shows the sign-in card instead of silent Core sign-in", async () => {
  const { app, signIn } = await setup();
  const { cookie } = await signIn("dev");
  const logout = await app("/api/auth/logout", { cookie, body: {} });
  const skip = logout.cookies.find(value => value.startsWith("blasto_sso_skip=")).split(";")[0];
  const home = await app("/", { status: 200, accept: "text/html", cookie: skip });
  assert.match(home.text, /data-copy="sso.button"/);
  const click = await app("/api/auth/sso/login", { status: 302, cookie: skip });
  assert.equal(new URL(click.headers.get("location")).searchParams.get("prompt"), null);
  assert.ok(click.cookies.some(value => /^blasto_sso_skip=;.*Max-Age=0/.test(value)));
});

test("the cross-app switcher recognizes a Core SSO session", async () => {
  const { app, signIn } = await setup();
  assert.equal((await app("/api/app-switcher", { status: 401 })).data.error, "UNAUTHORIZED");
  const { cookie } = await signIn("dev");
  const switched = await app("/api/app-switcher", { cookie });
  assert.equal(switched.data.switcher.current_app, "vibe");
});

test("theme proxy forwards only the authenticated Core subject and the selected theme", async () => {
  const { app, idp, signIn } = await setup();
  const path = "/api/profile/theme";
  await app(path, { status: 401 });
  const { cookie } = await signIn("dev");
  const headers = { cookie, "X-Blasto-User-Id": "owner" };
  assert.deepEqual((await app(path, headers)).data, { theme_preference: "system" });
  const put = { ...headers, method: "PUT", body: { theme_preference: "dark", user_id: "owner", preferred_language: "es" } };
  await app(path, { ...put, body: { theme_preference: "auto" }, status: 400 });
  await app(path, { ...put, origin: "https://foreign.test", status: 403 });
  await app(path, { ...put, "sec-fetch-site": "cross-site", status: 403 });
  assert.deepEqual((await app(path, put)).data, { theme_preference: "dark" });
  const calls = idp.calls.filter(c => c.path === path);
  assert.deepEqual(calls.map(c => c.method), ["GET", "PUT"]);
  assert.equal(calls[1].headers["X-Blasto-User-Id"], "dev");
  assert.equal(calls[1].headers.Authorization, "Bearer core.heartbeat.key");
  assert.deepEqual(calls[1].body, { theme_preference: "dark" });
  idp.down = true;
  await app(path, { cookie, status: 502 });
});

test("theme sync prefers the account's personal token and fails closed without a mapping", async () => {
  const path = "/api/profile/theme";
  const { app, idp, signIn } = await setup({ CORE_URL: core, CORE_API_TOKEN: "",
    VIBE_CORE_USER_TOKENS: JSON.stringify({ "dev@example.org": "personal" }) });
  const { cookie } = await signIn("dev");
  await app(path, { cookie });
  const call = idp.calls.find(c => c.path === path);
  assert.equal(call.headers.Authorization, "Bearer personal");
  assert.equal(call.headers["X-Blasto-User-Id"], undefined);
  await app(path, { cookie: (await signIn("viewer")).cookie, status: 503 });
});

test("theme sync uses the configured Core binding and preserves suspension", async () => {
  const { app, env, signIn } = await setup();
  const { cookie } = await signIn("dev");
  const path = "/api/profile/theme";
  const renewUrl = "https://blasto.dev/renew";
  env.CORE = { async fetch(request) {
    assert.equal(request.url, core + path);
    assert.equal(request.headers.get("X-Blasto-User-Id"), "dev");
    return Response.json({ code: "LICENSE_SUSPENDED", renewUrl }, { status: 402 });
  } };
  const { data } = await app(path, { cookie, status: 402 });
  assert.equal(data.code, "LICENSE_SUSPENDED");
  assert.equal(data.renewUrl, renewUrl);
});
