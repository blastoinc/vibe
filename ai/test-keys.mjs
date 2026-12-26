// Passwords and keys of a project: the server part against a small Core, and the window of the coding page.
import assert from "node:assert/strict";
import test from "node:test";
import { projectKeys } from "./project-keys.mjs";
import { keysPanel } from "../website/public/vibe/keys.js";
import { t } from "../website/public/vibe/i18n.mjs";

const secret = "sk_test_value_1234";
const rows = () => [
  { id: "c1", provider: "custom", account_label: "Stripe", env_vars: ["APP_STRIPE"], projects: ["shop"], masked_preview: { APP_STRIPE: "****1234" } },
  { id: "c2", provider: "custom", account_label: "Mail", env_vars: ["MAIL_KEY"], projects: ["*"] },
  { id: "c3", provider: "custom", account_label: "Other", env_vars: ["APP_OTHER"], projects: ["blog"] },
  { id: "c4", provider: "github", account_label: "casey", env_vars: ["GITHUB_TOKEN"], projects: ["shop"] },
];
function core() {
  const calls = [];
  const ask = options => projectKeys({ scope: "shop", fail: code => Object.assign(Error(code), { code }), ...options,
    call: async (path, { method = "GET", body } = {}) => {
      calls.push([method, path, body]);
      return method === "GET" ? { connections: rows() } : { ok: true };
    } });
  return { ask, writes: () => calls.filter(([method]) => method !== "GET") };
}

test("a project lists its own and shared keys without any part of a value", async () => {
  const { keys } = await core().ask({ method: "GET" });
  assert.deepEqual(keys, [{ id: "c1", label: "Stripe", name: "APP_STRIPE", shared: false }, { id: "c2", label: "Mail", name: "MAIL_KEY", shared: true }]);
});

test("a new key gets a name of its own for this project only, and no answer repeats its value", async () => {
  const { ask, writes } = core();
  assert.deepEqual(await ask({ method: "POST", body: { label: " Stripe ", value: secret } }), { name: "APP_STRIPE_2" });
  assert.deepEqual(writes(), [["POST", "connections", { provider: "custom", name: "APP_STRIPE_2", value: secret, account_label: "Stripe", projects: ["shop"] }]]);
  assert.equal((await ask({ method: "POST", body: { label: "Contraseña del panel", value: "x" } })).name, "APP_CONTRASENA_PANEL");
  // However many keys an account has, a name that is in use is never used again.
  const many = Array.from({ length: 700 }, (_, index) => ({ provider: "custom", env_vars: ["OTHER_" + index], projects: ["*"] }));
  const crowded = async names => projectKeys({ scope: "shop", method: "POST", body: { label: "Stripe", value: "x" }, fail: code => Object.assign(Error(code), { code }),
    call: async () => ({ connections: [...many, ...names.map(name => ({ provider: "custom", env_vars: [name], projects: ["*"] }))] }) });
  assert.equal((await crowded(["APP_STRIPE"])).name, "APP_STRIPE_2");
  await assert.rejects(crowded(Array.from({ length: 700 }, (_, index) => "APP_STRIPE_" + index)), { code: "conflict" });
  for (const body of [{ value: "x" }, { label: "A", value: " " }, { label: "A" }, { label: 1, value: "x" }]) {
    await assert.rejects(ask({ method: "POST", body }), { code: "invalid_request" });
  }
});

test("only a key that belongs to this project alone can change", async () => {
  const { ask, writes } = core();
  await ask({ method: "PATCH", id: "c1", body: { value: secret, approval_id: "a1" } });
  await ask({ method: "DELETE", id: "c1", body: {} });
  assert.deepEqual(writes(), [["PATCH", "connections/c1", { value: secret, approval_id: "a1" }], ["DELETE", "connections/c1", {}]]);
  for (const id of ["c2", "c3", "c4", "none"]) {
    await assert.rejects(ask({ method: "DELETE", id, body: {} }), { code: "not_found" });
    await assert.rejects(ask({ method: "PATCH", id, body: { value: "x" } }), { code: "not_found" });
  }
  assert.equal(writes().length, 2);
});

class Item {
  constructor() { Object.assign(this, { children: [], heard: {}, value: "" }); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  addEventListener(name, run) { this.heard[name] = run; }
  closest() { return this.wrap ??= new Item(); }
  querySelector(name) { return (this.parts ??= {})[name] ??= new Item(); }
  focus() {}
  showModal() { this.open = true; }
  get text() { return (this.textContent ?? "") + this.children.map(child => child.text ?? child).join(" "); }
}

test("the window adds, replaces and removes, and forgets what was typed", async context => {
  const original = globalThis.document;
  globalThis.document = { createElement: () => new Item() };
  context.after(() => { globalThis.document = original; });
  const dialog = new Item(), form = dialog.querySelector("form"), label = dialog.querySelector("[name=label]"), value = dialog.querySelector("[name=value]");
  form.reset = () => { label.value = value.value = ""; };
  const calls = [], buttons = {};
  let keys = [], save;
  const open = keysPanel({ dialog, copy: (key, values) => t(key, "en", values), submit: (_, task) => { save = task; },
    button: (text, task, style, question) => { buttons[text] = { task, question }; return Object.assign(new Item(), { textContent: text }); },
    api: async (path, body, method = body ? "POST" : "GET") => {
      if (method !== "GET") calls.push([method, path, body]);
      return { keys };
    } });
  await open();
  const list = dialog.querySelector("[data-keys]");
  assert.match(list.text, /Nothing here yet/);
  Object.assign(label, { value: "Stripe" });
  value.value = secret;
  keys = [{ id: "c1", label: "Stripe", name: "APP_STRIPE", shared: false }, { id: "c2", label: "Mail", name: "MAIL_KEY", shared: true }];
  await save();
  assert.equal(value.value, "");
  assert.match(list.text, /Stripe Vibe knows it as APP_STRIPE Replace Remove/);
  assert.match(list.text, /Used by several projects as MAIL_KEY\. Change it in Blasto Core\.$/);
  await buttons.Replace.task();
  assert.equal(label.required, false);
  value.value = "new";
  await save();
  assert.match(buttons.Remove.question, /Remove "Stripe"\?/);
  await buttons.Remove.task();
  assert.deepEqual(calls, [["POST", "keys", { label: "Stripe", value: secret }], ["PATCH", "keys/c1", { value: "new" }], ["DELETE", "keys/c1", {}]]);
  value.value = "half typed";
  dialog.heard.close();
  assert.equal(value.value, "");
});
