import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { accounts, digest } from "./accounts.mjs";
import { createCoding } from "./coding.mjs";
import { botsChatJob, codingJobs, codingView, jobCounts, stampJobs } from "../blasto/coding-jobs.mjs";
import { notConnected } from "../website/public/vibe/repo-picker.mjs";
import { readFileSync } from "node:fs";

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
    nodes: [],
  };
  async function send(url, init) {
    if (url.hostname === "api.github.com") return core.github(url, init);
    if (core.down) throw new Error("offline");
    if (core.suspended) return Response.json({ code: "LICENSE_SUSPENDED", renewUrl: "https://blasto.dev/renew" }, { status: 402 });
    if (core.refusal) return Response.json(core.refusal.body, { status: core.refusal.status });
    const path = url.pathname.slice("/api/".length);
    core.calls.push({ path, query: Object.fromEntries(url.searchParams), method: init.method, body: init.body && JSON.parse(init.body), token: init.headers.Authorization,
      route: [init.headers["X-Blasto-Provider"], init.headers["X-Blasto-Model"]] });
    if (core.failing?.has(path)) return Response.json({}, { status: 500 });
    if (core.blocked?.has(path) && init.method === "GET") {
      return Response.json({ ok: false, api_version: "v1", code: "safety_blocked", error: "private reason" }, { status: 403 });
    }
    const custom = core.answer?.(path, init, init.body && JSON.parse(init.body));
    if (custom) return custom;
    if (path === "projects") {
      return Response.json({ projects: core.projects, active_project: "default", providers: core.providers ?? {} });
    }
    if (path === "connections" && core.connections) return Response.json({ connections: core.connections });
    if (path === "ai/models" && core.smart !== undefined) return Response.json({ auto_model_selection: core.smart });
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
      return job ? Response.json({ ...job, patch: "+line" }) : Response.json({ error: "missing" }, { status: 404 });
    }
    if (path.startsWith("jobs/") && path.endsWith("/delete") && init.method === "POST") {
      const id = path.slice(5, -7).split("?")[0];
      core.jobs = core.jobs.filter(row => row.task_id !== id && row.id !== id);
      return Response.json({ ok: true });
    }
    if (init.method === "POST" || init.method === "DELETE") return Response.json({ ok: true });
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  const documents = { document: memory(), details: memory() };
  const clock = {};
  const { handle } = createCoding({ env, database, send, now: () => clock.now ?? Date.now(), coding: documents });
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

// Core and GitHub as far as a new project needs them. fail(path, method) can answer first, or lose the answer after the change.
function startSetup() {
  const state = setup();
  const { core } = state;
  core.repos = ["team/booking-page"];
  core.connections = [{ id: "g0", provider: "github", account_label: "hub", is_default: true, projects: ["*"], source: "connectors" },
    { id: "g1", provider: "github", account_label: "casey", is_default: false, projects: ["*"] }];
  core.answer = (path, init, body) => {
    const failure = core.fail?.(path, init.method, body);
    if (failure instanceof Response) return failure;
    let reply;
    if (path === "github/repos") {
      if (init.method === "GET") reply = Response.json(core.repos.map(full_name => ({ full_name })));
      else {
        const full_name = (body.org || "casey") + "/" + body.name;
        if (core.repos.includes(full_name)) return Response.json({ error: "exists", code: "name_taken" }, { status: 422 });
        core.repos.push(full_name);
        reply = Response.json({ full_name, repo: { full_name } }, { status: 201 });
      }
    }
    if (path === "projects" && init.method === "POST") {
      if (core.projects.some(row => row.id === body.id)) return Response.json({}, { status: 409 });
      core.projects.push(body);
      reply = Response.json(body);
    }
    if (failure === "lost") throw new Error("connection lost");
    return reply;
  };
  const start = async (body, options) => {
    const response = await state.api("projects/start", { method: "POST", body, ...options });
    return { status: response.status, ...await response.json() };
  };
  const writes = () => core.calls.filter(call => call.method === "POST" && ["github/repos", "projects"].includes(call.path));
  return { ...state, start, writes };
}

test("a description becomes a private repository and a project that uses it", async () => {
  const { api, start, writes, core } = startSetup();
  const page = await (await api("projects/start")).json();
  // Machines never receive an account from Connectors, so a new project cannot live there.
  assert.deepEqual(page.account, { id: "g1", account_label: "casey" });
  assert.deepEqual(page.services.map(row => row.id), ["github"]);
  const idea = "I want to make a booking page for my café";
  const made = await start({ attempt: "a1", idea });
  assert.deepEqual([made.status, made.project, made.name, made.repo, made.created],
    [200, "booking-page-cafe", "Booking page café", "casey/booking-page-cafe", true]);
  const [repo, project] = writes().map(call => call.body);
  assert.deepEqual([repo.name, repo.private, repo.auto_init, repo.account_id], ["booking-page-cafe", true, true, "g1"]);
  assert.deepEqual(project, { id: "booking-page-cafe", name: "Booking page café", repos: [made.repo], primary_repo: made.repo });
  // The same start again answers the same project and makes nothing.
  assert.equal((await start({ attempt: "a1", idea })).project, made.project);
  assert.equal(writes().length, 2);
  // Another start with the same words gets names of its own.
  const second = await start({ attempt: "a2", idea });
  assert.deepEqual([second.project, second.repo], ["booking-page-cafe-2", "casey/booking-page-cafe-2"]);
  // Going back to the first one still finds it, as with two tabs or a late retry.
  assert.deepEqual([(await start({ attempt: "a1", idea })).project, writes().length], [made.project, 4]);
  // A repository that is already there is used as it is, under the typed name.
  const existing = await start({ attempt: "a3", idea, name: "Bookings", repo: "team/booking-page" });
  assert.deepEqual([existing.project, existing.repo, existing.created], ["bookings", "team/booking-page", false]);
  assert.equal(core.repos.length, 3);
  core.connections.pop();
  assert.equal((await start({ attempt: "a4", idea })).code, "github_not_connected");
});

test("a start continues where the connection broke", async () => {
  const { start, writes, core } = startSetup();
  const body = { attempt: "a1", idea: "A recipe box" };
  // GitHub makes the repository, but the answer never arrives.
  core.fail = (path, method) => path === "github/repos" && method === "POST" ? "lost" : undefined;
  assert.deepEqual(Object.values(await start(body)).slice(0, 1), [502]);
  assert.deepEqual(core.repos, ["team/booking-page", "casey/recipe-box"]);
  // Then Core saves the project, and that answer is lost too.
  core.fail = (path, method) => path === "projects" && method === "POST" ? "lost" : undefined;
  assert.equal((await start(body)).code, "unconfirmed");
  core.fail = undefined;
  const made = await start(body);
  assert.deepEqual([made.project, made.repo], ["recipe-box", "casey/recipe-box"]);
  assert.equal(core.repos.length, 2);
  assert.equal(core.projects.filter(row => row.id.startsWith("recipe")).length, 1);
  assert.equal(writes().length, 2);
});

test("a start picks another name when one is taken, and says plainly what only the user can change", async () => {
  const { api, start, core, code } = startSetup();
  // Another person of the organization takes the name between the look and the change.
  let raced = false;
  core.fail = (path, method, body) => {
    if (path === "github/repos" && method === "POST" && !raced) {
      raced = true;
      core.repos.push(body.org + "/" + body.name);
    }
  };
  const made = await start({ attempt: "a1", idea: "A recipe box", org: "team" });
  assert.deepEqual([made.repo, made.project], ["team/recipe-box-2", "recipe-box"]);
  for (const [status, answer, expected, text] of [[403, "github_org_blocked", 403, /owner to approve/], [401, "github_sign_in_ended", 409, /Connect GitHub again/],
    [403, "github_not_connected", 403, /Connect GitHub first/]]) {
    core.fail = (path, method) => path === "github/repos" && method === "POST" ? Response.json({ error: "raw", code: answer }, { status }) : undefined;
    const refused = await start({ attempt: answer, idea: "A quiz" });
    assert.deepEqual([refused.status, refused.code], [expected, answer]);
    assert.match(refused.error, text);
  }
  // After a refusal the same start goes on, also with a new name.
  core.fail = undefined;
  assert.equal((await start({ attempt: "github_org_blocked", idea: "A quiz", name: "Trivia night" })).project, "trivia-night");
  assert.equal((await start({ attempt: "a9", idea: " " })).code, "invalid_request");
  assert.equal((await start({ attempt: "a9", idea: "x", owner_user_id: "other" })).code, "invalid_request");
  assert.equal((await start({ attempt: "a9", idea: "x" }, { as: "bot@example.org" })).code, "bot_account");
  assert.equal(await code("projects/start", { method: "POST", body: { attempt: "a9", idea: "x" }, headers: { origin: "https://other.example.org" } }), "cross_site");
  const spanish = await (await api("projects/start", { method: "POST", body: { attempt: "a10", idea: "crear una app" }, headers: { "accept-language": "es" } })).json();
  assert.equal(spanish.name, "Mi proyecto");
});

test("a sign-in with a code reaches the page without keys or credentials", async () => {
  const { api, code, core } = startSetup();
  const post = { method: "POST", body: {} };
  let reply = { user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device", expires_in: 899, interval: 5 };
  core.answer = path => path.startsWith("connections/device/github") ? Response.json(reply) : undefined;
  assert.deepEqual(await (await api("connections/device/github", post)).json(), reply);
  assert.deepEqual(core.calls.find(call => call.path === "connections/device/github").body, { is_default: true });
  reply = { status: "pending", interval: 5 };
  assert.equal((await (await api("connections/device/github/poll", post)).json()).status, "pending");
  reply = { status: "connected", account: { id: "g2", account_label: "casey", masked_preview: { GITHUB_TOKEN: "****oken" }, projects: ["*"] } };
  const { status, account } = await (await api("connections/device/github/poll", post)).json();
  assert.deepEqual([status, account], ["connected", { id: "g2", account_label: "casey" }]);
  // An older Blasto Core does not know the route.
  core.answer = () => Response.json({}, { status: 404 });
  assert.equal(await code("connections/device/github", post), "device_unavailable");
  assert.equal(await code("connections/device/gitlab", post), "not_found");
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
  assert.equal(found[0].for_jobs, true);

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

test("a suspended Core license is reported as 402 with its renewal link", async () => {
  const { api, core } = setup();
  core.suspended = true;
  for (const [path, options] of [["projects"], ["copy"], ["jobs/a/stop", { method: "POST", body: {} }]]) {
    const response = await api(path, options);
    const { code, renewUrl } = await response.json();
    assert.deepEqual([response.status, code, renewUrl], [402, "LICENSE_SUSPENDED", "https://blasto.dev/renew"], path);
  }
});

test("Core Safety refusals keep their status, code and own message", async () => {
  const { api, core } = setup();
  const submit = { method: "POST", body: { prompt: "x" } };
  const read = async (path, options, language = "en") => {
    const response = await api(path, { ...options, headers: { "accept-language": language } });
    return [response.status, await response.json()];
  };
  await migrate(api);
  core.refusal = { status: 403, body: { ok: false, api_version: "v1", code: "safety_blocked", error: "private reason",
    category: "S1", decision_id: "d1" } };
  for (const [path, options] of [["tasks/submit", submit], ["jobs/a"]]) {
    assert.deepEqual(await read(path, options), [403, { ok: false, api_version: "v1", code: "safety_blocked",
      error: "Blasto Core Safety blocked this request." }], path);
  }
  assert.equal((await read("tasks/submit", submit, "es"))[1].error, "Blasto Core Safety bloqueó esta solicitud.");

  core.refusal = { status: 503, body: { error: "Safety check or upstream unavailable, please try again" } };
  for (const [path, options] of [["tasks/submit", submit], ["state"]]) {
    assert.deepEqual(await read(path, options), [503, { ok: false, api_version: "v1", code: "safety_unavailable",
      error: "Blasto Core Safety is unavailable right now. Try again soon." }], path);
  }
  assert.equal((await read("state", {}, "es"))[1].error,
    "Blasto Core Safety no está disponible en este momento. Inténtelo de nuevo pronto.");
  const [status, copy] = await read("copy");
  assert.deepEqual([status, copy.online, copy.jobs.length], [200, false, 1]);

  // Any other 503 is still an unreachable Core or an unconfirmed change.
  core.refusal = { status: 503, body: { error: "Service unavailable" } };
  assert.deepEqual((await read("tasks/submit", submit)).map(item => item.code ?? item), [502, "unconfirmed"]);
  assert.deepEqual((await read("state")).map(item => item.code ?? item), [502, "core_unavailable"]);
  core.refusal = { status: 409, body: { ok: false, api_version: "v1", code: "paused" } };
  assert.deepEqual((await read("tasks/submit", submit)).map(item => item.code ?? item), [409, "paused"]);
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
  assert.equal((await status("other/hidden")).spec_status, "unknown");
  assert.equal(reads.length, 0);
  const absent = await status("team/sample");
  assert.equal(absent.spec_status, "missing");
  assert.equal(absent.blasto_status, "present");
  tree.push({ type: "blob", path: "spec/service.blastospec", sha: "abc" });
  assert.equal((await status("team/sample")).spec_status, "present");
  await post("tasks/submit", { repo: "team/sample", spec: "Add checkout" });
  const body = core.calls.find(row => row.path === "tasks/submit").body;
  assert.match(body.spec, /Add checkout.*Preserve orders/s);
  assert.match(body.spec, /GET .*orders/);
  core.github = () => Response.error();
  assert.equal((await status("team/sample")).spec_status, "unknown");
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

  await post("jobs/a/archive");
  assert.equal((await post("jobs/a/delete")).status, 200);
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

test("new jobs name the resolved provider and model in the headers and the body", async () => {
  const submit = async (body, { providers = { codex, claude, ollama }, project = {}, smart = false, headers } = {}) => {
    const { api, core } = setup();
    Object.assign(core, { providers, smart });
    Object.assign(core.projects[0], project);
    const response = await api("tasks/submit", { method: "POST", body, headers });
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
    ["a short Claude name", { provider: "claude", model: "opus" }, {}, ["claude", "claude-opus-5-6"]],
    ["an explicit pick", { provider: "ollama", model: "qwen3" }, {}, ["ollama", "qwen3"]],
  ]) {
    const { status, call } = await submit({ prompt: "x", ...pick }, options);
    assert.equal(status, 200, label);
    assert.deepEqual(call.route, expected, label);
    assert.deepEqual(names(call.body), expected, label);
  }

  // The browser cannot claim a model for a job that runs elsewhere.
  const forged = await submit({ prompt: "x", provider: "ollama", model: "qwen3" },
    { headers: { "x-blasto-provider": "claude", "x-blasto-model": "claude-opus-5-6" } });
  assert.deepEqual(forged.call.route, ["ollama", "qwen3"]);
  assert.equal((await submit({ prompt: "x", provider: ["claude"] })).status, 400);

  const same = await submit({ tasks: [{ prompt: "a" }, { prompt: "b", provider: "claude" }] });
  assert.deepEqual([same.call.route, names(same.call.body), same.call.body.tasks.map(names)],
    [["claude", undefined], ["claude", undefined], [["claude", undefined], ["claude", undefined]]]);
  // Core Safety reads only the top of a batch, so a mixed one must not name a frontier model there.
  const mixed = await submit({ provider: "claude", model: "opus", tasks: [{ prompt: "a" }, { prompt: "b", provider: "ollama", model: "qwen3" }] });
  assert.deepEqual([mixed.call.route, names(mixed.call.body), mixed.call.body.tasks.map(names)],
    [[undefined, undefined], [undefined, undefined], [["claude", "claude-opus-5-6"], ["ollama", "qwen3"]]]);
});

test("follow-ups and job reads name the model that Core resolved", async () => {
  const { api, core } = setup();
  const auto = { provider: null, model: null };
  core.jobs = [
    { task_id: "a", status: "needs_human", prompt: "A", ...auto, resolved: { provider: "claude", model: "claude-sonnet-5-6" } },
    { task_id: "short", status: "waiting", prompt: "B", ...auto, resolved: { provider: "claude", model: "sonnet" } },
    { task_id: "plain", status: "waiting", prompt: "C", ...auto, resolved: { provider: "claude", model: "default" } },
    { task_id: "ran", status: "review", prompt: "D", provider: "claude", model: null, result_provider: "codex", result_model: "gpt-6.2-sol" },
    { task_id: "local", status: "waiting", prompt: "E", provider: "ollama", model: "qwen3", resolved: { provider: "ollama", model: "qwen3" } },
    { task_id: "unknown", status: "waiting", prompt: "F", provider: "auto", model: "auto" },
  ];
  const expected = { a: ["claude", "claude-sonnet-5-6"], short: ["claude", "claude-sonnet"], plain: ["claude", undefined],
    ran: ["codex", "gpt-6.2-sol"], local: ["ollama", "qwen3"], unknown: [undefined, undefined] };
  // The first request for a job that Vibe has not seen looks it up first.
  for (const [id, route] of Object.entries(expected)) {
    for (const [path, body] of [["", undefined], ["/append", { text: "more" }], ["/answer", { answer: "yes" }], ["/stop", {}], ["/resume", {}]]) {
      core.calls.length = 0;
      const response = await api("jobs/" + id + path + "?project=default", { method: body ? "POST" : "GET", body });
      assert.equal(response.status, 200, id + path);
      const call = core.calls.find(row => row.path === "jobs/" + id + path);
      assert.deepEqual(call.route, route, id + path);
      if (path === "/append" || path === "/answer") {
        assert.deepEqual(call.body, { ...body, ...JSON.parse(JSON.stringify({ provider: route[0], model: route[1] })) }, id + path);
      } else assert.deepEqual(call.body, body, id + path);
    }
  }
  core.calls.length = 0;
  await api("jobs/local/delete", { method: "POST", body: {} });
  assert.deepEqual(core.calls.find(row => row.path === "jobs/local/delete").route, ["ollama", "qwen3"]);
  assert.equal((await api("jobs/a/append", { method: "POST", body: { text: "x", provider: "claude" } })).status, 400);
});

test("the detail copy reads a blocked job once and still copies the others", async () => {
  const { api, core, documents } = setup();
  const resolved = { provider: "claude", model: "claude-opus-5-6" };
  core.jobs = ["a", "b"].map(id => ({ task_id: id, status: "review", prompt: id, resolved }));
  core.blocked = new Set(["jobs/a"]);
  const settle = async () => { for (let turn = 0; turn < 50; turn++) await tick(); };
  const poll = async () => { assert.equal((await api("state")).status, 200); await settle(); };
  const reads = id => core.calls.filter(call => call.path === "jobs/" + id && call.method === "GET" && call.token === "Bearer personal");
  const rows = () => JSON.parse(documents.details.text).accounts["owner@example.org"];
  for (let turn = 0; turn < 5; turn++) await poll();
  assert.deepEqual([reads("a").length, reads("b").length], [1, 1]);
  assert.deepEqual(reads("a")[0].route, ["claude", "claude-opus-5-6"]);
  assert.equal(rows()["jobs/default/a"].blocked, true);
  assert.equal(rows()["jobs/default/b"].data.patch, "+line");
  assert.equal((await (await api("status")).json()).migration.pending_details, 0);

  // A new turn changes the job in Core, which allows one more read.
  core.jobs[0] = { ...core.jobs[0], status: "completed" };
  for (let turn = 0; turn < 3; turn++) await poll();
  assert.equal(reads("a").length, 2);

  // A retry by a person goes through, and its details replace the mark.
  assert.equal((await api("jobs/a")).status, 403);
  core.blocked.clear();
  assert.equal((await api("jobs/a")).status, 200);
  assert.equal(rows()["jobs/default/a"].data.patch, "+line");

  // A gateway that names the block only in its text gets the same answer. Other refusals keep their code.
  core.refusal = { status: 403, body: { error: "safety_blocked: policy" } };
  assert.equal((await (await api("jobs/a")).json()).code, "safety_blocked");
  core.refusal = { status: 403, body: { error: "Forbidden" } };
  assert.equal((await (await api("jobs/a")).json()).code, "forbidden");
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
