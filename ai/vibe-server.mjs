import { projectAccess, projectLifecycle } from "../blasto/projects.mjs";
import { catalog, ask, holds, plain, verdict } from "../blasto/facts.mjs";
import { decide } from "../blasto/policy.mjs";
import { serveSwitcher, switcherAssets } from "./app-switcher.mjs";
import { codingStyles, oneStyleFile, pageStyles, sendAsset, versionedPage } from "./assets.mjs";
import { accounts, importCaller, serviceTokenValid, sessionUser } from "./accounts.mjs";
import { handleSchedules, repository } from "./schedules.mjs";
import { compressed } from "./compress.mjs";
import { protect } from "./licensing.mjs";

import { discoveryWithTrust, guarded, serveTrust, TrustError, trustFailure, workspaceUser } from "./trust.mjs";
import { signupCapabilities, signupService, handleWaitlist, waitlistPath } from "./signup.mjs";
import { helpAssets, helpCapabilities, serveHelp } from "./help.mjs";
import { acknowledgeStartup } from "./walkthrough.mjs";
import { createCoding, databaseCoding, localCoding, serveCoding } from "./coding.mjs";
import { ideaService } from "./idea-generator.mjs";
import { queueInterval } from "./chat.mjs";
import { checkIn } from "./check-in.mjs";
import { readOnly, ssoDiscovery, ssoEnabled, ssoError, ssoFailure } from "./core-sso.mjs";
import { openDatabase } from "./database.mjs";
import { contextCaller, readContextBody, handleSystemContext, SystemContextStore } from "./system-context.mjs";
import { t, translatedValue } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

// The Worker uses the same bundled copy.
export { accounts, databaseCoding, queueInterval, serviceTokenValid };
const api_version = "2026-12-22";
const files = new Map([
  ["/vibe/index.html", "text/html"],
  ["/vibe/coding.html", "text/html"],
  ["/vibe/coding.css", "text/css"],
  [codingStyles, "text/css"],
  ["/vibe/coding.js", "text/javascript"],
  ["/vibe/activity.mjs", "text/javascript"],
  ["/vibe/settings.html", "text/html"],
  ["/vibe/settings.css", "text/css"],
  ["/vibe/settings.js", "text/javascript"],
  ["/vibe/repo-picker.mjs", "text/javascript"],
  ["/vibe/repo-picker.css", "text/css"],
  ["/vibe/session-repos.mjs", "text/javascript"],
  ["/vibe/pulls.mjs", "text/javascript"],
  ["/vibe/model-picker.mjs", "text/javascript"],
  ["/vibe/rules.html", "text/html"],
  ["/vibe/rules.css", "text/css"],
  ["/vibe/rules.js", "text/javascript"],
  ["/vibe/rules-view.mjs", "text/javascript"],
  ["/vibe/idea-generator.html", "text/html"],
  ["/vibe/idea-generator.css", "text/css"],
  ["/vibe/idea-generator.js", "text/javascript"],
  ["/vibe/idea-preview.js", "text/javascript"],
  ["/vibe/interview.js", "text/javascript"],
  ["/vibe/worksheet.js", "text/javascript"],
  ...Array.from([...helpAssets, ...switcherAssets], ([name, type]) => ["/vibe/" + name, type]),
]);

const readPublic = path => path === codingStyles ? pageStyles(readPublic("/vibe/coding.html").toString(), readPublic)
  : readFileSync(new URL("../website/public" + path, import.meta.url));
const modules = [...files.keys()].filter(path => /\.(mjs|json)$/.test(path));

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

// blasto/workspaces.blasto owns the choices, routes, roles and author rules. A rule answers with its message.
function accept(op, evidence) {
  const problem = ask(op, evidence);
  check(!problem, problem);
}

function choice(value, list) {
  accept("choiceError", { list, value });
  return value;
}

function marking({ marked, tags, mark_label }) {
  accept("markError", { marked, tags: tags !== undefined, tags_list: Array.isArray(tags),
    tags_filled: Array.isArray(tags) && tags.every(tag => typeof tag === "string" && tag.trim()), label: mark_label });
  const fields = { marked };
  if (tags !== undefined) fields.tags = tags.map(string);
  if (!marked || mark_label !== undefined) fields.mark_label = marked ? mark_label.trim() || undefined : undefined;
  return fields;
}

function authorFor(author = {}, user) {
  object(author);
  accept("authorError", { kind: author.kind, id: author.id, bot_id: author.bot_id, name: author.name, user });
  const kind = author.kind ?? "human";
  if (kind === "human") return { kind, id: user, name: string(author.name ?? user) };
  const id = string(author.id ?? author.bot_id);
  return { kind, id, name: string(author.name ?? id), bot_id: string(author.bot_id ?? id) };
}

// The public address of a request: VIBE_URL, or the host it came to.
export function publicOrigin(req, env) {
  const configured = URL.parse(env.VIBE_URL || "");
  const host = req.headers.host || "127.0.0.1";
  const base = decide("base", { protocol: configured?.protocol ?? "", hostname: host.split(":")[0] });
  if (base === "configured") return configured.origin;
  return (base === "local" ? "http://" : "https://") + host;
}

function destination(method, url) {
  const [, , resource, id, section, item, mark, ...extra] = url.pathname.split("/").map(decodeURIComponent);
  return { resource, id, section, item, extra, ...verdict("workspaceRoute", { method, resource, id, section, item, action: mark,
    extra: extra.length > 0 }) };
}

// Lists and nested objects cross the bridge by shape only.
const outline = value => value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, Array.isArray(item) ? [] : item && typeof item === "object" ? {} : item])) : value;

// The project fields of a Blasto Pulse bundle. The plan shows as the starter brief, the rest is kept as handoff.
function imported({ api_version, project, markdown }, locale) {
  const { problem, source, keep } = verdict("projectImport", { api_version, markdown, project: outline(project),
    worksheets_objects: Array.isArray(project?.worksheets) &&
      project.worksheets.every(sheet => sheet && typeof sheet === "object" && !Array.isArray(sheet)) });
  if (problem) check(false, t(problem, locale));
  return { name: string(project.title), starter_brief: markdown, handoff: { source, api_version,
    imported_at: new Date().toISOString(), ...Object.fromEntries(keep.map(key => [key, project[key]])) } };
}

function route(state, { headers, method }, url, body) {
  const query = url.searchParams;
  const locale = resolveLanguage({ acceptLanguage: headers["accept-language"] });
  const { resource, id, section, item, extra, action, role: minimum, status } = destination(method, url);
  const nothing = () => check(false, status === 405 ? "Method not allowed" : "Not found", status);
  if (extra.length) nothing();
  if (action === "capabilities") {
    const memory = { system_context: true, context_global: true, memory_import: true };
    return { ...memory, capabilities: { idea_generator: true, ...memory, ...helpCapabilities, ...signupCapabilities,
      multi_tenant_workspaces: true, project_sharing: true, vibe_bot_activity: true } };
  }

  // On share requests user_id identifies the recipient, never the caller.
  const user_id = string(headers["x-blasto-user-id"] ?? query.get("user_id") ??
    body.actor_user_id ?? (section === "shares" ? undefined : body.user_id) ?? "default");
  const workspace_id = string(headers["x-blasto-workspace-id"] ?? query.get("workspace_id") ??
    body.workspace_id ?? "default");
  const owned = row => row.owner_user_id === user_id && row.workspace_id === workspace_id;

  if (action === "settings" || action === "saveSettings") {
    let workspace = state.workspaces.find(owned);
    if (action === "saveSettings") {
      if (!workspace) {
        workspace = { owner_user_id: user_id, workspace_id };
        state.workspaces.push(workspace);
      }
      const value = object(body[resource]);
      workspace[resource] = method === "PATCH" ? { ...workspace[resource], ...value } : value;
    }
    return { workspace_id, [resource]: workspace?.[resource] ?? {} };
  }
  if (resource !== "projects") nothing();

  function summary(project, role = projectAccess([project], user_id, workspace_id)[0].role) {
    const { shares, activity, ...fields } = project;
    return { ...fields, role };
  }
  if (action === "list") {
    const includeArchived = ["1", "true"].includes(query.get("include_archived") ?? "");
    const access = projectAccess(state.projects, user_id, workspace_id, includeArchived);
    return { user_id, workspace_id, starter_presets: catalog("starters"), starter_briefs: catalog("starterBriefs"),
      projects: state.projects.flatMap((project, index) => {
      const { role, listed } = access[index];
      // Lists leave out the imported details. Reading one project returns them.
      return role && listed && (id !== "shared" || !owned(project)) ? [{ ...summary(project, role), handoff: undefined }] : [];
    }) };
  }
  if (action === "create" || action === "import") {
    const fields = action === "import" ? imported(body, locale) :
      { ...verdict("starter", { starter_preset: body.starter_preset }), name: string(body.name) };
    const project = { ...fields, id: randomUUID(), owner_user_id: user_id,
      workspace_id, shares: [], activity: [], archived_at: null };
    if (action === "create" && body.repo) project.repo = repository(body.repo);
    state.projects.push(project);
    return { project: summary(project) };
  }

  const project = state.projects.find(p => p.id === id);
  const role = project && projectAccess([project], user_id, workspace_id)[0].role;
  check(role, "Project not found", 404);
  const { shares, activity } = project;
  const lifecycle = projectLifecycle({
    role, method, section, archived: Boolean(project.archived_at),
  });
  if (action === "archive" || action === "remove") {
    check(lifecycle.allow, "Insufficient project permissions", lifecycle.status);
  } else if (!lifecycle.allow && lifecycle.reason === "archived") {
    check(false, t("workspace.archivedBlocked", locale), lifecycle.status);
  }
  if (minimum) check(holds("roleAllows", { role, minimum }), "Insufficient project permissions", 403);
  switch (action) {
    case "archive":
      if (lifecycle.archive === "set") project.archived_at = new Date().toISOString();
      if (lifecycle.archive === "clear") project.archived_at = null;
      return { project: summary(project) };
    case "update":
      if (body.name !== undefined || body.repo === undefined) project.name = string(body.name);
      if (body.repo !== undefined) project.repo = repository(body.repo);
      return { project: summary(project) };
    case "remove":
      state.projects.splice(state.projects.indexOf(project), 1);
      return { ok: true, project_id: id };
    case "read": return { project: summary(project) };
    case "shares": return { project_id: id, owner_user_id: project.owner_user_id,
      workspace_id: project.workspace_id, shares };
    case "share": {
      const email = body.email === undefined ? undefined : string(body.email);
      const recipient = string(body.user_id ?? email);
      accept("recipientError", { recipient, owner: project.owner_user_id });
      const share = { user_id: recipient, email, role: choice(body.role, "roles") };
      if (body.display_name !== undefined) share.display_name = string(body.display_name);
      const existing = shares.find(s => s.user_id === recipient);
      if (existing) Object.assign(existing, share);
      else shares.push(share);
      return { share: existing ?? share, shares };
    }
    case "unshare": {
      const index = shares.findIndex(s => s.user_id === item);
      check(index !== -1, "Share not found", 404);
      shares.splice(index, 1);
      return { ok: true, project_id: id, user_id: item, shares };
    }
    case "activity": {
      const marked = query.get("marked");
      const kind = query.get("kind");
      const author = query.get("author_kind");
      if (marked !== null) choice(marked, "flags");
      if (kind !== null) choice(kind, "kinds");
      if (author !== null) choice(author, "authors");
      const entries = activity.filter(e => (!kind || kind === e.kind) && (!author || author === e.author.kind));
      return { project_id: id, marked_count: entries.filter(e => e.marked).length,
        activity: entries.filter(e => marked === null || e.marked === (marked === "true")) };
    }
    case "record": {
      const entry = { id: randomUUID(), project_id: id, workspace_id: project.workspace_id,
        kind: choice(body.kind ?? "update", "kinds"), author: authorFor(body.author, user_id),
        message: string(body.message), ...marking({ marked: false, tags: [], ...body }),
        created_at: new Date().toISOString() };
      if (body.target_ref !== undefined) entry.target_ref = string(body.target_ref);
      activity.unshift(entry);
      return { entry };
    }
    case "mark": {
      const entry = activity.find(e => e.id === item);
      check(entry, "Activity not found", 404);
      Object.assign(entry, marking(body));
      return { entry };
    }
    default: nothing();
  }
}

async function readBody(request, limit = 65536) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    check(size <= limit, "Request too large", 413);
    chunks.push(chunk);
  }
  return size ? object(JSON.parse(Buffer.concat(chunks).toString())) : {};
}

export function createVibeHandler(file, options = {}) {
  const { waitlist } = signupService(process.env, fetch);
  const { document, env = process.env } = options;
  const coding = options.coding && createCoding(options);
  const contextPath = env.VIBE_CONTEXT_FILE || file;
  const context = new SystemContextStore({ sso: true, openDocument: options.contextDocument,
    directory: !options.contextDocument && contextPath ? contextPath + ".d" : undefined,
    fetchImpl: options.send, serviceTokens: options.contextServiceTokens });
  const visitors = new Map();
  // Without a launcher that signs people in, and before anyone has an account, the host names the caller in a header.
  // Each caller gets a member's memory that is never saved, so nobody can set the addresses that memory syncs with.
  function visitor(headers) {
    const sub = headers.get("x-blasto-user-id") || "default";
    if (!visitors.has(sub)) visitors.set(sub, new SystemContextStore({ actor: { sub, role: "member" } }));
    return visitors.get(sub);
  }
  const resolveContext = contextCaller(context, { env, database: options.database, send: options.send,
    passes: options.passes, visitor: options.passes ? undefined : visitor, waitUntil: options.waitUntil });
  const ideas = ideaService();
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
  const reload = () => load(document ? document.text : file && existsSync(file) ? readFileSync(file, "utf8") : undefined);
  reload();
  document?.onRestore(load);
  void acknowledgeStartup({ env: options.env ?? process.env, send: options.send ?? fetch, service: true });

  const handler = async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    let area = "";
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
        const body = readPublic(url.pathname);
        if (files.get(url.pathname) !== "text/html") return sendAsset(request, response, url, body);
        const html = url.pathname === "/vibe/coding.html" ? oneStyleFile(body.toString()) : body.toString();
        return response.end(versionedPage(html, modules, path => files.has(path) && readPublic(path)).page);
      }
      check(url.pathname.startsWith("/api/"), "Not found", 404);
      const write = request.method !== "GET";
      area = plain("ideaArea", url.pathname);
      if (area && area !== "capabilities") {
        const expected = [publicOrigin(request, env), options.publicOrigin?.(request)].filter(Boolean);
        const { scoped, key, authorization } = await resolveContext(request, area, expected);
        const memory = area === "context/system";
        const body = !write ? {} : memory ? await readContextBody(request, url) : await readBody(request, catalog("contextPolicy").limit);
        const result = memory ? await handleSystemContext(scoped, request.method, url, body, { authorization })
          : await ideas(scoped, key, area, request.method, url, body,
            resolveLanguage({ acceptLanguage: request.headers["accept-language"] }));
        check(result, "Not found", 404);
        response.setHeader("Content-Type", "application/json");
        return response.end(JSON.stringify({ ok: true, api_version, ...result }));
      }
      if (write) check(request.headers["sec-fetch-site"] !== "cross-site", "Cross-site write denied", 403);
      if (request.method === "GET" && url.pathname === "/api/app-switcher") return await serveSwitcher(request, response, options);
      if (url.pathname.startsWith("/api/help/")) return await serveHelp(request, response, url, options);
      if (url.pathname.startsWith("/api/trust/")) return await serveTrust(request, response, url, options);
      if (coding && /^\/api\/(coding\/|attachments(\/|$))/.test(url.pathname)) return await serveCoding(request, response, url, coding);
      const parts = url.pathname.split("/");
      const projects = decodeURIComponent(parts[2]) === "projects";
      let account, service;
      // An import always needs a session or the service token, also where the host trusts identity headers.
      const plan = projects ? destination(request.method, url) : {};
      const importing = plan.action === "import";
      if (importing) {
        check(plan.status !== 405, "Method not allowed", 405);
        const caller = await importCaller(new Headers(request.headers), options.database, env, options.send);
        if (!caller.account) {
          const { status, key } = JSON.parse(plain("denial", caller.refusal));
          check(false, t(key, resolveLanguage({ acceptLanguage: request.headers["accept-language"] })), status);
        }
        ({ account, service } = caller);
      }
      // With Core sign-in the session decides who is asking, not the identity header.
      if (ssoEnabled(env) && url.pathname !== "/api/capabilities") {
        account ??= await sessionUser(new Headers(request.headers), options.database, env, options.send, options.passes);
        if (!account) throw ssoError("SIGN_IN_REQUIRED");
        if (write && readOnly(account, env)) throw ssoError("READ_ONLY");
        request.headers["x-blasto-user-id"] = account.email;
      }
      const body = write ? await readBody(request, importing ? catalog("importPolicy").limit : undefined) : {};
      const schedules = url.pathname === "/api/schedules" || (projects && parts[4] === "schedules");
      if (!account && (projects || schedules)) {
        account = await sessionUser(new Headers(request.headers), options.database, env, options.send, options.passes);
      }
      if (document) await document.ready();
      function apply(input, user, validate = false) {
        if (!user && projects && (importing || account?.verified)) user = account;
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
        const visible = () => {
          const access = projectAccess(state.projects, account.email, workspace);
          return state.projects.map(({ id, repo, archived_at }, index) => ({ id, repo, role: access[index].role, archived_at }))
            .filter((project, index) => project.role && access[index].listed);
        };
        result = await handleSchedules(request, url, body, options, account, visible);
        if (request.method === "POST" && url.pathname.endsWith("/schedules")) response.writeHead(201);
      } else if (write && projects) {
        result = await guarded(request, service ? { ...options, account } : options, {
          action: request.method === "DELETE" ? "data.delete" : "tasks.write", input: body,
          validate: (input, user) => apply(input, user, true),
        }, commit);
        if (importing) {
          const { id } = result.project;
          result = { ok: true, id, project_id: id, url: (options.publicOrigin ?? publicOrigin)(request, env) +
            catalog("importPolicy").page + encodeURIComponent(id), ...result };
          response.writeHead(plan.status);
        }
      } else {
        result = await commit(body, projects ? await workspaceUser(request, options) : undefined);
        if (url.pathname === "/api/capabilities") {
          if (coding) result.capabilities.coding = true;
          if (coding?.attachments) result.capabilities.attachments = true;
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
      if (area && area !== "capabilities" && (invalid || error.status)) {
        const code = error.code ?? (error.status === 404 ? "not_found" : "invalid_request");
        const memory = area === "context/system" || ["unauthorized", "forbidden"].includes(code) || !error.code;
        const message = memory ? translatedValue("memory." + code,
          resolveLanguage({ acceptLanguage: request.headers["accept-language"] }), error.message) : error.message;
        response.writeHead(error.status ?? 400, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ api_version, ok: false, code, error: { code, message } }));
      }
      response.writeHead(error.status ?? (invalid ? 400 : 500), { "Content-Type": "application/json" });
      response.end(JSON.stringify({ api_version, error: error.status ? error.message :
        invalid ? "Invalid request" : "Server error" }));
    }
  };
  // reload is for a host that changed the stored state itself.
  return Object.assign(handler, { reload, queued: coding?.queued, sendQueued: coding?.sendQueued });
}

export function createVibeServer(file, options) {
  const handler = createVibeHandler(file, options);
  const { reload, queued, sendQueued } = handler;
  return Object.assign(createServer(handler), { reload, queued, sendQueued });
}

const queueLicense = env => async () => (await checkIn({ env })).valid === true;
/** Sends queued chat messages under the same license check as every request. */
export const sendQueued = (server, env = process.env) => server.sendQueued(queueLicense(env));
/** Keeps sending them while nobody has the page open. */
export function keepSending(server, env = process.env) {
  setInterval(() => sendQueued(server, env).catch(error => console.error("Blasto Vibe queue:", error.message)), queueInterval).unref();
  return server;
}

if (process.argv[1]?.endsWith("vibe-server.mjs") && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.env.VIBE_STATE || "vibe-state.json";
  const database = await openDatabase();
  const server = createVibeServer(file, database ? {
    contextDocument: database.document,
    document: await database.document("workspace", existsSync(file) ? readFileSync(file, "utf8") : undefined),
    database: async () => accounts({ text: await database.read("accounts") }, Date.now, true),
    coding: await databaseCoding(database),
  } : {
    coding: localCoding(file),
  });
  compressed(protect(keepSending(server))).listen(
    Number(process.env.PORT || 3000), process.env.BLASTO_LOCAL_MODE === "true" ? "127.0.0.1" : process.env.VIBE_HOST || "127.0.0.1");
}
