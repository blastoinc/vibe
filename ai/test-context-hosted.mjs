import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { catalog } from "../blasto/facts.mjs";
import { accounts, digest } from "./accounts.mjs";
import { createVibeServer } from "./vibe-server.mjs";

const base = "/api/context/system";
const note = (content, scope) => ({ entry: { category: "goal", content }, scope });
const contents = data => data.entries.map(entry => entry.content);

async function workspace(t, file, options = {}) {
  const database = accounts(null, Date.now);
  for (const role of ["owner", "admin", "member", "viewer"]) {
    const email = role + "@example.org";
    database.state.users.push({ role, email, core_sub: role + "-sub", verified: true });
    database.state.sessions.push({ hash: digest(role), email, expires: Date.now() + 60000 });
  }
  const pending = [];
  const server = createVibeServer(file, { database, env: {}, waitUntil: task => pending.push(task), ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  async function call(token, method, path, body, status = 200, extra) {
    const headers = { ...(token && { Authorization: "Bearer " + token }), ...extra };
    const response = await fetch(origin + base + path, { method, headers, body: body && JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, method + " " + path + " " + result.code);
    assert.equal(result.ok, status === 200);
    assert.equal(result.api_version, "2026-12-22");
    if (status !== 200) assert.equal(result.code, result.error.code);
    return result;
  }
  return Object.assign(call, { origin, drain: () => Promise.all(pending.splice(0)) });
}

// A slow runner must not reach an automatic exchange between two steps of a test.
function debounce(t, ms) {
  const policy = catalog("contextPolicy");
  const { debounceMs } = policy;
  policy.debounceMs = ms;
  t.after(() => { policy.debounceMs = debounceMs; });
}

test("hosted file storage keeps personal and approved company memory across reloads and workspaces", async t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-context-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "workspace.json");
  const api = await workspace(t, file);
  const fake = { "X-Blasto-User-Id": "owner@example.org", "X-Blasto-Workspace-Id": "another", "X-Blasto-Role": "owner" };
  await api(null, "GET", "?user_ref=owner-sub", undefined, 401, fake);
  await api("member", "POST", "/learn", note("Other site"), 403, { Origin: "https://other.test" });
  await api("member", "POST", "/learn", note("Other site"), 403, { "Sec-Fetch-Site": "cross-site" });
  const [mine] = (await api("member", "POST", "/learn", {
    ...note("My goal"), user_ref: "owner-sub", user_id: "owner@example.org",
  }, 200, fake)).learned;
  await api("member", "PATCH", "/" + mine.id, { content: "Keep this private" });
  await api("member", "POST", "/" + mine.id + "/pin");
  await api("admin", "PUT", "/settings", { global_auto_learn: true });
  const [company] = (await api("admin", "POST", "/learn", {
    ...note("Shared", "global"), explicit: false, org_id: "elsewhere", updated_by: "owner",
  })).learned;
  assert.equal(company.status, "suggested");
  assert.deepEqual(contents(await api("member", "GET", "/export?scope=global&include_suggested=true")), []);
  const approve = { ids: [company.id] };
  for (const role of ["member", "viewer"]) {
    for (const [method, path, body] of [
      ["POST", "/global/approve", approve], ["POST", "/learn", note("Denied", "global")],
      ["PATCH", "/" + company.id + "?scope=global", { required: true }], ["DELETE", "/" + company.id + "?scope=global"],
      ["POST", "/" + company.id + "/pin?scope=global"], ["POST", "/clear", { scope: "global", confirm: "CLEAR" }],
      ["PUT", "/settings", { global_auto_learn: false }], ["PUT", "/settings", { peer_tokens: {} }],
      ["POST", "/sync", { global_entries: [] }],
    ]) assert.equal((await api(role, method, path, body, 403, fake)).code, "forbidden");
  }
  const [approved] = (await api("owner", "POST", "/global/approve", approve)).approved;
  assert.equal(approved.updated_by, "owner-sub");
  assert.equal(approved.org_id, "default");
  const blocked = await api("admin", "POST", "/learn", note("Write to member@example.org", "global"), 400);
  assert.equal(blocked.code, "secret_detected");
  const reload = await workspace(t, file);
  const all = await reload("member", "GET", "/?scope=all");
  assert.deepEqual(contents(all), ["Shared", "Keep this private"]);
  assert.equal(all.entries[1].pinned, true);
  assert.equal(all.prompt, undefined);
  const { prompt } = await reload("member", "GET", "?scope=all&include_prompt=true");
  assert.deepEqual(contents(prompt), ["Shared", "Keep this private"]);
  assert.match(prompt.text, /Company context[^]*Shared[^]*Personal context[^]*Keep this private/);
  assert.ok(!("updated_by" in all.entries[0]));
  assert.deepEqual(contents(await reload("owner", "GET", "?user_ref=member-sub")), []);
  await reload("owner", "DELETE", "/" + mine.id, undefined, 404);
  await reload("member", "POST", "/clear", { confirm: "CLEAR" });
  assert.deepEqual(contents(await reload("viewer", "GET", "/export?scope=all")), ["Shared"]);
  await reload("admin", "POST", "/clear", { scope: "global", confirm: "CLEAR" });
  assert.deepEqual(contents(await reload("member", "GET", "?scope=all")), []);
  await reload("admin", "POST", "/import/preview", { format: "unsupported", text: "Example" }, 400);
});

test("automatic exchanges use the configured credentials, coalesce per subject and survive peer failures", async t => {
  debounce(t, 1000);
  const calls = [];
  const api = await workspace(t, undefined, { send: async (url, init) => {
    const snapshot = JSON.parse(init.body);
    calls.push({ url, snapshot, auth: init.headers.Authorization, redirect: init.redirect });
    if (url.startsWith("https://bots.")) throw new Error("Offline");
    return Response.json({ ok: true, ...snapshot });
  } });
  const names = ["core", "bots", "pulse", "command_center"];
  const peers = Object.fromEntries([...names, "vibe"].map(name => [name + "_url", "https://" + name + ".test"]));
  const peer_tokens = Object.fromEntries([...names, "vibe"].map(name => [name + "_token", name + "-fixture"]));
  await api("admin", "PUT", "/settings", { peers, peer_tokens });
  await Promise.all(["member", "owner"].map(role => api(role, "POST", "/learn", note(role))));
  await api("admin", "POST", "/learn", note("Shared", "global"));
  await api("member", "POST", "/learn", note("Second"));
  await api.drain();
  for (const name of names) {
    const requests = calls.filter(row => row.url === peers[name + "_url"] + base + "/sync");
    assert.equal(requests.length, 3);
    for (const { snapshot, auth, redirect } of requests) {
      assert.equal(auth, "Bearer " + peer_tokens[name + "_token"]);
      assert.equal(redirect, "error");
      assert.equal(snapshot.source_service, "vibe");
      assert.equal(snapshot.org_id, "default");
      assert.doesNotMatch(JSON.stringify(snapshot), /fixture|updated_by/);
    }
    const snapshots = requests.map(row => row.snapshot);
    assert.deepEqual(contents(snapshots.find(row => row.user_ref === "member-sub")), ["member", "Second"]);
    assert.deepEqual(contents(snapshots.find(row => row.user_ref === "owner-sub")), ["owner"]);
    const company = snapshots.find(row => row.global_entries);
    assert.equal(company.entries, undefined);
    assert.equal(company.global_entries[0].content, "Shared");
  }
  assert.equal(calls.length, 12);
  assert.equal((await api("member", "POST", "/sync", {})).peer_status.bots.ok, false);
  assert.deepEqual(contents(await api("member", "GET", "")), ["member", "Second"]);
  const clear = await api("member", "POST", "/clear", { confirm: "CLEAR" });
  assert.equal(clear.peer_status.core.ok, true);
  assert.equal(clear.peer_status.bots.ok, false);
  assert.ok(calls.at(-1).snapshot.entries.every(entry => !entry.active));
});

test("authenticated hosted peers exchange both ways without echoing imported snapshots", async t => {
  const core = await workspace(t, undefined, { contextServiceTokens: { bots_token: { token: "issued", owner: true } } });
  const vibe = await workspace(t);
  await core("owner", "PUT", "/settings", { peer_tokens: { vibe_token: "paired" } });
  await core("owner", "POST", "/learn", note("Owner"));
  await core("member", "POST", "/learn", note("From Core"));
  await core("paired", "POST", "/sync", { entries: [], owner: true }, 400);
  assert.deepEqual(contents(await core("issued", "POST", "/sync", {})), ["Owner"]);
  await core("paired", "POST", "/sync", { org_id: "other", global_entries: [] }, 403);
  await core("paired", "POST", "/sync", { global_entries: [] }, 403);
  await vibe("admin", "PUT", "/settings", { core_url: core.origin, peer_tokens: { core_token: "paired" } });
  const [entry] = (await vibe("member", "POST", "/learn", note("From Vibe"))).learned;
  await vibe("owner", "POST", "/learn", note("Company", "global"));
  await vibe.drain();
  assert.deepEqual(contents(await core("member", "GET", "?scope=all")), ["Company", "From Core", "From Vibe"]);
  assert.deepEqual(contents(await vibe("member", "GET", "")), ["From Vibe", "From Core"]);
  assert.deepEqual(await core.drain(), []);
  await vibe("member", "DELETE", "/" + entry.id);
  await vibe.drain();
  assert.deepEqual(contents(await core("member", "GET", "")), ["From Core"]);
  await core("owner", "PUT", "/settings", { peer_tokens: { vibe_token: "" } });
  await core("paired", "POST", "/sync", { user_ref: "member-sub", entries: [] }, 401);
});

test("hosted interviews and worksheets use the caller's memory and stay private to the account", async t => {
  const api = await workspace(t);
  async function send(token, path, body, status = 200) {
    const response = await fetch(api.origin + "/api/" + path, { method: body ? "POST" : "GET",
      headers: { ...(token && { Authorization: "Bearer " + token }), "X-Blasto-User-Id": "owner@example.org" },
      body: body && JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, path + " " + JSON.stringify(result));
    return result;
  }
  const { capabilities } = await send(null, "capabilities");
  assert.ok(capabilities.idea_generator && capabilities.system_context);
  await api("owner", "POST", "/learn", { scope: "global", required: true,
    entry: { category: "convention", content: "Always use React for web apps" } });
  await api("member", "POST", "/learn", { explicit: true, entry: { category: "interest", content: "Gardening" } });
  await send(null, "idea-generator/sessions", {}, 401);
  await send(null, "worksheets", undefined, 401);
  const { session } = await send("member", "idea-generator/sessions", {});
  assert.deepEqual(contents({ entries: session.known_context }), ["Always use React for web apps", "Gardening"]);
  assert.match(session.context_prompt, /required\] Always use React/);
  const missing = await send("owner", "idea-generator/sessions/" + session.id, undefined, 404);
  assert.equal(missing.error.message, "Interview not found.");
  const { worksheet } = await send("member", "worksheets", { session_id: session.id });
  const saved = await send("member", "worksheets/" + worksheet.id + "/submit", {});
  assert.equal(saved.worksheet.status, "submitted");
  assert.ok(saved.learned_entries.length);
  assert.ok((await api("member", "GET", "")).entries.length > 1);
  assert.deepEqual((await send("owner", "worksheets")).worksheets, []);
  assert.deepEqual((await api("owner", "GET", "")).entries, []);
});

test("only a workspace without sign-in and accounts trusts the host's caller header, and never saves that memory", async t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-visitor-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const passes of [undefined, { email() {} }]) {
    const server = createVibeServer(join(dir, "workspace.json"), { database: accounts(null, Date.now), env: {}, passes });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const origin = "http://127.0.0.1:" + server.address().port;
    const call = (path, body, user = "alex") => fetch(origin + "/api/" + path, { method: body ? "POST" : "GET",
      headers: { "X-Blasto-User-Id": user }, body: body && JSON.stringify(body) });
    const status = passes ? 401 : 200;
    assert.equal((await call("idea-generator/sessions", {})).status, status);
    assert.equal((await call("context/system/learn", note("Mine"))).status, status);
    if (passes) continue;
    assert.deepEqual(contents(await (await call("context/system")).json()), ["Mine"]);
    assert.deepEqual(contents(await (await call("context/system", undefined, "blair")).json()), []);
    assert.equal((await call("context/system/learn", note("Company", "global"))).status, 403);
    assert.deepEqual(readdirSync(dir), []);
  }
});

test("every launcher with a database keeps memory in that database", () => {
  for (const file of ["server.mjs", "vibe-server.mjs", "docker-entry.mjs"]) {
    const launchers = readFileSync(new URL(file, import.meta.url), "utf8").split(/(?<!function )createVibeServer\(file/).slice(1);
    assert.ok(launchers.length, file);
    for (const options of launchers) assert.match(options.slice(0, 200), /contextDocument: database\??\.document/, file);
  }
});
