import { httpServerHandler } from "cloudflare:node";
import { DurableObject } from "cloudflare:workers";
import { Buffer } from "node:buffer";
import { accounts, createVibeServer } from "./vibe-bundle.mjs";
import { createVibe, candidates, switcherAssets } from "./account-bundle.mjs";
import { bindSql, loadFiles, seed, existsSync, readFileSync, writeFileSync } from "./fs-shim.mjs";
import { assets } from "./assets.mjs";
import { checkIn, denial } from "../ai/check-in.mjs";
import { openDatabase } from "../ai/database.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import settingsHtml from "../ai/settings.html";

const STATE = "/data/vibe-state.json";
const ACCOUNTS = "/data/vibe-accounts.json";
// Fixed internal origin for the account server's same-origin checks. Never shown to users.
const CANONICAL = "https://vibe.blastolabs.com";
const SWITCHER = "x-vibe-internal-apps";
const PUBLIC_ORIGIN = "x-blasto-public-origin";

function seedAssets() {
  for (const [path, b64] of Object.entries(assets)) seed("/blasto-assets" + path, Buffer.from(b64, "base64"));
  seed("/blasto-assets/ai/settings.html", Buffer.from(settingsHtml));
}

// With VIBE_DATABASE or BLASTO_DATABASE set, both servers save to D1 or MySQL and this object only orders the writes.
// Existing Durable Object data is copied in the first time and stays as it was.
let documents;
async function openDocuments(env, storage) {
  const database = await openDatabase(env);
  if (!database) return { coding: sqlDocument(storage, "coding"), details: sqlDocument(storage, "coding-details") };
  const stored = path => existsSync(path) ? readFileSync(path, "utf8") : undefined;
  return {
    accounts: await database.document("accounts", stored(ACCOUNTS)),
    workspace: await database.document("workspace", stored(STATE)),
    coding: await database.document("coding"),
    details: await database.document("coding-details"),
  };
}

// A Durable Object row holds at most 2 MB, so the coding copy spans several.
function sqlDocument(storage, name) {
  const { sql } = storage;
  sql.exec("CREATE TABLE IF NOT EXISTS vibe_coding_parts (name TEXT, part INTEGER, data TEXT, PRIMARY KEY (name, part))");
  const rows = sql.exec("SELECT data FROM vibe_coding_parts WHERE name = ? ORDER BY part", name).toArray();
  return {
    text: rows.map(row => row.data).join("") || undefined,
    onRestore() {}, async ready() {}, async flush() {},
    write(text) {
      storage.transactionSync(() => {
        sql.exec("DELETE FROM vibe_coding_parts WHERE name = ?", name);
        for (const [part, data] of text.match(/[\s\S]{1,400000}/gu).entries()) {
          sql.exec("INSERT INTO vibe_coding_parts (name, part, data) VALUES (?, ?, ?)", name, part, data);
        }
      });
    },
  };
}

let workspaceHandler;
function workspace(env) {
  if (!workspaceHandler) {
    const { accounts: document, workspace, coding, details } = documents;
    // Coding, schedules and trust checks look up the signed-in account, read-only.
    const stored = () => document ? document.text :
      existsSync(ACCOUNTS) ? readFileSync(ACCOUNTS, "utf8") : undefined;
    const server = createVibeServer(STATE, {
      document: workspace,
      coding: { document: coding, details },
      // Same accounts as the sign-in server. VIBE_URL is for email links only, and fetch() below checks the origin.
      env: { ...env, VIBE_DB: ACCOUNTS, VIBE_URL: undefined },
      database: () => accounts({ text: stored() }, Date.now, true),
    });
    server.listen(3000);
    workspaceHandler = httpServerHandler(server);
  }
  return workspaceHandler;
}

let accountHandler;
function accountsApp(env) {
  if (!accountHandler) {
    // Keeps the bindings, including the optional CORE service binding for Core sign-in.
    const appEnv = { ...env, VIBE_URL: CANONICAL, VIBE_DB: ACCOUNTS };
    const { server } = createVibe({ env: appEnv, document: documents.accounts,
      switcherApps: req => JSON.parse(req.headers[SWITCHER] || "[]"),
      publicOrigin: req => req.headers[PUBLIC_ORIGIN] });
    server.listen(3001);
    accountHandler = httpServerHandler(server);
  }
  return accountHandler;
}

const ACCOUNT_API = ["/api/capabilities", "/api/help/", "/api/trust","/api/auth/", "/api/setup/", "/api/email/", "/api/notifications/", "/api/invites", "/api/v1/waitlist"];
const ACCOUNT_PAGES = new Set(["/api/app-switcher", ...Array.from(switcherAssets.keys(), name => "/vibe/" + name),
  "/", "/settings.js", "/settings.css", "/vibe/setup.html", "/vibe/setup.js", "/vibe/setup.css",
  "/vibe/help.css", "/vibe/help.mjs", "/vibe/trust.css", "/vibe/trust.mjs", "/vibe/i18n.mjs", "/vibe/languages.mjs", "/vibe/datetime.mjs",
  "/vibe/auth-alert.mjs", "/vibe/locales/en.json", "/vibe/locales/es.json"]);

function isAccountPath(pathname) {
  return ACCOUNT_PAGES.has(pathname) || ACCOUNT_API.some(p => pathname === p || pathname.startsWith(p));
}


// Earlier builds let anyone pick an identity, and the owner's projects were saved under the
// name "chris". Give those legacy projects to the signed-in owner account, once.
const LEGACY_OWNERS = new Set(["chris"]);
function adoptLegacyProjects(user) {
  if (user.role !== "owner") return;
  const document = documents.workspace;
  const text = document ? document.text : existsSync(STATE) && readFileSync(STATE, "utf8");
  if (!text) return;
  let state;
  try { state = JSON.parse(text); } catch { return; }
  if (state.legacy_owner_adopted) return;
  const email = user.email;
  let changed = false;
  const rename = id => { if (LEGACY_OWNERS.has(id)) { changed = true; return email; } return id; };
  for (const row of [...(state.projects || []), ...(state.workspaces || [])]) {
    row.owner_user_id = rename(row.owner_user_id);
    for (const share of row.shares || []) share.user_id = rename(share.user_id);
    for (const item of row.activity || []) if (item.author && typeof item.author === "object") item.author.id = rename(item.author.id);
  }
  state.legacy_owner_adopted = email;
  if (document) document.write(JSON.stringify(state));
  else writeFileSync(STATE, JSON.stringify(state));
  void changed;
}

// The signed-in user, null, or the response to pass on while Blasto Core cannot confirm the session.
async function sessionUser(request, env) {
  const headers = new Headers();
  for (const name of ["cookie", "authorization", "accept-language"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const res = await accountsApp(env).fetch(new Request(CANONICAL + "/api/auth/me", { headers }));
  if (env.CORE_SSO_URL && res.status === 503) return res;
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return data && data.user ? data.user : null;
}

// The address for links in account emails: VIBE_URL, or the address this request came to.
function publicOrigin(request, env) {
  const configured = URL.parse(env.VIBE_URL || "");
  if (configured && /^https?:$/.test(configured.protocol)) return configured.origin;
  const url = new URL(request.url);
  // Links carry one-time tokens, so only local development may use HTTP.
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) url.protocol = "https:";
  return url.origin;
}

function accountRequest(request, env) {
  const headers = new Headers(request.headers);
  // Always overwritten, so a visitor cannot choose where email links point.
  headers.set(PUBLIC_ORIGIN, publicOrigin(request, env));
  const origin = headers.get("origin");
  if (origin && URL.parse(origin)?.host === new URL(request.url).host) headers.set("origin", CANONICAL);
  return new Request(request, { headers });
}

function asUser(request, user) {
  const url = new URL(request.url);
  url.searchParams.delete("user_id");
  url.searchParams.delete("workspace_id");
  const headers = new Headers(request.headers);
  headers.delete("x-blasto-workspace-id");
  headers.set("x-blasto-user-id", user.email);
  headers.set("x-blasto-workspace-id", "default");
  return new Request(url, { method: request.method, headers, body: request.body, redirect: "manual" });
}

export class VibeDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS vibe_files (path TEXT PRIMARY KEY, data BLOB)");
  }
  async fetch(request) {
    bindSql(this.ctx.storage.sql);
    loadFiles();
    seedAssets();
    if (!documents) {
      try {
        documents = await (this.opening ??= openDocuments(this.env, this.ctx.storage));
      } catch (error) {
        console.error("Blasto Vibe database:", error.message);
        const locale = resolveLanguage({ acceptLanguage: request.headers.get("accept-language") });
        return Response.json({ ok: false, error: t("database.unavailable", locale), code: "DATABASE_UNAVAILABLE" },
          { status: 503, headers: { "Cache-Control": "no-store" } });
      } finally {
        this.opening = undefined;
      }
    }
    const url = new URL(request.url);
    const p = url.pathname;
    // The workspace page asks for its own capabilities. Other clients keep the account server's answer.
    const workspaceInfo = p === "/api/capabilities" && url.searchParams.get("view") === "workspace";
    // Core sends people back to one registered address, and the state cookie must be waiting there.
    if (this.env.CORE_SSO_URL && request.method === "GET" && p === "/api/auth/sso/login") {
      const target = publicOrigin(request, this.env);
      if (new URL(target).host !== url.host) {
        return new Response(null, { status: 302, headers: { Location: target + p, "Cache-Control": "no-store" } });
      }
    }
    if (isAccountPath(p) && !workspaceInfo) return accountsApp(this.env).fetch(accountRequest(request, this.env));

    const user = await sessionUser(request, this.env);
    if (user instanceof Response) return user;
    if (!user) {
      const wantsHtml = request.method === "GET" && (request.headers.get("accept") || "").includes("text/html") && !p.startsWith("/api/");
      if (wantsHtml) return new Response(null, { status: 302, headers: {
        Location: this.env.CORE_SSO_URL ? "/api/auth/sso/login" : "/", "Cache-Control": "no-store" } });
      return Response.json({ ok: false, error: "Sign in required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      const site = request.headers.get("sec-fetch-site");
      const origin = request.headers.get("origin");
      if (site === "cross-site" || (origin && new URL(origin).host !== url.host)) {
        return Response.json({ ok: false, error: "Cross-site write denied" }, { status: 403 });
      }
    }
    if (!workspaceHandler) adoptLegacyProjects(user);
    // Shared discovery endpoints stay on the workspace server; everything else runs as the signed-in user.
    return workspace(this.env).fetch(asUser(request, user));
  }
}

export default {
  async fetch(request, env) {
    const result = await checkIn({ env });
    if (!result.valid) {
      const { body, status } = denial(result, request.headers.get("accept-language"));
      return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
    }
    // Replace any client header before dispatch to the private account handler.
    const switching = new URL(request.url).pathname === "/api/app-switcher";
    if (switching || request.headers.has(SWITCHER)) {
      const headers = new Headers(request.headers);
      headers.delete(SWITCHER);
      if (switching) {
        headers.set(SWITCHER, JSON.stringify(candidates(result, env)));
      }
      request = new Request(request, { headers });
    }
    return env.VIBE.getByName("default").fetch(request);
  },
};
