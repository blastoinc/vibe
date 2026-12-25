import { generateKeyPairSync, sign } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import gateway from "../ai/worker.mjs";
import { denial } from "../ai/check-in.mjs";
import { turnstileCsp } from "../ai/turnstile.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { invoke } from "../blasto/blasto-runtime.mjs";
import { decide, licensed, locale } from "../blasto/policy.mjs";
import { projectLifecycle, projectListed } from "../blasto/projects.mjs";

test("WASI denial and locale selection match the Node server", async () => {
  for (const acceptLanguage of ["", "fr", "es-MX", "es;q=0", "en;q=.4,es;q=.9", "ES;q=.5,en;q=.5", "es;q=bogus"]) {
    const request = new Request("https://vibe.example/api/projects", { headers: { "accept-language": acceptLanguage } });
    assert.equal(locale(request), resolveLanguage({ acceptLanguage }));
    const response = await gateway.fetch(request, {});
    const result = await response.json();
    const expected = denial({ valid: false, status: "missing_key" }, acceptLanguage);
    assert.equal(response.status, expected.status);
    assert.equal(result.error, expected.body.error);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("Worker CSP matches account and workspace servers", () => {
  assert.equal(invoke("csp", "account"), turnstileCsp({}));
  assert.equal(invoke("csp", "turnstile"), turnstileCsp({ TURNSTILE_SITE_KEY: "enabled" }));
  assert.equal(invoke("csp", "workspace"), "img-src 'self' data:");
});

test("session decisions are independent across WASI invocations", () => {
  const facts = { method: "POST", path: "/api/projects", query: "", sso: true, accept: "text/html",
    host: "vibe.example", site: "same-origin", origin: "vibe.example", signedIn: true };
  assert.equal(decide("workspace", facts), "workspace");
  assert.equal(decide("workspace", { ...facts, origin: "other.example" }), "forbidden");
  assert.equal(decide("workspace", { ...facts, signedIn: false }), "unauthorized");
  assert.equal(decide("session", { status: 503, sso: true }), "unavailable");
  assert.throws(() => invoke("cache", "\0"), /Invalid WASI argument/);
  assert.throws(() => invoke("unknown"), /Missing output/);
});

test("project archive policy stays in the compiled Blasto module", () => {
  assert.equal(projectListed(true, false), false);
  assert.equal(projectListed(true, true), true);
  assert.equal(projectLifecycle({ role: "editor", method: "POST", section: "archive", archived: false }).status, 403);
  assert.equal(projectLifecycle({ role: "admin", method: "POST", section: "archive", archived: false }).archive, "set");
  assert.equal(projectLifecycle({ role: "admin", method: "POST", section: "archive", archived: true }).archive, "keep");
  assert.equal(projectLifecycle({ role: "admin", method: "POST", section: "unarchive", archived: true }).archive, "clear");
  assert.equal(projectLifecycle({ role: "admin", method: "PATCH", section: "", archived: true }).reason, "archived");
  assert.equal(projectLifecycle({ role: "admin", method: "DELETE", section: "", archived: true }).allow, true);
});

test("oversized Accept-Language headers fall back cleanly instead of trapping", async () => {
  for (const acceptLanguage of [",".repeat(1024), ",".repeat(1100), ",".repeat(20000),
    "es" + ",".repeat(1100), "es" + "-a".repeat(1100), "fr;q=0.9,".repeat(1100) + "es"]) {
    const request = new Request("https://vibe.example/api/projects", { headers: { "accept-language": acceptLanguage } });
    const language = locale(request);
    assert.equal(language, acceptLanguage.startsWith("es") ? "es" : "en");
    const response = await gateway.fetch(request, {});
    assert.equal(response.status, denial({ valid: false, status: "missing_key" }, acceptLanguage).status);
    const result = await response.json();
    assert.equal(typeof result.error, "string");
  }
});

test("Worker coalesces check-ins, rechecks at 60 seconds and clears grace on denial", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const request = new Request("https://vibe.example/api/projects");
  const manifest = {
    issuedAt: new Date(now + 60000), nextCheckInAt: new Date(now + 60000),
    expires_at: null, offlineGraceHours: 1, access: "active", state: "active",
    entitlements: { products: ["vibe"] },
  };
  const payload = Buffer.from(JSON.stringify(manifest)).toString("base64url");
  const signed = payload + "." + sign(null, Buffer.from(payload), privateKey).toString("base64url");
  let status = 200;
  const admin = t.mock.fn(async () => {
    if (!status) throw new DOMException("Timed out", "TimeoutError");
    return Response.json({ ok: status === 200, signed }, { status });
  });
  const env = { BLASTO_ADMIN_URL: "https://admin.example", BLASTO_LICENSE_KEY: "worker",
    LICENSE_ED25519_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }), ADMIN: { fetch: admin } };
  const poll = () => licensed(request, env, true);
  const batch = await Promise.all(Array.from({ length: 10 }, poll));
  assert.ok(batch.every(({ action }) => action === "origin"));
  assert.equal(admin.mock.calls[0].arguments[1].redirect, "manual");
  now += 59999;
  assert.equal((await poll()).action, "origin");
  assert.equal(admin.mock.callCount(), 1);
  now++;
  for (status of [429, 408, 503, 302, 0]) {
    const { action, result } = await poll();
    assert.equal(action, "origin");
    assert.equal(result.mode, "offline");
    assert.equal(result.status, "grace");
  }
  status = 402;
  const { response } = await poll();
  assert.equal(response.status, 402);
  assert.equal((await response.json()).code, "LICENSE_SUSPENDED");
  status = 503;
  assert.equal((await poll()).response.status, 503);
});
