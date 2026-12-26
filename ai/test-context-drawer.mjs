import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import interview from "../website/public/vibe/interview.js";
import { t, translatedValue } from "../website/public/vibe/i18n.mjs";
import { IdeaGenerator } from "./idea-generator.mjs";
import { handleSystemContext, SystemContextStore } from "./system-context.mjs";

const read = name => readFileSync(new URL("../website/public/vibe/" + name, import.meta.url), "utf8");
const source = read("idea-generator.js");
const path = "/api/context/system";
const list = path + "?scope=all&include_inactive=true&include_suggested=true";
const sessions = "/api/idea-generator/sessions";
const event = { preventDefault() {} };
const click = (row, name) => {
  const button = buttons(row).find(button => button.textContent === name);
  assert.ok(button, "Expected action " + name);
  return button.onclick();
};
const buttons = row => row.tag === "button" ? [row] : row.children?.flatMap(buttons) ?? [];
const labels = row => buttons(row).map(button => button.textContent);

// Exercise discovery, the actual page handlers and the context store without a browser.
async function page(discovery = { capabilities: ["system_context"] }, protocol = "https:", options = {}) {
  const store = options.store ?? new SystemContextStore();
  const calls = [], writes = [], downloads = [], nodes = {};
  function node(tag) {
    const fields = {};
    return {
      tag, children: [], value: "", files: [], dataset: {}, open: false,
      before() {}, focus() {}, reset() {}, contains: () => false, scrollIntoView() {},
      click() { downloads.push({ name: this.download, blob: this.href }); },
      append(...children) { this.children.push(...children); },
      prepend(...children) { this.children.unshift(...children); },
      replaceChildren() { this.children = []; this.textContent = ""; },
      querySelector(key) { return fields[key] ??= node(key); },
      setAttribute(name, value) { this[name] = value; },
      showModal() { this.open = true; },
      close() { this.open = false; this.onclose?.(); },
    };
  }
  const find = key => nodes[key] ??= node(key);
  const document = { querySelector: find, createElement: node };
  find("#import-source").value = "auto";
  async function fetch(url, { method, body, headers }) {
    calls.push([method, url]);
    if (url === "/api/capabilities") return Response.json(discovery);
    if (url === sessions && store.sso) return Response.json({ ok: false }, { status: 401 });
    if (url === sessions) return Response.json({ ok: true, session: interview.start("server", []) });
    if (body instanceof FormData) assert.equal(headers, undefined);
    const input = body instanceof FormData ? Object.fromEntries(body) : body && JSON.parse(body);
    if (method !== "GET") writes.push(input);
    try {
      const result = await handleSystemContext(store, method, new URL(url, "https://vibe.blasto.dev"), input);
      assert.ok(result, url);
      return Response.json({ ok: true, ...result });
    } catch (error) {
      if (!error.status) throw error;
      return Response.json({ ok: false, error: { code: error.code, message: error.message } }, { status: error.status });
    }
  }
  const BlastoUI = { toast: text => assert.fail(text), runAction: (button, task) => task() };
  const learn = await runInNewContext(source.slice(source.indexOf("let copy,")) + `
    lang = language;
    copy = (key, values) => translate(key, lang, values);
    translatedValue = fallback;
    run(startInterview).then(() => Object.assign(learn, { session: () => session }));
  `, { document, fetch, interview, location: { protocol, hash: options.hash }, BlastoUI, FormData, Blob,
    URL: { createObjectURL: blob => blob, revokeObjectURL() {} },
    Option: class {}, translate: t, fallback: translatedValue, language: options.lang ?? "en" });
  function expand() {
    nodes["#advanced"].open = true;
    nodes["#advanced"].ontoggle();
  }
  return { calls, writes, downloads, store, nodes, find, learn, expand, rows: () => nodes["#entries"].children };
}

test("the default drawer has a quick Add bar and a closed Advanced disclosure", () => {
  const html = read("idea-generator.html");
  const add = html.match(/<form id="add">([\s\S]*?)<\/form>/)[1];
  assert.match(add, /<input type="text"/);
  assert.doesNotMatch(add, /<select|<textarea/);
  const advanced = html.match(/<details id="advanced">([\s\S]*?)<\/details>/)[1];
  for (const id of ["category", "source", "group", "forgotten", "company-settings", "suggestions", "advanced-list",
    "export-json", "export-markdown", "memory-search", "peer-fields", "sync", "peer-status"]) {
    assert.ok(advanced.includes('id="' + id + '"'), id);
  }
  assert.match(read("settings.html"), /idea-generator\.html#memory/);
  assert.doesNotMatch(source, /\bprompt\s*\(/);
});

test("context-only workspaces use server memory, inline editing and confirmed forget", async () => {
  for (const discovery of [
    { capabilities: { system_context: true, idea_generator: false } },
    { ok: true, capabilities: ["system_context"] },
    { system_context: true, capabilities: [] },
  ]) {
    const { calls, writes, store, nodes, expand, rows } = await page(discovery);
    assert.equal(nodes["#mode"].hidden, true);
    await nodes["#context"].onclick();
    assert.equal(nodes["#memory-tabs"].hidden, true);
    assert.equal(nodes["#advanced"].open, false);
    await nodes["#auto"].onchange({ target: { checked: false } });
    assert.equal(store.list().auto_learn, false);
    nodes["#add input"].value = "Gardening";
    await nodes["#add"].onsubmit(event);
    const [entry] = store.list().entries;
    assert.deepEqual(writes.at(-1), { scope: "user", entry: { category: "preference", content: "Gardening" }, explicit: true });
    assert.equal(entry.content, "Gardening");
    assert.deepEqual(labels(rows()[0]), ["Edit", "Forget"]);
    await nodes["#reset"].onclick({});
    assert.match(nodes["#workspace"].innerHTML, /Gardening/);
    click(rows()[0], "Edit");
    assert.equal(rows()[0].querySelector("textarea").value, "Gardening");
    rows()[0].querySelector("button[type=button]").onclick();
    assert.equal(writes.length, 2);
    click(rows()[0], "Edit");
    rows()[0].querySelector("textarea").value = "Microgreens";
    rows()[0].querySelector("select").value = "goal";
    await rows()[0].querySelector("form").onsubmit(event);
    assert.equal(store.list().entries[0].content, "Microgreens");
    assert.equal(store.list().entries[0].category, "goal");
    expand();
    await click(rows()[0], "Pin");
    assert.equal(store.list().entries[0].pinned, true);
    click(rows()[0], "Forget");
    assert.equal(nodes["#memory-confirm"].open, true);
    nodes["#cancel-confirm"].onclick();
    click(rows()[0], "Forget");
    assert.ok(calls.every(([method]) => method !== "DELETE"));
    await nodes["#confirm"].onclick();
    assert.deepEqual(store.list().entries, []);
    const route = path + "/" + entry.id + "?scope=user";
    assert.deepEqual(calls.filter(([method]) => method !== "GET"), [
      ["PUT", path + "/settings"], ["POST", path + "/learn"],
      ["PATCH", route], ["PATCH", route], ["DELETE", route],
    ]);
    nodes["#forgotten"].checked = true;
    nodes["#forgotten"].onchange();
    await click(rows()[0], "Restore");
    assert.equal(store.list().entries[0].active, true);
  }
});

test("browser interviews apply the company and personal selection of server interviews", async () => {
  const store = new SystemContextStore();
  const save = (scope, category, content, fields) =>
    store.learn({ scope, explicit: true, entry: { category, content, ...fields } });
  save("global", "convention", "Always use React for web apps", { required: true });
  save("global", "convention", "Use tabs for indentation");
  save("user", "preference", "Never use React for web apps");
  save("user", "preference", "Use tabs instead of spaces");
  save("user", "interest", "Gardening");
  store.settings({ global_auto_learn: true });
  store.learn({ scope: "global", explicit: false, entry: { category: "goal", content: "Pending" } });
  const { learn } = await page({ capabilities: { system_context: true } }, "https:", { store });
  const { known_context, context_prompt, profile } = learn.session();
  const expected = new IdeaGenerator(store).start();
  assert.deepEqual(known_context.map(row => row.content), expected.known_context.map(row => row.content));
  assert.equal(context_prompt, expected.context_prompt);
  assert.match(context_prompt, /Always use React/);
  assert.doesNotMatch(context_prompt, /Never|Pending|indentation/);
  assert.equal(profile.interests, "Gardening");
});

test("a workspace without a signed-in account opens the unsaved preview", async () => {
  for (const idea_generator of [true, false]) {
    const signedOut = new SystemContextStore({ sso: true });
    const { calls, nodes, learn } = await page({ capabilities: { system_context: true, idea_generator } }, "https:", { store: signedOut });
    assert.equal(nodes["#mode"].hidden, false);
    assert.match(nodes["#workspace"].innerHTML, /What subjects or activities/);
    await learn([{ category: "goal", content: "Design a garden" }]);
    assert.deepEqual(calls.map(([, url]) => url),
      ["/api/capabilities", idea_generator ? sessions : path + "?scope=all&include_prompt=true"]);
  }
});

test("learning from browser interviews follows the hosted auto-learn preference", async () => {
  const { calls, nodes, store, learn } = await page({ capabilities: ["system_context"] });
  await learn([{ category: "goal", content: "Design a garden" }]);
  assert.equal(store.list().entries[0].content, "Design a garden");
  await nodes["#auto"].onchange({ target: { checked: false } });
  await learn([{ category: "goal", content: "Publish a book" }]);
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", path + "/learn"]]);
});

test("idea_generator keeps server interviews and the context drawer", async () => {
  for (const capabilities of [["idea_generator"], { idea_generator: true, system_context: true }]) {
    const { calls, nodes } = await page({ ok: true, capabilities });
    assert.equal(nodes["#mode"].hidden, true);
    await nodes["#context"].onclick({});
    assert.deepEqual(calls, [["GET", "/api/capabilities"], ["POST", sessions], ["GET", list]]);
  }
});

test("only local files and servers without either capability use the offline drawer", async () => {
  for (const protocol of ["file:", "https:"]) {
    const { calls, nodes } = await page({ capabilities: { system_context: false } }, protocol);
    assert.equal(nodes["#mode"].hidden, false);
    await nodes["#context"].onclick({});
    await nodes["#auto"].onchange({ target: { checked: false } });
    assert.deepEqual(calls, protocol === "file:" ? [] : [["GET", "/api/capabilities"]]);
  }
});

test("Settings opens Memory directly. The Company tab requires a team or company entries and stays read-only for members", async () => {
  const owner = new SystemContextStore();
  const member = owner.forUser({ role: "member", sub: "member" });
  member.multiUser = true;
  const { nodes, calls, rows, expand } = await page({ capabilities: ["idea_generator"] }, "https:", { store: member, hash: "#memory" });
  assert.equal(nodes["#idea-drawer"].open, true);
  assert.equal(nodes["#memory-tabs"].hidden, false);
  assert.ok(calls.every(([, url]) => url !== sessions));
  owner.learn({ scope: "global", entry: { content: "Use Spanish", category: "convention" } });
  member.multiUser = false;
  await nodes["#context"].onclick();
  assert.equal(nodes["#memory-tabs"].hidden, false);
  nodes["#company"].onclick();
  assert.equal(rows().length, 1);
  assert.equal(nodes["#memory-readonly"].hidden, false);
  for (const id of ["#personal-auto", "#add", "#memory-actions", "#company-settings", "#sync-settings"]) {
    assert.equal(nodes[id].hidden, true, id);
  }
  assert.equal(nodes["#export-settings"].hidden, false);
  expand();
  assert.deepEqual(labels(rows()[0]), []);
  nodes["#personal"].onclick();
  assert.equal(nodes["#advanced"].open, false);
  assert.equal(nodes["#add"].hidden, false);
});

test("admins can approve suggestions and mark rules required. Scoped clear confirms the total and preserves personal memory", async () => {
  const { nodes, store, writes, rows, expand } = await page();
  store.multiUser = true;
  store.learn({ entry: { category: "interest", content: "Cycling" } });
  store.settings({ global_auto_learn: true });
  store.learn({ scope: "global", explicit: false, entry: { content: "Use Spanish", category: "convention" } });
  await nodes["#context"].onclick();
  nodes["#company"].onclick();
  assert.equal(rows().length, 0);
  assert.equal(nodes["#company-auto"].checked, true);
  expand();
  await click(nodes["#suggestions"].children[0], "Approve");
  const tools = rows()[0].children[1];
  const required = tools.children.find(child => child.tag === "label").children[0];
  required.checked = true;
  await required.onchange();
  assert.equal(store.list({ scope: "global" }).entries[0].required, true);
  click(rows()[0], "Forget");
  assert.match(nodes["#confirm-message"].textContent, /everyone in your organization/);
  nodes["#cancel-confirm"].onclick();
  nodes["#memory-search"].value = "does not match";
  nodes["#memory-search"].oninput();
  assert.equal(rows().length, 0);
  nodes["#clear"].onclick();
  assert.match(nodes["#confirm-message"].textContent, /1 company/);
  nodes["#disable-auto"].checked = true;
  await nodes["#confirm"].onclick();
  assert.deepEqual(writes.at(-1), { scope: "global", confirm: "CLEAR", disable_auto_learn: true });
  assert.equal(store.list().global_auto_learn, false);
  assert.equal(store.list().auto_learn, true);
  assert.deepEqual(store.list({ scope: "all" }).entries.map(row => row.content), ["Cycling"]);
});

test("nine active rows promote search while advanced filters, grouping and pinning stay optional", async () => {
  const { nodes, store, rows, expand } = await page();
  const entries = Array.from({ length: 9 }, (_, i) => ({
    content: "Project " + i, category: i ? "goal" : "convention", source_service: i ? "vibe" : "core", pinned: i === 8,
  }));
  store.learn({ entries: entries.slice(0, 8) });
  await nodes["#context"].onclick();
  assert.equal(nodes["#filters"].children[0], nodes["#memory-search"]);
  store.learn({ entry: entries[8] });
  await nodes["#context"].onclick();
  assert.equal(nodes["#quick-search"].children[0], nodes["#memory-search"]);
  assert.equal(rows()[0].children[0].children[0].textContent, "Project 8");
  expand();
  nodes["#source"].value = "core";
  nodes["#source"].onchange();
  assert.equal(rows().length, 1);
  nodes["#group"].checked = true;
  nodes["#group"].onchange();
  assert.equal(rows()[0].textContent, "Convention");
  nodes["#category"].value = "goal";
  nodes["#category"].onchange();
  assert.equal(nodes["#entries"].textContent, "No memories match your filters");
});

test("pasted imports preview by category, block credentials and commit only checked edits", async () => {
  const { nodes, store, writes } = await page();
  store.learn({ entry: { content: "I prefer tea", category: "preference" } });
  await nodes["#context"].onclick();
  nodes["#import"].onclick();
  nodes["#import-text"].value = "I prefer tea\nI love cooking\nPassword: test-only\nMy goal is to travel";
  nodes["#import-text"].oninput();
  await nodes["#import-form"].onsubmit(event);
  assert.equal(store.list().entries.length, 1);
  assert.equal(nodes["#import-text"].value, "");
  const cards = nodes["#import-items"].children.filter(child => child.tag === "article");
  assert.equal(cards.length, 4);
  const [interest, duplicate, dropped, goal] = cards;
  assert.equal(duplicate.querySelector("input").checked, false);
  assert.equal(dropped.querySelector("input").disabled, true);
  assert.equal(dropped.querySelector("textarea").disabled, true);
  assert.doesNotMatch(dropped.querySelector("textarea").value, /test-only/);
  assert.equal(nodes["#import-submit"].textContent, "Import 2 memories");
  interest.querySelector("input").checked = false;
  interest.querySelector("input").onchange();
  assert.equal(nodes["#import-submit"].textContent, "Import 1 memory");
  goal.querySelector("select").value = "background";
  goal.querySelector("textarea").value = "I travel for work";
  await nodes["#import-form"].onsubmit(event);
  assert.equal(nodes["#memory-import"].open, false);
  assert.deepEqual(writes.at(-1).items, [{ index: 3, category: "background", content: "I travel for work" }]);
  assert.deepEqual(store.list().entries.map(item => item.content), ["I prefer tea", "I travel for work"]);
});

test("an admin can drop a file for Company review. A missing preview returns to localized upload controls", async () => {
  const { nodes, store, writes } = await page(undefined, "https:", { lang: "es" });
  await nodes["#context"].onclick();
  nodes["#import"].onclick();
  assert.equal(nodes["#import-target-label"].hidden, false);
  nodes["#import-target"].value = "global";
  nodes["#import-target"].onchange();
  const file = new File(["Use tests"], ".cursorrules");
  nodes["#drop-zone"].ondrop({ ...event, dataTransfer: { files: [file] } });
  await nodes["#import-form"].onsubmit(event);
  assert.equal(writes[0].scope, "global");
  assert.equal(writes[0].file.name, ".cursorrules");
  assert.equal(nodes["#import-submit"].textContent, "Importar 1 recuerdo");
  const card = nodes["#import-items"].children[1];
  card.querySelector("select").value = "convention";
  (await store.previews()).records.clear();
  await nodes["#import-form"].onsubmit(event);
  assert.match(nodes["#import-status"].textContent, /caducó/);
  assert.equal(nodes["#import-input"].hidden, false);
  assert.equal(store.list({ scope: "global" }).entries.length, 0);
});

test("Advanced exports only the chosen scopes and optionally includes forgotten memories", async () => {
  const { nodes, store, downloads, expand } = await page();
  const { learned: [personal] } = store.learn({ entry: { category: "background", content: "Private note" } });
  store.update(personal.id, {}, true);
  store.learn({ scope: "global", entry: { category: "convention", content: "Shared rule" } });
  await nodes["#context"].onclick();
  expand();
  nodes["#export-scope"].value = "all";
  await nodes["#export-json"].onclick();
  assert.equal(downloads[0].name, "blasto-memory-all.json");
  assert.deepEqual(JSON.parse(await downloads[0].blob.text()).entries.map(row => row.scope), ["global"]);
  nodes["#export-forgotten"].checked = true;
  nodes["#export-scope"].value = "user";
  await nodes["#export-markdown"].onclick();
  assert.equal(downloads[1].name, "blasto-memory-user.md");
  assert.equal(await downloads[1].blob.text(), "- [user, background] Private note");
});

test("Advanced sends only changed peer settings and reports manual sync results without credentials", async () => {
  const { nodes, store, expand, writes, find } = await page();
  const synced = [];
  store.fetchImpl = async (url, { headers, body }) => {
    synced.push([url, headers.Authorization, JSON.parse(body).scope]);
    return Response.json({ ok: true, entries: [] });
  };
  await nodes["#context"].onclick();
  expand();
  nodes["#core-url"].value = "https://core.example.org";
  find("#core-token").value = "fixture";
  await nodes["#peers"].onsubmit(event);
  assert.deepEqual(writes.at(-1), { peers: { core_url: "https://core.example.org" }, peer_tokens: { core_token: "fixture" } });
  await nodes["#sync"].onclick();
  assert.deepEqual(synced, [["https://core.example.org/api/context/system/sync", "Bearer fixture", "user"]]);
  assert.equal(nodes["#peer-status"].textContent, "Blasto Core synced");
  find("#core-remove").checked = true;
  await nodes["#peers"].onsubmit(event);
  assert.deepEqual(writes.at(-1), { peers: {}, peer_tokens: { core_token: "" } });
  assert.equal(store.list().peer_auth.core, false);
});
