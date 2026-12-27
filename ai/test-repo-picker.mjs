import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { t as translate } from "../website/public/vibe/i18n.mjs";
import { createdName, enhanceRepoInput, filterRepos, listedRepos, repoName, repoUrl, storedRepo } from "../website/public/vibe/repo-picker.mjs";

test("lists, filters and names GitHub repositories", () => {
  assert.deepEqual(listedRepos([{ full_name: "team/api", private: true }, "skip", { name: "nope" }]),
    [{ full_name: "team/api", private: true }]);
  assert.deepEqual(listedRepos({ repos: ["team/web"] }), [{ full_name: "team/web" }]);
  const repos = listedRepos([{ full_name: "team/api" }, { full_name: "team/web" }, { full_name: "other/api" }]);
  assert.deepEqual(filterRepos(repos, "TEAM/A").map(item => item.full_name), ["team/api"]);
  assert.equal(repoUrl("team/api"), "https://github.com/team/api");
  assert.equal(createdName({ repo: { full_name: "team/fresh" } }), "team/fresh");
  assert.equal(createdName({ full_name: "team/fresh" }), "team/fresh");
  assert.equal(repoName("https://github.com/team/api.git"), "team/api");
  assert.equal(storedRepo("team/api", true), "https://github.com/team/api");
  assert.equal(repoName("https://bitbucket.org/blastoinc/vibe"), "https://bitbucket.org/blastoinc/vibe");
  assert.equal(storedRepo("https://bitbucket.org/blastoinc/vibe", true), "https://bitbucket.org/blastoinc/vibe");
  assert.equal(storedRepo("https://origin.cursor.com/blastoinc/vibe", true), "https://origin.cursor.com/blastoinc/vibe");
});

// A small page that is enough to run the picker.
class Item {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), children: [], dataset: {}, attributes: {}, value: "", hidden: false, required: false, own: "" });
    this.classList = { add() {} };
  }
  get textContent() { return this.own + this.children.map(child => child.textContent ?? child).join(""); }
  set textContent(value) { this.children = []; this.own = value; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.own = ""; this.children = items; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this[name]; }
  contains(item) { return item === this || this.children.some(child => child instanceof Item && child.contains(item)); }
  after(item) { this.host = item; }
  dispatchEvent() {}
  focus() { document.activeElement = this; this.onfocus?.(); }
}
const settle = async () => { for (let turn = 0; turn < 20; turn++) await tick(); };

function page(t, lang = "en") {
  const waiting = [];
  const globals = {
    document: { documentElement: { lang }, activeElement: null, createElement: tag => new Item(tag), addEventListener() {} },
    location: { origin: "https://vibe.example.org", search: "?preferred_language=" + lang },
    fetch: url => new Promise(resolve => waiting.push({ url: new URL(url), async reply(status, body) { resolve(Response.json(body, { status })); await settle(); } })),
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  return waiting;
}
async function picker(options = {}) {
  const input = Object.assign(new Item("input"), { required: options.required === true });
  const api = enhanceRepoInput(input, { project: "default", ...options });
  await settle();
  const [chips, field, list, manual, status] = input.host.children;
  const names = () => { field.onfocus(); return list.children.map(row => row.textContent).filter(text => text.includes("/")); };
  return { input, api, chips, field, list, manual, status, names };
}
const repos = [{ full_name: "team/api", private: true }, { full_name: "team/web" }];

test("only a missing connection says that GitHub is not connected", async t => {
  for (const lang of ["en", "es"]) {
    const waiting = page(t, lang);
    for (const [status, body, key] of [
      [403, {}, "unavailable"], [403, { error: "Forbidden", code: "forbidden" }, "unavailable"], [404, { code: "github_not_connected" }, "unavailable"],
      [403, { ok: false, api_version: "v1", code: "forbidden" }, "unavailable"],
      [500, {}, "loadFailed"], [502, { code: "core_unavailable" }, "loadFailed"],
      [403, { code: "core_token_missing" }, "loadFailed"], [400, { code: "invalid_request" }, "loadFailed"],
    ]) {
      const { field, manual, status: note } = await picker();
      await waiting.shift().reply(status, body);
      assert.ok(note.textContent.startsWith(translate("repoPicker." + key, lang)), lang + " " + status + " " + body.code + ": " + note.textContent);
      assert.equal(note.children.some(item => item.tagName === "BUTTON"), key === "loadFailed");
      assert.deepEqual([field.hidden, manual.hidden], [true, false], "a repository can still be typed");
    }
    const { status: note } = await picker();
    globalThis.fetch = async () => { throw Error("Network"); };
    waiting.shift().reply(500, {});
    await settle();
    note.children.at(-1).onclick();
    await settle();
    assert.ok(note.textContent.startsWith(translate("repoPicker.loadFailed", lang)));
  }
});

test("Retry and a later load bring the repository list back", async t => {
  const waiting = page(t);
  const { input, api, field, manual, status, names } = await picker({ required: true });
  await waiting.shift().reply(503, {});
  assert.equal(manual.required, true);
  manual.value = "team/w";
  manual.oninput();
  document.activeElement = status.children.at(-1);
  status.children.at(-1).onclick();
  await settle();
  await waiting.shift().reply(200, repos);
  assert.deepEqual([field.hidden, manual.hidden, manual.required, status.textContent], [false, true, false, ""]);
  assert.equal(document.activeElement, field);
  assert.deepEqual([field.value, input.value], ["team/w", "team/w"], "typed text is kept");
  assert.equal(names().length, 1);
  field.value = "";
  assert.equal(names().length, 2);

  // The account arrives after the first request failed.
  let account = "";
  const late = await picker({ accountId: () => account });
  await waiting.shift().reply(403, { code: "forbidden" });
  assert.equal(late.field.hidden, true);
  account = "gh-1";
  const reload = late.api.reload();
  await settle();
  assert.equal(waiting[0].url.searchParams.get("account_id"), "gh-1");
  await waiting.shift().reply(200, { repos });
  assert.deepEqual(await reload, ["team/api", "team/web"]);
  assert.deepEqual([late.field.hidden, late.manual.hidden, late.status.textContent], [false, true, ""]);
  assert.ok(api);
});

test("repositories supplied by the page end manual entry", async t => {
  const waiting = page(t);
  const { api, field, manual, status, names } = await picker();
  await waiting.shift().reply(403, {});
  api.setRepos([]);
  assert.equal(field.hidden, true, "an empty list changes nothing");
  api.setRepos(["team/api", ""]);
  assert.deepEqual([field.hidden, manual.hidden, status.textContent], [false, true, ""]);
  assert.deepEqual(names(), ["team/apiPublic"]);
  // They also survive a load that fails later, and join the ones from GitHub.
  api.reload();
  await settle();
  await waiting.shift().reply(500, {});
  assert.deepEqual([field.hidden, status.textContent], [false, ""]);
  api.reload();
  await settle();
  await waiting.shift().reply(200, repos);
  assert.deepEqual(names(), ["team/apiPrivate", "team/webPublic"]);

  // Pickers that store an address keep the address field.
  const address = await picker({ asUrl: true });
  await waiting.shift().reply(403, {});
  address.api.setRepos(["team/api"]);
  assert.deepEqual([address.field.hidden, address.manual.hidden], [false, false]);
});

test("a project with its own repositories offers only those", async t => {
  const waiting = page(t);
  const { input, api, field, list, names } = await picker({ projectOnly: true, allowEmpty: false });
  api.setRepos(["team/api"]);
  await waiting.shift().reply(200, repos);
  assert.deepEqual(names(), ["team/apiPrivate"], "GitHub only adds the badge");
  assert.ok(!list.textContent.includes(translate("repoPicker.create", "en")));
  api.value = "team/api";
  for (const typed of ["team/web", "https://github.com/other/hidden"]) {
    field.value = typed;
    field.onkeydown({ key: "Enter", preventDefault() {} });
    assert.equal(input.value, "team/api", typed);
  }
  field.oninput();
  assert.equal(list.textContent, translate("repoPicker.notInProject", "en"));

  // Without repositories of its own, a project can use any.
  const open = await picker({ projectOnly: true });
  await waiting.shift().reply(200, repos);
  assert.equal(open.names().length, 2);
  assert.ok(open.list.textContent.includes(translate("repoPicker.create", "en")));
});

test("a slow failure cannot undo a newer load", async t => {
  const waiting = page(t);
  const { api, field, status, names } = await picker();
  const newer = api.reload();
  await settle();
  const [first, second] = waiting;
  await second.reply(200, repos);
  await first.reply(403, { code: "forbidden" });
  assert.deepEqual([field.hidden, status.textContent, names().length], [false, "", 2]);
  assert.equal((await newer).length, 2);
});

test("the coding page asks again once it knows the GitHub account", async () => {
  const js = readFileSync(new URL("../website/public/vibe/coding.js", import.meta.url), "utf8");
  const source = js.match(/async function loadGitHub\(\)[\s\S]*?\n\}\n/)[0] + js.match(/async function loadRepos\(\)[\s\S]*?\n\}\n/)[0];
  for (const [saved, own, answer] of [["gh-2", [], ["team/api"]], [null, ["team/own"], ["team/api"]], [null, [], undefined]]) {
    const select = { replaceChildren() {} }, calls = [], shown = [];
    const repo = { repoPicker: { async reload() { calls.push(select.value); return answer; } } };
    const context = { $: id => id === "repo" ? repo : select, api: async () => ({ accounts: [{ id: "gh-1", is_default: true }, { id: "gh-2" }] }),
      stored: () => saved, project: "default", option() {}, current: { repos: own }, showRepos: names => shown.push(names) };
    await runInNewContext(source + "\nloadGitHub()", context);
    assert.deepEqual(calls, [saved ?? "gh-1"], "with the account already selected");
    assert.deepEqual(shown, answer && !own.length ? [answer] : []);
  }
});
