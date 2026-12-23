import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { accounts, digest } from "./accounts.mjs";
import { createCoding } from "./coding.mjs";

const memory = text => ({ text, onRestore() {}, async ready() {}, async flush() {}, write(value) { this.text = value; } });

function setup() {
  const database = accounts(null, Date.now);
  for (const [email, role] of [["owner@example.org", "owner"], ["member@example.org", "member"], ["bot@example.org", "member"]]) {
    database.state.users.push({ email, role, verified: true });
    database.state.sessions.push({ email, hash: digest(email), expires: Date.now() + 60000 });
  }
  const env = { CORE_URL: "https://core.example.org", CORE_API_TOKEN: "service",
    VIBE_CORE_USER_TOKENS: JSON.stringify({ "owner@example.org": "personal", "bot@example.org": "robot" }),
    VIBE_CORE_BOTS: JSON.stringify({ "bot@example.org": "bot-1" }) };
  const core = {
    down: false, calls: [], projects: [{ id: "default", name: "Default", repos: [] }],
    jobs: [{ id: "a", task_id: "a", status: "review", prompt: "A", review: { version: 1, folder: "", labels: [] } }],
  };
  async function send(url, init) {
    if (core.down) throw new Error("offline");
    if (core.suspended) return Response.json({ code: "LICENSE_SUSPENDED", renewUrl: "https://blasto.dev/renew" }, { status: 402 });
    const path = url.pathname.slice("/api/".length);
    core.calls.push({ path, method: init.method, body: init.body && JSON.parse(init.body), token: init.headers.Authorization });
    if (path === "projects") return Response.json({ projects: core.projects, active_project: "default", providers: {} });
    if (path === "state") return Response.json({ jobs: core.jobs, counts: {}, nodes: [], paused: false });
    if (path === "v1/schedules") return Response.json({ schedules: [{ id: "s", name: "Nightly" }] });
    if (path.startsWith("jobs/") && init.method === "GET") return Response.json({ ...core.jobs[0], patch: "+line" });
    if (init.method === "POST") return Response.json({ ok: true });
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  const documents = { document: memory(), details: memory() };
  const { handle } = createCoding({ env, database, send, coding: documents });
  const api = (path, { method = "GET", body, as = "owner@example.org", headers } = {}) => handle(
    new Request("https://vibe.example.org/api/coding/" + path, { method, body: body && JSON.stringify(body),
      headers: { host: "vibe.example.org", "content-type": "application/json", ...(as && { authorization: "Bearer " + as }), ...headers } }));
  const code = async (...args) => (await (await api(...args)).json()).code;
  return { api, code, core, documents, env };
}
const migrate = async api => (await api("migrate", { method: "POST", body: {} })).json();

test("forwards only listed Core routes with the account's own token", async () => {
  const { api, code, core } = setup();
  assert.equal((await api("projects", { as: null })).status, 401);
  assert.equal(await code("projects", { as: "member@example.org" }), "core_token_missing");
  for (const path of ["config", "secrets", "jobs/a/../../config", "jobs/%2e%2e", "trust/leases"]) {
    assert.equal(await code(path), "not_found", path);
  }
  assert.equal(await code("projects?token=1"), "invalid_request");
  assert.equal(core.calls.length, 0);
  assert.equal((await api("projects")).status, 200);
  assert.equal(core.calls[0].token, "Bearer personal");
  assert.ok(core.calls.every(call => call.token !== "Bearer service"));
});

test("guards writes", async () => {
  const { api, code, core } = setup();
  const stop = { method: "POST", body: {} };
  assert.equal(await code("jobs/a/stop", { ...stop, headers: { origin: "https://other.example.org" } }), "cross_site");
  assert.equal(await code("jobs/a/stop", { ...stop, headers: { "sec-fetch-site": "cross-site" } }), "cross_site");
  assert.equal(await code("jobs/a/stop", { ...stop, as: "bot@example.org" }), "bot_account");
  assert.equal(await code("tasks/submit", { method: "POST", body: { spec: "x", owner_user_id: "other" } }), "invalid_request");
  assert.equal(await code("tasks/submit", { method: "POST", body: { tasks: [{ prompt: "x", bot_id: "b" }] } }), "invalid_request");
  assert.equal(await code("trust/kill-switch/pause", { method: "POST", body: { scope: "org" } }), "invalid_request");
  assert.equal(await code("migrate", { ...stop, as: "member@example.org" }), "owner_only");
  assert.ok(core.calls.every(call => call.method === "GET"));
  assert.equal((await api("jobs/a/stop", { ...stop, headers: { origin: "https://vibe.example.org" } })).status, 200);
  assert.ok(core.calls.some(call => call.path === "jobs/a/stop"));
});

test("migration can run again, keeps edits and never deletes", async () => {
  const { api, core, documents } = setup();
  const read = () => JSON.parse(documents.document.text).accounts["owner@example.org"];
  const first = await migrate(api);
  // Two accounts, each with one project, job and schedule.
  assert.deepEqual([first.accounts, first.imported, first.updated, first.errors], [2, 6, 0, []]);
  assert.ok(read().migration.completed_at);
  const again = await migrate(api);
  assert.deepEqual([again.imported, again.updated, again.skipped], [0, 0, 6]);
  assert.equal(read().ledger["jobs/default/a"].source, "core");

  core.jobs = [{ ...core.jobs[0], status: "completed" }];
  assert.equal((await migrate(api)).updated, 2);
  core.jobs = [];
  assert.equal((await migrate(api)).missing, 2);
  assert.equal(read().records["jobs/default/a"].status, "completed");
  assert.ok(read().ledger["jobs/default/a"].missing_since);

  const { records } = read();
  core.down = true;
  assert.ok((await migrate(api)).errors.length);
  assert.deepEqual(read().records, records);
});

test("the saved copy stays readable while Core is down", async () => {
  const { api, code, core, documents } = setup();
  await migrate(api);
  for (let attempt = 0; attempt < 50 && !documents.details.text?.includes("+line"); attempt++) await tick();
  core.down = true;
  assert.equal(await code("state"), "core_unavailable");
  assert.equal(await code("jobs/a/stop", { method: "POST", body: {} }), "unconfirmed");
  const copy = await (await api("copy")).json();
  assert.deepEqual([copy.online, copy.jobs.length, copy.schedules.length], [false, 1, 1]);
  assert.equal((await (await api("copy?job=a")).json()).job.patch, "+line");
  assert.equal(await code("copy?project=other&job=a"), "not_found");
});

test("a suspended Core license is reported as 402 with its renewal link", async () => {
  const { api, core } = setup();
  core.suspended = true;
  for (const [path, options] of [["projects"], ["copy"], ["jobs/a/stop", { method: "POST", body: {} }]]) {
    const response = await api(path, options);
    const { code, renewUrl } = await response.json();
    assert.deepEqual([response.status, code, renewUrl], [402, "LICENSE_SUSPENDED", "https://blasto.dev/renew"], path);
  }
});
