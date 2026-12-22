import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activateLicense, getLicenseStatus, handleLicenseRequest, redeemCode, verifyOffline } from "./licensing.mjs";

function setup(t, env = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "vibe-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return { dataDir, env };
}

const admin = "https://admin.example";
const trial = { valid: true, plan: "team", is_trial: true,
  expires_at: new Date(Date.now() + 36 * 3600000).toISOString(), entitlements: { max_users: 5 } };
function sign(data) {
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return "BLASTO-" + payload + "." + createHmac("sha256", "secret").update(payload).digest("base64url");
}

test("unconfigured installations work without Admin", async t => {
  assert.deepEqual(await getLicenseStatus(setup(t)), {
    ok: true, api_version: "1", mode: "self_hosted", valid: true, status: "active",
    plan: "self_hosted", is_comped: false, is_trial: false, trial_days_remaining: null,
    expires_at: null, entitlements: { products: ["core", "vibe", "bots", "pulse"],
      max_users: 0, max_workers: 0, max_bots: 0, max_projects: 0, storage_gb: 0,
      shared_spaces: true, ai_features: true }, grace_until: null,
  });
});

test("signed trials, expiration and persistent activation", async t => {
  const options = setup(t, { BLASTO_LICENSE_SIGNING_SECRET: "secret" });
  const key = sign(trial);
  assert.equal((await getLicenseStatus(options)).status, "missing_key");
  assert.equal((await activateLicense(key, options)).trial_days_remaining, 2);
  assert.equal(verifyOffline(key, "wrong").valid, false);
  assert.equal(verifyOffline(sign({ expires_at: "2020-01-01" }), "secret").status, "expired");
  assert.equal((await activateLicense(key.slice(0, -4), options)).valid, false);
  assert.equal((await getLicenseStatus(options)).plan, "team");
});

test("online grace respects key, expiry, configuration and revocation", async t => {
  const options = setup(t, { BLASTO_ADMIN_URL: admin + "/", BLASTO_LICENSE_KEY: "private" });
  options.fetch = async (url, init) => {
    assert.equal(url, admin + "/api/licenses/verify");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { license_key: "private" });
    return Response.json(trial);
  };
  assert.equal((await getLicenseStatus(options)).mode, "online");
  options.fetch = async () => { throw Error("offline"); };
  const cached = await getLicenseStatus(options);
  assert.equal(cached.mode, "grace");
  assert.equal(cached.grace_until, trial.expires_at);
  options.env.BLASTO_LICENSE_GRACE_HOURS = "0";
  assert.equal((await getLicenseStatus(options)).valid, false);
  delete options.env.BLASTO_LICENSE_GRACE_HOURS;
  options.env.BLASTO_LICENSE_KEY = "other";
  assert.equal((await getLicenseStatus(options)).valid, false);
  options.env.BLASTO_LICENSE_KEY = "private";
  options.fetch = async () => Response.json({ valid: false, status: "revoked" });
  assert.equal((await getLicenseStatus(options)).status, "revoked");
  options.fetch = async () => new Response(null, { status: 503 });
  assert.equal((await getLicenseStatus(options)).valid, false);
});

test("redeem verifies and stores the returned key", async t => {
  const options = setup(t, { BLASTO_ADMIN_URL: admin });
  const calls = [];
  options.fetch = async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return Response.json(url.endsWith("redeem") ? { license_key: "issued" } : trial);
  };
  assert.equal((await redeemCode("CODE", options)).valid, true);
  assert.deepEqual(calls, [[admin + "/api/licenses/redeem", { code: "CODE" }],
    [admin + "/api/licenses/verify", { license_key: "issued" }]]);
  options.fetch = async () => new Response(null, { status: 502 });
  assert.equal((await getLicenseStatus(options)).mode, "grace");
});

test("HTTP routes handle JSON, hide credentials and pass through other paths", async t => {
  const options = setup(t, { BLASTO_ADMIN_URL: admin });
  options.fetch = async url => Response.json(url.endsWith("redeem")
    ? { license_key: "private" } : { ...trial, license_key: "private" });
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
  for (const response of [await request("activate", '{"license_key":"private"}'),
    await request("redeem", '{"code":"CODE"}'), await request("status?refresh")]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    assert.doesNotMatch(body, /private/);
    assert.equal(JSON.parse(body).plan, "team");
  }
});
