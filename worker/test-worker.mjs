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
writeFileSync(join(dir, "env"), Object.entries({ BLASTO_LICENSE_KEY: "test", BLASTO_LOCAL_MODE: "true",
  BLASTO_ADMIN_URL: "http://127.0.0.1:" + admin.address().port, VIBE_OWNER_KEY: "bootstrap", BLASTO_INVITE_CODES: "CI-CODE",
  LICENSE_ED25519_PUBLIC_KEY: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
}).map(([key, value]) => key + "=" + value + "\n").join(""));

let child;
async function start() {
  child = spawn("npx", ["wrangler", "dev", "--config", config, "--ip", "127.0.0.1", "--port", "8799",
    "--persist-to", join(dir, "state"), "--env-file", join(dir, "env")], { cwd: root, env, stdio: "inherit", detached: true });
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
async function call(path, { token, body, status = 200 } = {}) {
  const response = await fetch(base + "/api/" + path, { method: body ? "POST" : "GET", body: body && JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) } });
  const text = await response.text();
  assert.equal(response.status, status, path + " " + text);
  return JSON.parse(text);
}

try {
  await start();
  const account = { email: "owner@example.org", password: "correct horse battery", mobile: true };
  await call("projects", { status: 401 });
  const { token } = await call("auth/signup", { body: { ...account, token: "bootstrap", invite_code: "CI-CODE" } });
  const { database } = await call("setup/walkthrough", { token });
  assert.equal(database.provider, provider);
  assert.equal(database.recommended, "hyperdrive");
  await call("projects", { token, body: { name: "Kept in " + provider } });
  await stop();

  // Without the Durable Object's own data, only the selected database can bring the state back.
  if (provider !== "local") {
    const objects = join(dir, "state", "v3", "do");
    assert.ok(existsSync(objects));
    rmSync(objects, { recursive: true });
  }
  await start();
  const login = await call("auth/login", { body: account });
  const { projects } = await call("projects", { token: login.token });
  assert.deepEqual(projects.map(project => project.name), ["Kept in " + provider]);
  console.log("Blasto Vibe Worker checks passed with " + provider);
} finally {
  await stop();
  admin.close();
  rmSync(dir, { recursive: true, force: true });
}
