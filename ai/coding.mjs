// Vibe owns projects and coding for users. Blasto Core runs the jobs, so this module forwards an
// explicit list of Core routes and keeps Vibe's own copy of the records in a separate document.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { accounts, digest, sessionUser } from "./accounts.mjs";
import { readOnly } from "./core-sso.mjs";
import { denial, suspension } from "./check-in.mjs";
import { coreRequest, coreUrl, requestSurface, TrustError, trustFailure } from "./trust.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { codingJobs, codingView } from "../website/public/vibe/coding-jobs.mjs";

const api_version = "2026-12-23";
export const migrationVersion = 1;
const base = "/api/coding/";
const maxBody = 1024 * 1024;
const maxDetail = 1024 * 1024;
const maxDetails = 8 * 1024 * 1024;
const detailBatch = 40;
const retryDelay = 5 * 60000;

const id = "[a-zA-Z0-9][\\w.-]*";
const requirements = ["required_capabilities", "required_features", "required_toolchains", "needs_browser",
  "preferred_worker_id", "workspace_affinity", "min_disk_free_bytes"];
const taskOptions = ["title", "kind", "difficulty", "work_type", "repo", "provider", "model", "depends_on", "labels",
  "risk_tier", "usage", "org_id", "store_id", ...requirements];
const project = ["name", "repos", "primary_repo", "tasks_url", "max_active_tasks", "provider", "model"];
const schedule = ["name", "task", "trigger", "project"];
// Set only by the server or by Core.
const reserved = ["bot_id", "lease_token", "owner_user_id", "surface"];

// [method, path, query names, body fields, records to read again after a write]
const routes = [
  ["GET", "projects", ["project"]],
  ["POST", "projects", [], ["id", ...project], "projects"],
  ["PUT", `projects/${id}`, [], project, "projects"],
  ["GET", "state", ["project"]],
  ["POST", "control", ["project"], ["action"], "jobs"],
  ["POST", "tasks/submit", ["project"], ["spec", "spec_url", "prompt", "tasks", "id", "serial", ...taskOptions], "jobs"],
  ["GET", `jobs/${id}`, ["project"]],
  ["POST", `jobs/${id}/(?:pause|resume|stop|delete)`, ["project"], [], "jobs"],
  ["POST", `jobs/${id}/answer`, ["project"], ["answer"], "jobs"],
  ["POST", `jobs/${id}/append`, ["project"], ["text"], "jobs"],
  ["POST", "review", ["project"], ["action", "items", "value"], "jobs"],
  ["GET", "connections", ["project"]],
  ["GET", "github/repos", ["project", "account_id"]],
  ["GET", "github/pulls", ["project", "repo", "account_id"]],
  ["POST", "github/pulls/link", ["project"], ["task_id", "repo", "number", "account_id"], "jobs"],
  ["POST", "github/pulls/merge", ["project"], ["repo", "number", "sha", "account_id"], "jobs"],
  ["POST", "nodes/tokens", ["project"], ["role"]],
  ["POST", "nodes/model-server", ["project"], ["node_id", "backend", "endpoint_url", "max_concurrency", "labels", "models"]],
  ["POST", "nodes/container", ["project"], ["name", "labels", "max_concurrency", "providers"]],
  ["POST", `nodes/${id}/revoke`, ["project"], [], "jobs"],
  ["POST", `nodes/${id}/(?:pause|resume|delete)`, ["project"], [], "jobs"],
  ["DELETE", `nodes/${id}`, ["project"], []],
  ["POST", `workers/${id}/recover`, ["project"], [], "jobs"],
  ["GET", "browser/sessions", ["project", "status"]],
  ["GET", `browser/sessions/${id}/stream`, ["project"]],
  ["POST", `browser/sessions/${id}/control`, ["project"], ["controller", "actor"]],
  ["POST", `browser/sessions/${id}/action`, ["project"], ["action", "x", "y", "text", "key", "actor"]],
  ["GET", "workspaces", ["project", "project_id"]],
  ["DELETE", `workspaces/${id}`, ["project"], []],
  ["GET", "v1/schedules", []],
  ["POST", "v1/schedules", [], schedule, "schedules"],
  ["PATCH", `v1/schedules/${id}`, [], schedule, "schedules"],
  ["DELETE", `v1/schedules/${id}`, [], [], "schedules"],
  ["POST", `v1/schedules/${id}/(?:pause|resume|run)`, [], [], "schedules"],
  ["GET", `v1/schedules/${id}/runs`, []],
  ["GET", "trust/kill-switch", []],
  ["POST", "trust/kill-switch/(?:pause|resume)", [], ["scope", "reason"]],
].map(([method, path, query, fields, sync]) => ({ method, pattern: new RegExp(`^${path}$`), query, fields, sync }));

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);

class CodingError extends Error {
  constructor(status, code) {
    super(code);
    Object.assign(this, { status, code });
  }
}

export function fileDocument(file) {
  return {
    text: existsSync(file) ? readFileSync(file, "utf8") : undefined,
    onRestore() {}, async ready() {}, async flush() {},
    write(text) {
      writeFileSync(file + ".tmp", text, { mode: 0o600 });
      renameSync(file + ".tmp", file);
    },
  };
}

// Heartbeats move the lease without changing the job.
const canonical = value => JSON.stringify(value, (key, item) => key === "lease_expires_at" ? undefined :
  object(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item);

function split({ events, patch, report, tasks, ...summary }) {
  return { summary, detail: { events, patch, report, tasks } };
}
const settled = job => !["waiting", "running", "needs_human"].includes(job.status);

const paths = {
  projects: () => "projects",
  jobs: scope => "state?project=" + encodeURIComponent(scope),
  schedules: () => "v1/schedules",
};
// One complete Core listing as [id, record] pairs.
const listings = {
  projects: data => ({ prefix: "projects/", items: data.projects.map(row => [row.id, row]) }),
  jobs: (data, scope) => ({ prefix: "jobs/" + scope + "/", items: data.jobs.map(row => [row.task_id, split(row).summary]) }),
  schedules: data => ({ prefix: "schedules/", items: data.schedules.map(row => [row.id, row]) }),
};

export function createCoding({ env = process.env, database, send = fetch, now = Date.now, coding: { document, details } }) {
  const parse = text => ({ version: migrationVersion, accounts: {}, ...(text && JSON.parse(text)) });
  let state = parse(document.text);
  let saved = parse(details.text);
  let savedSize = details.text?.length ?? 0;
  document.onRestore(text => { state = parse(text); });
  details.onRestore(text => {
    saved = parse(text);
    savedSize = text?.length ?? 0;
  });

  const account = email => ({ records: {}, ledger: {}, runs: [], ...state.accounts[email] });
  const time = () => new Date(now()).toISOString();
  const report = error => console.error("Blasto Vibe coding copy:", error.message);
  const synced = new Map();

  // A slow read must not replace what a later read already stored.
  const seen = new Map();
  let clock = 0;
  function newest(email, key, order) {
    const name = email + "\n" + key;
    if ((seen.get(name) ?? 0) > order) return false;
    seen.set(name, order);
    return true;
  }

  // Applies everything in one atomic save. Records absent from Core are marked, never deleted.
  async function store(email, lists, run) {
    await document.ready();
    const previous = account(email);
    const records = { ...previous.records };
    const ledger = { ...previous.ledger };
    const counts = { imported: 0, updated: 0, skipped: 0, missing: 0 };
    let changed = false;
    for (const { prefix, items, order, partial } of lists) {
      const found = new Set();
      for (const [name, data] of items) {
        const key = prefix + name;
        found.add(key);
        if (!newest(email, key, order)) continue;
        const source_version = digest(canonical(data));
        const entry = ledger[key];
        // Unchanged in Core since the import, so any later edit in Vibe stays.
        if (entry?.source_version === source_version) {
          counts.skipped++;
          if (!entry.missing_since) continue;
          const { missing_since, ...present } = entry;
          ledger[key] = present;
        } else {
          counts[entry ? "updated" : "imported"]++;
          records[key] = data;
          ledger[key] = { source: "core", source_version, imported_at: time(),
            source_updated_at: data.updated_at ?? data.review?.updated_at ?? data.created_at ?? null };
        }
        changed = true;
      }
      if (partial) continue;
      for (const [key, entry] of Object.entries(ledger)) {
        if (!key.startsWith(prefix) || found.has(key) || entry.missing_since || !newest(email, key, order)) continue;
        ledger[key] = { ...entry, missing_since: time() };
        counts.missing++;
        changed = true;
      }
    }
    if (run) {
      Object.assign(run, counts, { finished_at: time() });
      previous.runs = [...previous.runs, run].slice(-20);
      if (!run.errors.length) previous.migration = { version: migrationVersion, completed_at: run.finished_at };
    }
    if (!changed && !run) return;
    const next = { ...state, accounts: { ...state.accounts, [email]: { ...previous, records, ledger } } };
    document.write(JSON.stringify(next));
    state = next;
    await document.flush();
  }

  async function storeDetails(email, entries) {
    await details.ready();
    const rows = { ...saved.accounts[email] };
    let size = savedSize;
    for (const [key, version, data] of entries) {
      const length = JSON.stringify(data).length;
      const fits = length <= maxDetail && size + length <= maxDetails;
      if (fits) size += length;
      rows[key] = fits ? { version, data } : { version, omitted: true };
    }
    const next = { ...saved, accounts: { ...saved.accounts, [email]: rows } };
    const text = JSON.stringify(next);
    details.write(text);
    saved = next;
    savedSize = text.length;
    await details.flush();
  }

  function credentials(user) {
    if (!coreUrl(env)) throw new CodingError(503, "core_not_connected");
    let token, bot;
    try {
      token = JSON.parse(env.VIBE_CORE_USER_TOKENS || "{}")[user.email];
      bot = JSON.parse(env.VIBE_CORE_BOTS || "{}")[user.email];
    } catch { throw new CodingError(503, "core_not_connected"); }
    if (typeof token !== "string" || !token.trim()) throw new CodingError(403, "core_token_missing");
    return { token, bot };
  }

  async function call(token, path, { method = "GET", body, surface } = {}) {
    const write = method !== "GET";
    const lost = () => new CodingError(502, write ? "unconfirmed" : "core_unavailable");
    const suspended = data => Object.assign(new CodingError(402, "LICENSE_SUSPENDED"), { license: suspension(data) });
    const response = await coreRequest({ env, send }, "/api/" + path,
      { token, body, origin: surface, method, timeout: write ? 30000 : 15000 })
      .catch(error => { throw error.status === 402 ? suspended(error) : lost(); });
    const data = await response.json().catch(() => null);
    if (data?.code === "LICENSE_SUSPENDED") throw suspended(data);
    if (response.ok) {
      if (data === null) throw lost();
      return data;
    }
    // A Core 401 is about the server's token, not the Vibe session.
    if (response.status === 401) throw new CodingError(403, "core_token_rejected");
    if (data?.api_version === "v1" && data.ok === false && data.code) throw new TrustError(response.status, data.code, data);
    const code = { 400: "invalid_request", 403: "forbidden", 404: "not_found", 409: "conflict", 429: "rate_limited" }[response.status];
    throw code ? new CodingError(response.status, code) : lost();
  }

  async function listing(token, kind, scope) {
    const order = ++clock;
    return { ...listings[kind](await call(token, paths[kind](scope)), scope), order };
  }

  const failure = (path, error) => ({ path, code: error.code ?? "unavailable" });

  async function migrateAccount(user) {
    const run = { version: migrationVersion, started_at: time(), errors: [] };
    const lists = [];
    const attempt = async (path, read, optional = []) => {
      try { lists.push(await read()); }
      catch (error) { if (!optional.includes(error.status)) run.errors.push(failure(path, error)); }
    };
    try {
      const { token } = credentials(user);
      await attempt("projects", () => listing(token, "projects"));
      for (const [name] of lists[0]?.items ?? []) {
        await attempt("state/" + name, () => listing(token, "jobs", name));
        // Only people who manage a project may list its shares.
        await attempt("shares/" + name, async () => {
          const order = ++clock;
          const { shares } = await call(token, "projects/" + encodeURIComponent(name) + "/shares");
          return { prefix: "shares/", items: [[name, { project: name, shares }]], order, partial: true };
        }, [403, 404]);
      }
      await attempt("projects/shared", async () => {
        const order = ++clock;
        const { projects } = await call(token, "projects/shared");
        return { prefix: "shared/", items: projects.map(row => [row.id, row]), order };
      }, [403, 404]);
      await attempt("schedules", () => listing(token, "schedules"), [403, 404]);
      await attempt("users", async () => {
        const order = ++clock;
        const { users } = await call(token, "users");
        return { prefix: "access/", items: users.map(row => [row.id ?? row.user_id, { projects: row.projects ?? {} }]), order };
      }, [403, 404]);
    } catch (error) { run.errors.push(failure("core", error)); }
    await store(user.email, lists, run);
    if (!run.errors.length) synced.set(user.email, now());
    void backfill(user);
    return run;
  }

  // Finished work keeps its activity, patch, report and plan in Vibe too.
  const filling = new Set();
  function pendingDetails(email) {
    const { records, ledger } = account(email);
    const rows = saved.accounts[email] ?? {};
    return Object.keys(ledger).filter(key => key.startsWith("jobs/") && !ledger[key].missing_since &&
      settled(records[key]) && rows[key]?.version !== ledger[key].source_version);
  }
  async function backfill(user) {
    if (filling.has(user.email)) return;
    filling.add(user.email);
    try {
      const { token } = credentials(user);
      for (let keys; (keys = pendingDetails(user.email)).length;) {
        const entries = [];
        for (const key of keys.slice(0, detailBatch)) {
          const [, scope, name] = key.split("/");
          const version = account(user.email).ledger[key].source_version;
          const job = await call(token, "jobs/" + name + "?project=" + scope).catch(error => {
            if (error.status !== 404) throw error;
            return {};
          });
          entries.push([key, version, split(job).detail]);
        }
        await storeDetails(user.email, entries);
      }
    } catch (error) { report(error); } finally { filling.delete(user.email); }
  }

  async function users() {
    const source = (typeof database === "function" ? await database() : database) ??
      accounts(env.VIBE_DB || ".vibe.json", now, true);
    const tokens = JSON.parse(env.VIBE_CORE_USER_TOKENS || "{}");
    return source.state.users.filter(user => user.verified && tokens[user.email]);
  }

  let migrating;
  let nextRun = 0;
  function migrate() {
    return migrating ??= (async () => {
      const total = { version: migrationVersion, accounts: 0, imported: 0, updated: 0, skipped: 0, missing: 0, errors: [] };
      nextRun = now() + retryDelay;
      for (const user of await users()) {
        const run = await migrateAccount(user);
        total.accounts++;
        for (const key of ["imported", "updated", "skipped", "missing"]) total[key] += run[key];
        total.errors.push(...run.errors.map(error => ({ account: user.email, ...error })));
      }
      if (!total.errors.length) nextRun = Infinity;
      return total;
    })().finally(() => { migrating = undefined; });
  }

  async function refresh(user, token, kind, scope) {
    await store(user.email, [await listing(token, kind, scope)]);
    synced.set(user.email, now());
    if (kind === "jobs") void backfill(user);
  }

  async function keep(user, path, scope, data, order) {
    const kind = { projects: "projects", state: "jobs", "v1/schedules": "schedules" }[path];
    if (kind) {
      await store(user.email, [{ ...listings[kind](data, scope), order }]);
      synced.set(user.email, now());
      if (kind === "jobs") void backfill(user);
    } else if (path.startsWith("jobs/") && data.task_id) {
      const { summary, detail } = split(data);
      const key = "jobs/" + scope + "/" + data.task_id;
      await store(user.email, [{ prefix: "jobs/" + scope + "/", items: [[data.task_id, summary]], order, partial: true }]);
      const version = account(user.email).ledger[key]?.source_version;
      if (settled(data) && saved.accounts[user.email]?.[key]?.version !== version) {
        await storeDetails(user.email, [[key, version, detail]]);
      }
    }
  }

  function migrationStatus(email) {
    const { migration, runs } = account(email);
    return { version: migrationVersion, completed_at: migration?.completed_at ?? null,
      last_run: runs.at(-1) ?? null, pending_details: pendingDetails(email).length };
  }

  // The saved copy never grants access. Core confirms it, unless Core cannot be reached.
  async function copy(user, token, query) {
    let online = true;
    try { await refresh(user, token, "projects"); }
    catch (error) {
      if (error.code !== "core_unavailable" && error.code !== "DATABASE_UNAVAILABLE") throw error;
      online = false;
    }
    const { records, ledger, runs } = account(user.email);
    const rows = prefix => Object.keys(records).filter(key => key.startsWith(prefix) && !ledger[key].missing_since)
      .map(key => records[key]);
    const projects = rows("projects/");
    const scope = query.get("project") ?? "default";
    const visible = projects.some(row => row.id === scope);
    const last = synced.get(user.email);
    const result = { online, synced_at: last ? new Date(last).toISOString() : runs.at(-1)?.finished_at ?? null };
    const name = query.get("job");
    if (name === null) return { ...result, projects, jobs: visible ? codingJobs(rows("jobs/" + scope + "/")) : [], schedules: rows("schedules/") };
    const key = "jobs/" + scope + "/" + name;
    if (!visible || !Object.hasOwn(records, key) || ledger[key].missing_since) throw new CodingError(404, "not_found");
    const detail = saved.accounts[user.email]?.[key];
    return { ...result, job: { ...records[key], ...detail?.data }, detail_saved: !!detail?.data };
  }

  function checkWrite(request) {
    const { headers } = request;
    const site = headers.get("sec-fetch-site");
    const origin = headers.get("origin");
    const hosts = [headers.get("host"), URL.parse(env.VIBE_URL || "")?.host].filter(Boolean);
    if ((site && !["same-origin", "none"].includes(site)) ||
        (origin && hosts.length && !hosts.includes(URL.parse(origin)?.host))) throw new CodingError(403, "cross_site");
    if (headers.get("content-type")?.split(";")[0].trim() !== "application/json") throw new CodingError(400, "invalid_request");
  }

  async function dispatch(request) {
    const url = new URL(request.url);
    const path = url.pathname.slice(base.length);
    const { method, headers } = request;
    const user = await sessionUser(headers, database, env, send);
    if (!user) throw new CodingError(401, "sign_in");
    if (!user.verified) throw new CodingError(403, "unverified");
    const viewer = readOnly(user, env);
    if (viewer && method !== "GET") throw new CodingError(403, "read_only");
    const ok = data => ({ ok: true, api_version, ...data });

    if (method === "GET" && path === "status") {
      let connection = { connected: true, can_write: true };
      try { connection.can_write = !credentials(user).bot && !viewer; }
      catch (error) { connection = { connected: false, can_write: false, code: error.code }; }
      return ok({ ...connection, owner: user.role === "owner", migration: migrationStatus(user.email) });
    }
    if (method === "POST" && path === "migrate") {
      checkWrite(request);
      if (user.role !== "owner") throw new CodingError(403, "owner_only");
      if (!coreUrl(env)) throw new CodingError(503, "core_not_connected");
      return ok(await migrate());
    }

    const { token, bot } = credentials(user);
    if (method === "GET" && path === "copy") return ok(await copy(user, token, url.searchParams));
    const route = routes.find(row => row.method === method && row.pattern.test(path));
    if (!route) throw new CodingError(404, "not_found");
    for (const key of url.searchParams.keys()) if (!route.query.includes(key)) throw new CodingError(400, "invalid_request");
    const scope = url.searchParams.get("project") ?? "default";
    if (!new RegExp(`^${id}$`).test(scope)) throw new CodingError(400, "invalid_request");
    let body;
    if (method !== "GET") {
      checkWrite(request);
      // Bots submit work through Core with their own leases.
      if (bot) throw new CodingError(403, "bot_account");
      body = await request.json().catch(() => null);
      const tasks = Array.isArray(body?.tasks) ? body.tasks : [];
      if (!object(body) || Object.keys(body).some(key => key !== "approval_id" && !route.fields.includes(key)) ||
          [...tasks, body.task].some(task => object(task) && reserved.some(key => Object.hasOwn(task, key))) ||
          (path.startsWith("trust/") && !["tenant", "user"].includes(body.scope))) throw new CodingError(400, "invalid_request");
    }
    if (now() >= nextRun) migrate().catch(report);
    const order = ++clock;
    const data = await call(token, path + url.search, { method, body, surface: requestSurface(headers, body) });
    // View tokens open a browser session without signing in, so they stay on the server.
    if (path.endsWith("/stream")) delete data.view_token;
    if (method === "GET") {
      await keep(user, path, scope, data, order).catch(report);
      if (path === "connections") return { accounts: githubAccounts(data, scope) };
      if (path === "state") return codingView(data);
    } else if (route.sync) refresh(user, token, route.sync, scope).catch(report);
    return data;
  }

  // The coding page needs the GitHub account names only.
  function githubAccounts(data, scope) {
    return (data.connections ?? [])
      .filter(row => row.provider === "github" && (!row.projects || row.projects.includes("*") || row.projects.includes(scope)))
      .map(row => ({ id: row.id, account_label: row.account_label, is_default: row.is_default === true }));
  }

  async function handle(request) {
    const accept = request.headers.get("accept-language");
    try {
      return Response.json(await dispatch(request), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof TrustError) return trustFailure(error, request.headers);
      const language = resolveLanguage({ acceptLanguage: accept });
      let { status = 500, code = "unavailable" } = error;
      let details;
      if (error.license) ({ status, body: details } = denial(error.license, accept));
      else if (code === "DATABASE_UNAVAILABLE") details = { error: t("database.unavailable", language) };
      else if (error.ssoError) details = { error: t("sso." + code, language) };
      else if (!(error instanceof CodingError)) {
        report(error);
        [status, code] = [500, "unavailable"];
      }
      return Response.json({ ok: false, api_version, code, ...(details ?? { error: t("coding.error." + code, language) }) },
        { status, headers: { "Cache-Control": "no-store" } });
    }
  }
  return { handle, migrate };
}

export async function serveCoding(req, res, url, coding) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= maxBody) chunks.push(chunk);
  }
  const headers = new Headers(req.headers);
  const response = size > maxBody
    ? Response.json({ ok: false, api_version, code: "too_large",
      error: t("coding.error.too_large", resolveLanguage({ acceptLanguage: headers.get("accept-language") })) }, { status: 413 })
    : await coding.handle(new Request(url, { method: req.method, headers, body: size && req.method !== "GET" ? Buffer.concat(chunks) : undefined }));
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.end(await response.text());
}
