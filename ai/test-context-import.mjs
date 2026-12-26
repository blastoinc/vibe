import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { accounts, digest } from "./accounts.mjs";
import { createVibeServer as standalone } from "./idea-generator.mjs";
import { SystemContextStore } from "./system-context.mjs";
import { createVibeServer as hosted } from "./vibe-server.mjs";
import { zip } from "./zip-fixture.test-helper.mjs";

const preview = "/import/preview";
const commit = "/import/commit";
const contents = result => result.entries.map(entry => entry.content);
const selection = ({ preview_id, scope }, items) => ({ preview_id, scope, items });
const upload = (name, data, scope = "user") => {
  const body = new FormData();
  body.set("file", new Blob([data]), name);
  body.set("scope", scope);
  return body;
};

async function serve(t, { local, file, roles = ["owner", "admin", "member"], send } = {}) {
  const database = accounts(null, Date.now);
  for (const role of roles) {
    const email = role + "@example.org";
    database.state.users.push({ role, email, core_sub: role + "-sub", verified: true });
    database.state.sessions.push({ hash: digest(role), email, expires: Date.now() + 3600000 });
  }
  const pending = [];
  const options = { env: {}, database, send, waitUntil: task => pending.push(task) };
  const server = local ? standalone(options) : hosted(file, options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port + "/api/context/system";
  async function call(token, path = "", body, status = 200, method = body ? "POST" : "GET") {
    const headers = token ? { Authorization: "Bearer " + token } : {};
    const form = body instanceof FormData;
    if (body && !form) headers["Content-Type"] = "application/json";
    const response = await fetch(base + path, { method, headers, body: form ? body : JSON.stringify(body) });
    const data = await response.json();
    assert.ok([].concat(status).includes(response.status), method + " " + path + " " + response.status + " " + data.error?.code);
    assert.equal(data.ok, response.status === 200);
    assert.equal(data.api_version, "2026-12-22");
    if (response.status === 403) assert.equal(data.error.code, "forbidden");
    if (response.status === 404) assert.equal(data.error.code, "not_found");
    return data;
  }
  return Object.assign(call, { users: database.state.users, drain: () => Promise.all(pending.splice(0)) });
}

for (const local of [true, false]) {
  test((local ? "standalone" : "hosted") + " previews are private, scoped, editable and single use", async t => {
    const api = await serve(t, { local });
    const input = { source: "chatgpt", text: "My name is Lee\nI prefer green\nI love skiing", user_ref: "owner-sub" };
    await api(null, preview, input, 401);
    const before = await api("member");
    assert.equal(before.multi_user, true);
    assert.ok(before.capabilities.includes("memory_import"));
    const result = await api("member", preview, input);
    assert.equal(result.scope, "user");
    assert.equal(result.format_detected, "chatgpt_memory");
    assert.match(result.preview_id, /^imp_/);
    assert.equal(result.counts.new, 3);
    assert.deepEqual(result.items.map(row => [row.index, row.category, row.selected]), [
      [0, "background", true], [1, "preference", true], [2, "interest", true],
    ]);
    assert.deepEqual(await api("member"), before);
    const request = selection(result, [
      { index: 0, category: "goal", content: "Publish the guide", source_service: "bots" },
      { index: 1, selected: false },
    ]);
    await api("owner", commit, { ...request, user_ref: "member-sub" }, 404);
    await api("member", commit, { ...request, scope: "global" }, 403);
    const imported = await api("member", commit, request);
    assert.equal(imported.imported_count, 1);
    assert.equal(imported.revision, before.revision + 1);
    await api("member", commit, request, 404);
    const after = await api("member");
    assert.deepEqual(contents(after), ["Publish the guide"]);
    assert.equal(after.entries[0].category, "goal");
    assert.equal(after.entries[0].source_service, "vibe");
    assert.equal(after.entries[0].source_ref, "import:chatgpt:" + result.preview_id);
    assert.deepEqual(contents(await api("owner", "?scope=all")), []);
    const other = await api("owner", preview, { text: '["I prefer green",{"category":"goal","content":"Publish the guide"}]' });
    assert.equal(other.counts.new, 2);
    await api("owner", commit, { ...selection(other, [{ index: 0 }]), scope: "global" }, 404);
  });
}

test("standalone solo owner can import a conversation archive, ignoring unrelated files and replies", async t => {
  const api = await serve(t, { local: true, roles: [] });
  assert.equal((await api()).multi_user, false);
  const message = (role, text) => ({ message: { author: { role }, content: { parts: [text] } } });
  const conversations = [{ mapping: {
    a: message("user", "I work as a teacher"), b: message("assistant", "I love tea"),
    c: message("user", "What is a map?"), d: message("user", "Remember that my desk is blue"),
  } }];
  const archive = zip({ "conversations.json": JSON.stringify(conversations), "other.txt": "I love coffee" });
  const result = await api(null, preview, upload("export.zip", archive));
  assert.equal(result.format_detected, "chatgpt_export");
  assert.deepEqual(result.items.map(item => [item.category, item.content]), [
    ["background", "I work as a teacher"], ["preference", "my desk is blue"],
  ]);
  await api(null, commit, selection(result, [{ candidate_id: result.candidates[1].candidate_id }]));
  assert.deepEqual(contents(await api()), ["my desk is blue"]);
  await api(null, preview, { text: "á".repeat(524289) }, 413);
});

test("Claude conversations use the learning phrases, while explicit lists retain uncategorized notes", async t => {
  const api = await serve(t);
  const examples = {
    background: ["My name is Jo", "I work as a writer", "My background is in design"],
    preference: ["I prefer lists", "My preference is coffee"],
    convention: ["Always use tests", "Never use tabs", "We use JS", "Our convention is snake case"],
    goal: ["My goal is fluency", "Our goal is clarity", "I aim to learn"],
    interest: ["I love cycling", "I am interested in boats"],
  };
  const expected = Object.entries(examples).flatMap(([category, lines]) => lines.map(text => [category, text]));
  const chat_messages = expected.map(([, text]) => ({ sender: "human", text }));
  chat_messages.push({ sender: "human", text: "Explain that" }, { sender: "assistant", text: "I love skating" });
  const exported = await api("member", preview, { format: "auto", text: JSON.stringify([{ chat_messages }]) });
  assert.equal(exported.format_detected, "claude");
  assert.deepEqual(exported.items.map(row => [row.category, row.content]), expected);
  for (const [format, category] of [["claude", "preference"], ["chatgpt_memory", "preference"], ["cursor", "convention"]]) {
    const list = await api("member", preview, { format, text: "1. Short replies\n- OK\n- Long paragraphs" });
    assert.deepEqual(list.items.map(item => [item.category, item.content]),
      [[category, "Short replies"], [category, "Long paragraphs"]]);
  }
});

test("the 30 minute deadline is enforced server-side even for an active session", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const api = await serve(t);
  const result = await api("member", preview, { text: "I love hiking" });
  assert.equal(Date.parse(result.expires_at), now + 30 * 60 * 1000);
  now = Date.parse(result.expires_at);
  await api("member", commit, { ...selection(result, [{ index: 0 }]), expires_at: "2099-01-01T00:00:00Z" }, 404);
  assert.deepEqual(contents(await api("member")), []);
});

test("only scrubbed candidates persist and the server rechecks every edit and candidate ID", async t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-import-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "workspace.json");
  const api = await serve(t, { file });
  const text = [
    "Use the test account with Bearer fixture-value",
    "-----BEGIN PRIVATE KEY-----", "fixture-key", "-----END PRIVATE KEY-----",
    "4111 1111 1111 1111", "123-45-6789", "Edit this text", "Edit this too",
  ].join("\n");
  const result = await api("member", preview, { format: "text", text });
  const checkClean = value => assert.doesNotMatch(value, /fixture-|4111 1111|123-45-6789|PRIVATE KEY/);
  checkClean(JSON.stringify(result));
  for (const path of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (path.isFile()) checkClean(readFileSync(join(path.parentPath, path.name), "utf8"));
  }
  assert.equal(result.items[0].status, "secret_removed");
  assert.match(result.items[0].content, /\[REDACTED\]/);
  assert.equal(result.counts.dropped_secret, 3);
  for (const item of result.items.slice(1, 4)) {
    assert.equal(item.status, "dropped_secret");
    assert.equal(item.selected, false);
  }
  const restart = await serve(t, { file });
  const saved = await restart("member", commit, selection(result, [
    { index: 0 }, { index: 1, selected: true, content: "Replace skipped key" },
    { index: 4, content: "Always use test data, password=fixture-edit" },
    { index: 5, content: "sk-fixture-secret" }, { index: 77, content: "Missing candidate" },
    { index: 0, content: "Repeated candidate" }, { index: 5, candidate_id: "c1", content: "Wrong candidate" },
  ]));
  assert.equal(saved.imported_count, 2);
  assert.equal(saved.skipped_count, 5);
  for (const path of ["", "/export", "/export?format=markdown"]) checkClean(JSON.stringify(await restart("member", path)));
  assert.deepEqual(contents(await restart("member")), [result.items[0].content, "Always use test data, [REDACTED]"]);
});

test("Blasto imports preserve category and pin, merge duplicates and explicitly restore cleared entries", async t => {
  const api = await serve(t);
  const entry = { category: "goal", content: "Write a book", pinned: true };
  await api("admin", "/learn", { scope: "global", entry });
  const exported = await api("member", "/export?scope=global");
  await api("member", "/settings", { auto_learn: false }, 200, "PUT");
  const result = await api("member", preview, { text: JSON.stringify(exported) });
  assert.equal(result.format_detected, "blasto");
  assert.equal(result.items[0].status, "new");
  assert.ok(result.items[0].note);
  await api("member", commit, selection(result, [{ index: 0 }]));
  const [row] = (await api("member")).entries;
  assert.equal(row.scope, "user");
  assert.equal(row.category, entry.category);
  assert.equal(row.pinned, true);
  const same = { format: "json", text: JSON.stringify([{ category: "goal", content: "WRITE   a book" }]) };
  const duplicate = await api("member", preview, same);
  assert.equal(duplicate.items[0].status, "duplicate");
  assert.equal(duplicate.items[0].selected, false);
  assert.equal(duplicate.items[0].duplicate_of, row.id);
  const merged = await api("member", commit, selection(duplicate, [{ index: 0 }]));
  assert.equal(merged.merged_count, 1);
  assert.equal((await api("member")).entries.length, 1);
  await api("member", "/clear", { confirm: "CLEAR" });
  const [removed] = (await api("member", "?include_inactive=true")).entries;
  assert.deepEqual(contents(await api("member", "/export")), []);
  assert.deepEqual(contents(await api("member", "/export?include_inactive=true")), [removed.content]);
  const forgotten = await api("member", preview, same);
  assert.equal(forgotten.items[0].status, "forgotten_before");
  assert.equal(forgotten.items[0].selected, false);
  await api("member", commit, selection(forgotten, [{ index: 0 }]));
  const [restored] = (await api("member")).entries;
  assert.equal(restored.id, row.id);
  assert.ok(restored.version > removed.version);
  assert.equal(restored.clear_epoch, 1);
  assert.equal((await api("member")).auto_learn, false);
  assert.deepEqual(contents(await api("member", "?scope=global")), [entry.content]);
});

test("company import rechecks admin rights and flags personal contact details before sharing", async t => {
  const api = await serve(t);
  const rules = "Our goal is consistency\nContact Kim at kim@example.org\nCall Kim on +1 202 555 0175";
  await api("member", preview, upload("team.md", rules, "global"), 403);
  const result = await api("admin", preview, { scope: "global", format: "markdown", text: rules });
  assert.equal(result.items[0].category, "goal");
  assert.doesNotMatch(JSON.stringify(result), /kim@|555 0175/);
  for (const item of result.items.slice(1)) {
    assert.equal(item.status, "secret_removed");
    assert.equal(item.selected, false);
  }
  assert.equal(result.items.length, 3);
  const body = selection(result, [{ index: 0, org_id: "other", updated_by: "owner", status: "suggested" }]);
  await api("member", commit, body, 403);
  await api("owner", commit, body, 404);
  const admin = api.users.find(user => user.role === "admin");
  admin.role = "member";
  await api("admin", commit, body, 403);
  admin.role = "admin";
  await api("admin", commit, body);
  const [rule] = (await api("admin", "?scope=global")).entries;
  assert.equal(rule.org_id, "default");
  assert.equal(rule.status, "approved");
  assert.equal(rule.updated_by, "admin-sub");
  const shared = await api("member", "/export?scope=global");
  assert.deepEqual(contents(shared), ["Our goal is consistency"]);
  assert.equal(shared.entries[0].updated_by, undefined);
  assert.deepEqual(contents(await api("admin")), []);
});

test("commit syncs once for the verified subject or the company, preserving every setting", async t => {
  const sent = [];
  const api = await serve(t, { send: async (url, { headers, body }) => {
    sent.push({ url, auth: headers.Authorization, data: JSON.parse(body) });
    return Response.json({ ok: true, ...JSON.parse(body) });
  } });
  const peers = { core_url: "https://core.test" };
  await api("owner", "/settings", { peers, peer_tokens: { core_token: "paired" } }, 200, "PUT");
  const forged = { user_ref: "other", peers: { core_url: "" }, peer_tokens: { core_token: "changed" }, global_auto_learn: true };
  for (const [role, scope, text] of [["member", "user", "Personal"], ["admin", "global", "Company"]]) {
    const result = await api(role, preview, { scope, text, ...forged });
    const saved = await api(role, commit, { ...selection(result, [{ index: 0 }]), ...forged });
    assert.equal(saved.peers.core.ok, true);
  }
  const other = await api("member", preview, { text: "Sync later" });
  await api("member", commit, { ...selection(other, [{ index: 0 }]), sync: false });
  await api.drain();
  assert.equal(sent.length, 2);
  for (const row of sent) {
    assert.equal(row.url, peers.core_url + "/api/context/system/sync");
    assert.equal(row.auth, "Bearer paired");
    assert.doesNotMatch(JSON.stringify(row.data), /changed|paired|updated_by/);
  }
  const [{ data: personal }, { data: company }] = sent;
  assert.equal(personal.user_ref, "member-sub");
  assert.deepEqual(contents(personal), ["Personal"]);
  assert.equal(personal.global_entries, undefined);
  assert.equal(company.org_id, "default");
  assert.deepEqual(company.global_entries.map(row => row.content), ["Company"]);
  assert.equal(company.entries, undefined);
  assert.equal((await api("owner")).global_auto_learn, false);
});

test("unsupported and ambiguous inputs are refused, and previews cannot be spent twice", async t => {
  const api = await serve(t);
  const mixed = upload("memory.md", "One rule");
  mixed.set("text", "Second rule");
  for (const body of [{}, { text: "test", scope: "all" }, { text: "test", source: "unknown" },
    upload("memory.exe", "test"), upload("broken.json", "{"), mixed]) {
    assert.equal((await api("member", preview, body, 400)).error.code, "invalid_request");
  }
  const first = await api("member", preview, { text: "I prefer tabs\nI prefer tabs" });
  const second = await api("member", preview, { text: "Keep a journal" });
  assert.deepEqual(first.items.map(item => item.status), ["new", "duplicate"]);
  const request = selection(first, [{ index: 0 }, { candidate_id: "c1" }, { index: 1, candidate_id: "c3" }]);
  const spend = () => api("member", commit, request, [200, 404]);
  const results = await Promise.all([spend(), spend()]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.find(result => result.ok).skipped_count, 2);
  assert.equal((await api("member")).revision, 1);
  await api("member", commit, selection(second, [{ index: 0 }]));
  assert.deepEqual(contents(await api("member")), ["I prefer tabs", "Keep a journal"]);
});

test("an import never reveals a credential in a duplicate id or in a remember-that sentence", async t => {
  const api = await serve(t);
  await api("member", "/learn", { entry: { id: "sk-private-fixture", category: "goal", content: "Our goal is clear prose" } });
  const text = JSON.stringify([{ messages: [{ role: "user", content: "Our goal is clear prose" },
    { role: "user", content: "Please remember that sk-private-fixture" }] }]);
  const result = await api("member", preview, { text, format: "chatgpt_export" });
  assert.doesNotMatch(JSON.stringify(result), /private-fixture/);
  assert.equal(result.items[0].duplicate_of, "[REDACTED]");
  assert.equal(result.items[1].status, "dropped_secret");
  const saved = await api("member", commit, selection(result, [{ index: 1, selected: true, content: "Hidden" }]));
  assert.equal(saved.skipped_count, 1);
  assert.equal(saved.imported_count, 0);
});

test("edited company contacts are removed and forgotten exports stay opt-in and scoped", async t => {
  const api = await serve(t);
  const result = await api("owner", preview, { scope: "global", text: "Use our help desk" });
  await api("owner", commit, selection(result, [
    { index: 0, content: "Use help@example.org or +1 202 555 0174" },
  ]));
  const text = "Use [REDACTED] or [REDACTED]";
  assert.deepEqual(contents(await api("member", "?scope=global")), [text]);
  await api("owner", "/clear", { confirm: "CLEAR", scope: "global" });
  assert.deepEqual(contents(await api("member", "/export?scope=global")), []);
  assert.deepEqual(contents(await api("member", "/export?scope=global&include_inactive=true")), [text]);
  assert.deepEqual(contents(await api("member", "/export?include_inactive=true")), []);
  assert.equal((await api("owner", "/export?scope=all&include_forgotten=true&format=markdown")).markdown,
    "- [global, convention] " + text);
});

test("a preview stays spent when its removal is not saved after the memory was", async t => {
  const saved = new Map();
  let failing = "";
  // A database that saves each document on flush. The named document is refused.
  const openDocument = name => {
    let next;
    return { get text() { return saved.get(name); }, onRestore() {}, async ready() {},
      write(text) { next = text; },
      async flush() {
        if (next === undefined) return;
        if (failing && name.startsWith(failing)) throw new Error("Stopped");
        saved.set(name, next);
        next = undefined;
      } };
  };
  const start = async () => {
    const store = new SystemContextStore({ openDocument, actor: { sub: "lee", role: "member" } });
    await Promise.all([store.global.ready(), store.personal().ready()]);
    return store;
  };
  const first = await start();
  const { preview_id } = await first.importPreview({ text: "I prefer green\nI love skiing" });
  const request = { preview_id, items: [0], sync: false };

  // The memory write fails. Nothing was imported, so the same preview still works after a restart.
  failing = "system-context:";
  await assert.rejects(first.importCommit(request), /Stopped/);
  failing = "memory-import";
  const second = await start();
  assert.equal((await second.importCommit(request)).imported_count, 1);
  const [name] = [...saved.keys()].filter(key => key.startsWith("memory-import"));
  assert.ok(JSON.parse(saved.get(name))[preview_id], "the removal was not saved");

  const third = await start();
  const [row] = third.list().entries;
  await third.update(row.id, {}, true);
  await assert.rejects(third.importCommit({ ...request, items: [0, 1] }), { code: "not_found" });
  assert.deepEqual(third.list().entries, []);
  assert.doesNotMatch(JSON.stringify(third.list({ include_inactive: true })), /"imports"/);

  // Markers leave with the next import after their preview has expired.
  third.personal().state.imports.old = Date.now() - 1;
  failing = "";
  const later = await third.importPreview({ text: "Keep a journal" });
  await third.importCommit({ ...request, preview_id: later.preview_id });
  assert.deepEqual(Object.keys(third.personal().state.imports).sort(), [preview_id, later.preview_id].sort());
});

test("a large import, sync and clear share a few runs of the rules", async t => {
  const store = new SystemContextStore();
  const run = t.mock.method(WebAssembly, "Instance", WebAssembly.Instance);
  const count = async work => {
    const before = run.mock.callCount();
    const result = await work();
    assert.ok(run.mock.callCount() - before < 60, "runs: " + (run.mock.callCount() - before));
    return result;
  };
  const text = Array.from({ length: 2000 }, (_, i) => "I prefer option " + i).join("\n");
  const result = await count(() => store.importPreview({ text }));
  assert.equal(result.counts.new, 2000);
  assert.equal(result.items[1999].category, "preference");
  // Two edits of different items to the same text become one memory. Repeated selections count once.
  const items = [...result.items.map(item => item.index), 0, 1, { index: 5000 }];
  items[7] = { index: 7, content: "i PREFER  option 8" };
  const saved = await count(() => store.importCommit({ preview_id: result.preview_id, items }));
  assert.deepEqual([saved.imported_count, saved.merged_count, saved.skipped_count], [1999, 1, 3]);
  const { entries } = store.list();
  assert.equal(entries.length, 1999);
  assert.equal(new Set(entries.map(row => row.id)).size, 1999);
  const peer = new SystemContextStore();
  assert.equal((await count(() => peer.sync({ entries }, { remote: true }))).merged_count, 1999);
  assert.equal((await count(() => peer.sync({ entries }, { remote: true }))).merged_count, 0);
  assert.equal((await count(() => store.clear({ confirm: "CLEAR" }))).cleared_count, 1999);
  assert.deepEqual(store.list().entries, []);
});
