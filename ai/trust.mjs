import { denial, suspension } from "./check-in.mjs";
import { coreSession, digest, sessionUser } from "./accounts.mjs";
import { personRequest, readOnly } from "./core-sso.mjs";
import { ask, catalog, holds, plain, verdict } from "../blasto/facts.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { t } from "../website/public/vibe/i18n.mjs";

const base = "/api/trust";
// blasto/trust.blasto owns the flags, codes, routes and decisions. Leases and tokens stay here.
const names = catalog("trustCatalog");
const pick = (data, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(data, k)).map(k => [k, data[k]]));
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
    this.code = typeof code === "string" ? plain("trustCode", code) : "unavailable";
    this.details = pick(details, names.details);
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
  const expected = env.VIBE_URL ? [new URL(env.VIBE_URL).origin] :
    ["https://", "http://"].map(protocol => protocol + headers.get("host"));
  if (!holds("sameOrigin", { site: headers.get("sec-fetch-site"), origin: headers.get("origin") || undefined, expected })) {
    throw new TrustError(403, "forbidden");
  }
}

export const coreUrl = env => env.CORE_URL || env.VIBE_CORE_URL;

// session is the ID of a person's Core session, in place of a token. It goes only to the Core of the sign-in.
export async function coreRequest({ env = process.env, send = fetch }, path,
  { token, session, person = session && personRequest(env, session), body, origin = surface, method = body ? "POST" : "GET", userId, timeout = 10000 } = {}) {
  try {
    const url = new URL((person ? person.base : coreUrl(env).replace(/\/+$/, "")) + path);
    if (!holds("serviceUrl", { protocol: url.protocol, hostname: url.hostname, local: true,
      credentials: !!(url.username || url.password) })) throw new TrustError();
    const headers = { "X-Blasto-Surface": origin, ...person?.headers };
    if (userId) headers["X-Blasto-User-Id"] = userId;
    if (token && !person) headers.Authorization = "Bearer " + token;
    if (body) headers["Content-Type"] = "application/json";
    const response = await (person?.send || send)(url, { method, headers, body: JSON.stringify(body),
      redirect: person ? "manual" : "error", signal: AbortSignal.timeout(timeout) });
    if (response.status === 402) {
      const data = await response.json().catch(() => null);
      throw Object.assign(new TrustError(402), { renewUrl: data?.renewUrl });
    }
    return response;
  } catch (error) { throw error instanceof TrustError ? error : new TrustError(); }
}

// With a session this asks the Core of the sign-in, which can be another one. Its public capabilities need no credential.
export async function discoverCore(options, session) {
  const env = options.env ?? process.env;
  if (!session && !coreUrl(env)) return {};
  // Only the address and binding of that Core, without its headers.
  const person = session && { ...personRequest(env, session), headers: undefined };
  const response = await coreRequest(options, "/api/capabilities", { person });
  if (response.status === 404) return {};
  const info = await response.json().catch(() => null);
  if (!response.ok || !object(info) || info.ok === false) throw new TrustError();
  const { trust_guardrails: block, schedules: scheduled, schedules_api_version: schedules_version } = info.capabilities ?? {};
  const { schedules, valid, flags } = verdict("trustDiscovery", { schedules: scheduled, schedules_version,
    block: block && pick(Object(block), ["api_version", "base", ...names.flags]) });
  if (!valid) throw new TrustError();
  if (!block) return { schedules };
  return { schedules, trust_guardrails: { api_version: "v1", base, ...Object.fromEntries(flags.map(key => [key, true])) } };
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

// offers lets someone without a personal token use their Core sign-in. It tells whether the Core that a request
// goes to has the feature.
async function client(headers, options, offers) {
  const env = options.env ?? process.env;
  // A trusted service has no session. The host passes the stored account it acts for.
  const user = options.account ?? await sessionUser(headers, options.database, env, options.send);
  if (!user) throw new TrustError(401, "unauthorized");
  if (!user.verified) throw new TrustError(403, "forbidden");
  let token, bot, userId;
  try {
    token = JSON.parse(env.VIBE_CORE_USER_TOKENS || "{}")[user.email];
    bot = JSON.parse(env.VIBE_CORE_BOTS || "{}")[user.email];
  } catch { throw new TrustError(); }
  const service = env.CORE_API_TOKEN || env.VIBE_CORE_TOKEN;
  let session = offers ? await coreSession(user, headers, options.database, env) : undefined;
  const choose = refused => ask("trustCredential", { bot, token: !!text(token), role: user.role, connected: !!coreUrl(env),
    service: !!text(service), session: !!session, refused });
  function use(credential) {
    if (credential !== "session") session = undefined;
    if (credential === "service") {
      token = service;
      userId = user.email;
    }
  }
  const credential = choose();
  if (credential === "forbidden") throw new TrustError(403, "forbidden");
  use(credential);

  async function call(path, body) {
    try { return await request(path, body); }
    catch (error) {
      // Core refused the person's own sign-in and changed nothing, so the credential from before may still answer.
      const next = session && choose(String(error.status));
      if (next !== "service") throw error;
      use(next);
      return request(path, body);
    }
  }
  async function request(path, body) {
    if (offers && !await offers(session)) throw new TrustError(404, "not_found");
    const origin = requestSurface(headers, body);
    const response = await coreRequest(options, base + "/" + path, { token, session, body, origin, userId });
    if (session && response.status === 401) throw new TrustError(401, "unauthorized");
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
async function management(req, options) {
  const url = new URL(req.url);
  let path = url.pathname.slice(base.length + 1);
  const { kind, flag, keys, reason } = verdict("trustRoute", { method: req.method, path });
  // Core keeps an approval with the person whose action asked for it. Coding acts as that person, so their answer must too.
  const asPerson = kind === "record" && flag === "approvals";
  const offers = async session => !!(await discoverCore(options, session)).trust_guardrails?.[flag];
  const offered = asPerson || await offers();
  const { call, user } = await client(req.headers, options, asPerson && offers);
  function enabled() {
    if (kind === "missing" || !offered) throw new TrustError(404, "not_found");
  }
  if (kind === "read") {
    enabled();
    const query = new URLSearchParams(pick(Object.fromEntries(url.searchParams), keys));
    return call(path + (query.size ? "?" + query : ""));
  }
  if (req.method !== "POST") throw new TrustError(404, "not_found");
  checkWrite(req.headers, options.env ?? process.env);
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json") throw new TrustError(400, "invalid_request");
  const body = await req.json().catch(() => null);
  if (!object(body)) throw new TrustError(400, "invalid_request");
  const surface = requestSurface(req.headers, body);
  if (kind === "dry") {
    enabled();
    return call(path, { ...pick(body, names.dry_run), surface });
  }
  if (readOnly(user, options.env ?? process.env)) throw new TrustError(403, "forbidden");
  const input = { surface };
  if (!holds("trustReason", { reason: body.reason })) throw new TrustError(400, "invalid_request");
  if (body.reason !== undefined) input.reason = body.reason.trim();
  enabled();
  if (kind === "stop") {
    if (!holds("stopScope", { scope: body.scope, scope_id: body.scope_id })) throw new TrustError(400, "invalid_request");
    input.scope = body.scope;
    if (body.scope !== "user") input.scope_id = body.scope_id;
  } else {
    const [group, encoded, verb] = path.split("/");
    path = group + "/" + encodeURIComponent(decodeURIComponent(encoded)) + "/" + verb;
  }
  if (reason && !input.reason) throw new TrustError(400, "invalid_request");
  return call(path, input);
}

export async function handleTrust(req, options = {}) {
  try {
    const data = await management(req, options);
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
  const { decision, audit_id, code } = result;
  const outcome = verdict("trustOutcome", { decision, audit_id, code, commit });
  if (outcome.status) throw new TrustError(outcome.status, outcome.code, outcome.code === "unavailable" ? {} : result);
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
  const context = { ...pick(action, names.lease),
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
  const signal = async (status, running) => {
    if (bot && features.circuit_breakers) {
      const signal = ask("trustSignal", { status, running });
      await call("breakers/signals", { bot_id: bot, service: "vibe", signal, source: surface }).catch(() => {});
    }
  };
  const url = new URL(req.url, "http://localhost");
  const { approval_id, task_id, store_id, org_id, risk_tier, ...body } = input;
  const bridge = url.pathname.startsWith("/api/vibe/");
  try {
    if (!holds("trustAttribution", { bot: bot ?? "", lease: Object.hasOwn(body, "lease_token"), bot_id: body.bot_id,
      origin: body.origin, author_bot: body.author?.bot_id, author_kind: body.author?.kind,
      context_bot: body.context?.bot_id, context_origin: body.context?.origin })) throw new TrustError(403, "forbidden");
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
        await signal(400);
        return result;
      }
    }
  } catch (error) {
    await signal(error.status);
    throw error;
  }
  const effective = bot && features.secret_redaction && req.method !== "GET"
    ? (await call("redact", { value: body })).value : body;
  if (!object(effective)) throw new TrustError();
  const payload = { method: req.method, path: url.pathname, body: effective };
  const usage = verdict("trustUsage", { method: req.method, local: !!validate, action, calls });
  const request = { action, payload, surface: requestSurface(headers, body), usage };
  if (bot) {
    request.bot_id = bot;
    request.task_id = text(task_id) ? task_id : digest(JSON.stringify(payload));
  }
  const risk = ask("trustRisk", { local: !!validate, bridge, section: decodeURIComponent(url.pathname.split("/")[4] || ""), risk_tier });
  if (risk) request.risk_tier = risk;
  if (text(store_id)) request.store_id = store_id;
  if (text(org_id)) request.org_id = org_id;
  return reserve(call, features, request, approval_id, async () => {
    let result;
    try {
      result = await execute(effective, user);
    } catch (error) {
      await signal(error.status, true);
      throw error;
    }
    if (result instanceof Response && !result.ok) await signal(result.status);
    if (bot && features.secret_redaction && !validate) return (await call("redact", { value: result })).value;
    return result;
  });
}
