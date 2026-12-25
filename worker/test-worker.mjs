// Runs the built Worker in wrangler dev. Usage: node worker/test-worker.mjs local|d1|hyperdrive
// The hyperdrive check needs VIBE_TEST_MYSQL_URL, a server where it can create a database.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const provider = process.argv[2];
assert.ok(["local", "d1", "hyperdrive"].includes(provider));
const root = join(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "vibe-worker-"));
const base = "http://127.0.0.1:8799";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const admin = createServer((req, res) => {
  const time = hours => new Date(Date.now() + hours * 3600000).toISOString();
  const manifest = { plan: "team", issuedAt: time(-1), nextCheckInAt: time(1), expires_at: null, offlineGraceHours: 72,
    state: "active", access: "active", entitlements: { products: ["vibe"] } };
  const payload = Buffer.from(JSON.stringify(manifest)).toString("base64url");
  const signed = payload + "." + sign(null, Buffer.from(payload), privateKey).toString("base64url");
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ ok: true, ...manifest, signed }));
});
await new Promise(resolve => admin.listen(0, "127.0.0.1", resolve));

const env = { ...process.env, WRANGLER_SEND_METRICS: "false" };
if (provider === "hyperdrive") {
  const { createConnection } = await import("mysql2/promise");
  const connection = await createConnection({ uri: process.env.VIBE_TEST_MYSQL_URL });
  await connection.query("DROP DATABASE IF EXISTS vibe_worker");
  await connection.query("CREATE DATABASE vibe_worker");
  await connection.end();
  const url = new URL(process.env.VIBE_TEST_MYSQL_URL);
  url.pathname = "/vibe_worker";
  env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = url.href;
}
let config = "worker/wrangler.jsonc";
if (provider !== "local") {
  config = "worker/wrangler.local.jsonc";
  const id = provider === "d1" ? "00000000-0000-4000-8000-000000000000" : "0".repeat(32);
  execFileSync(process.execPath, ["worker/setup.mjs", "--database", provider, "--id", id], { cwd: root, stdio: "inherit" });
}
const configure = extra => writeFileSync(join(dir, "env"), Object.entries({ BLASTO_LICENSE_KEY: "test", BLASTO_LOCAL_MODE: "true",
  BLASTO_ADMIN_URL: "http://127.0.0.1:" + admin.address().port, VIBE_OWNER_KEY: "bootstrap", BLASTO_INVITE_CODES: "CI-CODE",
  LICENSE_ED25519_PUBLIC_KEY: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
  VIBE_DEV_OUTBOX: "1", VIBE_API_TOKEN: "service-secret", ...extra,
}).map(([key, value]) => key + "=" + value + "\n").join(""));

let child;
let output = "";
async function start() {
  child = spawn("npx", ["wrangler", "dev", "--config", config, "--ip", "127.0.0.1", "--port", "8799",
    "--persist-to", join(dir, "state"), "--env-file", join(dir, "env")],
    { cwd: root, env, stdio: ["inherit", "pipe", "inherit"], detached: true });
  child.stdout.on("data", chunk => {
    output += chunk;
    process.stdout.write(chunk);
  });
  for (let attempt = 0; attempt < 90; attempt++) {
    assert.equal(child.exitCode, null, "wrangler dev exited");
    if (await fetch(base + "/").then(response => response.ok, () => false)) return;
    await sleep(1000);
  }
  throw new Error("The Worker did not start");
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise(resolve => child.once("exit", resolve));
  process.kill(-child.pid, "SIGTERM");
  await exited;
}
// Without email settings the Worker prints each message, so the links can be read from its output.
async function verificationLink(token, origin) {
  output = "";
  await call("auth/verify-email/request", { token, body: {}, origin: base });
  const link = origin + "/#email_verification=";
  for (let attempt = 0; attempt < 20 && !output.includes(link); attempt++) await sleep(250);
  assert.ok(output.includes(link), "The email must link to " + origin);
}
async function call(path, { token, body, origin, headers, status = 200 } = {}) {
  const response = await fetch(base + "/api/" + path, { method: body ? "POST" : "GET", body: body && JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...(origin && { Origin: origin }), ...(token && { Authorization: "Bearer " + token }), ...headers } });
  const text = await response.text();
  assert.equal(response.status, status, path + " " + text);
  return JSON.parse(text);
}

try {
  configure();
  await start();
  const account = { email: "owner@example.org", password: "correct horse battery", mobile: true };
  await call("app-switcher", { status: 401 });
  for (const id of ["command-center", "core", "vibe", "pulse", "bots", "admin"]) {
    for (const path of ["/vibe/repo-icons/" + id + ".svg", "/repo-icons/" + id + ".svg"]) {
      const icon = await fetch(base + path);
      assert.equal(icon.status, 200, path);
      assert.match(icon.headers.get("content-type"), /image\/svg\+xml/);
      assert.match(await icon.text(), /^<svg/);
    }
  }
  for (const file of ["blasto-ui.css", "blasto-ui.js", "theme-head.js", "ui.css", "ui.mjs", "onboarding.mjs"]) {
    const asset = await fetch(base + "/vibe/" + file);
    assert.equal(asset.status, 200, file);
    assert.match(asset.headers.get("content-type"), file.endsWith(".css") ? /text\/css/ : /javascript/);
  }
  await call("profile/theme", { status: 401 });
  await call("projects", { status: 401 });
  const page = await fetch(base + "/vibe/", { headers: { Accept: "text/html" }, redirect: "manual" });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get("location"), "/");
  assert.equal(page.headers.get("cache-control"), "no-store");
  const info = await fetch(base + "/api/capabilities?view=workspace", {
    headers: { Accept: "text/html", "Accept-Language": "en;q=0.2,es-MX" },
  });
  assert.equal(info.status, 401);
  const catalog = await fetch(base + "/vibe/locales/es.json");
  assert.match(catalog.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal((await info.json()).error, (await catalog.json())["worker.signIn"]);
  const { token } = await call("auth/signup", { body: { ...account, token: "bootstrap", invite_code: "CI-CODE" } });
  await call("profile/theme", { token, status: 403 });
  const { database } = await call("setup/walkthrough", { token });
  assert.equal(database.provider, provider);
  assert.equal(database.recommended, "hyperdrive");
  await call("projects", { token, body: {}, origin: "https://other.example.org", status: 403 });
  await call("projects", { token, body: { name: "Kept in " + provider } });
  // Blasto Pulse sends no cookie and no Origin. It names the account by email when the IDs differ.
  const pulse = { body: { api_version: "1", project: { title: "From Pulse" }, markdown: "# Plan" }, token: "service-secret" };
  const named = { "X-Blasto-User-Id": "pulse-id", "X-Blasto-User-Email": "Owner@Example.org" };
  await call("projects/import", { ...pulse, token: undefined, headers: named, status: 401 });
  await call("projects/import", { ...pulse, token: "wrong", headers: named, status: 401 });
  await call("projects/import", { ...pulse, status: 400 });
  await call("projects/import", { ...pulse, headers: { "X-Blasto-User-Id": "pulse-id" }, status: 404 });
  await call("projects/import", { token: "service-secret", status: 405 });
  await call("projects/import", { ...pulse, token, origin: "https://other.example.org", status: 403 });
  await call("projects", { token: "service-secret", headers: named, status: 401 });
  const sent = await call("projects/import?user_id=other&workspace_id=other", { ...pulse, status: 201,
    headers: { ...named, "X-Blasto-Public-Origin": "https://evil.example.org" } });
  assert.equal(sent.project.owner_user_id, account.email);
  assert.equal(sent.project.workspace_id, "default");
  assert.equal(sent.url, base + "/vibe/index.html?project=" + sent.id);
  assert.equal((await call("projects/import", { ...pulse, token, headers: named, status: 201 })).project.owner_user_id, account.email);
  // A signed-in but unverified account is recognized, then refused.
  await call("app-switcher", { token, status: 401 });
  await call("schedules", { token, status: 403 });
  await verificationLink(token, base);
  await stop();

  // Without the Durable Object's own data, only the selected database can bring the state back.
  if (provider !== "local") {
    const objects = join(dir, "state", "v3", "do");
    assert.ok(existsSync(objects));
    rmSync(objects, { recursive: true });
  }
  configure({ VIBE_URL: "https://vibe.example.org/" });
  await start();
  // VIBE_URL changes email links only. Sign-in still accepts the address in use and no other site.
  await call("auth/login", { body: account, origin: "https://other.example.org", status: 403 });
  const login = await call("auth/login", { body: account, origin: base });
  await verificationLink(login.token, "https://vibe.example.org");
  const { projects } = await call("projects", { token: login.token });
  assert.deepEqual(projects.map(project => project.name), ["Kept in " + provider, "From Pulse", "From Pulse"]);
  console.log("Blasto Vibe Worker checks passed with " + provider);
} finally {
  await stop();
  admin.close();
  rmSync(dir, { recursive: true, force: true });
}
