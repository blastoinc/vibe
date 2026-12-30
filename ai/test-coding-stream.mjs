// The coding server's one-request start, live job stream, submission cache and single session check.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick, setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { catalog } from "../blasto/facts.mjs";
import { accounts, digest, sessionUser } from "./accounts.mjs";
import { createCoding, serveCoding } from "./coding.mjs";
import { memoryCoding } from "./coding-rows.test-helper.mjs";
import { passHeader, sessionPasses } from "./session-pass.mjs";

const { stream: live, scan: scanLife } = catalog("codingPolicy");
const owner = "owner@example.org";

// A clock that only the test moves. Each wait of the stream ends when the test allows it.
function clock() {
  const time = { now: 1_800_000_000_000, waits: [] };
  time.wait = delay => new Promise(resolve => time.waits.push(() => { time.now += delay; time.last = delay; resolve(); }));
  time.pass = async (turns = 1) => {
    while (turns--) {
      for (let attempt = 0; !time.waits.length && attempt < 200; attempt++) await tick();
      time.waits.shift()?.();
      await tick();
    }
  };
  return time;
}

async function setup({ passes, sso } = {}) {
  const time = clock(), database = accounts(null, () => time.now);
  for (const [email, role] of [[owner, "owner"], ["member@example.org", "member"]]) {
    database.state.users.push({ email, role, verified: true });
    database.state.sessions.push({ email, hash: digest(email), expires: time.now + 3600000, ...(sso && { core_sid: "s-" + role, checked_at: time.now }) });
  }
  const env = { CORE_URL: "https://core.example.org",
    VIBE_CORE_USER_TOKENS: JSON.stringify({ [owner]: "personal", "member@example.org": "second" }),
    ...(sso && { CORE_SSO_URL: "https://core.example.org", CORE_SSO_CLIENT_SECRET: "test-secret" }) };
  const core = { calls: [], github: [], failing: new Map(), projects: [{ id: "default", name: "Default", repos: ["team/sample"] }],
    jobs: [{ id: "t", task_id: "t", status: "review", prompt: "Old", review: { version: 1, folder: "", labels: [], trashed: true } },
      { id: "a", task_id: "a", status: "running", prompt: "Build", events: [] }] };
  async function send(url, init) {
    if (String(url).endsWith("/introspect")) {
      core.checks = (core.checks ?? 0) + 1;
      if (core.down) return Response.error();
      return Response.json(core.ended ? { active: false } : { active: true, sid: "s-owner", sub: "owner", email: owner, username: "owner",
        core_role: "owner", app_role: "admin", permissions: ["vibe:read", "vibe:chat", "vibe:code", "vibe:admin"] });
    }
    if (url.hostname === "api.github.com") {
      core.github.push(url.pathname);
      if (core.githubDown) return Response.error();
      return Response.json({ tree: [{ type: "blob", path: "blasto/main.blasto" }], truncated: false });
    }
    const path = url.pathname.slice("/api/".length);
    core.calls.push({ path, method: init.method, token: init.headers.Authorization, session: init.headers["X-Blasto-Session"], query: Object.fromEntries(url.searchParams) });
    await core.gate?.(path);
    if (core.failing.has(path)) {
      const [status, body] = core.failing.get(path);
      return Response.json(body, { status });
    }
    if (path === "projects") return Response.json({ projects: core.projects, active_project: "default", providers: {} });
    if (path === "ai/models") return Response.json({ auto_model_selection: true });
    if (path === "state") return Response.json({ jobs: core.jobs, counts: {}, nodes: [], paused: false });
    const job = init.method === "GET" && core.jobs.find(row => path === "jobs/" + row.id);
    if (job && !core.revision) return Response.json(job);
    if (job) return core.held(job, url.searchParams);
    if (init.method !== "GET") return Response.json({ ok: true, task_ids: ["new"] });
    return Response.json({ error: "missing" }, { status: 404 });
  }
  // A newer Core names the revision of a job and holds a read that already has it. The test ends each hold.
  const revision = job => digest(JSON.stringify({ ...job, lease_expires_at: 0 }));
  core.holds = [];
  core.held = async (job, query) => {
    const wait = Number(query.get("wait"));
    if (!core.full && wait && query.get("after") === revision(job)) {
      await new Promise(resolve => core.holds.push({ wait, change: after => { time.now += after ?? 0; resolve(); },
        expire: () => { time.now += wait * 1000; resolve(); } }));
    }
    const current = core.jobs.find(row => row.id === job.id);
    return Response.json({ ...current, revision: revision(current) });
  };
  core.hold = async () => {
    for (let attempt = 0; !core.holds.length && attempt < 400; attempt++) {
      // The short rest after a change.
      if (time.waits.length) time.waits.shift()();
      await tick();
    }
    return core.holds.shift();
  };
  const coding = memoryCoding();
  const { handle } = createCoding({ env, database, send, now: () => time.now, wait: time.wait, passes, coding });
  const api = (path, { method = "GET", body, as = owner, headers, signal } = {}) => handle(new Request("https://vibe.example.org/api/coding/" + path,
    { method, signal, body: body && JSON.stringify(body), headers: { host: "vibe.example.org", "content-type": "application/json",
      ...(as && { authorization: "Bearer " + as }), ...headers } }));
  const count = path => core.calls.filter(call => call.path === path).length;
  // The first request of a server also starts its background copy. Let that end before anything is counted.
  await api("migrate", { method: "POST", body: {} });
  for (let quiet = 0, seen; quiet < 30; quiet = seen === core.calls.length ? quiet + 1 : 0) {
    seen = core.calls.length;
    await tick();
  }
  core.calls.length = 0;
  return { api, core, count, database, time, env, send, handle, coding };
}

// Reads whole events and comments from an open stream.
function follow(response) {
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let text = "", ended = false;
  const next = async () => {
    while (!text.includes("\n\n")) {
      const { done, value } = await reader.read();
      if (done) { ended = true; return; }
      text += decoder.decode(value, { stream: true });
    }
    const block = text.slice(0, text.indexOf("\n\n"));
    text = text.slice(block.length + 2);
    const fields = Object.fromEntries(block.split("\n").map(line => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]));
    return fields.data ? { event: fields.event, data: JSON.parse(fields.data) } : fields;
  };
  return { next, cancel: () => reader.cancel(), get ended() { return ended; } };
}
async function opened(context, options) {
  const response = await context.api("jobs/a/stream?project=default", options);
  assert.equal(response.status, 200);
  const stream = follow(response);
  assert.deepEqual(await stream.next(), { retry: String(live.retry) });
  return { response, ...stream, next: stream.next };
}

test("one request starts the page, and every part equals its own endpoint", async () => {
  const context = await setup(), { api, count } = context;
  const first = await (await api("bootstrap?project=default")).json();
  assert.deepEqual([first.ok, first.project], [true, "default"]);
  assert.equal(first.job.task_id, "a", "the session that is not in the trash");
  assert.equal(count("projects"), 1);
  assert.equal(count("state"), 1);
  for (const [part, path] of Object.entries({ projects: "projects?project=default", state: "state?project=default", job: "jobs/a?project=default" })) assert.deepEqual(first[part], await (await api(path)).json(), part);
  assert.equal((await (await api("bootstrap?project=default&job=t")).json()).job.task_id, "t");
});

test("the start brings the session that the page opens first", async () => {
  const { api, core } = await setup();
  const row = (id, updated_at, extra) => ({ id, task_id: id, status: "review", prompt: id, created_at: "2026-12-01T00:00:00Z", updated_at, ...extra });
  core.jobs = [row("old", "2026-12-02T00:00:00Z"), row("new", "2026-12-05T00:00:00Z"), row("middle", "2026-12-03T00:00:00Z"),
    row("trash", "2026-12-09T00:00:00Z", { review: { version: 1, folder: "", labels: [], trashed: true } })];
  assert.equal((await (await api("bootstrap")).json()).job.task_id, "new");
  // Equal dates open the one that Core lists last, also across batches.
  core.jobs = Array.from({ length: 1100 }, (_, index) => row("s" + index, "2026-12-05T00:00:00Z"));
  assert.equal((await (await api("bootstrap")).json()).job.task_id, "s1099");
});

test("the start reads its parts side by side", async () => {
  const { api, core } = await setup();
  let release;
  core.gate = path => path === "projects" ? new Promise(resolve => { release = resolve; }) : undefined;
  const pending = api("bootstrap");
  for (let turn = 0; turn < 50; turn++) await tick();
  assert.ok(core.calls.some(call => call.path === "jobs/a"), "the session does not wait for the projects");
  release();
  assert.equal((await pending).status, 200);
});

test("a failed part is null, and a missing project list, sign-in or license refuses the start", async () => {
  const { api, core } = await setup();
  core.failing.set("jobs/a", [403, { ok: false, code: "forbidden", error: "private reason" }]);
  let answer = await (await api("bootstrap")).json();
  assert.deepEqual([answer.job, answer.state.jobs.length], [null, 2]);
  core.failing.set("state", [500, {}]);
  answer = await (await api("bootstrap")).json();
  assert.deepEqual([answer.job, answer.state, answer.projects.projects.length], [null, null, 1]);
  core.failing.set("projects", [500, {}]);
  assert.equal((await api("bootstrap")).ok, false);
  core.failing.clear();
  core.failing.set("state", [402, { code: "LICENSE_SUSPENDED", renewUrl: "https://blasto.dev/renew" }]);
  const suspended = await api("bootstrap");
  assert.deepEqual([suspended.status, (await suspended.json()).code], [402, "LICENSE_SUSPENDED"]);
  assert.equal((await api("bootstrap", { as: null })).status, 401);
  assert.equal((await api("bootstrap?token=1")).status, 400);
  assert.notEqual((await api("bootstrap", { method: "POST", body: {} })).status, 200);
});

const read = async pending => (await pending).json();
const done = (id, more) => ({ id, task_id: id, status: "completed", prompt: "Build " + id, updated_at: "2026-12-05T00:00:00Z", events: [], patch: "+line",
  report: "Done with " + id, review: { version: 1, folder: "", labels: [] }, ...more });
// Vibe saves the details of a finished session on its own.
async function untilSaved({ api }) {
  for (let attempt = 0; attempt < 200; attempt++) if (!(await read(api("status"))).migration.pending_details) return;
  assert.fail("the details were not saved");
}
// Holds the reads of one path until the test lets them go.
function hold(core, ...paths) {
  const waiting = [];
  core.gate = path => paths.includes(path) ? new Promise(resolve => waiting.push(resolve)) : undefined;
  return () => { core.gate = undefined; waiting.forEach(resolve => resolve()); };
}
const turns = async () => { for (let turn = 0; turn < 60; turn++) await tick(); };

test("the saved copy for the start needs no further read and does not wait for the list of sessions", async () => {
  const context = await setup(), { api, core, count } = context, paths = ["bootstrap?project=default", "copy?opening=1&project=default"];
  core.jobs = [done("old", { updated_at: "2026-12-01T00:00:00Z", prompt: "  " + "Long ".repeat(40) }), done("a", { prompt: "Build ".repeat(40) })];
  await api("state");
  await untilSaved(context);
  for (const order of [paths, [...paths].reverse()]) {
    core.calls.length = 0;
    const release = hold(core, "state"), pending = Object.fromEntries(order.map(path => [path, read(api(path))]));
    const copy = await pending[paths[1]];
    release();
    const first = await pending[paths[0]];
    assert.deepEqual([core.calls[0].path, count("projects"), count("state"), count("jobs/a"), core.calls.length], ["projects", 1, 1, 1, 3]);
    assert.deepEqual([copy.online, copy.detail_saved, copy.job], [true, true, first.job]);
    assert.deepEqual(copy.projects, first.projects.projects);
    // The list is the saved one. Only the prompts are as short as the name of a session.
    const byId = jobs => jobs.toSorted((x, y) => x.id < y.id ? -1 : 1);
    assert.deepEqual(byId(copy.jobs), byId(first.state.jobs).map(({ events, patch, report, ...job }) => ({ ...job, prompt: job.prompt.trim().slice(0, 80) })));
    assert.ok(copy.jobs.every(job => job.prompt.length === 80) && copy.job.prompt.length > 80);
  }
  // Without opening the answer is the one that earlier clients know.
  const plain = await read(api("copy"));
  assert.deepEqual([Object.hasOwn(plain, "job"), Object.hasOwn(plain, "detail_saved"), plain.jobs.find(job => job.id === "a").prompt.length], [false, false, 240]);
  core.jobs = [];
  await api("state");
  const empty = await read(api("copy?opening=1"));
  assert.deepEqual([empty.jobs, Object.hasOwn(empty, "job")], [[], false]);
});

test("a refused list of projects refuses the start and the saved copy", async () => {
  const context = await setup(), { api, core, count, coding } = context, both = () => Promise.all(["bootstrap", "copy?opening=1&project=default"].map(path => api(path)));
  core.jobs = [done("a")];
  await api("state");
  await untilSaved(context);
  // A database that cannot be read must not look like a Core that cannot be reached.
  for (const ready of [coding.details.ready, () => Promise.reject(Object.assign(Error("Storage"), { code: "DATABASE_UNAVAILABLE" }))]) {
    coding.details.ready = ready;
    for (const [status, body, code] of [[401, {}, "core_token_rejected"], [403, {}, "forbidden"], [402, { code: "LICENSE_SUSPENDED" }, "LICENSE_SUSPENDED"]]) {
      core.failing.set("projects", [status, body]);
      core.calls.length = 0;
      for (const response of await both()) {
        const answer = await response.json();
        assert.deepEqual([response.ok, answer.code, answer.jobs, answer.job, answer.projects], [false, code, undefined, undefined, undefined]);
      }
      assert.equal(count("projects"), 1);
    }
  }
  core.failing.clear();
  assert.equal((await api("copy?opening=1", { as: null })).status, 401);
  assert.equal((await read(api("copy?opening=1", { as: "nobody@example.org" }))).jobs, undefined);
});

test("the saved copy shows only what Core lists for this account", async () => {
  const context = await setup(), { api, core } = context, release = hold(core, "projects");
  core.jobs = [done("a")];
  const pending = [api("bootstrap"), api("copy?opening=1", { as: "member@example.org" }), api("copy?opening=1&project=other"), api("copy?opening=1")].map(read);
  await turns();
  const asked = core.calls.filter(call => call.path === "projects").map(call => call.token + " " + call.query.project);
  assert.deepEqual(asked.sort(), ["Bearer personal default", "Bearer personal other", "Bearer second default"]);
  release();
  const [, , other] = await Promise.all(pending);
  assert.deepEqual([other.jobs, other.job], [[], undefined]);
  // A project that Core no longer lists.
  await untilSaved(context);
  core.projects = [];
  const gone = await read(api("copy?opening=1"));
  assert.deepEqual([gone.online, gone.projects, gone.jobs, gone.job], [true, [], [], undefined]);
});

test("a read that began before a change is not shared after it", async () => {
  const { api, core } = await setup(), release = hold(core, "projects"), list = () => api("projects?project=default"), first = list();
  await turns();
  assert.equal((await api("projects/default", { method: "PUT", body: { name: "Shop" } })).ok, true);
  const second = list();
  await turns();
  // The change itself also reads the list, for the saved copy.
  assert.equal(core.calls.filter(call => call.path === "projects" && call.query.project).length, 2);
  release();
  assert.deepEqual((await Promise.all([first, second])).map(response => response.status), [200, 200]);
});

test("saved details of an earlier state are not shown with a later one", async () => {
  const context = await setup(), { api, core } = context;
  core.jobs = [done("a")];
  await api("state");
  await untilSaved(context);
  core.jobs = [{ ...core.jobs[0], status: "running", report: "", events: [{ type: "message", summary: "Again" }] }];
  await api("state");
  const copy = await read(api("copy?opening=1"));
  assert.deepEqual([copy.detail_saved, copy.job.status, copy.job.report, copy.job.patch], [false, "running", undefined, undefined]);
});

test("without Core the copy for the start says so, like every saved copy", async () => {
  const context = await setup(), { api, core } = context;
  core.jobs = [done("a")];
  await api("state");
  await untilSaved(context);
  for (const path of ["projects", "state", "jobs/a"]) core.failing.set(path, [503, {}]);
  const [plain, copy] = await Promise.all(["copy", "copy?opening=1"].map(path => read(api(path))));
  assert.deepEqual([plain.online, copy.online, copy.job.report], [false, false, "Done with a"]);
  assert.equal((await read(api("bootstrap"))).code, "core_unavailable");
});

test("the start and the saved copy share one sign-in check with Core", async () => {
  const { api, core, time } = await setup({ sso: true });
  time.now += 16000;
  core.checks = 0;
  assert.deepEqual((await Promise.all(["bootstrap", "copy?opening=1"].map(path => api(path)))).map(response => response.status), [200, 200]);
  assert.equal(core.checks, 1);
  time.now += 16000;
  core.ended = true;
  assert.deepEqual((await Promise.all(["bootstrap", "copy?opening=1"].map(path => api(path)))).map(response => response.status), [401, 401]);
});

test("without a personal token Coding asks Core as the person who signed in through it", async () => {
  const { api, core, env, database, time } = await setup({ sso: true });
  const member = { as: "member@example.org" }, basic = "Basic " + Buffer.from("vibe:test-secret").toString("base64");
  const sent = () => core.calls.splice(0).map(({ token, session }) => [token, session]);
  const refused = async options => {
    const response = await api("projects", options), { code } = await response.json();
    return [response.status, code];
  };
  await api("projects");
  assert.deepEqual(sent(), [["Bearer personal", undefined]], "a personal token still wins");

  env.VIBE_CORE_USER_TOKENS = JSON.stringify({ [owner]: " " });
  for (const path of ["projects", "state?project=default", "jobs/a?project=default"]) {
    const response = await api(path);
    assert.equal(response.status, 200, path);
    assert.doesNotMatch(await response.text() + JSON.stringify([...response.headers]), /s-owner|test-secret/);
  }
  assert.equal((await api("jobs/a/stop", { ...member, method: "POST", body: {} })).status, 200);
  const calls = sent();
  assert.ok(calls.every(([token]) => token === basic));
  assert.deepEqual([...new Set(calls.map(([, session]) => session))], ["s-owner", "s-member"]);
  assert.equal((await (await api("status", member)).json()).can_write, true);
  // An owner without a token can still copy their own account again.
  assert.deepEqual((({ accounts, errors }) => [accounts, errors])(await (await api("migrate", { method: "POST", body: {} })).json()), [1, []]);

  // The sign-in names its own Core, also through the binding and without CORE_URL.
  delete env.CORE_URL;
  let bound = 0;
  env.CORE = { fetch: async request => { bound++; return Response.json({ projects: core.projects, seen: request.headers.get("X-Blasto-Session") }); } };
  assert.equal((await api("projects")).status, 200);
  assert.equal(bound, 1);
  delete env.CORE;
  assert.equal((await api("projects")).status, 200);

  // Core may end the session or be too old for this. The person then signs in again and stays signed in to Vibe.
  core.failing.set("projects", [401, { ok: false, api_version: "v1", code: "unauthorized" }]);
  assert.deepEqual(await refused(member), [403, "core_sign_in_rejected"]);
  core.failing.clear();
  core.calls.length = 0;
  env.CORE_URL = "https://core.example.org";
  for (const row of database.state.sessions) delete row.core_sid;
  time.now += 1;
  env.CORE_SSO_CLIENT_SECRET = "";
  assert.deepEqual((await refused(member))[0], 401, "a session without Core is over");
  assert.equal(core.calls.length, 0);
});

test("an owner without a personal token gets their own copy also while another one runs", async () => {
  const { api, core, env } = await setup({ sso: true });
  const copy = () => api("migrate", { method: "POST", body: {} }).then(response => response.json());
  let release, reached;
  const held = new Promise(resolve => { release = resolve; }), waiting = new Promise(resolve => { reached = resolve; });
  core.gate = path => path === "projects" && (reached(), held);
  const running = copy();
  await waiting;
  env.VIBE_CORE_USER_TOKENS = JSON.stringify({ "member@example.org": "second" });
  const own = copy();
  await tick();
  core.calls.length = 0;
  release();
  await running;
  assert.deepEqual((({ accounts, errors }) => [accounts, errors])(await own), [2, []]);
  assert.ok(core.calls.some(call => call.path === "state" && call.session === "s-owner"));
});

test("a stream sends each change once, comments while quiet and an end after the job settles", async () => {
  const context = await setup(), { core, time, count } = context;
  const { response, next, ...stream } = await opened(context);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const first = await next();
  assert.equal(first.event, "job");
  assert.deepEqual(first.data, await (await context.api("jobs/a?project=default")).json());

  const reads = count("jobs/a");
  await time.pass(live.heartbeat / live.every);
  assert.deepEqual(await next(), { "": "waiting" }, "only a comment while nothing changes");
  assert.ok(count("jobs/a") > reads);
  core.jobs[1] = { ...core.jobs[1], events: [{ type: "message", summary: "I'll start." }] };
  await time.pass();
  assert.equal((await next()).data.events.length, 1);
  core.jobs[1] = { ...core.jobs[1], status: "review", report: "Done" };
  await time.pass();
  assert.equal((await next()).data.status, "review");
  assert.deepEqual(await next(), { event: "end", data: { reason: "settled" } });
  assert.equal(await next(), undefined);
  assert.equal(time.waits.length, 0, "nothing keeps reading Core");
});

test("a slow Core still gets a pause of a second after each answer", async () => {
  for (const newer of [false, true]) {
    const context = await setup(), { core, time } = context;
    Object.assign(core, { revision: newer, full: true });
    await opened(context);
    await time.pass();
    core.gate = path => { if (path === "jobs/a") time.now += 4000; };
    await time.pass();
    for (let turn = 0; turn < 3; turn++) {
      await time.pass();
      assert.equal(time.last, live.every);
    }
  }
});

test("a stream closes before a minute so the browser repeats every check", async () => {
  const context = await setup(), { next } = await opened(context);
  await next();
  const pass = context.time.pass(live.life / live.every);
  for (let entry; (entry = await next());) assert.deepEqual(entry, { "": "waiting" });
  await pass;
  assert.ok(live.life < 60000);
  assert.equal(context.time.waits.length, 0);
});

test("a stream ends when the session does, within 15 seconds", async () => {
  assert.ok(live.session <= 15000);
  const context = await setup(), { next } = await opened(context);
  await next();
  context.database.state.sessions = [];
  const pass = context.time.pass(live.session / live.every + 1);
  let entry;
  do entry = await next(); while (entry && entry.event !== "end");
  assert.deepEqual(entry.data, { reason: "session" });
  context.time.waits.length = 0;
  await Promise.race([pass, tick()]);
});

test("a failed read ends the stream with a code only, and a refused first read is a normal error", async () => {
  const context = await setup(), { core } = context, { next } = await opened(context);
  await next();
  core.failing.set("jobs/a", [403, { ok: false, code: "forbidden", error: "private reason" }]);
  await context.time.pass();
  assert.deepEqual(await next(), { event: "end", data: { reason: "error", code: "forbidden" } });
  const refused = await context.api("jobs/a/stream?project=default");
  assert.deepEqual([refused.status, (await refused.json()).code], [403, "forbidden"]);
  assert.equal((await context.api("jobs/a/stream", { as: null })).status, 401);
  assert.equal((await context.api("jobs/none/stream")).status, 404);
  assert.equal((await context.api("jobs/a/stream?token=1")).status, 400);
});

test("each account has a few streams, and leaving frees one and stops its reads", async () => {
  const context = await setup(), streams = [];
  for (let index = 0; index < live.each; index++) streams.push(await opened(context));
  const refused = await context.api("jobs/a/stream?project=default");
  assert.deepEqual([refused.status, (await refused.json()).code], [429, "rate_limited"]);
  const other = await opened(context, { as: "member@example.org" });
  await Promise.all([...streams.slice(1), other].map(stream => stream.cancel()));
  assert.equal((await opened(context)).response.status, 200);
  // A refused first read holds no place.
  context.core.failing.set("jobs/a", [500, {}]);
  for (let index = 0; index < live.each * 2; index++) assert.notEqual((await context.api("jobs/a/stream")).status, 429);
  context.core.failing.clear();
  await Promise.all([streams[0].cancel()]);
  const reads = context.count("jobs/a");
  await context.time.pass(live.each + 2);
  assert.ok(context.count("jobs/a") <= reads + 1, "only the one open stream may still read");
});

test("the Node server writes events as they happen and stops when the visitor leaves", async t => {
  const context = await setup();
  const server = createServer((req, res) => serveCoding(req, res, new URL(req.url, "http://" + req.headers.host), context));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const visitor = new AbortController();
  const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/coding/jobs/a/stream?project=default",
    { headers: { authorization: "Bearer " + owner }, signal: visitor.signal });
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  const { next } = follow(response);
  await next();
  assert.equal((await next()).data.status, "running", "the first job arrives while the stream stays open");
  visitor.abort();
  await new Promise(resolve => setTimeout(resolve, 50));
  await context.time.pass();
  const reads = context.count("jobs/a");
  await Promise.race([context.time.pass(3), new Promise(resolve => setTimeout(resolve, 50))]);
  assert.equal(context.count("jobs/a"), reads);
});

const waiting = async options => {
  const context = await setup();
  context.core.revision = true;
  return { ...context, ...await opened(context, options) };
};

test("a Core that can wait answers when the job changes, and hardly anything else is read", async () => {
  const { api, core, count, next, cancel } = await waiting();
  const first = await next();
  assert.equal("revision" in first.data, false, "Vibe takes no wait itself, so it does not offer one");
  const hold = await core.hold(), call = core.calls.at(-1);
  assert.deepEqual([call.query.wait, call.query.project, typeof call.query.after], ["10", "default", "string"]);
  core.jobs[1] = { ...core.jobs[1], events: [{ type: "message", summary: "I'll start." }] };
  hold.change(400);
  assert.equal((await next()).data.events.length, 1, "without another read or pause");
  // Nothing changes for the rest of the stream, and only the lease moves.
  const reads = count("jobs/a");
  const quiet = [];
  const comments = (async () => { for (let entry; (entry = await next());) quiet.push(entry); })();
  for (let hold; (hold = await core.hold());) {
    core.jobs[1] = { ...core.jobs[1], lease_expires_at: (core.jobs[1].lease_expires_at ?? 0) + 10 };
    hold.expire();
  }
  await comments;
  assert.ok(quiet.length >= 4 && quiet.every(entry => entry[""] === "waiting"), JSON.stringify(quiet));
  assert.ok(count("jobs/a") - reads <= 7, "one read each second would be 50, this was " + (count("jobs/a") - reads));
  await cancel();
  for (const query of ["after=x&wait=5", "wait=5"]) assert.equal((await api("jobs/a?project=default&" + query)).status, 400);
});

test("a wait never outlasts the session check, and a session that ended gets nothing more", async () => {
  const { core, database, next } = await waiting();
  await next();
  const hold = await core.hold();
  assert.ok(hold.wait * 1000 <= live.session);
  database.state.sessions = [];
  hold.expire();
  let entry;
  const ended = (async () => { do entry = await next(); while (entry && entry.event !== "end"); })();
  await Promise.race([ended, core.hold()]);
  assert.deepEqual(entry, { event: "end", data: { reason: "session" } });
  // Core answers late, with a change, after the check became too old.
  const late = await waiting();
  await late.next();
  const slow = await late.core.hold();
  late.database.state.sessions = [];
  late.core.jobs[1] = { ...late.core.jobs[1], report: "Private" };
  slow.change(live.session);
  assert.deepEqual(await late.next(), { event: "end", data: { reason: "session" } });
});

test("with Core sign-in, every answer of a stream rests on a check of the last 15 seconds", async () => {
  async function signedIn() {
    const context = await setup({ sso: true });
    context.core.revision = true;
    context.time.now += 9000;
    const stream = await opened(context);
    assert.equal((await stream.next()).event, "job");
    return { ...context, ...stream };
  }
  const { core, database, time, next, cancel } = await signedIn(), waits = [];
  const comments = (async () => { while (await next()); })();
  for (let hold; (hold = await core.hold());) {
    const { checked_at } = database.state.sessions.find(row => row.email === owner);
    assert.ok(time.now + hold.wait * 1000 - checked_at <= 15000, "the wait ends before the check is too old");
    waits.push(hold.wait);
    hold.expire();
  }
  await comments;
  await cancel();
  assert.ok(waits.length <= 12, "still far from one read each second: " + waits);
  for (const [change, end] of [[{ ended: true }, { reason: "session" }], [{ down: true }, { reason: "error", code: "CORE_UNAVAILABLE" }]]) {
    const { core, next } = await signedIn(), hold = await core.hold();
    Object.assign(core, change);
    core.jobs[1] = { ...core.jobs[1], report: "Private" };
    // Core answers late, with a change.
    hold.change(live.session);
    assert.deepEqual(await next(), { event: "end", data: end });
  }
});

test("a Core without room for another wait is read once a second", async () => {
  const context = await waiting(), { core, time, count, next } = context;
  core.full = true;
  await next();
  await time.pass();
  const reads = count("jobs/a"), start = time.now;
  await time.pass(5);
  assert.ok(count("jobs/a") - reads <= 5 && time.now - start >= 5 * live.every - live.gap);
});

test("a change that only Vibe knows ends the wait", async () => {
  const context = await waiting(), { api, core, next } = context;
  await next();
  await core.hold();
  const answer = await api("jobs/a/messages?project=default", { method: "POST", body: { text: "Then the tests", mode: "queue" } });
  assert.equal(answer.status, 200, await answer.clone().text());
  const { event, data } = await next();
  assert.deepEqual([event, data.chat_queue.map(item => item.text)], ["job", ["Then the tests"]]);
});

test("leaving during a wait frees the stream at once and reads nothing more", async () => {
  const { api, core, count, next, cancel } = await waiting();
  await next();
  await core.hold();
  await cancel();
  const reads = count("jobs/a");
  for (let turn = 0; turn < 50; turn++) await tick();
  assert.equal(count("jobs/a"), reads);
});

test("text that is being written reaches the page and is never saved", async () => {
  const { api, core, coding, next } = await waiting();
  await next();
  const hold = await core.hold();
  core.jobs[1] = { ...core.jobs[1], partial: "I am writing th" };
  hold.change();
  assert.equal((await next()).data.partial, "I am writing th");
  assert.equal((await (await api("jobs/a?project=default")).json()).partial, "I am writing th");
  assert.equal((await (await api("bootstrap?project=default&job=a")).json()).job.partial, "I am writing th");
  const again = await core.hold();
  core.jobs[1] = { ...core.jobs[1], partial: undefined, status: "review", events: [{ type: "message", summary: "I am writing this." }] };
  again.change();
  const { data } = await next();
  assert.deepEqual(["partial" in data, data.events.length], [false, 1]);
  await sleep(live.every);
  const kept = coding.document.text + coding.details.text;
  assert.match(kept, /I am writing this\./, "the finished message is saved");
  assert.doesNotMatch(kept, /I am writing th"|partial|revision/);
});

const submit = (api, options) => api("tasks/submit?project=default", { method: "POST", body: { spec: "Add a cart", repo: "team/sample" }, ...options });

test("a second submission reuses the scan and the model settings, but never the permission", async () => {
  const context = await setup(), { api, core, count, time } = context;
  assert.equal((await submit(api)).status, 200);
  assert.deepEqual([core.github.length, count("ai/models"), count("projects")], [1, 1, 1]);
  assert.equal((await submit(api)).status, 200);
  assert.deepEqual([core.github.length, count("ai/models"), count("projects")], [1, 1, 2]);
  // Another account shares nothing.
  await submit(api, { as: "member@example.org" });
  assert.deepEqual([core.github.length, count("ai/models")], [2, 2]);
  // A repository that Core no longer lists is not read, although its scan is still in memory.
  core.projects = [{ id: "default", name: "Default", repos: [] }];
  await submit(api);
  assert.equal(core.github.length, 2);
  core.projects = [{ id: "default", name: "Default", repos: ["team/sample"] }];
  assert.ok(scanLife >= 60000 && scanLife <= 120000);
  time.now += scanLife;
  await submit(api);
  assert.deepEqual([core.github.length, count("ai/models")], [3, 3]);
});

test("project changes and failures empty the submission cache, and the status always reads again", async () => {
  const { api, core, count } = await setup();
  await submit(api);
  assert.equal((await api("projects/default", { method: "PUT", body: { name: "New" } })).status, 200);
  await submit(api);
  assert.deepEqual([core.github.length, count("ai/models")], [2, 2]);
  await api("repository-status?repo=team%2Fsample");
  await api("repository-status?repo=team%2Fsample");
  assert.equal(core.github.length, 4);

  await api("projects/default", { method: "PUT", body: { name: "Again" } });
  core.githubDown = true;
  assert.equal((await submit(api)).status, 200, "an unreachable repository never holds a submission");
  core.githubDown = false;
  const before = core.github.length;
  await submit(api);
  assert.equal(core.github.length, before + 1, "a failed scan is read again");
});

test("a submission looks up the projects and the model settings side by side", async () => {
  const { api, core } = await setup(), waiting = [];
  core.gate = path => ["projects", "ai/models"].includes(path) ? new Promise(resolve => waiting.push(resolve)) : undefined;
  const pending = submit(api);
  for (let turn = 0; turn < 50; turn++) await tick();
  assert.equal(waiting.length, 2);
  waiting.forEach(resolve => resolve());
  assert.equal((await pending).status, 200);
});

test("a confirmed request is checked once, and a visitor cannot make a pass", async () => {
  const passes = sessionPasses(), context = await setup({ passes }), { api } = context;
  const pass = passes.issue(owner);
  // The pass alone names the account, so the session is not looked up again.
  assert.equal((await api("projects", { as: null, headers: { [passHeader]: pass.key } })).status, 200);
  assert.notEqual(passes.issue(owner).key, pass.key);
  pass.end();
  for (const key of [pass.key, owner, "", "undefined"]) {
    assert.equal((await api("projects", { as: null, headers: { [passHeader]: key } })).status, 401, key);
  }
  // An unknown pass never blocks someone who is signed in.
  assert.equal((await api("projects", { headers: { [passHeader]: "made-up" } })).status, 200);
  // A pass for an account that is gone opens nothing.
  assert.equal(await sessionUser(new Headers({ [passHeader]: passes.issue("gone@example.org").key }), context.database, context.env, context.send, passes), undefined);
});

test("the Docker launcher starts the page in one request and passes a stream through as it happens", { timeout: 60000 }, async t => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const time = hours => new Date(Date.now() + hours * 3600000).toISOString();
  const admin = createServer((req, res) => {
    const payload = Buffer.from(JSON.stringify({ plan: "team", issuedAt: time(-1), nextCheckInAt: time(1), expires_at: null, offlineGraceHours: 72,
      state: "active", access: "active", entitlements: { products: ["vibe"] } })).toString("base64url");
    res.end(JSON.stringify({ ok: true, signed: payload + "." + sign(null, Buffer.from(payload), privateKey).toString("base64url") }));
  }).listen(0, "127.0.0.1");
  const job = { id: "a", task_id: "a", status: "running", prompt: "Build a shop", events: [] };
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  let reads = 0, introspections = 0;
  const core = createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://core"), path = pathname.slice("/api/".length), iss = "http://127.0.0.1:" + core.address().port;
    if (path === "jobs/a") reads++;
    if (pathname === "/introspect") introspections++;
    const now = Math.floor(Date.now() / 1000), account = { sub: "owner", email: owner, username: "owner", core_role: "owner", app_role: "admin",
      permissions: ["vibe:read", "vibe:chat", "vibe:code", "vibe:admin"] };
    if (pathname === "/token") {
      const data = encode({ alg: "RS256", kid: "k1", typ: "JWT" }) + "." +
        encode({ iss, aud: "vibe", azp: "vibe", app: "vibe", sid: "s1", sub: "owner", iat: now, exp: now + 300, token_use: "id" });
      return res.end(JSON.stringify({ sid: "s1", token_type: "Bearer", id_token: data + "." + sign("sha256", Buffer.from(data), keys.privateKey).toString("base64url") }));
    }
    res.end(JSON.stringify({ "/introspect": { active: true, sid: "s1", ...account },
      "/.well-known/jwks.json": { keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "k1" }] } }[pathname] ?? { projects: { projects: [{ id: "default", name: "Default", repos: [] }] }, state: { jobs: [job], counts: {}, nodes: [] },
      "jobs/a": job, "v1/schedules": { schedules: [] } }[path] ?? {}));
  }).listen(0, "127.0.0.1");
  const spare = createServer().listen(0, "127.0.0.1");
  await Promise.all([admin, core, spare].map(server => once(server, "listening")));
  const { port } = spare.address(), base = "http://127.0.0.1:" + port;
  await new Promise(resolve => spare.close(resolve));
  const dir = mkdtempSync(join(tmpdir(), "vibe-stream-"));
  const child = spawn(process.execPath, [fileURLToPath(new URL("docker-entry.mjs", import.meta.url))], { cwd: dir, stdio: "ignore",
    env: { PATH: process.env.PATH, PORT: port, BLASTO_LOCAL_MODE: "true", BLASTO_LICENSE_KEY: "test", VIBE_DB: join(dir, "accounts.json"),
      VIBE_STATE: join(dir, "state.json"), VIBE_URL: base, CORE_SSO_URL: "http://127.0.0.1:" + core.address().port, CORE_SSO_CLIENT_SECRET: "test-secret",
      BLASTO_ADMIN_URL: "http://127.0.0.1:" + admin.address().port, CORE_URL: "http://127.0.0.1:" + core.address().port,
      VIBE_CORE_USER_TOKENS: JSON.stringify({ [owner]: "personal" }),
      LICENSE_ED25519_PUBLIC_KEY: publicKey.export({ type: "spki", format: "der" }).toString("base64url") } });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
    for (const server of [admin, core]) { server.closeAllConnections(); server.close(); }
    rmSync(dir, { recursive: true, force: true });
  });
  for (let attempt = 0; !await fetch(base + "/", { redirect: "manual" }).then(response => response.status < 500, () => false); attempt++) {
    assert.ok(attempt < 100 && child.exitCode === null, "The launcher did not start");
    await sleep(100);
  }
  const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ email: owner, password: "core password", mobile: true }) });
  const { token } = await login.json();
  assert.ok(token, "sign-in " + login.status);
  assert.ok(login.headers.getSetCookie().some(value => value.startsWith("vibe=")), "the session cookie passes through the launcher");
  const call = async path => (await fetch(base + "/api/" + path, { headers: { Authorization: "Bearer " + token } })).json();

  const first = await call("coding/bootstrap?project=default");
  assert.deepEqual([first.job.task_id, first.projects.projects.length], ["a", 1]);
  assert.ok(introspections <= 2, "the workspace server does not check a confirmed session again");
  const visitor = new AbortController();
  const response = await fetch(base + "/api/coding/jobs/a/stream?project=default", { headers: { Authorization: "Bearer " + token }, signal: visitor.signal });
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  assert.equal(response.headers.get("content-encoding"), null);
  const { next } = follow(response);
  await next();
  assert.equal((await next()).data.status, "running");
  // Files pass the launcher and the server behind it once compressed.
  const file = await fetch(base + "/vibe/coding.js", { headers: { Authorization: "Bearer " + token, "Accept-Encoding": "br" } });
  assert.deepEqual([file.headers.get("content-encoding"), file.headers.get("vary")], ["br", "Accept-Encoding"]);
  assert.equal(await file.text(), readFileSync(new URL("../website/public/vibe/coding.js", import.meta.url), "utf8"));
  job.events = [{ type: "message", summary: "Adding the cart" }];
  assert.equal((await next()).data.events[0].summary, "Adding the cart");
  // Closing the page reaches the workspace server, which stops reading Core.
  visitor.abort();
  await sleep(1200);
  const before = reads;
  await sleep(2200);
  assert.equal(reads, before);
  // A pass that a visitor sends opens nothing.
  assert.equal((await fetch(base + "/api/coding/projects", { headers: { [passHeader]: "made-up" } })).status, 401);
});
