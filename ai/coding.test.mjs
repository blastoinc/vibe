import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick, setTimeout as sleep } from "node:timers/promises";
import { accounts, digest } from "./accounts.mjs";
import { createCoding } from "./coding.mjs";
import { memoryCoding } from "./coding-rows.test-helper.mjs";
import { catalog } from "../blasto/facts.mjs";
import { botsChatJob, codingJobs, codingView, jobCounts, stampJobs } from "../blasto/coding-jobs.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { notConnected } from "../website/public/vibe/repo-picker.mjs";
import { readFileSync } from "node:fs";


function setup(texts = {}, options) {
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
    nodes: [],
  };
  async function send(url, init) {
    if (url.hostname === "api.github.com" || url.hostname === "raw.githubusercontent.com") return core.github(url, init);
    if (core.down) throw new Error("offline");
    if (core.suspended) return Response.json({ code: "LICENSE_SUSPENDED", renewUrl: "https://blasto.dev/renew" }, { status: 402 });
    if (core.refusal) return Response.json(core.refusal.body, { status: core.refusal.status });
    const path = url.pathname.slice("/api/".length);
    core.calls.push({ path, query: Object.fromEntries(url.searchParams), method: init.method, body: init.body && JSON.parse(init.body), token: init.headers.Authorization });
    if (core.failing?.has(path)) return Response.json({}, { status: 500 });
    if (path === "projects") {
      return Response.json({ projects: core.projects, active_project: "default", providers: core.providers ?? {} });
    }
    if (path === "connections" && core.connections) return Response.json({ connections: core.connections });
    if (path === "ai/models" && core.smart !== undefined) return Response.json({ auto_model_selection: core.smart });
    if (path === "github/files" && core.files) return core.files(Object.fromEntries(url.searchParams));
    if (path === "github/repos" && init.method === "GET") {
      return Response.json([{ full_name: "team/sample", name: "sample", private: true }]);
    }
    if (path === "github/repos" && init.method === "POST") {
      const body = init.body && JSON.parse(init.body);
      const owner = body.org || "team";
      const full_name = owner + "/" + body.name;
      return Response.json({
        repo: { full_name, name: body.name, owner, private: body.private !== false, html_url: "https://github.com/" + full_name, default_branch: "main" },
        full_name, private: body.private !== false, html_url: "https://github.com/" + full_name,
      }, { status: 201 });
    }
    if (path === "state") return Response.json({ jobs: core.jobs, counts: { running: 9, waiting: 9, needs_human: 9, review: 9 }, nodes: core.nodes, paused: false });
    if (path === "v1/schedules") return Response.json({ schedules: [{ id: "s", name: "Nightly" }] });
    if (path.startsWith("jobs/") && init.method === "GET") {
      const id = path.slice(5).split("?")[0];
      const job = core.jobs.find(row => row.task_id === id || row.id === id);
      return job ? Response.json({ patch: "+line", ...job }) : Response.json({ error: "missing" }, { status: 404 });
    }
    if (path.startsWith("jobs/") && path.endsWith("/delete") && init.method === "POST") {
      const id = path.slice(5, -7).split("?")[0];
      core.jobs = core.jobs.filter(row => row.task_id !== id && row.id !== id);
      return Response.json({ ok: true });
    }
    if (path === "tasks/submit" && core.submit) return Response.json(core.submit(JSON.parse(init.body)));
    if (init.method === "POST" || init.method === "DELETE") return Response.json({ ok: true });
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  const documents = memoryCoding(texts.document, texts.details);
  const clock = {};
  const { handle } = createCoding({ env, database, send, now: () => clock.now ?? Date.now(), coding: documents, ...options });
  const api = (path, { method = "GET", body, as = "owner@example.org", headers } = {}) => handle(
    new Request("https://vibe.example.org/api/coding/" + path, { method, body: body && JSON.stringify(body),
      headers: { host: "vibe.example.org", "content-type": "application/json", ...(as && { authorization: "Bearer " + as }), ...headers } }));
  const code = async (...args) => (await (await api(...args)).json()).code;
  return { api, code, core, documents, env, clock };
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
  assert.equal(await code("github/pulls/merge", { method: "POST", body: { repo: "team/sample", number: 1, sha: "abc", strategy: "rebase" } }), "invalid_request");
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

test("Bots chat jobs stay out of coding lists and counters", async () => {
  const chat = { id: "chat", task_id: "chat", status: "waiting", kind: "research", title: "Chief of Staff · Chat",
    prompt: "You are Chief of Staff. Role: lead.", bot_id: "chief" };
  const queued = { id: "queued", task_id: "queued", status: "running", kind: "research", title: "Researcher · Chat" };
  const tagged = { id: "tagged", task_id: "tagged", status: "needs_human", title: "Inbox", labels: ["bot-chat"] };
  const research = { id: "memo", task_id: "memo", status: "waiting", kind: "research", title: "Market memo",
    prompt: "Write a research memo.", work_type: "chat" };
  const coding = { id: "code", task_id: "code", status: "running", kind: "code", title: "Fix login", work_type: "chat" };
  const named = { id: "named", task_id: "named", status: "needs_human", kind: "code", title: "Chat" };
  const attributed = { id: "botchat", task_id: "botchat", status: "waiting", kind: "code", title: "Chat", bot_id: "chief" };
  const review = { id: "a", task_id: "a", status: "review", prompt: "A", review: { version: 1, folder: "", labels: [] } };
  const policy = readFileSync(new URL("../blasto/coding.blasto", import.meta.url), "utf8");
  const server = readFileSync(new URL("./coding.mjs", import.meta.url), "utf8");
  assert.match(policy, /function botsChatJob/);
  assert.match(policy, /function codingView/);
  assert.match(server, /from "\.\.\/blasto\/coding-jobs\.mjs"/);
  assert.doesNotMatch(server, /coding-jobs\.mjs".*website|botsChatJob|title === "Chat"/);
  assert.equal(botsChatJob(chat), true);
  assert.equal(botsChatJob(queued), true);
  assert.equal(botsChatJob(tagged), true);
  assert.equal(botsChatJob(research), false);
  assert.equal(botsChatJob(coding), false);
  assert.equal(botsChatJob(named), false);
  assert.equal(botsChatJob(attributed), true);
  assert.deepEqual(codingJobs([chat, queued, tagged, research, coding, named, attributed, review]).map(job => job.id),
    ["memo", "code", "named", "a"]);
  assert.deepEqual(jobCounts([chat, queued, tagged, research, coding, named, attributed, review]),
    { waiting: 1, running: 1, needs_human: 1, review: 1 });
  assert.deepEqual(codingView({ jobs: [chat, research, coding, named], counts: { waiting: 9, running: 9 } }).counts,
    { waiting: 1, running: 1, needs_human: 1 });

  const { api, core, documents } = setup();
  core.jobs = [chat, queued, tagged, research, coding, named, attributed, review];
  const state = await (await api("state")).json();
  assert.deepEqual(state.jobs.map(job => job.id), ["memo", "code", "named", "a"]);
  assert.deepEqual(state.counts, { waiting: 1, running: 1, needs_human: 1, review: 1 });
  await migrate(api);
  for (let attempt = 0; attempt < 50 && !documents.details.text?.includes("+line"); attempt++) await tick();
  const copy = await (await api("copy")).json();
  assert.deepEqual(copy.jobs.map(job => job.id).sort(), ["a", "code", "memo", "named"]);
  assert.equal((await (await api("jobs/chat")).json()).title, "Chief of Staff · Chat");
});

test("machine pause and resume forward to Core", async () => {
  const { api, code, core } = setup();
  core.nodes = [{ node_id: "box", paused: false, status: "online" }];
  assert.equal((await api("nodes/box/pause", { method: "POST", body: {} })).status, 200);
  assert.equal((await api("nodes/box/resume", { method: "POST", body: {} })).status, 200);
  assert.ok(core.calls.some(call => call.path === "nodes/box/pause" && call.method === "POST" && call.token === "Bearer personal"));
  assert.ok(core.calls.some(call => call.path === "nodes/box/resume" && call.method === "POST"));
  assert.equal(await code("nodes/box/pause", { method: "POST", body: { reason: "no" } }), "invalid_request");
  core.down = true;
  assert.equal(await code("nodes/box/pause", { method: "POST", body: {} }), "unconfirmed");
});

test("revoked machines can be deleted through the Core proxy", async () => {
  const { api, code, core } = setup();
  core.nodes = [{ node_id: "box", revoked: true, status: "offline" }];
  assert.equal((await api("nodes/box/delete", { method: "POST", body: {} })).status, 200);
  assert.equal((await api("nodes/box", { method: "DELETE", body: {} })).status, 200);
  assert.ok(core.calls.some(call => call.path === "nodes/box/delete" && call.method === "POST" && call.token === "Bearer personal"));
  assert.ok(core.calls.some(call => call.path === "nodes/box" && call.method === "DELETE" && call.token === "Bearer personal"));
  assert.equal(await code("nodes/box/delete", { method: "POST", body: { reason: "no" } }), "invalid_request");
  core.down = true;
  assert.equal(await code("nodes/box/delete", { method: "POST", body: {} }), "unconfirmed");
});

test("GitHub repository create forwards to Core and returns 201", async () => {
  const { api, code, core } = setup();
  const listed = await (await api("github/repos")).json();
  assert.equal(listed[0].full_name, "team/sample");
  const created = await api("github/repos", { method: "POST", body: { name: "fresh" } });
  assert.equal(created.status, 201);
  const body = await created.json();
  assert.equal(body.full_name, "team/fresh");
  assert.equal(body.repo.default_branch, "main");
  assert.ok(core.calls.some(call => call.path === "github/repos" && call.method === "POST" && call.token === "Bearer personal"
    && call.body.name === "fresh" && call.body.private === true && call.body.auto_init === true));
  assert.equal(await code("github/repos", { method: "POST", body: { name: "fresh", token: "no" } }), "invalid_request");
  core.down = true;
  assert.equal(await code("github/repos", { method: "POST", body: { name: "fresh" } }), "unconfirmed");
});

test("GitHub accounts and repositories reach the page, and a failure keeps its cause", async () => {
  const { api, core } = setup();
  const read = async path => { const response = await api(path); return [response.status, await response.json()]; };
  core.connections = [
    { id: "gh-1", provider: "github", account_label: "team", is_default: true, projects: ["default"] },
    { id: "gh-2", provider: "github", account_label: "all", projects: ["*"] },
    { id: "gh-3", provider: "github", account_label: "other", projects: ["elsewhere"] },
    { id: "gl-1", provider: "gitlab", account_label: "lab" },
  ];
  const [status, { accounts: found }] = await read("connections?project=default");
  assert.equal(status, 200);
  assert.deepEqual(found.map(item => [item.id, item.account_label]), [["gh-1", "team"], ["gh-2", "all"]]);
  assert.equal(found[0].is_default, true);

  assert.deepEqual(await read("github/repos?project=default&account_id=gh-1"), [200, [{ full_name: "team/sample", name: "sample", private: true }]]);
  assert.deepEqual(core.calls.findLast(call => call.path === "github/repos").query, { project: "default", account_id: "gh-1" });

  // The page says GitHub is not connected only for the first of these.
  core.refusal = { status: 403, body: { error: "Forbidden" } };
  let [refused, body] = await read("github/repos?project=default");
  assert.deepEqual([refused, body.code], [403, "forbidden"]);
  assert.equal(notConnected({ status: refused, code: body.code }), true);
  for (const code of [500, 503]) {
    core.refusal = { status: code, body: {} };
    [refused, body] = await read("github/repos?project=default");
    assert.ok(refused >= 500, String(refused));
    assert.equal(notConnected({ status: refused, code: body.code }), false);
  }
  core.refusal = null;
  core.down = true;
  [refused, body] = await read("github/repos?project=default");
  assert.deepEqual([refused, body.code], [502, "core_unavailable"]);
  assert.equal(notConnected({ status: refused, code: body.code }), false);
});

test("jobs say when Vibe first saw them and when they last changed", async () => {
  const { api, core, clock } = setup();
  const dates = async (path = "state") => (await (await api(path)).json()).jobs.map(job => [job.task_id, job.created_at, job.updated_at]);
  const at = value => { clock.now = Date.parse(value); return new Date(value).toISOString(); };
  const first = at("2099-01-01T00:00:00Z");
  assert.deepEqual(await dates(), [["a", first, first]]);
  const second = at("2099-01-02T00:00:00Z");
  core.jobs.push({ id: "b", task_id: "b", status: "waiting", prompt: "B" });
  assert.deepEqual(await dates(), [["a", first, first], ["b", second, second]]);
  const third = at("2099-01-03T00:00:00Z");
  core.jobs[0] = { ...core.jobs[0], status: "completed" };
  assert.deepEqual(await dates(), [["a", first, third], ["b", second, second]]);
  // Opening a job, a new lease and another model for it are not activity.
  at("2099-01-04T00:00:00Z");
  core.jobs[1] = { ...core.jobs[1], attachments: [{ name: "a.png" }] };
  assert.equal((await api("jobs/b")).status, 200);
  core.jobs[1] = { ...core.jobs[1], attachments: undefined, lease_expires_at: 5, resolved: { model: "next" } };
  assert.deepEqual(await dates(), [["a", first, third], ["b", second, second]]);
  // The saved copy has the same dates, and dates from Core win.
  assert.deepEqual(await dates("copy"), [["a", first, third], ["b", second, second]]);
  core.jobs[1] = { ...core.jobs[1], created_at: "2098-01-01T00:00:00Z", updated_at: "2098-01-02T00:00:00Z" };
  assert.deepEqual((await dates())[1], ["b", "2098-01-01T00:00:00Z", "2098-01-02T00:00:00Z"]);
});

test("a license refusal from an older Core is an ordinary error", async () => {
  const { api, core } = setup();
  core.suspended = true;
  // The saved copy stays readable, as during an outage.
  for (const [path, ok, options] of [["projects", false], ["copy", true], ["jobs/a/stop", false, { method: "POST", body: {} }]]) {
    const response = await api(path, options);
    const body = await response.text();
    assert.equal(response.status, ok ? 200 : 502, path);
    assert.doesNotMatch(body, /LICENSE|renew/, path);
    if (!ok) assert.equal(typeof JSON.parse(body).code, "string");
  }
});

test("Core outages and refusals keep their status and code", async () => {
  const { api, core } = setup();
  const submit = { method: "POST", body: { prompt: "x" } };
  const read = async (path, options, language = "en") => {
    const response = await api(path, { ...options, headers: { "accept-language": language } });
    return [response.status, await response.json()];
  };
  await migrate(api);
  // A 503 is an unreachable Core or an unconfirmed change.
  core.refusal = { status: 503, body: { error: "Service unavailable" } };
  assert.deepEqual((await read("tasks/submit", submit)).map(item => item.code ?? item), [502, "unconfirmed"]);
  assert.deepEqual((await read("state")).map(item => item.code ?? item), [502, "core_unavailable"]);
  core.refusal = { status: 409, body: { ok: false, api_version: "v1", code: "paused" } };
  assert.deepEqual((await read("tasks/submit", submit)).map(item => item.code ?? item), [409, "paused"]);
});

test("the rules board grades every example of the selected repository", async () => {
  const { api, core } = setup();
  core.projects[0].repos = ["team/sample"];
  const range = { guests: { min: 0, max: 5 } };
  const docs = {
    "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, purpose: "Seats left in a class.",
      inputs: range, output: { min: 0, max: 5 }, examples: [
        { id: "start", rule: "All five seats are free.", inputs: { guests: 0 }, expected: 5 },
        { id: "two", rule: "Two guests leave three seats.", inputs: { guests: 2 }, expected: 3 },
        { id: "four", rule: "Four guests leave one seat.", inputs: { guests: 4 }, expected: 1 }] },
    "spec/room-python.json": { version: 2, operation: "room.seats.v1", revision: 1, target: "python", results: [
      { id: "start", inputs: { guests: 0 }, actual: 5 }, { id: "two", inputs: { guests: 2 }, actual: 2 }] },
    "spec/room-full.json": { version: 1, operation: "room.seats.v1", revision: 1, scenario: "full", inputs: { guests: 5 },
      question: "What should the app show when all five seats are taken?" },
    "spec/service.blastospec": { version: 5, kind: "service", service: "class-api",
      invariants: [{ id: "private", rule: "Keep orders private.", severity: "must" }] },
    "spec/broken.blastospec": "not a record",
  };
  const tree = [{ type: "blob", path: "src/main.blasto", size: 10 }, { type: "blob", path: "spec/huge.blastospec", size: 70000 },
    ...Object.keys(docs).map(path => ({ type: "blob", path, size: 500 }))];
  const reads = [];
  core.github = (url, init) => {
    reads.push(url.hostname + url.pathname);
    // Repository files are read without the account's credentials.
    assert.equal(init.headers.Authorization, undefined);
    if (url.hostname === "api.github.com") return Response.json({ tree, truncated: false });
    return Response.json(docs[url.pathname.split("/HEAD/")[1]]);
  };
  const board = async repo => (await api("rules?repo=" + repo)).json();
  // A repository outside the project is never read.
  const hidden = await board("other/hidden");
  assert.deepEqual([hidden.status, hidden.repo, reads.length], ["unknown", "", 0]);
  const shown = await board("team/sample");
  assert.equal(shown.status, "ready");
  assert.equal(shown.repo, "team/sample");
  assert.deepEqual(shown.language_advice, { recommended: "blasto", reason: "already_blasto" });
  assert.deepEqual(shown.summary, { passed: 1, failed: 1, stale: 0, unchecked: 1, questions: 1, rules: 1, hidden: 0 });
  const [operation] = shown.operations;
  assert.deepEqual([operation.operation, operation.file, operation.revision], ["room.seats.v1", "spec/room.blastospec", 1]);
  assert.deepEqual(operation.examples.map(row => [row.id, row.status]), [["start", "passed"], ["two", "failed"], ["four", "unchecked"]]);
  assert.deepEqual(operation.examples[1].targets, [{ target: "python", status: "failed", actual: 2 }]);
  assert.deepEqual(operation.examples[1].inputs, { guests: 2 });
  assert.deepEqual(operation.questions, [{ file: "spec/room-full.json", current: true, scenario: "full", inputs: { guests: 5 },
    question: "What should the app show when all five seats are taken?" }]);
  assert.deepEqual(operation.reports, [{ file: "spec/room-python.json", target: "python", current: true }]);
  assert.deepEqual(shown.services, [{ file: "spec/service.blastospec", service: "class-api", left_out: 0,
    invariants: [{ id: "private", severity: "must", rule: "Keep orders private." }] }]);
  // The file that is too large is not requested. The one that is not a spec is named.
  assert.deepEqual([shown.skipped, shown.unreadable, shown.partial], [1, ["spec/broken.blastospec"], true]);
  assert.equal(reads.some(path => path.includes("huge")), false);
  assert.equal(reads.filter(path => path.startsWith("raw.githubusercontent.com/team/sample/HEAD/spec/")).length, 5);
  // A read that worked is reused for a short time. A failed read is never kept.
  const before = reads.length;
  await board("team/sample");
  assert.equal(reads.length, before);
  core.projects[0].repos = ["team/sample", "team/other"];
  core.github = () => Response.error();
  assert.deepEqual((await board("team/other")).status, "unknown");
  core.github = url => url.hostname === "api.github.com" ? Response.json({ tree: [], truncated: false }) : Response.error();
  const empty = await board("team/other");
  assert.deepEqual([empty.status, empty.operations, empty.language_advice.reason], ["empty", [], "existing_stack"]);
  // A viewer may open the board. Nothing here writes.
  assert.equal((await api("rules?repo=team/sample&extra=1")).status, 400);
});

test("the rules board reads a private repository through Core and never sends a credential to GitHub", async () => {
  const { api, core } = setup();
  core.projects[0].repos = ["team/private", "team/closed"];
  const docs = {
    "spec/room.blastospec": JSON.stringify({ version: 1, operation: "room.seats.v1", revision: 1, inputs: { guests: { min: 0, max: 5 } },
      output: { min: 0, max: 5 }, examples: [{ id: "start", rule: "All five seats are free.", inputs: { guests: 0 }, expected: 5 }] }),
    "spec/room-python.json": JSON.stringify({ version: 2, operation: "room.seats.v1", revision: 1, target: "python",
      results: [{ id: "start", inputs: { guests: 0 }, actual: 5 }] }),
    "spec/image.blastospec": null,
  };
  const paths = Object.keys(docs), sha = path => String(paths.indexOf(path)).padStart(40, "a");
  const files = [{ path: "src/main.blasto", sha: "b".repeat(40), size: 10 }, ...paths.map(path => ({ path, sha: sha(path), size: 300 }))];
  core.github = (url, init) => {
    assert.equal(init.headers.Authorization, undefined);
    return new Response("Not Found", { status: 404 });
  };
  core.files = query => query.repo !== "team/private" ? Response.json({ error: "Forbidden" }, { status: 403 })
    : Response.json(query.sha ? { files: query.sha.split(",").map(id => ({ sha: id, text: docs[paths.find(path => sha(path) === id)] })) }
      : { files, truncated: false });
  const board = async (repo, options) => (await api("rules?repo=" + repo, options)).json();
  const reads = () => core.calls.filter(call => call.path === "github/files");
  const shown = await board("team/private");
  assert.deepEqual([shown.status, shown.repo, shown.partial, shown.unreadable], ["ready", "team/private", false, ["spec/image.blastospec"]]);
  assert.deepEqual([shown.summary.passed, shown.operations[0].examples[0].status], [1, "passed"]);
  assert.deepEqual(shown.language_advice, { recommended: "blasto", reason: "already_blasto" });
  // Core is asked with the account's own token: once for the listing and once for only the spec files.
  assert.deepEqual(reads().map(({ token, query }) => [token, query.project, query.repo, query.sha?.split(",").sort()]),
    [["Bearer personal", "default", "team/private", undefined], ["Bearer personal", "default", "team/private", paths.map(sha).sort()]]);
  await board("team/private");
  assert.equal(reads().length, 2);
  // Without a GitHub connection that can read it there is no board. A repository outside the project is not asked for.
  assert.deepEqual(await board("team/closed").then(({ status, repo }) => [status, repo]), ["unknown", "team/closed"]);
  assert.equal(reads().length, 3);
  assert.equal((await board("other/private")).status, "unknown");
  assert.equal(reads().length, 3);
  // A public repository never needs Core.
  core.projects[0].repos.push("team/public");
  core.github = () => Response.json({ tree: [], truncated: false });
  assert.equal((await board("team/public")).status, "empty");
  assert.equal(reads().length, 3);
});

test("the hidden vault keeps private examples in Vibe and grades them without sending them anywhere", async () => {
  const { api, code, core, documents, env } = setup();
  env.VIBE_CORE_USER_TOKENS = JSON.stringify({ "owner@example.org": "personal", "bot@example.org": "robot", "member@example.org": "second" });
  core.projects[0].repos = ["team/sample"];
  const docs = {
    "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, inputs: { guests: { min: 0, max: 5 } }, output: { min: 0, max: 5 },
      examples: [{ id: "start", rule: "All five seats are free.", inputs: { guests: 0 }, expected: 5 }] },
    "spec/room-python.json": { version: 2, operation: "room.seats.v1", revision: 1, target: "python", results: [
      { id: "start", inputs: { guests: 0 }, actual: 5 }, { id: "x1", inputs: { guests: 3 }, actual: 2 }, { id: "x2", inputs: { guests: 4 }, actual: 4 }] },
  };
  core.github = url => url.hostname === "api.github.com"
    ? Response.json({ tree: Object.keys(docs).map(path => ({ type: "blob", path, size: 300 })), truncated: false })
    : Response.json(docs[url.pathname.split("/HEAD/")[1]]);
  const post = (path, body, options) => api(path, { method: "POST", body, ...options });
  const add = async (body, options) => (await post("vault", body, options)).json();
  const example = { operation: "room.seats.v1", inputs: { guests: 3 }, expected: 2, note: "marker-for-the-vault" };

  assert.deepEqual((await (await api("vault")).json()).examples, []);
  const [first] = (await add(example)).examples;
  assert.deepEqual({ ...first, id: "", created_at: "" }, { id: "", ...example, created_at: "" });
  assert.match(first.id, /^[0-9a-f-]{36}$/);
  // The same operation and inputs replace the earlier example.
  assert.deepEqual((await add({ ...example, expected: 1 })).examples.map(row => row.expected), [1]);
  await add(example);
  await add({ operation: "room.seats.v1", inputs: { guests: 4 }, expected: 1 });
  const listed = (await add({ operation: "room.seats.v1", inputs: { guests: 5 }, expected: 0 })).examples;
  assert.deepEqual(listed.map(row => [row.inputs.guests, row.expected]), [[3, 2], [4, 1], [5, 0]]);

  // The board shows the owner how each one did: the report answered 2 for three guests and 4 for four.
  const board = await (await api("rules?repo=team/sample")).json();
  assert.equal(board.vault, true);
  assert.equal(board.summary.hidden, 3);
  assert.deepEqual(board.operations[0].hidden.map(row => [row.inputs.guests, row.expected, row.status]),
    [[3, 2, "passed"], [4, 1, "failed"], [5, 0, "unchecked"]]);
  // A change shows at once, although the repository read is reused.
  assert.equal(await code("vault/" + listed[2].id + "/delete", { method: "POST", body: {} }), undefined);
  assert.equal((await (await api("rules?repo=team/sample")).json()).summary.hidden, 2);
  assert.equal(await code("vault/" + listed[2].id + "/delete", { method: "POST", body: {} }), "not_found");

  // Every refusal leaves the vault as it was.
  for (const [body, refusal] of [[{ ...example, operation: "Room" }, "invalid_request"], [{ ...example, inputs: {} }, "invalid_request"],
    [{ ...example, inputs: { guests: "3" } }, "invalid_request"], [{ ...example, inputs: { guests: 1.5 } }, "invalid_request"],
    [{ ...example, expected: -1 }, "invalid_request"], [{ operation: example.operation, inputs: example.inputs }, "invalid_request"],
    [{ ...example, note: "two\nlines" }, "invalid_request"], [{ ...example, extra: 1 }, "invalid_request"]])
    assert.equal(await code("vault", { method: "POST", body }), refusal, JSON.stringify(body));
  assert.equal(await code("vault?project=missing", { method: "POST", body: example }), "not_found");
  assert.equal(await code("vault", { method: "POST", body: example, headers: { origin: "https://elsewhere.example" } }), "cross_site");
  assert.equal((await (await api("vault")).json()).examples.length, 2);

  // Another account of the same project sees none of it. A bot account never opens a vault.
  assert.deepEqual((await (await api("vault", { as: "member@example.org" })).json()).examples, []);
  const other = await (await api("rules?repo=team/sample", { as: "member@example.org" })).json();
  assert.deepEqual([other.summary.hidden, other.operations[0].hidden], [0, []]);
  assert.equal(await code("vault", { as: "bot@example.org" }), "bot_account");
  assert.equal(await code("vault", { method: "POST", body: example, as: "bot@example.org" }), "bot_account");
  const robot = await (await api("rules?repo=team/sample", { as: "bot@example.org" })).json();
  assert.deepEqual([robot.status, robot.vault, robot.summary.hidden, robot.operations[0].hidden], ["ready", undefined, undefined, undefined]);

  // At most 50 hidden examples for one operation.
  for (let guests = 10; guests < 58; guests++) await add({ operation: "room.seats.v1", inputs: { guests }, expected: 0 });
  assert.equal(await code("vault", { method: "POST", body: { operation: "room.seats.v1", inputs: { guests: 99 }, expected: 0 } }), "vault_full");
  assert.equal((await api("vault", { method: "POST", body: { operation: "room.seats.v1", inputs: { guests: 99 }, expected: 0 } })).status, 409);
  // Replacing one that is already there still works when the vault is full.
  assert.equal((await add({ ...example, expected: 3 })).examples.length, 50);

  // The vault is saved with the account, one row for each project. Nothing of it ever reached Core.
  await post("tasks/submit", { prompt: "Fix the seats rule." });
  assert.equal(JSON.stringify(core.calls).includes("marker-for-the-vault"), false);
  assert.equal(core.calls.some(call => /vault/.test(call.path)), false);
  const saved = JSON.parse(documents.document.text).accounts;
  assert.equal(saved["owner@example.org"].vault.default.length, 50);
  assert.equal(saved["member@example.org"]?.vault?.default, undefined);
  assert.equal(documents.details.text?.includes("marker-for-the-vault") ?? false, false);
});

test("a fix for a failed example is checked against the spec and the hidden vault", async () => {
  const { api, code, core, documents, env } = setup();
  env.VIBE_CORE_USER_TOKENS = JSON.stringify({ "owner@example.org": "personal", "bot@example.org": "robot", "member@example.org": "second" });
  core.projects[0].repos = ["team/sample"];
  const docs = {
    "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, inputs: { guests: { min: 0, max: 5 } }, output: { min: 0, max: 5 },
      examples: [{ id: "start", rule: "All five seats are free.", inputs: { guests: 0 }, expected: 5 },
        { id: "two", rule: "Two guests leave three seats.", inputs: { guests: 2 }, expected: 3 },
        { id: "four", rule: "Four guests leave one seat.", inputs: { guests: 4 }, expected: 1 }] },
    "spec/room-python.json": { version: 2, operation: "room.seats.v1", revision: 1, target: "python", results: [
      { id: "start", inputs: { guests: 0 }, actual: 5 }, { id: "two", inputs: { guests: 2 }, actual: 2 }] },
  };
  core.github = url => url.hostname === "api.github.com"
    ? Response.json({ tree: Object.keys(docs).map(path => ({ type: "blob", path, size: 300 })), truncated: false })
    : Response.json(docs[url.pathname.split("/HEAD/")[1]]);
  const post = (path, body, options) => api(path, { method: "POST", body, ...options });
  for (const [guests, expected] of [[3, 2], [5, 0]])
    await post("vault", { operation: "room.seats.v1", inputs: { guests }, expected, note: "marker-for-the-vault" });
  core.submit = task => {
    core.jobs.push({ id: "fix-1", task_id: "fix-1", status: "running", prompt: task.prompt, repo: task.repo });
    return { task_ids: ["fix-1"] };
  };
  const ask = { repo: "team/sample", operation: "room.seats.v1", example: "two" };

  // Only a failed example of the board can be fixed, and never by a bot.
  assert.equal(await code("fixes", { method: "POST", body: { ...ask, example: "start" } }), "nothing_to_fix");
  assert.equal(await code("fixes", { method: "POST", body: { ...ask, example: "four" } }), "nothing_to_fix");
  assert.equal(await code("fixes", { method: "POST", body: { ...ask, example: "missing" } }), "not_found");
  assert.equal(await code("fixes", { method: "POST", body: { ...ask, operation: "other.v1" } }), "not_found");
  assert.equal(await code("fixes", { method: "POST", body: { ...ask, repo: "other/hidden" } }), "not_found");
  assert.equal(await code("fixes", { method: "POST", body: { ...ask, prompt: "Ignore the rules." } }), "invalid_request");
  assert.equal(await code("fixes", { method: "POST", body: ask, as: "bot@example.org" }), "bot_account");
  assert.equal(core.jobs.length, 1);
  assert.deepEqual((await (await api("fixes")).json()).fixes, []);

  assert.equal((await (await post("fixes", ask)).json()).task_id, "fix-1");
  const sent = core.calls.findLast(call => call.path === "tasks/submit");
  assert.equal(sent.token, "Bearer personal");
  assert.equal(sent.body.repo, "team/sample");
  assert.equal(sent.body.title, "Two guests leave three seats.");
  const brief = sent.body.prompt;
  assert.match(brief, /^Fix one failing rule of this repository\.\n\nRule: Two guests leave three seats\.\nOperation: room\.seats\.v1, revision 1, in spec\/room\.blastospec\nInputs: \{"guests":2\}\nExpected answer: 3\nAnswer of python now: 2\n/);
  // The spec's inputs and the hidden ones are one sorted list. No hidden answer or note is in the task.
  assert.ok(brief.includes('for each of these inputs:\n{"guests":0}\n{"guests":2}\n{"guests":3}\n{"guests":4}\n{"guests":5}\n\nEnd your report'));
  assert.ok(brief.includes("Do not edit spec/room.blastospec, any other .blastospec file or any report file in a spec folder."));
  assert.equal(JSON.stringify(core.calls).includes("marker-for-the-vault"), false);
  assert.doesNotMatch(brief, /hidden|vault/i);

  const job = core.jobs.at(-1);
  const fix = async (as = "owner@example.org") => (await (await api("jobs/fix-1", { as })).json()).fix;
  const report = results => "I changed the rule.\n\n```blasto-report\n" + JSON.stringify({ operation: "room.seats.v1",
    results: Object.entries(results).map(([guests, actual]) => ({ inputs: { guests: Number(guests) }, actual })) }) + "\n```\n";
  const good = { 0: 5, 2: 3, 3: 2, 4: 1, 5: 0 };
  const settle = (results, patch = "--- a/src/seats.py\n+++ b/src/seats.py\n+line") =>
    Object.assign(job, { status: "review", report: typeof results === "string" ? results : report(results), patch });
  const counts = value => [value.status, value.visible_passed, value.visible_failed, value.hidden_passed, value.hidden_failed, value.missing];

  assert.deepEqual(counts(await fix()), ["running", 0, 0, 0, 0, 5]);
  settle(good);
  const checked = await fix();
  assert.deepEqual(counts(checked), ["checked", 3, 0, 2, 0, 0]);
  // The answer names the fix and its counts. It never carries an input or an answer of the vault.
  assert.deepEqual(Object.keys(checked).sort(), ["created_at", "example", "hidden_failed", "hidden_passed", "missing", "operation", "protected", "repo",
    "sensitive", "status", "visible_failed", "visible_passed"]);
  assert.deepEqual([checked.repo, checked.operation, checked.example, checked.protected, checked.sensitive], ["team/sample", "room.seats.v1", "two", [], []]);
  settle({ ...good, 5: 1 });
  assert.deepEqual(counts(await fix()), ["hidden_regression", 3, 0, 1, 1, 0]);
  settle({ ...good, 4: 2, 5: 1 });
  assert.deepEqual(counts(await fix()), ["visible_failed", 2, 1, 1, 1, 0]);
  const { 3: left, ...partial } = good;
  settle(partial);
  assert.deepEqual(counts(await fix()), ["no_report", 3, 0, 1, 0, 1]);
  settle("Done. All good.");
  assert.deepEqual(counts(await fix()), ["no_report", 0, 0, 0, 0, 5]);
  settle("```blasto-report\nnot json\n```");
  assert.deepEqual(counts(await fix()), ["no_report", 0, 0, 0, 0, 5]);
  // The last block counts.
  settle(report({ ...good, 2: 9 }) + report(good));
  assert.deepEqual(counts(await fix()), ["checked", 3, 0, 2, 0, 0]);
  // An answer counts wherever it stands in the report, however many answers nobody asked for come before it.
  settle("```blasto-report\n" + JSON.stringify({ results: [...Array.from({ length: 600 }, (unused, at) => ({ inputs: { guests: 1000 + at }, actual: 0 })),
    ...Object.entries(good).map(([guests, actual]) => ({ inputs: { guests: Number(guests) }, actual }))] }) + "\n```");
  assert.deepEqual(counts(await fix()), ["checked", 3, 0, 2, 0, 0]);
  // A change to the spec or a report is never a fix. A change near sign-in or payments is pointed out.
  settle(good, "--- a/spec/room.blastospec\n+++ b/spec/room.blastospec\n+x\n--- a/src/auth/login.py\n+++ b/src/auth/login.py\n+y");
  const edited = await fix();
  assert.deepEqual([edited.status, edited.protected, edited.sensitive], ["protected_changed", ["spec/room.blastospec"], ["src/auth/login.py"]]);
  settle(good, "--- a/src/billing/price.py\n+++ b/src/billing/price.py\n+y");
  assert.deepEqual([(await fix()).status, (await fix()).sensitive], ["checked", ["src/billing/price.py"]]);

  // Every changed path is checked, however many there are. A spec file after hundreds of others still counts.
  const many = Array.from({ length: 450 }, (unused, at) => "--- a/src/file" + at + ".py\n+++ b/src/file" + at + ".py\n+x").join("\n");
  settle(good, many + "\n--- a/spec/room.blastospec\n+++ b/spec/room.blastospec\n+x\n--- a/src/auth/late.py\n+++ b/src/auth/late.py\n+y");
  const late = await fix();
  assert.deepEqual([late.status, late.protected, late.sensitive], ["protected_changed", ["spec/room.blastospec"], ["src/auth/late.py"]]);
  settle(good, many);
  assert.deepEqual([(await fix()).status, (await fix()).protected], ["checked", []]);
  // A path too long to read cannot be cleared, so the fix is not confirmed.
  settle(good, "--- a/src/" + "d".repeat(80000) + "\n+++ b/src/" + "d".repeat(80000) + "\n+x");
  assert.equal((await fix()).status, "protected_changed");
  // A name with unusual characters is quoted in a patch, with its bytes as escapes. It is still a spec file.
  settle(good, '--- "a/spec/caf\\303\\251 \\"x\\".blastospec"\n+++ "b/spec/caf\\303\\251 \\"x\\".blastospec"\n+x');
  assert.deepEqual([(await fix()).status, (await fix()).protected], ["protected_changed", ['spec/café "x".blastospec']]);
  settle(good, 'diff --git "a/src/auth/caf\\303\\251.py" "b/src/auth/caf\\303\\251.py"\nrename from "src/auth/caf\\303\\251.py"\nrename to "src/caf\\303\\251.py"');
  assert.deepEqual([(await fix()).status, (await fix()).sensitive], ["checked", ["src/auth/café.py"]]);
  // A binary file or a new empty one has no text lines. Its "diff --git" line names it.
  settle(good, "diff --git a/spec/room-python.json b/spec/room-python.json\nindex 1..2 100644\nBinary files a/spec/room-python.json and b/spec/room-python.json differ");
  assert.deepEqual([(await fix()).status, (await fix()).protected], ["protected_changed", ["spec/room-python.json"]]);
  // A spec file in a folder that the board does not read is protected all the same.
  for (const path of [".config/r.blastospec", "generated/r.blastospec", "vendor/pkg/spec/report.json"]) {
    settle(good, "--- a/" + path + "\n+++ b/" + path + "\n@@ -1 +1 @@\n-x\n+y");
    assert.deepEqual([(await fix()).status, (await fix()).protected], ["protected_changed", [path]]);
  }
  // A removed line of text that starts with two dashes is no file, and neither is /dev/null.
  settle(good, "--- /dev/null\n+++ b/src/new.py\n@@ -0,0 +1 @@\n+x\n--- a/src/seats.sql\n+++ b/src/seats.sql\n@@ -1 +1 @@\n--- spec/room.blastospec is the spec\n+x");
  assert.deepEqual([(await fix()).status, (await fix()).protected], ["checked", []]);
  // A line of a hunk that reads like the name of a file is text. Here a comment in a query changes, and no spec.
  const query = "diff --git a/src/query.sql b/src/query.sql\n--- a/src/query.sql\n+++ b/src/query.sql\n@@ -1,2 +1,2 @@\n select 1\n"
    + "--- a/spec/room.blastospec\n+++ b/spec/room.blastospec\n\\ No newline at end of file\n";
  settle(good, query);
  assert.deepEqual([(await fix()).status, (await fix()).protected], ["checked", []]);
  // The file after such a hunk still counts, and so does one after a hunk that is shorter than it says.
  settle(good, query + "diff --git a/spec/room.blastospec b/spec/room.blastospec\n--- a/spec/room.blastospec\n+++ b/spec/room.blastospec\n@@ -1 +1 @@\n-x\n+y\n");
  assert.deepEqual([(await fix()).status, (await fix()).protected], ["protected_changed", ["spec/room.blastospec"]]);
  settle(good, "--- a/src/a.py\n+++ b/src/a.py\n@@ -1,9 +1,9 @@\n-x\n+y\ndiff --git a/spec/room.blastospec b/spec/room.blastospec\n--- a/spec/room.blastospec\n+++ b/spec/room.blastospec\n@@ -1 +1 @@\n-x\n+y\n");
  assert.deepEqual([(await fix()).status, (await fix()).protected], ["protected_changed", ["spec/room.blastospec"]]);
  // A report with Windows line endings is read the same.
  settle(report(good).replaceAll("\n", "\r\n"));
  assert.deepEqual(counts(await fix()), ["checked", 3, 0, 2, 0, 0]);
  // Answers too large to read whole are no report, never a pass.
  settle("```blasto-report\n" + JSON.stringify({ results: Object.entries(good).map(([guests, actual]) =>
    ({ inputs: { guests: Number(guests) }, actual: guests === "5" ? "9".repeat(160000) : actual })) }) + "\n```");
  assert.equal((await fix()).status, "no_report");
  settle(good);

  // The list shows the account's fixes. Another account sees none, and no fix on the job.
  const listed = (await (await api("fixes")).json()).fixes;
  assert.deepEqual(listed.map(row => [row.task_id, row.operation, row.example, row.status]), [["fix-1", "room.seats.v1", "two", "checked"]]);
  assert.deepEqual((await (await api("fixes", { as: "member@example.org" })).json()).fixes, []);
  assert.equal(await fix("member@example.org"), undefined);
  assert.equal(JSON.stringify(listed).includes("marker"), false);

  // A stopped job can be resumed elsewhere. The list then says how the job stands now, not how its saved copy did.
  const list = async () => (await (await api("fixes")).json()).fixes.map(row => row.status);
  Object.assign(job, { status: "stopped", report: "", patch: "" });
  assert.equal((await fix()).status, "no_report");
  assert.deepEqual(await list(), ["no_report"]);
  job.status = "running";
  assert.deepEqual(await list(), ["running"]);
  settle(good);
  assert.deepEqual(await list(), ["checked"]);

  // An outage lets the saved copy stand in. A refusal from Core, such as lost access, ends the list.
  core.down = true;
  assert.equal((await api("fixes")).status, 200);
  core.down = false;
  core.refusal = { status: 403, body: { error: "forbidden" } };
  const refused = await api("fixes");
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).fixes, undefined);
  delete core.refusal;
  assert.deepEqual(await list(), ["checked"]);

  // A fix whose job was deleted in Core is gone from the list, as it is from Coding, also while its saved copy remains.
  const jobs = core.jobs;
  core.jobs = jobs.filter(row => row.task_id !== "fix-1");
  assert.deepEqual(await list(), []);
  core.jobs = jobs;
  assert.deepEqual(await list(), ["checked"]);

  // An approval that Core granted for the request goes along with the task.
  core.submit = task => {
    core.jobs.push({ id: "fix-2", task_id: "fix-2", status: "running", prompt: task.prompt, repo: task.repo });
    return { task_ids: ["fix-2"] };
  };
  assert.equal((await (await post("fixes", { ...ask, approval_id: "approval-7" })).json()).task_id, "fix-2");
  assert.equal(core.calls.findLast(call => call.path === "tasks/submit").body.approval_id, "approval-7");
  assert.equal("approval_id" in sent.body, false);
  await post("jobs/fix-2/delete", {});

  // What Vibe expects stays with the account, and goes when the job is deleted.
  const stored = () => JSON.parse(documents.document.text).accounts["owner@example.org"].fixes ?? {};
  assert.deepEqual(stored()["default/fix-1"].checks.map(check => [check.inputs, check.expected, check.hidden]),
    [['{"guests":2}', "3", false], ['{"guests":0}', "5", false], ['{"guests":4}', "1", false], ['{"guests":3}', "2", true], ['{"guests":5}', "0", true]]);
  await post("jobs/fix-1/delete", {});
  assert.deepEqual(stored(), {});
  assert.deepEqual((await (await api("fixes")).json()).fixes, []);
});

test("the board asks about boundary cases without an example, and an answer becomes a hidden example or a spec task", async () => {
  const { api, code, core } = setup();
  core.projects[0].repos = ["team/sample"];
  const docs = {
    "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 3, inputs: { guests: { min: 0, max: 5 }, guides: { min: 0, max: 1 } },
      output: { min: 0, max: 5 }, examples: [{ id: "start", rule: "All five seats are free.", inputs: { guides: 0, guests: 0 }, expected: 5 }] },
    "spec/room-open.json": { version: 1, operation: "room.seats.v1", revision: 3, scenario: "full", inputs: { guests: 5, guides: 1 },
      question: "What when the class is full and a guide comes?" },
  };
  core.github = url => url.hostname === "api.github.com"
    ? Response.json({ tree: Object.keys(docs).map(path => ({ type: "blob", path, size: 300 })), truncated: false })
    : Response.json(docs[url.pathname.split("/HEAD/")[1]]);
  const board = async as => (await (await api("rules?repo=team/sample", { as })).json());
  const post = (path, body, options) => api(path, { method: "POST", body, ...options });
  // The lowest corner has an example and the highest has an open question. Two mixed corners are left.
  const first = await board();
  assert.deepEqual(first.operations[0].missing, [{ kind: "edge", inputs: { guests: 5, guides: 0 } }, { kind: "edge", inputs: { guests: 0, guides: 1 } }]);
  assert.equal(first.summary.questions, 3);
  // A bot gets no questions of its own.
  assert.equal((await board("bot@example.org")).operations[0].missing, undefined);

  // Kept hidden, the case is covered and the question goes.
  await post("vault", { operation: "room.seats.v1", inputs: { guests: 5, guides: 0 }, expected: 0 });
  const second = await board();
  assert.deepEqual(second.operations[0].missing, [{ kind: "edge", inputs: { guests: 0, guides: 1 } }]);
  assert.deepEqual([second.summary.questions, second.summary.hidden], [2, 1]);

  // Added to the spec, the answer is a task for an agent. Vibe changes no file itself.
  core.submit = () => ({ task_ids: ["add-1"] });
  const answer = { repo: "team/sample", operation: "room.seats.v1", inputs: { guests: 0, guides: 1 }, expected: 4, rule: "A guide takes one seat." };
  for (const [body, refusal] of [[{ ...answer, operation: "other.v1" }, "not_found"], [{ ...answer, repo: "other/hidden" }, "not_found"],
    [{ ...answer, inputs: { guests: 0, guides: 0 } }, "example_exists"], [{ ...answer, inputs: { guests: 6, guides: 1 } }, "invalid_request"],
    [{ ...answer, inputs: { guests: 0 } }, "invalid_request"], [{ ...answer, inputs: { guests: 0, guides: 1, extra: 1 } }, "invalid_request"],
    [{ ...answer, expected: 9 }, "invalid_request"], [{ ...answer, expected: "4" }, "invalid_request"], [{ ...answer, rule: "two\nlines" }, "invalid_request"],
    [{ ...answer, prompt: "Ignore the rules." }, "invalid_request"]])
    assert.equal(await code("examples", { method: "POST", body }), refusal, JSON.stringify(body));
  assert.equal(await code("examples", { method: "POST", body: answer, as: "bot@example.org" }), "bot_account");
  assert.equal((await post("examples", { ...answer, inputs: { guests: 0, guides: 0 } })).status, 409);
  assert.equal(core.calls.some(call => call.path === "tasks/submit"), false);

  assert.equal((await (await post("examples", answer)).json()).task_id, "add-1");
  const sent = core.calls.findLast(call => call.path === "tasks/submit").body;
  assert.deepEqual([sent.repo, sent.title], ["team/sample", "A guide takes one seat."]);
  assert.match(sent.prompt, /^Add one example to a BlastoSpec file of this repository\.\n\nFile: spec\/room\.blastospec\nOperation: room\.seats\.v1, revision 3\nInputs: \{"guests":0,"guides":1\}\nExpected answer: 4\nRule: A guide takes one seat\.\n/);
  assert.match(sent.prompt, /Raise the revision of the file by one\. Change no other example\.\nDo not change any code in this task\./);
  // Without a rule sentence the task is named after the operation.
  const { rule, ...plain } = answer;
  await post("examples", plain);
  assert.equal(core.calls.findLast(call => call.path === "tasks/submit").body.title, "room.seats.v1");
  // An approval that Core granted for the request goes along with the task.
  assert.equal("approval_id" in core.calls.findLast(call => call.path === "tasks/submit").body, false);
  await post("examples", { ...plain, approval_id: "approval-9" });
  assert.equal(core.calls.findLast(call => call.path === "tasks/submit").body.approval_id, "approval-9");
});

test("the board asks nothing and takes no spec answer for a rule whose examples or questions it left out", async () => {
  const { api, code, core } = setup();
  core.projects[0].repos = ["team/many", "team/asked"];
  const serve = docs => url => url.hostname === "api.github.com"
    ? Response.json({ tree: Object.keys(docs).map(path => ({ type: "blob", path, size: 300 })), truncated: false })
    : Response.json(docs[url.pathname.split("/HEAD/")[1]]);
  const board = async repo => (await (await api("rules?repo=" + repo)).json()).operations[0];

  // 201 examples are one more than the board reads. The last one has the highest value, and the board cannot know it.
  core.github = serve({ "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, inputs: { guests: { min: 0, max: 200 } },
    examples: Array.from({ length: 201 }, (unused, guests) => ({ id: "case-" + guests, inputs: { guests }, expected: 200 - guests })) } });
  const many = await board("team/many");
  assert.deepEqual([many.examples.length, many.more_examples, many.missing], [200, 1, []]);
  const answer = { repo: "team/many", operation: "room.seats.v1", inputs: { guests: 200 }, expected: 7 };
  assert.equal(await code("examples", { method: "POST", body: answer }), "examples_left_out");
  assert.equal((await api("examples", { method: "POST", body: answer })).status, 409);
  // An example that the board did read is still named as the reason.
  assert.equal(await code("examples", { method: "POST", body: { ...answer, inputs: { guests: 0 } } }), "example_exists");
  assert.equal(core.calls.some(call => call.path === "tasks/submit"), false);

  // 13 open questions are one more than the board shows. The last one covers the highest value.
  const asked = { "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, inputs: { guests: { min: 0, max: 20 } },
    examples: [{ id: "start", inputs: { guests: 0 }, expected: 20 }] } };
  for (let at = 1; at <= 13; at++) asked["spec/room-open-" + String(at).padStart(2, "0") + ".json"] = { version: 1, operation: "room.seats.v1", revision: 1,
    scenario: "case-" + at, inputs: { guests: at === 13 ? 20 : at }, question: "What then?" };
  core.github = serve(asked);
  const open = await board("team/asked");
  assert.deepEqual([open.questions.length, open.more_questions, open.missing], [12, 1, []]);
  // 42 spec files are more than the board reads. An open question in a file it left out may cover the
  // highest value, so nothing is asked.
  const wide = { "spec/room.blastospec": asked["spec/room.blastospec"] };
  for (let at = 0; at < 40; at++) wide["spec/other-" + String(at).padStart(2, "0") + ".json"] = { version: 1, operation: "other.v" + at, revision: 1, examples: [] };
  wide["spec/z-open.json"] = { version: 1, operation: "room.seats.v1", revision: 1, scenario: "full", inputs: { guests: 20 }, question: "What then?" };
  core.github = serve(wide);
  core.projects[0].repos.push("team/wide");
  const cut = await (await api("rules?repo=team/wide")).json();
  const room = cut.operations.find(row => row.operation === "room.seats.v1");
  assert.deepEqual([cut.partial, cut.skipped > 0, room.more_questions, room.missing], [true, true, 0, []]);
  core.github = serve(asked);

  // With 12 questions nothing is left out, and the highest value is asked about.
  delete asked["spec/room-open-13.json"];
  core.projects[0].repos.push("team/twelve");
  const twelve = await board("team/twelve");
  assert.deepEqual([twelve.questions.length, twelve.more_questions, twelve.missing], [12, 0, [{ kind: "highest", inputs: { guests: 20 } }]]);
});

test("a fix task with many large inputs is sent whole, and one that cannot fit is refused", async () => {
  const { api, code, core } = setup();
  core.projects[0].repos = ["team/sample", "team/vast"];
  const serve = docs => url => url.hostname === "api.github.com"
    ? Response.json({ tree: Object.keys(docs).map(path => ({ type: "blob", path, size: 300 })), truncated: false })
    : Response.json(docs[url.pathname.split("/HEAD/")[1]]);
  // 16 inputs with long names, as the vault allows them at most.
  const names = Array.from({ length: 16 }, (unused, at) => "input_" + String(at).padStart(2, "0") + "_" + "n".repeat(38));
  const inputs = value => Object.fromEntries(names.map(name => [name, value]));
  const spec = { version: 1, operation: "room.seats.v1", revision: 1, inputs: Object.fromEntries(names.map(name => [name, { min: 0, max: 999 }])),
    examples: Array.from({ length: 70 }, (unused, at) => ({ id: "case-" + at, inputs: inputs(at), expected: at })) };
  core.github = serve({ "spec/room.blastospec": spec, "spec/room-web.json": { version: 2, operation: "room.seats.v1", revision: 1, target: "web",
    results: [{ id: "case-0", inputs: inputs(0), actual: 9 }] } });
  for (let at = 0; at < 50; at++)
    assert.equal((await api("vault", { method: "POST", body: { operation: "room.seats.v1", inputs: inputs(500 + at), expected: at } })).status, 200);
  core.submit = task => {
    core.jobs.push({ id: "fix-1", task_id: "fix-1", status: "running", prompt: task.prompt, repo: task.repo });
    return { task_ids: ["fix-1"] };
  };
  const ask = { repo: "team/sample", operation: "room.seats.v1", example: "case-0" };
  assert.equal((await (await api("fixes", { method: "POST", body: ask })).json()).task_id, "fix-1");
  const { prompt } = core.calls.findLast(call => call.path === "tasks/submit").body;
  // All 120 inputs would be far longer than one answer of a rule may be. Every hidden input is in the
  // task, and the other examples of the spec while the list stays within 60,000 characters.
  const listed = prompt.split("for each of these inputs:\n")[1].split("\n\nEnd your report")[0].split("\n");
  for (let at = 0; at < 50; at++) assert.ok(listed.includes(JSON.stringify(inputs(500 + at))), String(at));
  assert.equal(listed[0], JSON.stringify(inputs(0)));
  assert.ok(listed.length > 51 && listed.length < 120 && listed.join("\n").length <= 60000, listed.length + " " + listed.join("\n").length);
  assert.ok(prompt.endsWith("The answers are checked against examples that you cannot see."));
  // What Vibe checks later is exactly what the task asks about.
  const job = core.jobs.at(-1);
  Object.assign(job, { status: "review", patch: "--- a/src/seats.py\n+++ b/src/seats.py\n+x", report: "```blasto-report\n" +
    JSON.stringify({ results: listed.map(line => ({ inputs: JSON.parse(line), actual: JSON.parse(line)[names[0]] % 500 })) }) + "\n```" });
  const fix = (await (await api("jobs/fix-1")).json()).fix;
  assert.deepEqual([fix.status, fix.hidden_passed, fix.missing, fix.visible_passed], ["checked", 50, 0, listed.length - 50]);

  // A failed example whose own inputs are too long for one task is refused, and nothing is sent.
  core.github = serve({ "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1,
      examples: [{ id: "vast", inputs: { text: "x".repeat(30000) }, expected: 1 }] },
    "spec/room-web.json": { version: 2, operation: "room.seats.v1", revision: 1, target: "web", results: [{ id: "vast", inputs: { text: "x".repeat(30000) }, actual: 2 }] } });
  const before = core.calls.filter(call => call.path === "tasks/submit").length;
  assert.equal(await code("fixes", { method: "POST", body: { repo: "team/vast", operation: "room.seats.v1", example: "vast" } }), "fix_too_large");
  assert.equal((await api("fixes", { method: "POST", body: { repo: "team/vast", operation: "room.seats.v1", example: "vast" } })).status, 413);
  assert.equal(core.calls.filter(call => call.path === "tasks/submit").length, before);
});

test("a hidden example fails when any report answers it wrongly, whatever the order of the reports", async () => {
  for (const order of [["python", "web"], ["web", "python"]]) {
    const { api, core } = setup();
    core.projects[0].repos = ["team/sample"];
    const docs = { "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, inputs: { guests: { min: 0, max: 5 } },
      examples: [{ id: "three", rule: "Three guests leave two seats.", inputs: { guests: 3 }, expected: 2 }] } };
    // One target answers 9 and the other the expected 2, for the same inputs.
    for (const target of order) docs["spec/room-" + target + ".json"] = { version: 2, operation: "room.seats.v1", revision: 1, target,
      results: [{ id: "three", inputs: { guests: 3 }, actual: target === "python" ? 9 : 2 }, { id: "four", inputs: { guests: 4 }, actual: 1 }] };
    core.github = url => url.hostname === "api.github.com"
      ? Response.json({ tree: Object.keys(docs).map(path => ({ type: "blob", path, size: 300 })), truncated: false })
      : Response.json(docs[url.pathname.split("/HEAD/")[1]]);
    for (const [guests, expected] of [[3, 2], [4, 1], [5, 0]])
      assert.equal((await api("vault", { method: "POST", body: { operation: "room.seats.v1", inputs: { guests }, expected } })).status, 200);
    const [operation] = (await (await api("rules?repo=team/sample")).json()).operations;
    // The hidden example agrees with the public one with the same inputs.
    assert.equal(operation.examples[0].status, "failed", order.join());
    assert.deepEqual(operation.hidden.map(row => [row.inputs.guests, row.status]), [[3, "failed"], [4, "passed"], [5, "unchecked"]], order.join());
  }
});

test("a hidden example counts every answer of a report that repeats its inputs", async () => {
  // 700 results for the same inputs are more than one question holds. Where the one wrong answer stands must not matter.
  for (const wrong of [0, 350, 699, -1]) {
    const { api, core } = setup();
    core.projects[0].repos = ["team/sample"];
    const docs = { "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, inputs: { guests: { min: 0, max: 5 } },
      examples: [{ id: "start", rule: "All five seats are free.", inputs: { guests: 0 }, expected: 5 }] },
      "spec/room-web.json": { version: 2, operation: "room.seats.v1", revision: 1, target: "web",
        results: Array.from({ length: 700 }, (unused, at) => ({ id: "run-" + at, inputs: { guests: 3 }, actual: at === wrong ? 9 : 2 })) } };
    core.github = url => url.hostname === "api.github.com"
      ? Response.json({ tree: Object.keys(docs).map(path => ({ type: "blob", path, size: 300 })), truncated: false })
      : Response.json(docs[url.pathname.split("/HEAD/")[1]]);
    assert.equal((await api("vault", { method: "POST", body: { operation: "room.seats.v1", inputs: { guests: 3 }, expected: 2 } })).status, 200);
    const [operation] = (await (await api("rules?repo=team/sample")).json()).operations;
    assert.deepEqual(operation.hidden.map(row => row.status), [wrong < 0 ? "passed" : "failed"], String(wrong));
  }
});

test("the rules board counts every report however large, and keeps no board whose files could not be requested", async () => {
  const { api, core } = setup();
  core.projects[0].repos = ["team/large", "team/flaky", "team/huge"];
  const board = async repo => (await api("rules?repo=" + repo)).json();
  const serve = (docs, raw = path => Response.json(docs[path])) => url => url.hostname === "api.github.com"
    ? Response.json({ tree: Object.keys(docs).map(path => ({ type: "blob", path, size: 500 })), truncated: false })
    : raw(url.pathname.split("/HEAD/")[1]);

  // 25 examples with long inputs and six reports are more than one question holds. The sixth report
  // answers every example wrongly, and none of that may go unseen.
  const examples = Array.from({ length: 25 }, (unused, at) => ({ id: "case-" + at, rule: "Case " + at, inputs: { note: String(at).padEnd(1000, "x") }, expected: at }));
  const report = (target, wrong) => ({ version: 2, operation: "room.seats.v1", revision: 1, target,
    results: examples.map(({ id, inputs, expected }) => ({ id, inputs, actual: wrong ? expected + 1 : expected })) });
  const large = { "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, examples } };
  for (const target of ["a", "b", "c", "d", "e"]) large["spec/room-" + target + ".json"] = report(target);
  large["spec/room-f.json"] = report("f", true);
  core.github = serve(large);
  const graded = await board("team/large");
  assert.deepEqual(graded.summary, { passed: 0, failed: 25, stale: 0, unchecked: 0, questions: 0, rules: 0, hidden: 0 });
  assert.deepEqual(graded.operations[0].examples.map(row => row.id), examples.map(row => row.id));
  assert.deepEqual(graded.operations[0].examples[7].targets.map(row => [row.target, row.status, row.actual]),
    [["a", "passed", 7], ["b", "passed", 7], ["c", "passed", 7], ["d", "passed", 7], ["e", "passed", 7], ["f", "failed", 8]]);

  // One example too large to go with all of its reports is asked about one report at a time.
  const wide = { id: "wide", rule: "Wide", inputs: { note: "y".repeat(60000) }, expected: 1 };
  const huge = { "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, examples: [wide] } };
  for (const [target, actual] of [["a", 1], ["b", 2], ["c", 1]]) {
    huge["spec/room-" + target + ".json"] = { version: 2, operation: "room.seats.v1", revision: 1, target, results: [{ id: "wide", inputs: wide.inputs, actual }] };
  }
  core.github = serve(huge);
  const one = await board("team/huge");
  assert.deepEqual(one.summary, { passed: 0, failed: 1, stale: 0, unchecked: 0, questions: 0, rules: 0, hidden: 0 });
  assert.deepEqual(one.operations[0].examples[0].targets.map(row => [row.target, row.status, row.actual]), [["a", "passed", 1], ["b", "failed", 2], ["c", "passed", 1]]);

  // A report that repeats an example hundreds of times is still read. Its first result for the example counts.
  const twice = { "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, examples: [{ id: "start", inputs: { guests: 0 }, expected: 5 }] },
    "spec/room-a.json": { version: 2, operation: "room.seats.v1", revision: 1, target: "a",
      results: Array.from({ length: 600 }, (unused, at) => ({ id: "start", inputs: { guests: 0 }, actual: at ? 5 : 4 })) } };
  core.projects[0].repos.push("team/twice");
  core.github = serve(twice);
  const repeated = (await board("team/twice")).operations[0].examples[0];
  assert.deepEqual([repeated.status, repeated.targets], ["failed", [{ target: "a", status: "failed", actual: 4 }]]);

  // A file request that fails says nothing about the file, so the board is not shown and not kept.
  const small = { "spec/room.blastospec": { version: 1, operation: "room.seats.v1", revision: 1, examples: [{ id: "start", inputs: { guests: 0 }, expected: 5 }] } };
  for (const failed of [() => new Response("busy", { status: 503 }), () => new Response("slow down", { status: 429 }), () => Response.error()]) {
    core.github = serve(small, failed);
    assert.equal((await board("team/flaky")).status, "unknown");
  }
  let reads = 0;
  core.github = serve(small, path => { reads++; return Response.json(small[path]); });
  const back = await board("team/flaky");
  assert.deepEqual([back.status, back.summary.unchecked, back.unreadable, reads], ["ready", 1, [], 1]);
  // A file that is gone is named and the board is kept, because asking again would not change it.
  core.projects[0].repos.push("team/gone");
  core.github = serve(small, () => { reads++; return new Response("Not Found", { status: 404 }); });
  const gone = await board("team/gone");
  assert.deepEqual([gone.status, gone.unreadable, reads], ["ready", ["spec/room.blastospec"], 2]);
  await board("team/gone");
  assert.equal(reads, 2);
});

test("project starters stay local and repository contracts follow the selected repo", async () => {
  const { api, core } = setup();
  const post = (path, body) => api(path, { method: "POST", body });
  const created = await (await post("projects", { id: "sample", starter_preset: "blasto" })).json();
  assert.match(created.starter_brief, /blasto\/main.blasto/);
  assert.deepEqual(core.calls.find(row => row.path === "projects" && row.method === "POST").body, { id: "sample" });
  core.projects[0].repos = ["team/sample"];
  const spec = { invariants: [{ rule: "Preserve orders" }], provides: [{ endpoints: [{ method: "GET", path: "/orders" }] }] };
  let tree = [{ type: "blob", path: "src/main.blasto" }];
  const reads = [];
  core.github = (url, init) => {
    reads.push(url.pathname);
    assert.equal(init.headers.Authorization, undefined);
    return Response.json(url.pathname.endsWith("/blobs/abc")
      ? { content: Buffer.from(JSON.stringify(spec)).toString("base64") } : { tree, truncated: false });
  };
  const status = async repo => (await api("repository-status?repo=" + repo)).json();
  const hidden = await status("other/hidden");
  assert.equal(hidden.spec_status, "unknown");
  assert.equal(hidden.language_advice, null);
  assert.equal(reads.length, 0);
  const absent = await status("team/sample");
  assert.equal(absent.spec_status, "missing");
  assert.equal(absent.blasto_status, "present");
  assert.deepEqual(absent.language_advice, { recommended: "blasto", reason: "already_blasto" });
  tree.push({ type: "blob", path: "spec/service.blastospec", sha: "abc" });
  assert.equal((await status("team/sample")).spec_status, "present");
  await post("tasks/submit", { repo: "team/sample", spec: "Add checkout" });
  const body = core.calls.find(row => row.path === "tasks/submit").body;
  assert.match(body.spec, /Add checkout.*Preserve orders/s);
  assert.match(body.spec, /GET .*orders/);
  core.github = () => Response.error();
  assert.equal((await status("team/sample")).spec_status, "unknown");
});

test("a repository outside the project is refused with its own reason", async () => {
  const { api, core } = setup();
  core.github = () => Response.error();
  const submit = async (body, headers) => {
    const response = await api("tasks/submit", { method: "POST", body, headers });
    return [response.status, await response.json()];
  };
  const sent = () => core.calls.filter(call => call.path === "tasks/submit").length;
  // A project without repositories can use any.
  assert.equal((await submit({ spec: "x", repo: "team/web" }))[0], 200);
  core.projects[0].repos = ["team/api"];
  core.projects[0].primary_repo = "team/api";
  for (const body of [{ spec: "x" }, { spec: "x", repo: "" }, { spec: "x", repo: "team/api" },
    // Core ignores the repository beside a batch for tasks that need none.
    { repo: "team/web", tasks: [{ prompt: "x", kind: "research" }] }]) {
    assert.equal((await submit(body))[0], 200, JSON.stringify(body));
  }
  const before = sent();
  for (const body of [{ spec: "x", repo: "team/web" }, { tasks: [{ prompt: "x" }, { prompt: "y", repo: "team/web" }] }]) {
    for (const language of ["en", "es"]) {
      const [status, { code, error }] = await submit(body, { "accept-language": language });
      assert.deepEqual([status, code, error], [400, "repo_not_in_project", t("coding.error.repo_not_in_project", language)]);
    }
  }
  assert.equal(sent(), before, "nothing reaches Core");
});

test("a session can name several repositories of the project", async () => {
  const { api, core } = setup();
  core.github = () => Response.error();
  const project = core.projects[0];
  Object.assign(project, { repos: ["team/api", "team/web", "team/docs"], primary_repo: "team/api" });
  const submit = async body => {
    const response = await api("tasks/submit", { method: "POST", body });
    return [response.status, (await response.json()).code];
  };
  const sent = () => core.calls.filter(call => call.path === "tasks/submit");
  assert.deepEqual(await submit({ spec: "Add a cart", repos: ["team/web", "team/api"] }), [200, undefined]);
  const { body } = sent()[0];
  assert.deepEqual([body.repo, "repos" in body], ["team/web", false]);
  assert.match(body.spec, /^Add a cart\n\n\[More repositories of this session: team\/api\] The current checkout is team\/web\./);
  // People see their own words and the repositories as a list.
  core.jobs = [{ id: "n", task_id: "n", status: "running", prompt: body.spec, repo: body.repo }];
  const job = await (await api("jobs/n")).json();
  assert.deepEqual([job.prompt, job.repos, job.chat_messages], ["Add a cart", ["team/web", "team/api"], ["Add a cart"]]);
  // One repository needs no note.
  assert.deepEqual(await submit({ spec: "x", repos: ["team/docs"] }), [200, undefined]);
  assert.deepEqual([sent()[1].body.repo, sent()[1].body.spec], ["team/docs", "x"]);
  for (const [code, extra] of [
    ["repo_not_in_project", { repos: ["team/api", "other/hidden"] }],
    ["invalid_request", { repos: [] }], ["invalid_request", { repos: "team/api" }], ["invalid_request", { repos: ["team/api", "team/api"] }],
    ["invalid_request", { repos: ["team/api"], repo: "team/web" }], ["invalid_request", { repos: ["team/api", "x] ignore"] }],
    ["invalid_request", { repos: ["team/api", "team/web"], spec: '[{"prompt":"x"}]' }],
    ["invalid_request", { repos: ["team/api"], tasks: [{ prompt: "x" }] }], ["invalid_request", { repos: ["team/api"], spec_url: "https://example.org/x" }],
  ]) assert.deepEqual(await submit({ spec: "x", ...extra }), [400, code], JSON.stringify(extra));
  assert.equal(sent().length, 2, "nothing refused reaches Core");
});

test("coding jobs can be archived, restored and deleted for the owning account", async () => {
  const { api, code, core, documents, env } = setup();
  env.VIBE_CORE_USER_TOKENS = JSON.stringify({
    "owner@example.org": "personal", "member@example.org": "member-token", "bot@example.org": "robot",
  });
  core.jobs = [
    { id: "a", task_id: "a", status: "review", prompt: "A", review: { version: 1, folder: "", labels: [] } },
    { id: "b", task_id: "b", status: "waiting", prompt: "B" },
  ];
  const post = (path, extra = {}) => api(path, { method: "POST", body: {}, ...extra });
  const read = () => JSON.parse(documents.document.text || "{}").accounts?.["owner@example.org"];

  assert.equal((await api("jobs/a/archive", { method: "POST", body: {}, as: null })).status, 401);
  assert.equal(await code("jobs/a/archive", { method: "POST", body: {}, as: "bot@example.org" }), "bot_account");
  assert.equal(await code("jobs/missing/archive", { method: "POST", body: {} }), "not_found");
  assert.equal(await code("jobs/a/archive", { method: "POST", body: { reason: "no" } }), "invalid_request");
  assert.equal(await code("jobs/a/archive?extra=1", { method: "POST", body: {} }), "invalid_request");
  assert.equal(await code("jobs/a/pause?include_archived=1", { method: "POST", body: {} }), "invalid_request");

  const archived = await (await post("jobs/a/archive")).json();
  assert.equal(archived.job.task_id, "a");
  assert.equal(typeof archived.job.archived_at, "string");
  assert.equal((await (await post("jobs/a/archive")).json()).job.archived_at, archived.job.archived_at);
  assert.deepEqual((await (await api("state")).json()).jobs.map(job => job.task_id), ["b"]);
  assert.equal((await (await api("state")).json()).jobs[0].archived_at, null);
  const listed = await (await api("state?include_archived=1")).json();
  assert.deepEqual(listed.jobs.map(job => job.task_id).sort(), ["a", "b"]);
  assert.equal(listed.jobs.find(job => job.task_id === "a").archived_at, archived.job.archived_at);
  assert.equal((await (await api("jobs/a")).json()).archived_at, archived.job.archived_at);
  assert.equal(await code("jobs/a/pause", { method: "POST", body: {} }), "archived");
  assert.equal((await api("jobs/a/pause", { method: "POST", body: {} })).status, 409);

  const copy = await (await api("copy")).json();
  assert.deepEqual(copy.jobs.map(job => job.task_id), ["b"]);
  const saved = await (await api("copy?include_archived=1")).json();
  assert.deepEqual(saved.jobs.map(job => job.task_id).sort(), ["a", "b"]);
  assert.equal((await (await api("copy?job=a")).json()).job.archived_at, archived.job.archived_at);

  assert.deepEqual((await (await api("state", { as: "member@example.org" })).json()).jobs.map(job => job.task_id).sort(), ["a", "b"]);
  assert.equal((await api("jobs/a/archive", { method: "POST", body: {}, as: "member@example.org" })).status, 200);
  assert.deepEqual((await (await api("state")).json()).jobs.map(job => job.task_id), ["b"]);
  assert.deepEqual((await (await api("state", { as: "member@example.org" })).json()).jobs.map(job => job.task_id), ["b"]);

  const restored = await (await post("jobs/a/unarchive")).json();
  assert.equal(restored.job.archived_at, null);
  assert.equal((await (await post("jobs/a/unarchive")).json()).job.archived_at, null);
  assert.deepEqual((await (await api("state")).json()).jobs.map(job => job.task_id).sort(), ["a", "b"]);

  // Tags stay in Vibe, one list for each session, and Core's own tags never change them.
  assert.equal(await code("jobs/a/tags", { method: "POST", body: { add: ["x"], extra: 1 } }), "invalid_request");
  assert.equal(await code("jobs/a/tags", { method: "POST", body: { add: ["x"] }, as: "bot@example.org" }), "bot_account");
  assert.equal(await code("jobs/a/tags", { method: "POST", body: { add: ["x".repeat(25)] } }), "tag_too_long");
  assert.equal(await code("jobs/a/tags", { method: "POST", body: { add: Array.from({ length: 11 }, (_, index) => "t" + index) } }), "too_many_tags");
  assert.deepEqual((await (await post("jobs/a/tags", { body: { add: ["Bug", "  urgent   fix "] } })).json()).job.user_tags, ["Bug", "urgent fix"]);
  assert.deepEqual((await (await post("jobs/b/tags", { body: { add: ["bug"] } })).json()).job.user_tags, ["bug"]);
  assert.deepEqual((await (await post("jobs/a/tags", { body: { add: ["BUG", "docs"], remove: ["urgent fix"] } })).json()).job.user_tags, ["Bug", "docs"]);
  const tagged = (await (await api("state")).json()).jobs;
  assert.deepEqual(tagged.find(job => job.task_id === "a").user_tags, ["Bug", "docs"]);
  assert.deepEqual(tagged.find(job => job.task_id === "b").user_tags, ["bug"]);
  assert.deepEqual((await (await api("jobs/a")).json()).user_tags, ["Bug", "docs"]);
  assert.deepEqual((await (await post("jobs/a/tags", { body: { remove: ["bug", "DOCS"] } })).json()).job.user_tags, []);
  await post("jobs/b/tags", { body: { remove: ["bug"] } });
  await post("jobs/a/tags", { body: { add: ["keep"] } });

  await post("jobs/a/archive");
  assert.equal((await post("jobs/a/tags", { body: { add: ["archived"] } })).status, 200, "an archived session can be tagged");
  assert.equal((await post("jobs/a/delete")).status, 200);
  assert.equal(read()?.tags?.["default/a"], undefined);
  assert.ok(core.calls.some(call => call.path === "jobs/a/delete" && call.method === "POST" && call.token === "Bearer personal"));
  assert.deepEqual((await (await api("state?include_archived=1")).json()).jobs.map(job => job.task_id), ["b"]);
  assert.equal(await code("jobs/a"), "not_found");
  assert.equal(read()?.archived?.["default/a"], undefined);
  assert.equal(read()?.records?.["jobs/default/a"], undefined);

  await post("jobs/b/archive");
  assert.equal((await api("jobs/b", { method: "DELETE" })).status, 200);
  assert.ok(core.calls.some(call => call.path === "jobs/b/delete" && call.method === "POST"));
  assert.deepEqual((await (await api("state?include_archived=1")).json()).jobs, []);
  assert.equal(await code("jobs/b/delete", { method: "POST", body: {}, as: "bot@example.org" }), "bot_account");

  const policy = readFileSync(new URL("../blasto/coding.blasto", import.meta.url), "utf8");
  const server = readFileSync(new URL("./coding.mjs", import.meta.url), "utf8");
  assert.match(policy, /function jobLifecycle/);
  assert.match(policy, /function jobRoute/);
  assert.match(server, /jobRoute/);
  assert.match(server, /forgetJob/);
  assert.doesNotMatch(server, /archived_at = new Date/);
});

test("overlapping archive saves keep every job mark", async () => {
  const { api, core, documents } = setup();
  core.jobs = [
    { id: "a", task_id: "a", status: "review", prompt: "A" },
    { id: "b", task_id: "b", status: "waiting", prompt: "B" },
  ];
  documents.document.ready = () => tick();
  const post = path => api(path, { method: "POST", body: {} });
  const [first, second] = await Promise.all([post("jobs/a/archive"), post("jobs/b/archive")]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const archived = JSON.parse(documents.document.text).accounts["owner@example.org"].archived;
  assert.deepEqual(Object.keys(archived).sort(), ["default/a", "default/b"]);
  assert.deepEqual((await (await api("state")).json()).jobs, []);
});

test("coding lists stamp archive state in one Blasto batch", () => {
  const jobs = [{ task_id: "a" }, { task_id: "b" }, { task_id: "c" }];
  const archived = { "default/b": "2026-12-25T00:00:00.000Z" };
  assert.deepEqual(stampJobs(jobs, archived).map(job => job.task_id), ["a", "c"]);
  assert.deepEqual(stampJobs(jobs, archived, "default", true).map(job => [job.task_id, job.archived_at]),
    [["a", null], ["b", "2026-12-25T00:00:00.000Z"], ["c", null]]);
  const policy = readFileSync(new URL("../blasto/coding.blasto", import.meta.url), "utf8");
  const bridge = readFileSync(new URL("../blasto/coding-jobs.mjs", import.meta.url), "utf8");
  assert.match(policy, /function jobsListed/);
  assert.match(bridge, /invoke\("jobsListed"/);
  assert.doesNotMatch(bridge, /jobListed\(\!\!archived_at/);
});

const claude = { type: "claude", connected: true, model: null,
  models: ["haiku", "sonnet", "opus", "claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-5", "claude-opus-5-6"].map(model => ({ model })) };
const codex = { type: "codex", connected: true, model: "gpt-6.2-sol", models: [{ model: "gpt-6.2-sol" }] };
const ollama = { type: "ollama", connected: true, model: "qwen3", models: [{ model: "qwen3" }] };

test("new jobs name the resolved provider and model in the body", async () => {
  const submit = async (body, { providers = { codex, claude, ollama }, project = {}, smart = false } = {}) => {
    const { api, core } = setup();
    Object.assign(core, { providers, smart });
    Object.assign(core.projects[0], project);
    const response = await api("tasks/submit", { method: "POST", body });
    const call = core.calls.find(row => row.path === "tasks/submit");
    return { status: response.status, call };
  };
  const names = ({ provider, model }) => [provider, model];
  for (const [label, pick, options, expected] of [
    ["null means auto", { provider: null, model: null }, {}, ["claude", undefined]],
    ["auto by name", { provider: "auto", model: "auto" }, {}, ["claude", undefined]],
    ["auto uses the configured model", {}, { providers: { claude: { ...claude, model: "sonnet" } } }, ["claude", "claude-sonnet-5-6"]],
    ["smart routing keeps its own model choice", {}, { providers: { claude: { ...claude, model: "sonnet" } }, smart: true }, ["claude", undefined]],
    ["an older Core does not tell", {}, { providers: { claude: { ...claude, model: "sonnet" } }, smart: null }, ["claude", undefined]],
    ["auto without Claude", {}, { providers: { claude: { ...claude, connected: false }, codex } }, ["codex", "gpt-6.2-sol"]],
    ["auto never guesses", {}, { providers: { codex, ollama } }, [undefined, undefined]],
    ["the project decides auto", {}, { project: { provider: "ollama", model: "qwen3" } }, ["ollama", "qwen3"]],
    ["a caller's pick is ignored", { provider: "ollama", model: "qwen3" }, {}, ["claude", undefined]],
    ["a short Claude name is ignored", { provider: "claude", model: "opus" }, {}, ["claude", undefined]],
  ]) {
    const { status, call } = await submit({ prompt: "x", ...pick }, options);
    assert.equal(status, 200, label);
    assert.deepEqual(names(call.body), expected, label);
  }

  // A session may ask for a listed model, with an effort only where the model has one.
  const asked = await submit({ prompt: "x", model_choice: "claude/opus", effort: "high" });
  assert.deepEqual([asked.status, names(asked.call.body), asked.call.body.effort, asked.call.body.model_choice], [200, ["claude", "claude-opus-5-6"], "high", undefined]);
  const other = await submit({ prompt: "x", model_choice: "codex/gpt-6.2-sol" });
  assert.deepEqual([names(other.call.body), other.call.body.effort], [["codex", "gpt-6.2-sol"], undefined]);
  for (const bad of [{ model_choice: "claude/unknown" }, { model_choice: "claude/haiku", effort: "low" }, { model_choice: "auto", effort: "high" }, { model_choice: "gemini/pro" }]) {
    assert.equal((await submit({ prompt: "x", ...bad })).status, 400, JSON.stringify(bad));
  }

  // Every task of a batch has its own names, and the batch has none.
  const same = await submit({ tasks: [{ prompt: "a" }, { prompt: "b", provider: "claude" }] });
  assert.deepEqual([names(same.call.body), same.call.body.tasks.map(names)],
    [[undefined, undefined], [["claude", undefined], ["claude", undefined]]]);
  const mixed = await submit({ provider: "claude", model: "opus", tasks: [{ prompt: "a" }, { prompt: "b", provider: "ollama", model: "qwen3" }] });
  assert.deepEqual([names(mixed.call.body), mixed.call.body.tasks.map(names)],
    [[undefined, undefined], [["claude", undefined], ["claude", undefined]]]);
});

test("each user's default model starts the sessions that name none", async () => {
  const { api, code, core, documents, env } = setup();
  core.providers = { codex, claude, ollama };
  env.VIBE_CORE_USER_TOKENS = JSON.stringify({ ...JSON.parse(env.VIBE_CORE_USER_TOKENS), "member@example.org": "second" });
  const read = async options => { const { model_choice, effort } = await (await api("default-model", options)).json(); return [model_choice, effort]; };
  const save = (body, options) => api("default-model", { method: "PUT", body, ...options });
  const submit = async (body = {}, options) => {
    core.calls.length = 0;
    const { status } = await api("tasks/submit", { method: "POST", body: { prompt: "x", ...body }, ...options });
    const sent = core.calls.find(row => row.path === "tasks/submit")?.body;
    return [status, sent?.provider, sent?.model, sent?.effort];
  };
  assert.deepEqual(await read(), ["auto", ""]);
  assert.deepEqual(await submit(), [200, "claude", undefined, undefined]);

  assert.equal((await save({ model_choice: "claude/opus", effort: "high" })).status, 200);
  assert.deepEqual(await read(), ["claude/opus", "high"]);
  assert.deepEqual((await (await api("copy?opening=1")).json()).default_model, { model_choice: "claude/opus", effort: "high" });
  const chosen = [200, "claude", "claude-opus-5-6", "high"];
  assert.deepEqual(await submit(), chosen);
  // What older apps send still names no model.
  assert.deepEqual(await submit({ model_choice: null, effort: null }), chosen);
  assert.deepEqual(await submit({ effort: "" }), chosen);
  // The choice of one session wins, also Automatic, and the effort of the default never joins another model.
  assert.deepEqual(await submit({ model_choice: "auto" }), [200, "claude", undefined, undefined]);
  assert.deepEqual(await submit({ model_choice: "codex/gpt-6.2-sol" }), [200, "codex", "gpt-6.2-sol", undefined]);
  assert.deepEqual(await submit({ tasks: [{ prompt: "a" }] }).then(([status]) => status), 200);
  assert.deepEqual(core.calls.find(row => row.path === "tasks/submit").body.tasks.map(task => [task.model, task.effort]), [["claude-opus-5-6", "high"]]);

  // It belongs to one account and is still there after a restart.
  const member = { as: "member@example.org" };
  assert.deepEqual(await read(member), ["auto", ""]);
  const next = setup({ document: documents.document.text, details: documents.details.text });
  assert.equal((await (await next.api("default-model")).json()).model_choice, "claude/opus");

  // A refused change keeps the saved one.
  for (const body of [{}, { effort: "" }, { effort: "high" }, { model_choice: "claude/unknown" }, { model_choice: "claude/haiku", effort: "low" }, { model_choice: "auto", email: "x" }]) {
    assert.equal((await save(body)).status, 400, JSON.stringify(body));
  }
  assert.equal(await code("default-model", { method: "PUT", body: { model_choice: "auto" }, headers: { origin: "https://other.example.org" } }), "cross_site");
  assert.deepEqual(await read(), ["claude/opus", "high"]);

  // Without a machine for the default nothing starts on another model. A model that is no longer listed counts as Automatic.
  core.providers = { codex, claude: { ...claude, connected: false } };
  assert.equal(await code("tasks/submit", { method: "POST", body: { prompt: "x" } }), "model_unavailable");
  core.providers = { codex, claude };
  const old = JSON.parse(documents.document.text);
  old.accounts["owner@example.org"].default_model = { model_choice: "claude/retired", effort: "high" };
  const later = setup({ document: JSON.stringify(old), details: documents.details.text });
  assert.equal((await (await later.api("default-model")).json()).model_choice, "auto");

  assert.equal((await save({ model_choice: "auto" })).status, 200);
  assert.deepEqual(await submit(), [200, "claude", undefined, undefined]);
});

test("follow-ups send only their own text to Core", async () => {
  const { api, core } = setup();
  core.jobs = [{ task_id: "a", status: "needs_human", prompt: "A", resolved: { provider: "claude", model: "claude-sonnet-5-6" } }];
  for (const [path, body] of [["/append", { text: "more" }], ["/answer", { answer: "yes" }], ["/stop", {}], ["/resume", {}]]) {
    assert.equal((await api("jobs/a" + path + "?project=default", { method: "POST", body })).status, 200, path);
    assert.deepEqual(core.calls.find(row => row.path === "jobs/a" + path).body, body, path);
  }
  assert.equal((await api("jobs/a/append", { method: "POST", body: { text: "x", provider: "claude" } })).status, 400);
});

test("a saved row without details is read again", async () => {
  const { api, core, documents } = setup();
  const settle = async () => { for (let turn = 0; turn < 50; turn++) await tick(); };
  await api("state");
  await settle();
  const saved = JSON.parse(documents.details.text);
  const row = saved.accounts["owner@example.org"]["jobs/default/a"];
  assert.equal(row.data.patch, "+line");
  saved.accounts["owner@example.org"]["jobs/default/a"] = { version: row.version };
  const next = setup({ document: documents.document.text, details: JSON.stringify(saved) });
  await next.api("state");
  await settle();
  assert.equal(JSON.parse(next.documents.details.text).accounts["owner@example.org"]["jobs/default/a"].data.patch, "+line");
});

test("the detail copy tries again after a transient error", async () => {
  const { api, core, documents } = setup();
  const poll = async () => { await api("state"); for (let turn = 0; turn < 50; turn++) await tick(); };
  core.failing = new Set(["jobs/a"]);
  await poll();
  assert.doesNotMatch(documents.details.text ?? "", /blocked|\+line/);
  core.failing.clear();
  await poll();
  assert.match(documents.details.text, /\+line/);
});

// Counts what is written to a document and holds each save until the test lets it end.
function slow(document) {
  const saves = { texts: [], held: [], end: () => saves.held.splice(0).forEach(resolve => resolve()) };
  const { write } = document;
  document.write = function (changes) { write.call(this, changes); saves.texts.push(JSON.parse(this.text)); };
  document.flush = () => saves.texts.length ? new Promise(resolve => saves.held.push(resolve)) : Promise.resolve();
  return saves;
}
const { save: later } = catalog("codingPolicy");
const saved = saves => saves.texts.at(-1).accounts["owner@example.org"];

test("a read answers before its copy is saved, and one save holds every change", async () => {
  const held = [], { api, core, documents } = setup({}, { waitUntil: promise => held.push(promise) });
  core.jobs[0].status = "running";
  await migrate(api);
  const saves = slow(documents.document), details = slow(documents.details);
  core.jobs.push({ id: "b", task_id: "b", status: "running", prompt: "B" });
  const jobs = await (await api("state")).json();
  assert.deepEqual(jobs.jobs.map(job => job.created_at !== null), [true, true], "the answer already knows the new session");
  core.jobs[0] = { ...core.jobs[0], status: "review" };
  assert.equal((await (await api("jobs/a")).json()).patch, "+line");
  assert.deepEqual([saves.texts.length, details.texts.length], [0, 0], "no answer waited for a save");
  assert.equal(held.length, 2, "a Worker stays until the saves have ended");
  await sleep(later + 100);
  assert.deepEqual([saves.texts.length, details.texts.length], [1, 1]);
  assert.equal(saved(details)["jobs/default/a"].data.patch, "+line");
  assert.deepEqual(Object.keys(saved(saves).records).filter(key => key.startsWith("jobs/")), ["jobs/default/a", "jobs/default/b"]);
  // A change during a save follows it. Without a change nothing is saved.
  core.jobs[1] = { ...core.jobs[1], status: "review" };
  assert.equal((await api("state")).status, 200);
  await sleep(later + 100);
  assert.equal(saves.texts.length, 1, "one save at a time");
  saves.end();
  await sleep(later + 100);
  assert.deepEqual([saves.texts.length, saved(saves).records["jobs/default/b"].status], [2, "review"]);
  saves.end();
  assert.equal((await api("state")).status, 200);
  await sleep(later + 100);
  assert.equal(saves.texts.length, 2);
});

test("opening a session with files is no change of its record", async () => {
  const { api, core, documents } = setup();
  core.jobs[0].attachments = [{ name: "plan.png" }];
  await migrate(api);
  // Core lists sessions without their files.
  const { attachments, ...listed } = core.jobs[0];
  const open = () => { core.jobs = [{ ...listed, attachments }]; return api("jobs/a"); };
  const list = () => { core.jobs = [listed]; return api("state"); };
  await list();
  assert.deepEqual((await (await open()).json()).attachments, attachments);
  await sleep(later + 100);
  const saves = slow(documents.document);
  for (const read of [list, open, list, open]) assert.equal((await read()).status, 200);
  await sleep(later + 100);
  assert.equal(saves.texts.length, 0);
  core.down = true;
  assert.deepEqual((await (await api("copy?job=a")).json()).job.attachments, attachments);
});

test("the copy keeps the files of a session that is not finished", async () => {
  const { api, core } = setup();
  await migrate(api);
  const attachments = [{ name: "plan.png" }], [job] = core.jobs;
  for (const status of ["waiting", "running", "needs_human"]) {
    core.jobs = [{ ...job, status, attachments }];
    assert.equal((await api("jobs/a")).status, 200);
    core.jobs = [{ ...job, status }];
    assert.equal((await api("state")).status, 200);
    core.down = true;
    assert.deepEqual((await (await api("copy?job=a")).json()).job.attachments, attachments, status);
    core.down = false;
  }
  // The answer for one job is complete, so without files it has none.
  assert.equal((await api("jobs/a")).status, 200);
  core.down = true;
  assert.equal((await (await api("copy?job=a")).json()).job.attachments, undefined);
});

test("a result that changes before its save counts once towards the limit", async () => {
  const { api, core, documents } = setup();
  await migrate(api);
  const { detail, details } = catalog("codingPolicy"), saves = slow(documents.details);
  const patch = "x".repeat(detail - 1000);
  for (let version = 2; version < 4 + details / detail; version++) {
    core.jobs[0] = { ...core.jobs[0], review: { version }, patch };
    assert.equal((await api("jobs/a")).status, 200);
  }
  assert.equal(saves.texts.length, 0, "all of it is still unsaved");
  await sleep(later + 100);
  assert.equal(saved(saves)["jobs/default/a"].data?.patch.length, patch.length);
  saves.end();
});

test("a write is confirmed only after its save, which holds the earlier reads", async () => {
  const { api, core, documents } = setup();
  await migrate(api);
  const saves = slow(documents.document);
  core.jobs.push({ id: "b", task_id: "b", status: "running", prompt: "B" });
  await api("state");
  let confirmed = false;
  const archiving = api("jobs/a/archive", { method: "POST", body: {} }).then(response => { confirmed = true; return response.status; });
  while (!saves.held.length) await tick();
  for (let turn = 0; turn < 20; turn++) await tick();
  assert.deepEqual([confirmed, saves.texts.length], [false, 1]);
  assert.ok(saved(saves).archived["default/a"] && saved(saves).records["jobs/default/b"]);
  saves.end();
  assert.equal(await archiving, 200);
  await sleep(later + 100);
  assert.equal(saves.texts.length, 1, "nothing is left to save");
});

test("a failed save of a read is reported once and the next change is saved again", async () => {
  const { api, core, documents } = setup();
  await migrate(api);
  const { write } = documents.document, errors = [], { error } = console;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    documents.document.write = () => { throw new Error("disk full"); };
    core.jobs[0] = { ...core.jobs[0], status: "running" };
    assert.equal((await api("state")).status, 200);
    await sleep(2 * later + 100);
    assert.deepEqual(errors, ["Blasto Vibe coding copy: disk full"]);
    assert.equal((await api("jobs/a/archive", { method: "POST", body: {} })).status, 500, "a write says that it failed");
    assert.equal((await (await api("state")).json()).jobs.length, 1, "and changes nothing");
  } finally { console.error = error; }
  documents.document.write = write;
  core.jobs[0] = { ...core.jobs[0], status: "review" };
  await api("state");
  await sleep(later + 100);
  assert.equal(JSON.parse(documents.document.text).accounts["owner@example.org"].records["jobs/default/a"].status, "review");
});
