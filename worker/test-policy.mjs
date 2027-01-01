import assert from "node:assert/strict";
import test from "node:test";
import gateway from "../ai/worker.mjs";
import { turnstileCsp } from "../ai/turnstile.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { invoke } from "../blasto/blasto-runtime.mjs";
import { decide, denied, locale } from "../blasto/policy.mjs";
import { projectLifecycle, projectListed } from "../blasto/projects.mjs";

test("WASI denial and locale selection match the Node server", async () => {
  for (const acceptLanguage of ["", "fr", "es-MX", "es;q=0", "en;q=.4,es;q=.9", "ES;q=.5,en;q=.5", "es;q=bogus"]) {
    const request = new Request("https://vibe.example/api/projects", { headers: { "accept-language": acceptLanguage } });
    assert.equal(locale(request), resolveLanguage({ acceptLanguage }));
    const response = denied(request, "forbidden");
    const result = await response.json();
    assert.equal(response.status, 403);
    assert.equal(result.error, t("worker.crossSite", resolveLanguage({ acceptLanguage })));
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
    const response = denied(request, "forbidden");
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, t("worker.crossSite", language));
  }
});

test("the gateway passes every request on and checks nothing itself", async t => {
  const outbound = t.mock.method(globalThis, "fetch", async () => { throw new Error("No request may leave the gateway"); });
  const origin = t.mock.fn(async request => new Response(request.url, { status: 201 }));
  // Settings of an older installation stay without effect.
  const env = { VIBE_ORIGIN: { fetch: origin }, BLASTO_LICENSE_KEY: "old", BLASTO_ADMIN_URL: "https://admin.example",
    LICENSE_ED25519_PUBLIC_KEY: "not a key", ADMIN: { fetch: outbound } };
  for (const path of ["/", "/api/projects", "/api/license/status"]) {
    const request = new Request("https://vibe.example" + path);
    const response = await gateway.fetch(request, env);
    assert.equal(response.status, 201);
    assert.equal(origin.mock.calls.at(-1).arguments[0], request);
  }
  assert.equal(outbound.mock.callCount(), 0);
});
