import { httpServerHandler } from "cloudflare:node";
import { DurableObject } from "cloudflare:workers";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { accounts, createVibeServer, databaseCoding, queueInterval, sendQueued, serviceTokenValid } from "./vibe-bundle.mjs";
import { createVibe, candidates, switcherAssets } from "./account-bundle.mjs";
import { bindSql, loadFiles, seed, existsSync, readFileSync, writeFileSync } from "./fs-shim.mjs";
import { assets } from "./assets.mjs";
import { invoke } from "../blasto/blasto-runtime.mjs";
import { decide, denied, licensed, noStore } from "../blasto/policy.mjs";
import { ask } from "../blasto/facts.mjs";
import { assetAnswer } from "../ai/assets.mjs";
import { openDatabase, readRows } from "../ai/database.mjs";
import { passHeader, sessionPasses } from "../ai/session-pass.mjs";

const STATE = "/data/vibe-state.json";
const ACCOUNTS = "/data/vibe-accounts.json";
// Fixed internal origin for the account server's same-origin checks. Never shown to users.
const CANONICAL = "https://vibe.blastolabs.com";
const SWITCHER = "x-vibe-internal-apps";
const PUBLIC_ORIGIN = "x-blasto-public-origin";

// Each file is decoded once per isolate.
const decoded = new Map();
function assetBody(path) {
  if (!decoded.has(path)) decoded.set(path, Buffer.from(assets[path], "base64"));
  return decoded.get(path);
}

function seedAssets() {
  for (const path of Object.keys(assets)) seed("/blasto-assets" + path, assetBody(path));
}

const types = { js: "text/javascript", mjs: "text/javascript", css: "text/css", svg: "image/svg+xml", json: "application/json", woff2: "font/woff2" };
// Browser code, styles, copy and icons need no account, so they skip the Durable Object. Blasto lists them.
function publicAsset(request) {
  const { pathname, searchParams } = new URL(request.url);
  const file = ask("assetRoute", { method: request.method, path: pathname, icon: switcherPaths.has(pathname) });
  if (!file || !Object.hasOwn(assets, file)) return;
  const body = assetBody(file);
  const { status, headers } = assetAnswer(pathname, body, searchParams.get("v"), request.headers.get("if-none-match"));
  return new Response(status === 304 ? null : body, { status, headers: { ...headers,
    "Content-Type": types[file.split(".").pop()] + "; charset=utf-8", "Content-Security-Policy": invoke("csp", "account") } });
}

// With VIBE_DATABASE or BLASTO_DATABASE set, both servers save to D1 or MySQL and this object only orders the writes.
// Existing Durable Object data is copied in the first time and stays as it was.
let documents;
// Cloudflare may replace an idle object while this module stays loaded. Only the current one may use its storage.
let storage, context;
async function openDocuments(env) {
  const database = await openDatabase(env);
  if (!database) {
    return { coding: { document: sqlRows("coding"), details: sqlRows("coding-details"),
      files: { document: sqlDocument("attachments"), blobs: sqlBlobs } }, contextDocument: sqlDocument };
  }
  const stored = path => existsSync(path) ? readFileSync(path, "utf8") : undefined;
  return {
    accounts: await database.document("accounts", stored(ACCOUNTS)),
    workspace: await database.document("workspace", stored(STATE)),
    contextDocument: database.document,
    coding: await databaseCoding(database),
  };
}

// A Durable Object row holds at most 2 MB, so a document spans several.
function sqlDocument(name) {
  const { sql } = storage;
  sql.exec("CREATE TABLE IF NOT EXISTS vibe_coding_parts (name TEXT, part INTEGER, data TEXT, PRIMARY KEY (name, part))");
  const rows = sql.exec("SELECT data FROM vibe_coding_parts WHERE name = ? ORDER BY part", name).toArray();
  return {
    text: rows.map(row => row.data).join("") || undefined,
    onRestore() {}, async ready() {}, async flush() {},
    write(text) {
      const { sql } = storage;
      storage.transactionSync(() => {
        sql.exec("DELETE FROM vibe_coding_parts WHERE name = ?", name);
        for (const [part, data] of text.match(/[\s\S]{1,400000}/gu).entries()) {
          sql.exec("INSERT INTO vibe_coding_parts (name, part, data) VALUES (?, ?, ?)", name, part, data);
        }
      });
    },
  };
}

// The coding copy with one entry per account and session. It starts with what the document of the same name holds.
function sqlRows(name) {
  storage.sql.exec("CREATE TABLE IF NOT EXISTS vibe_coding_rows (name TEXT, id TEXT, part INTEGER, data TEXT, PRIMARY KEY (name, id, part))");
  return {
    read() {
      const rows = new Map();
      for (const { id, data } of storage.sql.exec("SELECT id, data FROM vibe_coding_rows WHERE name = ? ORDER BY id, part", name)) {
        rows.set(id, (rows.get(id) ?? "") + data);
      }
      const { text } = sqlDocument(name);
      return readRows(rows, text && createHash("sha256").update(text).digest("hex"), () => text);
    },
    onRestore() {}, async ready() {}, async flush() {},
    write(changes) {
      const { sql } = storage;
      storage.transactionSync(() => {
        for (const [id, text] of changes) {
          sql.exec("DELETE FROM vibe_coding_rows WHERE name = ? AND id = ?", name, id);
          for (const [part, data] of (text ?? "").match(/[\s\S]{1,400000}/gu)?.entries() ?? []) {
            sql.exec("INSERT INTO vibe_coding_rows (name, id, part, data) VALUES (?, ?, ?, ?)", name, id, part, data);
          }
        }
      });
    },
  };
}

// Uploaded files. They never pass the file shim, which keeps every file in memory.
const blobPart = 1000000;
const sqlBlobs = {
  async put(name, bytes) {
    const { sql } = storage;
    storage.transactionSync(() => {
      sql.exec("CREATE TABLE IF NOT EXISTS vibe_blob_parts (name TEXT, part INTEGER, data BLOB, PRIMARY KEY (name, part))");
      for (let part = 0; part * blobPart < bytes.length; part++) {
        sql.exec("INSERT INTO vibe_blob_parts (name, part, data) VALUES (?, ?, ?)", name, part,
          bytes.slice(part * blobPart, (part + 1) * blobPart));
      }
    });
  },
  async get(name) {
    const parts = [];
    for (const { data } of storage.sql.exec("SELECT data FROM vibe_blob_parts WHERE name = ? ORDER BY part", name)) parts.push(Buffer.from(data));
    return Buffer.concat(parts);
  },
};

const passes = sessionPasses();
let workspaceHandler, workspaceServer;
function workspace(env) {
  if (!workspaceHandler) {
    const { accounts: document, workspace, coding } = documents;
    // Coding, schedules and trust checks look up the signed-in account, read-only.
    const stored = () => document ? document.text :
      existsSync(ACCOUNTS) ? readFileSync(ACCOUNTS, "utf8") : undefined;
    workspaceServer = createVibeServer(STATE, {
      document: workspace,
      contextDocument: documents.contextDocument,
      waitUntil: promise => context.waitUntil(promise),
      workspaceCsp: invoke("csp", "workspace"),
      coding,
      // Same accounts as the sign-in server. VIBE_URL is for email links only, and fetch() below checks the origin.
      env: { ...env, VIBE_DB: ACCOUNTS, VIBE_URL: undefined },
      database: () => accounts({ text: stored() }, Date.now, true),
      publicOrigin: req => req.headers[PUBLIC_ORIGIN],
      passes,
    });
    workspaceServer.listen(3000);
    workspaceHandler = httpServerHandler(workspaceServer);
  }
  return workspaceHandler;
}

let accountHandler;
function accountsApp(env) {
  if (!accountHandler) {
    // Keeps the bindings, including the optional CORE service binding for Core sign-in.
    const appEnv = { ...env, VIBE_URL: CANONICAL, VIBE_DB: ACCOUNTS };
    const { server } = createVibe({ env: appEnv, document: documents.accounts,
      accountCsp: invoke("csp", env.TURNSTILE_SITE_KEY?.trim() ? "turnstile" : "account"),
      switcherApps: req => JSON.parse(req.headers[SWITCHER] || "[]"),
      publicOrigin: req => req.headers[PUBLIC_ORIGIN] });
    server.listen(3001);
    accountHandler = httpServerHandler(server);
  }
  return accountHandler;
}

const switcherPaths = new Set([
  ...Array.from(switcherAssets.keys(), name => "/vibe/" + name),
  ...Array.from(switcherAssets.keys()).filter(name => name.startsWith("repo-icons/")).map(name => "/" + name),
]);

// Earlier builds let anyone pick an identity, and the owner's projects were saved under the
// name "chris". Give those legacy projects to the signed-in owner account, once. A member or a service
// may have started the workspace server before the owner arrives, so it then loads the result.
let legacyAdopted = false;
async function adoptLegacyProjects(user) {
  const legacy = legacyAdopted ? "" : invoke("legacyOwner", user.role ?? "");
  if (!legacy) return;
  const document = documents.workspace;
  await document?.ready();
  if (renameLegacyOwner(document, legacy, user.email)) workspaceServer?.reload();
  // Tried again on the next request if the save fails.
  await document?.flush();
  legacyAdopted = true;
}

// Reads and saves without waiting in between, so no other request can save first.
function renameLegacyOwner(document, legacy, email) {
  const text = document ? document.text : existsSync(STATE) && readFileSync(STATE, "utf8");
  if (!text) return false;
  let state;
  try { state = JSON.parse(text); } catch { return false; }
  if (state.legacy_owner_adopted) return false;
  const rename = id => id === legacy ? email : id;
  for (const row of [...(state.projects || []), ...(state.workspaces || [])]) {
    row.owner_user_id = rename(row.owner_user_id);
    for (const share of row.shares || []) share.user_id = rename(share.user_id);
    for (const item of row.activity || []) if (item.author && typeof item.author === "object") item.author.id = rename(item.author.id);
  }
  state.legacy_owner_adopted = email;
  if (document) document.write(JSON.stringify(state));
  else writeFileSync(STATE, JSON.stringify(state));
  return true;
}

// The signed-in user, null, or the response to pass on while Blasto Core cannot confirm the session.
async function sessionUser(request, env) {
  const headers = new Headers();
  for (const name of invoke("sessionHeaders").split(",")) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const res = await accountsApp(env).fetch(new Request(CANONICAL + "/api/auth/me", { headers }));
  const action = decide("session", { sso: Boolean(env.CORE_SSO_URL), status: res.status });
  if (action === "unavailable") return res;
  if (action !== "read") return null;
  const data = await res.json().catch(() => null);
  return data && data.user ? data.user : null;
}

// The address for links in account emails: VIBE_URL, or the address this request came to.
function publicOrigin(request, env) {
  const configured = URL.parse(env.VIBE_URL || "");
  const url = new URL(request.url);
  const base = decide("base", { protocol: configured?.protocol ?? "", hostname: url.hostname });
  if (base === "configured") return configured.origin;
  if (base === "https") url.protocol = "https:";
  return url.origin;
}

function accountRequest(request, target, host) {
  const headers = new Headers(request.headers);
  // Always overwritten, so a visitor cannot choose where email links point.
  headers.set(PUBLIC_ORIGIN, target);
  const origin = headers.get("origin");
  if (origin && decide("accountOrigin", { origin: URL.parse(origin)?.host ?? "", host }) === "canonical") {
    headers.set("origin", CANONICAL);
  }
  return new Request(request, { headers });
}

// A service import names the account. Context peers have no identity headers.
function asUser(request, target, user, pass = "") {
  const url = new URL(request.url);
  const policy = JSON.parse(invoke("identity"));
  for (const key of policy.strip) url.searchParams.delete(key);
  const headers = new Headers(request.headers);
  if (user) headers.set(policy.user, user.email);
  else if (user === null) headers.delete(policy.user);
  headers.set(PUBLIC_ORIGIN, target);
  headers.set(passHeader, pass);
  headers.set(policy.workspace, policy.id);
  return new Request(url, { method: request.method, headers, body: request.body, redirect: policy.redirect });
}

// Shows a time in the browser's developer tools.
function timed(answer, name, started) {
  const response = new Response(answer.body, answer);
  response.headers.append("Server-Timing", name + ";dur=" + Math.round(performance.now() - started));
  return response;
}

export class VibeDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS vibe_files (path TEXT PRIMARY KEY, data BLOB)");
  }
  async open() {
    context = this.ctx;
    storage = this.ctx.storage;
    bindSql(storage.sql);
    loadFiles();
    seedAssets();
    if (documents) return;
    try { documents = await (this.opening ??= openDocuments(this.env)); }
    finally { this.opening = undefined; }
  }
  // Queued chat messages go out here while no page is open. An idle object would stop a plain timer.
  async alarm() {
    let waiting = true;
    try {
      await this.open();
      workspace(this.env);
      waiting = await sendQueued(workspaceServer, this.env);
    } catch (error) { console.error("Blasto Vibe queue:", error.message); }
    if (waiting) await this.ctx.storage.setAlarm(Date.now() + queueInterval);
  }
  async watchQueue() {
    if (workspaceServer.queued() && await this.ctx.storage.getAlarm() === null) {
      await this.ctx.storage.setAlarm(Date.now() + queueInterval);
    }
  }
  async fetch(request) {
    const started = performance.now();
    try {
      await this.open();
    } catch (error) {
      console.error("Blasto Vibe database:", error.message);
      return denied(request, "database");
    }
    const url = new URL(request.url);
    const target = publicOrigin(request, this.env);
    const sso = Boolean(this.env.CORE_SSO_URL);
    const { method, headers } = request;
    const path = url.pathname;
    const route = decide("route", {
      path, method, sso, asset: switcherPaths.has(path), view: url.searchParams.get("view") ?? "",
      moved: new URL(target).host !== url.host, serviceTokenValid: serviceTokenValid(headers.get("authorization"), this.env),
    });
    if (route === "canonical") {
      return new Response(null, { status: 302, headers: { Location: target + path + url.search, ...noStore() } });
    }
    if (route === "account") return accountsApp(this.env).fetch(accountRequest(request, target, url.host));
    if (route === "service") return workspace(this.env).fetch(asUser(request, target));

    const user = await sessionUser(request, this.env);
    if (user instanceof Response) return user;
    const origin = headers.get("origin");
    const action = decide("workspace", {
      signedIn: Boolean(user), method, path, query: url.search, sso, accept: headers.get("accept") ?? "",
      site: headers.get("sec-fetch-site") ?? "", host: url.host,
      origin: origin ? URL.parse(origin)?.host || "invalid origin" : "",
    });
    if (action.startsWith("/")) {
      return new Response(null, { status: 302, headers: { Location: action, ...noStore() } });
    }
    if (action === "peer") return workspace(this.env).fetch(asUser(request, target, null));
    if (action !== "workspace") return denied(request, action);
    try {
      await adoptLegacyProjects(user);
    } catch (error) {
      console.error("Blasto Vibe database:", error.message);
      return denied(request, "database");
    }
    // Shared discovery endpoints stay on the workspace server; everything else runs as the signed-in user.
    // The session was confirmed above, so the workspace server does not ask again for this request.
    const pass = passes.issue(user.email);
    try {
      const response = await workspace(this.env).fetch(asUser(request, target, user, pass.key));
      if (path.startsWith("/api/coding/")) await this.watchQueue().catch(error => console.error("Blasto Vibe queue:", error.message));
      // Only signed-in people get the time, so it tells nobody else how long a check took.
      return timed(response, "vibe", started);
    } finally { pass.end(); }
  }
}

export default {
  async fetch(request, env) {
    const { action, response, result } = await licensed(request, env, false);
    if (response) return response;
    const asset = publicAsset(request);
    if (asset) return asset;
    // Replace any client header before dispatch to the private account handler.
    const switching = action === "switcher";
    if (switching || request.headers.has(SWITCHER)) {
      const headers = new Headers(request.headers);
      headers.delete(SWITCHER);
      if (switching) {
        headers.set(SWITCHER, JSON.stringify(candidates(result, env, new URL(request.url).host)));
      }
      request = new Request(request, { headers });
    }
    const started = performance.now();
    const answer = await env.VIBE.getByName("default").fetch(request);
    // The same request seen from the data center near the browser. The difference shows how far away the installation is.
    return answer.headers.has("Server-Timing") ? timed(answer, "worker", started) : answer;
  },
};
