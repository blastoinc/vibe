// Steering and queued messages against a Core that behaves like the real one:
// only waiting jobs accept text, a finished job cannot continue and a new start clears the earlier activity.
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { accounts, digest } from "./accounts.mjs";
import { createCoding } from "./coding.mjs";
import { memoryCoding } from "./coding-rows.test-helper.mjs";

const owner = "owner@example.org";
const transitions = {
  pause: [["waiting", "running"], "paused"], resume: [["paused", "stopped"], "waiting"],
  stop: [["waiting", "running", "paused", "needs_human"], "stopped"],
};

function setup(documents = memoryCoding(), jobs) {
  const database = accounts(null, Date.now);
  for (const [email, role] of [[owner, "owner"], ["member@example.org", "member"], ["bot@example.org", "member"], ["new@example.org", "member"]]) {
    database.state.users.push({ email, role, verified: true });
    database.state.sessions.push({ email, hash: digest(email), expires: Date.now() + 60000 });
  }
  const env = { CORE_URL: "https://core.example.org",
    VIBE_CORE_USER_TOKENS: JSON.stringify({ [owner]: "personal", "member@example.org": "second", "bot@example.org": "robot" }),
    VIBE_CORE_BOTS: JSON.stringify({ "bot@example.org": "bot-1" }) };
  const core = { calls: [], down: false, modes: {}, refuse: {}, before: {}, after: {}, lose: {}, resumes: true, jobs: jobs ?? [
    { id: "a", task_id: "a", status: "waiting", prompt: "Build a shop", kind: "code", repo: "team/shop", provider: "claude", model: null, events: [] }] };
  core.job = id => core.jobs.find(job => job.task_id === id);
  core.claim = (id, events = []) => Object.assign(core.job(id), { status: "running", events });
  core.finish = (id, report) => Object.assign(core.job(id), { status: "review", report, patch: "+" + report });
  async function send(url, { method, body, headers }) {
    if (url.hostname !== "core.example.org") return Response.error();
    if (core.down) throw new Error("offline");
    const path = url.pathname.slice("/api/".length), data = body && JSON.parse(body);
    core.calls.push({ path, method, body: data, session: headers["X-Blasto-Session"] });
    const [, id, action] = path.split("/"), name = action ?? path;
    core.before[name]?.();
    if (core.refuse[name] && method === "POST") return Response.json(core.refuse[name].body, { status: core.refuse[name].status });
    const no = status => Response.json({ ok: false, error: "no" }, { status });
    const done = value => {
      if (method === "POST" && core.lose[name]-- > 0) throw new Error("lost");
      return Response.json(value);
    };
    if (path === "profile/chat") return headers.Authorization in core.modes ? done({ chat_send_mode: core.modes[headers.Authorization] }) : no(404);
    if (path === "projects") return done({ projects: core.projects ?? [{ id: "default", name: "Default", repos: ["team/shop"] }] });
    if (path === "v1/schedules") return done({ schedules: [] });
    if (path === "state") return done({ jobs: core.jobs.map(({ events, patch, report, ...job }) => job), counts: {}, nodes: [], paused: false });
    if (path === "tasks/submit") {
      if (core.job(data.id)) return no(409);
      core.jobs.push({ ...data, task_id: data.id, status: "waiting", events: [] });
      return done({ task_ids: [data.id] });
    }
    const job = path.startsWith("jobs/") && core.job(id);
    if (!job) return no(404);
    if (!action && core.blocked?.has(id)) return Response.json({ ok: false, api_version: "v1", code: "forbidden" }, { status: 403 });
    if (!action) return done(structuredClone(job));
    if (action === "delete") core.jobs = core.jobs.filter(row => row !== job);
    else if (action === "append") {
      if (job.status !== "waiting") return no(409);
      job.additions = [...job.additions ?? [], { text: data.text }];
    } else {
      const [from, to] = transitions[action];
      if (!from.includes(job.status)) return no(400);
      job.status = to;
      if (action === "resume" && core.resumes && data.text) {
        job.additions = [...job.additions ?? [], { text: data.text }];
        core.after.resume?.();
        return done({ ok: true, appended: true });
      }
      core.after[action]?.();
    }
    return done({ ok: true });
  }
  const coding = createCoding({ env, database, send, coding: documents });
  const call = async (path, { method = "GET", body, as = owner, headers } = {}) => {
    const response = await coding.handle(new Request("https://vibe.example.org/api/coding/" + path, { method, body: body && JSON.stringify(body),
      headers: { host: "vibe.example.org", "content-type": "application/json", ...(as && { authorization: "Bearer " + as }), ...headers } }));
    return { status: response.status, ...await response.json() };
  };
  const post = (path, body = {}, more) => call(path, { method: "POST", body, ...more });
  const remove = path => call(path, { method: "DELETE", body: {} });
  // One poll of the page, and the sending that it starts.
  const poll = async () => {
    await call("state");
    for (let turn = 0; turn < 60; turn++) await tick();
  };
  const writes = () => core.calls.filter(row => row.method === "POST").map(row => row.path.split("/").slice(-1)[0]);
  return { ...coding, call, post, remove, poll, core, documents, writes, env, database };
}
const texts = rows => rows.map(row => row.text);
const note = summary => ({ type: "message", summary });

test("saved accounts drop chat_send_mode and a message without a mode queues", async () => {
  const documents = memoryCoding(JSON.stringify({ version: 1, accounts: {
    [owner]: { chat_send_mode: "steer", records: { "projects/default": { id: "default" } } },
    "member@example.org": { chat_send_mode: "queue", queue: { "default/a": [{ id: "m", text: "Hi" }] } },
  } }));
  const { call, post, documents: saved } = setup(documents);
  const accounts = JSON.parse(saved.document.text).accounts;
  assert.equal(Object.hasOwn(accounts[owner], "chat_send_mode"), false);
  assert.equal(Object.hasOwn(accounts["member@example.org"], "chat_send_mode"), false);
  assert.equal((await call("preferences")).status, 404);
  assert.equal((await call("preferences", { method: "PUT", body: { chat_send_mode: "steer" } })).status, 404);
  setup(saved);
  const again = JSON.parse(saved.document.text).accounts;
  assert.equal(Object.hasOwn(again[owner], "chat_send_mode"), false);
  assert.equal(Object.hasOwn(again["member@example.org"], "chat_send_mode"), false);
  const queued = await post("jobs/a/messages", { text: "Later" });
  assert.equal(queued.result, "queued");
});

test("send-mode cleanup survives a failed flush and a later restore", async () => {
  let restore;
  let broken = false;
  const documents = memoryCoding(JSON.stringify({ version: 1, accounts: {
    [owner]: { chat_send_mode: "steer", records: { "projects/default": { id: "default" } } } } }));
  const { document } = documents, { write } = document;
  Object.assign(document, {
    onRestore(callback) { restore = callback; },
    async ready() {
      if (!broken) return;
      broken = false;
      restore();
    },
    write(changes) {
      if (broken) throw Object.assign(new Error("unavailable"), { code: "DATABASE_UNAVAILABLE" });
      if (!this.fail) write(changes);
    },
    async flush() {
      if (this.fail) {
        this.fail = false;
        broken = true;
        throw Object.assign(new Error("unavailable"), { code: "DATABASE_UNAVAILABLE" });
      }
    },
    fail: true,
  });
  const rejections = [];
  const onReject = error => rejections.push(error);
  process.on("unhandledRejection", onReject);
  try {
    const { call } = setup(documents);
    await tick();
    assert.equal(rejections.length, 0);
    assert.equal(document.text, undefined);
    assert.equal((await call("status")).status, 200);
    assert.deepEqual(JSON.parse(document.text).accounts[owner].records, { "projects/default": { id: "default" } });
    assert.equal(Object.hasOwn(JSON.parse(document.text).accounts[owner], "chat_send_mode"), false);
  } finally {
    process.off("unhandledRejection", onReject);
  }
});

test("a message without a mode follows the sender's setting in Core", async () => {
  const { core, post } = setup();
  core.claim("a", [note("Working")]);
  const send = async (text, more, as) => (await post("jobs/a/messages", { text, ...more }, { as })).result;
  const reads = () => core.calls.filter(row => row.path === "profile/chat").length;
  // An older Core does not know the setting.
  assert.equal(await send("One"), "queued");
  core.modes["Bearer personal"] = "later";
  assert.equal(await send("Two"), "queued");
  core.modes["Bearer personal"] = "steer";
  assert.equal(await send("Three", {}, "member@example.org"), "queued");
  assert.equal(core.job("a").status, "running");
  const before = reads();
  assert.equal(await send("Four", { mode: "queue" }), "queued");
  assert.equal((await post("jobs/a/messages", { text: "Five", mode: null })).status, 400);
  assert.equal(reads(), before);
  assert.equal(await send("Six"), "steered");
  assert.deepEqual(core.job("a").additions, [{ text: "Six" }]);
  core.claim("a");
  core.modes["Bearer personal"] = "queue";
  assert.equal(await send("Seven"), "queued");
});

test("steering interrupts the turn, keeps its partial output and the session continues", async () => {
  const { call, post, core, writes } = setup();
  core.job("a").additions = [{ text: "Use a grid" }];
  core.claim("a", [note("I started the cart.")]);
  // Output that arrives while the request is on its way is kept too.
  core.before.stop = () => core.job("a").events.push(note("The cart page is ready."));
  const sent = await post("jobs/a/messages", { text: "  Use blue buttons ", mode: "steer" });
  assert.deepEqual([sent.status, sent.result, sent.task_id, sent.chat_queue], [200, "steered", "a", []]);
  assert.deepEqual(writes(), ["stop", "resume"]);
  assert.equal(core.job("a").status, "waiting");
  assert.deepEqual(texts(core.job("a").additions), ["Use a grid", "Use blue buttons"]);

  core.claim("a", [note("Buttons are blue now.")]);
  const job = await call("jobs/a");
  assert.deepEqual(job.events.map(event => event.summary), ["Buttons are blue now."]);
  assert.equal(job.chat_history.length, 1);
  const [turn] = job.chat_history;
  assert.deepEqual([turn.task_id, turn.status, turn.messages], ["a", "interrupted", ["Build a shop", "Use a grid"]]);
  assert.deepEqual(turn.events.map(event => event.summary), ["I started the cart.", "The cart page is ready."]);
  assert.deepEqual(job.chat_messages, ["Use blue buttons"]);

  // A second interruption adds to the history.
  core.before.stop = undefined;
  await post("jobs/a/messages", { text: "Add a footer", mode: "steer" });
  const again = await call("jobs/a");
  assert.deepEqual(again.chat_history.map(item => item.messages), [["Build a shop", "Use a grid"], ["Use blue buttons"]]);
  assert.deepEqual(again.chat_history.map(item => item.events.length), [2, 1]);
  assert.deepEqual(again.chat_messages, ["Add a footer"]);
  // The saved copy shows the same session while Core is down.
  await call("state");
  core.down = true;
  assert.deepEqual((await call("copy?job=a")).job.chat_history, again.chat_history);
});

test("steering also continues stopped turns, joins waiting ones and interrupts questions", async () => {
  const { call, post, core, writes } = setup();
  await post("jobs/a/messages", { text: "First", mode: "steer" });
  assert.deepEqual(writes(), ["append"]);
  core.claim("a", [note("Half done.")]);
  await post("jobs/a/stop");
  assert.equal((await post("jobs/a/messages", { text: "Second", mode: "steer" })).result, "steered");
  assert.deepEqual((await call("jobs/a")).chat_history.map(turn => turn.status), ["stopped"]);
  Object.assign(core.claim("a"), { status: "needs_human", human_question: { question: "Which color?" } });
  await post("jobs/a/messages", { text: "Blue", mode: "steer" });
  assert.equal((await call("jobs/a")).chat_history[1].question, "Which color?");
  // Resuming without a message keeps the output as well.
  core.claim("a", [note("Painting.")]);
  await post("jobs/a/pause");
  await post("jobs/a/resume");
  const { chat_history, chat_messages } = await call("jobs/a");
  assert.equal(chat_history.at(-1).events[0].summary, "Painting.");
  assert.deepEqual([...chat_history.flatMap(turn => turn.messages), ...chat_messages], ["Build a shop", "First", "Second", "Blue"]);
});

test("a worker that takes the job right after a steer already has the message", async () => {
  const { call, post, core, writes } = setup();
  core.claim("a", [note("One.")]);
  core.after.resume = () => core.claim("a", [note("Two.")]);
  assert.equal((await post("jobs/a/messages", { text: "Now", mode: "steer" })).result, "steered");
  assert.deepEqual(writes(), ["stop", "resume"]);
  assert.deepEqual([core.job("a").status, texts(core.job("a").additions)], ["running", ["Now"]]);
  const job = await call("jobs/a");
  assert.deepEqual([job.chat_history.length, job.chat_messages], [1, ["Now"]]);

  // The answer of the resume gets lost. The message is there once and the turn is not interrupted again.
  core.lose.resume = 1;
  assert.equal((await post("jobs/a/messages", { text: "Next", mode: "steer" })).result, "steered");
  assert.deepEqual(writes(), ["stop", "resume", "stop", "resume"]);
  assert.deepEqual(texts(core.job("a").additions), ["Now", "Next"]);
});

test("with an older Core a worker that takes the job during a steer is interrupted again", async () => {
  const { call, post, core, writes } = setup();
  core.resumes = false;
  core.claim("a", [note("One.")]);
  let races = 1;
  core.before.append = () => { if (races-- > 0) core.claim("a", [note("Two.")]); };
  assert.equal((await post("jobs/a/messages", { text: "Now", mode: "steer" })).result, "steered");
  assert.deepEqual(writes(), ["stop", "resume", "append", "stop", "resume", "append"]);
  assert.deepEqual((await call("jobs/a")).chat_history.map(turn => turn.events[0].summary), ["One.", "Two."]);
  assert.deepEqual(texts(core.job("a").additions), ["Now"]);

  // A message that never gets in waits first in the queue instead of being lost.
  core.claim("a", [note("Three.")]);
  await post("jobs/a/messages", { text: "Later", mode: "queue" });
  races = Infinity;
  const held = await post("jobs/a/messages", { text: "Soon", mode: "steer" });
  assert.deepEqual([held.result, texts(held.chat_queue)], ["queued", ["Soon", "Later"]]);
});

test("a lost confirmation never adds a steering message twice", async () => {
  const { call, post, core } = setup();
  core.resumes = false;
  core.claim("a", [note("One.")]);
  core.lose.append = 1;
  assert.equal((await post("jobs/a/messages", { text: "Now", mode: "steer" })).result, "steered");
  assert.deepEqual(texts(core.job("a").additions), ["Now"]);
  core.claim("a", [note("Two.")]);
  core.lose.stop = 1;
  assert.equal((await post("jobs/a/messages", { text: "Next", mode: "steer" })).result, "steered");
  assert.deepEqual((await call("jobs/a")).chat_history.map(turn => turn.status), ["interrupted", "interrupted"]);
});

test("queued messages leave the running turn alone, then send in order", async () => {
  const { call, post, poll, core, writes, documents } = setup();
  core.claim("a", [note("Working on it.")]);
  await post("jobs/a/messages", { text: "Add a cart" });
  const second = await post("jobs/a/messages", { text: "Add a footer", mode: "queue" });
  assert.deepEqual([second.result, texts(second.chat_queue)], ["queued", ["Add a cart", "Add a footer"]]);
  await post("jobs/a/messages", { text: "Add a blog" });
  await poll();
  assert.deepEqual(writes(), []);
  assert.deepEqual((await call("jobs/a")).chat_messages, ["Build a shop"]);

  core.finish("a", "The shop is ready.");
  // Polls at the same moment send the message once.
  await Promise.all([poll(), poll(), call("state")]);
  assert.deepEqual(writes(), ["submit"]);
  const sent = core.calls.find(row => row.path === "tasks/submit").body;
  assert.match(sent.prompt, /^Add a cart\n\n/);
  assert.match(sent.prompt, /Build a shop[\s\S]*The shop is ready\./);
  assert.deepEqual([sent.repo, sent.provider, sent.kind, "model" in sent], ["team/shop", "claude", "code", false]);
  assert.equal(sent.continue_from, "a", "Core can hand over the changes of a job that ran out of time");

  const before = await call("jobs/a");
  assert.deepEqual([before.report, before.chat_next, before.chat_queue], ["The shop is ready.", sent.id, []]);
  const next = await call("jobs/" + sent.id);
  assert.deepEqual(texts(next.chat_queue), ["Add a footer", "Add a blog"]);
  assert.deepEqual(next.chat_messages, ["Add a cart"]);
  const [turn] = next.chat_history;
  assert.deepEqual([turn.status, turn.messages, turn.report, turn.patch], ["finished", ["Build a shop"], "The shop is ready.", "+The shop is ready."]);
  assert.equal(turn.events[0].summary, "Working on it.");

  // The rest of the queue moved with the session, also across a restart.
  const later = setup(documents, core.jobs);
  later.core.claim(sent.id);
  later.core.finish(sent.id, "The cart is ready.");
  await later.poll();
  const third = later.core.jobs.at(-1);
  assert.match(third.prompt, /^Add a footer\n\n/);
  const last = await later.call("jobs/" + third.task_id);
  assert.deepEqual(last.chat_history.map(item => [item.messages[0], item.report]),
    [["Build a shop", "The shop is ready."], ["Add a cart", "The cart is ready."]]);
  assert.deepEqual([last.chat_messages, texts(last.chat_queue)], [["Add a footer"], ["Add a blog"]]);
});

test("a session keeps the pull requests of its earlier turns", async () => {
  const { call, post, poll, core, documents } = setup();
  const url = number => "https://github.com/team/shop/pull/" + number;
  const next = async (id, text) => {
    await post("jobs/" + id + "/messages", { text });
    await poll();
    return core.jobs.at(-1).task_id;
  };
  assert.equal("prs" in await call("jobs/a"), false);
  Object.assign(core.finish("a", "Done."), { pr_url: url(1), pr_title: "Build the shop", merge_status: "open" });
  assert.deepEqual((await call("jobs/a")).prs, [{ url: url(1), title: "Build the shop", merge_status: "open" }]);

  const second = await next("a", "Add a cart");
  const job = await call("jobs/" + second);
  assert.deepEqual([job.pr_url, job.prs], [undefined, [{ url: url(1), title: "Build the shop", merge_status: "open" }]]);
  assert.equal("pr_url" in core.calls.find(row => row.path === "tasks/submit").body, false, "Core gets no link that is not from this turn");

  // The turn has its own link, a removed one does not count and the earlier one follows its status in Core.
  Object.assign(core.finish(second, "Done."), { pr_url: url(2) });
  core.job("a").merge_status = "merged";
  const third = await next(second, "Add a footer");
  Object.assign(core.finish(third, "Done."), { pr_url: url(3), pr_unlinked: true });
  const fourth = await next(third, "Add a blog");
  Object.assign(core.finish(fourth, "Done."), { pr_url: url(2) + "/", pr_title: "Add a cart", merge_status: "closed" });
  await call("state");
  const all = [{ url: url(1), title: "Build the shop", merge_status: "merged" }, { url: url(2), title: "Add a cart", merge_status: "closed" }];
  for (const id of ["a", second, third, fourth]) assert.deepEqual((await call("jobs/" + id)).prs, all, id);

  // Also after a restart, and in the copy while Core is away.
  const later = setup(documents, core.jobs);
  assert.deepEqual((await later.call("jobs/" + fourth)).prs, all);
  later.core.down = true;
  assert.deepEqual((await later.call("copy?job=" + fourth)).job.prs, all);
});

test("the next turn keeps every repository of the session", async () => {
  const { call, post, poll, core } = setup();
  core.projects = [{ id: "default", name: "Default", repos: ["team/shop", "team/api"] }];
  Object.assign(core.jobs[0], { prompt: "Build a shop\n\n[More repositories of this session: team/api] The current checkout is team/shop." });
  core.claim("a", [note("Working.")]);
  for (const text of ["Add a cart", "Add a blog"]) await post("jobs/a/messages", { text });
  let id = "a";
  for (const text of ["Add a cart", "Add a blog"]) {
    core.finish(id, "Ready.");
    await poll();
    const next = core.jobs.at(-1);
    id = next.task_id;
    assert.deepEqual([next.repo, next.prompt.split("[More repositories of this session: team/api]").length], ["team/shop", 2]);
    const seen = await call("jobs/" + id);
    assert.deepEqual([seen.chat_messages, seen.repos], [[text], ["team/shop", "team/api"]]);
    core.claim(id);
  }
});

test("a queued message can be removed or steered with", async () => {
  const { call, post, remove, core, writes } = setup();
  core.claim("a", [note("Working.")]);
  for (const text of ["One", "Two", "Three"]) await post("jobs/a/messages", { text });
  const [one, two] = (await call("jobs/a")).chat_queue;
  assert.deepEqual(texts((await remove("jobs/a/messages/" + one.id)).chat_queue), ["Two", "Three"]);
  assert.equal((await remove("jobs/a/messages/" + one.id)).code, "not_found");
  assert.deepEqual(writes(), []);
  const steered = await post("jobs/a/messages/" + two.id + "/steer");
  assert.deepEqual([steered.result, texts(steered.chat_queue)], ["steered", ["Three"]]);
  assert.deepEqual(texts(core.job("a").additions), ["Two"]);
  assert.equal((await call("jobs/a")).chat_history[0].events[0].summary, "Working.");
  // The turn ended first, so the message follows it and the rest of the queue stays behind it.
  const [three] = steered.chat_queue;
  await post("jobs/a/messages", { text: "Four" });
  core.finish("a", "Done.");
  const sent = await post("jobs/a/messages/" + three.id + "/steer");
  assert.deepEqual([sent.result, sent.task_id, texts(sent.chat_queue)], ["sent", three.id, ["Four"]]);
});

test("a message for a turn that just ended is sent at once in either mode", async () => {
  for (const mode of ["queue", "steer"]) {
    const { call, post, core } = setup();
    core.finish("a", "Done.");
    await call("state");
    const sent = await post("jobs/a/messages", { text: "More", mode });
    assert.equal(sent.result, "sent", mode);
    assert.equal((await call("jobs/" + sent.task_id)).chat_history[0].report, "Done.");
  }
});

test("the queue waits while a turn is stopped, failed, asking or archived", async () => {
  const { post, call, poll, core, writes } = setup();
  core.claim("a");
  await post("jobs/a/messages", { text: "Next" });
  for (const status of ["stopped", "paused", "blocked", "needs_human"]) {
    core.job("a").status = status;
    await poll();
  }
  core.finish("a", "Done.");
  await post("jobs/a/archive");
  await poll();
  assert.deepEqual(writes(), []);
  assert.equal((await post("jobs/a/messages", { text: "Another" })).code, "archived");
  await post("jobs/a/unarchive");
  await poll();
  assert.deepEqual(writes(), ["submit"]);
  assert.equal((await call("jobs/a")).chat_queue.length, 0);
});

test("an outage keeps the message, a refusal marks it, and neither sends it twice", async () => {
  const { post, call, poll, remove, core, writes } = setup();
  core.claim("a");
  await post("jobs/a/messages", { text: "Next" });
  await post("jobs/a/messages", { text: "After" });
  core.finish("a", "Done.");
  core.lose["tasks/submit"] = 1;
  await poll();
  const [item] = (await call("jobs/a")).chat_queue;
  assert.deepEqual([item.text, item.failed], ["Next", null]);
  await poll();
  assert.deepEqual(writes(), ["submit", "submit"]);
  assert.equal(core.jobs.length, 2);
  assert.equal((await call("jobs/a")).chat_next, item.id);

  core.finish(item.id, "Done too.");
  core.refuse["tasks/submit"] = { status: 422, body: { ok: false, api_version: "v1", code: "forbidden" } };
  await poll();
  await poll();
  assert.equal(writes().length, 3);
  const [refused] = (await call("jobs/" + item.id)).chat_queue;
  assert.deepEqual([refused.text, refused.failed], ["After", "forbidden"]);
  assert.equal((await post("jobs/" + item.id + "/messages/" + refused.id + "/steer")).code, "forbidden");
  assert.equal((await call("jobs/" + item.id)).chat_queue.length, 1);
  assert.deepEqual((await remove("jobs/" + item.id + "/messages/" + refused.id)).chat_queue, []);
});

test("a failed steer reports the error and keeps the session", async () => {
  const { post, call, core } = setup();
  core.claim("a", [note("Partial.")]);
  core.refuse.resume = { status: 409, body: { ok: false, api_version: "v1", code: "paused" } };
  assert.equal((await post("jobs/a/messages", { text: "Now", mode: "steer" })).code, "paused");
  core.refuse = {};
  assert.equal((await post("jobs/a/messages", { text: "Now", mode: "steer" })).result, "steered");
  const { chat_history } = await call("jobs/a");
  assert.deepEqual(chat_history.map(turn => turn.events[0].summary), ["Partial."], "the same output is saved once");
});

test("partial output beyond the size limit keeps every message", async () => {
  const { post, call, core } = setup();
  core.claim("a", [note("Reading."), { type: "tool_call", summary: "Read a.js", data: { output: "x".repeat(1100000) } }]);
  await post("jobs/a/messages", { text: "Now", mode: "steer" });
  const [turn] = (await call("jobs/a")).chat_history;
  assert.equal(turn.trimmed, true);
  assert.deepEqual(turn.events, [note("Reading."), { type: "tool_call", summary: "Read a.js" }]);
});

test("queued messages go out without an open page, under the license check", async () => {
  const { post, core, queued, sendQueued, writes } = setup();
  assert.equal(await sendQueued(), false);
  core.claim("a");
  await post("jobs/a/messages", { text: "Next" });
  assert.equal(queued(), true);
  core.finish("a", "Done.");
  assert.equal(await sendQueued(async () => false), true);
  assert.deepEqual(writes(), []);
  assert.equal(await sendQueued(async () => true), false);
  assert.deepEqual(writes(), ["submit"]);
});

test("queued messages go out with the person's newest live sign-in and wait without one", async () => {
  const { post, core, env, database, queued, sendQueued, writes } = setup();
  core.claim("a");
  await post("jobs/a/messages", { text: "Next" });
  core.finish("a", "Done.");
  Object.assign(env, { VIBE_CORE_USER_TOKENS: "{}", CORE_SSO_URL: "https://core.example.org", CORE_SSO_CLIENT_SECRET: "test-secret" });
  assert.equal(await sendQueued(), true, "nobody is signed in through Core");
  const session = (core_sid, expires, more) => database.state.sessions.push({ email: owner, core_sid, expires, ...more });
  session("old", Date.now() + 60000, { hash: "browser" });
  session("newest", Date.now() + 60000); // Of an app, so without a hash.
  session("over", Date.now() - 1);
  core.calls.length = 0;
  assert.equal(await sendQueued(), false);
  assert.equal(queued(), false);
  assert.deepEqual(writes(), ["submit"]);
  assert.deepEqual([...new Set(core.calls.map(call => call.session))], ["newest"]);
});

test("a reply can name an option that the agent offered, also some turns later", async () => {
  const { call, post, poll, core } = setup();
  const prompts = () => core.calls.filter(row => row.path === "tasks/submit").map(row => row.body.prompt);
  // Core saves no report for an ordinary coding turn, so the answer is only in the messages.
  core.claim("a", [note("Reading the roles."), { type: "tool_call", summary: "Bash secret-output" },
    note("### Options\n\nA. Add a narrow permission.\n\nB. Give new users a role....[truncated]"), note("Which one do you want?")]);
  core.job("a").status = "completed";
  await poll();
  const first = await post("jobs/a/messages", { text: "What does B change?" });
  assert.match(prompts()[0], /^What does B change\?\n\n[\s\S]*User:\nBuild a shop[\s\S]*Your last reply:\n[\s\S]*A\. Add a narrow permission\.[\s\S]*Which one do you want\?/);
  assert.doesNotMatch(prompts()[0], /secret-output/);

  core.claim(first.task_id, [note("B changes the default role.")]);
  core.job(first.task_id).status = "completed";
  await poll();
  await post("jobs/" + first.task_id + "/messages", { text: "Lets do A" });
  const [talk, last] = prompts()[1].split("Your last reply:");
  assert.match(talk, /^Lets do A\n\n[\s\S]*User:\nBuild a shop\n\nYou:\n[\s\S]*A\. Add a narrow permission\.[\s\S]*User:\nWhat does B change\?/);
  assert.match(last, /B changes the default role\./);
  assert.deepEqual((await call("jobs/" + core.jobs.at(-1).task_id)).chat_messages, ["Lets do A"]);
});

test("a reply can name an option from before the turn was interrupted", async () => {
  const { post, poll, core } = setup();
  core.claim("a", [note("A. Add a permission. B. Add a role.")]);
  await post("jobs/a/messages", { text: "Explain the risk first", mode: "steer" });
  core.claim("a", [note("The risk is small.")]);
  core.job("a").status = "completed";
  await poll();
  await post("jobs/a/messages", { text: "Lets do A" });
  const { prompt } = core.calls.findLast(row => row.path === "tasks/submit").body;
  const [talk, last] = prompt.split("Your last reply:");
  assert.match(talk, /User:\nBuild a shop\n\nYou:\nA\. Add a permission\. B\. Add a role\.\n\nUser:\nExplain the risk first/);
  assert.match(last, /The risk is small\./);
  assert.equal(prompt.split("Build a shop").length, 2, "each message is there once");
});

test("the background of a long session keeps its newest turns and stays bounded", async () => {
  const { post, poll, core } = setup();
  let id = "a";
  for (let turn = 1; turn <= 12; turn++) {
    core.claim(id, [note("Reply " + turn + ". " + "x".repeat(1900))]);
    core.job(id).status = "completed";
    await poll();
    id = (await post("jobs/" + id + "/messages", { text: "Message " + turn + "." })).task_id;
  }
  const { prompt } = core.job(id);
  assert.ok(prompt.length < 20000, String(prompt.length));
  for (const text of ["Message 12.", "Reply 12.", "Message 11.", "Reply 11."]) assert.ok(prompt.includes(text), text);
  assert.equal(prompt.includes("Reply 1. "), false);
});

test("an earlier turn shows whether its session is archived", async () => {
  const { call, post, core, poll } = setup();
  core.finish("a", "Done.");
  await poll();
  const { task_id } = await post("jobs/a/messages", { text: "Lets do A" });
  const stamps = async () => Promise.all(["jobs/a", "jobs/" + task_id].map(async path => (await call(path)).archived_at));
  assert.deepEqual(await stamps(), [null, null]);
  const { job } = await post("jobs/" + task_id + "/archive");
  assert.ok(job.archived_at);
  assert.deepEqual(await stamps(), [job.archived_at, job.archived_at]);
  assert.equal((await call("copy?job=a")).job.archived_at, job.archived_at);
  await post("jobs/" + task_id + "/unarchive");
  assert.deepEqual(await stamps(), [null, null]);
});

test("lists tell which jobs are turns of one session", async () => {
  const { call, post, core, poll } = setup();
  core.jobs.push({ id: "z", task_id: "z", status: "completed", prompt: "Something else", events: [] });
  await post("jobs/a/tags", { add: ["Shop"] });
  core.finish("a", "Done.");
  Object.assign(core.job("a"), { pr_url: "https://github.com/team/shop/pull/1", merge_status: "open" });
  await poll();
  const { task_id } = await post("jobs/a/messages", { text: "Lets do A" });
  core.finish(task_id, "Added.");
  const group = { chat_jobs: ["a", task_id], chat_title: "Build a shop" };
  const of = ({ chat_jobs, chat_title }) => ({ chat_jobs, chat_title });
  for (const path of ["state", "copy", "copy?opening=1"]) {
    const answer = await call(path), [first, other, next] = ["a", "z", task_id].map(id => answer.jobs.find(job => job.task_id === id));
    assert.deepEqual([of(first), of(next)], [group, group], path);
    assert.equal("chat_jobs" in other, false, "a single job stays as it was");
    // The newest turn stands for the session, so it has the tags and the pull requests too.
    assert.deepEqual([next.user_tags, next.prs, first.prs],
      [["Shop"], [{ url: "https://github.com/team/shop/pull/1", merge_status: "open" }], undefined], path);
  }
  assert.deepEqual(of(await call("jobs/" + task_id)), group);

  // Later activity on the earlier turn, such as a merge, does not open that turn.
  await new Promise(resolve => setTimeout(resolve, 5));
  core.job("a").merge_status = "merged";
  await poll();
  assert.equal((await call("bootstrap")).job.task_id, task_id);

  await post("jobs/" + task_id + "/delete");
  await poll();
  assert.equal("chat_jobs" in (await call("state")).jobs.find(job => job.task_id === "a"), false);
});

test("a held turn that ends in another client still sends the queue in the background", async () => {
  for (const status of ["needs_human", "paused", "stopped", "blocked"]) {
    const { post, call, core, queued, sendQueued, writes } = setup();
    core.claim("a");
    const { chat_queue: [item] } = await post("jobs/a/messages", { text: "Next", mode: "queue" });
    core.job("a").status = status;
    // The first pass sees the held turn. Later passes keep asking Core and send nothing.
    for (let pass = 0; pass < 3; pass++) {
      const before = core.calls.length;
      assert.equal(await sendQueued(), true, status);
      assert.ok(core.calls.slice(before).some(row => row.path === "state"), status);
    }
    assert.equal(queued(), true, status);
    assert.deepEqual(writes(), [], status);
    core.finish("a", "Done elsewhere.");
    assert.equal(await sendQueued(), false, status);
    assert.deepEqual(writes(), ["submit"], status);
    assert.equal((await call("jobs/a")).chat_next, item.id, status);
  }
});

test("an archived session is not watched in the background until it returns", async () => {
  const { post, core, queued, sendQueued, writes } = setup();
  core.claim("a");
  await post("jobs/a/messages", { text: "Next", mode: "queue" });
  core.job("a").status = "stopped";
  await sendQueued();
  await post("jobs/a/archive");
  assert.equal(queued(), false);
  await post("jobs/a/unarchive");
  assert.equal(queued(), true);
  assert.deepEqual(writes(), []);
});

test("the same steering message after a lost confirmation finds its first job", async () => {
  const steer = { text: "More", mode: "steer" };
  // Core accepted the job in the first case and never received it in the second.
  for (const accepted of [true, false]) {
    const { post, call, core, documents } = setup();
    core.finish("a", "Done.");
    if (accepted) core.lose["tasks/submit"] = 1;
    else core.before["tasks/submit"] = () => { throw new Error("lost"); };
    assert.equal((await post("jobs/a/messages", steer)).code, "unconfirmed");
    core.before = {};
    // The message and its ID are saved, also across a restart.
    const [saved] = JSON.parse(documents.document.text).accounts[owner].queue["default/a"];
    assert.equal(saved.text, "More");
    assert.equal(core.jobs.length, accepted ? 2 : 1);
    const later = setup(documents, core.jobs);
    const sent = await later.post("jobs/a/messages", steer);
    assert.deepEqual([sent.status, sent.result, sent.task_id, sent.chat_queue], [200, "sent", saved.id, []]);
    assert.deepEqual(later.core.jobs.map(job => job.task_id), ["a", saved.id]);
    assert.equal((await later.call("jobs/a")).chat_next, saved.id);
    const next = await later.call("jobs/" + saved.id);
    assert.deepEqual([next.chat_messages, next.chat_history.map(turn => turn.report)], [["More"], ["Done."]]);
    assert.equal((await call("jobs/a")).code, undefined);
  }
});

test("trying a message without a mode again finds its first job when the setting cannot be read", async () => {
  for (const passed of [false, true]) {
    const { post, core, sendQueued } = setup();
    core.finish("a", "Done.");
    core.modes["Bearer personal"] = "steer";
    core.lose["tasks/submit"] = 1;
    assert.equal((await post("jobs/a/messages", { text: "More" })).code, "unconfirmed");
    core.modes = {};
    if (passed) await sendQueued();
    const again = await post("jobs/a/messages", { text: " More " });
    assert.deepEqual([again.result, again.chat_queue, core.jobs.length], ["sent", [], 2]);
    assert.equal(again.task_id, core.jobs[1].task_id);
  }
  const { post } = setup();
  for (const text of [undefined, null, 5]) assert.equal((await post("jobs/a/messages", { text })).status, 400);
});

test("the queue finishes an unconfirmed steering message and a later retry finds it", async () => {
  for (const status of ["review", "blocked"]) {
    const { post, call, core, sendQueued, writes } = setup();
    Object.assign(core.job("a"), { status, report: "Ended." });
    core.lose["tasks/submit"] = 1;
    const steer = text => post("jobs/a/messages", { text, mode: "steer" });
    assert.equal((await steer("More")).code, "unconfirmed", status);
    assert.equal(await sendQueued(), false, status);
    const { chat_next, chat_queue } = await call("jobs/a");
    assert.deepEqual([chat_next, chat_queue], [core.jobs[1].task_id, []], status);
    const again = await steer("More");
    assert.deepEqual([again.result, again.task_id, core.jobs.length], ["sent", chat_next, 2], status);
    assert.deepEqual(writes(), ["submit", "submit"], status);
    // Other words are a new message.
    assert.notEqual((await steer("Something else")).task_id, chat_next, status);
    assert.equal(core.jobs.length, 3, status);
  }
});

test("a refused steering message is not kept, and a queued one keeps its place", async () => {
  const { post, call, core } = setup();
  core.claim("a");
  for (const text of ["One", "Two"]) await post("jobs/a/messages", { text, mode: "queue" });
  const { chat_queue } = await call("jobs/a");
  core.finish("a", "Done.");
  core.refuse["tasks/submit"] = { status: 422, body: { ok: false, api_version: "v1", code: "forbidden" } };
  assert.equal((await post("jobs/a/messages", { text: "Now", mode: "steer" })).code, "forbidden");
  assert.deepEqual((await call("jobs/a")).chat_queue, chat_queue);
  assert.equal((await post("jobs/a/messages/" + chat_queue[1].id + "/steer")).code, "forbidden");
  assert.deepEqual((await call("jobs/a")).chat_queue, chat_queue);
});

test("messages follow the coding access rules", async () => {
  const { post, call, core, writes } = setup();
  core.claim("a");
  const send = (body, more) => post("jobs/a/messages", body, more);
  assert.equal((await send({ text: "Hi" }, { as: null })).status, 401);
  assert.equal((await send({ text: "Hi" }, { as: "bot@example.org" })).code, "bot_account");
  assert.equal((await send({ text: "Hi" }, { headers: { "sec-fetch-site": "cross-site" } })).code, "cross_site");
  for (const body of [{}, { text: " " }, { text: 5 }, { text: "Hi", mode: "later" }, { text: "Hi", bot_id: "b" }]) {
    assert.equal((await send(body)).code, "invalid_request", JSON.stringify(body));
  }
  assert.equal((await send({ text: "x".repeat(20001) })).status, 413);
  assert.equal((await post("jobs/missing/messages", { text: "Hi" })).code, "not_found");
  assert.equal((await post("jobs/a/messages?extra=1", { text: "Hi" })).code, "invalid_request");
  for (let index = 0; index < 20; index++) assert.equal((await send({ text: "Message " + index })).status, 200);
  const full = await send({ text: "One more" });
  assert.deepEqual([full.status, full.code], [409, "queue_full"]);
  assert.deepEqual(writes(), []);
  // Queues belong to one account.
  assert.equal((await call("jobs/a", { as: "member@example.org" })).chat_queue.length, 0);
  // A message without a mode still queues, even when the queue is full.
  assert.equal((await send({ text: "Now" })).code, "queue_full");
  assert.equal((await send({ text: "Now", mode: "steer" })).result, "steered");
});

test("deleting a session removes its queue and turns, other sessions stay", async () => {
  const { post, core, documents } = setup();
  core.jobs.push({ id: "b", task_id: "b", status: "running", prompt: "B", events: [note("B works.")] });
  core.claim("a", [note("A works.")]);
  for (const id of ["a", "b"]) {
    await post("jobs/" + id + "/messages", { text: "Now", mode: "steer" });
    await post("jobs/" + id + "/messages", { text: "Later", mode: "queue" });
  }
  await post("jobs/a/delete");
  const read = name => JSON.parse(documents[name].text).accounts[owner];
  assert.deepEqual(Object.keys(read("document").queue), ["default/b"]);
  assert.deepEqual(Object.keys(read("details")).filter(key => key.startsWith("chat/")), ["chat/default/b"]);
});

test("a steered message sends only its text, and the next turn keeps the settings of the session", async () => {
  const { post, core } = setup();
  core.claim("a", [note("One.")]);
  assert.equal((await post("jobs/a/messages", { text: "Now", mode: "steer" })).result, "steered");
  assert.deepEqual(core.calls.find(row => row.path === "jobs/a/resume").body, { text: "Now" });

  for (const [asked, expected] of [[{ provider: "ollama", model: "qwen3" }, ["ollama", "qwen3"]], [{ provider: "auto", model: "auto" }, [undefined, undefined]]]) {
    const next = setup();
    Object.assign(next.core.claim("a"), asked);
    await next.post("jobs/a/messages", { text: "Next", mode: "queue" });
    next.core.finish("a", "Done.");
    await next.poll();
    const { body } = next.core.calls.find(row => row.path === "tasks/submit");
    assert.deepEqual([body.provider, body.model], expected);
  }
});

test("a queued message is marked as not sent when Core refuses to show its job", async () => {
  const { post, poll, core, sendQueued, documents, writes } = setup();
  core.claim("a");
  await post("jobs/a/messages", { text: "Next", mode: "queue" });
  await poll();
  core.blocked = new Set(["a"]);
  core.finish("a", "Done.");
  await poll();
  for (let turn = 0; turn < 3; turn++) await poll();
  assert.equal(await sendQueued(), false);
  assert.deepEqual(writes(), []);
  const [item] = JSON.parse(documents.document.text).accounts[owner].queue["default/a"];
  assert.deepEqual([item.text, item.failed], ["Next", "forbidden"]);
});
