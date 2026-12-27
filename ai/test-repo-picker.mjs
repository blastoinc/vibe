import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { t as translate } from "../website/public/vibe/i18n.mjs";
import { createdName, enhanceRepoInput, filterRepos, listedRepos, repoName, repoUrl, storedRepo } from "../website/public/vibe/repo-picker.mjs";
import { openSessionRepos, sessionChoice } from "../website/public/vibe/session-repos.mjs";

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
  addEventListener(name, run) { this["on" + name] = run; }
  querySelectorAll(tag) { return this.children.flatMap(child => child instanceof Item ? [...(child.tagName === tag.toUpperCase() ? [child] : []), ...child.querySelectorAll(tag)] : []); }
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose?.(); }
  remove() { this.removed = true; }
  focus() { document.activeElement = this; this.onfocus?.(); }
}
const settle = async () => { for (let turn = 0; turn < 20; turn++) await tick(); };

function page(t, lang = "en") {
  const waiting = [];
  const globals = {
    document: { documentElement: { lang }, activeElement: null, body: new Item("body"), createElement: tag => new Item(tag), addEventListener() {} },
    location: { origin: "https://vibe.example.org", search: "?preferred_language=" + lang },
    fetch: (url, init) => new Promise(resolve => waiting.push({ url: new URL(url), method: init.method, body: init.body && JSON.parse(init.body), async reply(status, body) { resolve(Response.json(body, { status })); await settle(); } })),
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


async function sessionDialog(options = {}) {
  const seen = { added: [], done: [] };
  openSessionRepos({ project: "shop", accountId: "gh-1", own: ["team/api", "team/web"], chosen: ["team/api"],
    onAdded: names => seen.added.push(names), onDone: names => seen.done.push(names), ...options });
  await settle();
  const dialog = document.body.children.at(-1);
  const boxes = () => dialog.querySelectorAll("input").filter(item => item.type === "checkbox");
  return { dialog, seen, boxes, search: dialog.querySelectorAll("input")[0], sections: () => dialog.querySelectorAll("section"),
    picked: () => boxes().filter(item => item.checked).map(item => item.dataset.repo),
    button: text => dialog.querySelectorAll("button").find(item => [item.textContent, item.attributes["aria-label"]].includes(text)),
    toggle: name => boxes().find(item => item.dataset.repo === name).onchange() };
}

for (const lang of ["en", "es"]) test("a session picks several repositories of its project (" + lang + ")", async t => {
  const label = (key, values) => translate("sessionRepos." + key, lang, values);
  const waiting = page(t, lang);
  const { dialog, seen, boxes, button, toggle, picked, sections } = await sessionDialog();
  assert.equal(dialog.open, true);
  assert.equal(waiting[0].url.searchParams.get("account_id"), "gh-1");
  assert.deepEqual(boxes().map(item => item.dataset.repo), ["team/api", "team/web"], "the project shows before GitHub answers");
  await waiting.shift().reply(200, [...repos, { full_name: "team/docs" }]);
  assert.match(sections()[1].textContent, /team\/docs/);
  assert.doesNotMatch(sections()[1].textContent, /team\/web/);
  toggle("team/web");
  assert.deepEqual(picked(), ["team/api", "team/web"]);
  button(label("makeMainNamed", { name: "team/web" })).onclick();
  button(label("done")).onclick();
  assert.deepEqual([seen.done, dialog.removed], [[["team/web", "team/api"]], true]);
});

test("a project repository is always picked before Done", async t => {
  page(t);
  const { button, toggle } = await sessionDialog();
  toggle("team/api");
  assert.equal(button("Done").disabled, true);
});

test("a repository joins the project from the dialog", async t => {
  const waiting = page(t);
  const { dialog, seen, button, picked } = await sessionDialog();
  await waiting.shift().reply(200, [{ full_name: "team/docs" }]);
  button("Add team/docs to the project").onclick();
  await settle();
  assert.equal(button("Done").disabled, true, "Done waits, so the new repository is not left out");
  // Someone else added a repository meanwhile. It stays.
  await waiting.shift().reply(200, { projects: [{ id: "shop", repos: ["team/api", "team/web", "team/new"] }] });
  assert.deepEqual([waiting[0].method, waiting[0].url.pathname, waiting[0].body],
    ["PUT", "/api/coding/projects/shop", { repos: ["team/api", "team/web", "team/new", "team/docs"] }]);
  await waiting.shift().reply(200, { id: "shop" });
  assert.deepEqual(seen.added, [["team/api", "team/web", "team/new", "team/docs"]]);
  assert.deepEqual(picked(), ["team/api", "team/docs"]);
  assert.equal(button("Done").disabled, false);

  // A refusal shows its reason and changes nothing.
  const { dialog: other, search, button: press, seen: kept } = await sessionDialog();
  await waiting.shift().reply(200, []);
  search.value = "https://github.com/team/late";
  search.oninput();
  press("Add team/late to the project").onclick();
  await settle();
  await waiting.shift().reply(200, { projects: [{ id: "shop", repos: ["team/api"] }] });
  await waiting.shift().reply(403, { error: "Read only", code: "read_only" });
  assert.match(other.textContent, /Read only/);
  assert.deepEqual(kept.added, []);
  assert.ok(dialog);
});

test("a project without repositories offers every repository, also after GitHub fails", async t => {
  const waiting = page(t);
  const { dialog, search, button, toggle, seen, boxes } = await sessionDialog({ own: [], chosen: [] });
  await waiting.shift().reply(500, {});
  assert.match(dialog.textContent, /Could not load your GitHub repositories/);
  search.value = "team/typed";
  search.oninput();
  toggle("team/typed");
  search.value = "";
  button("Retry").onclick();
  await settle();
  await waiting.shift().reply(200, repos);
  assert.deepEqual(boxes().map(item => item.dataset.repo), ["team/typed", "team/api", "team/web"]);
  toggle("team/api");
  button("Done").onclick();
  assert.deepEqual(seen.done, [["team/typed", "team/api"]]);
});

test("a saved choice keeps only repositories of the project", () => {
  const project = { repos: ["team/api", "team/web"], primary_repo: "team/api" };
  assert.deepEqual(sessionChoice("team/web,team/gone,team/api", project), ["team/web", "team/api"]);
  assert.deepEqual(sessionChoice("team/gone", project), ["team/api"]);
  assert.deepEqual(sessionChoice(null, project), ["team/api"]);
  assert.deepEqual(sessionChoice("any/repo", { repos: [], primary_repo: null }), ["any/repo"]);
  assert.deepEqual(sessionChoice(null, undefined), []);
});
