import worker from "./worker.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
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
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pem = publicKey.export({ type: "spki", format: "pem" });
const config = { BLASTO_ADMIN_URL: admin, BLASTO_LICENSE_PUBLIC_KEY: pem };
function sign(data) {
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return "BLASTO-" + payload + "." + signBytes(null, Buffer.from(payload), privateKey).toString("base64url");
}
const key = sign(trial);

test("local and hosted installs require a signed key and live check-in", async t => {
  const options = setup(t, { ...config, BLASTO_LOCAL_MODE: "true" });
  assert.equal((await getLicenseStatus(setup(t))).status, "missing_key");
  assert.equal((await getLicenseStatus(options)).status, "missing_key");
  assert.equal(verifyOffline(key, "wrong").valid, false);
  assert.equal(verifyOffline(sign({ expires_at: "2020-01-01" }), pem).status, "expired");
  options.fetch = async (url, init) => {
    assert.equal(url, admin + "/api/licenses/verify");
    assert.deepEqual(JSON.parse(init.body), { license_key: key });
    return Response.json(trial);
  };
  assert.equal((await activateLicense(key, options)).trial_days_remaining, 2);
  assert.equal((await activateLicense(key.slice(0, -4), options)).valid, false);
  assert.equal((await getLicenseStatus(options)).plan, "team");
  options.fetch = async () => Response.json({ status: "suspended_unpaid" });
  assert.equal((await getLicenseStatus(options)).code, "LICENSE_SUSPENDED");
  options.fetch = async () => { throw Error("offline"); };
  assert.equal((await getLicenseStatus(options)).status, "unavailable");
  options.fetch = async () => Response.json({ valid: false, status: "revoked" });
  assert.equal((await getLicenseStatus(options)).status, "revoked");
});

test("redeem verifies and stores the returned key", async t => {
  const options = setup(t, config);
  const calls = [];
  options.fetch = async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return Response.json(url.endsWith("redeem") ? { license_key: key } : trial);
  };
  assert.equal((await redeemCode("CODE", options)).valid, true);
  assert.deepEqual(calls, [[admin + "/api/licenses/redeem", { code: "CODE" }],
    [admin + "/api/licenses/verify", { license_key: key }]]);
  options.fetch = async () => new Response(null, { status: 502 });
  assert.equal((await getLicenseStatus(options)).status, "unavailable");
});

test("HTTP routes handle JSON, hide credentials and pass through other paths", async t => {
  const options = setup(t, config);
  options.fetch = async url => Response.json(url.endsWith("redeem")
    ? { license_key: key } : { ...trial, license_key: key });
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
  options.fetch = async () => Response.json({ code: "LICENSE_SUSPENDED", renewUrl }, { status: 402 });
  const blocked = await request("status");
  assert.equal(blocked.status, 402);
  const result = await blocked.json();
  assert.equal(result.status, "suspended_unpaid");
  assert.equal(result.renewUrl, renewUrl);
  assert.equal(result.valid, false);
  options.fetch = async () => Response.json(trial);
  assert.equal((await getLicenseStatus(options)).valid, true);
});

test("Worker blocks unpaid requests before origin dispatch and resumes after renewal", async t => {
  const request = new Request("https://vibe.example/api/projects", {
    headers: { "Accept-Language": "es" },
  });
  let dispatched = 0;
  const env = { ...config, BLASTO_LICENSE_KEY: key,
    VIBE_ORIGIN: { fetch() { dispatched++; return Response.json({ projects: [] }); } } };
  const renewUrl = admin + "/renew";
  const check = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ status: "suspended_unpaid", renewUrl }, { status: 402 }));
  const blocked = await worker.fetch(request, env);
  assert.equal(blocked.status, 402);
  const body = await blocked.json();
  assert.equal(body.code, "LICENSE_SUSPENDED");
  assert.equal(body.renewUrl, renewUrl);
  assert.match(body.error, /Sus datos se conservan/);
  assert.equal(dispatched, 0);
  check.mock.mockImplementation(async () => Response.json(trial));
  assert.deepEqual(await (await worker.fetch(request, env)).json(), { projects: [] });
  assert.equal(dispatched, 1);
});
