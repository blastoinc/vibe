import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { catalog } from "../blasto/facts.mjs";
import { createVibeServer } from "./idea-generator.mjs";
import { SystemContextStore } from "./system-context.mjs";

const base = "/api/context/system";
const goal = (content, fields) => ({ category: "goal", content, ...fields });
const legacy = { ...goal("Finish the project"), source_service: "core", source_ref: "", id: "same", confidence: 1,
  active: true, pinned: false, updated_at: "2026-01-01T00:00:00Z", version: 1 };
const shared = { ...legacy, scope: "global", required: true };
const company = { scope: "global" };
const all = { scope: "all" };
const member = { sub: "person-one", role: "member" };
const admin = { sub: "person-two", role: "admin" };
const contents = result => result.entries.map(row => row.content);
const file = t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-system-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { filePath: join(dir, "context.json"), globalFilePath: join(dir, "org_context", "default.json") };
};

async function api(t, store) {
  const server = createVibeServer({ contextStore: store });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  async function call(method, path, body, status = 200, headers) {
    const res = await fetch(origin + base + path, { method, headers, body: body && JSON.stringify(body) });
    const data = await res.json();
    assert.equal(res.status, status, method + " " + path + " " + data.error?.code);
    assert.equal(data.api_version, "2026-12-22");
    assert.equal(data.ok, status === 200);
    if (data.ok) {
      assert.ok(["user", "global", "all"].includes(data.scope));
      assert.equal(typeof data.can_edit_global, "boolean");
      assert.equal(typeof data.global_auto_learn, "boolean");
      assert.ok(Number.isInteger(data.clear_epoch) && Number.isInteger(data.global_clear_epoch));
      for (const name of ["context_global", "memory_clear", "memory_export", "memory_import", "clear_epoch"]) {
        assert.ok(data.capabilities.includes(name));
      }
    } else assert.ok(data.error.message);
    return data;
  }
  return Object.assign(call, { origin });
}

// A slow runner must not reach an automatic exchange between two steps of a test.
function debounce(t, ms) {
  const policy = catalog("contextPolicy");
  const { debounceMs } = policy;
  policy.debounceMs = ms;
  t.after(() => { policy.debounceMs = debounceMs; });
}

test("legacy files and unscoped clients stay personal, including pin, filters, and tombstones", async t => {
  const { filePath, globalFilePath } = file(t);
  const bytes = JSON.stringify({ entries: [legacy], revision: 4, auto_learn: true, peers: { core_url: "https://old.test" } });
  writeFileSync(filePath, bytes);
  const store = new SystemContextStore({ filePath });
  const call = await api(t, store);
  const before = await call("GET", "");
  assert.equal(before.revision, 4);
  assert.deepEqual(before.entries, [{ ...legacy, scope: "user", clear_epoch: 0, status: "approved" }]);
  assert.equal(before.peers.pulse_url, "");
  assert.equal(before.peers.command_center_url, "");
  assert.equal(before.peers.core_url, "https://old.test");
  assert.equal(before.global_auto_learn, false);
  assert.equal(readFileSync(filePath, "utf8"), bytes);
  await call("POST", "/learn", { ...company, entry: { ...shared, content: "Company only" } });
  assert.equal(readFileSync(filePath, "utf8"), bytes);
  assert.equal(JSON.parse(readFileSync(globalFilePath)).entries[0].content, "Company only");
  const pin = await call("POST", "/same/pin");
  assert.equal(pin.entry.pinned, true);
  assert.equal(pin.entry.version, 2);
  const filtered = await call("GET", "?scope=all&source_service=core&category=goal&pinned=true&q=the%20PROJECT");
  assert.deepEqual(filtered.entries, [pin.entry]);
  assert.equal((await call("POST", "/same/pin", { pinned: false })).entry.pinned, false);
  await call("PATCH", "/same", { content: "Personal only" });
  await call("DELETE", "/same");
  assert.deepEqual((await call("GET", "")).entries, []);
  assert.deepEqual(contents(await call("GET", "?include_inactive=true")), ["Personal only"]);
  assert.deepEqual(contents(await call("GET", "?scope=all&pinned=false")), ["Company only"]);
  const result = await call("POST", "/sync", { entries: [legacy] });
  assert.equal(result.entries[0].active, false);
  assert.ok(!("global_entries" in result));
  assert.deepEqual(contents(new SystemContextStore({ filePath }).list(company)), ["Company only"]);
});

test("an entry id with an encoded slash is one segment and reserved names stay reserved", async t => {
  const store = new SystemContextStore();
  const call = await api(t, store);
  const id = "notes/one";
  const path = "/" + encodeURIComponent(id);
  await call("POST", "/learn", { explicit: true, entry: goal("Slash", { id }) });
  assert.equal((await call("PATCH", path, { content: "Edited" })).entry.id, id);
  assert.equal((await call("POST", path + "/pin")).entry.pinned, true);
  await call("DELETE", "/notes/one", undefined, 404);
  await call("DELETE", "/%6cearn", undefined, 404);
  await call("PATCH", "/%zz", { content: "Malformed" }, 400);
  assert.equal((await call("DELETE", path)).forgotten, true);
});

test("a large list shares a few runs of the rules and keeps every filter", t => {
  const store = new SystemContextStore();
  const entries = Array.from({ length: 1000 }, (_, i) => ({ ...legacy, id: "e" + i, scope: "user", status: "approved",
    content: "Entry " + i, active: i % 4 > 0, pinned: i % 4 === 1 }));
  store.personal().state.entries = entries;
  const run = t.mock.method(WebAssembly, "Instance", WebAssembly.Instance);
  const ids = query => store.list(query).entries.map(row => row.id);
  assert.deepEqual(ids(), entries.filter(row => row.active).map(row => row.id));
  assert.ok(run.mock.callCount() < 15, "runs: " + run.mock.callCount());
  assert.deepEqual(ids({ include_inactive: true }), entries.map(row => row.id));
  assert.deepEqual(ids({ pinned: "true" }), entries.filter(row => row.pinned).map(row => row.id));
  assert.deepEqual(ids({ q: "entry 999" }), ["e999"]);
});

test("verified roles, independent user stores, server provenance, suggestions and every global write gate", async t => {
  const { filePath } = file(t);
  const store = new SystemContextStore({ filePath });
  const owner = await api(t, store.forUser({ role: "owner", sub: "owner" }));
  const manage = await api(t, store.forUser(admin));
  const read = await api(t, store.forUser(member));
  const denied = await api(t, new SystemContextStore({ sso: true }));
  await denied("GET", "", undefined, 401);
  const forged = { org_id: "other", updated_by: "impostor", role: "owner", user_ref: "person-two" };
  await read("POST", "/learn", { ...forged, entry: goal("Member only") });
  await manage("POST", "/learn", { entry: goal("Admin only") });
  const added = await owner("POST", "/learn", { ...company, ...forged, required: true, entry: { ...legacy, ...forged } });
  const row = added.learned[0];
  assert.equal(row.org_id, "default");
  assert.equal(row.updated_by, "owner");
  assert.equal(row.required, true);
  assert.equal((await read("GET", "?scope=global")).entries[0].updated_by, undefined);
  assert.deepEqual(contents(await read("GET", "?scope=all&user_ref=person-two")), [legacy.content, "Member only"]);
  assert.deepEqual(contents(await read("POST", "/sync", { user_ref: "person-two", entries: [] })), ["Member only"]);
  assert.deepEqual(contents(await manage("GET", "")), ["Admin only"]);
  for (const [method, path, body] of [
    ["POST", "/learn", { ...company, entry: legacy }], ["POST", "/learn", { entry: shared }],
    ["PATCH", "/same?scope=global", { active: true }], ["DELETE", "/same?scope=global"],
    ["POST", "/same/pin?scope=global"], ["POST", "/global/approve", { ids: ["same"] }],
    ["POST", "/clear", { ...company, confirm: "CLEAR" }], ["POST", "/import/commit", company],
    ["PUT", "/settings", { global_auto_learn: true }], ["PUT", "/settings", { core_url: "" }],
    ["PUT", "/settings", { peers: {} }], ["PUT", "/settings", { peer_tokens: {} }],
    ["POST", "/sync", { global_entries: [shared] }], ["POST", "/sync", { entries: [shared] }],
    ["POST", "/sync", { global_clear_epoch: 1, global_cleared_at: legacy.updated_at }],
  ]) {
    const result = await read(method, path, { ...forged, ...body }, 403, { "x-blasto-user-id": "owner" });
    assert.equal(result.error.code, "forbidden");
  }
  assert.equal((await manage("POST", "/same/pin?scope=global")).entry.updated_by, admin.sub);
  assert.equal((await manage("PATCH", "/same?scope=global", { ...forged, required: false })).entry.required, false);
  const auto = { ...company, explicit: false, entry: goal("Pending") };
  assert.equal((await manage("POST", "/learn", auto)).skipped, true);
  await owner("PUT", "/settings", { global_auto_learn: true });
  const [suggestion] = (await manage("POST", "/learn", auto)).learned;
  assert.equal(suggestion.status, "suggested");
  assert.equal((await owner("GET", "?scope=global&include_suggested=true")).entries.length, 2);
  assert.deepEqual(contents(await read("GET", "?scope=global&include_suggested=true")), [legacy.content]);
  assert.deepEqual(contents(await read("GET", "/export?scope=all&include_suggested=true")), [legacy.content, "Member only"]);
  const { approved } = await manage("POST", "/global/approve", { ids: ["same", suggestion.id] });
  assert.equal(approved.length, 1);
  assert.equal(approved[0].status, "approved");
  assert.equal(approved[0].version, 2);
  assert.deepEqual(contents(await read("GET", "?scope=global")), [legacy.content, "Pending"]);
  await manage("DELETE", "/same?scope=global");
  await owner("POST", "/clear", { ...company, confirm: "CLEAR", disable_auto_learn: true });
  const restarted = new SystemContextStore({ filePath });
  assert.deepEqual(contents(restarted.forUser(admin).list()), ["Admin only"]);
  assert.deepEqual(contents(restarted.forUser(member).list()), ["Member only"]);
  assert.equal(restarted.list().global_auto_learn, false);
  assert.equal(restarted.list().auto_learn, true);
  assert.deepEqual(restarted.list(company).entries, []);
});

test("global write screening is atomic and exports mask credentials in both formats", async t => {
  const store = new SystemContextStore();
  const call = await api(t, store);
  const secret = "Bearer private-fixture";
  await call("POST", "/learn", { ...company, entry: shared });
  for (const [method, path, body] of [
    ["POST", "/learn", { ...company, entries: [goal("Innocent"), goal(secret)] }],
    ["POST", "/learn", { ...company, entry: goal("safe", { source_ref: "OTP: 123456" }) }],
    ["POST", "/learn", { ...company, entry: goal("safe", { id: "somebody@example.org" }) }],
    ["PATCH", "/same?scope=global", { content: "Call (555) 235-1234" }],
    ["POST", "/sync", { entries: [legacy], global_entries: [{ ...shared, content: "4242 4242 4242 4242" }] }],
  ]) {
    const result = await call(method, path, body, 400);
    assert.equal(result.error.code, "secret_detected");
    assert.doesNotMatch(JSON.stringify(result), /private-fixture|123456|somebody|555|4242/);
  }
  assert.deepEqual(contents(store.list(all)), [legacy.content]);
  await call("POST", "/learn", { entry: goal("Keep " + secret, { source_ref: "password=foo", id: "sk-fakekey" }) });
  for (const format of ["json", "markdown"]) {
    const exported = await call("GET", "/export?scope=all&format=" + format);
    const text = format === "json" ? JSON.stringify(exported.entries) : exported.markdown;
    assert.match(text, /Keep \[REDACTED\]/);
    assert.match(text, /Finish the project/);
    assert.doesNotMatch(text, /private-fixture|foo|fakekey|updated_by/);
  }
  assert.equal(store.list().entries[0].content, "Keep " + secret);
  store.learn({ entry: goal(secret) });
  assert.equal(store.export().entries[1].dropped_secret, true);
  await call("GET", "/export?format=html", undefined, 400);
});

test("clear epochs and version-first merges prevent resurrection in both scopes", async t => {
  for (const scope of ["user", "global"]) {
    const store = new SystemContextStore();
    const global = scope === "global";
    const opts = { scope, include_inactive: true };
    const row = () => store.list(opts).entries[0];
    const sync = (entry, metadata = {}) => store.sync({ [global ? "global_entries" : "entries"]: [entry], ...metadata });
    store.sync({ entries: [legacy], global_entries: [shared] });
    assert.equal(store.list(all).entries.length, 2);
    const before = store.list(opts).revision;
    await assert.rejects(store.clear({ scope }), { status: 400, code: "confirmation_required" });
    await assert.rejects(store.clear({ scope, confirm: "clear" }), { code: "confirmation_required" });
    const clear = await store.clear({ scope, confirm: "CLEAR", disable_auto_learn: true });
    assert.equal(clear.revision, before + 1);
    assert.equal(clear.cleared_count, 1);
    assert.equal(clear.clear_epoch, global ? 0 : 1);
    assert.equal(clear.global_clear_epoch, global ? 1 : 0);
    assert.equal(row().updated_at, global ? clear.global_cleared_at : clear.cleared_at);
    assert.equal(row().version, 2);
    assert.equal(row().clear_epoch, 1);
    assert.equal(store.list(all).entries[0].scope, global ? "user" : "global");
    store.settings({ auto_learn: true, global_auto_learn: true });
    assert.deepEqual(store.learn({ scope, explicit: false, entry: goal(" FINISH   the project ") }).learned, []);
    const later = { ...legacy, version: 2, pinned: true, updated_at: "2099-01-01T00:00:00Z" };
    assert.equal(sync(later).merged_count, 0);
    assert.equal(row().active, false);
    assert.equal(row().pinned, false);
    assert.equal(sync({ ...later, version: 3, clear_epoch: 1 }).merged_count, 1);
    assert.equal(row().active, true);
    sync({ ...legacy, active: false, pinned: true, version: 3, clear_epoch: 1 });
    assert.equal(row().active, false);
    assert.equal(row().pinned, false);
    const [restored] = store.learn({ scope, explicit: true, entry: goal(legacy.content) }).learned;
    assert.equal(restored.version, 4);
    assert.equal(restored.clear_epoch, 1);
    assert.equal(restored.active, true);
    sync({ ...legacy, id: "unseen", content: "Another old copy", pinned: true });
    assert.equal(store.list(opts).entries[1].active, false);
    assert.equal(store.list(opts).entries[1].pinned, false);
    const prefix = global ? "global_" : "";
    sync({ ...legacy, version: 6 }, { [prefix + "clear_epoch"]: 2, [prefix + "cleared_at"]: "2099-12-30T00:00:00Z" });
    assert.equal(row().active, false);
    assert.equal(row().version, 6);
    const next = await store.clear({ scope, confirm: "CLEAR" });
    assert.equal(next.cleared_count, 0);
    assert.equal(next.revision, store.list(opts).revision);
  }
});

test("rows of one snapshot that match each other settle in order", () => {
  const store = new SystemContextStore();
  const row = (id, content, version, fields) => ({ ...legacy, id, content, version, ...fields });
  store.sync({ entries: [row("a", "One", 1), row("b", "Two", 1)] }, { remote: true });
  const result = store.sync({ entries: [
    row("a", "Three", 2), row("a", "Four", 4), row("a", "Late", 3),
    row("c", "four", 5), row("d", "One", 1), row("e", " ONE ", 2, { active: false }), row("b", "Two", 1),
  ] }, { remote: true });
  assert.deepEqual(result.entries.map(({ id, content, version, active }) => [id, content, version, active]),
    [["a", "four", 5, true], ["b", "Two", 1, true], ["d", " ONE ", 2, false]]);
  assert.equal(result.merged_count, 2);
});

test("a suggestion in a batch leaves the explicit entries beside it alone", () => {
  const store = new SystemContextStore();
  const batch = { ...company, explicit: true, entries: [goal("Rule"), goal("Idea", { status: "suggested" })] };
  const status = result => result.learned.map(row => [row.content, row.status]);
  const off = store.learn(batch);
  assert.deepEqual(status(off), [["Rule", "approved"]]);
  assert.equal(off.skipped, undefined);
  assert.equal(store.learn({ ...batch, entries: [batch.entries[1]] }).skipped, true);
  store.settings({ global_auto_learn: true });
  assert.deepEqual(status(store.learn(batch)), [["Rule", "approved"], ["Idea", "suggested"]]);
  assert.equal(store.learn({ entry: goal("Mine") }).learned.length, 1);
});

test("same-state ties, reserved ids, source list and optional fields", async t => {
  const store = new SystemContextStore();
  const call = await api(t, store);
  store.sync({ entries: [legacy] });
  assert.equal(store.sync({ entries: [{ ...legacy, pinned: true }] }).merged_count, 1);
  assert.equal(store.sync({ entries: [legacy] }).merged_count, 0);
  assert.equal(store.sync({ entries: [{ ...legacy, updated_at: "2026-02-01T00:00:00Z" }] }).merged_count, 1);
  assert.equal(store.list().entries[0].pinned, false);
  for (const id of ["learn", "settings", "sync", "clear", "export", "import", "global", "%67lobal"]) {
    await call("DELETE", "/" + id, undefined, 404);
    await call("POST", "/" + id + "/pin", {}, 404);
  }
  await call("GET", "/import/preview", undefined, 404);
  await call("POST", "/import/commit", { ...company, preview_id: "imp_unknown", items: [{ index: 0 }] }, 404);
  const services = ["core", "vibe", "bots", "vibe-mobile", "bots-mobile", "vibe-app", "bots-app", "pulse",
    "command-center", "pulse-mobile", "pulse-app", "command-center-mobile", "command-center-app",
    "core-desktop", "vibe-desktop", "bots-desktop", "pulse-desktop", "command-center-desktop"];
  const entries = services.map(source_service => goal(source_service, { source_service }));
  assert.deepEqual(store.learn({ entries }).learned.map(row => row.source_service), services);
  for (const input of [{ scope: "other" }, { source_service: "unknown" }, { required: true }, { status: "draft" },
    { clear_epoch: -1 }, { clear_epoch: 0.5 }, { pinned: "true" }, { active: 1 }]) {
    assert.throws(() => store.sync({ entries: [{ ...legacy, ...input }] }), { status: 400 });
    assert.throws(() => store.learn({ entry: { ...legacy, ...input } }), { status: 400 });
  }
  store.settings({ auto_learn: false });
  await call("POST", "/learn", { entry: { ...legacy, source_service: "unknown" } }, 400);
  await call("POST", "/sync", { source_service: "unknown" }, 400);
  await call("GET", "?scope=other", undefined, 400);
  await call("POST", "/clear", { scope: "all", confirm: "CLEAR" }, 400);
});

test("peer tokens are private, scoped to sync and durable, with owner fallback only from trusted facts", async t => {
  const { filePath, globalFilePath } = file(t);
  const store = new SystemContextStore({ filePath, serviceTokens: { core_token: { token: "issued-fixture", owner: true } } });
  const call = await api(t, store);
  const tokens = { core_token: "manual-fixture", bots_token: "bots-fixture", command_center_token: "center-fixture" };
  await call("PUT", "/settings", { auto_learn: true });
  const settings = await call("PUT", "/settings", { peer_tokens: tokens, peers: {
    pulse_url: "https://pulse.test/", command_center_url: "https://command.test", bots_url: "https://bots.test",
  } });
  assert.equal(statSync(globalFilePath).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(filePath, "utf8"), /fixture|peer_tokens/);
  const next = await call("PUT", "/settings", { peer_tokens: { command_center_token: "" }, vibe_url: "https://vibe.test" });
  assert.equal(next.peers.pulse_url, "https://pulse.test");
  assert.equal(next.peers.command_center_url, "https://command.test");
  assert.deepEqual(next.peer_auth, { core: true, vibe: false, bots: true, pulse: false, command_center: false });
  const restored = new SystemContextStore({ filePath });
  assert.deepEqual(restored.list().peer_auth, next.peer_auth);
  for (const output of [settings, next, restored.list(), restored.export(all), restored.export({ format: "markdown" })]) {
    assert.doesNotMatch(JSON.stringify(output), /fixture|peer_tokens/);
  }
  for (const invalid of [{ core_url: "https://user:pass@core.test" }, { core_url: "https://core.test?secret=fake" },
    { peer_tokens: { vibe_token: 1 } }, { peer_tokens: { bots_token: "bad\nvalue" } }]) {
    await call("PUT", "/settings", invalid, 400);
  }
  const bearer = token => ({ Authorization: "Bearer " + token });
  const peer = bearer(tokens.bots_token);
  await call("GET", "", undefined, 403, peer);
  await call("POST", "/learn", { ...company, entry: shared }, 403, peer);
  await call("POST", "/sync", { entries: [legacy] }, 401, bearer("manual-fixture"));
  await call("POST", "/sync", { entries: [] }, 401, bearer("center-fixture"));
  assert.equal((await call("POST", "/sync", { owner: true, entries: [legacy] }, 400, peer)).error.code, "user_required");
  await call("POST", "/sync", { entries: [legacy] }, 200, bearer("issued-fixture"));
  assert.deepEqual(contents(store.list()), [legacy.content]);
  await call("POST", "/sync", { source_service: "core", org_id: "default", global_entries: [shared] }, 403);
  await call("POST", "/sync", { org_id: "other", global_entries: [shared] }, 403, peer);
  await call("POST", "/sync", { global_entries: [shared] }, 403, peer);
  const result = await call("POST", "/sync", { org_id: "default", global_entries: [shared] }, 200, peer);
  assert.equal(result.global_entries[0].updated_by, undefined);
  assert.equal(store.list(company).entries[0].updated_by, "peer:bots");
  assert.deepEqual(result.entries, []);
  assert.ok(!result.user_ref);
});

test("real authenticated peer exchange routes personal snapshots by subject and propagates only the cleared tier", async t => {
  debounce(t, 2000);
  const remote = new SystemContextStore();
  remote.settings({ peer_tokens: { vibe_token: "fixture-peer" } });
  const target = await api(t, remote);
  const local = new SystemContextStore();
  local.settings({ peers: { pulse_url: target.origin }, peer_tokens: { pulse_token: "fixture-peer" } });
  const alice = local.forUser(member);
  const call = await api(t, alice);
  const manage = await api(t, local.forUser(admin));
  local.learn({ entry: goal("owner secret") });
  alice.learn({ entry: goal("Alice", { pinned: true }) });
  local.forUser(admin).learn({ entry: goal("Admin") });
  local.learn({ ...company, entry: goal("Company") });
  const both = await manage("POST", "/sync", all);
  assert.deepEqual(both.peer_status.pulse, { ok: true, unsupported_scopes: [] });
  remote.forUser(member).learn({ entry: goal("From the remote") });
  const reply = await call("POST", "/sync", {});
  assert.equal(reply.merged_count, 1);
  assert.deepEqual(contents(alice.list()), ["Alice", "From the remote"]);
  assert.deepEqual(contents(remote.forUser(member).list()), ["From the remote", "Alice"]);
  assert.deepEqual(contents(remote.forUser(admin).list()), ["Admin"]);
  assert.deepEqual(contents(remote.list()), []);
  assert.deepEqual(contents(remote.list(company)), ["Company"]);
  const stale = remote.forUser(member).list().entries;
  const clear = await call("POST", "/clear", { confirm: "CLEAR" });
  assert.equal(clear.peer_status.pulse.ok, true);
  assert.equal(clear.cleared_count, 2);
  assert.equal(clear.revision, reply.revision + 2);
  assert.deepEqual(contents(remote.forUser(member).list(all)), ["Company"]);
  assert.equal(remote.forUser(member).list().clear_epoch, 1);
  assert.equal(remote.forUser(member).list().cleared_at, clear.cleared_at);
  assert.equal(alice.sync({ entries: stale }).merged_count, 0);
  assert.equal(remote.forUser(member).sync({ entries: stale }).merged_count, 0);
  const [restored] = alice.learn({ entry: goal("Alice"), explicit: true }).learned;
  await call("POST", "/sync", {});
  assert.deepEqual(remote.forUser(member).list().entries, [restored]);
  const removed = await manage("POST", "/clear", { ...company, confirm: "CLEAR" });
  assert.equal(removed.peer_status.pulse.ok, true);
  assert.equal(remote.list().global_clear_epoch, 1);
  assert.deepEqual(contents(remote.forUser(member).list(all)), ["Alice"]);
  assert.deepEqual(contents(remote.forUser(admin).list()), ["Admin"]);
  assert.equal(local.forUser(admin).list().clear_epoch, 0);
});

test("outbound authentication, legacy peers, missing credentials, and partial failures", async t => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const data = JSON.parse(options.body);
    calls.push({ url, data, headers: options.headers, redirect: options.redirect });
    if (url.startsWith("https://bots")) throw new Error("Never echo this");
    return Response.json({ ok: true, entries: data.entries, delta: [] });
  };
  const store = new SystemContextStore({ fetchImpl, serviceTokens: { core_token: { token: "issued-fixture" } } });
  store.settings({ core_url: "https://core.test", bots_url: "https://bots.test",
    command_center_url: "https://center.test", peer_tokens: { core_token: "manual", bots_token: "manual" } });
  store.learn({ ...company, entry: goal("Company") });
  const user = store.forUser(admin);
  user.learn({ entry: goal("Person") });
  const call = await api(t, user);
  const result = await call("POST", "/sync", all);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Authorization, "Bearer issued-fixture");
  assert.equal(calls[1].headers.Authorization, "Bearer manual");
  assert.equal(calls[0].redirect, "error");
  assert.deepEqual(contents(calls[0].data), ["Person"]);
  assert.equal(calls[0].data.global_entries[0].content, "Company");
  assert.equal(calls[0].data.user_ref, admin.sub);
  assert.equal(calls[0].data.org_id, "default");
  assert.deepEqual(result.unsupported_scopes, ["global"]);
  assert.equal(result.peer_status.core.ok, true);
  assert.equal(result.peer_status.command_center.ok, false);
  assert.equal(result.peer_status.bots.ok, false);
  assert.doesNotMatch(JSON.stringify(result), /issued-fixture|manual|Never echo/);
  const clear = await call("POST", "/clear", { confirm: "CLEAR" });
  assert.equal(clear.peer_status.bots.ok, false);
  assert.deepEqual(user.list().entries, []);
  assert.ok(!("global_entries" in calls.at(-1).data));
  assert.equal(calls.at(-1).data.entries[0].active, false);
  const mismatch = await user.syncWithPeers(async () => Response.json({ ok: true, entries: [legacy], user_ref: "elsewhere" }));
  assert.equal(mismatch.peer_status.core.ok, false);
  assert.deepEqual(user.list().entries, []);
});

test("automatic learning cannot reuse cleared content under another active id", async () => {
  const store = new SystemContextStore();
  store.learn({ entry: goal("Do not repeat") });
  await store.clear({ confirm: "CLEAR" });
  const [other] = store.learn({ entry: goal("New goal") }).learned;
  assert.equal(store.learn({ entry: { id: other.id, content: "DO  NOT repeat" } }).learned.length, 0);
  assert.deepEqual(contents(store.list()), ["New goal"]);
});
