import { serveSwitcher, switcherAssets } from "./app-switcher.mjs";
import { discoveryWithTrust, guarded, handleTrust, TrustError, trustFailure } from "./trust.mjs";
import { helpAssets, helpCapabilities, serveHelp, handleHelp } from "./help.mjs";
import { createServer } from "node:http";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { databaseSetup } from "./database.mjs";
import { checkStorage, fields, localConfig, providers } from "./storage.mjs";

export const API_VERSION = "2026-12-22";
export const capabilities = {
  api_version: API_VERSION,
  service: "vibe",
  capabilities: {
    ...helpCapabilities,
    shared_projects: true,
    bidirectional_context_sync: true,
    bot_chat_actions: true,
    storage_backends: providers,
  },
};

export function createVibeStore() {
  return { projects: [], config: localConfig() };
}

function success(data, status = 200) {
  return Response.json({ ok: true, api_version: API_VERSION, ...data }, { status });
}

function failure(status, code, message, extra) {
  return Response.json({ ok: false, api_version: API_VERSION, error: { code, message }, message, ...extra }, { status });
}

class InvalidRequest extends Error {}

function validate(condition, message) {
  if (!condition) throw new InvalidRequest(message);
}

function required(value, field) {
  validate(typeof value === "string" && value.trim(), "Invalid " + field);
  return value.trim();
}

function source(data, fallback = "vibe") {
  const { origin = fallback, bot_id = null, thread_id = null } = data;
  validate(["bots", "vibe"].includes(origin), "Invalid origin");
  return { origin, bot_id: bot_id === null ? null : required(bot_id, "bot_id"),
    thread_id: thread_id === null ? null : required(thread_id, "thread_id") };
}

function metadata(data) {
  const result = {};
  for (const key of ["name", "slug", "status"]) {
    if (key in data) result[key] = required(data[key], key);
  }
  if ("description" in data) {
    validate(typeof data.description === "string", "Invalid description");
    result.description = data.description;
  }
  return result;
}

function createProject(projects, data, now) {
  const name = required(data.name, "name");
  const parent_id = data.parent_id ?? null;
  validate(parent_id === null || projects.some(row => row.id === parent_id), "Unknown parent");
  const id = crypto.randomUUID();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || id;
  const project = {
    id, name, slug, description: "", status: "active", ...metadata(data), parent_id,
    ...source(data), linked_threads: [], context_entries: [], actions: [],
    created_at: now, updated_at: now,
  };
  if (project.thread_id) project.linked_threads.push(project.thread_id);
  projects.push(project);
  return project;
}

function append(project, data, now) {
  const id = required(data.id ?? data.event_id ?? crypto.randomUUID(), "id");
  const event_id = required(data.event_id ?? id, "event_id");
  const prior = project.context_entries.find(row =>
    [row.id, row.event_id].some(key => key === id || key === event_id));
  if (prior) return prior;
  const created_at = data.created_at ?? now;
  validate(typeof created_at === "string" && Number.isFinite(Date.parse(created_at)), "Invalid created_at");
  const entry = {
    id, event_id, ...source(data), author: required(data.author ?? data.origin ?? "vibe", "author"),
    kind: required(data.kind ?? "note", "kind"), summary: required(data.summary, "summary"),
    details: data.details ?? "", created_at,
  };
  if (entry.thread_id && !project.linked_threads.includes(entry.thread_id)) {
    project.linked_threads.push(entry.thread_id);
  }
  project.context_entries.push(entry);
  project.updated_at = now;
  return entry;
}

function queue(projects, project, data, now) {
  const type = data.type;
  validate(["create_subproject", "create_task", "create_artifact", "update_status"].includes(type),
    "Unsupported action");
  const payload = data.payload ?? data;
  validate(typeof payload === "object" && !Array.isArray(payload), "Invalid payload");
  const author = required(data.author ?? data.origin ?? "bots", "author");
  const title = type === "update_status" ? required(payload.status, "status")
    : required(payload.name ?? payload.title ?? data.summary, "title");
  const action = { id: crypto.randomUUID(), type, title, ...source(data, "bots"),
    details: payload.details ?? data.payload ?? "", created_at: now, status: "queued" };
  let subproject;
  if (type === "create_subproject") {
    subproject = createProject(projects, { ...source(action), name: title,
      description: payload.description ?? "", parent_id: project.id }, now);
    action.project_id = subproject.id;
    action.status = "completed";
  }
  if (type === "update_status") {
    project.status = title;
    action.status = "completed";
  }
  project.actions.push(action);
  const entry = append(project, { ...source(action), author, kind: type,
    summary: type.replaceAll("_", " ") + " · " + title, details: action }, now);
  return success({ project, action, entry, subproject }, 201);
}

function list(projects, params) {
  const query = params.get("q")?.trim().toLowerCase() ?? "";
  const parent = params.get("parent_id");
  return projects.filter(row => (parent === null || (row.parent_id ?? "") === parent) &&
    [row.name, row.slug, row.description, ...row.linked_threads, ...row.context_entries.map(e => e.summary)]
      .some(value => value.toLowerCase().includes(query)))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map(row => ({ ...row, recent_activity: row.context_entries.slice(-5).reverse(),
      context_summary: row.context_entries.at(-1)?.summary ?? "" }));
}

async function readBody(req) {
  if (req.method === "GET" || !req.body) return {};
  try {
    const data = await req.json();
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

export async function handleVibeRequest(req, store, options = {}) {
  const { pathname } = new URL(req.url);
  if (pathname.startsWith("/api/help/")) return handleHelp(req, options);
  if (pathname.startsWith("/api/trust/")) return handleTrust(req, options);
  if (req.method === "GET" && ["/api/capabilities", "/api/vibe/capabilities"].includes(pathname)) {
    return success(await discoveryWithTrust(capabilities, options));
  }
  const data = await readBody(req);
  function apply(body) {
    const persist = options.file && req.method !== "GET" && pathname !== "/api/storage/test";
    const draft = persist ? structuredClone(store) : store;
    const response = route(req, draft, body);
    if (persist && response.ok) {
      writeFileSync(options.file + ".tmp", JSON.stringify(draft), { mode: 0o600 });
      renameSync(options.file + ".tmp", options.file);
      Object.assign(store, draft);
    }
    return response;
  }
  if (!data || req.method === "GET" || !pathname.startsWith("/api/vibe/projects")) return apply(data);
  try {
    return await guarded(req, options, { action: "tasks.write", input: data,
      validate: body => route(req, structuredClone(store), body) }, apply);
  } catch (error) {
    if (!(error instanceof TrustError)) throw error;
    const { code, error: message } = await trustFailure(error, req.headers).json();
    return failure(error.status, code, message, { ...error.details, trust: true });
  }
}

function route(req, store, data) {
  if (!data) return failure(400, "invalid_json", "Expected a JSON object");
  const { pathname, searchParams } = new URL(req.url);
  const { method } = req;
  const { projects } = store;
  const config = pathname === "/api/storage/config";
  if (config && method === "GET") return success({ config: store.config, providers, fields,
    recommended: { database: databaseSetup.recommended } });
  const match = /^\/api\/vibe\/projects(?:\/([^/]+)(?:\/(context|actions))?)?$/.exec(pathname);
  const missing = () => failure(404, "not_found", "Route or project not found");
  const test = pathname === "/api/storage/test" && method === "POST";
  if (test || (config && method === "PUT")) {
    const candidate = test && !req.body ? store.config : data;
    const checks = checkStorage(candidate);
    if (checks.some(check => !check.ok)) {
      return failure(400, "invalid_storage", "Check storage fields", { checks });
    }
    if (!test) store.config = candidate;
    return success({ checks, config: candidate, providers });
  }
  if (!match) return missing();
  const [, id, part] = match;
  const now = new Date().toISOString();
  try {
    if (!id) {
      if (method === "GET") return success({ projects: list(projects, searchParams) });
      if (method === "POST") return success({ project: createProject(projects, data, now) }, 201);
      return missing();
    }
    const project = projects.find(row => row.id === id);
    if (!project) return missing();
    if (part === "context") {
      if (method === "GET") return success({ context_entries: project.context_entries });
      if (method === "POST") return success({ entry: append(project, data, now), project });
    }
    if (part === "actions" && method === "POST") return queue(projects, project, data, now);
    if (!part && method === "PATCH") {
      const changes = metadata(data);
      if ("context" in data) {
        const context = typeof data.context === "string" ? { summary: data.context } : data.context;
        validate(context && typeof context === "object", "Invalid context");
        append(project, { ...source(data), ...context }, now);
      }
      Object.assign(project, changes, { updated_at: now });
      return success({ project });
    }
    return missing();
  } catch (error) {
    if (!(error instanceof InvalidRequest)) throw error;
    return failure(400, "invalid_request", error.message);
  }
}

const assets = new Map([
  ["/vibe/", ["index.html", "text/html"]],
  ["/vibe/index.html", ["index.html", "text/html"]],
  ["/vibe/bridge.js", ["bridge.js", "text/javascript"]],
  ...Array.from([...helpAssets, ...switcherAssets], ([name, type]) => ["/vibe/" + name, [name, type]]),
  ["/vibe/bridge.css", ["bridge.css", "text/css"]],
]);

export function createVibeServer({ file, store = createVibeStore(), ...options } = {}) {
  if (file && existsSync(file)) store = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(store.projects) || checkStorage(store.config).some(check => !check.ok)) {
    throw new Error("Invalid workspace snapshot");
  }
  return createServer(async (req, res) => {
    let response;
    try {
      const url = new URL(req.url, "http://localhost");
      const asset = assets.get(url.pathname);
      if (asset && req.method === "GET") {
        const [name, type] = asset;
        res.setHeader("Content-Security-Policy", "img-src 'self' data:");
        res.setHeader("Content-Type", type + "; charset=utf-8");
        res.end(readFileSync(new URL("../website/public/vibe/" + name, import.meta.url)));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/app-switcher") return await serveSwitcher(req, res, options);
      if (url.pathname.startsWith("/api/help/")) return await serveHelp(req, res, url, options);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const request = new Request(url, { method: req.method, headers: req.headers, body });
      response = await handleVibeRequest(request, store, { ...options, file });
    } catch {
      response = failure(500, "workspace_error", "Could not access workspace");
    }
    res.setHeader("Cache-Control", "no-store");
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(await response.text());
  });
}
