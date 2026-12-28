import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { accounts, digest } from "./accounts.mjs";
import { candidates, origin, payload, serveSwitcher, siblingDomain, siblingOrigin, switcherAssets } from "./app-switcher.mjs";
import "../website/public/vibe/blasto-ui.js";
import { defaultApps, describe, iconSrc, matches, mountSignOut, move, resolveApps } from "../website/public/vibe/app-switcher.mjs";
import { defaultCoreHome } from "../website/public/vibe/core-home.mjs";
import { t as copy } from "../website/public/vibe/i18n.mjs";
import { openPage, settle } from "./test-dom.mjs";
import { createVibe, handleRequest } from "./server.mjs";
import { createVibeServer } from "./vibe-server.mjs";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ids = ["command-center", "core", "vibe", "pulse", "bots", "admin"];
const names = ["Command Center", "Blasto Core", "Blasto Vibe", "Blasto Pulse", "Blasto Bots", "Blasto Admin"];
const hosts = ["command", "core", "vibe", "pulse", "bots", "admin"];
const production = hosts.map(host => "https://" + host + ".blasto.dev");
const development = hosts.map(host => "https://" + host + ".dev.blasto.dev");
const webPages = ["index", "setup", "coding", "idea-generator", "settings"].map(name => "website/public/vibe/" + name + ".html");
const pages = webPages;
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
});

test("browser fallbacks list all six apps for the page's environment", () => {
  const urls = (...args) => defaultApps(...args).map(app => app.web_url);
  assert.deepEqual(defaultApps("vibe.blasto.dev", "https://vibe.blasto.dev").map(app => app.id), ids);
  assert.deepEqual(urls("vibe.blasto.dev", "https://vibe.blasto.dev"), production);
  assert.deepEqual(urls("vibe.dev.blasto.dev", "https://vibe.dev.blasto.dev"), development);
  assert.equal(defaultCoreHome("vibe.blasto.dev"), "https://core.blasto.dev");
  assert.equal(defaultCoreHome("vibe.dev.blasto.dev"), "https://core.dev.blasto.dev");
  assert.equal(defaultCoreHome("localhost"), "https://core.blasto.dev");
  // Elsewhere Vibe stays on this server.
  assert.deepEqual(urls("localhost", "http://localhost:8787"), production.with(2, "http://localhost:8787"));
  assert.deepEqual(urls("notblasto.dev", "https://notblasto.dev"), production.with(2, "https://notblasto.dev"));
  for (const empty of [undefined, null, [], {}, [{ id: "other" }], [null]]) {
    assert.deepEqual(resolveApps(empty, "vibe.dev.blasto.dev", "https://vibe.dev.blasto.dev").map(app => app.web_url), development);
  }
  // An answer keeps its own apps in the shared order, Core included. Only missing names and addresses are filled in.
  const some = resolveApps([{ id: "bots", web_url: instance_urls.bots }, { id: "vibe" }, { id: "core" }, { id: "bots" }, { id: "other" }],
    "vibe.dev.blasto.dev", "https://vibe.dev.blasto.dev");
  assert.deepEqual(some.map(app => app.id), ["core", "vibe", "bots"]);
  assert.deepEqual(some.map(app => app.name), ["Blasto Core", "Blasto Vibe", "Blasto Bots"]);
  assert.deepEqual(some.map(app => app.web_url), [development[1], development[2], instance_urls.bots]);
});

test("app descriptions match the shared Blasto UI in both languages, except Vibe's own text for Core", () => {
  const core = { en: "Settings and connections", es: "Configuración y conexiones" };
  for (const lang of ["en", "es"]) {
    for (const app of globalThis.BlastoUI.getDefaultApps({ hostname: "vibe.blasto.dev", lang })) {
      const expected = app.id === "core" ? core : { ...app.descriptions };
      assert.equal(describe(app, lang).description, expected[lang]);
      assert.deepEqual(describe(app, lang).descriptions, expected);
    }
  }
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

const failures = {
  "signed out": () => Response.json({ error: "UNAUTHORIZED" }, { status: 401 }),
  "server error": () => Response.json({}, { status: 503 }),
  "network error": () => { throw new TypeError("offline"); },
  "unreadable answer": () => new Response("<html>"),
  "empty list": () => Response.json(payload([], {}, {})),
};
// Answers the switcher call and treats every other call as signed out.
const answers = list => async path => path === "/api/app-switcher" ? list() : Response.json({}, { status: 401 });

test("a page without entitlements shows all six apps on production and development, never only Vibe", async t => {
  for (const [reason, answer] of Object.entries(failures)) {
    for (const [url, expected] of [["https://vibe.blasto.dev/vibe/", production], ["https://vibe.dev.blasto.dev/vibe/", development]]) {
      const page = await openPage(t, "website/public/vibe/setup.html", { url, fetch: answers(answer) });
      for (const list of [page.menu, page.list]) {
        assert.deepEqual(page.apps(list), ids, reason + " " + url);
        assert.deepEqual(list.querySelectorAll(".blasto-app-item").map(row => row.getAttribute("href")), expected, reason + " " + url);
      }
      assert.equal(page.trigger.hidden, false);
      assert.equal(page.list.hidden, false);
    }
  }
});

test("every page has the same top bar and the same six apps in the mobile menu", async t => {
  for (const lang of ["en", "es"]) for (const file of pages) {
    const page = await openPage(t, file, { lang, fetch: answers(failures["signed out"]) });
    const { header, sheet } = page;
    // 9 dots first on a computer. The menu button before them shows on phones only.
    const order = header.children.filter(node => node.localName !== "comment")
      .map(node => node.className.split(" ").findLast(name => name.startsWith("blasto-")));
    const actions = file.endsWith("coding.html") ? ["blasto-topbar-actions", "blasto-topbar-actions"] : ["blasto-topbar-actions"];
    assert.deepEqual(order, ["blasto-topbar-menu", "blasto-app-switcher", "blasto-topbar-brand", "blasto-topbar-title",
      "blasto-topbar-spacer", ...actions, "blasto-topbar-account"], file);
    assert.ok(header.classList.contains("blasto-topbar"), file);
    assert.equal(header.querySelector(".blasto-topbar-brand").children[0].localName, "img", file);
    assert.equal(header.querySelector(".blasto-topbar-name").textContent, "Blasto Vibe", file);
    assert.equal(page.trigger.getAttribute("aria-label"), copy("switcher_aria_label", lang));
    assert.equal(page.trigger.querySelectorAll("circle").length, 9);
    assert.ok(header.querySelector(".blasto-topbar-account").contains(page.document.getElementById("logout")), file);

    for (const list of [page.menu, page.list]) {
      assert.deepEqual(page.apps(list), ids, file);
      const rows = list.querySelectorAll(".blasto-app-item");
      assert.deepEqual(rows.map(row => row.querySelector(".blasto-app-item-desc").textContent),
        ids.map(id => copy("switcher_desc_" + id.replace("-", "_"), lang)), file);
      assert.deepEqual(rows.filter(row => row.hasAttribute("aria-current")).map(row => row.dataset.blastoApp), ["vibe"]);
      assert.ok(rows[2].querySelector(".blasto-app-item-check"));
    }
    assert.ok(sheet.contains(page.list));
    assert.equal(sheet.hidden, true);
    header.querySelector(".blasto-topbar-menu").click();
    assert.equal(sheet.hidden, false, file);
  }
});

test("the shared styles make the bar 56px and frosted, and the menu 280px, with no overrides in Vibe", () => {
  const css = name => readFileSync(new URL("../website/public/vibe/" + name, import.meta.url), "utf8");
  const shared = css("blasto-ui.css");
  assert.match(shared, /--blasto-topbar-h: 56px/);
  assert.match(shared, /\.blasto-app-menu \{[^}]*width: 280px/);
  const bar = shared.match(/\n:?(?:is\()?\.blasto-topbar[^{]*\{[^}]*\}/)[0];
  assert.match(bar, /min-height: calc\(var\(--blasto-topbar-h\) \+ env\(safe-area-inset-top, 0px\)\)/);
  assert.match(bar, /backdrop-filter: var\(--blasto-blur-topbar\)/);
  assert.match(bar, /border-bottom: 1px solid/);
  assert.match(css("ui.css"), /--blasto-topbar-bg: color-mix\(in srgb, var\(--blasto-bg\) 82%, transparent\)/);
  for (const name of readdirSync(new URL("../website/public/vibe/", import.meta.url)).filter(name => name.endsWith(".css") && name !== "blasto-ui.css")) {
    const own = css(name);
    assert.doesNotMatch(own, /--blasto-blur-topbar/, name);
    for (const [, body] of own.matchAll(/(?:^|\n)\s*(?:header)?\.(?:app-bar|blasto-topbar)(?:\.blasto-topbar)? \{([^}]*)\}/g)) {
      assert.doesNotMatch(body, /(?:^|[\s;])(?:height|min-height|padding[\w-]*|background|order|border[\w-]*|position)\s*:/, name);
    }
  }
});

test("the menu opens, moves with the keyboard, marks Vibe and follows links", async t => {
  const page = await openPage(t, webPages[0], { lang: "es", fetch: answers(() => Response.json(payload(apps, {}, operator))) });
  const { trigger, menu, document, key } = page;
  trigger.click();
  assert.equal(menu.hidden, false);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(document.activeElement.dataset.blastoApp, "command-center");
  key("End");
  assert.equal(document.activeElement.dataset.blastoApp, "admin");
  key("ArrowDown");
  assert.equal(document.activeElement.dataset.blastoApp, "command-center");
  key("Escape");
  assert.equal(menu.hidden, true);
  assert.equal(document.activeElement, trigger);
  const rows = menu.querySelectorAll(".blasto-app-item");
  assert.equal(rows[1].querySelector("img").src, "/vibe/repo-icons/core.svg");
  assert.equal(rows[1].querySelector(".blasto-app-item-name").textContent, "Blasto Core");
  assert.equal(rows[1].querySelector(".blasto-app-item-desc").textContent, "Configuración y conexiones");
  assert.equal(rows[2].querySelector("img").src, "/vibe/repo-icons/vibe.svg");
  trigger.click();
  rows[2].click();
  await settle();
  assert.equal(menu.hidden, true);
  assert.deepEqual(page.assigned, []);
  trigger.click();
  rows[4].click();
  assert.deepEqual(page.assigned, [instance_urls.bots + "/"]);
  assert.equal(menu.hidden, true);
});

test("links in the mobile menu open once and the page actions move into it", async t => {
  const page = await openPage(t, webPages[2], { mobile: true, fetch: answers(failures["signed out"]) });
  const { header, sheet, document, list } = page;
  const actions = document.querySelector(".app-actions"), account = document.querySelector(".blasto-topbar-account");
  assert.ok(sheet.contains(actions) && sheet.contains(account));
  // iPhone Safari drops a tap on a link that is hidden before the tap ends, so the sheet opens the address itself.
  header.querySelector(".blasto-topbar-menu").click();
  const tap = list.querySelectorAll(".blasto-app-item")[1].click();
  assert.equal(tap.defaultPrevented, true);
  assert.deepEqual(page.assigned, ["https://core.blasto.dev/"]);
  assert.equal(sheet.hidden, true);
  header.querySelector(".blasto-topbar-menu").click();
  let hiddenDuringTap;
  const settings = actions.querySelector('a[href="/vibe/settings.html"]');
  settings.addEventListener("click", () => { hiddenDuringTap = sheet.hidden; });
  settings.click();
  assert.equal(hiddenDuringTap, false);
  assert.deepEqual(page.assigned, ["https://core.blasto.dev/", "https://vibe.blasto.dev/vibe/settings.html"]);
  header.querySelector(".blasto-topbar-menu").click();
  actions.querySelector('a[href="/vibe/idea-generator.html"]').click();
  assert.deepEqual(page.assigned, ["https://core.blasto.dev/", "https://vibe.blasto.dev/vibe/settings.html", "https://vibe.blasto.dev/vibe/idea-generator.html"]);
  page.resize(false);
  assert.equal(actions.parentNode.localName, "nav");
  assert.equal(header.children.at(-1), account);
});

test("Cmd+K or Ctrl+K searches the same apps and opens them", async t => {
  const page = await openPage(t, webPages[2], { lang: "es", fetch: answers(() => Response.json(payload(apps, {}, operator))) });
  const { jump, key, document } = page;
  key("k", { ctrlKey: true });
  assert.ok(jump.open);
  const field = jump.querySelector("input"), results = jump.querySelector("#app-results");
  const shown = () => results.children.map(node => node.id);
  assert.equal(document.activeElement, field);
  assert.deepEqual(shown(), ids.map(id => "jump-" + id));
  assert.equal(results.children[2].getAttribute("aria-current"), "page");
  assert.equal(results.children[2].querySelector(".blasto-app-item-desc").textContent, "Cree software con IA");
  key("Tab");
  assert.equal(document.activeElement.localName, "button");
  key("Tab", { shiftKey: true });
  field.value = "missing";
  field.oninput();
  key("Enter");
  assert.ok(jump.open);
  field.value = "bla";
  field.oninput();
  key("ArrowUp");
  assert.equal(field.getAttribute("aria-activedescendant"), "jump-admin");
  key("Enter", { metaKey: true });
  assert.deepEqual(page.opened, [[instance_urls.admin, "_blank", "noopener,noreferrer"]]);
  key("K", { metaKey: true });
  key("Escape");
  assert.equal(jump.open, false);
});

test("answers, sign-out, failures and suspension update both app lists", async t => {
  let answer = () => Response.json(payload(apps, {}, operator)), calls = 0;
  const page = await openPage(t, webPages[1], { fetch: answers(() => { calls++; return answer(); }) });
  const { window, trigger, menu, list, jump, key } = page;
  const send = async type => { window.dispatchEvent(new Event(type)); await settle(); };
  const shows = expected => {
    assert.deepEqual(page.apps(menu), expected);
    assert.deepEqual(page.apps(list), expected);
    assert.equal(trigger.hidden, expected.length < 2);
    assert.equal(list.hidden, expected.length < 2);
  };
  shows(ids);
  assert.equal(menu.querySelectorAll(".blasto-app-item")[4].getAttribute("href"), instance_urls.bots);
  await send("focus");
  assert.equal(calls, 1);
  answer = () => Response.json(payload(apps, {}, {}));
  await send("entitlements-changed");
  shows(ids.slice(0, 5));
  answer = failures["network error"];
  await send("entitlements-changed");
  shows(ids);
  // An account with only Vibe needs no switcher and no shortcut.
  answer = () => Response.json(payload(apps, { product_scopes: ["vibe"] }, {}));
  await send("entitlements-changed");
  shows(["vibe"]);
  key("k", { ctrlKey: true });
  assert.ok(!jump.open);

  // Sign-out forgets the account's apps, also when an answer is still on its way.
  answer = () => Response.json(payload(apps, {}, {}));
  window.dispatchEvent(new Event("entitlements-changed"));
  await send("vibe-logout");
  shows(ids);
  assert.equal(menu.querySelectorAll(".blasto-app-item")[4].getAttribute("href"), production[4]);
  const before = calls;
  await send("entitlements-changed");
  assert.equal(calls, before);
  await send("vibe-auth");
  shows(ids.slice(0, 5));

  answer = () => Response.json({ code: "LICENSE_SUSPENDED", renewUrl: "https://admin.test/renew" }, { status: 402 });
  await send("entitlements-changed");
  shows(["vibe"]);
  assert.match(page.document.body.textContent, new RegExp(copy("license.renew", "en")));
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
  const account = node("div");
  const sessionStorage = { "vibe.help.keep": "1", other: "1" };
  Object.defineProperty(sessionStorage, "removeItem", { value(key) { delete this[key]; } });
  for (const [name, value] of Object.entries({
    location: { search: "?preferred_language=en", assign: url => assigned.push(url) },
    sessionStorage,
    document: { documentElement: { lang: "en" }, createElement: node,
      getElementById: () => null, querySelector: selector => selector === ".blasto-topbar-account" ? account : null },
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
  const button = account.lastElementChild;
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
  const account = node("div");
  for (const [name, value] of Object.entries({
    location: { search: "?preferred_language=es" },
    document: { documentElement: { lang: "es" }, createElement: node,
      getElementById: () => null, querySelector: selector => selector === ".blasto-topbar-account" ? account : null },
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
  assert.equal(account.lastElementChild.attrs.id, "logout");
  assert.equal(account.lastElementChild.textContent, "Cerrar sesión");
  assert.equal(account.lastElementChild.hidden, true);
});

test("Blasto Cloud uses the verified workspace in the menu, quick jump and settings", () => {
  const host = "alpha.vibe.blasto.dev";
  const instance_urls = { core: "https://alpha.core.blasto.dev", vibe: "https://" + host,
    admin: "https://admin.blasto.dev", bots: "https://beta.bots.blasto.dev", "command-center": "https://alpha.command.blasto.dev" };
  const offered = candidates({ ...license, instance_urls }, {}, host);
  assert.deepEqual(Array.from(offered, app => app.id), ["command-center", "core", "vibe"]);
  assert.deepEqual(Array.from(resolveApps(offered, host, instance_urls.vibe), app => app.id), ["command-center", "core", "vibe"]);
  assert.deepEqual(Array.from(resolveApps([], host, instance_urls.vibe), app => app.web_url), [instance_urls.core, instance_urls.vibe]);
  assert.equal(defaultCoreHome(host), instance_urls.core);
});
