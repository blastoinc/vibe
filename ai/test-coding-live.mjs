// Runs the real coding page script against a small page model: sending, switching sessions, starting, polling and streaming.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { activitySteps, patchFiles, taskFailure } from "../website/public/vibe/activity.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { repoName } from "../website/public/vibe/repo-picker.mjs";
import { sessionChoice } from "../website/public/vibe/session-repos.mjs";
import { pullsChange, sessionPulls } from "../website/public/vibe/pulls.mjs";
import * as modelPicker from "../website/public/vibe/model-picker.mjs";
import { catalog } from "../blasto/facts.mjs";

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
  get firstElementChild() { return this.children.find(child => child instanceof Item); }
  append(...items) { for (const item of items) this.insertBefore(item, null); }
  replaceChildren(...items) { this.own = ""; this.children = []; this.append(...items); }
  insertBefore(item, next) {
    if (item instanceof Item) {
      item.remove();
      item.box = this;
    }
    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, item);
  }
  remove() { if (this.box) this.box.children = this.box.children.filter(item => item !== this); }
  setAttribute(name, value) { this.attributes[name] = value; }
  querySelector(selector) { return this.found[selector] ??= new Item(); }
  querySelectorAll() { return []; }
  matches(selector) { return selector === this.tag; }
  closest() { return null; }
  contains() { return false; }
  addEventListener(name, run) { this["on" + name] = run; }
  click() { return this.onclick({}); }
  scrollIntoView() {}
  focus() {}
  reset() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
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

async function page({ lang = "en", anchors = true, uploads = false, bootstrap = false, streams = true, jobs, hash = "", handoff, own = project, accounts = [], replies = {}, kept = {}, memory, prepare } = {}) {
  jobs ??= ["a", "b"].map(id => ({ task_id: id, title: "Job " + id, status: "running", prompt: "Prompt " + id }));
  const items = {}, moves = [], calls = [], polls = [], shared = [], listeners = {}, asked = [], answers = [], reloads = [], toasts = [], timers = [], times = [], marks = new Set();
  Source.all = [];
  const $ = id => items[id] ??= new Item();
  const respond = (status, body) => ({ ok: status < 400, status, json: async () => structuredClone(body) });
  const document = { hidden: false, dialog: null, documentElement: { hasAttribute: () => false }, body: new Item(), createElement: tag => new Item(tag),
    getElementById: $, querySelector: selector => selector === "main" ? new Item() : selector === "dialog[open]" ? document.dialog : null,
    querySelectorAll: () => [], addEventListener(name, run) {
      const before = listeners[name];
      listeners[name] = event => { before?.(event); run(event); };
    } };
  const copy = (key, values) => t(key, lang, values);
  const state = { counts: {}, nodes: [], paused: false };
  const context = {
    document, Option: class extends Item { constructor(text, value) { super("option"); Object.assign(this, { own: text, value }); } }, URL, URLSearchParams, Intl, CSS: { escape: String, supports: name => name !== "overflow-anchor" || anchors },
    location: { origin: "https://vibe.example.org", search: "?project=default" + (handoff ? "&handoff=" + handoff.id : ""), pathname: "/vibe/", hash,
      assign: address => moves.push(address) },
    localStorage: { getItem: key => memory?.[key] ?? null, setItem(key, value) { (memory ?? kept)[key] = value; } },
    sessionStorage: { getItem: key => kept[key] ?? null, setItem(key, value) { kept[key] = value; }, removeItem(key) { delete kept[key]; } },
    navigator: { platform: "MacIntel" }, window: { addEventListener(name, run) { listeners[name] = run; } },
    history: { replaceState(state, title, address) { context.location.hash = ""; moves.push(address); } },
    matchMedia: () => ({ matches: true, addEventListener() {} }), setInterval: (poll, delay) => polls.push({ poll, delay }),
    setTimeout: (run, delay, ...values) => timers.push({ run: () => run(...values), delay }) - 1, clearTimeout: index => { delete timers[index]; },
    performance: { mark: name => marks.add(name), getEntriesByName: name => times.filter(time => time === name),
      measure(name, start) { assert.ok(!start || marks.has(start), start); times.push(name); } },
    BlastoUI: { toast: text => toasts.push(text), statusStrip: { update() {} },
      confirmDialog: async (message, options) => { asked.push([message, options.confirmLabel]); return answers.shift(); } }, action: async (control, task, { onError }) => { try { await task(); } catch (error) { onError(error); } },
    localizePage: () => ({ copy, lang }), showSuspension: () => false, localeFor: () => lang, starterChoices() {}, mountTrust() {}, mountRepoPickers() {},
    ...modelPicker, pullsChange, sessionPulls, openSessionRepos: options => { context.dialog = options; }, sessionChoice, enhanceRepoInput: (input, config) => ({ reload() { reloads.push(config.accountId()); } }), repoName, crypto: { randomUUID: () => "new-id" }, activitySteps, patchFiles, taskFailure, markdown: String, formatDateTime: String, formatTime: String, localTimeZone: () => "UTC",
    translatedValue: (key, language, fallback) => { try { return t(key, language); } catch { return fallback; } },
    sharedRead: async path => { shared.push(path); return { ok: true, status: 200, data: { user: { email: "ada.lovelace@example.org" } } }; },
    FormData, fetch: async url => respond(200, uploads && url === "/api/attachments/policy" ? { ok: true, policy: catalog("attachmentPolicy") } : {}),
    guardedFetch: async (url, { method, body }) => {
      if (url === "/api/attachments") return replies.upload(body.get("file"));
      if (url.pathname.startsWith("/api/projects/")) {
        calls.push(method ?? "GET");
        if (body) Object.assign(handoff, JSON.parse(body));
        return respond(200, { project: handoff });
      }
      const path = url.pathname.slice("/api/coding/".length);
      calls.push(method + " " + path);
      if (replies[path]) return replies[path](body && JSON.parse(body));
      if (path === "bootstrap") return bootstrap ? respond(200, { ok: true, projects: project, state: { ...state, jobs: [...jobs].reverse() }, job: jobs[0] ?? null }) : respond(404, { error: "no" });
      if (path.startsWith("jobs/") && method === "GET") return respond(200, jobs.find(job => "jobs/" + job.task_id === path));
      if (path === "projects" && method === "POST") return respond(201, JSON.parse(body));
      if (path === "projects") return respond(200, own);
      if (path === "state") return respond(200, { ...state, jobs: [...jobs].reverse() }); // Core lists new sessions last.
      return respond(200, { ok: true, accounts });
    },
    ...(streams && { EventSource: Source }),
  };
  prepare?.($);
  runInNewContext(source.replace(/^import .*$/gm, "").replace('import("./help.mjs");', ""), context);
  const early = [...calls];
  await settle();
  const poll = async (times = 1) => { while (times--) { polls[0].poll(); await settle(); } };
  const row = id => $("jobs").children.find(item => item.dataset.id === id) ?? $("jobs").children.flatMap(item => item.children).find(item => item.dataset?.id === id);
  const choose = id => row(id).children[0].onclick({});
  const press = async text => {
    $("spec").value = text;
    $("submit").onsubmit({ preventDefault() {}, submitter: $("send") });
  };
  return { $, moves, kept, jobs, state, calls, repoDialog: () => { $("repo").onclick({}); return context.dialog; }, polls, early, replies, shared, asked, answers, reloads, toasts, timers, times, respond, document, listeners, poll, choose, press, row,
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
  test("every pull request of the session stays in reach after a follow-up message (" + lang + ")", async () => {
    const url = number => "https://github.com/team/shop/pull/" + number;
    const links = item => [...(item.tag === "a" ? [item] : []), ...(item.children ?? []).flatMap(links)];
    const prs = [{ url: url(1), title: "Build the shop", merge_status: "merged" }, { url: url(2), merge_status: "open" }];
    const job = { id: "b", task_id: "b", title: "Shop", status: "running", prompt: "Add a cart", prs };
    const { $, jobs, open, poll } = await page({ lang, jobs: [job], streams: false });
    await open("b");
    assert.deepEqual([$("prLink").hidden, $("prLink").href, $("prLink").textContent, $("prLink").title],
      [false, url(2), t("coding.open_pr", lang) + " · " + t("coding.pr_open", lang), t("coding.pr_open", lang)]);
    assert.deepEqual(links($("pull")).map(({ href, textContent, target, rel }) => [href, textContent, target, rel]),
      [[url(1), "Build the shop", "_blank", "noopener noreferrer"], [url(2), "team/shop #2", "_blank", "noopener noreferrer"]]);
    assert.equal($("pull").children[0], "", "no card and no merge button for an earlier turn");

    // The turn ends with a pull request of its own, which gets the card and the only merge button.
    jobs[0] = { ...job, status: "review", pr_url: url(3), pr_title: "Add a cart", pr_head: "0123456789", merge_status: "open",
      prs: [...prs, { url: url(3), title: "Add a cart", merge_status: "open" }] };
    await poll(5);
    const [card, list] = $("pull").children;
    assert.equal($("prLink").href, url(3));
    assert.deepEqual([card.children[0].textContent, card.children[1].textContent, card.children[2].href, card.children[3].textContent],
      ["Add a cart", t("coding.pr_open", lang), url(3), t("coding.merge", lang)]);
    assert.deepEqual(links(list).map(link => link.href), [url(3), url(1), url(2)]);
    assert.equal(list.ariaLabel, t("coding.pull_requests", lang));

    // The newest turn names a merged one again and does not know its status. The list does.
    jobs[0] = { ...jobs[0], pr_url: url(1), merge_status: undefined };
    await poll(5);
    assert.equal($("prLink").title, t("coding.pr_merged", lang));
    assert.deepEqual([$("pull").children[0].children.length, $("pull").children[0].children[2].href], [3, url(1)], "no merge button");
  });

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
  $("newTask").onclick({});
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
  $("newTask").onclick({});
  replies["tasks/submit"] = () => respond(400, { ok: false, code: "invalid_request" });
  press("Build a blog");
  await settle();
  assert.deepEqual([$("spec").value, $("error").textContent], ["Build a blog", t("coding.could_not_queue_work", "en")]);
  replies["tasks/submit"] = () => respond(400, { ok: false, code: "repo_not_in_project" });
  press("Build a blog");
  await settle();
  assert.deepEqual([$("spec").value, $("error").textContent], ["Build a blog", t("coding.error.repo_not_in_project", "en")]);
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

test("a placeholder gives way to an error", async () => {
  const { $, replies, respond, open } = await page({ streams: false });
  replies["jobs/b"] = () => respond(500, { error: "stack trace" });
  await open("b");
  assert.equal($("activity").children.length, 0);
  assert.notEqual($("error").textContent, "");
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
  assert.deepEqual(first.early, ["GET bootstrap", "GET copy"]);
  assert.deepEqual(first.shared, ["/api/auth/me"]);
  assert.equal(first.$("accountName").textContent, "");
  assert.equal(first.$("account").title, "ada.lovelace");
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

for (const lang of ["en", "es"]) {
  test("stopping a task asks first and does nothing without a yes (" + lang + ")", async () => {
    const { $, asked, answers, open, count } = await page({ lang });
    await open("a");
    const stop = $("stop");
    stop.textContent = t("coding.stop_task", lang);
    answers.push(false, true);
    stop.onclick({ currentTarget: stop });
    await settle();
    assert.equal(count("POST jobs/a/stop"), 0);
    stop.onclick({ currentTarget: stop });
    await settle();
    assert.equal(count("POST jobs/a/stop"), 1);
    const question = [t("coding.confirm_interrupt", lang, { id: "Job a" }), t("coding.stop_task", lang)];
    assert.deepEqual(asked, [question, question]);
  });
}

for (const lang of ["en", "es"]) {
  test("files wait in the composer, upload once and go out with the message (" + lang + ")", async () => {
    const { $, replies, respond, press, count } = await page({ lang, uploads: true });
    const pick = async (...files) => { $("fileInput").onchange({ target: { files, value: "x" } }); await settle(); };
    const chips = () => $("files").children.map(item => item.children[0].textContent);
    assert.equal($("attach").hidden, false);
    await pick(new File(["a"], "a.txt"), new File(["b"], "b.txt"));
    await pick(new File(["x"], "run.exe"));
    assert.equal($("error").textContent, "run.exe · " + t("coding.error.attachment_blocked", lang));
    await pick(...Array.from({ length: 9 }, () => new File(["x"], "x.txt")));
    assert.equal($("error").textContent, t("coding.error.attachment_count", lang, { limit: 10 }));
    assert.deepEqual(chips(), ["a.txt", "b.txt"]);
    assert.equal($("send").hidden, false);

    // The second file is refused, so everything returns to the composer.
    const uploaded = [], bodies = [];
    replies.upload = file => {
      uploaded.push(file.name);
      return uploaded.length === 2 ? respond(413, { ok: false, code: "attachment_too_large", values: { limit: 5 }, error: "other language" })
        : respond(201, { ok: true, attachment: { id: "id-" + file.name } });
    };
    replies["jobs/a/messages"] = body => { bodies.push(body); return respond(200, { ok: true, result: "queued" }); };
    await press("");
    assert.deepEqual($("sending").children.map(item => item.textContent), ["a.txt, b.txt", t("coding.uploading_files", lang)]);
    assert.deepEqual(chips(), []);
    await settle();
    assert.equal($("error").textContent, t("coding.error.attachment_too_large", lang, { limit: 5 }));
    assert.deepEqual(chips(), ["a.txt", "b.txt"]);
    assert.equal(count("POST jobs/a/messages"), 0);

    await press("Read these");
    await settle();
    assert.deepEqual(uploaded, ["a.txt", "b.txt", "b.txt"]);
    assert.deepEqual(bodies, [{ text: "Read these", attachment_ids: ["id-a.txt", "id-b.txt"] }]);
    assert.deepEqual([chips(), $("spec").value], [[], ""]);
    await pick(new File(["c"], "c.txt"));
    $("files").children[0].children[2].onclick({});
    assert.deepEqual(chips(), []);
  });
}

test("a plan from Pulse asks for a repository, then waits in the composer of a project that has it", async () => {
  const other = { projects: [...project.projects, { id: "shop", name: "Shop", repos: ["Team/Shop"] }], providers: {} };
  for (const [chosen, target, made] of [["https://github.com/team/shop", "shop", 0], ["team/fresh", "new-id", 1]]) {
    const plan = { id: "plan-1", name: "Deal Folder", starter_brief: "# Deal Folder" };
    const { $, moves, kept, count } = await page({ handoff: plan, own: other });
    const dialog = $("handoffDialog"), form = dialog.querySelector("form"), alert = dialog.querySelector("[role=alert]");
    assert.equal(dialog.open, true);
    assert.equal($("handoffName").textContent, "Deal Folder");
    const send = async () => {
      const button = new Item("button");
      button.closest = () => dialog;
      form.onsubmit({ preventDefault() {}, submitter: button });
      await settle();
    };
    await send();
    assert.equal(alert.textContent, t("coding.error.repo_required", "en"));
    assert.equal(count("PATCH"), 0);
    form.elements.repo.value = chosen;
    await send();
    assert.equal(alert.textContent, "");
    assert.equal(plan.repo, repoName(chosen));
    assert.equal(count("POST projects"), made);
    assert.equal(count("POST tasks/submit"), 0, "nothing runs before the person sends the plan");
    assert.equal(kept["vibe.starter." + target], "# Deal Folder");
    assert.equal(kept["vibe.coding.repo." + target], made ? "team/fresh" : "Team/Shop");
    assert.deepEqual(moves, ["/vibe/?project=" + target]);
  }
});

test("a plan survives the change to the first project", async () => {
  const { moves } = await page({ handoff: { id: "plan-1", name: "Plan" }, own: { projects: [{ id: "shop", name: "Shop", repos: [] }] } });
  assert.equal(moves[0], "/vibe/?project=shop&handoff=plan-1");
});

test("a plan can use a repository from another GitHub account", async () => {
  const plan = { id: "plan-1", name: "Plan" };
  const { $, kept, reloads } = await page({ handoff: plan, accounts: [{ id: "gh-1", account_label: "me", is_default: true }, { id: "gh-2", account_label: "team" }] });
  const account = $("handoffAccount"), form = $("handoffDialog").querySelector("form");
  assert.equal(account.hidden, false);
  assert.deepEqual(account.children.map(item => item.value), ["gh-1", "gh-2"]);
  assert.equal(account.value, "gh-1");
  account.value = "gh-2";
  account.onchange();
  assert.deepEqual(reloads, ["gh-1", "gh-2"], "the list follows the account");
  form.elements.repo.value = "team/fresh";
  const button = new Item("button");
  button.closest = () => $("handoffDialog");
  form.onsubmit({ preventDefault() {}, submitter: button });
  await settle();
  assert.equal(kept["vibe.coding.github.new-id"], "gh-2");
});

test("a session sends all its repositories and shows them while it runs", async () => {
  const { $, jobs, replies, respond, press, repoDialog, open } = await page({ jobs: [] });
  assert.equal($("repoName").textContent, t("coding.current_checkout", "en"));
  const dialog = repoDialog();
  assert.deepEqual([...dialog.own], []);
  dialog.onDone(["team/api", "team/web"]);
  assert.deepEqual([$("repoName").textContent, $("repoCount").textContent], ["team/api", "+1"]);
  let sent;
  replies["tasks/submit"] = body => {
    sent = body;
    jobs.push({ task_id: "n", title: "New", status: "running", prompt: body.spec, repo: "team/api", repos: body.repos });
    return respond(200, { task_ids: ["n"] });
  };
  press("Build a blog");
  await settle();
  assert.deepEqual([sent.repo, sent.repos], ["team/api", ["team/api", "team/web"]]);
  await open("n");
  assert.deepEqual([$("repo").disabled, $("repoCount").textContent], [true, "+1"]);

  // The first repository of a project ends the free choice.
  dialog.onAdded(["team/hidden"], "another");
  assert.deepEqual([...repoDialog().own], []);
  dialog.onAdded(["team/docs"], dialog.project);
  assert.deepEqual([...repoDialog().chosen], ["team/docs"]);
});

for (const lang of ["en", "es"]) {
  // A finished session with the Approve button, as the page shows it.
  const finished = async () => {
    const approve = new Item("button");
    const view = await page({ lang, jobs: [{ task_id: "a", title: "Job a", status: "review", prompt: "Prompt a", review: { version: 3, cleared: false } }],
      prepare: $ => $("reviewActions").append(approve) });
    assert.equal(view.$("reviewActions").hidden, false);
    return { ...view, approve: async () => { approve.onclick({}); await settle(); } };
  };

  test("approving a session confirms it (" + lang + ")", async () => {
    const { $, jobs, replies, respond, toasts, approve } = await finished();
    let sent;
    replies.review = body => {
      sent = body;
      jobs[0] = { ...jobs[0], review: { version: 4, cleared: true } };
      return respond(200, { ok: true, items: [{ task_id: "a", version: 4 }] });
    };
    await approve();
    assert.deepEqual(sent, { action: "approve", items: [{ task_id: "a", version: 3 }] });
    assert.deepEqual(toasts, [t("coding.cleared", lang)]);
    assert.equal($("reviewActions").hidden, true);
    assert.equal($("state").textContent, t("coding.cleared", lang));
    assert.equal($("error").textContent, "");
  });

  test("a refused approval says why (" + lang + ")", async () => {
    const { $, replies, respond, toasts, approve, poll } = await finished();
    replies.review = () => respond(403, { error: "no", code: "forbidden" });
    await approve();
    assert.equal($("error").textContent, t("coding.error.forbidden", lang));
    await poll(5);
    assert.equal($("error").textContent, t("coding.error.forbidden", lang), "the reason stays while the page refreshes");
    assert.equal($("reviewActions").hidden, false);
    assert.deepEqual(toasts, []);
  });

  test("an approval of a changed session works on the next try (" + lang + ")", async () => {
    const { $, jobs, replies, respond, toasts, approve } = await finished();
    const versions = [];
    replies.review = ({ items: [{ version }] }) => {
      versions.push(version);
      if (version !== 5) {
        jobs[0] = { ...jobs[0], review: { version: 5, cleared: false } };
        return respond(409, { error: "no", code: "conflict" });
      }
      jobs[0] = { ...jobs[0], review: { version: 6, cleared: true } };
      return respond(200, { ok: true, items: [{ task_id: "a", version: 6 }] });
    };
    await approve();
    assert.equal($("error").textContent, t("coding.approve_conflict", lang));
    assert.deepEqual(toasts, []);
    await approve();
    assert.deepEqual(versions, [3, 5]);
    assert.equal($("error").textContent, "");
    assert.deepEqual(toasts, [t("coding.cleared", lang)]);
  });
}

test("a session that was already approved counts as approved", async () => {
  const approve = new Item("button");
  const { $, jobs, replies, respond, toasts } = await page({ jobs: [{ task_id: "a", title: "Job a", status: "review", prompt: "Prompt a", review: { version: 3, cleared: false } }],
    prepare: $ => $("reviewActions").append(approve) });
  replies.review = () => {
    jobs[0] = { ...jobs[0], review: { version: 4, cleared: true } };
    return respond(409, { error: "no", code: "conflict" });
  };
  approve.onclick({});
  await settle();
  assert.equal($("error").textContent, "");
  assert.equal($("reviewActions").hidden, true);
  assert.deepEqual(toasts, [t("coding.cleared", "en")]);
});

test("a session is read while the pointer rests on it, and opening it joins that request", async () => {
  const jobs = ["a", "b", "c", "d"].map(id => ({ task_id: id, title: "Job " + id, status: "review", prompt: "Prompt " + id }));
  const { $, row, timers, count, replies, respond, choose, poll } = await page({ jobs });
  const over = (id, name) => row(id).children[0]["onpointer" + name]();
  // Passing over the list reads nothing.
  over("b", "enter");
  assert.equal(timers.at(-1).delay, 100);
  over("b", "leave");
  assert.equal(timers.at(-1), undefined);
  // The answer is there before the click, which then needs no request.
  over("b", "enter");
  timers.at(-1).run();
  await settle();
  over("b", "down");
  assert.equal(count("GET jobs/b"), 1);
  choose("b");
  assert.equal($("prompt").textContent, "Prompt b");
  await settle();
  assert.equal(count("GET jobs/b"), 1);

  // A finger or a quick click opens the session while its request is on the way.
  const c = gate(replies, "jobs/c");
  over("c", "down");
  choose("c");
  assert.equal($("activity").children[0].className, "skeleton");
  await settle();
  c(respond(200, jobs[2]));
  await settle();
  assert.equal($("prompt").textContent, "Prompt c");
  assert.equal(count("GET jobs/c"), 1);

  // A failed early read stays silent, and opening the session asks again.
  replies["jobs/d"] = () => respond(500, { error: "x" });
  over("d", "down");
  await settle();
  assert.equal($("error").textContent, "");
  delete replies["jobs/d"];
  choose("d");
  await settle();
  assert.equal($("prompt").textContent, "Prompt d");
  // Older than the next refresh, it is only shown until the current one arrives.
  await poll(5);
  jobs[1] = { ...jobs[1], prompt: "Prompt b, edited" };
  choose("b");
  assert.equal($("prompt").textContent, "Prompt b");
  await settle();
  assert.equal($("prompt").textContent, "Prompt b, edited");
});

test("each session keeps its unsent text, its files and the reading place", async () => {
  const history = ["One", "Two"].map(text => ({ task_id: "a", status: "finished", messages: [text], report: "Done." }));
  const jobs = [{ task_id: "a", title: "A", status: "running", prompt: "Three", chat_history: history }, { task_id: "b", title: "B", status: "running", prompt: "B" }];
  const { $, open, replies, respond, press, choose } = await page({ jobs, uploads: true });
  const chips = () => $("files").children.map(item => item.children[0].textContent);
  $("spec").value = "For a";
  $("fileInput").onchange({ target: { files: [new File(["a"], "a.txt")], value: "x" } });
  await settle();
  $("thread").scrollTop = -900;
  $("history").children.forEach((turn, index) => { turn.offsetHeight = 500 + index; });
  await open("b");
  assert.deepEqual([$("spec").value, chips(), $("thread").scrollTop], ["", [], 0]);
  $("spec").value = "For b";
  $("newTask").onclick({});
  await settle();
  assert.equal($("spec").value, "");
  $("spec").value = "Something new";
  await open("a");
  assert.deepEqual([$("spec").value, chips(), $("thread").scrollTop], ["For a", ["a.txt"], -900]);
  assert.deepEqual($("history").children.map(turn => turn.style.containIntrinsicBlockSize), ["auto 500px", "auto 501px"]);
  await open("b");
  assert.deepEqual([$("spec").value, chips()], ["For b", []]);
  $("newTask").onclick({});
  assert.equal($("spec").value, "Something new");

  // A refused message goes back to its own session, above what was typed there since.
  await open("b");
  const answer = gate(replies, "jobs/b/messages");
  press("Add a footer");
  $("spec").value = "And a header";
  choose("a");
  await settle();
  answer(respond(502, { ok: false, code: "core_unavailable" }));
  await settle();
  assert.equal($("spec").value, "For a");
  await open("b");
  assert.equal($("spec").value, "Add a footer\n\nAnd a header");
});

test("unsent text goes along when the page itself moves on", async () => {
  const { $, jobs, replies, respond, press, choose, open, poll } = await page({ jobs: [], streams: false });
  // Typed before there was any session.
  $("spec").value = "Hello";
  jobs.push({ task_id: "one", title: "One", status: "running", prompt: "First" });
  await poll(5);
  assert.deepEqual([$("prompt").textContent, $("spec").value], ["First", "Hello"]);
  // The queued message becomes the next turn.
  jobs[0] = { ...jobs[0], status: "review", chat_next: "two" };
  jobs.push({ task_id: "two", title: "Two", status: "running", prompt: "Second" });
  await poll(5);
  assert.deepEqual([$("prompt").textContent, $("spec").value], ["Second", "Hello"]);
  // The first message of a new session is on its way while the person goes on typing.
  $("newTask").onclick({});
  const answer = gate(replies, "tasks/submit");
  press("Build a shop");
  await settle();
  $("spec").value = "Use blue";
  jobs.push({ task_id: "new", title: "New", status: "running", prompt: "Build a shop" });
  answer(respond(200, { ok: true, task_ids: ["new"] }));
  await settle();
  assert.deepEqual([$("prompt").textContent, $("spec").value], ["Build a shop", "Use blue"]);
  // A finished session takes the message as its next turn.
  for (const job of jobs) job.status = "completed";
  $("spec").value = "";
  await poll(5);
  const continued = (from, task_id, title, prompt) => {
    jobs.find(job => job.task_id === from).chat_next = task_id;
    jobs.push({ task_id, title, status: "completed", prompt });
    return respond(200, { ok: true, result: "sent", task_id });
  };
  const next = gate(replies, "jobs/new/messages");
  press("Add a cart");
  await settle();
  $("spec").value = "With icons";
  next(continued("new", "cart", "Cart", "Add a cart"));
  await settle();
  assert.deepEqual([$("prompt").textContent, $("spec").value], ["Add a cart", "With icons"]);
  // Someone who opened another session meanwhile stays there with the text typed in it.
  const later = gate(replies, "jobs/cart/messages");
  press("Add a footer");
  await open("two");
  $("spec").value = "For two";
  later(continued("cart", "footer", "Footer", "Add a footer"));
  await settle();
  assert.deepEqual([$("prompt").textContent, $("spec").value], ["Second", "For two"]);
  // Text typed in a session that was opened while a new one starts belongs there.
  $("newTask").onclick({});
  const last = gate(replies, "tasks/submit");
  press("Add search");
  choose("one");
  $("spec").value = "For one";
  await settle();
  jobs.push({ task_id: "search", title: "Search", status: "completed", prompt: "Add search" });
  last(respond(200, { ok: true, task_ids: ["search"] }));
  await settle();
  assert.deepEqual([$("prompt").textContent, $("spec").value], ["Add search", ""]);
  choose("one");
  await settle();
  assert.equal($("spec").value, "For one");
});

test("a reply stays in the row of its session under the first name", async () => {
  const group = { chat_jobs: ["a", "a2"], chat_title: "Job a" };
  const { $, jobs, calls, replies, respond, press, poll, choose } = await page({ streams: false,
    jobs: ["a", "b"].map(id => ({ task_id: id, title: "Job " + id, status: "completed", prompt: "Prompt " + id })) });
  const list = () => $("jobs").children.map(line => [line.dataset.id, line.children[0].children[0].textContent]);
  choose("a");
  await settle();
  replies["jobs/a/messages"] = () => {
    Object.assign(jobs[0], { ...group, chat_next: "a2" });
    jobs.push({ task_id: "a2", title: "Lets do A", status: "running", prompt: "Lets do A", ...group });
    return respond(200, { ok: true, result: "sent", task_id: "a2" });
  };
  press("Lets do A");
  await settle();
  assert.deepEqual(list().toSorted(), [["a2", "Job a"], ["b", "Job b"]]);
  assert.deepEqual([$("title").textContent, $("prompt").textContent], ["Job a", "Lets do A"]);
  await poll(5);
  assert.equal($("prompt").textContent, "Lets do A", "a poll does not leave the session");

  // Deleting the session removes all its turns, the newest first.
  const deleted = () => calls.filter(call => call.endsWith("/delete"));
  replies["jobs/a2/delete"] = () => { jobs.splice(jobs.findIndex(job => job.task_id === "a2"), 1); return respond(200, { ok: true }); };
  replies["jobs/a/delete"] = () => { jobs.splice(jobs.findIndex(job => job.task_id === "a"), 1); return respond(200, { ok: true }); };
  $("actions").children.at(-1).onclick({});
  await settle();
  $("confirmDelete").onclick({});
  await settle();
  assert.deepEqual([deleted(), list()], [["POST jobs/a2/delete", "POST jobs/a/delete"], [["b", "Job b"]]]);
});

test("only the parts of a session that changed are drawn again", async () => {
  const message = text => ({ type: "message", summary: text });
  const turn = text => ({ task_id: "a", status: "finished", messages: [text], report: "Done." });
  const job = { task_id: "a", title: "A", status: "running", prompt: "Now", chat_history: [turn("One")], events: [message("First note."), message("Second note.")], report: "Early report." };
  const { $, sources } = await page({ jobs: [job] });
  const send = async changes => { sources[0].send("job", Object.assign(job, changes)); await settle(); };
  const parts = id => [...$(id).children];
  const [title, first, second, current] = parts("activity"), [one] = parts("history"), [report] = parts("output"), [prompt] = parts("prompt");
  assert.deepEqual([first.textContent, second.textContent], ["First note.", "Second note."]);
  await send({ events: [...job.events, message("Third note.")], chat_history: [turn("One"), turn("Two")] });
  assert.deepEqual(parts("activity").map(item => item.textContent), [title, first, second].map(item => item.textContent).concat("Third note.", current.textContent));
  [title, first, second].forEach((item, index) => assert.equal(parts("activity")[index], item));
  assert.equal(parts("activity")[4], current);
  assert.equal(parts("history")[0], one);
  assert.deepEqual([parts("history").length, parts("output")[0], parts("prompt")[0]], [2, report, prompt]);
  // Only the latest steps stay, and those that stay are not drawn again.
  await send({ events: Array.from({ length: 50 }, (_, index) => message("Note " + index + ".")) });
  const last = parts("activity").at(-2);
  await send({ events: [...job.events, message("Note 50.")] });
  assert.equal(parts("activity").at(-3), last);
  assert.equal(parts("activity").at(-2).textContent, "Note 50.");
  await send({ report: "Final report.", events: [], prompt: "Later" });
  assert.deepEqual([$("output").textContent, $("prompt").textContent, parts("activity").length], ["Final report.", "Later", 2]);
  await send({ chat_history: [turn("Two")] });
  assert.deepEqual(parts("history").map(item => item.children[0].textContent), ["Two"]);
});

for (const lang of ["en", "es"]) {
  test("a message shows while the agent writes it and stays whole until the next one (" + lang + ")", async () => {
    const job = { task_id: "a", title: "A", status: "running", prompt: "Now", events: [] };
    const { $, sources } = await page({ lang, jobs: [job] });
    const send = async changes => { Object.assign(job, changes); sources[0].send("job", job); await settle(); };
    const lines = () => $("activity").children.map(item => item.textContent), label = key => t("coding." + key, lang);
    await send({ partial: "I'll check the" });
    assert.deepEqual(lines(), [label("live_activity"), "I'll check the", label("activity.writing")]);
    // Long text and code show too. The page only shortens notes that are finished.
    const long = "I'll check the tests first.\n```js\nlet a;\n```\n" + "Then the cart. ".repeat(140);
    await send({ partial: long });
    assert.deepEqual(lines(), [label("live_activity"), long.trim(), label("activity.writing")]);
    await send({ partial: undefined, events: [{ type: "message", summary: long + "Done." }] });
    assert.deepEqual(lines(), [label("live_activity"), (long + "Done.").trim(), label("activity.working")]);
    // Blasto Core shortens a long message once it is finished.
    await send({ events: [{ type: "message", summary: long.slice(0, 200) + "…" }] });
    assert.equal(lines()[1], long.trim());
    await send({ partial: "Now the cart", events: [{ type: "message", summary: long + "Done." }] });
    assert.ok(lines()[1].length <= 2000, "an earlier message is short again");
    assert.deepEqual(lines().slice(2), ["Now the cart", label("activity.writing")]);
    // Records are not prose, and a turn that ended writes nothing.
    await send({ partial: '{"secret":1' });
    assert.doesNotMatch(lines().join(), /secret/);
    await send({ partial: "Half a sent", status: "review" });
    assert.doesNotMatch(lines().join(), /Half/);
  });
  test("archiving shows at once and comes back with the reason after a refusal (" + lang + ")", async () => {
    const jobs = ["a", "b", "c"].map(id => ({ task_id: id, title: "Job " + id, status: "review", prompt: "Prompt " + id }));
    const { $, replies, respond, row, open, poll, choose } = await page({ lang, jobs });
    const list = () => $("jobs").children.map(item => item.dataset.id).join("");
    const archive = id => row(id).children[1].children[1].children[0].onclick({});
    await open("a");
    await open("b");
    let answer = gate(replies, "jobs/b/archive");
    archive("b");
    assert.equal(list(), "ac");
    assert.equal($("prompt").textContent, "Prompt a", "the next session opens without waiting");
    // A refresh from before the answer does not bring it back.
    await poll(5);
    assert.equal(list(), "ac");
    answer(respond(403, { code: "forbidden", error: "no" }));
    await settle();
    assert.equal(list(), "abc");
    assert.deepEqual([$("prompt").textContent, $("error").textContent], ["Prompt b", t("coding.error.forbidden", lang)]);

    // A session that the person opened meanwhile stays open.
    answer = gate(replies, "jobs/b/archive");
    archive("b");
    choose("c");
    answer(respond(403, { code: "forbidden", error: "no" }));
    await settle();
    assert.deepEqual([list(), $("prompt").textContent], ["abc", "Prompt c"]);

    replies["jobs/b/archive"] = () => { jobs[1] = { ...jobs[1], archived_at: "2026-01-01" }; return respond(200, { ok: true }); };
    archive("b");
    await settle();
    assert.deepEqual([list(), $("error").textContent], ["ac", ""]);
    $("archivedToggle").onclick({});
    await settle();
    assert.equal(list(), "b");
    answer = gate(replies, "jobs/b/unarchive");
    archive("b");
    assert.equal($("jobs").textContent, t("coding.no_archived", lang));
    jobs[1] = { ...jobs[1], archived_at: null };
    answer(respond(200, { ok: true }));
    await settle();
    $("archivedToggle").onclick({});
    await settle();
    assert.equal(list(), "abc");
  });
}

test("text that grows below the reading place does not move it", async () => {
  for (const anchors of [true, false]) {
    const job = { task_id: "a", title: "A", status: "running", prompt: "Now", events: [] };
    const { $, sources } = await page({ anchors, jobs: [job] }), thread = $("thread");
    Object.defineProperty(thread, "scrollHeight", { get: () => 1000 + $("activity").textContent.length });
    const send = async partial => { sources[0].send("job", { ...job, partial }); await settle(); };
    await send("One");
    thread.scrollTop = -300;
    await send("One two");
    assert.equal(thread.scrollTop, anchors ? -300 : -304, "browsers that hold the place do it themselves");
    // At the end, the newest text stays in view.
    thread.scrollTop = 0;
    await send("One two three");
    assert.equal(thread.scrollTop, 0);
  }
});
test("the browser's developer tools get each time once, and nothing else learns of it", async () => {
  const task = (task_id, status, events = []) => ({ task_id, title: "Job " + task_id, status, prompt: "Prompt", events });
  const { $, jobs, replies, respond, calls, press, open, poll, times } = await page({ streams: false,
    jobs: [task("a", "completed", [{ type: "message", summary: "An earlier reply." }]), task("b", "completed")] });
  let read = 0;
  const since = () => times.slice(read, read = times.length).map(name => name.replace("blasto ", ""));
  assert.deepEqual(since(), ["first screen"]);
  const opening = $("title").textContent.at(-1), other = opening === "a" ? "b" : "a";
  await open(other);
  await open(opening);
  await open(opening);
  assert.deepEqual(since(), ["session opened", "session opened"]);
  for (const list of ["archived", "active"]) {
    $("archivedToggle").onclick({});
    await settle();
  }
  assert.deepEqual([$("title").textContent, since()], ["Job " + opening, []], "the page opened this session itself");
  await open("a");
  since();

  const submit = async (id, status = 200) => {
    replies["tasks/submit"] = () => respond(status, status === 200 ? { ok: true, task_ids: [id] } : { error: "no", code: "forbidden" });
    if (status === 200) jobs.push(task(id, "running"));
    $("newTask").onclick({});
    press("Build a shop");
    await settle();
  };
  const step = async (id, event) => {
    jobs.find(job => job.task_id === id).events.push(event);
    await poll(5);
  };
  await submit("refused", 403);
  assert.deepEqual(since(), [], "a refused message opens nothing");
  await open("a");
  await step("a", { type: "message", summary: "One more line." });
  assert.deepEqual(since(), ["session opened"], "a refused message has no reply");
  await submit("shop");
  await step("shop", { type: "thinking", summary: "Hm" });
  assert.deepEqual(since(), ["session opened"], "a step without words is not the reply");
  await step("shop", { type: "message", summary: "I'll start with the cart." });
  await step("shop", { type: "message", summary: "Now the footer." });
  assert.deepEqual(since(), ["first word"]);

  // Someone who looks at another session meanwhile does not wait for the first word.
  jobs.find(job => job.task_id === "shop").status = "completed";
  await poll(5);
  await submit("next");
  await open("a");
  await step("next", { type: "message", summary: "Done already." });
  await open("next");
  assert.deepEqual(since(), ["session opened", "session opened", "session opened"]);
  assert.match($("activity").textContent, /Done already/);
  assert.deepEqual(calls.filter(call => /time|metric|perf/i.test(call)), []);
});
test("Approve goes away at once and returns after a refusal, also when the refresh fails", async () => {
  const approve = new Item("button");
  const { $, replies, respond } = await page({ jobs: [{ task_id: "a", title: "Job a", status: "review", prompt: "Prompt a", review: { version: 3, cleared: false } }],
    prepare: $ => $("reviewActions").append(approve) });
  const answer = gate(replies, "review");
  approve.onclick({});
  assert.equal($("reviewActions").hidden, true);
  replies.state = () => respond(500, { error: "x" });
  answer(respond(403, { error: "no", code: "forbidden" }));
  await settle();
  assert.deepEqual([$("reviewActions").hidden, $("error").textContent], [false, t("coding.error.forbidden", "en")]);
});

// The page while Core works on its first answer, with the saved copy of Vibe already there.
const answer = (status, body) => ({ ok: status < 400, status, json: async () => structuredClone(body) });
const buttons = item => [...(item.tag === "button" ? [item] : []), ...(item.children ?? []).flatMap(buttons)];
async function startSlowly({ saved, copy = {}, sameOrder, ...options }) {
  const replies = {}, release = gate(replies, "bootstrap");
  const [first] = saved, { events, report, patch, ...summary } = first ?? {};
  replies.copy = () => answer(200, { ok: true, online: true, projects: project.projects, schedules: [], detail_saved: !!events,
    jobs: [...saved].reverse().map(({ events, report, patch, ...job }) => ({ ...job, prompt: job.prompt.slice(0, 80) })),
    // The copy has the same fields as Core, mostly in another order.
    ...(first && { job: sameOrder ? first : { ...summary, ...(events && { events, patch, report }) } }), ...copy });
  const found = await page({ ...options, jobs: saved, replies, prepare: $ => $("reviewActions").append(new Item("button")) });
  // The first answer brings jobs. now is what Core holds once it has answered, when that differs.
  return { ...found, async core(jobs = saved, job = jobs[0], now = jobs) {
    found.jobs.splice(0, Infinity, ...now);
    release(answer(200, { ok: true, projects: project, state: { ...found.state, jobs: [...jobs].reverse() }, job }));
    await settle();
  }, async refuse(status, code) {
    release(answer(status, { ok: false, code }));
    await settle();
  } };
}
const changes = calls => calls.filter(call => !call.startsWith("GET "));
const pull = "https://github.com/team/shop/pull/1";
const finished = (id, more) => ({ id, task_id: id, title: "Job " + id, status: "review", prompt: "Prompt " + id, events: [{ type: "message", summary: "I built " + id }],
  report: "Done with " + id, patch: "", review: { version: 3, cleared: false }, ...more });

for (const [lang, sameOrder] of [["en", false], ["es", true]]) {
  test("the saved copy shows at once, and an equal answer of Core changes nothing on screen (" + lang + ")", async () => {
    const saved = [finished("a", { pr_url: pull, merge_status: "open", pr_head: "0123456789" }), finished("b")];
    const { $, core, calls, times, sources, timers } = await startSlowly({ lang, saved, sameOrder });
    assert.deepEqual($("jobs").children.map(row => row.children[0].textContent), ["Job a " + t("coding.status.review", lang), "Job b " + t("coding.status.review", lang)]);
    assert.deepEqual([$("title").textContent, $("prompt").textContent, $("output").textContent], ["Job a", "Prompt a", "Done with a"]);
    assert.match($("activity").textContent, /I built a/);
    assert.equal($("projects").children.map(item => item.textContent).join(), "Default");
    assert.deepEqual(times, ["blasto first screen"]);

    // Buttons that depend on the state of the session wait for Core's answer, and nothing follows the copy.
    const off = () => ["pull", "actions", "reviewActions"].map(id => buttons($(id)).map(item => !!item.disabled));
    assert.deepEqual([$("reviewActions").hidden, off()], [false, [[true], [true, true], [true]]]);
    assert.deepEqual([sources.length, calls], [0, ["GET bootstrap", "GET copy"]]);

    // Only a slow Core is worth a word.
    assert.equal($("notice").hidden, false, "the page model starts without hidden parts");
    $("notice").hidden = true;
    timers.find(timer => timer?.delay === 2000).run();
    assert.deepEqual([$("notice").hidden, $("notice").textContent], [false, t("ui.stillWorking", lang)]);

    $("spec").value = "Then add";
    $("thread").scrollTop = -40;
    const parts = () => ["jobs", "projects", "history", "prompt", "activity", "output"].flatMap(id => $(id).children);
    const before = parts();
    await core();
    parts().forEach((part, index) => assert.equal(part, before[index]));
    assert.equal(parts().length, before.length);
    assert.deepEqual([$("title").textContent, $("spec").value, $("thread").scrollTop, $("notice").hidden], ["Job a", "Then add", -40, true]);
    assert.deepEqual([$("reviewActions").hidden, off()], [false, [[false], [false, false], [false]]]);
    for (const path of ["projects", "state", "jobs/a"]) assert.ok(!calls.includes("GET " + path), path);
    assert.deepEqual(times, ["blasto first screen"]);
  });

  test("a message sent on the saved copy waits, and stays unsent when another session opens (" + lang + ")", async () => {
    const saved = [finished("a", { status: "stopped", review: undefined }), finished("b")];
    // Without another session, a new one takes the text.
    for (const [left, title] of [[[saved[1]], "Job b"], [[], t("coding.new_session", lang)]]) {
      const { $, core, press, calls } = await startSlowly({ lang, saved });
      press("Add a footer");
      await settle();
      assert.deepEqual([changes(calls), $("spec").value], [[], "Add a footer"]);
      await core(left);
      assert.deepEqual([$("title").textContent, $("spec").value, $("error").textContent], [title, "Add a footer", t("coding.not_sent_here", lang)]);
      assert.deepEqual(changes(calls), []);
    }
  });
}

test("a message sent on the saved copy follows the state that Core reports", async () => {
  for (const [status, call] of [["stopped", "POST jobs/a/messages"], ["completed", "POST jobs/a/messages"],
    ["needs_human", "POST jobs/a/answer"], ["waiting", "POST jobs/a/append"]]) {
    const saved = finished("a", { status: "stopped", review: undefined });
    const { core, press, calls } = await startSlowly({ saved: [saved] });
    press("Add a footer");
    await settle();
    assert.deepEqual(changes(calls), []);
    await core([{ ...saved, status }]);
    assert.deepEqual(changes(calls), [call]);
  }
});

test("text for a session that is archived on the saved copy stays with it", async () => {
  for (const ids of [["a", "b"], ["a"]]) {
    const { $, core, row, jobs, open, replies } = await startSlowly({ saved: ids.map(id => finished(id)) });
    replies["jobs/a/archive"] = () => { jobs[0] = { ...jobs[0], archived_at: "2026-01-01" }; return answer(200, { ok: true }); };
    $("spec").value = "Then add";
    row("a").children[1].children[1].children[0].onclick({});
    await settle();
    assert.equal($("spec").value, "");
    await core();
    $("archivedToggle").onclick({});
    await settle();
    await open("a");
    assert.deepEqual([$("title").textContent, $("spec").value], ["Job a", "Then add"]);
  }
});

test("archiving and deleting on the saved copy go to Core at once, and an older first answer brings nothing back", async () => {
  const saved = ["a", "b", "c"].map(id => finished(id)), before = structuredClone(saved);
  const { $, core, calls, count, row, replies, jobs, respond } = await startSlowly({ saved });
  // Core as it is: an archived session carries its date and a deleted one leaves the list.
  replies["jobs/b/archive"] = () => { jobs.find(job => job.task_id === "b").archived_at = "2026-01-01T00:00:00Z"; return respond(200, { ok: true }); };
  replies["jobs/c/delete"] = () => { jobs.splice(jobs.findIndex(job => job.task_id === "c"), 1); return respond(200, { ok: true }); };
  const menu = id => row(id).children[1].children[1].children, list = () => $("jobs").children.map(item => item.dataset.id);
  menu("b")[0].onclick({});
  menu("c")[2].onclick({});
  await settle();
  assert.equal($("deleteDialog").open, true);
  $("confirmDelete").onclick({});
  await settle();
  assert.deepEqual([list(), changes(calls)], [["a"], ["POST jobs/b/archive", "POST jobs/c/delete"]]);
  // Core read its first answer before both changes, so the page asks for the list again.
  const asked = count("GET state");
  await core(before, before[0], [...jobs]);
  assert.deepEqual([list(), $("title").textContent, count("GET state") - asked, changes(calls).length], [["a"], "Job a", 1, 2]);
});

test("Core's answer brings what changed and leaves the open session and the unsent text", async () => {
  const saved = [finished("a"), finished("b")];
  const { $, core, count, row } = await startSlowly({ saved });
  $("spec").value = "Then add";
  row("a").children[1].children[1].children[2].onclick({});
  const [message] = $("activity").children.slice(-1);
  await core([finished("c", { title: "Newer" }), { ...saved[0], report: "Done, with a footer", review: { version: 4, cleared: false }, chat_next: "c" }]);
  assert.deepEqual($("jobs").children.map(item => item.dataset.id), ["c", "a"]);
  assert.deepEqual([$("title").textContent, $("output").textContent, $("spec").value], ["Job a", "Done, with a footer", "Then add"]);
  assert.equal($("activity").children.at(-1), message);
  assert.equal($("nextTurn").hidden, false, "the next message is one press away");
  assert.deepEqual([count("GET jobs/a"), $("reviewActions").children[0].disabled], [1, false]);
  assert.deepEqual([$("deleteDialog").open, $("deleteMessage").textContent], [true, t("coding.confirm_delete_session", "en", { name: "Job a" })]);
});

test("a session whose details are not saved keeps its placeholder until Core answers", async () => {
  const saved = [{ id: "a", task_id: "a", title: "Job a", status: "running", prompt: "Prompt a" }, finished("b")];
  const { $, core, calls, open, choose, row, sources } = await startSlowly({ saved });
  const waiting = () => [$("title").textContent, $("prompt").textContent, $("activity").children[0].className];
  assert.deepEqual(waiting(), ["Job a", "", "skeleton"]);
  row("a").children[0].onpointerdown();
  choose("a");
  await settle();
  assert.deepEqual([waiting(), calls.filter(call => call !== "GET bootstrap")], [["Job a", "", "skeleton"], ["GET copy"]]);
  // Any other session is read from Core at once, and stays open.
  await open("b");
  assert.deepEqual([$("output").textContent, calls.at(-1), sources.length], ["Done with b", "GET jobs/b", 0]);
  await open("a");
  assert.deepEqual(waiting(), ["Job a", "", "skeleton"]);
  await core([{ ...saved[0], events: [{ type: "message", summary: "Half way" }] }, saved[1]]);
  assert.match($("activity").textContent, /Half way/);
  assert.deepEqual([calls.includes("GET jobs/a"), sources.length], [false, 1]);
});

test("a copy that comes late, belongs elsewhere or was not confirmed by Core is not shown", async () => {
  const saved = [finished("a")], other = [finished("z")];
  for (const copy of [{ projects: [{ id: "other", name: "Other" }] }, { online: false }]) {
    const { $, core } = await startSlowly({ saved, copy });
    assert.deepEqual([$("jobs").children.length, $("title").textContent, $("output").textContent], [0, "", ""]);
    await core();
    assert.equal($("output").textContent, "Done with a");
  }
  // Late: after the answer, after another list was asked for, and after a refusal.
  const late = async (options, step) => {
    const replies = {}, release = gate(replies, "copy");
    const found = await page({ bootstrap: true, jobs: saved, replies, ...options });
    await step?.(found);
    const before = [found.$("title").textContent, found.$("output").textContent];
    release(answer(200, { ok: true, online: true, projects: project.projects, jobs: other, job: other[0], detail_saved: true }));
    await settle();
    assert.deepEqual([found.$("title").textContent, found.$("output").textContent], before);
    return found;
  };
  assert.equal((await late()).$("output").textContent, "Done with a");
  const held = {};
  gate(held, "bootstrap");
  const release = gate(held, "copy"), toggled = await page({ jobs: saved, replies: held });
  toggled.$("archivedToggle").onclick({});
  await settle();
  release(answer(200, { ok: true, online: true, projects: project.projects, jobs: other, job: other[0], detail_saved: true }));
  await settle();
  assert.deepEqual([toggled.$("jobs").textContent, toggled.$("output").textContent], [t("coding.no_archived", "en"), ""]);

  const no = () => answer(403, { ok: false, code: "forbidden" }), refused = { bootstrap: no, projects: no }, end = gate(refused, "copy");
  const { $ } = await page({ jobs: saved, replies: refused });
  end(answer(200, { ok: true, online: true, projects: project.projects, jobs: other, job: other[0], detail_saved: true }));
  await settle();
  assert.deepEqual([$("jobs").children.length, $("output").textContent, $("error").textContent], [0, "", t("coding.error.forbidden", "en")]);
});

test("a plan opens a new session on the saved copy too", async () => {
  const saved = [finished("a")], replies = {}, release = gate(replies, "bootstrap");
  replies.copy = () => answer(200, { ok: true, online: true, projects: project.projects, jobs: saved, job: saved[0], detail_saved: true });
  const { $, kept } = await page({ jobs: saved, replies, kept: { "vibe.starter.default": "Build the shop" } });
  assert.deepEqual([$("jobs").children.length, $("title").textContent, $("output").textContent], [1, t("coding.new_session", "en"), ""]);
  release(answer(200, { ok: true, projects: project, state: { counts: {}, nodes: [], jobs: saved }, job: saved[0] }));
  await settle();
  assert.deepEqual([$("title").textContent, $("spec").value, kept["vibe.starter.default"]], [t("coding.new_session", "en"), "Build the shop", undefined]);
});

for (const lang of ["en", "es"]) {
  test("a new session starts on the user's default model (" + lang + ")", async () => {
    const memory = {}, sent = [], replies = { "tasks/submit": body => { sent.push(body); return { ok: true, status: 200, json: async () => ({ ok: true, task_ids: ["new-" + sent.length] }) }; } };
    let own = { model_choice: "claude/opus", effort: "high" };
    replies["copy"] = () => ({ ok: true, status: 200, json: async () => ({ ok: true, online: true, projects: [], jobs: [], default_model: own }) });
    replies["default-model"] = body => { own = { effort: "", ...body }; return { ok: true, status: 200, json: async () => ({ ok: true, ...own }) }; };
    const context = await page({ lang, replies, jobs: [], own: { ...project, projects: [{ id: "default", name: "Default", repos: ["team/shop"] }] }, memory });
    const { $, press, count } = context;
    const option = id => $("modelList").children.find(item => item.children[0].textContent === (id === "auto" ? t("coding.model_auto", lang) : id));
    const marked = () => $("modelList").children.filter(item => item.children.some(part => part.textContent === t("coding.model_own", lang))).map(item => item.children[0].textContent);
    const start = async () => { await press("Build it"); await settle(); const { model_choice, effort } = sent.at(-1); return [model_choice, effort]; };

    assert.equal($("modelName").textContent, "Claude Opus");
    $("model").onclick({});
    assert.deepEqual(marked(), ["Claude Opus"]);
    assert.equal($("modelOwn").hidden, true, "nothing to change while the default is chosen");
    assert.deepEqual(await start(), ["claude/opus", "high"]);

    // Automatic for one session is sent by name, and the session after it is back on the default.
    $("newTask").onclick?.({ currentTarget: $("newTask") });
    await settle();
    $("model").onclick({});
    option("auto").onclick({});
    assert.equal($("modelOwn").hidden, false);
    assert.deepEqual(await start(), ["auto", undefined]);

    // The button saves the choice on the server.
    $("newTask").onclick?.({ currentTarget: $("newTask") });
    await settle();
    assert.equal($("modelName").textContent, "Claude Opus");
    $("model").onclick({});
    option("auto").onclick({});
    $("modelOwn").onclick({ currentTarget: $("modelOwn") });
    await settle();
    assert.deepEqual([own, count("PUT default-model"), $("modelOwn").hidden, marked()],
      [{ model_choice: "auto", effort: "" }, 1, true, [t("coding.model_auto", lang)]]);
  });
}

test("the #new address and Command+N open a new session, also before Core answers", async () => {
  const saved = [finished("a")], replies = {}, release = gate(replies, "bootstrap");
  replies.copy = () => answer(200, { ok: true, online: true, projects: project.projects, jobs: saved, job: saved[0], detail_saved: true });
  const { $, moves, open, listeners } = await page({ jobs: saved, replies, hash: "#new" });
  const shown = () => [$("title").textContent, $("output").textContent];
  assert.deepEqual([$("jobs").children.length, ...shown(), moves], [1, t("coding.new_session", "en"), "", ["/vibe/?project=default"]]);
  release(answer(200, { ok: true, projects: project, state: { counts: {}, nodes: [], jobs: saved }, job: saved[0] }));
  await settle();
  assert.deepEqual(shown(), [t("coding.new_session", "en"), ""]);
  await open("a");
  assert.deepEqual(shown(), ["Job a", "Done with a"]);
  let prevented = false;
  listeners.keydown({ key: "n", metaKey: true, preventDefault: () => { prevented = true; } });
  await settle();
  assert.deepEqual([prevented, ...shown()], [true, t("coding.new_session", "en"), ""]);
});

test("without Core the page falls back to the saved copy as before", async () => {
  const saved = [finished("a")], lost = () => answer(502, { ok: false, code: "core_unavailable" });
  const { $, calls } = await page({ jobs: saved, replies: { bootstrap: lost, projects: lost, state: lost,
    copy: () => answer(200, { ok: true, online: false, synced_at: "2026-12-28T10:00:00Z", projects: project.projects, jobs: saved, job: saved[0], detail_saved: true }) } });
  assert.deepEqual([$("notice").hidden, $("notice").textContent], [false, t("coding.offline_since", "en", { time: "2026-12-28T10:00:00Z" })]);
  assert.deepEqual([$("jobs").children.length, $("output").textContent], [1, "Done with a"]);
  assert.equal(calls.filter(call => call === "GET copy").length, 3);
});
