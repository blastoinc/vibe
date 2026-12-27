// Runs the real coding page script against a small page model and counts what live updates read.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { activitySteps, patchFiles } from "../website/public/vibe/activity.mjs";
import { findSecret, secretGuard } from "../website/public/vibe/secrets.mjs";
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
  addEventListener() {}
  scrollIntoView() {}
  focus() {}
  reset() {}
}
const buttons = item => [item, ...item.children.flatMap(child => child instanceof Item ? buttons(child) : [])].filter(child => child.tag === "button");
const settle = async () => { for (let turn = 0; turn < 30; turn++) await tick(); };

async function page(lang = "en") {
  const items = {}, reads = [], polls = [], replies = {};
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
    matchMedia: () => ({ matches: true, addEventListener() {} }), setInterval: poll => polls.push(poll), setTimeout() {}, clearTimeout() {},
    BlastoUI: { toast() {}, statusStrip: { update() {} } }, action: async (control, task, { onError }) => { try { await task(); } catch (error) { onError(error); } },
    localizePage: () => ({ copy, lang }), showSuspension: () => false, localeFor: () => lang, starterChoices() {}, mountTrust() {}, mountRepoPickers() {},
    enhanceRepoInput: () => ({ setRepos() {} }), activitySteps, patchFiles, findSecret, secretGuard, markdown: String, formatDateTime: String, formatTime: String, localTimeZone: () => "UTC",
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
      if (path === "state") return respond(200, { jobs, counts: {}, nodes: [], paused: false });
      return respond(200, { ok: true, accounts: [], stops: [], migration: { completed_at: "2026-12-25T00:00:00Z" } });
    },
  });
  await settle();
  const poll = async (times = 1) => { while (times--) { await polls[0](); await settle(); } };
  const open = async id => { $("jobs").children.find(row => row.dataset.id === id).children[0].onclick(); await settle(); };
  const refuse = () => respond(403, { ok: false, api_version: "v1", code: "safety_blocked", error: "Blocked" });
  return { $, jobs, reads, replies, respond, refuse, poll, open, count: id => reads.filter(read => read === id).length };
}

for (const lang of ["en", "es"]) {
  test("live updates stop reading a blocked job and show one refusal (" + lang + ")", async () => {
    const { $, replies, refuse, poll, open, count } = await page(lang);
    const refusal = t("coding.details_blocked", lang);
    await open("b");
    assert.match($("prompt").textContent, /Prompt b/);
    replies.a = refuse;
    await open("a");
    const before = count("a"), shown = $("activity").firstChild;
    await poll(5);
    assert.equal(count("a"), before);
    assert.equal($("activity").textContent, refusal + t("ui.retry", lang));
    assert.equal($("activity").firstChild, shown, "the refusal is announced once");
    assert.equal(shown.attributes.role, "alert");
    assert.equal($("error").textContent, "");
    assert.equal($("prompt").textContent, "");

    // Other jobs still update on every poll.
    await open("b");
    const others = count("b");
    await poll(3);
    assert.equal(count("b"), others + 3);
    assert.equal(count("a"), before);
  });
}

test("Retry, opening the job again and a new turn each allow one new read", async () => {
  const { $, replies, refuse, poll, open, count } = await page();
  replies.a = refuse;
  await open("a");
  let reads = count("a");
  await buttons($("activity"))[0].onclick();
  await poll(3);
  assert.equal(count("a"), ++reads);
  await open("b");
  await open("a");
  await poll(3);
  assert.equal(count("a"), ++reads);
  // Any successful change may have unblocked it.
  await $("toggle").onclick({ currentTarget: $("toggle") });
  await poll(3);
  assert.equal(count("a"), ++reads);

  delete replies.a;
  await buttons($("activity"))[0].onclick();
  await settle();
  assert.match($("prompt").textContent, /Prompt a/);
  assert.doesNotMatch($("activity").textContent, /Core Safety/);
  reads = count("a");
  await poll(2);
  assert.equal(count("a"), reads + 2, "a readable job is live again");
});

test("transient errors keep polling and a late refusal does not stop a newer read", async () => {
  const { $, replies, refuse, respond, poll, open, count } = await page();
  replies.a = () => respond(502, { ok: false, code: "core_unavailable" });
  await open("a");
  const before = count("a");
  await poll(3);
  assert.equal(count("a"), before + 3);
  assert.equal($("error").textContent, t("coding.error.core_unavailable", "en"));

  let release;
  replies.a = () => new Promise(resolve => { release = () => resolve(refuse()); });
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
