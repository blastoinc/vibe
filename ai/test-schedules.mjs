import assert from "node:assert/strict";
import test from "node:test";
import { accounts, digest } from "./accounts.mjs";
import { createVibeHandler } from "./vibe-server.mjs";
import { triggerLabel } from "../website/public/vibe/schedules.mjs";

const owner = "alex@example.org", other = "sam@example.org";
const base = "/api/v1/schedules";
const preset = { preset: "daily_bug_review", timezone: "America/New_York" };
const ok = (fields, status = 200) => Response.json({ ok: true, api_version: "v1", ...fields }, { status });

async function workspace() {
  const database = accounts(null, Date.now);
  for (const email of [owner, other]) {
    database.state.users.push({ email, verified: true });
    database.state.sessions.push({ email, hash: digest(email), expires: Date.now() + 60000 });
  }
  const env = { CORE_URL: "https://core.example.org", CORE_API_TOKEN: "service",
    VIBE_CORE_USER_TOKENS: JSON.stringify({ [owner]: "personal" }) };
  const capabilities = { schedules: true, schedules_api_version: "v1" };
  const calls = [], replies = [];
  const handler = createVibeHandler(null, { database, env, async send(url, init) {
    if (url.pathname === "/api/capabilities") return Response.json({ capabilities });
    if (url.pathname === "/api/state" || url.pathname === "/api/setup/walkthrough/progress") {
      return Response.json({ ok: true });
    }
    calls.push({ url, ...init, body: init.body && JSON.parse(init.body) });
    const reply = replies.shift();
    return typeof reply === "function" ? reply(calls.at(-1)) : reply;
  } });
  async function api(url, method = "GET", body, expected = 200, email = owner, headers = {}) {
    let status = 200, data;
    await handler({ method, url: "/api/" + url,
      headers: { authorization: "Bearer " + email, "x-blasto-user-id": other, ...headers },
      async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); },
    }, {
      setHeader() {}, writeHead(code) { status = code; }, end(value) { data = JSON.parse(value); },
    });
    assert.equal(status, expected, method + " " + url + " " + JSON.stringify(data));
    return data;
  }
  const { project } = await api("projects", "POST", { name: "Shop", repo: "blastoinc/shop" });
  const path = "projects/" + project.id + "/schedules";
  const source = { kind: "vibe", repo: project.repo, vibe_project_id: project.id };
  const schedule = { id: "s1", name: "Review", owner_user_id: owner, source, status: "active", project: "default",
    task: { prompt: "Review", repo: project.repo, kind: "research", labels: ["review"] },
    trigger: { kind: "interval", every_seconds: 600 }, last_run: null };
  return { api, path, project, schedule, source, calls, replies, capabilities, database, env };
}

test("Core Safety refusals of a schedule keep their status and message", async () => {
  const { api, path, replies } = await workspace();
  const headers = { "accept-language": "en" };
  replies.push(Response.json({ ok: false, api_version: "v1", code: "safety_blocked", error: "private" }, { status: 403 }),
    Response.json({ error: "Safety check or upstream unavailable, please try again" }, { status: 503 }),
    Response.json({ error: "Service unavailable" }, { status: 503 }));
  const blocked = await api(path, "POST", preset, 403, owner, headers);
  assert.deepEqual([blocked.code, blocked.error], ["safety_blocked", "Blasto Core Safety blocked this request."]);
  const outage = await api(path, "POST", preset, 503, owner, headers);
  assert.deepEqual([outage.code, outage.error],
    ["safety_unavailable", "Blasto Core Safety is unavailable right now. Try again soon."]);
  assert.equal((await api(path, "POST", preset, 503, owner, headers)).code, "unavailable");
});

test("preset, delegated identity, partial edits, pause, resume, run and delete", async () => {
  const { api, path, schedule, source, calls, replies, project } = await workspace();
  assert.equal(project.owner_user_id, owner);
  assert.equal((await api("capabilities")).capabilities.schedules_api_version, "v1");
  replies.push(({ body }) => ok({ schedule: { ...schedule, ...body } }, 201));
  const result = await api(path, "POST", { ...preset, source: { kind: "bots" }, project: "fake",
    owner_user_id: other, user_id: other }, 201);
  assert.equal(result.schedule.name, "Daily bug review");
  assert.deepEqual(result.schedule.trigger, { kind: "daily", time: "09:00", timezone: preset.timezone });
  assert.match(result.schedule.task.prompt, /bugs/);
  assert.equal(result.schedule.task.kind, "research");
  assert.equal(result.schedule.task.repo, project.repo);
  assert.deepEqual(calls[0].body.source, source);
  assert.deepEqual(Object.keys(calls[0].body).sort(), ["name", "source", "task", "trigger"]);
  assert.equal(calls[0].url.pathname, base);
  const item = path + "/s1";
  const trigger = { kind: "interval", every_minutes: 30 };
  replies.push(ok({ schedule }), ({ body }) => ok({ schedule: { ...schedule, ...body } }));
  await api(item, "PATCH", { prompt: "Check", repo: "blastoinc/vibe", name: "New", trigger });
  assert.deepEqual(calls.at(-1).body, { name: "New", trigger,
    source: { ...source, repo: "blastoinc/vibe" }, task: { ...schedule.task, repo: "blastoinc/vibe", prompt: "Check" } });
  assert.equal(calls.at(-1).method, "PATCH");
  for (const action of ["pause", "resume", "run"]) {
    const run = action === "run" ? { schedule_id: schedule.id, run_id: "r", status: "submitted" } : undefined;
    replies.push(ok({ schedule }), ok({ schedule: { ...schedule, status: action === "pause" ? "paused" : "active" }, run }));
    const data = await api(item + "/" + action, "POST", {});
    assert.deepEqual(data.run, run);
    assert.equal(data.schedule.status, action === "pause" ? "paused" : "active");
    assert.equal(calls.at(-1).url.pathname, base + "/s1/" + action);
  }
  replies.push(ok({ schedule }), ok({ deleted: true, id: "s1" }));
  assert.equal((await api(item, "DELETE")).deleted, true);
  assert.equal(calls.at(-1).method, "DELETE");
  for (const call of calls) {
    assert.equal(call.url.origin, "https://core.example.org");
    assert.equal(call.headers.Authorization, "Bearer service");
    assert.equal(call.headers["X-Blasto-User-Id"], owner);
    assert.equal(call.redirect, "error");
  }
});

test("project and history refresh findings from matching Core jobs only", async () => {
  const { api, path, schedule, calls, replies, source } = await workspace();
  const run = { run_id: "r", schedule_id: "s1", started_at: "2026-12-23T15:00:00Z", job_id: "job", status: "submitted" };
  schedule.last_run = run;
  const job = { task_id: "job", status: "review", schedule_id: "s1", schedule_run_id: "r", owner_user_id: owner,
    source_context: source, report: "Null access on line 5", patch: "private" };
  replies.push(ok({ schedules: [schedule] }), Response.json(job));
  const data = await api(path);
  assert.equal(calls[0].url.searchParams.get("vibe_project_id"), source.vibe_project_id);
  assert.equal(calls[1].url.pathname + calls[1].url.search, "/api/jobs/job?project=default");
  assert.equal(calls[1].headers["X-Blasto-Provider"], undefined);
  assert.deepEqual(data.runs, [{ ...run, findings: job.report, job_status: "review" }]);
  for (const change of [{ report: "Updated" }, { owner_user_id: other }, { schedule_id: "wrong" },
    { schedule_run_id: "wrong" }, { source_context: { kind: "vibe", vibe_project_id: "wrong" } }]) {
    replies.push(ok({ schedule }), ok({ runs: [run, { ...run, schedule_id: "wrong" }] }), Response.json({ ...job, ...change }));
    const history = await api(path + "/s1/runs");
    assert.equal(history.runs.length, 1);
    assert.equal(history.runs[0].findings, change.report);
    assert.equal(calls.at(-2).url.pathname, base + "/s1/runs");
  }
});

test("findings name the model of their own run, never the edited schedule", async () => {
  const { api, path, schedule, calls, replies, source } = await workspace();
  const routes = {
    old: [{}, undefined, undefined],
    auto: [{ provider: "auto", model: "default" }, undefined, undefined],
    asked: [{ provider: "claude", model: "sonnet" }, "claude", "claude-sonnet"],
    provider: [{ provider: "ollama" }, "ollama", undefined],
    resolved: [{ provider: "auto", resolved: { provider: "claude", model: "claude-opus-5-6" } }, "claude", "claude-opus-5-6"],
  };
  const runs = Object.entries(routes).map(([id, [fields]]) => ({ run_id: id, schedule_id: "s1", job_id: id,
    started_at: "2026-12-23T15:00:00Z", status: "submitted", ...fields }));
  const report = ({ url }) => {
    const id = url.pathname.split("/").at(-1);
    return Response.json({ task_id: id, status: "review", schedule_id: "s1", schedule_run_id: id, owner_user_id: owner,
      source_context: source, report: "Report " + id });
  };
  const sent = () => Object.fromEntries(calls.splice(0).filter(call => call.url.pathname.startsWith("/api/jobs/"))
    .map(({ url, headers }) => [url.pathname.split("/").at(-1), [headers["X-Blasto-Provider"], headers["X-Blasto-Model"]]]));
  const names = Object.fromEntries(Object.entries(routes).map(([id, [, ...expected]]) => [id, expected]));

  replies.push(ok({ schedule }), ({ body }) => ok({ schedule: Object.assign(schedule, body) }));
  await api(path + "/s1", "PATCH", { task: { provider: "codex", model: "gpt-6.2-sol" } });
  assert.deepEqual([schedule.task.provider, schedule.task.model], ["codex", "gpt-6.2-sol"]);
  calls.length = 0;

  replies.push(ok({ schedule }), ok({ runs }), ...runs.map(() => report));
  const history = await api(path + "/s1/runs");
  assert.deepEqual(history.runs.map(run => run.findings), runs.map(run => "Report " + run.run_id));
  assert.deepEqual(sent(), names);

  for (const run of runs) {
    replies.push(ok({ schedules: [{ ...schedule, last_run: run }] }), report);
    await api(path);
    assert.deepEqual(sent(), { [run.run_id]: names[run.run_id] });
  }
});

test("global listing and individual routes isolate account, project, workspace and origin", async () => {
  const { api, path, project, schedule, source, calls, replies, database } = await workspace();
  const wrong = [{ ...schedule, owner_user_id: other }, { ...schedule, source: { ...source, kind: "bots" } },
    { ...schedule, source: { ...source, vibe_project_id: "elsewhere" } }];
  replies.push(ok({ schedules: [schedule, ...wrong, { ...schedule, status: "paused" }] }));
  const list = await api("schedules?project_id=" + project.id + "&status=active");
  assert.deepEqual(list.schedules, [schedule]);
  assert.deepEqual(Object.fromEntries(calls.pop().url.searchParams), {
    source_kind: "vibe", vibe_project_id: project.id, status: "active",
  });
  await api("schedules?user_id=" + owner, "GET", null, 401, "");
  await api(path, "POST", preset, 404, other, { "x-blasto-user-id": owner });
  await api(path, "GET", null, 404, owner, { "x-blasto-workspace-id": "elsewhere" });
  await api(path, "POST", preset, 403, owner, { origin: "https://other.example.org" });
  await api("projects/" + project.id + "/shares", "POST", { role: "viewer", user_id: other });
  await api(path, "POST", preset, 403, other);
  database.state.users[1].verified = false;
  await api(path, "GET", null, 403, other);
  assert.equal(calls.length, 0);
  for (const row of wrong) {
    replies.push(ok({ schedule: row }));
    await api(path + "/s1/run", "POST", {}, 404);
    assert.equal(calls.pop().method, "GET");
  }
});

test("discover v1, fail closed, commit once and preserve suspensions", async () => {
  const { api, path, capabilities, schedule, replies, calls } = await workspace();
  capabilities.schedules_api_version = "v2";
  await api(path, "GET", null, 503);
  assert.equal(calls.length, 0);
  capabilities.schedules_api_version = "v1";
  capabilities.trust_guardrails = { base: "/api/trust", api_version: "v1", risk_tiers: true };
  replies.push(ok({ decision: "allow" }), ok({ decision: "allow", audit_id: "audit" }), ok({ schedule }, 201));
  await api(path, "POST", { task: "Test", trigger: schedule.trigger }, 201);
  assert.deepEqual(calls.map(c => [c.url.pathname, c.headers.Authorization]), [
    ["/api/trust/evaluate", "Bearer personal"], ["/api/trust/actions/commit", "Bearer personal"], [base, "Bearer service"],
  ]);
  assert.equal(calls[2].body.task.prompt, "Test");
  assert.equal(calls[2].body.workspace_id, undefined);
  const renewUrl = "https://blasto.dev/renew";
  replies.push(Response.json({ code: "LICENSE_SUSPENDED", renewUrl }, { status: 402 }));
  assert.equal((await api(path, "GET", null, 402)).renewUrl, renewUrl);
});

test("localized daily and interval descriptions", () => {
  const daily = { kind: "daily", time: "17:15", timezone: "UTC" };
  assert.match(triggerLabel(daily, "en"), /5:15\sPM/);
  assert.match(triggerLabel(daily, "es"), /17:15/);
  assert.equal(triggerLabel({ kind: "interval", every_seconds: 120 }, "es"), "Cada 2 min");
});

test("failed and unavailable jobs preserve paged history without exposing job output", async () => {
  const { api, path, schedule, replies, calls } = await workspace();
  const failed = { run_id: "failed", schedule_id: schedule.id, job_id: null, status: "failed", error: "paused" };
  const runs = Array.from({ length: 11 }, (_, i) => ({ ...failed, run_id: String(i) }));
  runs[0] = { run_id: "r", schedule_id: schedule.id, job_id: "missing", status: "submitted" };
  replies.push(ok({ schedule }), ok({ runs }), new Response(null, { status: 404 }), ok({ schedule }), ok({ runs }));
  const first = await api(path + "/s1/runs");
  assert.equal(first.next_offset, 10);
  assert.equal(first.runs[0].job_status, "unavailable");
  assert.deepEqual(first.runs[1], runs[1]);
  const last = await api(path + "/s1/runs?offset=10");
  assert.deepEqual(last.runs, [runs[10]]);
  assert.equal(last.next_offset, null);
  assert.equal(calls.filter(call => call.url.pathname.includes("/jobs/")).length, 1);
});

test("a revoked editor cannot dispatch after the ownership check", async () => {
  const { api, path, project, schedule, replies, calls } = await workspace();
  const shares = "projects/" + project.id + "/shares";
  await api(shares, "POST", { role: "editor", user_id: other });
  replies.push(async () => {
    await api(shares + "/" + encodeURIComponent(other), "DELETE");
    return ok({ schedule: { ...schedule, owner_user_id: other } });
  });
  await api(path + "/s1", "DELETE", null, 404, other);
  assert.deepEqual(calls.map(call => call.method), ["GET"]);
});

test("verified cookie, missing repository, project defaults and Spanish preset", async () => {
  const { api, replies, calls, schedule, database, env } = await workspace();
  database.state.sessions.push({ email: owner, hash: digest("abc"), expires: Date.now() + 60000 });
  const headers = { cookie: "vibe=abc", authorization: "", "accept-language": "es" };
  const { project } = await api("projects", "POST", { name: "App" });
  const path = "projects/" + project.id;
  await api(path + "/schedules", "POST", preset, 400, owner, headers);
  await api(path, "PATCH", { repo: "../invalid" }, 400);
  await api(path, "PATCH", { repo: "blastoinc/vibe" });
  assert.equal(calls.length, 0);
  replies.push(({ body }) => ok({ schedule: { ...schedule, ...body } }, 201));
  const result = await api(path + "/schedules", "POST", preset, 201, owner, headers);
  assert.equal(result.schedule.name, "Revisión diaria de errores");
  assert.equal(result.schedule.source.repo, "blastoinc/vibe");
  assert.equal(calls[0].headers["X-Blasto-User-Id"], owner);
  delete env.CORE_API_TOKEN;
  await api("schedules", "GET", null, 503);
  assert.equal(calls.length, 1);
});
