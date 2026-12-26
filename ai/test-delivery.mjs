// How the static files, pages and shared browser modules reach the browser: caching, versions, one language and shared reads.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { allowInline, assetAnswer, contentHash, versionedPage } from "./assets.mjs";
import { createVibe } from "./server.mjs";
import { createVibeServer } from "./vibe-server.mjs";

const web = new URL("../website/public/vibe/", import.meta.url);
const read = file => readFileSync(new URL(file, web), "utf8");
const forever = "public, max-age=31536000, immutable", brief = "public, max-age=300, stale-while-revalidate=86400";
const hashOf = text => createHash("sha256").update(text).digest("base64");

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return (path, headers = {}) => fetch("http://127.0.0.1:" + server.address().port + path, { headers });
}
function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), "vibe-delivery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return listen(t, createVibeServer(join(dir, "state.json"), {}));
}
const setupPage = t => listen(t, createVibe({ env: {}, document: { text: "", onRestore() {}, async ready() {}, async flush() {}, write() {} } }).server);

// Every address that a served page names, with the import map that nested modules follow.
function parts(html) {
  const map = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)[1]).imports;
  const named = [...html.matchAll(/\b(?:src|href)="(\/[^"]+\.(?:js|mjs|css|svg)(?:\?[^"]*)?)"/g)].map(match => match[1]);
  return { map, named };
}

test("a file is immutable only at the address of its own content", () => {
  const body = Buffer.from("export {};"), hash = contentHash(body);
  assert.match(hash, /^[0-9a-f]{16}$/);
  const answer = (version, seen, path = "/vibe/ui.mjs") => assetAnswer(path, body, version, seen);
  assert.deepEqual(answer(hash), { status: 200, headers: { "Cache-Control": forever, ETag: '"' + hash + '"' } });
  // An old or invented version must never pin the current content.
  for (const version of [null, "", "0".repeat(16)]) assert.equal(answer(version).headers["Cache-Control"], brief);
  for (const seen of [`"${hash}"`, `W/"${hash}"`, `"other", "${hash}"`, "*"]) assert.equal(answer(null, seen).status, 304, seen);
  for (const seen of [null, "", '"other"', hash]) assert.equal(answer(null, seen).status, 200, String(seen));
  assert.equal(answer(hash, null, "/vibe/coding.html").headers["Cache-Control"], "no-store");
  assert.notEqual(contentHash(Buffer.from("export { };")), hash);
});

test("the policy gains only the hash of the page's import map", () => {
  assert.equal(allowInline("default-src 'self'; script-src 'self' https://a.example; img-src *", "'sha256-x'"),
    "default-src 'self'; script-src 'self' https://a.example 'sha256-x'; img-src *");
  assert.equal(allowInline("default-src 'self'", "'sha256-x'"), "default-src 'self'; script-src 'self' 'sha256-x'");
  const { page, inline } = versionedPage('<a href="/vibe/x.js"></a><script type="module" src="/vibe/a.mjs"></script>', ["/vibe/a.mjs"],
    path => path === "/vibe/a.mjs" && Buffer.from("a"));
  assert.ok(page.includes('href="/vibe/x.js"'), "an unknown file keeps its address");
  assert.ok(page.indexOf("importmap") < page.indexOf('type="module"'));
  assert.equal(inline, "'sha256-" + hashOf(/importmap">(.*?)</.exec(page)[1]) + "'");
});

for (const [name, start, path, file] of [["workspace", workspace, "/vibe/coding.html", "/vibe/coding.js"], ["setup", setupPage, "/", "/vibe/ui.mjs"]]) {
  test("the " + name + " server sends versioned files for good and pages never", async t => {
    const get = await start(t);
    const page = await get(path);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store");
    const html = await page.text(), { map, named } = parts(html);
    assert.ok(html.indexOf("importmap") < html.search(/<link rel="modulepreload"|<script type="module"/), "the map comes before the first module");
    const csp = page.headers.get("content-security-policy");
    if (name === "setup") assert.ok(csp.includes("'sha256-" + hashOf(/importmap">(.*?)</.exec(html)[1]) + "'"));
    assert.ok(Object.keys(map).length > 5);
    const addresses = new Set([...Object.values(map), ...named]);
    await Promise.all([...addresses].map(async address => {
      const response = await get(address), body = Buffer.from(await response.arrayBuffer());
      assert.equal(response.status, 200, address);
      assert.ok(address.endsWith("?v=" + contentHash(body)), address);
      assert.equal(response.headers.get("cache-control"), forever, address);
    }));
    // A page names each module like the import map does, so no module loads twice.
    for (const address of named) assert.equal(map[address.split("?")[0]] ?? address, address);

    const plain = await get(file), etag = plain.headers.get("etag");
    assert.equal(plain.headers.get("cache-control"), brief);
    assert.match(etag, /^"[0-9a-f]{16}"$/);
    await plain.arrayBuffer();
    const same = await get(file, { "If-None-Match": etag });
    assert.deepEqual([same.status, await same.text(), same.headers.get("etag")], [304, "", etag]);
    assert.equal((await get(file, { "If-None-Match": '"0000000000000000"' })).status, 200);
    assert.equal((await get(file + "?v=0000000000000000")).headers.get("cache-control"), brief);
    for (const private_ of ["/api/capabilities", "/api/projects", "/api/auth/me"]) {
      const response = await get(private_);
      assert.equal(response.headers.get("cache-control"), "no-store", private_);
      await response.arrayBuffer();
    }
  });
}

test("the coding page preloads every module it starts with", () => {
  const html = read("coding.html");
  const preloaded = new Set([...html.matchAll(/<link rel="modulepreload" href="\/vibe\/([^"]+)">/g)].map(match => match[1]));
  const started = [...html.matchAll(/<script type="module" src="\/vibe\/([^"]+)">/g)].map(match => match[1]);
  const needed = new Set(), visit = file => {
    if (needed.has(file)) return;
    needed.add(file);
    for (const [, next] of read(file).matchAll(/^import .*from ["']\.\/([^"']+)["'];$/gm)) visit(next);
  };
  started.forEach(visit);
  assert.ok(needed.size > 8);
  const inHead = started.filter(file => html.indexOf(`src="/vibe/${file}"`) < html.indexOf("</head>"));
  for (const file of needed) assert.ok(preloaded.has(file) || inHead.includes(file), file);
  for (const file of preloaded) assert.doesNotThrow(() => read(file));
});

// A second copy of the module with a page around it. Node itself always reads both languages.
async function pageLanguage(t, saved) {
  const before = Object.fromEntries(["document", "location", "navigator", "localStorage"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, property] of Object.entries(before)) {
      if (property) Object.defineProperty(globalThis, name, property);
      else delete globalThis[name];
    }
  });
  const define = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  define("document", { documentElement: {}, querySelectorAll: () => [] });
  define("location", { search: "" });
  define("navigator", { language: saved, languages: [saved] });
  define("localStorage", { getItem: () => null, setItem() {} });
  return import("../website/public/vibe/i18n.mjs?page=" + saved);
}
for (const [own, other, text, translated] of [["en", "es", "Send", "Enviar"], ["es", "en", "Enviar", "Send"]]) {
  test("a page in " + own + " loads only its own language until it needs the other", async t => {
    const i18n = await pageLanguage(t, own);
    assert.deepEqual(i18n.loadedLanguages(), [own]);
    assert.equal(i18n.t("coding.send", own), text);
    assert.deepEqual(i18n.loadedLanguages(), [own], "using the own language loads nothing else");
    // Until the other language arrives, the loaded one answers instead of an error.
    assert.equal(i18n.t("coding.send", other), text);
    await i18n.loadLanguage(other);
    assert.equal(i18n.t("coding.send", other), translated);
    assert.deepEqual(i18n.loadedLanguages(), ["en", "es"]);
    assert.throws(() => i18n.t("no.such.key", own), /Missing translation/);
    assert.equal(i18n.translatedValue("no.such.key", own, "fallback"), "fallback");
  });
}

test("modules on one page share account reads, and failures are never kept", async t => {
  const { sharedRead, forgetReads } = await import("../website/public/vibe/shared-fetch.mjs");
  let reads = [], status = 200, time = 1000;
  t.mock.method(Date, "now", () => time);
  t.mock.method(globalThis, "fetch", async (path, options) => {
    reads.push(path);
    assert.equal(options.cache, "no-store");
    await tick();
    if (!status) throw new TypeError("offline");
    return Response.json({ count: reads.length }, { status });
  });
  forgetReads();
  const first = await Promise.all(["/api/auth/me", "/api/auth/me", "/api/app-switcher"].map(sharedRead));
  assert.deepEqual(reads, ["/api/auth/me", "/api/app-switcher"]);
  assert.equal(first[0], first[1]);
  assert.equal(first[0].ok, true);
  time += 4999;
  await sharedRead("/api/auth/me");
  assert.equal(reads.length, 2, "a recent answer is reused");
  time += 1;
  await sharedRead("/api/auth/me");
  assert.equal(reads.length, 3, "an older one is read again");
  // Someone else may have signed in.
  forgetReads();
  await sharedRead("/api/auth/me");
  assert.equal(reads.length, 4);

  forgetReads();
  status = 401;
  assert.deepEqual([(await sharedRead("/api/auth/me")).status, (await sharedRead("/api/auth/me")).ok], [401, false]);
  assert.equal(reads.length, 6);
  status = 0;
  await assert.rejects(sharedRead("/api/auth/me"));
  await assert.rejects(sharedRead("/api/auth/me"));
  assert.equal(reads.length, 8);
});

test("buttons answer within 50 ms and say so after a few seconds", async () => {
  const source = /export function action[\s\S]*?\n\}\n/.exec(read("ui.mjs"))[0].replace("export ", "");
  const timers = [], parts = { ".btn-spinner": { hidden: true }, ".btn-label": { textContent: "Save" } };
  const button = { busy: "true", classList: { add() {} }, matches: () => true, getAttribute: () => button.busy, querySelector: name => parts[name] };
  let finish, given;
  const context = { t: key => key, document: { documentElement: { lang: "en" } }, clearTimeout: index => { timers[index].stopped = true; },
    setTimeout: (run, delay) => timers.push({ run, delay }) - 1,
    ui: { runAction: (item, task, options) => { given = options; return new Promise(resolve => { finish = resolve; }); } } };
  runInNewContext(source, context);
  const running = context.action(button, () => {});
  assert.ok(timers[0].delay >= 40 && timers[0].delay <= 50);
  assert.ok(given.stillWorkingMs >= 4000 && given.stillWorkingMs <= 5000);
  timers[0].run();
  assert.deepEqual([parts[".btn-spinner"].hidden, parts[".btn-label"].textContent], [false, "ui.working"]);
  finish({ ok: true });
  assert.deepEqual(await running, { ok: true });
  assert.equal(timers[0].stopped, true);
  // A finished button keeps its result, and a caller's own label and delay win.
  parts[".btn-label"].textContent = "Done";
  button.busy = null;
  context.action(button, () => {}, { pendingLabel: "Saving", stillWorkingMs: 0 });
  timers[1].run();
  assert.deepEqual([parts[".btn-label"].textContent, given.stillWorkingMs], ["Done", 0]);
  button.busy = "true";
  timers[1].run();
  assert.equal(parts[".btn-label"].textContent, "Saving");
});
