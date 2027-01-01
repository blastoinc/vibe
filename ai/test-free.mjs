// Blasto Vibe is free. These tests cover what replaced the license, the Blasto invite code and the waitlist.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import test from "node:test";
import { createVibe } from "./server.mjs";
import { createVibeServer } from "./vibe-server.mjs";
import { t as copy } from "../website/public/vibe/i18n.mjs";

const password = "correct horse battery";
const email = "owner@example.org";
const LICENSE = { ok: true, api_version: "1", mode: "free", valid: true, status: "active", plan: "community", is_comped: false,
  is_trial: false, trial_days_remaining: null, expires_at: null, entitlements: { products: ["*"] }, grace_until: null };
// What an installation from before this release may still have in its environment. All of it must stay without effect.
const old = { BLASTO_LICENSE_KEY: "BLASTO-OLD", BLASTO_ADMIN_URL: "http://127.0.0.1:9", LICENSE_ED25519_PUBLIC_KEY: "not a key",
  LICENSE_TENANT_ID: "tenant", BLASTO_INVITE_CODES: "OLD-CODE", BLASTO_INVITE_SERVICE_SECRET: "secret", ADMIN_API_URL: "bad url" };

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return "http://127.0.0.1:" + server.address().port;
}
async function account(t, env, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "vibe-free-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = createVibe({ env, file: join(dir, "accounts.json"), ...options });
  const base = await listen(t, app.server);
  const call = async (path, body, headers = {}) => {
    const response = await fetch(base + "/api/" + path, { method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  return { app, base, call, signup: (body, headers) => call("auth/signup", { email, password, ...body }, headers) };
}
// Counts every request that leaves the servers under test.
function outbound(t) {
  const real = globalThis.fetch, urls = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (!String(url?.url ?? url).startsWith("http://127.0.0.1:")) urls.push(String(url?.url ?? url));
    return real(url, init);
  });
  return urls;
}

test("license requests get one fixed answer, and a submitted key is not read, kept or logged", async t => {
  const urls = outbound(t);
  const logs = ["log", "warn", "error"].map(name => t.mock.method(console, name, () => {}));
  const dir = mkdtempSync(join(tmpdir(), "vibe-free-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const workspace = await listen(t, createVibeServer(join(dir, "state.json"), { env: old }));
  const { base } = await account(t, { ...old, VIBE_OWNER_KEY: "bootstrap" });
  for (const server of [base, workspace]) {
    for (const [method, path, body] of [["GET", "status"], ["GET", "status?force=1"], ["POST", "activate", '{"key":"SECRET-KEY"}'],
      ["POST", "redeem", "SECRET-KEY, not JSON"]]) {
      const response = await fetch(server + "/api/license/" + path, { method, body });
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), LICENSE, path);
    }
    // Any other request for a license is an unknown route: 404, or 401 before sign-in.
    assert.ok([401, 404].includes((await fetch(server + "/api/license/activate")).status));
  }
  assert.ok(logs.every(log => !JSON.stringify(log.mock.calls.map(call => call.arguments)).includes("SECRET-KEY")));
  for (const file of readdirSync(dir)) assert.ok(!readFileSync(join(dir, file), "utf8").includes("SECRET-KEY"));
  assert.deepEqual(urls, []);
});

test("old license, invite and Admin settings change nothing", async t => {
  const urls = outbound(t);
  const { call, signup } = await account(t, { ...old, VIBE_OWNER_KEY: "bootstrap" });
  // A code that Blasto once issued never claims an installation.
  assert.equal((await signup({ token: "OLD-CODE" })).status, 403);
  assert.equal((await signup({ token: "bootstrap", invite_code: "OLD-CODE" })).status, 200);
  assert.equal((await call("auth/login", { email, password })).status, 200);
  const dir = mkdtempSync(join(tmpdir(), "vibe-free-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const workspace = await listen(t, createVibeServer(join(dir, "state.json"), { env: old }));
  assert.equal((await fetch(workspace + "/vibe/")).status, 200);
  assert.equal((await fetch(workspace + "/api/projects")).status, 200);
  assert.deepEqual(urls, []);
});

test("without a setup code nobody can claim the installation", async t => {
  for (const env of [{}, { VIBE_OWNER_KEY: "" }, { VIBE_OWNER_KEY: "   " }]) {
    const { app, call, signup } = await account(t, env);
    for (const body of [{}, { token: "" }, { token: "   " }, { setup_code: "undefined" }, { token: null }, { token: [] }]) {
      const { status, data } = await signup(body);
      assert.equal(status, 503);
      assert.deepEqual([data.ok, data.api_version, data.error], [false, "1", "SETUP_CODE_NOT_CONFIGURED"]);
      assert.equal(data.message, copy("signup.SETUP_CODE_NOT_CONFIGURED", "en"));
      assert.match(data.message, /VIBE_OWNER_KEY/);
    }
    assert.equal((await call("capabilities")).data.setup_code_required, true);
    assert.equal(app.hasOwner(), false);
  }
});

test("the setup code claims the installation once, under every accepted name", async t => {
  for (const name of ["token", "setup_code", "invite_code", "inviteCode"]) {
    const { app, call, signup } = await account(t, { VIBE_OWNER_KEY: "bootstrap" });
    const wrong = await signup({ [name]: "bootstrap2" }, { "Accept-Language": "es" });
    assert.equal(wrong.status, 403);
    assert.deepEqual([wrong.data.error, wrong.data.message], ["SETUP_CODE_INVALID", copy("signup.SETUP_CODE_INVALID", "es")]);
    assert.equal((await signup({})).data.error, "SETUP_CODE_INVALID");
    assert.equal(app.hasOwner(), false);
    assert.equal((await signup({ [name]: "bootstrap" })).status, 200, name);
    assert.equal(app.hasOwner(), true);
    assert.equal((await call("capabilities")).data.setup_code_required, false);
    // The code is spent. A second person needs an invitation.
    const second = await signup({ email: "second@example.org", [name]: "bootstrap" });
    assert.equal(second.status, 403);
    assert.notEqual(second.data.error, "SETUP_CODE_INVALID");
  }
});

test("two people cannot claim the installation at the same time", async t => {
  const { signup } = await account(t, { VIBE_OWNER_KEY: "bootstrap" });
  const results = await Promise.all(["one@example.org", "two@example.org", "three@example.org"].map(email => signup({ email, token: "bootstrap" })));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409, 409]);
});

test("guessing the setup code is limited for the whole installation", async t => {
  let now = Date.now();
  const { app, signup } = await account(t, { VIBE_OWNER_KEY: "bootstrap" }, { now: () => now });
  for (let i = 0; i < 10; i++) assert.equal((await signup({ email: i + "@example.org", token: "guess" + i })).status, 403);
  // A right code does not get through either, so the limit does not tell a guesser anything.
  const blocked = await signup({ token: "bootstrap" });
  assert.deepEqual([blocked.status, blocked.data.error], [429, "RATE_LIMITED"]);
  assert.equal(app.hasOwner(), false);
  now += 15 * 60000 + 1;
  assert.equal((await signup({ token: "bootstrap" })).status, 200);
});

test("only an invited member can join, and an invitation works once", async t => {
  const { app, call, signup } = await account(t, { VIBE_OWNER_KEY: "bootstrap" });
  const { data: owner } = await signup({ token: "bootstrap", mobile: true });
  const member = "member@example.org";
  const invited = await call("invites", { email: member }, { Authorization: "Bearer " + owner.token });
  assert.equal(invited.status, 200);
  const token = app.mail.outbox.find(mail => mail.type === "invite").text.split("#invite=")[1];
  for (const body of [{}, { token: "" }, { token: "bootstrap" }, { setup_code: token }, { email: "other@example.org", token }]) {
    assert.equal((await signup({ email: member, ...body })).status, 403, JSON.stringify(Object.keys(body)));
  }
  assert.equal((await signup({ email: member, token })).status, 200);
  assert.equal((await signup({ email: member, token })).status, 403);
});

test("the waitlist is closed in both languages, on both servers and without reading the request", async t => {
  const urls = outbound(t);
  const { base } = await account(t, { ...old, VIBE_OWNER_KEY: "bootstrap", TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" });
  const workspace = await listen(t, createVibeServer(undefined, { env: old }));
  for (const server of [base, workspace]) for (const path of ["/api/waitlist", "/api/v1/waitlist"]) for (const lang of ["en", "es"]) {
    const response = await fetch(server + path, { method: "POST", body: "not JSON", headers: { "Accept-Language": lang } });
    assert.equal(response.status, 410);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await response.json(), { ok: false, api_version: "1", error: "WAITLIST_CLOSED", locale: lang,
      message: copy("signup.WAITLIST_CLOSED", lang) });
    assert.equal((await fetch(server + path, { method: "OPTIONS" })).status, 204);
    assert.equal((await fetch(server + path)).status, 405);
  }
  assert.deepEqual(urls, []);
});

test("both servers say that nobody needs a Blasto invite", async t => {
  const { call } = await account(t, { VIBE_OWNER_KEY: "bootstrap" });
  const workspace = await listen(t, createVibeServer(undefined, { env: old }));
  const { data } = await call("capabilities");
  const { capabilities } = await fetch(workspace + "/api/capabilities").then(response => response.json());
  assert.equal(data.setup_code_required, true);
  assert.equal(capabilities.setup_code_required, false);
  for (const flag of ["invite_codes", "invite_only_signup", "waitlist", "waitlist_enabled"]) {
    assert.equal(data[flag], false, flag);
    assert.equal(capabilities[flag], false, flag);
    assert.ok(!data.capabilities.includes(flag), flag);
  }
});

test("every launcher starts without a license and without calling anyone", async t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-free-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const admin = await listen(t, createServer((req, res) => { calls.push(req.url); res.end("{}"); }));
  const port = await new Promise(resolve => {
    const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
  for (const [args, path] of [[["ai/docker-entry.mjs"], "/vibe/"], [["ai/server.mjs"], "/"], [["ai/server.mjs", "--viewer"], "/vibe/"],
    [["ai/vibe-server.mjs"], "/vibe/"], [["ai/idea-generator.mjs"], "/"]]) {
    const child = spawn(process.execPath, args, { cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: dir, PORT: port, VIBE_DB: join(dir, "accounts.json"), VIBE_STATE: join(dir, "state.json"),
        ...old, BLASTO_ADMIN_URL: admin, ADMIN_API_URL: admin } });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { output += data; });
    try {
      let status;
      for (let i = 0; i < 100 && !status; i++) {
        status = await fetch("http://127.0.0.1:" + port + path).then(response => response.status, () => 0);
        if (!status) await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(status, 200, args.join(" ") + "\n" + output);
    } finally {
      const closed = new Promise(resolve => child.on("close", resolve));
      child.kill();
      await closed;
    }
  }
  assert.deepEqual(calls, []);
});
