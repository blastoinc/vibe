import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import interview from "../website/public/vibe/interview.js";
import { IdeaGenerator } from "./idea-generator.mjs";
import { handleSystemContext, SystemContextStore } from "./system-context.mjs";

const source = readFileSync(new URL("../website/public/vibe/idea-generator.js", import.meta.url), "utf8");
const path = "/api/context/system";
const sessions = "/api/idea-generator/sessions";

// Exercise the page's discovery and event handlers without loading browser modules.
async function page(discovery, protocol = "https:", store = new SystemContextStore()) {
  const calls = [];
  const nodes = { "#add select": { value: "interest" }, "#add textarea": { value: "Gardening" } };
  const find = key => nodes[key] ??= {};
  const buttons = Array.from({ length: 3 }, () => ({ classList: { add() {}, contains: () => false } }));
  const document = {
    querySelector: find,
    createElement: () => ({ append() {}, querySelectorAll: () => buttons, querySelector: find }),
  };
  find("#workspace").querySelector = find;
  find("#topic button").before = () => {};
  find("#entries").replaceChildren = () => {};
  find("#entries").append = card => { nodes.card = card; };
  find("#idea-drawer").showModal = () => {};
  async function fetch(url, { method, body }) {
    calls.push([method, url]);
    if (url === "/api/capabilities") return Response.json(discovery);
    if (url === sessions && store.sso) return Response.json({ ok: false }, { status: 401 });
    if (url === sessions) return Response.json({ ok: true, session: interview.start("server", []) });
    let result;
    try { result = await handleSystemContext(store, method, new URL(url, "https://vibe.blasto.dev"), body && JSON.parse(body)); }
    catch ({ status, code }) { return Response.json({ ok: false, error: { code } }, { status }); }
    assert.ok(result, url);
    return Response.json({ ok: true, ...result });
  }
  const BlastoUI = { toast: text => assert.fail(text), runAction: (button, task) => task() };
  const learn = await runInNewContext(source.slice(source.indexOf("let copy,")) + `
    copy = key => key;
    translatedValue = (key, lang, fallback) => fallback;
    run(startInterview).then(() => Object.assign(learn, { session: () => session }));
  `, { document, fetch, interview, location: { protocol }, BlastoUI });
  return { calls, store, nodes, buttons, learn };
}

test("context-only workspaces use server memory for the drawer and browser interviews", async () => {
  for (const discovery of [
    { capabilities: { system_context: true, idea_generator: false } },
    { ok: true, capabilities: ["system_context"] },
    { system_context: true, capabilities: [] },
  ]) {
    const { calls, store, nodes, buttons: [save, pin, forget] } = await page(discovery);
    assert.equal(nodes["#mode"].hidden, true);
    await nodes["#context"].onclick({});
    await nodes["#auto"].onchange({ target: { checked: false } });
    assert.equal(store.list().auto_learn, false);
    nodes["#add"].onsubmit({ preventDefault() {} });
    await setImmediate();
    const [entry] = store.list().entries;
    assert.equal(entry.content, "Gardening");
    assert.match(nodes.card.innerHTML, /Gardening/);
    await nodes["#reset"].onclick({});
    assert.match(nodes["#workspace"].innerHTML, /Gardening/);
    nodes.card.querySelector("textarea").value = "Microgreens";
    nodes.card.querySelector("select").value = "goal";
    save.onclick();
    await setImmediate();
    assert.equal(store.list().entries[0].content, "Microgreens");
    pin.onclick();
    await setImmediate();
    assert.equal(store.list().entries[0].pinned, true);
    forget.onclick();
    await setImmediate();
    assert.deepEqual(store.list().entries, []);
    assert.deepEqual(calls.filter(([method]) => method !== "GET"), [
      ["PUT", path + "/settings"], ["POST", path + "/learn"],
      ["PATCH", path + "/" + entry.id], ["PATCH", path + "/" + entry.id], ["DELETE", path + "/" + entry.id],
    ]);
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
  const { learn } = await page({ capabilities: { system_context: true } }, "https:", store);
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
    const { calls, nodes, learn } = await page({ capabilities: { system_context: true, idea_generator } }, "https:", signedOut);
    assert.equal(nodes["#mode"].hidden, false);
    assert.match(nodes["#workspace"].innerHTML, /idea\.question\.interests/);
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
    assert.deepEqual(calls, [["GET", "/api/capabilities"], ["POST", sessions], ["GET", path]]);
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
