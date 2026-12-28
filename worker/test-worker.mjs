// Runs the built Worker in wrangler dev. Usage: node worker/test-worker.mjs local|d1|hyperdrive
// The hyperdrive check needs VIBE_TEST_MYSQL_URL, a server where it can create a database.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { accountRows, detailRows } from "../ai/coding-copy.mjs";
import { zip } from "../ai/zip-fixture.test-helper.mjs";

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

// A Blasto Core with one running job. It keeps what the Worker submits.
const jobs = [{ id: "a", task_id: "a", status: "running", prompt: "Build a shop", kind: "code", repo: "team/shop", events: [] }];
const snapshots = [];
const core = createServer(async (req, res) => {
  const path = new URL(req.url, "http://core").pathname.slice("/api/".length);
  let body = "";
  for await (const chunk of req) body += chunk;
  if (path === "context/system/sync") {
    const payload = JSON.parse(body);
    snapshots.push({ auth: req.headers.authorization, payload });
    return res.end(JSON.stringify({ ok: true, ...payload }));
  }
  if (path === "tasks/submit") jobs.push({ ...JSON.parse(body), task_id: JSON.parse(body).id, status: "waiting", events: [] });
  const known = { projects: { projects: [{ id: "default", name: "Default", repos: ["team/shop"] }] }, "v1/schedules": { schedules: [] },
    state: { jobs, counts: {}, nodes: [], paused: false }, "tasks/submit": { task_ids: [jobs.at(-1).id] } };
  const data = known[path] ?? jobs.find(job => path === "jobs/" + job.id);
  res.writeHead(data ? 200 : 404, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data ?? { ok: false, error: "no" }));
});
await new Promise(resolve => core.listen(0, "127.0.0.1", resolve));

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
  if (!child) return;
  const { pid } = child;
  child = undefined;
  // The Worker runtime can outlive wrangler for a moment and keeps its database files locked until it ends.
  try {
    process.kill(-pid, "SIGTERM");
    for (let attempt = 0; attempt < 100; attempt++) {
      await sleep(100);
      process.kill(-pid, 0);
    }
  } catch (error) { if (error.code !== "ESRCH") throw error; }
}
// Reads and changes the database of the stopped Worker that has this table.
async function withTable(table, work) {
  if (provider === "hyperdrive") {
    const { createConnection } = await import("mysql2/promise");
    const connection = await createConnection({ uri: env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE });
    try { return await work(async (sql, ...params) => (await connection.query(sql, params))[0]); } finally { await connection.end(); }
  }
  const { DatabaseSync } = await import("node:sqlite");
  const base = join(dir, "state", "v3", provider === "d1" ? "d1" : "do");
  for (const name of readdirSync(base, { recursive: true }).filter(name => name.endsWith(".sqlite"))) {
    const file = new DatabaseSync(join(base, name));
    try {
      file.exec("PRAGMA busy_timeout = 10000");
      if (!file.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(table)) continue;
      return await work(async (sql, ...params) => {
        const statement = file.prepare(sql);
        return sql.startsWith("SELECT") ? statement.all(...params) : { affectedRows: Number(statement.run(...params).changes) };
      });
    } finally { file.close(); }
  }
  throw new Error("No table " + table);
}
// Saves every project under the legacy name again, the way earlier builds did.
async function restoreLegacyOwner(email) {
  const change = column => `REPLACE(${column}, '"owner_user_id":"${email}"', '"owner_user_id":"chris"')`;
  const [table, sql] = provider === "local"
    ? ["vibe_files", `UPDATE vibe_files SET data = CAST(${change("CAST(data AS TEXT)")} AS BLOB) WHERE path = '/data/vibe-state.json'`]
    : ["vibe_document_parts", `UPDATE vibe_document_parts SET data = ${change("data")} WHERE name = 'workspace'`];
  assert.equal((await withTable(table, run => run(sql))).affectedRows, 1);
}
// Puts the rows of the coding copy back into one document for all accounts, the way earlier releases kept it.
async function restoreEarlierCoding() {
  const table = provider === "local" ? "vibe_coding_rows" : "vibe_document_rows";
  await withTable(table, async run => {
    for (const [name, { unpack }] of [["coding", accountRows], ["coding-details", detailRows]]) {
      const rows = await run(`SELECT data FROM ${table} WHERE name = ? AND id <> 'imported' ORDER BY id, part`, name), accounts = {};
      for (const { account, key, value } of rows.map(row => JSON.parse(row.data))) (accounts[account] ??= {})[key] = value;
      assert.ok(rows.length);
      const text = JSON.stringify({ version: 1, accounts: Object.fromEntries(Object.entries(accounts).map(([email, entry]) => [email, unpack(entry)])) });
      if (provider === "local") await run("INSERT INTO vibe_coding_parts (name, part, data) VALUES (?, 0, ?)", name, text);
      else {
        await run("INSERT INTO vibe_documents (name, version) VALUES (?, 'earlier')", name);
        await run("INSERT INTO vibe_document_parts (name, version, part, data) VALUES (?, 'earlier', 0, ?)", name, text);
      }
      await run(`DELETE FROM ${table} WHERE name = ?`, name);
    }
  });
}
// Without email settings the Worker prints each message, so the links can be read from its output.
async function mailLink(path, token, origin, type, body = {}) {
  output = "";
  await call(path, { token, body, origin: base });
  const link = origin + "/#" + type + "=";
  const secret = () => output.split(link)[1]?.match(/^[0-9a-f]{64}/)?.[0];
  for (let attempt = 0; attempt < 20 && !secret(); attempt++) await sleep(250);
  assert.ok(secret(), "The email must link to " + origin);
  return secret();
}
const verificationLink = (token, origin) => mailLink("auth/verify-email/request", token, origin, "email_verification");
async function call(path, { token, body, origin, headers, status = 200, method = body ? "POST" : "GET" } = {}) {
  const response = await fetch(base + "/api/" + path, { method, body: body && JSON.stringify(body),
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
  for (const [link, file] of (await (await fetch(base + "/vibe/ui.css")).text()).matchAll(/fonts\/([\w-]+\.woff2)\?v=\w+/g)) {
    const font = await fetch(base + "/vibe/" + link);
    assert.deepEqual([font.status, font.headers.get("cache-control")], [200, "public, max-age=31536000, immutable"], link);
    assert.match(font.headers.get("content-type"), /^font\/woff2/);
    assert.deepEqual(Buffer.from(await font.arrayBuffer()), await readFile(new URL("../website/public/vibe/fonts/" + file, import.meta.url)));
  }
  // The Worker holds the styles of Coding as one file, which the page names further down.
  const styles = await fetch(base + "/vibe/coding-page.css"), stylesTag = styles.headers.get("etag");
  assert.deepEqual([styles.status, styles.headers.get("content-type")], [200, "text/css; charset=utf-8"]);
  assert.match(await styles.text(), /fonts\/geist\.woff2\?v=\w+/);
  // Public files come straight from the Worker with an ETag. Only the address of the current content is kept for good.
  const plain = await fetch(base + "/vibe/coding.js"), etag = plain.headers.get("etag"), version = etag?.slice(1, -1);
  assert.deepEqual([plain.status, plain.headers.get("cache-control")], [200, "public, max-age=300, stale-while-revalidate=86400"]);
  assert.match(await plain.text(), /EventSource/);
  const unchanged = await fetch(base + "/vibe/coding.js", { headers: { "If-None-Match": etag } });
  assert.deepEqual([unchanged.status, unchanged.headers.get("etag"), await unchanged.text()], [304, etag, ""]);
  const cached = async path => (await fetch(base + path)).headers.get("cache-control");
  assert.equal(await cached("/vibe/coding.js?v=" + version), "public, max-age=31536000, immutable");
  assert.equal(await cached("/vibe/coding.js?v=0000000000000000"), "public, max-age=300, stale-while-revalidate=86400");
  assert.equal(await cached("/vibe/locales/es.json"), "public, max-age=300, stale-while-revalidate=86400");
  assert.equal(await cached("/api/auth/me"), "no-store");
  const signIn = await fetch(base + "/"), html = await signIn.text();
  assert.equal(signIn.headers.get("cache-control"), "no-store");
  // Nobody learns how long a check took before the sign-in.
  for (const path of ["/", "/vibe/", "/vibe/coding.js", "/api/auth/me", "/api/projects", "/api/capabilities"]) {
    assert.equal((await fetch(base + path, { redirect: "manual" })).headers.get("server-timing"), null, path);
  }
  const { imports } = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)[1]);
  for (const path of [imports["/vibe/ui.mjs"], imports["/vibe/locales/en.json"]]) {
    assert.equal(await cached(path), "public, max-age=31536000, immutable", path);
  }
  await call("profile/theme", { status: 401 });
  await call("projects", { status: 401 });
  const page = await fetch(base + "/vibe/", { headers: { Accept: "text/html" }, redirect: "manual" });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get("location"), "/");
  assert.equal(page.headers.get("cache-control"), "no-store");
  // A project link survives sign-in. Nothing else may follow the visitor there.
  const visit = async path => (await fetch(base + path, { headers: { Accept: "text/html" }, redirect: "manual" })).headers.get("location");
  for (const link of ["/vibe/index.html?project=a-1", "/vibe/workspace/?project=a-1", "/vibe/?handoff=a-1"]) {
    assert.equal(await visit(link), "/?next=" + encodeURIComponent(link));
    assert.equal((await call("auth/me?next=" + encodeURIComponent(link))).return_path, link);
  }
  for (const link of ["//evil.com", "/vibe//evil.com", "/vibe/?project=https://evil.com", "/vibe/?next=//evil.com"]) {
    assert.equal(await visit(link), "/", link);
  }
  for (const link of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil.com"]) {
    assert.ok(!("return_path" in await call("auth/me?next=" + encodeURIComponent(link))), link);
  }
  assert.deepEqual(await call("health"), { ok: true });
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
  assert.equal(sent.url, base + "/vibe/?handoff=" + sent.id);
  const link = sent.url.slice(base.length);
  assert.equal(await visit(link), "/?next=" + encodeURIComponent(link));
  assert.equal((await call("auth/me?next=" + encodeURIComponent(link), { token })).return_path, link);
  assert.equal((await call("projects/import", { ...pulse, token, headers: named, status: 201 })).project.owner_user_id, account.email);
  // A signed-in but unverified account is recognized, then refused.
  await call("app-switcher", { token, status: 401 });
  await call("schedules", { token, status: 403 });
  await call("auth/verify-email/confirm", { body: { token: await verificationLink(token, base) }, origin: base });
  const memory = "context/system";
  await call(memory, { status: 401 });
  for (const path of ["capabilities", "capabilities?view=workspace"]) {
    const discovery = await call(path, { token });
    assert.equal(discovery.system_context, true);
    assert.equal(discovery.context_global, true);
    assert.equal(discovery.memory_import, true);
  }
  for (const file of ["idea-generator.html", "idea-generator.css", "idea-generator.js", "interview.js", "worksheet.js"]) {
    const asset = await fetch(base + "/vibe/" + file, { headers: { Authorization: "Bearer " + token } });
    assert.equal(asset.status, 200, file);
    assert.match(asset.headers.get("content-type"), file.endsWith(".html") ? /html/ : file.endsWith(".css") ? /css/ : /javascript/);
  }
  const email = "member@example.org";
  const invite = await mailLink("invites", token, base, "invite", { email });
  const member = await call("auth/signup", { body: { ...account, email, token: invite, invite_code: "CI-CODE" } });
  const learn = (content, scope) => ({ scope, entry: { category: "goal", content } });
  await call(memory + "/settings", { method: "PUT", token, origin: base, body: {
    peers: { core_url: "http://127.0.0.1:" + core.address().port }, peer_tokens: { core_token: "context-peer" },
  } });
  await call(memory + "/learn", { token, body: learn("Owner only"), origin: base });
  await call(memory + "/learn", { token, body: learn("Company", "global") });
  await call(memory + "/learn", { token: member.token, body: learn("Denied", "global"), status: 403 });
  await call(memory + "/learn", { token: member.token, body: learn("Member only"), headers: { "X-Blasto-User-Id": account.email } });
  const { session } = await call("idea-generator/sessions", { token: member.token, body: {} });
  assert.deepEqual(session.known_context.map(row => row.content), ["Company", "Member only"]);
  await call("idea-generator/sessions/" + session.id, { token, status: 404 });
  await call("idea-generator/sessions", { body: {}, status: 401 });
  for (let i = 0; i < 50 && snapshots.length < 3; i++) await sleep(100);
  assert.ok(snapshots.every(row => row.auth === "Bearer context-peer"));
  assert.deepEqual(snapshots.filter(row => row.payload.entries).map(row => row.payload.user_ref).sort(), [email, account.email]);
  assert.ok(snapshots.some(({ payload }) => payload.org_id === "default" && payload.global_entries?.[0]?.content === "Company"));
  // Exercise the binary request bridge, then restart between review and commit.
  const upload = new FormData();
  upload.set("file", new Blob([zip({ ".cursor/rules/style.mdc": "---\nglobs: *.js\n---\nUse short names" })]), "rules.zip");
  const preview = await fetch(base + "/api/" + memory + "/import/preview", {
    method: "POST", body: upload, headers: { Authorization: "Bearer " + member.token, Origin: base },
  });
  assert.equal(preview.status, 200);
  const { preview_id, items } = await preview.json();
  assert.deepEqual(items.map(row => [row.category, row.content]), [["convention", "Use short names"]]);
  await stop();

  // Without the Durable Object's own data, only the selected database can bring the state back.
  if (provider !== "local") {
    const objects = join(dir, "state", "v3", "do");
    assert.ok(existsSync(objects));
    rmSync(objects, { recursive: true });
  }
  await restoreLegacyOwner(account.email);
  configure({ VIBE_URL: "https://vibe.example.org/", CORE_URL: "http://127.0.0.1:" + core.address().port,
    VIBE_CORE_USER_TOKENS: JSON.stringify({ [account.email]: "personal" }) });
  await start();
  // VIBE_URL changes email links only. Sign-in still accepts the address in use and no other site.
  await call("auth/login", { body: account, origin: "https://other.example.org", status: 403 });
  const login = await call("auth/login", { body: account, origin: base });
  // Pulse arrives before the owner opens the workspace. The legacy projects must still move to the owner.
  await call("projects/import", { ...pulse, headers: named, status: 201 });
  const secret = await verificationLink(login.token, "https://vibe.example.org");
  const { projects } = await call("projects", { token: login.token });
  assert.deepEqual(projects.map(project => project.name), ["Kept in " + provider, "From Pulse", "From Pulse", "From Pulse"]);
  assert.ok(projects.every(project => project.owner_user_id === account.email));
  for (const [auth, personal] of [[login.token, "Owner only"], [member.token, "Member only"]]) {
    const { entries, api_version } = await call(memory + "?scope=all", { token: auth });
    assert.equal(api_version, "2026-12-22");
    assert.deepEqual(entries.map(row => row.content).sort(), ["Company", personal]);
  }
  const snapshot = { source_service: "core", user_ref: email, entries: [] };
  await call(memory + "/sync", { token: "service-secret", body: snapshot, status: 401 });
  const peer = await call(memory + "/sync", { token: "context-peer", body: snapshot });
  assert.deepEqual(peer.entries.map(row => row.content), ["Member only"]);
  await call(memory + "/sync", { token: login.token, body: {}, origin: base });
  const commit = { preview_id, items: [{ index: items[0].index }] };
  await call(memory + "/import/commit", { token: login.token, body: commit, status: 404 });
  const imported = await call(memory + "/import/commit", { token: member.token, body: commit });
  assert.equal(imported.imported_count, 1);
  assert.equal(imported.peers.core.ok, true);
  assert.equal(snapshots.at(-1).payload.user_ref, email);
  assert.deepEqual(snapshots.at(-1).payload.entries.map(row => row.content), ["Member only", "Use short names"]);
  // The move is saved and later writes keep it.
  await call("projects", { token: login.token, body: { name: "After" } });
  assert.equal((await call("projects", { token: login.token })).projects.length, 5);
  // A queued message goes out after the turn ends, although nobody opens the page again.
  await call("auth/verify-email/confirm", { body: { token: secret }, origin: base });
  const first = await call("coding/bootstrap?project=default", { token: login.token });
  assert.deepEqual([first.projects.projects.length, first.state.jobs.length, first.job.task_id], [1, 1, "a"]);
  await call("coding/bootstrap", { status: 401 });
  await call("coding/jobs/a/stream", { status: 401 });
  const coding = await fetch(base + "/vibe/coding.html", { headers: { Authorization: "Bearer " + login.token } }), codingPage = await coding.text();
  assert.equal(coding.headers.get("cache-control"), "no-store");
  assert.match(coding.headers.get("server-timing"), /^vibe;dur=\d+, worker;dur=\d+$/);
  assert.match(codingPage, new RegExp(`<link rel="modulepreload" href="/vibe/coding\\.js\\?v=${version}">`));
  assert.match(codingPage, new RegExp(`<script type="module" src="/vibe/coding\\.js\\?v=${version}">`));
  assert.deepEqual(codingPage.match(/rel="stylesheet" href="[^"]+"/g), [`rel="stylesheet" href="/vibe/coding-page.css?v=${stylesTag.slice(1, -1)}"`]);
  // The stream stays open through the Durable Object and brings the change without another request.
  const visitor = new AbortController();
  const stream = await fetch(base + "/api/coding/jobs/a/stream?project=default",
    { headers: { Authorization: "Bearer " + login.token }, signal: visitor.signal });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get("content-type"), /^text\/event-stream/);
  const events = stream.body.getReader(), decoder = new TextDecoder();
  let received = "";
  const until = async text => {
    const limit = AbortSignal.timeout(15000);
    limit.addEventListener("abort", () => visitor.abort());
    while (!received.includes(text)) received += decoder.decode((await events.read()).value, { stream: true });
  };
  await until('"Build a shop"');
  jobs[0].events = [{ type: "message", summary: "Adding the cart" }];
  await until("Adding the cart");
  visitor.abort();
  jobs[0].events = [];
  await call("coding/state?project=default", { token: login.token });
  const queued = await call("coding/jobs/a/messages?project=default", { token: login.token, body: { text: "Add a footer" } });
  assert.deepEqual([queued.result, queued.chat_queue.map(item => item.text)], ["queued", ["Add a footer"]]);
  jobs[0].status = "review";
  for (let attempt = 0; attempt < 75 && jobs.length < 2; attempt++) await sleep(1000);
  assert.deepEqual(jobs.slice(1).map(job => job.id), [queued.chat_queue[0].id]);
  assert.ok(jobs[1].prompt.startsWith("Add a footer"));
  const next = await call("coding/jobs/" + jobs[1].id + "?project=default", { token: login.token });
  assert.deepEqual(next.chat_history.map(turn => turn.messages), [["Build a shop"]]);
  assert.deepEqual([next.chat_messages, next.chat_queue], [["Add a footer"], []]);
  // A large file passes the Worker, outlives a restart and reaches Core as text only.
  const attach = async (name, bytes) => {
    const form = new FormData();
    form.set("file", new Blob([bytes]), name);
    const response = await fetch(base + "/api/attachments", { method: "POST", body: form, headers: { Authorization: "Bearer " + login.token, Origin: base } });
    const data = await response.json();
    assert.equal(response.status, 201, JSON.stringify(data));
    return data.attachment;
  };
  const sound = Buffer.alloc(24 * 1024 * 1024, "sound");
  sound.write("ID3");
  const [song, note] = [await attach("song.mp3", sound), await attach("note.txt", "The door code is blue")];
  assert.equal((await call("capabilities?view=workspace", { token: login.token })).capabilities.attachments, true);
  await stop();
  await restoreEarlierCoding();
  await start();
  // The sessions of the earlier copy are still there, with the turns that only Vibe has.
  const kept = await call("coding/jobs/" + jobs[1].id + "?project=default", { token: login.token });
  assert.deepEqual([kept.chat_history, kept.chat_messages], [next.chat_history, next.chat_messages]);
  const get = (id, auth) => fetch(base + "/api/attachments/" + id, { headers: { Authorization: "Bearer " + auth } });
  assert.ok(Buffer.from(await (await get(song.id, login.token)).arrayBuffer()).equals(sound));
  assert.equal((await get(song.id, member.token)).status, 404);
  await call("coding/tasks/submit?project=default", { token: login.token, body: { id: "with-file", spec: "Read this", attachment_ids: [note.id, song.id] } });
  const { spec } = jobs.at(-1);
  assert.match(spec, /^Read this[^]*The door code is blue/);
  assert.ok(spec.length < 2000);
  console.log("Blasto Vibe Worker checks passed with " + provider);
} finally {
  await stop();
  admin.close();
  core.close();
  rmSync(dir, { recursive: true, force: true });
}
