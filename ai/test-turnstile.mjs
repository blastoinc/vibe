import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { createVibe } from "./server.mjs";
import { turnstileConfig, turnstileCsp, verifyTurnstile } from "./turnstile.mjs";

const email = "owner@example.org";
const password = "correct horse battery";
const host = "localhost";
const site = { TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: "secret-key" };

assert.equal(turnstileConfig({}).enabled, false);
assert.equal(turnstileConfig(site).enabled, true);
assert.equal(turnstileConfig({ TURNSTILE_SITE_KEY: "site-key" }).enabled, true);
assert.equal(turnstileConfig({ TURNSTILE_REQUIRED: "true" }).enabled, true);
assert.match(turnstileCsp({}), /^default-src 'self'/);
assert.doesNotMatch(turnstileCsp({}), /challenges\.cloudflare\.com/);
assert.match(turnstileCsp(site), /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
assert.match(turnstileCsp(site), /frame-src https:\/\/challenges\.cloudflare\.com/);
assert.match(turnstileCsp(site), /connect-src 'self' https:\/\/challenges\.cloudflare\.com/);

await verifyTurnstile("", {}, "", "login");
await assert.rejects(verifyTurnstile("token", { TURNSTILE_SITE_KEY: "site-key" }, "", "login"), { status: 403 });
await assert.rejects(verifyTurnstile("token", { TURNSTILE_SECRET_KEY: "secret-key" }, "", "login"), { status: 403 });
await assert.rejects(verifyTurnstile("token", { TURNSTILE_REQUIRED: "true" }, "", "login"), { status: 403 });

const setup = readFileSync(new URL("../website/public/vibe/setup.js", import.meta.url), "utf8");
assert.match(setup, /https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js\?render=explicit/);
assert.doesNotMatch(setup, /turnstile\.ready/);
assert.doesNotMatch(setup, /script\.async/);
assert.doesNotMatch(setup, /script\.defer/);
assert.match(setup, /cf-turnstile/);
assert.match(setup, /dataset\.sitekey/);
assert.match(setup, /turnstile\.reset/);
assert.match(setup, /window\.turnstile\.render/);
assert.match(setup, /try \{ await mountTurnstile\(turnstile_site_key\); \} catch \{ turnstileKey = ""; \}/);
const ui = spawnSync(process.execPath, [fileURLToPath(new URL("./test-turnstile-ui.mjs", import.meta.url))], {
  encoding: "utf8",
});
assert.equal(ui.status, 0, ui.stderr + ui.stdout);

async function withApp(env, sendTurnstile, run) {
  const dir = mkdtempSync(tmpdir() + "/vibe-turnstile-");
  const file = dir + "/accounts.json";
  const app = createVibe({
    env: { BLASTO_INVITE_CODES: "CI-CODE", VIBE_OWNER_KEY: "bootstrap", VIBE_URL: "http://localhost:8787", ...env },
    file,
    sendTurnstile,
    async sendAdmin() {
      return Response.json({ ok: true, api_version: "1", data: { request: { id: "1", status: "pending" } } });
    },
  });
  let cookie;
  async function call(path, data, status = 200, extra = {}) {
    const req = Readable.from(data ? [JSON.stringify(data)] : []);
    req.method = data ? "POST" : "GET";
    req.url = path.startsWith("/api/") || path === "/" ? path : "/api/" + path;
    req.headers = { cookie, host, "content-type": "application/json", ...extra };
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) {
        this.headers[key] = value;
        if (key === "Set-Cookie") cookie = value.split(";")[0];
      },
      end(body) {
        this.raw = body;
        try { this.body = body ? JSON.parse(body) : undefined; } catch { this.body = undefined; }
      },
    };
    await app.server.listeners("request")[0](req, res);
    if (path !== "/") assert.equal(res.statusCode, status, path + " " + JSON.stringify(res.body));
    return res;
  }
  try { await run({ app, call }); }
  finally {
    try { unlinkSync(file); } catch {}
    rmdirSync(dir);
  }
}

function okVerify(action) {
  return async (url, options) => {
    assert.equal(url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
    const body = JSON.parse(options.body);
    assert.equal(body.secret, "secret-key");
    if (body.response === "good-token") return Response.json({ success: true, hostname: host, action });
    return Response.json({ success: false, "error-codes": ["invalid-input-response"] });
  };
}

await withApp({}, fetch, async ({ call }) => {
  assert.equal((await call("auth/me")).body.turnstile_site_key, null);
  const page = await call("/");
  assert.doesNotMatch(page.headers["Content-Security-Policy"], /challenges\.cloudflare\.com/);
  await call("auth/signup", { email, password, token: "bootstrap", invite_code: "CI-CODE" });
  await call("auth/login", { email, password });
  await call("auth/forgot-password", { email });
  await call("/api/v1/waitlist", { name: "Test", email });
});

await withApp(site, okVerify("signup"), async ({ call }) => {
  const page = await call("/");
  assert.match(page.headers["Content-Security-Policy"], /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
  assert.match(page.headers["Content-Security-Policy"], /frame-src https:\/\/challenges\.cloudflare\.com/);
  assert.match(page.headers["Content-Security-Policy"], /connect-src 'self' https:\/\/challenges\.cloudflare\.com/);
  assert.equal((await call("auth/me")).body.turnstile_site_key, "site-key");
  await call("auth/signup", { email, password, token: "bootstrap", invite_code: "CI-CODE" }, 400);
  await call("auth/signup", { email, password, token: "bootstrap", invite_code: "CI-CODE",
    "cf-turnstile-response": "bad-token" }, 403);
  assert.equal((await call("auth/signup", { email, password, token: "bootstrap", invite_code: "CI-CODE",
    "cf-turnstile-response": "good-token" })).body.ok, true);
});

await withApp(site, okVerify("login"), async ({ call }) => {
  await call("auth/signup", { email, password, token: "bootstrap", invite_code: "CI-CODE",
    "cf-turnstile-response": "good-token" }, 403);
});

// Recreate a signed-up owner, then exercise login, mobile, bearer, reset and waitlist.
{
  const dir = mkdtempSync(tmpdir() + "/vibe-turnstile-");
  const file = dir + "/accounts.json";
  let action = "signup";
  const env = { BLASTO_INVITE_CODES: "CI-CODE", VIBE_OWNER_KEY: "bootstrap", VIBE_URL: "http://localhost:8787", ...site };
  const app = createVibe({
    env, file,
    sendTurnstile: async (url, options) => {
      const body = JSON.parse(options.body);
      if (body.response === "good-token") return Response.json({ success: true, hostname: host, action });
      return Response.json({ success: false });
    },
    async sendAdmin() {
      return Response.json({ ok: true, api_version: "1", data: { request: { id: "1", status: "pending" } } });
    },
  });
  let cookie;
  async function call(path, data, status = 200, extra = {}) {
    const req = Readable.from(data ? [JSON.stringify(data)] : []);
    req.method = data ? "POST" : "GET";
    req.url = path.startsWith("/api/") ? path : "/api/" + path;
    req.headers = { cookie, host, "content-type": "application/json", ...extra };
    const res = {
      statusCode: 200,
      setHeader(key, value) { if (key === "Set-Cookie") cookie = value.split(";")[0]; },
      end(body) { this.body = body ? JSON.parse(body) : undefined; },
    };
    await app.server.listeners("request")[0](req, res);
    assert.equal(res.statusCode, status, path + " " + JSON.stringify(res.body));
    return res.body;
  }
  try {
    await call("auth/signup", { email, password, token: "bootstrap", invite_code: "CI-CODE",
      "cf-turnstile-response": "good-token" });
    await call("auth/logout", {});
    action = "login";
    await call("auth/login", { email, password }, 400);
    await call("auth/login", { email, password, "cf-turnstile-response": "bad-token" }, 403);
    await call("auth/login", { email, password, "cf-turnstile-response": "good-token" });
    const mobile = await call("auth/login", { email, password, mobile: true });
    assert.ok(mobile.token);
    await call("notifications/email/preferences", undefined, 200, { authorization: "Bearer " + mobile.token });
    action = "forgot-password";
    await call("auth/forgot-password", { email }, 400);
    await call("auth/forgot-password", { email, "cf-turnstile-response": "good-token" });
    await new Promise(resolve => setImmediate(resolve));
    const token = app.mail.outbox.filter(item => item.type === "password_reset").at(-1).text.split("#password_reset=")[1];
    action = "reset-password";
    await call("auth/reset-password", { password: password + "!", token }, 400);
    await call("auth/reset-password", { password: password + "!", token, "cf-turnstile-response": "good-token" });
    action = "waitlist";
    await call("/api/v1/waitlist", { name: "Test", email }, 400);
    await call("/api/v1/waitlist", { name: "Test", email, "cf-turnstile-response": "bad-token" }, 403);
    await call("/api/v1/waitlist", { name: "Test", email, "cf-turnstile-response": "good-token" });
    action = "login";
    await call("auth/login", { email, password: password + "!", "cf-turnstile-response": "good-token" });
  } finally {
    try { unlinkSync(file); } catch {}
    rmdirSync(dir);
  }
}

await withApp(site, async () => Response.json({ success: true, hostname: "evil.example", action: "login" }), async ({ call }) => {
  await call("auth/login", { email, password, "cf-turnstile-response": "good-token" }, 403);
});
await withApp(site, async () => Response.json({ success: true, hostname: host, action: "signup" }), async ({ call }) => {
  await call("auth/login", { email, password, "cf-turnstile-response": "good-token" }, 403);
});

{
  const dir = mkdtempSync(tmpdir() + "/vibe-turnstile-");
  const file = dir + "/accounts.json";
  let action = "signup";
  const app = createVibe({
    env: { BLASTO_INVITE_CODES: "CI-CODE", VIBE_OWNER_KEY: "bootstrap", VIBE_URL: "http://localhost:8787", ...site },
    file,
    sendTurnstile: async (url, options) => {
      const body = JSON.parse(options.body);
      if (body.response === "good-token") return Response.json({ success: true, hostname: host, action });
      return Response.json({ success: false });
    },
  });
  async function call(path, data, status = 200) {
    const req = Readable.from([JSON.stringify(data)]);
    req.method = "POST";
    req.url = "/api/" + path;
    req.headers = { host, "content-type": "application/json" };
    const res = {
      statusCode: 200,
      setHeader() {},
      end(body) { this.body = JSON.parse(body); },
    };
    await app.server.listeners("request")[0](req, res);
    assert.equal(res.statusCode, status, path + " " + JSON.stringify(res.body));
  }
  try {
    await call("auth/signup", { email, password, token: "bootstrap", invite_code: "CI-CODE",
      "cf-turnstile-response": "good-token" });
    action = "login";
    for (let i = 0; i < 10; i++) {
      await call("auth/login", { email, password: "wrong password!!", "cf-turnstile-response": "good-token" }, 401);
    }
    await call("auth/login", { email, password: "wrong password!!", "cf-turnstile-response": "good-token" }, 429);
  } finally {
    try { unlinkSync(file); } catch {}
    rmdirSync(dir);
  }
}

for (const env of [{ TURNSTILE_SITE_KEY: "site-key" }, { TURNSTILE_SECRET_KEY: "secret-key" }, { TURNSTILE_REQUIRED: "true" }]) {
  await withApp(env, fetch, async ({ call }) => {
    await call("auth/login", { email, password, "cf-turnstile-response": "good-token" }, 403);
    await call("/api/waitlist", { name: "Test", email, "cf-turnstile-response": "good-token" }, 403);
  });
}

console.log("Blasto Vibe Turnstile checks passed");
