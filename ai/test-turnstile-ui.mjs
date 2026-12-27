import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { register } from "node:module";
import { fileURLToPath } from "node:url";

const cases = ["load", "script-error", "missing-api", "render-error", "complete", "dismissed", "incomplete", "checks-error",
  "resume", "resume-refused", "resume-sso"];
const selected = process.argv[2];

if (!selected) {
  for (const name of cases) {
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), name], { encoding: "utf8" });
    assert.equal(result.status, 0, name + "\n" + result.stderr + result.stdout);
  }
  console.log("Blasto Vibe Turnstile UI checks passed");
  process.exit(0);
}

const root = new URL("../website/public/vibe/", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("/vibe/")) {
    return { shortCircuit: true, url: ${JSON.stringify(root)} + specifier.slice(6) };
  }
  return nextResolve(specifier, context);
}
`), import.meta.url);

function memoryStorage() {
  const data = new Map();
  return {
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key),
  };
}

function createNode(tag, id = "") {
  const children = [];
  const listeners = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    inert: false,
    open: false,
    className: "",
    textContent: "",
    value: "",
    autocomplete: "",
    dataset: {},
    children,
    parentElement: null,
    attributes: {},
    classList: { add() {}, remove() {}, toggle() { return false; } },
    append(...items) {
      for (const item of items) {
        children.push(item);
        if (item && typeof item === "object") item.parentElement = node;
      }
    },
    prepend(item) {
      children.unshift(item);
      if (item && typeof item === "object") item.parentElement = node;
    },
    replaceChildren(...items) {
      children.length = 0;
      node.append(...items);
    },
    insertBefore(item, ref) {
      const index = children.indexOf(ref);
      if (index < 0) children.push(item);
      else children.splice(index, 0, item);
      if (item && typeof item === "object") item.parentElement = node;
    },
    matches(selector) { return matches(node, selector); },
    querySelector(selector) {
      return node.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      const found = [];
      const visit = current => {
        if (matches(current, selector)) found.push(current);
        for (const child of current.children || []) visit(child);
      };
      for (const child of children) visit(child);
      return found;
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    async dispatch(type, event = {}) {
      event.preventDefault ||= () => {};
      event.target ||= node;
      for (const fn of listeners.get(type) || []) await fn(event);
    },
    setAttribute(key, value) { node.attributes[key] = String(value); },
    getAttribute(key) { return node.attributes[key] ?? null; },
    reset() {},
    close() { node.open = false; },
    showModal() { node.open = true; },
    focus() {},
  };
  return node;
}

function matches(node, selector) {
  if (!node || !node.tagName) return false;
  if (selector.startsWith(".")) return (" " + node.className + " ").includes(" " + selector.slice(1) + " ");
  if (selector.startsWith("[data-") && selector.endsWith("]")) {
    const attr = selector.slice(6, -1);
    if (attr === "copy") return node.dataset.copy != null;
    return node.getAttribute("data-" + attr) != null;
  }
  return node.tagName === selector.toUpperCase();
}

function installDom() {
  const ids = [
    "notice", "auth", "authAlert", "heading", "sso", "ssoLogin", "ssoOther", "ssoOtherLink", "access", "submit", "login", "signup",
    "forgot", "forgotRow", "choices", "requestInvite",
    "waitlist", "workspace", "identity", "verify", "open", "guide", "steps", "refresh", "dismiss",
    "database", "databaseCurrent", "databaseChoices", "admin", "delivery", "test", "invite",
    "preferences", "logout", "openWorkspace", "pageTitle", "progress", "loading", "retry",
  ];
  const byId = new Map();
  const documentElement = createNode("html");
  const head = createNode("head");
  const body = createNode("body");
  const header = createNode("header");
  body.append(header);
  const document = {
    documentElement,
    head,
    body,
    createElement: tag => createNode(tag),
    getElementById: id => byId.get(id) || null,
    querySelector(selector) {
      if (selector === "header") return header;
      return document.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      const found = [];
      const visit = current => {
        if (matches(current, selector)) found.push(current);
        for (const child of current.children || []) visit(child);
      };
      visit(body);
      visit(head);
      return found;
    },
  };
  for (const id of ids) {
    const tag = ["access", "waitlist", "invite", "preferences"].includes(id) ? "form"
      : ["login", "signup", "forgot", "submit", "verify", "open", "refresh", "dismiss", "test", "logout", "retry"].includes(id) ? "button"
      : ["auth", "workspace", "guide", "database", "admin"].includes(id) ? "section"
      : id === "forgotRow" ? "p"
      : "div";
    const node = createNode(tag, id);
    node.hidden = ["auth", "authAlert", "workspace", "logout", "requestInvite", "database", "admin", "sso", "ssoOther", "retry"].includes(id);
    byId.set(id, node);
  }
  const access = byId.get("access");
  access.elements = {};
  for (const name of ["email", "password", "token", "invite_code"]) {
    const label = createNode("label");
    const input = createNode("input");
    input.name = name;
    input.parentElement = label;
    label.append(input);
    access.append(label);
    access.elements[name] = input;
  }
  access.append(byId.get("submit"));
  byId.get("waitlist").append(createNode("button"));
  byId.get("invite").append(createNode("button"));
  const preferences = byId.get("preferences");
  for (const name of ["human_needed", "bot_activity", "worker_health"]) {
    const input = createNode("input");
    input.name = name;
    input.type = "checkbox";
    preferences.append(input);
  }
  preferences.append(createNode("button"));
  const alertText = createNode("p");
  alertText.setAttribute("data-auth-alert-text", "");
  byId.get("authAlert").append(alertText);
  byId.get("ssoOther").append(byId.get("ssoOtherLink"));
  byId.get("choices").append(byId.get("login"), byId.get("signup"), byId.get("forgot"));
  byId.get("auth").append(byId.get("authAlert"), byId.get("heading"), byId.get("sso"), byId.get("ssoOther"), access, byId.get("forgotRow"), byId.get("choices"), byId.get("requestInvite"));
  byId.get("forgotRow").append(byId.get("forgot"));
  byId.get("requestInvite").append(byId.get("waitlist"));
  byId.get("workspace").append(
    byId.get("identity"), byId.get("verify"), byId.get("open"), byId.get("guide"),
    byId.get("database"), byId.get("admin"), preferences,
  );
  byId.get("guide").append(byId.get("steps"), byId.get("refresh"), byId.get("dismiss"));
  byId.get("database").append(byId.get("databaseCurrent"), byId.get("databaseChoices"));
  byId.get("admin").append(byId.get("delivery"), byId.get("test"), byId.get("invite"));
  body.append(byId.get("notice"), byId.get("auth"), byId.get("workspace"), byId.get("logout"));

  const scripts = [];
  const originalAppend = head.append.bind(head);
  head.append = (...items) => {
    originalAppend(...items);
    for (const item of items) if (item?.tagName === "SCRIPT") scripts.push(item);
  };

  globalThis.document = document;
  globalThis.window = globalThis;
  globalThis.BlastoUI = {
    setStrings() {}, initTheme() {}, hasUnsavedChanges() { return false; },
    statusStrip: { update(node, state) { node.status = state; } },
    async runAction(button, task, options) {
      try { await task(); } catch (error) { options.onError(error); }
    },
  };
  globalThis.location = { hash: "", search: "", pathname: "/", href: "http://localhost/", assign() {} };
  globalThis.history = { replaceState() {} };
  globalThis.localStorage = memoryStorage();
  globalThis.sessionStorage = memoryStorage();
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language: "en", languages: ["en"], userAgent: "vibe-test" },
  });
  globalThis.addEventListener = () => {};
  globalThis.FormData = class {
    constructor(form) { this.form = form; }
    *[Symbol.iterator]() {
      for (const [name, field] of Object.entries(this.form.elements || {})) yield [name, field.value];
    }
  };
  return { byId, scripts, access, preferences };
}

function json(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: { get: () => null },
  };
}

async function waitFor(check, label) {
  for (let i = 0; i < 80; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error("Timed out waiting for " + label);
}

function installTurnstile({ renderError = false } = {}) {
  const renders = [];
  globalThis.turnstile = {
    ready() {
      throw Error("Remove async/defer from the Turnstile api.js script tag before using turnstile.ready()");
    },
    render(box, options) {
      if (renderError) throw Error("render failed");
      renders.push({ box, options });
      box.append(document.createElement("iframe"));
      return "widget-" + renders.length;
    },
    reset() {},
    remove() {},
  };
  return renders;
}

function signedOutFetch() {
  return async url => {
    const path = String(url);
    if (path.includes("auth/me")) {
      return json({ user: null, ownerNeeded: false, help_scope: null, turnstile_site_key: "site-key" });
    }
    if (path.includes("auth/login")) return json({ ok: true });
    return json({ error: "unexpected " + url }, 500);
  };
}

const page = installDom();

if (selected === "load") {
  globalThis.fetch = signedOutFetch();
  await import(new URL("../website/public/vibe/setup.js", import.meta.url).href);
  await waitFor(() => page.scripts.length === 1, "Turnstile script");
  assert.equal(page.scripts[0].src, "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");
  assert.equal(page.scripts[0].async, undefined);
  assert.equal(page.scripts[0].defer, undefined);
  const renders = installTurnstile();
  page.scripts[0].onload();
  await waitFor(() => page.byId.get("auth").hidden === false, "sign-in after Turnstile load");
  assert.equal(page.access.hidden, false);
  assert.equal(page.byId.get("workspace").hidden, true);
  assert.ok(renders.length >= 2);
  assert.equal(renders[0].options.sitekey, "site-key");
}

if (selected === "script-error") {
  globalThis.fetch = signedOutFetch();
  await import(new URL("../website/public/vibe/setup.js", import.meta.url).href);
  await waitFor(() => page.scripts.length === 1, "Turnstile script before failure");
  page.scripts[0].onerror(Error("blocked"));
  await waitFor(() => page.byId.get("auth").hidden === false, "sign-in after Turnstile load error");
  assert.equal(page.access.hidden, false);
  assert.equal(page.byId.get("workspace").hidden, true);
  const submitted = page.access.dispatch("submit");
  await waitFor(() => page.scripts.length === 2, "Turnstile retry after key reset");
  assert.equal(page.scripts[1].src, "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");
  const renders = installTurnstile();
  page.scripts[1].onload();
  await submitted;
  await waitFor(() => renders.length >= 2, "Turnstile render after retry");
  assert.equal(page.byId.get("auth").hidden, false);
}

if (["missing-api", "complete", "dismissed", "incomplete", "checks-error"].includes(selected)) {
  let user = selected !== "missing-api";
  const redirects = [];
  location.replace = path => redirects.push(path);
  if (!user) location.search = "?settings=1";
  globalThis.fetch = async url => {
    const path = String(url);
    if (path.includes("auth/login")) {
      user = true;
      return json({ ok: true });
    }
    if (path.includes("auth/me")) {
      return json({
        user: user ? { email: "owner@example.org", role: "owner", verified: false } : null,
        ownerNeeded: false,
        help_scope: "scope",
        turnstile_site_key: "site-key",
      });
    }
    if (path.includes("notifications/email/preferences")) {
      return json({ human_needed: true, bot_activity: false, worker_health: false });
    }
    if (path.endsWith("walkthrough/progress")) return json({ dismissed: true, steps: [] });
    if (path.includes("setup/walkthrough") && selected === "checks-error") return json({}, 503);
    if (path.includes("setup/walkthrough")) return json({
      dismissed: selected === "dismissed" || selected === "missing-api",
      steps: [{ id: "worker", status: selected === "complete" ? "complete" : "pending" }, { id: "mobile", status: "optional" }],
    });
    if (path.includes("email/status")) return json({ configured: false });
    return json({ error: "unexpected " + url }, 500);
  };
  await import(new URL("../website/public/vibe/setup.js", import.meta.url).href);
  if (!user) {
    await waitFor(() => page.scripts.length === 1, "Turnstile script");
    page.scripts[0].onload();
    await waitFor(() => !page.byId.get("auth").hidden, "sign-in after missing Turnstile API");
    assert.equal(page.byId.get("openWorkspace").hidden, true);
    assert.equal(page.byId.get("pageTitle").textContent, "");
    assert.equal(document.title, "Sign in · Blasto Vibe");
    await page.access.dispatch("submit");
  }
  if (["complete", "dismissed"].includes(selected)) {
    await waitFor(() => redirects.length, "workspace redirect");
    assert.deepEqual(redirects, ["/vibe/"]);
    assert.ok(page.byId.get("workspace").hidden);
  } else if (selected === "missing-api") {
    await waitFor(() => redirects.length, "Settings Setup redirect");
    assert.deepEqual(redirects, ["/vibe/settings.html#setup"]);
  } else {
    await waitFor(() => !page.byId.get("workspace").hidden, "settings after sign-in");
    assert.deepEqual(redirects, []);
    assert.equal(page.byId.get("auth").hidden, true);
    assert.equal(page.preferences.hidden, false);
    assert.equal(page.byId.get("identity").textContent.includes("owner@example.org"), true);
    assert.equal(page.byId.get("openWorkspace").hidden, false);
    assert.ok(page.byId.get("pageTitle").textContent);
    assert.equal(document.title, "Workspace settings");
    if (selected === "checks-error") assert.ok(page.byId.get("notice").textContent);
    else assert.equal(page.byId.get("progress").status.kind, "info");
    if (selected === "incomplete") {
      await page.byId.get("dismiss").dispatch("click");
      assert.deepEqual(redirects, ["/vibe/"]);
    }
  }
}

if (["resume", "resume-refused", "resume-sso"].includes(selected)) {
  const target = selected === "resume-refused" ? "//evil.com" : "/vibe/index.html?project=a-1";
  const redirects = [];
  const asked = [];
  let user = null;
  location.search = "?next=" + encodeURIComponent(target);
  location.replace = path => redirects.push(path);
  globalThis.fetch = async url => {
    const path = String(url);
    if (path.includes("auth/login")) {
      user = { email: "owner@example.org", role: "owner", verified: false };
      return json({ ok: true });
    }
    if (path.includes("auth/me")) {
      asked.push(path);
      return json({ user, ownerNeeded: false, help_scope: null, turnstile_site_key: null, sso_enabled: selected === "resume-sso",
        ...(selected !== "resume-refused" && { return_path: target }) });
    }
    // Setup is unfinished, which must not keep anyone from the page they asked for.
    if (path.includes("setup/walkthrough")) {
      return json({ dismissed: selected === "resume-refused", steps: [{ id: "worker", status: "pending" }] });
    }
    return json({ error: "unexpected " + url }, 500);
  };
  await import(new URL("../website/public/vibe/setup.js", import.meta.url).href);
  await waitFor(() => !page.byId.get("auth").hidden, "sign-in with a return path");
  assert.deepEqual(redirects, []);
  assert.deepEqual(asked, ["/api/auth/me?next=" + encodeURIComponent(target)]);
  if (selected === "resume-sso") {
    assert.equal(page.byId.get("ssoLogin").href, "/api/auth/sso/login?next=" + encodeURIComponent(target));
  } else {
    await page.access.dispatch("submit");
    assert.deepEqual(redirects, [selected === "resume" ? target : "/vibe/"]);
  }
}

if (selected === "render-error") {
  globalThis.fetch = signedOutFetch();
  await import(new URL("../website/public/vibe/setup.js", import.meta.url).href);
  await waitFor(() => page.scripts.length === 1, "Turnstile script before render error");
  installTurnstile({ renderError: true });
  page.scripts[0].onload();
  await waitFor(() => page.byId.get("auth").hidden === false, "sign-in after Turnstile render error");
  assert.equal(page.access.hidden, false);
  const renders = installTurnstile();
  await page.access.dispatch("submit");
  await waitFor(() => renders.length >= 2, "Turnstile retry after render failure");
  assert.equal(page.byId.get("auth").hidden, false);
  assert.equal(page.scripts.length, 1);
}
