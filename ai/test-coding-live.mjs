// Runs the real coding page script against a small page model: sending, switching sessions, starting, polling and streaming.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { activitySteps, patchFiles } from "../website/public/vibe/activity.mjs";
import { t } from "../website/public/vibe/i18n.mjs";

const source = readFileSync(new URL("../website/public/vibe/coding.js", import.meta.url), "utf8");

class Item {
  constructor(tag = "div") {
    Object.assign(this, { tag, children: [], dataset: {}, style: {}, attributes: {}, found: {}, value: "", hidden: false, own: "" });
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    this.elements = new Proxy({}, { get: (all, name) => all[name] ??= new Item("input") });
  }
  get textContent() { return this.own + this.children.map(child => child.textContent ?? child).join(""); }
  set textContent(value) { this.children = []; this.own = value; }
  get firstChild() { return this.children[0]; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.own = ""; this.children = items; }
  setAttribute(name, value) { this.attributes[name] = value; }
  querySelector(selector) { return this.found[selector] ??= new Item(); }
  querySelectorAll() { return []; }
  matches(selector) { return selector === this.tag; }
  closest() { return null; }
  contains() { return false; }
  addEventListener(name, run) { this["on" + name] = run; }
  scrollIntoView() {}
  focus() {}
  reset() {}
}
class Source {
  static CLOSED = 2;
  static all = [];
  constructor(url) { Object.assign(this, { url, readyState: 0, heard: {} }); Source.all.push(this); }
  addEventListener(name, run) { this.heard[name] = run; }
  send(name, data) { this.readyState = 1; this.heard[name]({ data: JSON.stringify(data) }); }
  fail(readyState) { this.readyState = readyState; this.onerror(); }
  close() { this.closed = true; this.readyState = 2; }
}
const settle = async () => { for (let turn = 0; turn < 40; turn++) await tick(); };
const project = { projects: [{ id: "default", name: "Default", repos: [] }], providers: {} };

async function page({ lang = "en", bootstrap = false, streams = true, jobs, hash = "", stored = {}, accounts = [], nodes = [], kept = {} } = {}) {
  jobs ??= ["a", "b"].map(id => ({ task_id: id, title: "Job " + id, status: "running", prompt: "Prompt " + id }));
  const items = {}, assigned = [], calls = [], polls = [], replies = {}, shared = [], listeners = {};
  Source.all = [];
  const $ = id => items[id] ??= new Item();
  const respond = (status, body) => ({ ok: status < 400, status, json: async () => structuredClone(body) });
  const document = { hidden: false, dialog: null, documentElement: { hasAttribute: () => false }, body: new Item(), createElement: tag => new Item(tag),
    getElementById: $, querySelector: selector => selector === "main" ? new Item() : selector === "dialog[open]" ? document.dialog : null,
    querySelectorAll: () => [], addEventListener(name, run) { listeners[name] = run; } };
  const copy = (key, values) => t(key, lang, values);
  const state = { counts: {}, nodes, paused: false };
  const context = {
    document, Option: class extends Item {}, URL, URLSearchParams, Intl, CSS: { escape: String, supports: () => true },
    location: { origin: "https://vibe.example.org", search: "?project=default", pathname: "/vibe/", hash, assign: url => assigned.push(url) },
    localStorage: { getItem: key => stored[key] ?? null, setItem() {} },
    sessionStorage: { getItem: key => kept[key] ?? null, removeItem(key) { delete kept[key]; }, setItem(key, value) { kept[key] = value; } },
    matchMedia: () => ({ matches: true, addEventListener() {} }), setInterval: (poll, delay) => polls.push({ poll, delay }), setTimeout() {}, clearTimeout() {},
    BlastoUI: { toast() {}, statusStrip: { update() {} } }, action: async (control, task, { onError }) => { try { await task(); } catch (error) { onError(error); } },
    localizePage: () => ({ copy, lang }), showSuspension: () => false, localeFor: () => lang, starterChoices() {}, mountTrust() {}, mountRepoPickers() {},
    enhanceRepoInput: () => ({ setRepos() {} }), activitySteps, patchFiles, markdown: String, formatDateTime: String, formatTime: String, localTimeZone: () => "UTC",
    translatedValue: (key, language, fallback) => { try { return t(key, language); } catch { return fallback; } },
    sharedRead: async path => { shared.push(path); return { ok: true, status: 200, data: { user: { email: "ada.lovelace@example.org" } } }; },
    fetch: async () => respond(200, {}),
    guardedFetch: async (url, { method, body }) => {
      const path = url.pathname.slice("/api/coding/".length);
      calls.push(method + " " + path);
      if (replies[path]) return replies[path](body && JSON.parse(body));
      if (path === "bootstrap") return bootstrap ? respond(200, { ok: true, projects: project, state: { ...state, jobs: [...jobs].reverse() }, job: jobs[0] ?? null }) : respond(404, { error: "no" });
      if (path.startsWith("jobs/") && method === "GET") return respond(200, jobs.find(job => "jobs/" + job.task_id === path));
      if (path === "projects") return respond(200, project);
      if (path === "state") return respond(200, { ...state, jobs: [...jobs].reverse() }); // Core lists new sessions last.
      return respond(200, { ok: true, accounts: await accounts });
    },
    ...(streams && { EventSource: Source }),
  };
  runInNewContext(source.replace(/^import .*$/gm, "").replace('import("./help.mjs");', ""), context);
  const early = [...calls];
  await settle();
  const poll = async (times = 1) => { while (times--) { polls[0].poll(); await settle(); } };
  const row = id => $("jobs").children.find(item => item.dataset.id === id) ?? $("jobs").children.flatMap(item => item.children).find(item => item.dataset?.id === id);
  const choose = id => row(id).children[0].onclick();
  const press = async text => {
    $("spec").value = text;
    $("submit").onsubmit({ preventDefault() {}, submitter: $("send") });
  };
  return { $, assigned, kept, jobs, state, calls, polls, early, replies, shared, respond, document, listeners, poll, choose, press,
    count: call => calls.filter(item => item === call).length, sources: Source.all,
    open: async id => { choose(id); await settle(); } };
}
// Holds one answer until the test lets it go.
function gate(replies, path) {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  replies[path] = () => held;
  return answer => { delete replies[path]; release(answer); };
}

for (const lang of ["en", "es"]) {
  test("a message shows at once and settles into the session (" + lang + ")", async () => {
    const { $, jobs, replies, respond, press, count } = await page({ lang });
    const answer = gate(replies, "jobs/a/messages");
    press("Add a footer");
    // Nothing has been awaited yet, so this is what the person sees right after the key press.
    assert.equal($("sending").hidden, false);
    assert.deepEqual($("sending").children.map(item => item.textContent), ["Add a footer", t("coding.activity.working", lang)]);
    assert.equal($("sending").children[1].role, "status");
    assert.equal($("spec").value, "");
    // A second press while the first is on its way sends nothing and keeps the new words.
    $("spec").value = "And a header";
    $("submit").onsubmit({ preventDefault() {}, submitter: $("send") });
    await settle();
    assert.equal(count("POST jobs/a/messages"), 1);
    assert.equal($("spec").value, "And a header");
    jobs[0] = { ...jobs[0], chat_queue: [{ id: "1", text: "Add a footer", failed: null }] };
    answer(respond(200, { ok: true, result: "queued" }));
    await settle();
    assert.equal($("sending").children.length, 0);
    assert.match($("queued").textContent, /Add a footer/);
    assert.equal($("spec").value, "And a header", "words typed meanwhile stay");
    assert.equal($("error").textContent, "");
  });

  test("a refused message leaves the thread and returns to the composer (" + lang + ")", async () => {
    const { $, replies, respond, press } = await page({ lang });
    for (const [typed, expected] of [["", "Add a footer"], ["  ", "Add a footer"], ["And a header", "Add a footer\n\nAnd a header"]]) {
      const answer = gate(replies, "jobs/a/messages");
      press("Add a footer");
      await settle();
      $("spec").value = typed;
      answer(respond(502, { ok: false, code: "core_unavailable", error: "ECONNREFUSED 10.0.0.1 at Socket.connect" }));
      await settle();
      assert.equal($("sending").children.length, 0);
      assert.equal($("spec").value, expected);
      assert.equal($("error").textContent, t("coding.error.core_unavailable", lang));
    }
  });
}

test("a new session shows its message until the session itself does", async () => {
  const { $, jobs, replies, respond, press, count } = await page({ jobs: [{ task_id: "old", title: "Old", status: "review", prompt: "Old work", review: { version: 1, folder: "", labels: [] } }] });
  $("newTask").onclick();
  await settle();
  const answer = gate(replies, "tasks/submit");
  press("Build a shop");
  await settle();
  assert.equal($("sending").hidden, false);
  assert.match($("sending").textContent, /^Build a shop/);
  jobs.unshift({ task_id: "new", status: "waiting", prompt: "Build a shop" });
  const session = gate(replies, "jobs/new");
  answer(respond(200, { ok: true, task_ids: ["new"] }));
  await settle();
  assert.equal($("sending").hidden, false, "the message stays while the new session loads");
  session(respond(200, jobs[0]));
  await settle();
  assert.equal($("sending").children.length, 0);
  assert.equal($("prompt").textContent, "Build a shop");
  assert.equal(count("POST tasks/submit"), 1);

  // The words come back after a refusal, but never after the message was accepted.
  $("newTask").onclick();
  replies["tasks/submit"] = () => respond(400, { ok: false, code: "invalid_request" });
  press("Build a blog");
  await settle();
  assert.deepEqual([$("spec").value, $("error").textContent], ["Build a blog", t("coding.could_not_queue_work", "en")]);
  replies["tasks/submit"] = () => { replies.state = () => respond(500, { error: "x" }); return respond(200, { ok: true, task_ids: ["next"] }); };
  press("Build a blog");
  await settle();
  assert.equal($("spec").value, "");
  assert.equal($("sending").children.length, 0);
});

test("a sent message stays with its own session", async () => {
  const { $, replies, respond, press, open } = await page();
  const answer = gate(replies, "jobs/a/messages");
  press("Add a footer");
  await open("b");
  assert.equal($("sending").hidden, true);
  await open("a");
  assert.equal($("sending").hidden, false);
  answer(respond(200, { ok: true }));
  await settle();
  assert.equal($("sending").children.length, 0);
});

test("a session seen before shows at once, a new one shows a placeholder", async () => {
  const { $, jobs, replies, respond, choose, open } = await page();
  assert.equal($("prompt").textContent, "Prompt a");
  const b = gate(replies, "jobs/b");
  choose("b");
  const [placeholder] = $("activity").children;
  assert.deepEqual([placeholder.className, placeholder.role, placeholder.ariaLabel], ["skeleton", "status", t("coding.loading", "en")]);
  assert.equal($("title").textContent, "Job b");
  await settle();
  b(respond(200, jobs[1]));
  await settle();
  assert.equal($("prompt").textContent, "Prompt b");
  assert.ok($("activity").children.every(item => item.className !== "skeleton"));

  const a = gate(replies, "jobs/a");
  choose("a");
  assert.equal($("prompt").textContent, "Prompt a", "the kept copy needs no answer");
  await settle();
  a(respond(200, { ...jobs[0], prompt: "Prompt a, edited" }));
  await settle();
  assert.equal($("prompt").textContent, "Prompt a, edited");

  // An answer for a session that was left never replaces the one on screen.
  const late = gate(replies, "jobs/b");
  choose("b");
  await open("a");
  late(respond(200, { ...jobs[1], prompt: "Late" }));
  await settle();
  assert.doesNotMatch($("prompt").textContent, /Late/);
});

test("a placeholder gives way to an error, and a blocked or deleted session is not kept", async () => {
  const { $, jobs, replies, respond, choose, open } = await page({ streams: false });
  replies["jobs/b"] = () => respond(500, { error: "stack trace" });
  await open("b");
  assert.equal($("activity").children.length, 0);
  assert.notEqual($("error").textContent, "");
  replies["jobs/a"] = () => respond(403, { ok: false, code: "safety_blocked" });
  await open("a");
  assert.match($("activity").textContent, new RegExp(t("coding.details_blocked", "en")));
  delete replies["jobs/b"];
  await open("b");
  const held = gate(replies, "jobs/a");
  choose("a");
  assert.equal($("prompt").textContent, "", "the blocked details never come back from memory");
  held(respond(200, jobs[0]));
  await settle();
  assert.equal($("prompt").textContent, "Prompt a");
});

test("only the latest sessions are kept", async () => {
  const jobs = Array.from({ length: 25 }, (_, index) => ({ task_id: "s" + index, title: "S" + index, status: "review", prompt: "Prompt " + index }));
  const { $, choose, open } = await page({ jobs });
  for (const { task_id } of jobs) await open(task_id);
  choose("s24");
  choose("s20");
  assert.equal($("prompt").textContent, "Prompt 20");
  await settle();
  choose("s0");
  assert.equal($("activity").children[0].className, "skeleton");
});

test("an older turn opened by hand stays, also when its kept copy is out of date", async () => {
  const jobs = [{ task_id: "one", title: "One", status: "running", prompt: "First" }, { task_id: "b", title: "B", status: "review", prompt: "B" }];
  const { $, open } = await page({ jobs, streams: false });
  await open("b");
  jobs[0] = { ...jobs[0], status: "review", chat_next: "two" };
  jobs.push({ task_id: "two", title: "Two", status: "running", prompt: "Second" });
  await open("one");
  assert.equal($("prompt").textContent, "First");
  assert.equal($("nextTurn").hidden, false);
});

test("one request starts the page, and older servers still answer part by part", async () => {
  const first = await page({ bootstrap: true });
  assert.equal(first.count("GET bootstrap"), 1);
  for (const path of ["projects", "state", "jobs/a"]) assert.equal(first.count("GET " + path), 0, path);
  assert.equal(first.$("prompt").textContent, "Prompt a");
  assert.deepEqual(first.early, ["GET bootstrap"]);
  assert.deepEqual(first.shared, ["/api/auth/me"]);
  assert.equal(first.$("accountName").textContent, "ada.lovelace");
  // The first answers are used once. Afterwards the page reads again.
  await first.poll(5);
  assert.ok(first.count("GET state") > 0);

  const older = await page();
  for (const path of ["projects", "state", "jobs/a"]) assert.ok(older.count("GET " + path) > 0, path);
  assert.equal(older.$("prompt").textContent, "Prompt a");
  assert.equal(older.$("error").textContent, "");
});

test("without a stream the page reads every second while work runs and rests otherwise", async () => {
  const { jobs, state, polls, count, poll, document } = await page({ streams: false });
  assert.deepEqual(polls.map(item => item.delay), [1000]);
  const reads = async times => { const before = count("GET state"); await poll(times); return count("GET state") - before; };
  assert.equal(await reads(5), 5);
  document.hidden = true;
  assert.equal(await reads(10), 0);
  document.hidden = false;
  document.dialog = {};
  assert.equal(await reads(10), 0);
  document.dialog = null;
  for (const job of jobs) job.status = "review";
  await poll(5);
  assert.equal(await reads(20), 4, "finished work is read every fifth second");
  for (const job of jobs) job.status = "waiting";
  state.paused = true;
  await poll(5);
  assert.equal(await reads(20), 4, "held work does not hurry");
  state.paused = false;
  await poll(5);
  assert.equal(await reads(5), 5);
});

test("a lost Core is asked every fifth second", async () => {
  const { replies, respond, count, poll } = await page({ streams: false });
  replies.state = () => respond(500, { error: "x" });
  await poll(1);
  const before = count("GET state");
  await poll(20);
  assert.equal(count("GET state") - before, 4);
});

test("the open session streams, and the list then rests", async () => {
  const { $, jobs, sources, count, poll, open } = await page();
  assert.equal(sources.length, 1);
  assert.equal(sources[0].url, "/api/coding/jobs/a/stream?project=default");
  const state = count("GET state");
  await poll(3);
  assert.equal(count("GET state") - state, 3, "polling goes on until the stream speaks");
  sources[0].send("job", jobs[0]);
  await settle();
  const before = [count("GET state"), count("GET jobs/a")];
  await poll(20);
  assert.deepEqual([count("GET state") - before[0], count("GET jobs/a") - before[1]], [4, 0]);

  sources[0].send("job", { ...jobs[0], events: [{ type: "message", summary: "I'll add the cart." }] });
  await settle();
  assert.match($("activity").textContent, /I'll add the cart\./);
  // Another session closes this stream and opens its own.
  await open("b");
  assert.deepEqual([sources[0].closed, sources.length, sources[1].url], [true, 2, "/api/coding/jobs/b/stream?project=default"]);
  sources[0].send("job", { ...jobs[0], prompt: "Late" });
  await settle();
  assert.equal($("prompt").textContent, "Prompt b");
});

test("a finished job closes the stream and refreshes the list at once", async () => {
  const { $, jobs, sources, count } = await page();
  sources[0].send("job", jobs[0]);
  await settle();
  const before = count("GET state");
  jobs[0] = { ...jobs[0], status: "review", report: "The shop is ready." };
  sources[0].send("job", jobs[0]);
  sources[0].heard.end({ data: '{"reason":"settled"}' });
  await settle();
  assert.match($("output").textContent, /The shop is ready\./);
  assert.equal(count("GET state") - before, 1);
  assert.deepEqual([sources[0].closed, sources.length], [true, 1]);
});

test("polling returns while a stream reconnects, is refused or goes silent", async () => {
  const { jobs, sources, count, poll } = await page();
  const reads = async times => { const before = count("GET state"); await poll(times); return count("GET state") - before; };
  sources[0].send("job", jobs[0]);
  await settle();
  sources[0].fail(0);
  assert.equal(await reads(3), 3);
  assert.equal(sources.length, 1, "the browser connects again on its own");
  sources[0].send("job", jobs[0]);
  await settle();
  assert.ok(await reads(5) <= 1);

  // A refusal, for example too many streams, pauses the next attempt.
  sources[0].fail(2);
  assert.equal(await reads(10), 10);
  assert.equal(sources.length, 1);
  await poll(25);
  assert.equal(sources.length, 2);

  // The server ends the stream after a failed read.
  sources[1].heard.end({ data: '{"reason":"error"}' });
  assert.equal(await reads(3), 3);
  await poll(5);
  assert.equal(sources.length, 3);
  // A stream without any word for a minute is replaced.
  sources[2].send("job", jobs[0]);
  await settle();
  await poll(62);
  assert.deepEqual([sources[2].closed, sources.length], [true, 4]);
});

test("a stream that ends with a safety refusal hides the details at once and never reads them again", async () => {
  for (const lang of ["en", "es"]) {
    const { $, sources, count, poll, choose } = await page({ lang });
    assert.notEqual($("prompt").textContent, "");
    const reads = count("GET jobs/a");
    sources[0].heard.end({ data: '{"reason":"error","code":"safety_blocked"}' });
    assert.ok($("activity").textContent.includes(t("coding.details_blocked", lang)));
    assert.equal($("prompt").textContent, "");
    await poll(12);
    assert.equal(count("GET jobs/a"), reads, "live updates skip the blocked session");
    assert.equal(sources.length, 1);
    choose("a");
    await settle();
    assert.equal(count("GET jobs/a"), reads + 1, "opening it again allows one new read");
    assert.notEqual($("prompt").textContent, "");
  }
});

test("a change reads the session again instead of trusting the stream's last word", async () => {
  const { $, jobs, sources, count, replies, respond, press } = await page();
  sources[0].send("job", jobs[0]);
  await settle();
  const before = count("GET jobs/a");
  replies["jobs/a/messages"] = () => {
    jobs[0] = { ...jobs[0], chat_queue: [{ id: "1", text: "Add a footer", failed: null }] };
    return respond(200, { ok: true });
  };
  press("Add a footer");
  await settle();
  assert.ok(count("GET jobs/a") > before);
  assert.match($("queued").textContent, /Add a footer/);
});

test("a hidden page neither streams nor polls and catches up when it returns", async () => {
  const { sources, count, document, listeners } = await page();
  document.hidden = true;
  listeners.visibilitychange();
  assert.equal(sources[0].closed, true);
  const before = count("GET state");
  document.hidden = false;
  listeners.visibilitychange();
  await settle();
  assert.equal(sources.length, 2);
  assert.equal(count("GET state") - before, 1);
});

test("a first message without GitHub goes on to the start page with its words", async () => {
  const first = await page({ jobs: [] });
  assert.equal(first.$("welcome").hidden, false);
  await first.press("A recipe box");
  await settle();
  assert.deepEqual(first.assigned, ["/vibe/start.html"]);
  assert.equal(first.kept["vibe.start.idea"], "A recipe box");
  assert.equal(first.count("POST tasks/submit"), 0);
  // A message that is faster than the account list waits for it.
  let known;
  const listed = new Promise(resolve => { known = resolve; });
  const quick = await page({ jobs: [], accounts: listed });
  await quick.press("A quiz");
  await settle();
  assert.deepEqual([quick.assigned.length, quick.count("POST tasks/submit")], [0, 0]);
  known([]);
  await settle();
  assert.deepEqual([quick.assigned, quick.count("POST tasks/submit")], [["/vibe/start.html"], 0]);
  // With GitHub connected, or with a project folder on a computer, the message is sent as before.
  for (const options of [{ accounts: [{ id: "g1", account_label: "casey", for_jobs: true }] }, { stored: { "vibe.coding.local": "1" } }]) {
    const ready = await page({ jobs: [], ...options });
    ready.replies["tasks/submit"] = () => ready.respond(200, { task_ids: ["n"] });
    await ready.press("A recipe box");
    await settle();
    assert.deepEqual(ready.assigned, []);
    assert.equal(ready.count("POST tasks/submit"), 1);
  }
  // Machines cannot use an account from Connectors, so it does not replace the setup.
  const browsing = await page({ jobs: [], accounts: [{ id: "g0", account_label: "hub", for_jobs: false }] });
  await browsing.press("A recipe box");
  await settle();
  assert.deepEqual([browsing.assigned, browsing.count("POST tasks/submit")], [["/vibe/start.html"], 0]);
  assert.equal((await page()).$("welcome").hidden, true);
});

test("the first work of a new project keeps its ID when its answer was lost", async () => {
  const accounts = [{ id: "g1", account_label: "casey", for_jobs: true }];
  const open = () => page({ jobs: [], accounts, kept: { "vibe.starter.default": "A recipe box", "vibe.starter.id.default": "id-1" } });
  for (const words of ["A recipe box", "A quiz"]) {
    const { $, press, replies, respond } = await open();
    assert.equal($("spec").value, "A recipe box");
    const sent = [];
    replies["tasks/submit"] = body => { sent.push(body.id); return body.id ? respond(409, { code: "conflict" }) : respond(200, { task_ids: ["n"] }); };
    await press(words);
    await settle();
    assert.deepEqual(sent, [words === "A quiz" ? undefined : "id-1"]);
    assert.equal($("error").textContent, "");
  }
});

test("waiting work says when no computer is there to do it", async () => {
  const jobs = [{ task_id: "a", title: "Job a", status: "waiting", prompt: "A" }];
  for (const [nodes, hidden] of [[[], false], [[{ status: "offline" }, { status: "online", revoked: true }, { status: "online", role: "model_server" }], false],
    [[{ status: "online", role: "worker" }], true], [[{ status: "offline", managed: true }], true]]) {
    assert.equal((await page({ jobs, nodes })).$("noMachine").hidden, hidden, JSON.stringify(nodes));
  }
  assert.equal((await page()).$("noMachine").hidden, true, "running work needs no notice");
});
