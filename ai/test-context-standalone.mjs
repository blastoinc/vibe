import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { accounts, digest } from "./accounts.mjs";
import { createVibeServer } from "./idea-generator.mjs";
import { SystemContextStore } from "./system-context.mjs";

const base = "/api/context/system";
const sessions = "/api/idea-generator/sessions";
const sheets = "/api/worksheets";
const note = content => ({ entry: { category: "interest", content } });
const contents = data => data.entries.map(row => row.content);
const bearer = token => ({ authorization: "Bearer " + token });

async function serve(t, options) {
  const server = createVibeServer(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  return async (path, headers, body, status = 200, method = body ? "POST" : "GET") => {
    const response = await fetch(origin + path, { method, headers, body: body && JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, method + " " + path + " " + data.error?.code);
    assert.equal(data.api_version, "2026-12-22");
    return data;
  };
}

function add(db, token, email, role, core_sub) {
  db.state.users.push({ email, role, verified: true, core_sub });
  db.state.sessions.push({ email, hash: digest(token), expires: Date.now() + 60000 });
  db.save();
}

test("standalone requires sessions once accounts exist and isolates memory, interviews and worksheets across users", async t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-standalone-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { VIBE_DB: join(dir, "accounts.json"), VIBE_CONTEXT_FILE: join(dir, "context.json") };
  const call = await serve(t, { env });
  await call(base + "/learn", {}, note("Local only"));
  assert.deepEqual(contents(JSON.parse(readFileSync(env.VIBE_CONTEXT_FILE))), ["Local only"]);

  const db = accounts(env.VIBE_DB, Date.now);
  add(db, "aa", "lead@example.org", "owner");
  add(db, "bb", "member@example.org", "member", "owner");
  const lead = { cookie: "vibe=aa" };
  const member = { ...bearer("bb"), "x-blasto-user-id": "lead@example.org" };
  const discovery = await call("/api/capabilities");
  assert.equal(discovery.system_context, true);
  assert.equal(discovery.context_global, true);
  for (const path of [base, sheets, sessions]) await call(path, { "x-blasto-user-id": "lead@example.org" }, undefined, 401);
  await call(base + "/learn", { ...lead, origin: "https://other.example" }, note("Foreign"), 403);
  await call(sessions, { ...lead, "sec-fetch-site": "cross-site" }, {}, 403);
  assert.deepEqual(contents(await call(base, member)), []);
  await call(base + "/learn", member, { ...note("Member only"), user_ref: "lead@example.org" });
  await call(base + "/learn", lead, note("Lead only"));
  const company = { ...note("Shared"), scope: "global" };
  await call(base + "/learn", member, company, 403);
  await call(base + "/learn", lead, company);
  const { session } = await call(sessions, member, {});
  assert.deepEqual(session.known_context.map(row => row.content), ["Shared", "Member only"]);
  await call(sessions + "/" + session.id, lead, undefined, 404);
  const { worksheet } = await call(sheets, member, { topic: "Members' garden" });
  assert.deepEqual((await call(sheets, lead)).worksheets, []);
  await call(sheets + "/" + worksheet.id, lead, undefined, 404);
  const submitted = await call(sheets + "/" + worksheet.id + "/submit", member, {});
  assert.ok(submitted.learned_entries.length);
  const restarted = await serve(t, { env });
  assert.deepEqual(contents(await restarted(base + "?scope=all", lead)), ["Shared", "Lead only"]);
  const entries = await restarted(base + "?scope=all&user_ref=lead@example.org", member);
  assert.deepEqual(contents(entries), ["Shared", "Member only", ...submitted.learned_entries.map(row => row.content)]);
  db.state.users[0].role = "member";
  db.state.sessions = db.state.sessions.filter(row => row.email !== "member@example.org");
  db.save();
  await call(base + "/learn", lead, company, 403);
  await call(sessions + "/" + session.id, member, undefined, 401);
});

test("standalone accepts trusted sync alongside account sessions and never uses a session's requested subject", async t => {
  const db = accounts(null, Date.now);
  add(db, "aa", "lead@example.org", "owner", "lead-sub");
  add(db, "bb", "user@example.org", "member", "user-sub");
  const contextStore = new SystemContextStore({ serviceTokens: { core_token: { token: "issued-fixture", owner: true } } });
  const call = await serve(t, { contextStore, database: () => db, env: {} });
  const peer = bearer("peer-fixture");
  // A recognized account bearer remains a session even if configured as a peer token too.
  const peer_tokens = { bots_token: "peer-fixture", pulse_token: "bb" };
  await call(base + "/settings", bearer("aa"), { peer_tokens }, 200, "PUT");
  await call(base + "/sync", bearer("unknown"), {}, 401);
  await call(base + "/sync", peer, { entries: [] }, 400);
  await call(base, peer, undefined, 403);
  await call(sessions, peer, {}, 403);
  const { learned } = await call(base + "/learn", bearer("aa"), note("Owner's note"));
  const synced = await call(base + "/sync", bearer("issued-fixture"), {});
  assert.equal(synced.user_ref, "lead-sub");
  assert.deepEqual(synced.entries, learned);
  const row = { ...learned[0], content: "For the member" };
  await call(base + "/sync", peer, { user_ref: "user-sub", entries: [row] });
  const personal = await call(base + "/sync", bearer("bb"), { user_ref: "lead-sub", entries: [] });
  assert.equal(personal.user_ref, "user-sub");
  assert.deepEqual(personal.entries, [row]);
  assert.deepEqual((await call(base, bearer("aa"))).entries, learned);
});

test("standalone never falls back to anonymous owner mode under SSO and honors read-only sessions", async t => {
  const database = accounts(null, Date.now);
  const env = { CORE_SSO_URL: "https://core.example.org" };
  const call = await serve(t, { database, env });
  await call(base, {}, undefined, 401);
  add(database, "cc", "viewer@example.org", "viewer", "viewer-sub");
  Object.assign(database.state.sessions[0], { core_sid: "fixture", checked_at: Date.now() });
  assert.equal((await call(base, bearer("cc"))).can_edit_global, false);
  await call(base + "/learn", bearer("cc"), note("Read only"), 403);
});

test("standalone automatically syncs worksheet learning as its signed-in author", { timeout: 5000 }, async t => {
  const database = accounts(null, Date.now);
  add(database, "dd", "author@example.org", "member", "author-sub");
  const sent = Promise.withResolvers();
  const contextStore = new SystemContextStore({ fetchImpl: async (url, options) => {
    sent.resolve({ url, auth: options.headers.Authorization, data: JSON.parse(options.body) });
    return Response.json({ ok: true, entries: [] });
  } });
  contextStore.settings({ core_url: "https://core.example.org", peer_tokens: { core_token: "fixture" } });
  const call = await serve(t, { contextStore, database, env: {} });
  const { worksheet } = await call(sheets, bearer("dd"), { topic: "Urban orchards" });
  const { learned_entries } = await call(sheets + "/" + worksheet.id + "/submit", bearer("dd"), {});
  const { url, auth, data } = await sent.promise;
  assert.equal(url, "https://core.example.org" + base + "/sync");
  assert.equal(auth, "Bearer fixture");
  assert.equal(data.user_ref, "author-sub");
  assert.deepEqual(data.entries, learned_entries);
  assert.equal(data.global_entries, undefined);
});
