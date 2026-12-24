import { projectLifecycle, projectListed } from "../blasto/projects.mjs";
import { serveSwitcher, switcherAssets } from "./app-switcher.mjs";
import { accounts, sessionUser } from "./accounts.mjs";
import { handleSchedules, repository } from "./schedules.mjs";
import { protect } from "./licensing.mjs";

import { discoveryWithTrust, guarded, serveTrust, TrustError, trustFailure, workspaceUser } from "./trust.mjs";
import { signupCapabilities, signupService, handleWaitlist, waitlistPath } from "./signup.mjs";
import { helpAssets, helpCapabilities, serveHelp } from "./help.mjs";
import { acknowledgeStartup } from "./walkthrough.mjs";
import { createCoding, fileDocument, serveCoding } from "./coding.mjs";
import { readOnly, ssoDiscovery, ssoEnabled, ssoError, ssoFailure } from "./core-sso.mjs";
import { openDatabase } from "./database.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

// The Worker uses the same bundled copy.
export { accounts };
const api_version = "2026-12-22";
const roles = ["viewer", "collaborator", "editor", "admin"];
const kinds = ["update", "milestone", "review", "alert", "decision"];
const files = new Map([
  ["/vibe/index.html", "text/html"],
  ["/vibe/workspace.css", "text/css"],
  ["/vibe/workspace.js", "text/javascript"],
  ["/vibe/coding.html", "text/html"],
  ["/vibe/coding.css", "text/css"],
  ["/vibe/coding.js", "text/javascript"],
  ["/vibe/activity.mjs", "text/javascript"],
  ["/vibe/settings.html", "text/html"],
  ["/vibe/settings.css", "text/css"],
  ["/vibe/settings.js", "text/javascript"],
  ["/vibe/schedules.mjs", "text/javascript"],
  ...Array.from([...helpAssets, ...switcherAssets], ([name, type]) => ["/vibe/" + name, type]),
]);

function check(condition, message = "Invalid request", status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

function string(value) {
  check(typeof value === "string" && value.trim(), "Expected non-empty text");
  return value.trim();
}

function object(value) {
  check(value && typeof value === "object" && !Array.isArray(value), "Expected an object");
  return value;
}

function choice(value, options) {
  check(options.includes(value), "Expected one of " + options.join(", "));
  return value;
}

function marking({ marked, tags, mark_label }) {
  check(typeof marked === "boolean", "Expected a boolean for marked");
  const fields = { marked };
  if (tags !== undefined) {
    check(Array.isArray(tags), "Expected a list of tags");
    fields.tags = tags.map(string);
  }
  if (mark_label !== undefined) check(typeof mark_label === "string", "Expected a mark label");
  if (!marked || mark_label !== undefined) fields.mark_label = marked ? mark_label.trim() || undefined : undefined;
  return fields;
}

function authorFor(author = {}, user) {
  object(author);
  const kind = choice(author.kind ?? "human", ["human", "bot"]);
  if (kind === "human") {
    check(author.id === undefined || author.id === user, "Author must match the active user");
    return { kind, id: user, name: string(author.name ?? user) };
  }
  const id = string(author.id ?? author.bot_id);
  return { kind, id, name: string(author.name ?? id), bot_id: string(author.bot_id ?? id) };
}

function projectRole(project, user, workspace) {
  if (project.owner_user_id === user && (!workspace || project.workspace_id === workspace)) return "admin";
  return project.shares.find(share => share.user_id === user)?.role;
}

function route(state, { headers, method }, url, body) {
  const query = url.searchParams;
  const locale = resolveLanguage({ acceptLanguage: headers["accept-language"] });
  const [, , resource, id, section, item, action, ...extra] = url.pathname.split("/").map(decodeURIComponent);
  const get = method === "GET";
  const post = method === "POST";
  const patch = method === "PATCH";
  const remove = method === "DELETE";
  check(!extra.length, "Not found", 404);
  if (get && resource === "capabilities" && !id) {
    return { capabilities: { ...helpCapabilities, ...signupCapabilities, multi_tenant_workspaces: true, project_sharing: true, vibe_bot_activity: true } };
  }

  // On share requests user_id identifies the recipient, never the caller.
  const user_id = string(headers["x-blasto-user-id"] ?? query.get("user_id") ??
    body.actor_user_id ?? (section === "shares" ? undefined : body.user_id) ?? "default");
  const workspace_id = string(headers["x-blasto-workspace-id"] ?? query.get("workspace_id") ??
    body.workspace_id ?? "default");
  const owned = row => row.owner_user_id === user_id && row.workspace_id === workspace_id;

  if (["context", "settings"].includes(resource) && !id) {
    let workspace = state.workspaces.find(owned);
    if (post || patch || method === "PUT") {
      if (!workspace) {
        workspace = { owner_user_id: user_id, workspace_id };
        state.workspaces.push(workspace);
      }
      const value = object(body[resource]);
      workspace[resource] = patch ? { ...workspace[resource], ...value } : value;
    } else check(get, "Method not allowed", 405);
    return { workspace_id, [resource]: workspace?.[resource] ?? {} };
  }

  check(resource === "projects", "Not found", 404);
  const roleFor = project => projectRole(project, user_id, workspace_id);
  function summary(project) {
    const { shares, activity, ...fields } = project;
    return { ...fields, role: roleFor(project) };
  }
  if (get && (!id || id === "shared") && !section) {
    const includeArchived = ["1", "true"].includes(query.get("include_archived") ?? "");
    const visible = state.projects.filter(p => roleFor(p) && (id !== "shared" || !owned(p)) &&
      projectListed(Boolean(p.archived_at), includeArchived));
    return { user_id, workspace_id, projects: visible.map(summary) };
  }
  if (post && !id && !section) {
    const project = { id: randomUUID(), name: string(body.name), owner_user_id: user_id,
      workspace_id, shares: [], activity: [], archived_at: null };
    if (body.repo) project.repo = repository(body.repo);
    state.projects.push(project);
    return { project: summary(project) };
  }

  const project = state.projects.find(p => p.id === id);
  const role = project && roleFor(project);
  check(role, "Project not found", 404);
  function requireRole(minimum) {
    check(roles.indexOf(role) >= roles.indexOf(minimum), "Insufficient project permissions", 403);
  }
  const { shares, activity } = project;
  const lifecycle = projectLifecycle({
    role, method, section, archived: Boolean(project.archived_at),
  });
  if (post && (section === "archive" || section === "unarchive") && item === undefined) {
    check(lifecycle.allow, "Insufficient project permissions", lifecycle.status);
    if (lifecycle.archive === "set") project.archived_at = new Date().toISOString();
    if (lifecycle.archive === "clear") project.archived_at = null;
    return { project: summary(project) };
  }
  if (!lifecycle.allow && lifecycle.reason === "archived") {
    check(false, t("workspace.archivedBlocked", locale), lifecycle.status);
  }
  if (!section && item === undefined) {
    if (patch) {
      requireRole("editor");
      if (body.name !== undefined || body.repo === undefined) project.name = string(body.name);
      if (body.repo !== undefined) project.repo = repository(body.repo);
    } else if (remove) {
      check(lifecycle.allow, "Insufficient project permissions", lifecycle.status);
      state.projects.splice(state.projects.indexOf(project), 1);
      return { ok: true, project_id: id };
    } else check(get, "Method not allowed", 405);
    return { project: summary(project) };
  }
  if (section === "shares" && action === undefined) {
    requireRole("admin");
    if (get && !item) return { project_id: id, owner_user_id: project.owner_user_id,
      workspace_id: project.workspace_id, shares };
    if (post && !item) {
      const email = body.email === undefined ? undefined : string(body.email);
      const recipient = string(body.user_id ?? email);
      check(![".", ".."].includes(recipient), "Invalid recipient");
      check(recipient !== project.owner_user_id, "The owner already has access");
      const share = { user_id: recipient, email, role: choice(body.role, roles) };
      if (body.display_name !== undefined) share.display_name = string(body.display_name);
      const existing = shares.find(s => s.user_id === recipient);
      if (existing) Object.assign(existing, share);
      else shares.push(share);
      return { share: existing ?? share, shares };
    }
    if (remove && item) {
      const index = shares.findIndex(s => s.user_id === item);
      check(index !== -1, "Share not found", 404);
      shares.splice(index, 1);
      return { ok: true, project_id: id, user_id: item, shares };
    }
  }
  if (section === "activity") {
    if (get && !item && action === undefined) {
      const marked = query.get("marked");
      const kind = query.get("kind");
      const author = query.get("author_kind");
      if (marked !== null) choice(marked, ["true", "false"]);
      if (kind !== null) choice(kind, kinds);
      if (author !== null) choice(author, ["human", "bot"]);
      const entries = activity.filter(e => (!kind || kind === e.kind) && (!author || author === e.author.kind));
      return { project_id: id, marked_count: entries.filter(e => e.marked).length,
        activity: entries.filter(e => marked === null || e.marked === (marked === "true")) };
    }
    requireRole("collaborator");
    if (post && !item && action === undefined) {
      const entry = { id: randomUUID(), project_id: id, workspace_id: project.workspace_id,
        kind: choice(body.kind ?? "update", kinds), author: authorFor(body.author, user_id),
        message: string(body.message), ...marking({ marked: false, tags: [], ...body }),
        created_at: new Date().toISOString() };
      if (body.target_ref !== undefined) entry.target_ref = string(body.target_ref);
      activity.unshift(entry);
      return { entry };
    }
    if (patch && item && action === "mark") {
      const entry = activity.find(e => e.id === item);
      check(entry, "Activity not found", 404);
      Object.assign(entry, marking(body));
      return { entry };
    }
  }
  check(false, "Not found", 404);
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    check(size <= 65536, "Request too large", 413);
    chunks.push(chunk);
  }
  return size ? object(JSON.parse(Buffer.concat(chunks).toString())) : {};
}

export function createVibeHandler(file, options = {}) {
  const { waitlist } = signupService(process.env, fetch);
  const { document, env = process.env } = options;
  const coding = options.coding && createCoding(options);
  let state;
  function load(text) {
    state = text === undefined ? {} : JSON.parse(text);
    state.projects ??= [];
    state.workspaces ??= [];
    for (const row of [...state.projects, ...state.workspaces]) {
      row.owner_user_id ??= "default";
      row.workspace_id ??= "default";
    }
    for (const project of state.projects) {
      project.shares ??= [];
      project.activity ??= [];
      if (typeof project.archived_at !== "string" || !project.archived_at) project.archived_at = null;
    }
    if (state.context || state.settings) {
      state.workspaces.push({ owner_user_id: "default", workspace_id: "default",
        context: state.context, settings: state.settings });
      delete state.context;
      delete state.settings;
    }
  }
  load(document ? document.text : file && existsSync(file) ? readFileSync(file, "utf8") : undefined);
  document?.onRestore(load);

  void acknowledgeStartup({ env: options.env ?? process.env, send: options.send ?? fetch, service: true });

  return async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try {
      if (waitlistPath(request.url)) return handleWaitlist(request, response, waitlist, { env: process.env });
      const url = new URL(request.url, "http://localhost");
      if (request.method === "GET" && url.pathname.startsWith("/repo-icons/")) {
        url.pathname = "/vibe" + url.pathname;
      }
      if (request.method === "GET" && ["/", "/vibe", "/vibe/"].includes(url.pathname)) {
        url.pathname = "/vibe/coding.html";
      }
      if (request.method === "GET" && files.has(url.pathname)) {
        response.setHeader("Content-Security-Policy", options.workspaceCsp ?? "img-src 'self' data:");
        response.setHeader("Content-Type", files.get(url.pathname) + "; charset=utf-8");
        return response.end(readFileSync(new URL("../website/public" + url.pathname, import.meta.url)));
      }
      check(url.pathname.startsWith("/api/"), "Not found", 404);
      const write = request.method !== "GET";
      if (write) check(request.headers["sec-fetch-site"] !== "cross-site", "Cross-site write denied", 403);
      if (request.method === "GET" && url.pathname === "/api/app-switcher") return await serveSwitcher(request, response, options);
      if (url.pathname.startsWith("/api/help/")) return await serveHelp(request, response, url, options);
      if (url.pathname.startsWith("/api/trust/")) return await serveTrust(request, response, url, options);
      if (coding && url.pathname.startsWith("/api/coding/")) return await serveCoding(request, response, url, coding);
      // With Core sign-in the session decides who is asking, not the identity header.
      let account;
      if (ssoEnabled(env) && url.pathname !== "/api/capabilities") {
        account = await sessionUser(new Headers(request.headers), options.database, env, options.send);
        if (!account) throw ssoError("SIGN_IN_REQUIRED");
        if (write && readOnly(account, env)) throw ssoError("READ_ONLY");
        request.headers["x-blasto-user-id"] = account.email;
      }
      const body = write ? await readBody(request) : {};
      const parts = url.pathname.split("/");
      const projects = decodeURIComponent(parts[2]) === "projects";
      const schedules = url.pathname === "/api/schedules" || (projects && parts[4] === "schedules");
      if (!account && (projects || schedules)) {
        account = await sessionUser(new Headers(request.headers), options.database, env, options.send);
      }
      if (document) await document.ready();
      function apply(input, user, validate = false) {
        if (!user && projects && account?.verified) user = account;
        const next = write ? structuredClone(state) : state;
        const caller = user ? { method: request.method, headers: { ...request.headers,
          "x-blasto-user-id": user.email } } : request;
        const result = route(next, caller, url, input);
        if (validate) return;
        if (write && document) document.write(JSON.stringify(next));
        else if (write && file) {
          writeFileSync(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
          renameSync(file + ".tmp", file);
        }
        state = next;
        return result;
      }
      async function commit(input, user) {
        const result = apply(input, user);
        if (write && document) await document.flush();
        return result;
      }
      let result;
      response.setHeader("Content-Type", "application/json");
      if (schedules) {
        const workspace = request.headers["x-blasto-workspace-id"] ?? url.searchParams.get("workspace_id");
        const visible = () => state.projects.map(p => ({
          id: p.id, repo: p.repo, role: projectRole(p, account.email, workspace), archived_at: p.archived_at,
        })).filter(p => p.role && projectListed(Boolean(p.archived_at)));
        result = await handleSchedules(request, url, body, options, account, visible);
        if (request.method === "POST" && url.pathname.endsWith("/schedules")) response.writeHead(201);
      } else if (write && projects) {
        result = await guarded(request, options, {
          action: request.method === "DELETE" ? "data.delete" : "tasks.write", input: body,
          validate: (input, user) => apply(input, user, true),
        }, commit);
      } else {
        result = await commit(body, projects ? await workspaceUser(request, options) : undefined);
        if (url.pathname === "/api/capabilities") {
          if (coding) result.capabilities.coding = true;
          if (ssoEnabled(env)) Object.assign(result, ssoDiscovery(env));
          result = await discoveryWithTrust(result, options);
        }
      }
      response.end(JSON.stringify({ api_version, ...result }));
    } catch (error) {
      if (error instanceof TrustError) {
        response.writeHead(error.status, { "Content-Type": "application/json" });
        return response.end(await trustFailure(error, request.headers).text());
      }
      if (error.code === "DATABASE_UNAVAILABLE") {
        const locale = resolveLanguage({ acceptLanguage: request.headers["accept-language"] });
        response.writeHead(error.status, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ api_version, error: t("database.unavailable", locale), code: error.code }));
      }
      if (error.ssoError) {
        response.writeHead(error.status, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ api_version, ...ssoFailure(error, request.headers) }));
      }
      const invalid = error instanceof SyntaxError || error instanceof URIError;
      response.writeHead(error.status ?? (invalid ? 400 : 500), { "Content-Type": "application/json" });
      response.end(JSON.stringify({ api_version, error: error.status ? error.message :
        invalid ? "Invalid request" : "Server error" }));
    }
  };
}

export function createVibeServer(file, options) {
  return createServer(createVibeHandler(file, options));
}

if (process.argv[1]?.endsWith("vibe-server.mjs") && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.env.VIBE_STATE || "vibe-state.json";
  const database = await openDatabase();
  const server = createVibeServer(file, database ? {
    document: await database.document("workspace", existsSync(file) ? readFileSync(file, "utf8") : undefined),
    database: async () => accounts({ text: await database.read("accounts") }, Date.now, true),
    coding: { document: await database.document("coding"), details: await database.document("coding-details") },
  } : {
    coding: { document: fileDocument(file.replace(/(\.json)?$/, "-coding.json")),
      details: fileDocument(file.replace(/(\.json)?$/, "-coding-details.json")) },
  });
  protect(server).listen(
    Number(process.env.PORT || 3000), process.env.BLASTO_LOCAL_MODE === "true" ? "127.0.0.1" : process.env.VIBE_HOST || "127.0.0.1");
}
