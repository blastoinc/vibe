import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { accounts, digest } from "./accounts.mjs";
import { candidates, origin, payload, serveSwitcher, siblingDomain, siblingOrigin, switcherAssets } from "./app-switcher.mjs";
import { fallbackApps, iconSrc, matches, mount, mountSignOut, move, render, resolveApps, siblingDomain as clientSiblingDomain, switcherDomain } from "../website/public/vibe/app-switcher.mjs";
import { createVibe, handleRequest } from "./server.mjs";
import { createVibeServer } from "./vibe-server.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ids = ["command-center", "core", "vibe", "pulse", "bots", "admin"];
const names = ["Command Center", "Blasto Core", "Blasto Vibe", "Blasto Pulse", "Blasto Bots", "Blasto Admin"];
const instance_urls = Object.fromEntries(ids.map(id => [id, "https://" + id + ".tenant.test"]));
const license = { valid: true, status: "active", instance_urls, entitlements: { products: [...ids].reverse().concat("bots", "other") } };
const operator = { core_sso: { operator: true } };
const apps = candidates(license, {});
const visible = (user, session = {}, list = apps) => payload(list, user, session).switcher.entitled_apps.map(a => a.id);

test("closed v1 shape, canonical order, stable public revision and six local icons", () => {
  const result = payload(apps, {}, operator);
  const { revision } = result.switcher;
  assert.ok(Number.isSafeInteger(revision) && revision >= 0);
  assert.deepEqual(result, { api_version: "1", switcher: { current_app: "vibe", revision,
    entitled_apps: ids.map((id, index) => ({
      id, icon_key: id, name: names[index], web_url: instance_urls[id], sso_handoff: true,
      uri_scheme: ["core", "admin"].includes(id) ? null : "blasto-" + id + "://",
    })) } });
  assert.deepEqual(payload(candidates({ ...license, entitlements: { products: ["*"] } }, {}), { token: "private" }, operator), result);
  assert.notEqual(payload(apps, {}, {}).switcher.revision, revision);
  for (const id of ids) {
    const asset = "repo-icons/" + id + ".svg";
    assert.equal(switcherAssets.get(asset), "image/svg+xml");
    assert.match(readFileSync(new URL("../website/public/vibe/" + asset, import.meta.url), "utf8"), /^<svg/);
  }
});

test("a Core access token without a local session gets the switcher, never the operator app", () => {
  assert.deepEqual(payload([], {}, undefined).switcher.entitled_apps, []);
  assert.deepEqual(visible({}, null), ids.filter(id => id !== "admin"));
  assert.deepEqual(visible({ product_scopes: ["core"] }, null), ["core"]);
});

test("iconSrc uses the hosted /vibe/repo-icons path on / and /vibe routes", t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "location");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "location", original);
    else delete globalThis.location;
  });
  for (const pathname of ["/", "/vibe", "/vibe/", "/vibe/coding.html"]) {
    globalThis.location = { pathname, protocol: "https:", search: pathname === "/" ? "?settings=1" : "" };
    for (const id of ids) assert.equal(iconSrc(id), "/vibe/repo-icons/" + id + ".svg", pathname + " " + id);
  }
  globalThis.location = { pathname: "/website/public/vibe/index.html", protocol: "file:" };
  assert.equal(iconSrc("vibe"), "./repo-icons/vibe.svg");
  globalThis.location = { pathname: "/settings.html", protocol: "http:" };
  assert.equal(iconSrc("core"), "./repo-icons/core.svg");
});

function requestAsset(handler, path) {
  return new Promise(resolve => {
    const req = { method: "GET", url: path, headers: { host: "localhost", accept: "image/svg+xml" } };
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
      writeHead(code, headers) { this.statusCode = code; Object.assign(this.headers, headers || {}); },
      end(body) { resolve({ status: this.statusCode, type: this.headers["content-type"] || this.headers["Content-Type"], body: String(body || "") }); },
    };
    handler(req, res);
  });
}

test("hosted and root repo icon routes return SVG for all six apps", async t => {
  for (const id of ids) {
    for (const path of ["/vibe/repo-icons/" + id + ".svg", "/repo-icons/" + id + ".svg"]) {
      const icon = await requestAsset(handleRequest, path);
      assert.equal(icon.status, 200, path);
      assert.match(icon.type, /image\/svg\+xml/);
      assert.match(icon.body, /^<svg/);
    }
  }

  const dir = mkdtempSync(join(tmpdir(), "vibe-switcher-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const account = createVibe({
    env: { BLASTO_INVITE_CODES: "CI-CODE", VIBE_OWNER_KEY: "bootstrap", VIBE_URL: "http://localhost:8787" },
    file: join(dir, "accounts.json"),
  });
  const workspace = createVibeServer(join(dir, "state.json"));
  const servers = [account.server, workspace];
  const bases = [];
  for (const server of servers) {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    bases.push("http://127.0.0.1:" + server.address().port);
    t.after(() => new Promise(resolve => server.close(resolve)));
  }
  for (const base of bases) {
    for (const id of ids) {
      for (const path of ["/vibe/repo-icons/" + id + ".svg", "/repo-icons/" + id + ".svg"]) {
        const icon = await fetch(base + path);
        assert.equal(icon.status, 200, base + path);
        assert.match(icon.headers.get("content-type"), /image\/svg\+xml/);
        assert.match(await icon.text(), /^<svg/);
      }
    }
  }
});

test("RBAC restrictions intersect and only Core operators get configured Admin", () => {
  assert.deepEqual(visible({ role: "owner", operator: true }), ids.slice(0, 5));
  assert.deepEqual(visible({ product_scopes: ["bots", "core"] }, { product_scopes: ["vibe", "core"] }), ["core"]);
  assert.deepEqual(visible({ product_scopes: [] }, operator), ["admin"]);
  assert.deepEqual(visible({ product_scopes: "core" }, { core_sso: { operator: "true" } }), []);
  const single = { ...license, instance_urls: {}, entitlements: { products: ["vibe"] } };
  assert.deepEqual(visible({}, operator, candidates(single, { VIBE_URL: instance_urls.vibe })), ["vibe"]);
  assert.deepEqual(visible({}, operator, candidates(single, { CORE_PUBLIC_URL: instance_urls.core, ADMIN_PUBLIC_URL: instance_urls.admin })), ["admin"]);
  assert.deepEqual(candidates({ ...license, mode: "offline", status: "grace" }, {}), apps);
  for (const change of [{ valid: false }, { status: "suspended_unpaid" }, { valid: "true" },
    { code: "LICENSE_SUSPENDED" }, { entitlements: {} }]) {
    assert.deepEqual(candidates({ ...license, ...change }, {}), []);
  }
});

test("strict origin parsing, local mode and signed tenant precedence", () => {
  for (const value of [null, "", "https://", "https://a:65536", "https://a:0", "https://a..b",
    "https://example.com", "https://app.example", "https://placeholder.test", "https://a.invalid",
    "https://a/..", "https://a?token=x", "https://a/#", "https://me@host", "https://a\\b",
    "http://localhost.bad", "http://[::1]", "http://127.1", "file:///etc", "javascript:alert(1)"]) {
    assert.equal(origin(value, "true"), undefined, value);
  }
  for (const url of ["http://localhost", "http://127.0.0.1:8080"]) {
    assert.equal(origin(url), undefined);
    assert.equal(origin(url, "true"), url);
  }
  assert.equal(origin("https://[::1]:8443/"), "https://[::1]:8443");
  assert.equal(origin("https://A.test:443/"), "https://a.test");
  const configured = candidates({ ...license, instance_urls: { vibe: instance_urls.vibe, bots: "bad" } },
    { VIBE_URL: "https://fallback.test", BOTS_PUBLIC_URL: instance_urls.bots, CORE_SSO_URL: instance_urls.core });
  assert.deepEqual(configured.map(a => a.web_url), [instance_urls.core, instance_urls.vibe]);
});

test("Blasto hosts fill missing switcher URLs from sibling origins", () => {
  assert.equal(siblingDomain("vibe.blasto.dev"), "blasto.dev");
  assert.equal(siblingDomain("vibe.dev.blasto.dev:443"), "dev.blasto.dev");
  assert.equal(siblingDomain("localhost"), undefined);
  assert.equal(siblingOrigin("command-center", "vibe.blasto.dev"), "https://command.blasto.dev");
  assert.equal(siblingOrigin("admin", "vibe.dev.blasto.dev"), "https://admin.dev.blasto.dev");
  const hosted = candidates({ ...license, instance_urls: { vibe: "https://vibe.blasto.dev" } }, {}, "vibe.blasto.dev");
  assert.deepEqual(hosted.map(app => app.web_url), [
    "https://command.blasto.dev", "https://core.blasto.dev", "https://vibe.blasto.dev",
    "https://pulse.blasto.dev", "https://bots.blasto.dev", "https://admin.blasto.dev",
  ]);
  const configured = candidates({ ...license, instance_urls: {} }, { CORE_PUBLIC_URL: instance_urls.core }, "vibe.dev.blasto.dev");
  assert.equal(configured.find(app => app.id === "core").web_url, instance_urls.core);
  assert.equal(configured.find(app => app.id === "vibe").web_url, "https://vibe.dev.blasto.dev");
  assert.equal(switcherDomain("vibe.dev.blasto.dev"), "dev.blasto.dev");
  assert.equal(switcherDomain("localhost"), "blasto.dev");
  assert.equal(clientSiblingDomain("localhost"), undefined);
  assert.deepEqual(fallbackApps("vibe.blasto.dev").map(app => app.id), ids);
  assert.deepEqual(fallbackApps("vibe.dev.blasto.dev").map(app => app.web_url), [
    "https://command.dev.blasto.dev", "https://core.dev.blasto.dev","https://vibe.dev.blasto.dev", "https://pulse.dev.blasto.dev",
    "https://bots.dev.blasto.dev", "https://admin.dev.blasto.dev",
  ]);
  assert.deepEqual(fallbackApps("localhost", "http://localhost:8787").map(app => app.web_url), [
    "https://command.blasto.dev", "https://core.blasto.dev", "http://localhost:8787", "https://pulse.blasto.dev",
    "https://bots.blasto.dev", "https://admin.blasto.dev",
  ]);
  assert.deepEqual(resolveApps([{ id: "core", name: "Blasto Core", icon_key: "core", web_url: instance_urls.core }],
    "vibe.dev.blasto.dev").map(app => app.id), ["core"]);
  assert.deepEqual(resolveApps(apps.filter(app => app.id !== "admin"),
    "vibe.blasto.dev").map(app => app.id), ["command-center", "core", "vibe", "pulse", "bots"]);
  assert.equal(resolveApps([{ id: "vibe", name: "Blasto Vibe", icon_key: "vibe" }],
    "vibe.dev.blasto.dev").find(app => app.id === "vibe").web_url, "https://vibe.dev.blasto.dev");
  assert.equal(resolveApps([{ id: "bots", web_url: instance_urls.bots }],
    "localhost", "http://localhost:8787").find(app => app.id === "bots").web_url, instance_urls.bots);
  assert.deepEqual(resolveApps([], "vibe.blasto.dev").map(app => app.id), ["vibe"]);
  assert.equal(resolveApps([], "localhost", "http://localhost:8787")[0].web_url, "http://localhost:8787");
});

test("session and bearer lookup reject spoofed identity, scopes and operator status", async () => {
  const database = accounts(null, Date.now);
  const user = { verified: true, email: "a@tenant.test", role: "owner", product_scopes: ["vibe"] };
  database.state.users.push(user);
  const session = { hash: digest("abcd"), email: user.email, expires: Date.now() + 30000 };
  database.state.sessions.push(session);
  async function request(headers) {
    const res = { statusCode: 200, setHeader() {}, end(data) { this.body = JSON.parse(data); } };
    await serveSwitcher({ headers, license }, res, { database, env: {} });
    return res;
  }
  assert.equal((await request({ "x-blasto-user-id": user.email })).statusCode, 401);
  for (const auth of [{ cookie: "vibe=abcd" }, { authorization: "Bearer abcd" }]) {
    const res = await request({ ...auth, "x-vibe-internal-apps": JSON.stringify(apps), operator: "true" });
    assert.deepEqual(res.body.switcher.entitled_apps.map(a => a.id), ["vibe"]);
  }
  Object.assign(session, operator);
  assert.equal((await request({ cookie: "vibe=abcd" })).body.switcher.entitled_apps.at(-1).id, "admin");
  session.expires = 0;
  assert.equal((await request({ cookie: "vibe=abcd" })).statusCode, 401);
});

test("local substring filtering, empty state and wrapping", () => {
  assert.deepEqual(matches(apps, "  BLASTO B "), [apps[4]]);
  assert.deepEqual(matches(apps, "x"), []);
  assert.deepEqual(matches(apps, ""), apps);
  assert.deepEqual(matches([{ name: "Blasto Pulse", description: "Find and hand off work" }], "hand off"),
    [{ name: "Blasto Pulse", description: "Find and hand off work" }]);
  assert.equal(move(0, "ArrowUp", 6), 5);
  assert.equal(move(5, "ArrowDown", 6), 0);
  assert.equal(move(2, "Home", 6), 0);
  assert.equal(move(2, "End", 6), 5);
  assert.equal(move(0, "ArrowDown", 0), -1);
});

test("grid switcher, menu focus, current row, modal search, new tab and teardown", async t => {
  const listeners = new Map();
  const opened = [];
  const events = new Map();
  function node(tag) {
    return { tag, children: [], attrs: {}, get firstElementChild() { return this.children[0]; },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === "hidden") this.hidden = true; },
      removeAttribute(k) { delete this.attrs[k]; },
      cloneNode() { return { childNodes: [] }; },
      focus() { document.activeElement = this; }, scrollIntoView() {},
      showModal() { this.open = true; }, close() { this.open = false; } };
  }
  for (const [name, value] of Object.entries({
    location: { search: "", hostname: "localhost", origin: "http://localhost", pathname: "/vibe/" }, BroadcastChannel: undefined,
    document: { documentElement: { lang: "es" }, createElement: node, querySelector: () => null,
      addEventListener: (k, fn) => listeners.set(k, fn), removeEventListener: k => listeners.delete(k) },
    window: { addEventListener: (k, fn) => events.set(k, fn), open: (...args) => opened.push(args) },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    globalThis[name] = value;
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  const root = node("div"), brand = node("div");
  root.append(brand);
  const one = render(root, apps.slice(2, 3), "es");
  assert.equal(root.firstElementChild.tag, "button");
  assert.equal(root.firstElementChild.attrs["aria-haspopup"], "menu");
  assert.equal(root.firstElementChild.attrs["aria-label"], "Cambiar de aplicación de Blasto");
  assert.equal(root.firstElementChild.attrs.class, "app-switch");
  assert.equal(root.children[1].children[1].attrs["aria-current"], "page");
  one();
  const clear = render(root, apps, "es");
  const [trigger, menu, dialog] = root.children;
  const key = (key, extra) => listeners.get("keydown")({ key, target: document.activeElement,
    preventDefault() {}, stopPropagation() {}, ...extra });
  trigger.onclick();
  assert.equal(trigger.attrs["aria-expanded"], "true");
  assert.equal(trigger.attrs["aria-haspopup"], "menu");
  assert.equal(document.activeElement, menu.children[1]);
  assert.equal(menu.children[2].children[1].children[0].textContent, "Blasto Core (Configuración)");
  assert.equal(menu.children[3].attrs["aria-current"], "page");
  assert.equal(menu.children[3].children[0].attrs.alt, "");
  assert.equal(menu.children[3].children[0].attrs.src, "/vibe/repo-icons/vibe.svg");
  assert.equal(menu.children[3].children[1].children[1].textContent, "Espacio de programación");
  key("End");
  assert.equal(document.activeElement, menu.children[6]);
  menu.children[3].onclick({});
  assert.ok(menu.hidden);
  assert.equal(document.activeElement, trigger);
  key("k", { ctrlKey: true });
  const [field, dismiss] = dialog.children[0].children.slice(1);
  assert.ok(dialog.open);
  assert.equal(document.activeElement, field);
  key("Tab");
  assert.equal(document.activeElement, dismiss);
  key("Tab", { shiftKey: true });
  field.value = "missing";
  field.oninput();
  key("Enter");
  assert.ok(dialog.open);
  field.value = "bla";
  field.oninput();
  key("ArrowUp");
  assert.equal(field.attrs["aria-activedescendant"], "jump-admin");
  key("Enter", { metaKey: true });
  assert.deepEqual(opened, [[instance_urls.admin, "_blank", "noopener,noreferrer"]]);
  key("K", { metaKey: true });
  key("Escape");
  assert.equal(document.activeElement, trigger);
  clear();
  assert.deepEqual(root.children, [brand]);
  assert.equal(listeners.size, 0);

  let response;
  const calls = t.mock.method(globalThis, "fetch", async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  response = Response.json(payload(apps, {}, operator));
  mount(root);
  await settle();
  assert.equal(root.firstElementChild.tag, "button");
  events.get("focus")();
  assert.equal(calls.mock.callCount(), 1);
  response = Response.json(payload(apps, { product_scopes: ["vibe"] }, {}));
  await events.get("entitlements-changed")();
  assert.equal(root.firstElementChild.tag, "button");
  assert.equal(root.children[1].children[1].attrs["aria-current"], "page");
  assert.equal(root.children[1].children.length, 3);
  response = Response.json({}, { status: 503 });
  await events.get("entitlements-changed")();
  response = Response.json(payload(apps, {}, operator));
  events.get("focus")();
  await settle();
  assert.equal(root.firstElementChild.tag, "button");
  const entitled = payload(apps, {}, operator);
  response = Response.json(entitled);
  await events.get("entitlements-changed")();
  assert.equal(root.children[1].children.length, 8);
  response = new Error("offline");
  await events.get("entitlements-changed")();
  assert.equal(root.children[1].children.length, 3);
  response = Response.json(entitled);
  await events.get("entitlements-changed")();
  assert.equal(root.children[1].children.length, 8);
  response = Response.json(payload(apps, {}, {}));
  const pending = events.get("entitlements-changed")();
  events.get("vibe-logout")();
  await pending;
  assert.deepEqual(root.children, [brand]);
  assert.ok(!listeners.has("keydown"));
});

test("workspace header sign-out appears for a signed-in user and follows logout_url", async t => {
  const events = new Map();
  const assigned = [];
  const fetches = [];
  function node(tag) {
    return { tag, children: [], attrs: {}, hidden: false, disabled: false,
      append(...children) { this.children.push(...children); },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === "hidden") this.hidden = true; },
      get lastElementChild() { return this.children.at(-1); } };
  }
  const header = node("header");
  const sessionStorage = { "vibe.help.keep": "1", other: "1" };
  Object.defineProperty(sessionStorage, "removeItem", { value(key) { delete this[key]; } });
  for (const [name, value] of Object.entries({
    location: { search: "?preferred_language=en", assign: url => assigned.push(url) },
    sessionStorage,
    document: { documentElement: { lang: "en" }, createElement: node,
      getElementById: () => null, querySelector: selector => selector === "header.app-bar" ? header : null },
    window: { addEventListener: (k, fn) => events.set(k, fn), dispatchEvent() {} },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    globalThis[name] = value;
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    fetches.push([String(url), options.method || "GET"]);
    if (String(url) === "/api/auth/me") return Response.json({ user: { email: "a@tenant.test" } });
    if (String(url) === "/api/auth/logout") {
      return Response.json({ ok: true, logout_url: "https://core.test/logout?post_logout_redirect_uri=https://vibe.test/" });
    }
    return Response.json({}, { status: 404 });
  });
  await mountSignOut();
  const button = header.lastElementChild;
  assert.equal(button.attrs.id, "logout");
  assert.equal(button.textContent, "Sign out");
  assert.equal(button.hidden, false);
  await button.onclick();
  assert.deepEqual(fetches, [["/api/auth/me", "GET"], ["/api/auth/logout", "POST"]]);
  assert.deepEqual(assigned, ["https://core.test/logout?post_logout_redirect_uri=https://vibe.test/"]);
  assert.equal(sessionStorage["vibe.help.keep"], undefined);
  assert.equal(sessionStorage.other, "1");
});

test("workspace header sign-out stays hidden when signed out", async t => {
  function node(tag) {
    return { tag, children: [], attrs: {}, hidden: false,
      append(...children) { this.children.push(...children); },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === "hidden") this.hidden = true; },
      get lastElementChild() { return this.children.at(-1); } };
  }
  const header = node("header");
  for (const [name, value] of Object.entries({
    location: { search: "?preferred_language=es" },
    document: { documentElement: { lang: "es" }, createElement: node,
      getElementById: () => null, querySelector: selector => selector === "header.app-bar" ? header : null },
    window: { addEventListener() {} },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    globalThis[name] = value;
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  t.mock.method(globalThis, "fetch", async () => Response.json({ user: null }));
  await mountSignOut();
  assert.equal(header.lastElementChild.attrs.id, "logout");
  assert.equal(header.lastElementChild.textContent, "Cerrar sesión");
  assert.equal(header.lastElementChild.hidden, true);
});
