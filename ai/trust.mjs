import { denial, suspension } from "./check-in.mjs";
import { digest, sessionUser } from "./accounts.mjs";
import { readOnly } from "./core-sso.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { t } from "../website/public/vibe/i18n.mjs";

const base = "/api/trust";
const flags = ["risk_tiers", "approvals", "hard_caps", "audit", "undo", "scoped_leases",
  "secret_redaction", "kill_switch", "dry_run", "circuit_breakers"];
const codes = ["invalid_request", "unauthorized", "forbidden", "carplay_forbidden", "invalid_lease",
  "not_found", "approval_required", "approval_invalid", "paused", "breaker_open", "undo_unavailable", "cap_exceeded"];
const pick = (data, names) => Object.fromEntries(names.filter(k => Object.hasOwn(data, k)).map(k => [k, data[k]]));
const object = value => value && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string" && value.trim();
const surface = "vibe";
export const requestSurface = (headers, body) =>
  headers.get("x-blasto-surface") === "carplay" || body?.surface === "carplay" ? "carplay" : surface;
const noStore = { "Cache-Control": "no-store" };

export class TrustError extends Error {
  constructor(status = 502, code, details = {}) {
    super();
    this.status = status;
    this.code = codes.includes(code) ? code : "unavailable";
    this.details = pick(details, ["approval", "alerts", "headroom", "frozen", "metric", "mfa"]);
  }
}

export function trustFailure(error, headers) {
  const { status, code, details } = error instanceof TrustError ? error : new TrustError();
  const acceptLanguage = new Headers(headers).get("accept-language");
  if (status === 402) return Response.json(denial(suspension(error), acceptLanguage).body, { status, headers: noStore });
  const language = resolveLanguage({ acceptLanguage });
  return Response.json({ ok: false, api_version: "v1", code, error: t("trust." + code, language), ...details },
    { status, headers: noStore });
}

export function checkWrite(headers, env) {
  const origin = headers.get("origin");
  const site = headers.get("sec-fetch-site");
  const expected = env.VIBE_URL ? [new URL(env.VIBE_URL).origin] :
    ["https://", "http://"].map(protocol => protocol + headers.get("host"));
  if ((site && !["same-origin", "none"].includes(site)) || (origin && !expected.includes(origin))) {
    throw new TrustError(403, "forbidden");
  }
}

export const coreUrl = env => env.CORE_URL || env.VIBE_CORE_URL;

export async function coreRequest({ env = process.env, send = fetch }, path,
  { token, body, origin = surface, method = body ? "POST" : "GET", userId, timeout = 10000 } = {}) {
  try {
    const url = new URL(coreUrl(env).replace(/\/+$/, "") + path);
    if (url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new TrustError();
    const headers = { "X-Blasto-Surface": origin };
    if (userId) headers["X-Blasto-User-Id"] = userId;
    if (token) headers.Authorization = "Bearer " + token;
    if (body) headers["Content-Type"] = "application/json";
    const response = await send(url, { method, headers, body: JSON.stringify(body),
      redirect: "error", signal: AbortSignal.timeout(timeout) });
    if (response.status === 402) {
      const data = await response.json().catch(() => null);
      throw Object.assign(new TrustError(402), { renewUrl: data?.renewUrl });
    }
    return response;
  } catch (error) { throw error instanceof TrustError ? error : new TrustError(); }
}

export async function discoverCore(options) {
  if (!coreUrl(options.env ?? process.env)) return {};
  const response = await coreRequest(options, "/api/capabilities");
  if (response.status === 404) return {};
  const info = await response.json().catch(() => null);
  if (!response.ok || !object(info) || info.ok === false) throw new TrustError();
  const block = info.capabilities?.trust_guardrails;
  const schedules = info.capabilities?.schedules === true && info.capabilities.schedules_api_version === "v1";
  if (!block) return { schedules };
  if (block.api_version !== "v1" || block.base !== base) throw new TrustError();
  const result = { api_version: "v1", base };
  for (const key of flags) if (block[key] === true) result[key] = true;
  return { schedules, trust_guardrails: result };
}

export async function discoveryWithTrust(data, options = {}) {
  const { schedules, trust_guardrails } = await discoverCore(options).catch(() => ({}));
  if (data.capabilities?.multi_tenant_workspaces && schedules && (options.env ?? process.env).CORE_API_TOKEN) {
    data = { ...data, capabilities: { ...data.capabilities, schedules: true, schedules_api_version: "v1" } };
  }
  if (!trust_guardrails) return data;
  return Array.isArray(data.capabilities) ? { ...data, trust_guardrails } :
    { ...data, capabilities: { ...data.capabilities, trust_guardrails } };
}

async function client(headers, options) {
  const env = options.env ?? process.env;
  const user = await sessionUser(headers, options.database, env, options.send);
  if (!user) throw new TrustError(401, "unauthorized");
  if (!user.verified) throw new TrustError(403, "forbidden");
  let token, bot, userId;
  try {
    token = JSON.parse(env.VIBE_CORE_USER_TOKENS || "{}")[user.email];
    bot = JSON.parse(env.VIBE_CORE_BOTS || "{}")[user.email];
  } catch { throw new TrustError(); }
  if (bot !== undefined && !text(bot)) throw new TrustError(403, "forbidden");
  if (!text(token)) {
    const service = env.CORE_API_TOKEN || env.VIBE_CORE_TOKEN;
    if (!["owner", "admin"].includes(user.role) || !coreUrl(env) || !text(service)) {
      throw new TrustError(403, "forbidden");
    }
    token = service;
    userId = user.email;
  }

  async function call(path, body) {
    const origin = requestSurface(headers, body);
    const response = await coreRequest(options, base + "/" + path, { token, body, origin, userId });
    if (response.status === 200 && path.startsWith("audit/export?") &&
        response.headers.get("content-type")?.startsWith("text/csv")) {
      return new Response(response.body, { headers: { ...noStore, "Content-Type": "text/csv",
        "Content-Disposition": 'attachment; filename="audit.csv"' } });
    }
    const data = await response.json().catch(() => null);
    if (data?.api_version !== "v1") throw new TrustError();
    if (!response.ok && data.ok === false) throw new TrustError(response.status, data.code, data);
    if (response.status !== 200 || data.ok !== true) throw new TrustError();
    if (path !== "leases") delete data.lease_token;
    return data;
  }
  return { call, bot, user };
}

// No general Core proxy. Lease and commit endpoints are only reachable by the executor below.
const reads = {
  approvals: ["approvals", "status", "bot", "user", "risk_tier"],
  caps: ["hard_caps"], usage: ["hard_caps", "bot_id"], breakers: ["circuit_breakers"],
  "kill-switch": ["kill_switch"],
  audit: ["audit", "actor", "bot", "tenant", "action", "risk_tier", "surface", "from", "to", "q", "limit"],
};
reads["audit/export"] = [...reads.audit, "format"];

async function management(req, options, features) {
  const url = new URL(req.url);
  let path = url.pathname.slice(base.length + 1);
  const { call, user } = await client(req.headers, options);
  const enabled = key => {
    if (!features?.[key]) throw new TrustError(404, "not_found");
  };
  if (req.method === "GET" && Object.hasOwn(reads, path)) {
    const [flag, ...keys] = reads[path];
    enabled(flag);
    const query = new URLSearchParams(pick(Object.fromEntries(url.searchParams), keys));
    return call(path + (query.size ? "?" + query : ""));
  }
  if (req.method !== "POST") throw new TrustError(404, "not_found");
  checkWrite(req.headers, options.env ?? process.env);
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json") throw new TrustError(400, "invalid_request");
  const body = await req.json().catch(() => null);
  if (!object(body)) throw new TrustError(400, "invalid_request");
  const surface = requestSurface(req.headers, body);
  if (path === "dry-run") {
    enabled("dry_run");
    return call(path, { ...pick(body, ["action", "payload", "bot_id", "task_id", "store_id", "org_id",
      "usage", "risk_tier"]), surface });
  }
  if (readOnly(user, options.env ?? process.env)) throw new TrustError(403, "forbidden");
  const input = { surface };
  if (body.reason !== undefined) {
    if (typeof body.reason !== "string" || body.reason.length > 1000) throw new TrustError(400, "invalid_request");
    input.reason = body.reason.trim();
  }
  if (path === "kill-switch/pause" || path === "kill-switch/resume") {
    enabled("kill_switch");
    if (!["bot", "user", "store", "org"].includes(body.scope)) throw new TrustError(400, "invalid_request");
    input.scope = body.scope;
    if (body.scope !== "user") {
      if (!text(body.scope_id)) throw new TrustError(400, "invalid_request");
      input.scope_id = body.scope_id;
    }
  } else {
    const match = /^(approvals|breakers|audit)\/([^/]+)\/(approve|deny|reset|undo)$/.exec(path);
    if (!match) throw new TrustError(404, "not_found");
    const [, group, encoded, verb] = match;
    enabled({ "approvals/approve": "approvals", "approvals/deny": "approvals",
      "breakers/reset": "circuit_breakers", "audit/undo": "undo" }[group + "/" + verb]);
    path = group + "/" + encodeURIComponent(decodeURIComponent(encoded)) + "/" + verb;
  }
  if (/\/(reset|resume)$/.test(path) && !input.reason) throw new TrustError(400, "invalid_request");
  return call(path, input);
}

export async function handleTrust(req, options = {}) {
  try {
    const data = await management(req, options, (await discoverCore(options)).trust_guardrails);
    return data instanceof Response ? data : Response.json(data, { headers: noStore });
  } catch (error) { return trustFailure(error, req.headers); }
}

export async function serveTrust(req, res, url, options) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > 65536) {
      res.writeHead(413);
      return res.end();
    }
    chunks.push(Buffer.from(chunk));
  }
  const response = await handleTrust(new Request(url, { method: req.method, headers: req.headers,
    body: req.method === "POST" ? Buffer.concat(chunks) : undefined }), options);
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.end(await response.text());
}

function allowed(result, commit = false) {
  if (result.decision === "allow" && (!commit || text(result.audit_id))) return;
  const code = result.code || result.decision;
  if (!codes.includes(code)) throw new TrustError();
  throw new TrustError(code === "cap_exceeded" ? 429 : code === "forbidden" ? 403 : 409, code, result);
}

async function reserve(call, features, action, approval_id, execute) {
  if (!features.risk_tiers) throw new TrustError();
  if (!approval_id) allowed(await call("evaluate", action));
  const commit = { ...action };
  if (approval_id) commit.approval_id = approval_id;
  async function dispatch() {
    allowed(await call("actions/commit", commit), true);
    return execute();
  }
  if (!action.bot_id) return dispatch();
  if (!features.scoped_leases) throw new TrustError(403, "invalid_lease");
  const context = { ...pick(action, ["bot_id", "task_id", "store_id", "org_id", "surface"]),
    scopes: [action.action.replace(".", ":")] };
  const { lease, lease_token } = await call("leases", { ...context, ttl_seconds: 60 });
  if (!text(lease_token) || !text(lease?.id)) throw new TrustError(403, "invalid_lease");
  try {
    const verified = await call("leases/verify", { ...context, lease_token });
    if (verified.valid !== true) throw new TrustError(403, "invalid_lease");
    commit.lease_token = lease_token;
    return await dispatch();
  } finally {
    await call("leases/" + encodeURIComponent(lease.id) + "/revoke", { surface }).catch(() => {});
  }
}

export async function workspaceUser(req, options) {
  if ((await discoverCore(options)).trust_guardrails) return (await client(new Headers(req.headers), options)).user;
}

// Validate against a disposable snapshot before reserving. Apply synchronously to
// the latest state after authorization so concurrent saves and RBAC changes survive.
export async function guarded(req, options, { action, input, validate, calls = 1, discovery }, execute) {
  const features = (discovery ?? await discoverCore(options)).trust_guardrails;
  if (!features) return execute(input);
  const headers = new Headers(req.headers);
  checkWrite(headers, options.env ?? process.env);
  const { call, bot, user } = await client(headers, options);
  const signal = async signal => {
    if (bot && features.circuit_breakers) {
      await call("breakers/signals", { bot_id: bot, service: "vibe", signal, source: surface }).catch(() => {});
    }
  };
  const url = new URL(req.url, "http://localhost");
  const { approval_id, task_id, store_id, org_id, risk_tier, ...body } = input;
  const bridge = url.pathname.startsWith("/api/vibe/");
  try {
    if ((body.bot_id && body.bot_id !== bot) || (body.author?.bot_id && body.author.bot_id !== bot) ||
        (!bot && (body.origin === "bots" || body.author?.kind === "bot" || body.context?.bot_id ||
          body.context?.origin === "bots")) ||
        Object.hasOwn(body, "lease_token")) throw new TrustError(403, "forbidden");
    if (bridge) {
      const source = { origin: bot ? "bots" : "vibe", author: bot || user.email, bot_id: bot ?? null };
      Object.assign(body, source);
      if (object(body.context)) Object.assign(body.context, source);
    } else if (validate) {
      body.workspace_id = headers.get("x-blasto-workspace-id") ?? url.searchParams.get("workspace_id") ??
        body.workspace_id ?? "default";
      if (bot && decodeURIComponent(url.pathname).endsWith("/activity")) {
        body.author = { kind: "bot", id: user.email, bot_id: bot, name: bot };
      }
    }
    if (validate) {
      const result = validate(body, user);
      if (result instanceof Response && !result.ok) {
        await signal("invariant");
        return result;
      }
    }
  } catch (error) {
    await signal(error.status < 500 ? "invariant" : "error");
    throw error;
  }
  const effective = bot && features.secret_redaction && req.method !== "GET"
    ? (await call("redact", { value: body })).value : body;
  if (!object(effective)) throw new TrustError();
  const payload = { method: req.method, path: url.pathname, body: effective };
  const usage = { tool_calls: calls };
  if (req.method !== "GET" && !validate) usage.outbound_actions = action === "github.merge" ? 1 : calls;
  const request = { action, payload, surface: requestSurface(headers, body), usage };
  if (bot) {
    request.bot_id = bot;
    request.task_id = text(task_id) ? task_id : digest(JSON.stringify(payload));
  }
  if (validate && !bridge && decodeURIComponent(url.pathname.split("/")[4] || "") === "shares") {
    request.risk_tier = "high_risk";
  } else if (text(risk_tier)) request.risk_tier = risk_tier;
  if (text(store_id)) request.store_id = store_id;
  if (text(org_id)) request.org_id = org_id;
  return reserve(call, features, request, approval_id, async () => {
    let result;
    try {
      result = await execute(effective, user);
    } catch (error) {
      await signal(error.status < 500 && error.status !== 429 ? "invariant" : "error");
      throw error;
    }
    if (result instanceof Response && !result.ok) await signal(result.status < 500 ? "invariant" : "error");
    if (bot && features.secret_redaction && !validate) return (await call("redact", { value: result })).value;
    return result;
  });
}
