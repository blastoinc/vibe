// Needs a disposable MySQL database in VIBE_TEST_MYSQL_URL. GitHub Actions provides one.
import assert from "node:assert/strict";
import { accounts } from "./accounts.mjs";
import { accountRows, openCopy } from "./coding-copy.mjs";
import { openDatabase } from "./database.mjs";
import { createVibe } from "./server.mjs";
import { createVibeServer } from "./vibe-server.mjs";

const url = process.env.VIBE_TEST_MYSQL_URL;
assert.ok(url, "Set VIBE_TEST_MYSQL_URL");

assert.equal(await openDatabase({}), null);
assert.equal(await openDatabase({ VIBE_DATABASE: "local" }), null);
await assert.rejects(openDatabase({ VIBE_DATABASE: "other" }), /must be hyperdrive, d1, mysql or local/);
await assert.rejects(openDatabase({ VIBE_DATABASE: "d1" }), /named DB/);
await assert.rejects(openDatabase({ VIBE_DATABASE: "hyperdrive" }), /VIBE_DATABASE=mysql and VIBE_DATABASE_URL/);
await assert.rejects(openDatabase({ VIBE_DATABASE: "mysql" }), /VIBE_DATABASE_URL/);
await assert.rejects(openDatabase({ VIBE_DATABASE: "hyperdrive",
  HYPERDRIVE: { host: "db", connectionString: "postgres://db" } }), /MySQL/);
await assert.rejects(openDatabase({ VIBE_DATABASE: "mysql", VIBE_DATABASE_URL: "mysql://root@127.0.0.1:1/vibe" }));

// Core's shared names apply when the VIBE_* names are unset or empty.
const shared = { BLASTO_DATABASE: "hyperdrive_mysql", MYSQL_URL: url };
const unreachable = "mysql://root@127.0.0.1:1/vibe";
assert.equal((await openDatabase(shared)).provider, "mysql");
assert.equal((await openDatabase({ ...shared, VIBE_DATABASE: "", VIBE_DATABASE_URL: "" })).provider, "mysql");
assert.equal((await openDatabase({ VIBE_DATABASE: "mysql", MYSQL_URL: url })).provider, "mysql");
assert.equal((await openDatabase({ VIBE_DATABASE: "mysql", VIBE_DATABASE_URL: url,
  BLASTO_DATABASE: "d1", MYSQL_URL: unreachable })).provider, "mysql");
assert.equal(await openDatabase({ ...shared, VIBE_DATABASE: "local" }), null);
assert.equal(await openDatabase({ BLASTO_DATABASE: "", MYSQL_URL: "" }), null);
assert.equal(await openDatabase({ MYSQL_URL: url }), null);
await assert.rejects(openDatabase({ BLASTO_DATABASE: "hyperdrive_mysql" }), /MYSQL_URL/);
// Core's older Compose file passes d1 to Vibe on a server, which keeps its files. A Worker needs the binding.
assert.equal(await openDatabase({ BLASTO_DATABASE: "d1", MYSQL_URL: "" }), null);
const runtime = Object.getOwnPropertyDescriptor(globalThis, "navigator");
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Cloudflare-Workers" }, configurable: true });
try {
  await assert.rejects(openDatabase({ BLASTO_DATABASE: "d1" }), /named DB/);
} finally {
  Object.defineProperty(globalThis, "navigator", runtime);
}
await assert.rejects(openDatabase({ BLASTO_DATABASE: "other" }), /BLASTO_DATABASE must be hyperdrive_mysql or d1/);
await assert.rejects(openDatabase({ ...shared,
  HYPERDRIVE: { host: "db", connectionString: "postgres://db" } }), /HYPERDRIVE binding must point to a MySQL/);
const DB = { prepare: () => ({ bind: () => ({}) }), batch: async list => list.map(() => ({ results: [], meta: { changes: 0 } })) };
assert.equal((await openDatabase({ BLASTO_DATABASE: "d1", DB })).provider, "d1");

const env = { VIBE_DATABASE: "mysql", VIBE_DATABASE_URL: url, VIBE_OWNER_KEY: "bootstrap", BLASTO_INVITE_CODES: "CI-CODE" };
const servers = [];
async function serve(server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const base = "http://127.0.0.1:" + server.address().port + "/api/";
  return async (path, { method = "GET", body, status = 200, ...headers } = {}) => {
    const response = await fetch(base + path, { method, body: body && JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...headers } });
    const data = await response.json();
    assert.equal(response.status, status, path + " " + JSON.stringify(data));
    return data;
  };
}
async function accountServer() {
  const document = await (await openDatabase(env)).document("accounts");
  const call = await serve(createVibe({ env, document }).server);
  await document.flush();
  return call;
}

try {
  const large = JSON.stringify({ text: "O'Brien \\ \"é\" 😀\n".repeat(60000) });
  const imported = await (await openDatabase(env)).document("imported", large);
  assert.equal(imported.text, large);
  const reopened = await (await openDatabase(env)).document("imported", "{}");
  assert.deepEqual(JSON.parse(reopened.text), JSON.parse(large));
  reopened.write('{"text":"short"}');
  await reopened.flush();
  assert.equal(await (await openDatabase(env)).read("imported"), '{"text":"short"}');

  const first = await accountServer();
  const { token } = await first("auth/signup", { method: "POST", body: { email: "owner@example.org",
    password: "correct horse battery", token: "bootstrap", invite_code: "CI-CODE", mobile: true } });
  const session = { Authorization: "Bearer " + token };
  const walk = await first("setup/walkthrough", session);
  assert.equal(walk.database.provider, "mysql");
  assert.equal(walk.database.recommended, "hyperdrive");
  assert.deepEqual(walk.database.choices.slice(0, 2).map(choice => choice.provider), ["hyperdrive", "d1"]);
  assert.equal(walk.steps.find(step => step.id === "storage").status, "complete");

  const second = await accountServer();
  assert.equal((await second("auth/me", session)).user.email, "owner@example.org");

  // The second server saved last. A stale save is refused, then the first server catches up.
  const preferences = "notifications/email/preferences";
  await second(preferences, { method: "PUT", body: { bot_activity: false }, ...session });
  const change = { method: "PUT", body: { worker_health: false }, ...session };
  const refused = await first(preferences, { ...change, status: 503, "Accept-Language": "es" });
  assert.equal(refused.code, "DATABASE_UNAVAILABLE");
  assert.match(refused.error, /base de datos/);
  const merged = await first(preferences, change);
  assert.equal(merged.bot_activity, false);
  assert.equal(merged.worker_health, false);

  const database = await openDatabase(env);

  // The coding copy: rows made from the document of an earlier release, a large one and two servers.
  const owner = "owner@example.org", prompt = "O'Brien \\ \"é\" 😀\n".repeat(60000);
  const jobs = Object.fromEntries(Array.from({ length: 60 }, (_, index) => ["jobs/default/" + index, { id: "" + index, prompt: index ? "" : prompt }]));
  const earlier = JSON.stringify({ version: 1, accounts: { [owner]: { records: jobs } } });
  await database.document("coding", earlier);
  const copy = async () => {
    const store = await (await openDatabase(env)).rows("coding");
    const opened = openCopy({ store, rows: accountRows, later: 1, report: error => { throw error; } });
    await store.flush();
    return opened;
  };
  const archive = (from, archived) => from.save(owner, { ...from.accounts[owner], archived });
  const [here, there] = [await copy(), await copy()];
  assert.deepEqual(there.accounts[owner].records, jobs);
  await archive(here, { "default/1": "now" });
  await assert.rejects(archive(there, { "default/2": "now" }), { status: 503 });
  await there.ready();
  assert.deepEqual(there.accounts[owner].archived, { "default/1": "now" });
  await there.save(owner, { ...there.accounts[owner], records: { ...jobs, "jobs/default/0": { id: "0", prompt: "short" } } });
  const { records, archived } = (await copy()).accounts[owner];
  assert.deepEqual([Object.keys(records), records["jobs/default/0"].prompt, archived], [Object.keys(jobs), "short", { "default/1": "now" }]);
  assert.deepEqual(JSON.parse(await database.read("coding")), JSON.parse(earlier));

  const file = new Uint8Array(5000001).map((_, index) => index * 7);
  await Promise.all([["large", file], ["small", file.subarray(3, 9)], ["empty", new Uint8Array()]].map(([id, bytes]) => database.blobs.put(id, bytes)));
  const { blobs } = await openDatabase(env);
  assert.ok((await blobs.get("large")).equals(file));
  assert.deepEqual([...await blobs.get("small")], [...file.subarray(3, 9)]);
  assert.equal((await blobs.get("empty")).length, 0);
  const open = async () => serve(createVibeServer(undefined, { document: await database.document("workspace"),
    contextDocument: database.document,
    database: async () => accounts({ text: await database.read("accounts") }, Date.now, true) }));
  const workspace = await open();
  const names = Array.from({ length: 8 }, (_, index) => "Project " + index);
  await Promise.all(names.map(name => workspace("projects", { method: "POST", body: { name } })));
  const { projects } = await (await open())("projects");
  assert.deepEqual(projects.map(project => project.name).sort(), names);
  await workspace("help/docs", { status: 401 });
  await workspace("help/docs", session);
  const memory = "context/system";
  const learn = (content, scope) => ({ method: "POST", ...session, body: { scope, entry: { category: "goal", content } } });
  await Promise.all(names.map(name => workspace(memory + "/learn", learn(name))));
  const other = await open();
  assert.deepEqual((await other(memory, session)).entries.map(row => row.content).sort(), names);
  await other(memory + "/learn", learn("Company", "global"));
  const stale = await workspace(memory + "/learn", { ...learn("Stale", "global"), status: 503 });
  assert.equal(stale.code, "DATABASE_UNAVAILABLE");
  assert.deepEqual((await workspace(memory + "?scope=global", session)).entries.map(row => row.content), ["Company"]);
  console.log("Blasto Vibe database checks passed");
} finally {
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
}
