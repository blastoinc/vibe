// Runs the real coding page script against a small page model and counts what live updates read.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { activitySteps, patchFiles, taskFailure } from "../website/public/vibe/activity.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { sessionChoice } from "../website/public/vibe/session-repos.mjs";
import { pullsChange, sessionPulls } from "../website/public/vibe/pulls.mjs";
import * as modelPicker from "../website/public/vibe/model-picker.mjs";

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
  addEventListener() {}
  scrollIntoView() {}
  focus() {}
  reset() {}
}
const settle = async () => { for (let turn = 0; turn < 30; turn++) await tick(); };

async function page(lang = "en") {
  const items = {}, reads = [], polls = [], replies = {}, nodes = [];
  const $ = id => items[id] ??= new Item();
  const jobs = ["a", "b"].map(id => ({ task_id: id, title: "Job " + id, status: "waiting", prompt: "Prompt " + id }));
  const respond = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const document = { hidden: false, documentElement: { hasAttribute: () => false }, body: new Item(), createElement: tag => new Item(tag),
    getElementById: $, querySelector: selector => selector === "main" ? new Item() : null, querySelectorAll: () => [], addEventListener() {} };
  const copy = (key, values) => t(key, lang, values);
  runInNewContext(source.replace(/^import .*$/gm, "").replace('import("./help.mjs");', ""), {
    document, Option: class extends Item {}, URL, URLSearchParams, Intl, CSS: { escape: String, supports: () => true },
    location: { origin: "https://vibe.example.org", search: "?project=default", pathname: "/vibe/", hash: "" },
    localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => null, removeItem() {} },
    navigator: { platform: "Win32" }, window: { addEventListener() {} },
    matchMedia: () => ({ matches: true, addEventListener() {} }), setInterval: poll => polls.push(poll), setTimeout() {}, clearTimeout() {},
    performance: { mark() {}, measure() {}, getEntriesByName: () => [] },
    BlastoUI: { toast() {}, statusStrip: { update() {} } }, action: async (control, task, { onError }) => { try { await task(); } catch (error) { onError(error); } },
    localizePage: () => ({ copy, lang }), showSuspension: () => false, localeFor: () => lang, starterChoices() {}, mountTrust() {}, mountRepoPickers() {},
    ...modelPicker, openSessionRepos() {}, pullsChange, sessionPulls, sessionChoice, activitySteps, patchFiles, taskFailure, markdown: String, formatDateTime: String, formatTime: String, localTimeZone: () => "UTC",
    translatedValue: (key, language, fallback) => { try { return t(key, language); } catch { return fallback; } },
    fetch: async () => respond(200, {}),
    guardedFetch: async (url, { method }) => {
      const path = url.pathname.slice("/api/coding/".length);
      if (path.startsWith("jobs/") && method === "GET") {
        const id = path.slice(5);
        reads.push(id);
        return replies[id]?.() ?? respond(200, jobs.find(job => job.task_id === id));
      }
      if (path === "projects") return respond(200, { projects: [{ id: "default", name: "Default", repos: [] }], providers: {} });
      if (path === "state") return respond(200, { jobs, counts: {}, nodes, paused: false });
      return respond(200, { ok: true, accounts: [], stops: [], migration: { completed_at: "2026-12-25T00:00:00Z" } });
    },
  });
  await settle();
  const poll = async (times = 1) => { while (times--) { await polls[0](); await settle(); } };
  const open = async id => { $("jobs").children.find(row => row.dataset.id === id).children[0].onclick({}); await settle(); };
  return { $, jobs, nodes, reads, replies, respond, poll, open, count: id => reads.filter(read => read === id).length };
}

test("transient errors keep polling and a late error does not stop a newer read", async () => {
  const { $, replies, respond, poll, open, count } = await page();
  replies.a = () => respond(502, { ok: false, code: "core_unavailable" });
  await open("a");
  const before = count("a");
  await poll(3);
  assert.equal(count("a"), before + 3);
  assert.equal($("error").textContent, t("coding.error.core_unavailable", "en"));

  let release;
  replies.a = () => new Promise(resolve => { release = () => resolve(respond(403, { ok: false, code: "forbidden" })); });
  await open("a");
  delete replies.a;
  await open("a");
  release();
  await settle();
  const reads = count("a");
  await poll(2);
  assert.equal(count("a"), reads + 2);
  assert.match($("prompt").textContent, /Prompt a/);
});

test("only work that a live worker can do spins in the session list", async () => {
  const { $, jobs, nodes, poll } = await page();
  const pr = "https://github.com/team/web/pull/7", worker = { node_id: "w1", role: "worker", status: "online" };
  const dot = async (job, ...workers) => {
    nodes.splice(0, nodes.length, ...workers);
    jobs.splice(0, jobs.length, { task_id: "a", title: "Job a", prompt: "Prompt a", ...job });
    await poll(5);
    return $("jobs").children[0].children[0].children.find(item => item.className === "badge").dataset.dot;
  };
  // Yellow: an open pull request or a question. Green: all pull requests merged. No dot: nothing merged and nothing to answer.
  for (const job of [{ status: "review", pr_url: pr }, { status: "completed", pr_url: pr }, { status: "pr", pr_url: pr }, { status: "needs_human" },
    { status: "merged", pr_url: pr, prs: [{ url: pr, merge_status: "merged" }, { url: "https://github.com/team/web/pull/8", merge_status: "open" }], merge_status: "open" }])
    assert.equal(await dot(job, worker), "yellow", JSON.stringify(job));
  for (const job of [{ status: "review" }, { status: "completed" }, { status: "validated" }, { status: "pushed" }])
    assert.equal(await dot(job, worker), undefined, JSON.stringify(job));
  assert.equal(await dot({ status: "merged", pr_url: pr }, worker), "green");
  assert.equal(await dot({ status: "review", pr_url: pr, merge_status: "merged" }, worker), "green");
  assert.equal(await dot({ status: "blocked" }, worker), "red");
  assert.equal(await dot({ status: "stopped" }, worker), undefined);

  // A worker that was removed and added back has a new entry next to the old one.
  const removed = { ...worker, node_id: "w0", status: "offline", revoked: true };
  const running = { status: "running", node_id: "w1", lease_expires_at: 1 };
  assert.equal(await dot(running, removed, worker), "blue");
  assert.equal(await dot({ ...running, node_id: "w0" }, removed, worker), "yellow");
  assert.equal(await dot({ ...running, node_id: "hidden" }, worker), "blue");
  assert.equal(await dot({ status: "waiting" }, removed, worker), "blue");
  assert.equal(await dot({ status: "waiting" }, removed), "yellow");
  assert.equal(await dot({ status: "waiting" }, removed, { node_id: "m1", role: "model_server", status: "online" }), "yellow");
  assert.equal(await dot({ status: "waiting" }), "blue");
});
