import { licensed } from "../blasto/policy.mjs";
import worker from "./worker.mjs";
import { checkIn } from "./check-in.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activateLicense, getLicenseStatus, handleLicenseRequest, redeemCode, protect, verifyOffline } from "./licensing.mjs";

function setup(t, env = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "vibe-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return { dataDir, env };
}

const admin = "https://admin.example";
const hour = 3600000;
const time = hours => new Date(Date.now() + hours * hour).toISOString();
const trial = { plan: "team", is_trial: true, license_id: "id", tenant_id: "tenant",
  issuedAt: time(-2), nextCheckInAt: time(1), expires_at: time(36), offlineGraceHours: 72,
  state: "active", access: "active", entitlements: { products: ["vibe"] }, renewUrl: admin + "/renew" };
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
const config = { BLASTO_ADMIN_URL: admin, LICENSE_ED25519_PUBLIC_KEY: spki };
const key = "opaque-admin-key";
function sign(data) {
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return payload + "." + signBytes(null, Buffer.from(payload), privateKey).toString("base64url");
}
function reply(fields = {}, status = 200) {
  const manifest = { ...trial, ...fields };
  return Response.json({ ok: status === 200, api_version: "1", ...manifest,
    ...(status === 402 && { code: "LICENSE_SUSPENDED" }), signed: sign(manifest) }, { status });
}

test("only issuance tolerates five minutes of clock skew", t => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const at = ms => new Date(now + ms).toISOString();
  for (const offset of [1, 60000, 300000]) {
    const result = verifyOffline(sign({ ...trial, issuedAt: at(offset) }), spki);
    assert.equal(result.valid, true);
    assert.equal(result.grace_until, trial.expires_at);
  }
  for (const fields of [{ issuedAt: at(300001) }, { expires_at: at(0), is_trial: false },
    { nextCheckInAt: at(-hour), offlineGraceHours: 1 },
    { expires_at: at(0), nextCheckInAt: at(-hour), offlineGraceHours: 1 }]) {
    assert.equal(verifyOffline(sign({ ...trial, ...fields }), spki).valid, false);
  }
  const ended = verifyOffline(sign({ ...trial, expires_at: at(0) }), spki);
  assert.equal(ended.valid, true);
  assert.equal(ended.plan, "free");
  assert.equal(ended.fallback, true);
  assert.deepEqual([ended.entitlements.max_projects, ended.entitlements.max_workers, ended.entitlements.max_users], [1, 1, 1]);
});

test("a live check shares the request but never accepts fallback or extends expiry", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const env = { ...config, BLASTO_LICENSE_KEY: "short-lived" };
  const expires_at = new Date(now + 1000).toISOString();
  const fetch = t.mock.fn(async () => reply({ expires_at, is_trial: false }));
  assert.equal((await checkIn({ env, fetch })).valid, true);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 429 }));
  const [live, poll] = await Promise.all([checkIn({ env, fetch, liveOnly: true }), checkIn({ env, fetch })]);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(live.status, "unavailable");
  assert.equal(poll.mode, "offline");
  now += 1000;
  assert.equal((await checkIn({ env, fetch })).status, "unavailable");
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal((await checkIn({ env, fetch })).status, "unavailable");
});

test("both Worker gates return 503 on the first Admin outage after signed grace ends", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const request = new Request("https://vibe.example/api/projects");
  for (const gateway of [true, false]) {
    const env = { ...config, BLASTO_LICENSE_KEY: "grace-" + gateway,
      ADMIN: { fetch: async () => reply({ nextCheckInAt: time(0), offlineGraceHours: 1 }) } };
    assert.equal((await checkIn({ env })).valid, true);
    env.ADMIN.fetch = async () => new Response(null, { status: 503 });
    now += hour + 1;
    const response = gateway ? await worker.fetch(request, env) : (await licensed(request, env, false)).response;
    assert.equal(response.status, 503);
    assert.equal((await response.json()).status, "unavailable");
  }
});

test("HTTP 403 clears a warm approval inside the 60-second cache window and prevents offline reuse", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const options = { env: { ...config, BLASTO_LICENSE_KEY: "rejected-key" }, fetch: async () => reply() };
  assert.equal((await checkIn(options)).valid, true);
  options.fetch = async () => new Response(null, { status: 403 });
  assert.equal((await checkIn(options)).valid, true);
  assert.equal((await checkIn({ ...options, liveOnly: true })).status, "invalid");

  options.fetch = async () => new Response(null, { status: 503 });
  assert.equal((await checkIn(options)).status, "unavailable");
  now += 60000;
  assert.equal((await checkIn(options)).status, "unavailable");
});

test("check-in enforces tenant, product and signed grace during outages", async t => {
  const options = setup(t, { ...config, LICENSE_TENANT_ID: "tenant" });
  assert.equal((await getLicenseStatus(options)).status, "missing_key");
  options.fetch = async (url, init) => {
    assert.equal(url, admin + "/api/v1/licenses/checkin");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { license_key: key, tenant_id: "tenant" });
    return reply({ nextCheckInAt: time(-1) });
  };
  assert.equal((await activateLicense(key, options)).trial_days_remaining, 2);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 60000);
  options.fetch = async () => { throw Error("offline"); };
  assert.equal((await getLicenseStatus(options)).status, "grace");
  for (const fields of [{ tenant_id: "other" }, { entitlements: { products: ["core"] } },
    { issuedAt: time(1) }, { nextCheckInAt: time(-73) }, { state: "revoked" }]) {
    options.fetch = async () => reply(fields);
    assert.equal((await getLicenseStatus(options)).valid, false);
  }
  options.fetch = async () => Response.json({ renewUrl: admin + "/fake" }, { status: 402 });
  const invalid = await getLicenseStatus(options);
  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.renewUrl, undefined);
  assert.equal(verifyOffline(sign(trial) + "x", spki).valid, false);
  options.fetch = async () => new Response(null, { status: 502 });
  assert.equal((await getLicenseStatus(options)).status, "unavailable");
});

test("Node and Worker HTTP gates return 402 for missing, invalid and expired licenses", async t => {
  const env = { ...config, BLASTO_LOCAL_MODE: "true",
    VIBE_ORIGIN: { fetch: () => new Response("allowed") } };
  const options = setup(t, env);
  const server = protect(createServer((req, res) => res.end("allowed")), options);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const http = globalThis.fetch;
  const url = "http://127.0.0.1:" + server.address().port + "/api/projects";
  const adminReply = async () => {
    if (env.BLASTO_LICENSE_KEY === "invalid") return new Response(null, { status: 403 });
    if (env.BLASTO_LICENSE_KEY === "expired") return reply({ expires_at: time(-1), is_trial: false });
    if (env.BLASTO_LICENSE_KEY === "trial-ended") return reply({ expires_at: time(-1), is_trial: true });
    return reply({ expires_at: null, entitlements: { products: ["*"] } });
  };
  options.fetch = adminReply;
  t.mock.method(globalThis, "fetch", adminReply);
  for (const request of [() => http(url), () => worker.fetch(new Request(url), env)]) {
    for (const license of [undefined, "invalid", "expired"]) {
      env.BLASTO_LICENSE_KEY = license;
      const response = await request();
      assert.equal(response.status, 402);
      assert.equal((await response.json()).code, "LICENSE_SUSPENDED");
    }
    env.BLASTO_LICENSE_KEY = "trial-ended";
    assert.equal(await (await request()).text(), "allowed");
    env.BLASTO_LICENSE_KEY = key;
    assert.equal(await (await request()).text(), "allowed");
  }
});

test("redeem verifies and stores the returned key", async t => {
  const options = setup(t, config);
  const calls = [];
  options.fetch = async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return url.endsWith("redeem") ? Response.json({ license_key: key }) : reply();
  };
  assert.equal((await redeemCode("CODE", options)).valid, true);
  assert.deepEqual(calls, [[admin + "/api/licenses/redeem", { code: "CODE" }],
    [admin + "/api/v1/licenses/checkin", { license_key: key }]]);
  options.fetch = async () => new Response(null, { status: 502 });
  assert.equal((await activateLicense(key, options)).status, "unavailable");
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 60000);
  assert.equal((await getLicenseStatus(options)).mode, "offline");
});

test("HTTP routes handle JSON, hide credentials and pass through other paths", async t => {
  const options = setup(t, config);
  options.fetch = async url => url.endsWith("redeem")
    ? Response.json({ license_key: key }) : reply();
  const server = createServer(async (req, res) => {
    if (!await handleLicenseRequest(req, res, options)) res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const request = (path, body) => fetch("http://127.0.0.1:" + server.address().port + "/api/license/" + path,
    body && { method: "POST", headers: { "content-type": "application/json" }, body });
  assert.equal((await request("unknown")).status, 404);
  assert.equal((await request("activate")).status, 405);
  assert.equal((await request("activate", "{")).status, 400);
  for (const response of [await request("activate", JSON.stringify({ license_key: key })),
    await request("redeem", '{"code":"CODE"}'), await request("status?refresh")]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    assert.ok(!body.includes(key));
    assert.equal(JSON.parse(body).plan, "team");
  }
  const renewUrl = admin + "/renew";
  options.fetch = async () => reply({ access: "suspended_unpaid", state: "suspended_unpaid", renewUrl }, 402);
  const blocked = await request("status?refresh");
  assert.equal(blocked.status, 402);
  const result = await blocked.json();
  assert.equal(result.status, "suspended_unpaid");
  assert.equal(result.renewUrl, renewUrl);
  assert.equal(result.valid, false);
  options.fetch = async () => reply();
  assert.equal((await getLicenseStatus(options)).valid, true);
});

test("Worker blocks unpaid requests before origin dispatch and resumes after renewal", async t => {
  const request = new Request("https://vibe.example/api/projects", {
    headers: { "Accept-Language": "es" },
  });
  let dispatched = 0;
  const env = { ...config, BLASTO_LICENSE_KEY: "worker-unpaid",
    VIBE_ORIGIN: { fetch() { dispatched++; return Response.json({ projects: [] }); } } };
  const renewUrl = admin + "/renew";
  const check = t.mock.method(globalThis, "fetch", async () =>
    reply({ access: "suspended_unpaid", state: "suspended_unpaid", renewUrl }, 402));
  const blocked = await worker.fetch(request, env);
  assert.equal(blocked.status, 402);
  const body = await blocked.json();
  assert.equal(body.code, "LICENSE_SUSPENDED");
  assert.equal(body.renewUrl, renewUrl);
  assert.match(body.error, /Sus datos se conservan/);
  assert.equal(dispatched, 0);
  check.mock.mockImplementation(async () => reply());
  assert.deepEqual(await (await worker.fetch(request, env)).json(), { projects: [] });
  assert.equal(dispatched, 1);
  check.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  env.BLASTO_LICENSE_KEY = "uncached";
  const outage = await worker.fetch(request, env);
  assert.equal(outage.status, 503);
  assert.equal((await outage.json()).code, "LICENSE_REQUIRED");
  assert.equal(dispatched, 1);
});

test("check-in uses the ADMIN service binding unless fetch is injected", async t => {
  const direct = t.mock.method(globalThis, "fetch", async () => reply());
  const ADMIN = { fetch: t.mock.fn(async () => reply()) };
  const env = { ...config, BLASTO_LICENSE_KEY: "binding", ADMIN };
  assert.equal((await checkIn({ env })).valid, true);
  const [url, init] = ADMIN.fetch.mock.calls[0].arguments;
  assert.equal(url, admin + "/api/v1/licenses/checkin");
  assert.equal(init.method, "POST");
  assert.equal(ADMIN.fetch.mock.calls[0].this, ADMIN);
  const injected = t.mock.fn(async () => reply());
  assert.equal((await checkIn({ env, fetch: injected, liveOnly: true })).valid, true);
  assert.equal(injected.mock.callCount(), 1);
  assert.equal(ADMIN.fetch.mock.callCount(), 1);
  assert.equal(direct.mock.callCount(), 0);
});

test("switcher consumes only signed tenant origins during grace and stops on suspension", async t => {
  const { createVibe } = await import("./server.mjs");
  const { digest } = await import("./accounts.mjs");
  const env = { ...config, BLASTO_LICENSE_KEY: "switcher" };
  const email = "verified@tenant.test";
  const document = { text: JSON.stringify({
    users: [{ email, verified: true }], tokens: [], attempts: [],
    sessions: [{ email, hash: digest("abcd"), expires: Date.now() + hour }],
  }), write() {}, async ready() {}, async flush() {} };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let offline = false;
  let blocked = false;
  const options = setup(t, env);
  options.fetch = async () => {
    if (offline) throw Error("offline");
    const manifest = { ...trial, nextCheckInAt: time(-1), tenant: { instance_urls: { vibe: "https://vibe.tenant.test" } },
      state: blocked ? "suspended_unpaid" : "active" };
    return Response.json({ ok: !blocked, signed: sign(manifest), instance_urls: { vibe: "https://wrong.test" } },
      { status: blocked ? 402 : 200 });
  };
  const { server } = createVibe({ env, document });
  protect(server, options);
  const [handle] = server.listeners("request");
  async function request() {
    const req = { method: "GET", url: "/api/app-switcher", headers: { cookie: "vibe=abcd" } };
    const res = { statusCode: 200, setHeader() {}, writeHead(status) { this.statusCode = status; },
      end(data) { this.body = JSON.parse(data); } };
    await handle(req, res);
    return res;
  }
  const active = await request();
  assert.equal(active.statusCode, 200);
  assert.equal(active.body.switcher.entitled_apps[0].web_url, "https://vibe.tenant.test");
  now += 60000;
  offline = true;
  assert.deepEqual((await request()).body.switcher, active.body.switcher);
  offline = false;
  blocked = true;
  const { statusCode, body } = await request();
  assert.equal(statusCode, 402);
  assert.equal(body.code, "LICENSE_SUSPENDED");
  assert.equal(body.renewUrl, trial.renewUrl);
  assert.equal(body.switcher, undefined);
});

test("a permanent free plan and an ended trial keep Free entitlements without public prices", async t => {
  const options = setup(t, { ...config, BLASTO_LICENSE_KEY: "free-plan" });
  options.fetch = async () => reply({ plan: "free", is_trial: false, expires_at: null,
    entitlements: { products: ["vibe"], max_projects: 9, max_workers: 9, max_users: 9 } });
  const free = await getLicenseStatus(options);
  assert.equal(free.valid, true);
  assert.equal(free.plan, "free");
  assert.deepEqual([free.entitlements.max_projects, free.entitlements.max_workers, free.entitlements.max_users, free.entitlements.byok],
    [1, 1, 1, true]);
  assert.equal(free.pricing_announced, false);
  assert.equal(free.upgrade_url, "https://blasto.dev/");
  options.env.BLASTO_PRICING_ANNOUNCED = "true";
  options.fetch = async () => reply({ plan: "free", is_trial: false, expires_at: null });
  assert.equal((await getLicenseStatus(options)).pricing_announced, true);
  options.fetch = async () => reply({ expires_at: time(-1), is_trial: true });
  const ended = await getLicenseStatus({ ...options, liveOnly: true });
  assert.equal(ended.valid, true);
  assert.equal(ended.plan, "free");
  assert.equal(ended.is_trial, false);
  assert.equal(ended.fallback, true);
});
