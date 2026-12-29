// How the static files, pages and shared browser modules reach the browser: caching, versions, one language and shared reads.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { allowInline, assetAnswer, contentHash, versionedPage } from "./assets.mjs";
import { compressed, encodingFor } from "./compress.mjs";
import { createVibe } from "./server.mjs";
import { createVibeServer } from "./vibe-server.mjs";
import { limits, pageWeight, tooHeavy } from "../scripts/page-weight.mjs";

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

test("the page weight counts every file that opening Coding loads, in one language", async t => {
  const get = await workspace(t), html = await (await get("/vibe/")).text(), served = new Map();
  for (const path of [...html.matchAll(/"(\/vibe\/[^"?]+\.(?:js|mjs|css|json|svg))\?/g)].map(match => match[1]).concat(["outfit", "geist", "geist-mono"].map(name => `/vibe/fonts/${name}.woff2`))) {
    served.set(path, Buffer.from(await (await get(path)).arrayBuffer()));
  }
  for (const [lang, other] of [["en", "es"], ["es", "en"]]) {
    const { sizes, first, later } = pageWeight(html, path => served.get(path), lang);
    assert.ok(!sizes.has(`/vibe/locales/${other}.json`));
    // Named by the page, by its styles, by a module, and only when the page has started.
    for (const path of ["page", "/vibe/coding-page.css", "/vibe/fonts/geist-mono.woff2", "/vibe/coding.js", "/vibe/activity.mjs", "/vibe/help.mjs", `/vibe/locales/${lang}.json`]) {
      assert.ok(sizes.get(path) > 0, path);
    }
    assert.ok(Math.abs([...sizes.values()].reduce((sum, size) => sum + size) - first) < 0.001);
    assert.equal(later, sizes.get("page"));
  }
  assert.throws(() => pageWeight('<script src="/vibe/missing.js"></script>', path => served.get(path), "en"));
  assert.deepEqual(tooHeavy(limits), []);
  assert.deepEqual(tooHeavy({ ...limits, first: limits.first + 0.1 }), ["first"]);
  assert.deepEqual(tooHeavy({ first: 1, later: NaN }), ["later"]);
});

// The bytes as they travel. fetch would decompress them.
async function raw(t, server) {
  await new Promise(resolve => compressed(server).listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return (path, headers = {}, method = "GET") => new Promise((resolve, reject) => {
    request({ port: server.address().port, path, headers, method }, response => {
      const parts = [];
      response.on("data", part => parts.push(part)).on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(parts), parts }));
    }).on("error", reject).end();
  });
}
const open = { br: brotliDecompressSync, gzip: gunzipSync };

test("the browser's list of encodings picks the best one that it accepts", () => {
  for (const [header, expected] of [["gzip, deflate, br", "br"], ["gzip, deflate, br, zstd", "br"], ["gzip", "gzip"], ["GZIP;q=0.5", "gzip"],
    ["br;q=0, gzip", "gzip"], ["br; q=0, *", "gzip"], ["*", "br"], ["*;q=0", undefined], ["identity", undefined], ["deflate", undefined],
    ["", undefined], [undefined, undefined]]) assert.equal(encodingFor(header), expected, String(header));
});

test("the self-hosted servers send public files and pages compressed, and the browser can still check them", async t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-compressed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const get = await raw(t, createVibeServer(join(dir, "state.json"), {}));
  const plain = await get("/vibe/coding.js"), hash = contentHash(plain.body);
  assert.deepEqual([plain.headers["content-encoding"], plain.headers.vary, plain.headers.etag], [undefined, "Accept-Encoding", `W/"${hash}"`]);
  for (const encoding of ["br", "gzip"]) {
    const [first, again] = await Promise.all([1, 2].map(() => get("/vibe/coding.js?v=" + hash, { "Accept-Encoding": encoding })));
    assert.deepEqual([first.status, first.headers["content-encoding"], first.headers.vary, first.headers.etag, first.headers["cache-control"]],
      [200, encoding, "Accept-Encoding", `W/"${hash}"`, forever]);
    assert.equal(first.headers["content-length"], String(first.body.length));
    assert.ok(first.body.length < plain.body.length / 2.5, encoding);
    assert.deepEqual(open[encoding](first.body), plain.body);
    assert.deepEqual(again.body, first.body);
    const same = await get("/vibe/coding.js", { "Accept-Encoding": encoding, "If-None-Match": first.headers.etag });
    assert.deepEqual([same.status, same.body.length, same.headers["content-encoding"], same.headers.vary, same.headers.etag],
      [304, 0, undefined, "Accept-Encoding", `W/"${hash}"`]);
    const page = await get("/vibe/", { "Accept-Encoding": encoding });
    assert.deepEqual([page.headers["content-encoding"], page.headers.vary, page.headers["cache-control"]], [encoding, "Accept-Encoding", "no-store"]);
    assert.match(open[encoding](page.body).toString(), /<script type="importmap">/);
  }
  const font = await get("/vibe/fonts/geist.woff2", { "Accept-Encoding": "br" });
  assert.equal(font.headers["content-encoding"], undefined);
  assert.deepEqual(font.body, readFileSync(new URL("fonts/geist.woff2", web)));
});

test("a private answer is compressed only for Vibe's own page and apps, and a stream never", async t => {
  const text = JSON.stringify({ jobs: "Add the cart. ".repeat(200) });
  const get = await raw(t, createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.url === "/leave") {
      res.writeHead(302, { Location: "/vibe/", "Set-Cookie": ["a=1", "b=2"] });
      res.end();
      return assert.ok(res.headersSent);
    }
    if (req.url.endsWith("/stream")) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
      res.write("data: " + text + "\n\n");
      return setTimeout(() => res.end("data: 2\n\n"), 20);
    }
    // The Docker launcher passes the length of the workspace server's answer on.
    res.writeHead(req.url.endsWith("/missing") ? 404 : 200, { "Content-Type": "application/json", "Content-Length": text.length });
    res.end(Buffer.from(text));
    assert.ok(res.headersSent);
  }));
  const own = { "Accept-Encoding": "gzip, br", "Sec-Fetch-Site": "same-origin" };
  const app = { "Accept-Encoding": "gzip", Authorization: "Bearer abc" };
  for (const path of ["/api/coding/state?project=a", "/api/coding/bootstrap", "/api/coding/copy", "/api/coding/jobs/a1"]) {
    for (const [headers, encoding] of [[own, "br"], [app, "gzip"]]) {
      const answer = await get(path, headers);
      assert.deepEqual([answer.headers["content-encoding"], answer.headers.vary, answer.headers["cache-control"]], [encoding, "Accept-Encoding", "no-store"], path);
      assert.equal(answer.headers["content-length"], String(answer.body.length));
      assert.equal(open[encoding](answer.body).toString(), text);
    }
  }
  for (const [path, headers] of [
    ["/api/coding/state", { ...own, "Sec-Fetch-Site": "cross-site" }], ["/api/coding/state", { ...own, "Sec-Fetch-Site": "none" }],
    ["/api/coding/state", { "Accept-Encoding": "br" }], ["/api/coding/state", { "Accept-Encoding": "br", Cookie: "vibe=abc" }],
    ["/api/coding/connections", own], ["/api/auth/me", own], ["/api/settings", app], ["/api/coding/jobs/missing", own], ["/account.json", own]]) {
    const answer = await get(path, headers);
    assert.deepEqual([answer.headers["content-encoding"], answer.headers["content-length"], answer.body.toString()], [undefined, String(text.length), text], path);
  }
  const stream = await get("/api/coding/jobs/a1/stream", own);
  assert.deepEqual([stream.headers["content-encoding"], stream.parts.length, stream.body.toString()], [undefined, 2, "data: " + text + "\n\ndata: 2\n\n"]);
  const leave = await get("/leave", own);
  assert.deepEqual([leave.status, leave.headers.location, leave.headers["set-cookie"], leave.headers["content-encoding"]], [302, "/vibe/", ["a=1", "b=2"], undefined]);
});

test("the first paint of Coding waits for one stylesheet and the theme, and the outline needs no script", async t => {
  const get = await workspace(t), source = read("coding.html");
  for (const path of ["/", "/vibe/", "/vibe/coding.html"]) {
    const html = await (await get(path)).text(), head = html.slice(0, html.indexOf("</head>")), body = html.slice(html.indexOf("<body"));
    const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(match => match[1]);
    assert.equal(sheets.length, 1);
    assert.match(sheets[0], /^\/vibe\/coding-page\.css\?v=[0-9a-f]{16}$/);
    const styles = await get(sheets[0]);
    assert.deepEqual([styles.status, styles.headers.get("content-type"), styles.headers.get("cache-control")], [200, "text/css; charset=utf-8", forever]);
    const files = [...source.matchAll(/<link rel="stylesheet" href="\/vibe\/([^"]+)">/g)].map(match => match[1]);
    assert.ok(files.length > 5);
    assert.equal(await styles.text(), files.map(read).join("\n"), "the same styles in the same order");
    // Without defer or a module type a script stops the page. Only the theme may, or the wrong colors would show first.
    const blocking = [...html.matchAll(/<script(?![^>]*(?: defer|type="module"|type="importmap"))[^>]*>/g)].map(match => match[0]);
    assert.equal(blocking.length, 1);
    assert.match(blocking[0], /theme-head\.js/);
    assert.ok(head.indexOf(blocking[0]) < head.indexOf(sheets[0]));
    // Deferred scripts and modules run in the order of the page, and ui.mjs needs the shared one.
    assert.ok(html.search(/<script defer src="\/vibe\/blasto-ui\.js/) < html.indexOf('<script type="module"'));
    const [font] = /\/vibe\/fonts\/geist\.woff2\?v=\w+/.exec(head);
    assert.ok(head.includes(`<link rel="preload" href="${font}" as="font" type="font/woff2" crossorigin>`));
    assert.ok(read("ui.css").includes(`url("${font.replace("/vibe/", "")}")`), "the styles ask for the same address");
    // The bar, the list with its placeholder and the composer are there. Text waits for the person's language.
    const outline = body.slice(0, body.indexOf("<dialog"));
    for (const part of ['<header class="app-bar', 'id="rail"', 'class="skeleton"', 'id="spec"', 'id="send"']) assert.ok(outline.includes(part), part);
    assert.equal(outline.replace(/<[^>]*>/g, "").replace("☰", "").trim(), "Blasto Vibe");
  }
  // Other pages keep their own files.
  assert.ok((await (await get("/vibe/settings.html")).text()).match(/rel="stylesheet"/g).length > 5);
});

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

// One missing module stops the whole script of a page, so every list of files must name each one.
test("every page gets each script and style that it loads, from the server and in the image", async t => {
  const servers = { page: await workspace(t), setup: await setupPage(t) };
  const image = new Set(readFileSync(new URL("../.dockerignore", import.meta.url), "utf8").split("\n"));
  for (const page of readdirSync(web).filter(name => name.endsWith(".html"))) {
    const files = new Set(), visit = file => {
      if (files.has(file)) return;
      files.add(file);
      if (/\.m?js$/.test(file)) for (const [, next] of read(file).matchAll(/\b(?:from|import)\s*\(?\s*["']\.\/([^"']+)["']/g)) visit(next);
    };
    // The sign-in server owns the setup page and serves its two files at a shorter address.
    const get = page === "setup.html" ? servers.setup : servers.page;
    const html = read(page).replaceAll('"/settings.', '"/vibe/setup.');
    for (const [, file] of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="(?:\.\/|\/vibe\/)?([\w-]+\.(?:m?js|css))"/g)) visit(file);
    assert.ok(files.size > 5, page);
    await Promise.all([...files].map(async file => {
      const response = await get("/vibe/" + file.replace(/^setup\./, "../settings."));
      await response.arrayBuffer();
      assert.equal(response.status, 200, page + " loads " + file);
      assert.ok(image.has("!website/public/vibe/" + file), file + " is missing from .dockerignore");
    }));
  }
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
