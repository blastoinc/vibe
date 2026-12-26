// Vibe owns projects and coding for users. Blasto Core runs the jobs, so this module forwards an
// explicit list of Core routes and keeps Vibe's own copy of the records in a separate document.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { accounts, digest, sessionUser } from "./accounts.mjs";
import { codingContext, attachContext } from "./system-context.mjs";
import { readOnly } from "./core-sso.mjs";
import { denial, suspension } from "./check-in.mjs";
import { coreRequest, coreUrl, jobRoute, requestSurface, safetyOutage, TrustError, trustFailure } from "./trust.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { codingJobs, codingView, includeArchived, jobLifecycle, openingJob, stampJobs } from "../blasto/coding-jobs.mjs";
import { ask, catalog, holds, plain, verdict } from "../blasto/facts.mjs";
import { createChat, forgetTurns } from "./chat.mjs";
import { createStart } from "./start-project.mjs";

const api_version = "2026-12-23";
export const migrationVersion = 1;
const base = "/api/coding/";
// blasto/coding.blasto owns the forwarded routes, access rules, limits and error codes.
const { body: maxBody, detail: maxDetail, details: maxDetails, batch: detailBatch, retry: retryDelay, runs: maxRuns, open,
  scan: scanLife, scans: maxScans, stream: live } = catalog("codingPolicy");
const reserved = catalog("reservedFields");

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);

class CodingError extends Error {
  constructor(code) {
    super(code);
    Object.assign(this, { status: Number(plain("codingStatus", code)), code });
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

// The names of the fields that differ. blasto/coding.blasto decides which of them count as activity.
const changedFields = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])]
  .filter(name => canonical(before[name]) !== canonical(after[name]));

function split({ events, patch, report, tasks, ...summary }) {
  return { summary, detail: { events, patch, report, tasks } };
}
const settled = job => !open.includes(job.status);
const pause = delay => new Promise(resolve => setTimeout(resolve, delay));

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

function dropSendMode(parsed) {
  let changed = false;
  const accounts = {};
  for (const [email, row] of Object.entries(parsed.accounts ?? {})) {
    if (row && typeof row === "object" && !Array.isArray(row) && Object.hasOwn(row, "chat_send_mode")) {
      const next = { ...row };
      delete next.chat_send_mode;
      accounts[email] = next;
      changed = true;
    } else accounts[email] = row;
  }
  return { state: changed ? { ...parsed, accounts } : parsed, changed };
}

function loadCoding(text) {
  return dropSendMode({ version: migrationVersion, accounts: {}, ...(text && JSON.parse(text)) });
}

export function createCoding({ env = process.env, database, send = fetch, now = Date.now, wait = pause, passes,
  coding: { document, details } }) {
  const parse = text => ({ version: migrationVersion, accounts: {}, ...(text && JSON.parse(text)) });
  const loaded = loadCoding(document.text);
  let state = loaded.state;
  let saved = parse(details.text);
  let savedSize = details.text?.length ?? 0;
  let dropPending = loaded.changed;
  async function persistDrop() {
    await document.ready();
    if (!dropPending) return;
    const next = dropSendMode(state);
    state = next.state;
    document.write(JSON.stringify(state));
    await document.flush();
    dropPending = false;
  }
  if (dropPending) {
    document.write(JSON.stringify(state));
    void document.flush().then(() => { dropPending = false; }).catch(error => {
      console.error("Blasto Vibe coding:", error.message);
    });
  }
  document.onRestore(text => {
    const next = loadCoding(text);
    state = next.state;
    dropPending = next.changed;
  });
  details.onRestore(text => {
    saved = parse(text);
    savedSize = text?.length ?? 0;
  });

  const account = email => {
    const previous = state.accounts[email] ?? {};
    return { records: {}, ledger: {}, runs: [], ...previous, archived: { ...previous.archived } };
  };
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
          const from = verdict("recordDates", { known: !!entry, saved: !!records[key], dated: !!entry?.updated_at,
            changed: changedFields(records[key] ?? {}, data) });
          const dates = { ...entry, now: time() };
          records[key] = data;
          ledger[key] = { source: "core", source_version, imported_at: dates.now,
            created_at: dates[from.created_at], updated_at: dates[from.updated_at],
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
      previous.runs = [...previous.runs, run].slice(-maxRuns);
      if (!run.errors.length) previous.migration = { version: migrationVersion, completed_at: run.finished_at };
    }
    if (!changed && !run) return;
    const next = { ...state, accounts: { ...state.accounts, [email]: { ...previous, records, ledger, archived: previous.archived ?? {} } } };
    document.write(JSON.stringify(next));
    state = next;
    await document.flush();
  }

  async function saveAccount(email, patch) {
    await document.ready();
    const previous = account(email);
    const update = typeof patch === "function" ? patch(previous) : patch;
    const next = { ...state, accounts: { ...state.accounts, [email]: { ...previous, ...update } } };
    document.write(JSON.stringify(next));
    state = next;
    await document.flush();
  }

  // Core does not date its jobs. The ledger knows when Vibe first saw a job and when it last changed.
  function dated(email, scope, jobs) {
    const { ledger } = account(email);
    return jobs.map(job => {
      const entry = ledger["jobs/" + scope + "/" + job.task_id];
      return { ...job, created_at: job.created_at ?? entry?.created_at ?? null,
        updated_at: job.updated_at ?? entry?.updated_at ?? entry?.imported_at ?? null };
    });
  }

  const archiveKey = (scope, id) => scope + "/" + id;
  const archivedAt = (email, scope, id) => {
    const value = account(email).archived?.[archiveKey(scope, id)];
    return typeof value === "string" && value ? value : null;
  };

  async function forgetJob(email, scope, id) {
    const key = "jobs/" + scope + "/" + id;
    await saveAccount(email, previous => {
      const records = { ...previous.records };
      const ledger = { ...previous.ledger };
      const archived = { ...previous.archived };
      delete records[key];
      delete ledger[key];
      delete archived[archiveKey(scope, id)];
      const { [archiveKey(scope, id)]: unsent, ...queue } = previous.queue ?? {};
      return { records, ledger, archived, queue };
    });
    await saveDetails(email, rows => {
      const saved = Object.hasOwn(rows, key);
      delete rows[key];
      return forgetTurns(rows, scope, id) || saved;
    });
  }

  function savedJob(email, scope, id) {
    const key = "jobs/" + scope + "/" + id;
    const { records, ledger } = account(email);
    return Object.hasOwn(records, key) && !ledger[key]?.missing_since ? records[key] : undefined;
  }

  // An unknown job is looked up in the listing first.
  async function knownRoute(user, token, scope, id) {
    if (!savedJob(user.email, scope, id)) await refresh(user, token, "jobs", scope).catch(() => {});
    return jobRoute(savedJob(user.email, scope, id));
  }

  async function findJob(user, token, scope, id) {
    const route = await knownRoute(user, token, scope, id);
    const job = savedJob(user.email, scope, id) ??
      await call(token, "jobs/" + id + "?project=" + encodeURIComponent(scope), { route });
    if (codingJobs([job]).length === 0) throw new CodingError("not_found");
    return job;
  }

  // The change edits a copy of the account's rows in one step. Answering false saves nothing.
  async function saveDetails(email, change) {
    await details.ready();
    const rows = { ...saved.accounts[email] };
    if (change(rows) === false) return;
    const next = { ...saved, accounts: { ...saved.accounts, [email]: rows } };
    const text = JSON.stringify(next);
    details.write(text);
    saved = next;
    savedSize = text.length;
    await details.flush();
  }

  const storeDetails = (email, entries) => saveDetails(email, rows => {
    let size = savedSize;
    for (const [key, version, data, blocked] of entries) {
      if (blocked) {
        rows[key] = { version, blocked };
        continue;
      }
      const length = JSON.stringify(data).length;
      const fits = length <= maxDetail && size + length <= maxDetails;
      if (fits) size += length;
      rows[key] = fits ? { version, data } : { version, omitted: true };
    }
  });

  function credentials(user) {
    let token, bot;
    let readable = true;
    try {
      token = JSON.parse(env.VIBE_CORE_USER_TOKENS || "{}")[user.email];
      bot = JSON.parse(env.VIBE_CORE_BOTS || "{}")[user.email];
    } catch { readable = false; }
    const problem = ask("codingCredentials", { connected: !!coreUrl(env), readable,
      token: typeof token === "string" && !!token.trim() });
    if (problem) throw new CodingError(problem);
    return { token, bot };
  }

  async function call(token, path, { method = "GET", body, surface, route } = {}) {
    const write = method !== "GET";
    const lost = () => new CodingError(write ? "unconfirmed" : "core_unavailable");
    const suspended = data => Object.assign(new CodingError("LICENSE_SUSPENDED"), { license: suspension(data) });
    const response = await coreRequest({ env, send }, "/api/" + path,
      { token, body, origin: surface, method, route, timeout: write ? 30000 : 15000 })
      .catch(error => { throw error.status === 402 ? suspended(error) : lost(); });
    const data = await response.json().catch(() => null);
    if (data?.code === "LICENSE_SUSPENDED") throw suspended(data);
    if (response.ok) {
      if (data === null) throw lost();
      return data;
    }
    if (safetyOutage(response, data)) throw new TrustError(503, "safety_unavailable");
    const code = ask("codingFailure", { status: String(response.status), write, path, code: data?.code ?? data?.error?.code, error: data?.error });
    if (code === "safety_blocked") throw new TrustError(response.status, code, data);
    if (code !== "core_token_rejected" && data?.api_version === "v1" && data.ok === false && data.code) {
      throw new TrustError(response.status, data.code, data);
    }
    throw new CodingError(code);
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
          const { ledger, records } = account(user.email);
          const version = ledger[key].source_version;
          let blocked = false;
          const job = await call(token, "jobs/" + name + "?project=" + scope, { route: jobRoute(records[key]) }).catch(error => {
            const outcome = ask("detailFailure", { status: String(error.status), code: error.code });
            if (outcome === "retry") throw error;
            blocked = outcome === "blocked";
            return {};
          });
          // Every state poll starts this copy, so a job that Core Safety blocks waits until it changes in Core.
          entries.push([key, version, split(job).detail, blocked]);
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
      const row = saved.accounts[user.email]?.[key];
      if (settled(data) && (row?.version !== version || row.blocked)) {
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
      if (!["core_unavailable", "safety_unavailable", "DATABASE_UNAVAILABLE"].includes(error.code)) throw error;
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
    const showArchived = includeArchived(query.get("include_archived") ?? "");
    if (name === null) {
      const jobs = visible ? stampJobs(codingJobs(rows("jobs/" + scope + "/")), account(user.email).archived, scope, showArchived) : [];
      return { ...result, projects, jobs: dated(user.email, scope, jobs), schedules: rows("schedules/") };
    }
    const key = "jobs/" + scope + "/" + name;
    if (!visible || !Object.hasOwn(records, key) || ledger[key].missing_since) throw new CodingError("not_found");
    const detail = saved.accounts[user.email]?.[key];
    const job = { ...records[key], ...detail?.data, archived_at: archivedAt(user.email, scope, name) };
    return { ...result, job: { ...job, ...chat.view(user.email, scope, job) },
      detail_saved: !!detail?.data };
  }

  function checkWrite(request) {
    const { headers } = request;
    const origin = headers.get("origin");
    const expected = [headers.get("host"), URL.parse(env.VIBE_URL || "")?.host].filter(Boolean);
    if (!holds("sameOrigin", { site: headers.get("sec-fetch-site"), expected,
      origin: origin ? URL.parse(origin)?.host ?? "invalid origin" : undefined })) throw new CodingError("cross_site");
    if (headers.get("content-type")?.split(";")[0].trim() !== "application/json") throw new CodingError("invalid_request");
  }

  // Successful repository scans and model settings by account. Concurrent readers share one request.
  const recent = new Map();
  function remembered(email, key, read) {
    const name = email + "\n" + key;
    const row = recent.get(name);
    if (row && now() - row.at < scanLife) return row.value;
    const entry = { at: now(), value: read() };
    recent.delete(name);
    recent.set(name, entry);
    if (recent.size > maxScans) recent.delete(recent.keys().next().value);
    entry.value.catch(() => { if (recent.get(name) === entry) recent.delete(name); });
    return entry.value;
  }
  function forgetScans(email) {
    for (const name of recent.keys()) if (name.startsWith(email + "\n")) recent.delete(name);
  }

  const modelSettings = (user, token, scope) =>
    remembered(user.email, "models\n" + scope, () => call(token, "ai/models?project=" + encodeURIComponent(scope))).catch(error => {
      if (error.license) throw error;
      return {}; // Older Core versions do not tell whether smart routing is on.
    });

  // Names one provider and model on every new task, so the headers and the body say what Core will run.
  function pickRoute(scope, body, { projects, providers }, settings) {
    const project = projects?.find(row => row.id === scope);
    const known = Object.entries(providers ?? {}).map(([name, row]) => ({ name, type: row?.type, model: row?.model,
      connected: row?.connected, models: (row?.models ?? []).map(item => item?.model).join(" ") }));
    const batch = Array.isArray(body.tasks);
    const tasks = (batch ? body.tasks : [body]).filter(object);
    const picks = tasks.map(task => {
      const { ok, ...pick } = verdict("jobPick", { smart: { true: "on", false: "off" }[settings.auto_model_selection],
        levels: [task, ...(batch ? [body] : []), project ?? {}].map(({ provider, model }) => ({ provider, model })), providers: known });
      if (!ok) throw new CodingError("invalid_request");
      return pick;
    });
    const shared = verdict("sharedPick", { picks });
    for (const [task, pick] of [...tasks.map((task, index) => [task, picks[index]]), [body, shared]]) {
      for (const [key, value] of Object.entries(pick)) {
        if (value) task[key] = value;
        else delete task[key];
      }
    }
    return jobRoute(shared);
  }

  // Reads the default branch of one repository. status keeps what was learned before a failure.
  async function scanTree(value, context, status) {
    // Anonymous GitHub reads only. Never forward account credentials to a repository.
    const signal = AbortSignal.timeout(5000);
    async function read(path) {
      const response = await send(new URL("https://api.github.com/repos/" + value + "/git/" + path),
        { signal, redirect: "error", headers: { "User-Agent": "Blasto-Vibe" } });
      if (!response.ok) throw Error("Repository unavailable");
      return response.json();
    }
    const { tree, truncated } = await read("trees/HEAD?recursive=1");
    const blobs = tree.filter(row => row.type === "blob");
    // Keep each batch within the facts bridge's map limit.
    for (let index = 0; index <= blobs.length; index += 256) {
      Object.assign(status, verdict("repoStatus", { files: blobs.slice(index, index + 256).map(row => row.path),
        previous: status.blasto_status, spec: status.spec, complete: truncated === false }));
    }
    if (context && status.spec) {
      const file = blobs.find(row => row.path === status.spec);
      const { content } = await read("blobs/" + encodeURIComponent(file.sha));
      const bytes = Uint8Array.from(atob(content), char => char.charCodeAt(0));
      status.context = codingContext(status.spec_status, JSON.parse(new TextDecoder().decode(bytes)));
    }
    return status;
  }

  // Core's listing decides on every request whether the repository may be read. Only a submission reuses a recent scan.
  async function inspect(user, token, scope, selected, listed) {
    const status = verdict("repoStatus", {});
    try {
      const { projects } = listed ?? await call(token, "projects?project=" + encodeURIComponent(scope));
      const project = projects.find(row => row.id === scope);
      const value = ask("scanRepo", { repo: selected, primary: project?.primary_repo, repos: project?.repos });
      if (!holds("repositoryName", { value })) return status;
      if (!listed) return await scanTree(value, false, status);
      return await remembered(user.email, "scan\n" + scope + "\n" + value, () => scanTree(value, true, status));
    } catch (error) {
      if (error.license) throw error;
      // Missing access, malformed files and network failures must not block ordinary work.
    }
    return status;
  }

  // Text tasks carry a short summary of the contracts in their repository. Answers the names for the headers.
  async function prepare(user, token, scope, body) {
    const [listed, settings] = await Promise.all([
      call(token, "projects?project=" + encodeURIComponent(scope)).catch(error => {
        if (error.license) throw error;
        return {}; // The submission itself reports an unreachable Core.
      }),
      modelSettings(user, token, scope),
    ]);
    const tasks = (Array.isArray(body.tasks) ? body.tasks : [body]).filter(object);
    const repoOf = task => task.repo ?? body.repo;
    const scans = new Map(await Promise.all(Array.from(new Set(tasks.map(repoOf)),
      async repo => [repo, await inspect(user, token, scope, repo, listed)])));
    for (const task of tasks) attachContext(task, scans.get(repoOf(task)).context);
    return pickRoute(scope, body, listed, settings);
  }

  const chat = createChat({ account, saveAccount, saveDetails, archived: archivedAt, call, time, report,
    details: email => saved.accounts[email] ?? {},
    fits: data => {
      const { length } = JSON.stringify(data);
      return length <= maxDetail && savedSize + length <= maxDetails;
    },
    prepare: ({ user, token, scope }, task) => prepare(user, token, scope, task),
    knownRoute: ({ user, token, scope }, id) => knownRoute(user, token, scope, id),
    saveJob: ({ user, scope }, job) => keep(user, "jobs/" + job.task_id, scope, job, ++clock),
    refresh: ({ user, token, scope }) => refresh(user, token, "jobs", scope),
    fail: code => new CodingError(code),
  });

  const start = createStart({ call, fail: code => new CodingError(code),
    load: email => account(email).starts, save: (email, change) => saveAccount(email, previous => ({ starts: change(previous.starts) })) });

  const queued = () => Object.keys(state.accounts).some(email => chat.pending(email).length);
  /** Sends queued messages while nobody has the page open. Answers whether some still wait. */
  async function sendQueued(allowed = () => true) {
    await persistDrop();
    if (!queued()) return false;
    if (!await allowed()) return true;
    for (const user of await users()) {
      const scopes = new Set(chat.pending(user.email).map(row => row.scope));
      if (!scopes.size || readOnly(user, env)) continue;
      try {
        const { token, bot } = credentials(user);
        for (const scope of bot ? [] : scopes) {
          await refresh(user, token, "jobs", scope);
          await chat.sendReady({ user, token, scope });
        }
      } catch (error) { report(error); }
    }
    return queued();
  }

  const ok = data => ({ ok: true, api_version, ...data });
  const refusalFor = (user, method) => ask("codingAccess", { signed_in: !!user, verified: !!user?.verified,
    viewer: !!user && readOnly(user, env), method });

  async function dispatch(request) {
    await persistDrop();
    const user = await sessionUser(request.headers, database, env, send, passes);
    const refusal = refusalFor(user, request.method);
    if (refusal) throw new CodingError(refusal);
    const url = new URL(request.url);
    const page = verdict("pageRoute", { method: request.method, path: url.pathname.slice(base.length) });
    if (!page.action) return serve(user, request);
    const scope = url.searchParams.get("project") ?? "default";
    if (!holds("codingQuery", { names: [...url.searchParams.keys()], allowed: page.query, scope })) throw new CodingError("invalid_request");
    // Every part goes through the same rules as its own request.
    const read = (path, query) => serve(user, new Request(new URL(base + path + (query ? "?" + new URLSearchParams(query) : ""), url),
      { headers: request.headers }));
    if (page.action === "bootstrap") return bootstrap(read, scope, url.searchParams);
    return streamJob(user, request.headers, () => read("jobs/" + page.id, { project: scope }));
  }

  // What the coding page needs to start, in one answer. Without the projects there is no page, so only that failure counts.
  // Any other part is null after a failure, and the page asks for it again.
  async function bootstrap(read, scope, query) {
    const optional = part => part.catch(error => {
      if (error.license) throw error;
      return null;
    });
    const archived = query.get("include_archived");
    const listing = read("state", { project: scope, ...(archived !== null && { include_archived: archived }) });
    const openJob = async () => {
      const id = query.get("job") ?? openingJob((await listing).jobs)?.task_id;
      return id ? read("jobs/" + encodeURIComponent(id), { project: scope }) : null;
    };
    const [projects, state, job] = await Promise.all([read("projects", { project: scope }),
      ...[listing, openJob()].map(optional)]);
    return ok({ project: scope, projects, state, job });
  }

  // One open job as server-sent events. Core has no push, so one reader here replaces the polls of the browser.
  // It sends the job when it changes, a comment while nothing does, and the reason when the page should stop following.
  const watchers = new Map();
  async function streamJob(user, headers, read) {
    const count = (watchers.get(user.email) ?? 0) + 1;
    if (count > live.each) throw new CodingError("rate_limited");
    watchers.set(user.email, count);
    let open = true;
    function leave() {
      if (!open) return;
      open = false;
      const left = watchers.get(user.email) - 1;
      if (left) watchers.set(user.email, left);
      else watchers.delete(user.email);
    }
    // The first read decides whether there is a stream at all, so a refusal keeps its usual status and message.
    let job;
    try { job = await read(); } catch (error) { leave(); throw error; }
    const encoder = new TextEncoder();
    async function follow(put) {
      const event = (name, data) => put("event: " + name + "\ndata: " + JSON.stringify(data) + "\n\n");
      const started = now();
      let shown, spoken = started, confirmed = started;
      put("retry: " + live.retry + "\n\n");
      while (open) {
        const text = JSON.stringify(job);
        if (text !== shown) {
          event("job", job);
          shown = text;
          spoken = now();
        } else if (now() - spoken >= live.heartbeat) {
          put(": waiting\n\n");
          spoken = now();
        }
        if (settled(job)) return event("end", { reason: "settled" });
        // The browser connects again on its own, which repeats the license and session checks.
        if (now() - started >= live.life) return;
        await wait(live.every);
        if (!open) return;
        try {
          if (now() - confirmed >= live.session) {
            if (refusalFor(await sessionUser(headers, database, env, send), "GET")) return event("end", { reason: "session" });
            confirmed = now();
          }
          job = await read();
        } catch (error) { return event("end", { reason: "error", code: error.code ?? "unavailable" }); }
      }
    }
    const body = new ReadableStream({
      start(controller) {
        follow(text => { if (open) controller.enqueue(encoder.encode(text)); }).catch(report).finally(() => {
          if (!open) return;
          leave();
          controller.close();
        });
      },
      cancel: leave,
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store",
      "X-Accel-Buffering": "no" } });
  }

  async function serve(user, request) {
    const url = new URL(request.url);
    const path = url.pathname.slice(base.length);
    const { method, headers } = request;
    const viewer = readOnly(user, env);

    if (method === "GET" && path === "status") {
      let connection = { connected: true, can_write: true };
      try { connection.can_write = !credentials(user).bot && !viewer; }
      catch (error) { connection = { connected: false, can_write: false, code: error.code }; }
      return ok({ ...connection, owner: user.role === "owner", migration: migrationStatus(user.email) });
    }
    if (method === "POST" && path === "migrate") {
      checkWrite(request);
      if (user.role !== "owner") throw new CodingError("owner_only");
      if (!coreUrl(env)) throw new CodingError("core_not_connected");
      return ok(await migrate());
    }

    const asked = verdict("chatRoute", { method, path });

    const { token, bot } = credentials(user);
    if (method === "GET" && path === "copy") return ok(await copy(user, token, url.searchParams));
    const local = verdict("jobRoute", { method, path });
    const scope = url.searchParams.get("project") ?? "default";
    if (asked.action) {
      if (!holds("codingQuery", { names: [...url.searchParams.keys()], allowed: ["project"], scope })) throw new CodingError("invalid_request");
      checkWrite(request);
      if (bot) throw new CodingError("bot_account");
      const body = await request.json().catch(() => method === "DELETE" ? {} : null);
      if (!holds("codingBody", { path, record: object(body), names: Object.keys(body ?? {}),
        allowed: asked.action === "send" ? ["text", "mode"] : [], reserved: false })) throw new CodingError("invalid_request");
      const decision = jobLifecycle({ method, section: "messages", archived: !!archivedAt(user.email, scope, asked.id), canWrite: !viewer });
      if (!decision.allow) throw new CodingError(decision.reason);
      await findJob(user, token, scope, asked.id);
      const context = { user, token, scope, surface: requestSurface(headers, {}), approval_id: body.approval_id };
      return ok(await chat.serve(context, asked, body));
    }
    if (local.found) {
      if (!holds("codingQuery", { names: [...url.searchParams.keys()], allowed: ["project"], scope })) throw new CodingError("invalid_request");
      if (method !== "GET") {
        checkWrite(request);
        if (bot) throw new CodingError("bot_account");
        const body = await request.json().catch(() => ({}));
        if (!holds("codingBody", { path, record: object(body), names: Object.keys(body ?? {}), allowed: [], scope: body?.scope, reserved: false })) {
          throw new CodingError("invalid_request");
        }
      }
      await findJob(user, token, scope, local.id);
      const archived = !!archivedAt(user.email, scope, local.id);
      const decision = jobLifecycle({ method, section: local.section, archived, canWrite: !bot && !viewer });
      if (!decision.allow) throw new CodingError(decision.reason);
      if (local.local) {
        if (decision.archive !== "keep") {
          await saveAccount(user.email, previous => {
            const archived = { ...previous.archived };
            const key = archiveKey(scope, local.id);
            if (decision.archive === "set" && !archived[key]) archived[key] = time();
            if (decision.archive === "clear") delete archived[key];
            return { archived };
          });
        }
        return ok({ job: { task_id: local.id, archived_at: archivedAt(user.email, scope, local.id) } });
      }
      const data = await call(token, "jobs/" + local.id + "/delete?project=" + encodeURIComponent(scope),
        { method: "POST", body: {}, surface: requestSurface(headers, {}), route: jobRoute(savedJob(user.email, scope, local.id)) });
      await forgetJob(user.email, scope, local.id).catch(report);
      refresh(user, token, "jobs", scope).catch(report);
      return data;
    }
    const route = verdict("codingRoute", { method, path });
    if (!route.found) throw new CodingError("not_found");
    if (!holds("codingQuery", { names: [...url.searchParams.keys()], allowed: route.query, scope })) throw new CodingError("invalid_request");
    let body;
    if (method !== "GET") {
      checkWrite(request);
      // Bots submit work through Core with their own leases.
      if (bot) throw new CodingError("bot_account");
      body = await request.json().catch(() => null);
      const tasks = Array.isArray(body?.tasks) ? body.tasks : [];
      if (!holds("codingBody", { path, record: object(body), names: Object.keys(body ?? {}), allowed: route.fields, scope: body?.scope,
        strategy: typeof body?.strategy === "string" ? body.strategy : "",
        reserved: [...tasks, body?.task].some(task => object(task) && reserved.some(key => Object.hasOwn(task, key))) })) {
        throw new CodingError("invalid_request");
      }
      if (path === "github/repos") Object.assign(body, verdict("githubRepoCreate", body));
      if (path === "connections/device/github") Object.assign(body, catalog("connectDefaults"));
    }
    const job = verdict("jobPath", { path });
    if (job.found && method !== "GET") {
      const decision = jobLifecycle({ method, section: job.section, archived: !!archivedAt(user.email, scope, job.id),
        canWrite: !bot && !viewer });
      if (!decision.allow) throw new CodingError(decision.reason);
    }
    if (path === "projects/start") {
      if (method === "GET") {
        return ok({ services: catalog("startServices"), account: await workAccount(token) });
      }
      if (!holds("startRequest", body)) throw new CodingError("invalid_request");
      const account = await workAccount(token);
      if (!account) throw new CodingError("github_not_connected");
      const started = await start({ user, token, scope, account: account.id, surface: requestSurface(headers, body) }, body,
        t("start.fallback", resolveLanguage({ acceptLanguage: headers.get("accept-language") })))
        .finally(() => forgetScans(user.email));
      refresh(user, token, "projects").catch(report);
      return ok(started);
    }
    if (path === "repository-status") return ok(await inspect(user, token, scope, url.searchParams.get("repo")));
    let starter;
    if (path === "projects" && method === "POST") {
      starter = verdict("starter", { starter_preset: body.starter_preset });
      delete body.starter_preset;
    }
    let names;
    if (path === "tasks/submit") {
      names = await prepare(user, token, scope, body);
    } else if (job.found) {
      names = await knownRoute(user, token, scope, job.id);
      if (route.fields.length) Object.assign(body, names);
    }
    if (job.found && method === "POST" && job.section === "resume") await chat.beforeResume({ user, token, scope }, job.id);
    if (now() >= nextRun) migrate().catch(report);
    const order = ++clock;
    const data = await call(token, path + url.search, { method, body, surface: requestSurface(headers, body), route: names })
      .finally(() => { if (holds("forgetsScans", { method, path })) forgetScans(user.email); });
    if (path === "projects" && method === "GET") data.starter_presets = catalog("starters");
    if (starter) Object.assign(data, starter);
    if (path.endsWith("/github/poll")) {
      return ok(verdict("connectReply", { status: data.status, id: data.account?.id, label: data.account?.account_label }));
    }
    // View tokens open a browser session without signing in, so they stay on the server.
    if (path.endsWith("/stream")) delete data.view_token;
    if (method === "GET") {
      await keep(user, path, scope, data, order).catch(report);
      if (path === "connections") return { accounts: githubAccounts(data, scope) };
      if (path === "state") {
        if (!bot && !viewer) void chat.sendReady({ user, token, scope });
        const view = codingView(data, account(user.email).archived, scope, includeArchived(url.searchParams.get("include_archived") ?? ""));
        return Array.isArray(view?.jobs) ? { ...view, jobs: dated(user.email, scope, view.jobs) } : view;
      }
      if (job.found && data && typeof data === "object") {
        data.archived_at = archivedAt(user.email, scope, job.id);
        if (data.task_id) Object.assign(data, chat.view(user.email, scope, data));
      }
    } else if (route.sync) {
      if (job.found && job.section === "delete") await forgetJob(user.email, scope, job.id).catch(report);
      refresh(user, token, route.sync, scope).catch(report);
    }
    return data;
  }

  // The GitHub account that coding jobs of a new project use. A project can only live where they can reach it.
  async function workAccount(token) {
    const { connections = [] } = await call(token, "connections");
    const id = ask("workAccount", { accounts: connections.map(row => ({ id: row.id, provider: row.provider, source: row.source,
      is_default: row.is_default === true, projects: row.projects })) });
    const row = connections.find(item => item.id === id);
    return row ? { id, account_label: row.account_label } : null;
  }

  // The coding page needs the GitHub account names only.
  function githubAccounts(data, scope) {
    return (data.connections ?? [])
      .filter(row => holds("codingAccount", { provider: row.provider, limited: !!row.projects, projects: row.projects, scope }))
      .map(row => ({ id: row.id, account_label: row.account_label, is_default: row.is_default === true,
        for_jobs: holds("jobsAccount", { provider: row.provider, source: row.source }) }));
  }

  async function handle(request) {
    const accept = request.headers.get("accept-language");
    try {
      const data = await dispatch(request);
      if (data instanceof Response) return data;
      const created = request.method === "POST" && new URL(request.url).pathname === base + "github/repos";
      return Response.json(data, { status: created ? 201 : 200, headers: { "Cache-Control": "no-store" } });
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
  return { handle, migrate, queued, sendQueued };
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
  if (!response.headers.get("content-type")?.startsWith("text/event-stream")) return res.end(await response.text());
  const reader = response.body.getReader();
  res.on("close", () => reader.cancel().catch(() => {}));
  res.flushHeaders?.();
  for (let part; !(part = await reader.read()).done;) res.write(part.value);
  res.end();
}
