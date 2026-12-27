// Runs the start page and the GitHub steps against a small page model.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { t } from "../website/public/vibe/i18n.mjs";
import { connectGithub, githubPage } from "../website/public/vibe/github-connect.mjs";

const read = file => readFileSync(new URL("../website/public/vibe/" + file, import.meta.url), "utf8");

class Item {
  constructor(tag = "div") { Object.assign(this, { tag, children: [], dataset: {}, attributes: {}, value: "", hidden: false, own: "", heard: {} });
    this.classList = { toggle: (name, on) => { this[name] = on; }, add() {}, remove() {} }; }
  get textContent() { return this.own + this.children.map(child => child.textContent ?? child).join(""); }
  set textContent(value) { this.children = []; this.own = value; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.own = ""; this.children = items; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, run) { this.heard[name] = run; }
  all() { return [this, ...this.children.flatMap(child => child instanceof Item ? child.all() : [])]; }
  find(text) { return this.all().findLast(item => item.textContent === text); }
  showModal() { this.open = true; }
  close() { this.open = false; this.heard.close?.(); }
  remove() { this.removed = true; }
  focus() {}
  setSelectionRange(start, end) { this.selected = this.value.slice(start, end); }
}
const settle = async () => { for (let turn = 0; turn < 40; turn++) await tick(); };

function browser(test, answers) {
  const body = new Item("body"), calls = [], copied = [];
  const globals = {
    document: { documentElement: { lang: "en" }, body, createElement: tag => new Item(tag) },
    location: { origin: "https://vibe.example.org", search: "?preferred_language=en" },
    navigator: { language: "en", languages: ["en"], clipboard: { writeText: async text => { copied.push(text); throw Error("denied"); } } },
    fetch: async url => {
      calls.push(new URL(url).pathname.split("/coding/")[1]);
      const answer = answers.shift();
      if (!answer) throw Error("offline");
      return Response.json(answer[1], { status: answer[0] });
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    test.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  test.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  return { body, calls, copied, async later(seconds) { test.mock.timers.tick(seconds * 1000); await settle(); } };
}
const begun = { user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device", expires_in: 899, interval: 5 };

test("GitHub connects with a code, and a lost connection only waits", async context => {
  const { body, calls, copied, later } = browser(context, [[200, begun], [200, { status: "pending" }], undefined, [502, {}],
    [200, { status: "connected", account: { id: "g1", account_label: "casey" } }]]);
  const connected = connectGithub();
  await settle();
  const [dialog] = body.children;
  const status = dialog.all().find(item => item.className === "github-status");
  assert.match(dialog.textContent, /WDJB-MJHT/);
  assert.equal(status.textContent, t("github.waiting", "en"));
  const open = dialog.find(t("github.open", "en"));
  assert.deepEqual([open.href, open.target, open.rel], ["https://github.com/login/device", "_blank", "noopener noreferrer"]);
  assert.equal(dialog.find(t("github.signup", "en")).href, "https://github.com/signup");
  // The desktop app refuses the clipboard. The code stays on screen.
  open.onclick();
  assert.deepEqual(copied, ["WDJB-MJHT"]);
  await later(5);
  await later(5);
  assert.equal(status.textContent, t("github.lost", "en"));
  await later(5);
  await later(5);
  assert.deepEqual(await connected, { id: "g1", account_label: "casey" });
  assert.equal(calls.length, 5);
  assert.ok(dialog.removed);
});

test("a refused, ended or missing sign-in says what to do, and closing connects nothing", async context => {
  const { body, calls, later } = browser(context, [[200, begun], [200, { status: "declined" }], [200, begun], [200, { status: "expired" }],
    [409, { code: "device_unavailable", error: "Not set up" }], [200, { ...begun, verification_uri: "https://github.com.evil.example/login/device" }]]);
  const connected = connectGithub();
  await settle();
  const [dialog] = body.children;
  const status = dialog.all().find(item => item.className === "github-status"), again = dialog.find(t("github.again", "en"));
  await later(5);
  assert.equal(status.textContent, t("github.declined", "en"));
  for (const expected of [t("github.expired", "en"), "Not set up", t("github.lost", "en")]) {
    assert.equal(again.hidden, false);
    again.onclick();
    await settle();
    await later(5);
    assert.equal(status.textContent, expected);
  }
  dialog.close();
  assert.equal(await connected, undefined);
  await later(60);
  assert.equal(calls.length, 6);
});

test("the code only ever goes to GitHub's own page", () => {
  assert.equal(githubPage("https://github.com/login/device"), "https://github.com/login/device");
  for (const page of ["http://github.com/login/device", "https://github.com.evil.example/", "https://user@github.com/", "https://github.com:444/", "javascript:alert(1)", undefined])
    assert.equal(githubPage(page), "", String(page));
});

// The start page itself. answers gives the reply of each request by its path.
async function startPage({ answers = {}, account = null, stored = {}, connects = [], agrees = false } = {}) {
  const items = {}, calls = [], assigned = [], saved = { ...stored }, kept = {};
  const $ = id => items[id] ??= new Item();
  $("private").checked = true;
  const storage = values => ({ getItem: key => values[key] ?? null, setItem: (key, value) => { values[key] = String(value); }, removeItem: key => { delete values[key]; } });
  const copy = (key, values) => t(key, "en", values);
  const context = {
    document: { getElementById: $ }, URL, Option: class extends Item { constructor(text, value) { super("option"); Object.assign(this, { own: text, value }); } },
    location: { origin: "https://vibe.example.org", assign: url => assigned.push(url) }, crypto: { randomUUID: () => "id-" + ++context.ids }, ids: 0,
    sessionStorage: storage(saved), localStorage: storage(kept), fetch: async () => Response.json({}),
    localizePage: () => ({ copy, lang: "en" }), showSuspension: () => false, translatedValue: (key, lang, fallback) => { try { return t(key, lang); } catch { return fallback; } },
    mountTrust() {}, node: (tag, props, ...children) => { const item = Object.assign(new Item(tag), props); item.append(...children); return item; },
    connectGithub: async () => connects.shift(), confirm: () => agrees,
    guardedFetch: async (url, { method, body }) => {
      const path = url.pathname.slice("/api/coding/".length), sent = body && JSON.parse(body);
      calls.push([method, path, url.searchParams.get("project"), sent]);
      const list = answers[method + " " + path];
      const [status, data] = list?.length ? list.shift() : path === "projects" ? [200, { projects: [{ id: "old", name: "Old", repos: ["casey/old"] }, { id: "default", name: "Default", repos: [] }], active_project: "default" }] :
        method === "GET" ? [200, { services: [{ id: "github", name: "GitHub", signup: "https://github.com/signup" }], account }] :
          path === "tasks/submit" ? [200, { task_ids: ["t1"] }] : [200, { project: "recipe-box", repo: "casey/recipe-box" }];
      if (status === 0) throw Error("offline");
      return Response.json(data, { status });
    },
  };
  runInNewContext("(async () => {" + read("start.js").replace(/^import .*$/gm, "") + "\n})()", context);
  await settle();
  return { $, calls, assigned, saved, kept, async send(idea) {
    $("idea").value = idea;
    $("idea").oninput?.();
    $("start").onsubmit({ preventDefault() {} });
    await settle();
  } };
}
const made = calls => calls.filter(([method]) => method === "POST");

test("one sentence connects GitHub, sets up the project and starts the first version", async () => {
  const page = await startPage({ connects: [{ id: "g1", account_label: "casey" }] });
  assert.match(page.$("services").textContent, /GitHub/);
  assert.equal(page.$("projects").textContent, "Old");
  await page.send("A recipe box");
  const [[, path, , start], [, submit, project, task]] = made(page.calls);
  assert.deepEqual([path, start], ["projects/start", { attempt: "id-1", idea: "A recipe box", private: true }]);
  assert.deepEqual([submit, project, task], ["tasks/submit", "recipe-box", { id: "id-1", spec: "A recipe box", kind: "code", work_type: "auto", repo: "casey/recipe-box" }]);
  assert.deepEqual(page.assigned, ["/vibe/?project=recipe-box"]);
  assert.equal(page.saved["vibe.start.attempt"], undefined);
  assert.equal(page.kept["vibe.coding.repo.recipe-box"], "casey/recipe-box");
  assert.match(page.$("services").textContent, /Connected as casey/);
});

test("closing the GitHub steps changes nothing, and a broken start continues under the same ID", async () => {
  const closed = await startPage();
  await closed.send("A recipe box");
  assert.equal(made(closed.calls).length, 0);
  assert.equal(closed.$("go").disabled, false);

  const page = await startPage({ account: { id: "g1", account_label: "casey", is_default: true },
    answers: { "POST projects/start": [[0], [502, { code: "unconfirmed" }]] } });
  await page.send("A recipe box");
  assert.equal(page.$("error").textContent, t("start.lost", "en"));
  await page.send("A recipe box");
  assert.equal(page.$("error").textContent, t("start.error.unconfirmed", "en"));
  await page.send("A recipe box");
  assert.deepEqual(made(page.calls).slice(0, 3).map(call => call[3].attempt), ["id-1", "id-1", "id-1"]);
  assert.deepEqual(page.assigned, ["/vibe/?project=recipe-box"]);
  await page.send("A quiz");
  assert.equal(made(page.calls).at(-2)[3].attempt, "id-2");
});

test("an ended GitHub sign-in is renewed on the way, and a first message that fails is kept", async () => {
  const page = await startPage({ account: { id: "g1", account_label: "casey", is_default: true }, connects: [{ id: "g2", account_label: "casey" }],
    answers: { "POST projects/start": [[409, { code: "github_sign_in_ended" }]], "POST tasks/submit": [[502, { code: "core_unavailable" }]] } });
  await page.send("A recipe box");
  assert.deepEqual(made(page.calls).map(([, path]) => path), ["projects/start", "projects/start", "tasks/submit"]);
  assert.equal(page.kept["vibe.coding.github.recipe-box"], "g2");
  assert.equal(page.saved["vibe.starter.recipe-box"], "A recipe box");
  assert.equal(page.saved["vibe.starter.id.recipe-box"], "id-1");
  assert.deepEqual([page.$("open").hidden, page.$("open").href], [false, "/vibe/?project=recipe-box"]);
  assert.deepEqual(page.assigned, []);
});

test("a taken name opens the options, and the words from the coding page come along", async () => {
  const page = await startPage({ account: { id: "g1" }, stored: { "vibe.start.idea": "A quiz" },
    answers: { "POST projects/start": [[409, { code: "name_taken" }]] } });
  assert.equal(page.$("idea").value, "A quiz");
  await page.send("A quiz");
  assert.equal(page.$("options").open, true);
  assert.equal(page.$("error").textContent, t("coding.error.name_taken", "en"));
  page.$("local").onclick();
  assert.equal(page.kept["vibe.coding.local"], "1");
  assert.equal(page.saved["vibe.starter.default"], "A quiz");
});

test("the start page asks for no technical word outside its options", () => {
  const html = read("start.html");
  const first = html.slice(html.indexOf("<form"), html.indexOf("<details")) + html.slice(html.indexOf("</details>"));
  for (const lang of ["en", "es"]) {
    const words = [...first.matchAll(/data-(?:copy|placeholder)="([^"]+)"/g)].map(([, key]) => t(key, lang)).join(" ");
    assert.doesNotMatch(words, /repositor|branch|\brama\b|token|clon|commit|pull request|secret/i, lang);
  }
  assert.match(read("coding.html"), /id="newProject" href="\/vibe\/start\.html"/);
});

test("a starting point fills in the description, and its open parts are asked for", async () => {
  const page = await startPage({ account: { id: "g1", account_label: "casey" } });
  const { $, calls, saved } = page;
  const press = id => $("points").children.find(item => item.textContent === t("start.point." + id, "en")).onclick();
  assert.equal($("points").children.length, 8);
  press("booking");
  assert.equal($("idea").value, t("start.point.booking.text", "en"));
  assert.equal($("idea").selected, "[kind of business]", "typing replaces the first open part");
  assert.equal(saved["vibe.start.idea"], $("idea").value);
  await page.send($("idea").value);
  assert.equal(made(calls).length, 0);
  assert.equal($("error").textContent, t("start.points_blank", "en", { part: "[kind of business]" }));
  press("quiz");
  assert.equal($("idea").value, t("start.point.quiz.text", "en"), "an unchanged starting point gives way without a question");
  $("idea").value = "My own words";
  press("shop");
  assert.equal($("idea").value, "My own words", "own words stay after a no");
  await page.send("A list with [x] marks");
  assert.equal(made(calls)[0][3].idea, "A list with [x] marks", "brackets that people type themselves are fine");
});

test("every starting point has a short name and text with something to fill in, in both languages", () => {
  const ids = [...read("start.js").match(/const points = \[([^\]]+)\]/)[1].matchAll(/"(\w+)"/g)].map(match => match[1]);
  for (const lang of ["en", "es"]) for (const id of ids) {
    assert.ok(t("start.point." + id, lang).length <= 26, id);
    assert.match(t("start.point." + id + ".text", lang), /\[[^\]]+\]/, id);
    assert.doesNotMatch(t("start.point." + id + ".text", lang), /repositor|database|base de datos|server|servidor|API/i, id);
  }
});
