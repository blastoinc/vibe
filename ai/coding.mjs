// Vibe owns projects and coding for users. Blasto Core runs the jobs, so this module forwards an
// explicit list of Core routes and keeps Vibe's own copy of the records in a separate document.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { accounts, coreSession, digest, sessionAccount, sessionUser } from "./accounts.mjs";
import { codingContext, attachContext } from "./system-context.mjs";
import { readOnly } from "./core-sso.mjs";
import { denial, suspension } from "./check-in.mjs";
import { coreRequest, coreUrl, requestSurface, TrustError, trustFailure } from "./trust.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { codingJobs, codingView, includeArchived, jobLifecycle, jobTags, openingJob, stampJobs } from "../blasto/coding-jobs.mjs";
import { ask, catalog, holds, plain, verdict } from "../blasto/facts.mjs";
import { createChat, forgetTurns } from "./chat.mjs";
import { accountRows, detailRows, openCopy } from "./coding-copy.mjs";
import { createFixes, createVault, exampleTask, publicFiles, readBoard, unknownBoard } from "./rules-board.mjs";
import { readRows } from "./database.mjs";
import { FileError } from "./attachment-content.mjs";
import { changeTexts, createFiles, fileRoute, filesBase, moreRepos, withoutContents, words } from "./attachments.mjs";

const api_version = "2026-12-23";
export const migrationVersion = 1;
const base = "/api/coding/";
// blasto/coding.blasto owns the forwarded routes, access rules, limits and error codes.
const { body: maxBody, detail: maxDetail, details: maxDetails, batch: detailBatch, retry: retryDelay, runs: maxRuns, open,
  save: later, scan: scanLife, scans: maxScans, name: maxName, stream: live } = catalog("codingPolicy");
const reserved = catalog("reservedFields");
const { upload: maxUpload, file: maxFile } = catalog("attachmentLimits");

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

/** Rows in a local file. Each line is one save, so a crash leaves all of it or nothing. The last text of a row counts. */
export function fileRows(file, earlierFile) {
  const rows = new Map();
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [""];
  // Only a save that did not end leaves something after the last line break.
  let unfinished = lines.pop() !== "", length = 0;
  function apply(changes) {
    for (const [id, text] of changes) {
      if (text === undefined || text === null) rows.delete(id);
      else rows.set(id, text);
    }
  }
  for (const line of lines) {
    apply(JSON.parse(line));
    length += line.length;
  }
  return {
    read() {
      const text = existsSync(earlierFile) ? readFileSync(earlierFile, "utf8") : "";
      return readRows(rows, text && digest(text), () => text);
    },
    onRestore() {}, async ready() {}, async flush() {},
    write(changes) {
      const used = rows.values().reduce((total, text) => total + text.length, 0);
      // The file is written anew when most of it is out of date, and after a save that did not end.
      if (unfinished || length > 1000000 + 2 * used) {
        const next = new Map([...rows, ...changes]);
        const line = JSON.stringify([...next].filter(([, text]) => text !== undefined)) + "\n";
        writeFileSync(file + ".tmp", line, { mode: 0o600 });
        renameSync(file + ".tmp", file);
        length = line.length;
      } else {
        const line = JSON.stringify([...changes].map(([id, text]) => [id, text ?? null])) + "\n";
        unfinished = true;
        writeFileSync(file, line, { flag: "a", mode: 0o600 });
        length += line.length;
      }
      unfinished = false;
      apply(changes);
    },
  };
}

// Where a launcher keeps coding data: next to the workspace file, or in its database.
const beside = (file, name) => file.replace(/(\.json)?$/, "-" + name);
export const localCoding = file => ({
  document: fileRows(beside(file, "coding-rows.jsonl"), beside(file, "coding.json")),
  details: fileRows(beside(file, "coding-details-rows.jsonl"), beside(file, "coding-details.json")),
  files: {
    document: fileDocument(beside(file, "attachments.json")),
    blobs: {
      async put(id, bytes) {
        mkdirSync(beside(file, "files"), { recursive: true, mode: 0o700 });
        writeFileSync(beside(file, "files") + "/" + id, bytes, { mode: 0o600 });
      },
      get: async id => readFileSync(beside(file, "files") + "/" + id),
    },
  },
});
export const databaseCoding = async database => ({
  document: await database.rows("coding"),
  details: await database.rows("coding-details"),
  files: { document: await database.document("attachments"), blobs: database.blobs },
});

// Heartbeats move the lease without changing the job.
const canonical = value => JSON.stringify(value, (key, item) => key === "lease_expires_at" ? undefined :
  object(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item);

// The names of the fields that differ. blasto/coding.blasto decides which of them count as activity.
const changedFields = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])]
  .filter(name => canonical(before[name]) !== canonical(after[name]));

// Text that is still being written is only passed on. Nothing stores it.
function split({ events, patch, report, tasks, partial, ...summary }) {
  return { summary, detail: { events, patch, report, tasks } };
}
// What people read of a job. The lines that name its files and its other repositories stay in Vibe.
const shown = job => {
  const more = moreRepos(job.prompt);
  return { ...changeTexts(job, words), ...(more.length && { repos: [job.repo, ...more] }) };
};
const settled = job => !open.includes(job.status);
// What a stream compares. Each heartbeat renews the lease, which nobody sees.
const visible = job => JSON.stringify(job, (key, item) => key === "lease_expires_at" ? undefined : item);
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

// Core reads a JSON spec as a list of tasks, so a note after it would break it.
function jsonTasks(spec) {
  try { return object(JSON.parse(spec)) || Array.isArray(JSON.parse(spec)); } catch { return false; }
}

export function createCoding({ env = process.env, database, send = fetch, now = Date.now, wait = pause, passes, waitUntil,
  coding: { document, details, files: stored } }) {
  const report = error => console.error("Blasto Vibe coding copy:", error.message);
  const main = openCopy({ store: document, rows: accountRows, later, hold: waitUntil, report });
  const saved = openCopy({ store: details, rows: detailRows, later, hold: waitUntil, report });

  const account = email => {
    const previous = main.accounts[email] ?? {};
    return { records: {}, ledger: {}, runs: [], ...previous, archived: { ...previous.archived }, tags: { ...previous.tags } };
  };
  const time = () => new Date(now()).toISOString();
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

  // Applies everything in one atomic save, which follows the answer of a read. Only a full copy, given as run, waits for it.
  // Records absent from Core are marked, never deleted.
  async function store(email, lists, run) {
    await main.ready();
    const previous = account(email);
    const records = { ...previous.records };
    const ledger = { ...previous.ledger };
    const counts = { imported: 0, updated: 0, skipped: 0, missing: 0 };
    let changed = false;
    for (const { prefix, items, order, partial } of lists) {
      const found = new Set();
      for (const [name, item] of items) {
        const key = prefix + name;
        found.add(key);
        if (!newest(email, key, order)) continue;
        // Lists of Core leave out the files of a job, so the known ones stay. Otherwise each list would look like a change.
        const files = !partial && !Object.hasOwn(item, "attachments") && records[key]?.attachments;
        const data = files ? { ...item, attachments: files } : item;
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
    const next = { ...previous, records, ledger };
    if (run) await main.save(email, next);
    else if (changed) main.saveLater(email, next);
  }

  async function saveAccount(email, patch) {
    await main.ready();
    const previous = account(email);
    await main.save(email, { ...previous, ...patch(previous) });
    wake(email);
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

  // The model that new sessions of the account start with.
  const choiceOf = ({ family, model, effort }) => ({ model_choice: family ? family + "/" + model : "auto", effort });
  const savedDefault = email => {
    const { model_choice, effort } = account(email).default_model ?? {};
    return { default_model: model_choice, default_effort: effort };
  };
  const defaultModel = email => choiceOf(verdict("modelChoice", savedDefault(email)));

  const archiveKey = (scope, id) => scope + "/" + id;
  const archivedAt = (email, scope, id) => {
    const value = account(email).archived?.[archiveKey(scope, id)];
    return typeof value === "string" && value ? value : null;
  };

  const tagsOf = (email, scope, id) => account(email).tags[archiveKey(scope, id)] ?? [];

  async function forgetJob(email, scope, id) {
    const key = "jobs/" + scope + "/" + id;
    // The two copies are separate, so they are saved together.
    await Promise.all([saveAccount(email, previous => {
      const records = { ...previous.records };
      const ledger = { ...previous.ledger };
      const archived = { ...previous.archived };
      const tags = { ...previous.tags };
      delete tags[archiveKey(scope, id)];
      delete records[key];
      delete ledger[key];
      delete archived[archiveKey(scope, id)];
      const { [archiveKey(scope, id)]: unsent, ...queue } = previous.queue ?? {};
      return { records, ledger, archived, tags, queue, fixes: fixes.without(previous.fixes, scope, id) };
    }), saveDetails(email, rows => {
      const saved = Object.hasOwn(rows, key);
      delete rows[key];
      return forgetTurns(rows, scope, id) || saved;
    })]);
  }

  function savedJob(email, scope, id) {
    const key = "jobs/" + scope + "/" + id;
    const { records, ledger } = account(email);
    return Object.hasOwn(records, key) && !ledger[key]?.missing_since ? records[key] : undefined;
  }

  async function findJob(user, token, scope, id) {
    const job = savedJob(user.email, scope, id) ??
      await call(token, "jobs/" + id + "?project=" + encodeURIComponent(scope));
    if (codingJobs([job]).length === 0) throw new CodingError("not_found");
    return job;
  }

  // The change edits a copy of the account's rows in one step. Answering false saves nothing.
  async function saveDetails(email, change) {
    await saved.ready();
    const rows = { ...saved.accounts[email] };
    if (change(rows) === false) return;
    await saved.save(email, rows);
    wake(email);
  }

  async function storeDetails(email, entries, save = saved.saveLater) {
    await saved.ready();
    const rows = { ...saved.accounts[email] };
    let added = 0;
    for (const [key, version, data] of entries) {
      const length = JSON.stringify(data).length;
      // The row that this one replaces no longer counts.
      if (rows[key]?.data) added -= JSON.stringify(rows[key].data).length;
      const fits = length <= maxDetail && saved.size + added + length <= maxDetails;
      if (fits) added += length;
      rows[key] = fits ? { version, data } : { version, omitted: true };
    }
    await save(email, rows, added);
  }

  function personalToken(user) {
    const token = JSON.parse(env.VIBE_CORE_USER_TOKENS || "{}")[user.email];
    return typeof token === "string" && token.trim() ? token : undefined;
  }
  // token is what call() takes: a personal token, or the ID of the person's Core session. Vibe's clients never get either.
  // Without the headers of a request the session is the person's newest sign-in.
  async function credentials(user, headers) {
    let token, bot;
    let readable = true;
    try {
      token = personalToken(user);
      bot = JSON.parse(env.VIBE_CORE_BOTS || "{}")[user.email];
    } catch { readable = false; }
    const session = token ? undefined : await coreSession(user, headers, database, env);
    const use = ask("codingCredentials", { connected: !!(coreUrl(env) || session), readable, token: !!token, session: !!session });
    if (!["personal", "session"].includes(use)) throw new CodingError(use);
    return { token: use === "session" ? { session } : token, bot };
  }

  // held is one read of a job that Core may hold for some seconds until its revision changes. It gets the new revision.
  async function call(token, path, { method = "GET", body, surface, held, timeout } = {}) {
    if (held?.wait) {
      path += "&" + new URLSearchParams({ after: held.revision, wait: held.wait });
      timeout = held.wait * 1000 + 15000;
    }
    const write = method !== "GET";
    const lost = () => new CodingError(write ? "unconfirmed" : "core_unavailable");
    const suspended = data => Object.assign(new CodingError("LICENSE_SUSPENDED"), { license: suspension(data) });
    const response = await coreRequest({ env, send }, "/api/" + path,
      { ...(token.session ? token : { token }), body, origin: surface, method, timeout: timeout ?? (write ? 30000 : 15000) })
      .catch(error => { throw error.status === 402 ? suspended(error) : lost(); });
    const data = await response.json().catch(() => null);
    if (data?.code === "LICENSE_SUSPENDED") throw suspended(data);
    if (response.ok) {
      if (data === null) throw lost();
      // The contents of files are only for the agent. Vibe keeps the files themselves.
      if (Array.isArray(data.jobs)) data.jobs = data.jobs.map(job => changeTexts(job, withoutContents));
      if (!data.task_id) return data;
      // The revision covers what Core knows about the job, not what Vibe adds. So clients of Vibe do not get it.
      const { revision, ...job } = data;
      if (held) held.revision = revision;
      return changeTexts(job, withoutContents);
    }
    const code = ask("codingFailure", { status: String(response.status), write, session: !!token.session });
    if (response.status !== 401 && data?.api_version === "v1" && data.ok === false && data.code) {
      throw new TrustError(response.status, data.code, data);
    }
    throw new CodingError(code);
  }

  async function listing(token, kind, scope) {
    const order = ++clock;
    return { ...listings[kind](await call(token, paths[kind](scope)), scope), order };
  }

  // Core's list of projects also tells what an account may see. The first answer for the coding page and the saved copy
  // are asked for together, so they share one read. After any change the next reader asks again.
  const projectReads = new Map();
  function readProjects(user, token, query, surface) {
    const key = JSON.stringify([user.email, token, query, surface]);
    if (!projectReads.has(key)) {
      const data = call(token, "projects" + query, { surface }).finally(() => projectReads.delete(key));
      projectReads.set(key, { order: ++clock, data });
    }
    return projectReads.get(key);
  }

  const failure = (path, error) => ({ path, code: error.code ?? "unavailable" });

  async function migrateAccount(user, token) {
    const run = { version: migrationVersion, started_at: time(), errors: [] };
    const lists = [];
    const attempt = async (path, read, optional = []) => {
      try { lists.push(await read()); }
      catch (error) { if (!optional.includes(error.status)) run.errors.push(failure(path, error)); }
    };
    try {
      token ??= (await credentials(user)).token;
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
    if (token) void backfill(user, token);
    return run;
  }

  // Finished work keeps its activity, patch, report and plan in Vibe too.
  const filling = new Set();
  // A saved row without its details or a note that they were too large still has to be read.
  const copied = (row, version) => row?.version === version && !!(row.data || row.omitted);
  function pendingDetails(email) {
    const { records, ledger } = account(email);
    const rows = saved.accounts[email] ?? {};
    return Object.keys(ledger).filter(key => key.startsWith("jobs/") && !ledger[key].missing_since &&
      settled(records[key]) && !copied(rows[key], ledger[key].source_version));
  }
  async function backfill(user, token) {
    if (filling.has(user.email)) return;
    filling.add(user.email);
    try {
      for (let keys; (keys = pendingDetails(user.email)).length;) {
        const entries = [];
        for (const key of keys.slice(0, detailBatch)) {
          const [, scope, name] = key.split("/");
          const version = account(user.email).ledger[key].source_version;
          const job = await call(token, "jobs/" + name + "?project=" + scope).catch(error => {
            if (plain("detailFailure", String(error.status)) === "retry") throw error;
            return {};
          });
          entries.push([key, version, split(job).detail]);
        }
        await storeDetails(user.email, entries, saved.save);
      }
    } catch (error) { report(error); } finally { filling.delete(user.email); }
  }

  async function users() {
    const source = (typeof database === "function" ? await database() : database) ??
      accounts(env.VIBE_DB || ".vibe.json", now, true);
    return source.state.users.filter(user => user.verified);
  }

  let migrating;
  let nextRun = 0;
  // Copies every account with a personal token, and the caller's own if it has only a Core sign-in.
  function migrate(caller) {
    // A copy that already runs may not include this caller, so theirs follows it.
    if (migrating && caller) return migrating.catch(() => {}).then(() => migrate(caller));
    return migrating ??= (async () => {
      const total = { version: migrationVersion, accounts: 0, imported: 0, updated: 0, skipped: 0, missing: 0, errors: [] };
      nextRun = now() + retryDelay;
      const found = (await users()).filter(personalToken).map(user => ({ user }));
      for (const { user, token } of caller ? [...found, caller] : found) {
        const run = await migrateAccount(user, token);
        total.accounts++;
        for (const key of ["imported", "updated", "skipped", "missing"]) total[key] += run[key];
        total.errors.push(...run.errors.map(error => ({ account: user.email, ...error })));
      }
      if (!total.errors.length) nextRun = Infinity;
      return total;
    })().finally(() => { migrating = undefined; });
  }

  async function refresh(user, token, kind, scope, read = listing(token, kind, scope)) {
    await store(user.email, [await read]);
    synced.set(user.email, now());
    if (kind === "jobs") void backfill(user, token);
  }

  async function keep(user, token, path, scope, data, order) {
    const kind = { projects: "projects", state: "jobs", "v1/schedules": "schedules" }[path];
    if (kind) {
      await store(user.email, [{ ...listings[kind](data, scope), order }]);
      synced.set(user.email, now());
      if (kind === "jobs") void backfill(user, token);
    } else if (path.startsWith("jobs/") && data.task_id) {
      const { summary, detail } = split(data);
      const key = "jobs/" + scope + "/" + data.task_id;
      await store(user.email, [{ prefix: "jobs/" + scope + "/", items: [[data.task_id, summary]], order, partial: true }]);
      const version = account(user.email).ledger[key]?.source_version;
      if (settled(data) && !copied(saved.accounts[user.email]?.[key], version)) {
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
  // With opening it also has the session that the coding page opens first.
  async function copy(user, token, query, surface) {
    let online = true;
    const scope = query.get("project") ?? "default", opening = query.has("opening");
    const shared = async ({ order, data }) => ({ ...listings.projects(await data), order });
    const details = saved.ready().catch(report);
    try { await refresh(user, token, "projects", scope, opening ?
      shared(readProjects(user, token, "?" + new URLSearchParams({ project: scope }), surface)) : undefined); }
    catch (error) {
      if (!["core_unavailable", "DATABASE_UNAVAILABLE"].includes(error.code)) throw error;
      online = false;
    }
    await details;
    const { records, ledger, runs } = account(user.email);
    const rows = prefix => Object.keys(records).filter(key => key.startsWith(prefix) && !ledger[key].missing_since)
      .map(key => records[key]);
    const projects = rows("projects/");
    const visible = projects.some(row => row.id === scope);
    const last = synced.get(user.email);
    const result = { online, synced_at: last ? new Date(last).toISOString() : runs.at(-1)?.finished_at ?? null };
    const one = (name, detail) => {
      const job = { ...records["jobs/" + scope + "/" + name], ...detail?.data, archived_at: archivedAt(user.email, scope, name), user_tags: tagsOf(user.email, scope, name) };
      return { job: { ...shown(job), ...chat.view(user.email, scope, job), ...fixes.view(user.email, scope, job) }, detail_saved: !!detail?.data };
    };
    const name = query.get("job");
    const showArchived = includeArchived(query.get("include_archived") ?? "");
    if (name === null) {
      const listed = visible ? stampJobs(codingJobs(rows("jobs/" + scope + "/")), account(user.email).archived, scope, showArchived, account(user.email).tags) : [];
      const jobs = chat.list(user.email, scope, dated(user.email, scope, listed.map(shown))), all = { ...result, projects, jobs, schedules: rows("schedules/"),
        default_model: defaultModel(user.email) };
      if (!opening) return all;
      // The page gets the whole list again right after this one. Here it needs a prompt only as the name of a session.
      all.jobs = jobs.map(job => ({ ...job, prompt: job.prompt?.trim().slice(0, maxName) }));
      const first = openingJob(jobs)?.task_id;
      if (!first) return all;
      // Details of an earlier state do not belong to this one, for example after more work in the same session.
      const key = "jobs/" + scope + "/" + first, detail = saved.accounts[user.email]?.[key];
      return { ...all, ...one(first, copied(detail, ledger[key].source_version) ? detail : undefined) };
    }
    const key = "jobs/" + scope + "/" + name;
    if (!visible || !Object.hasOwn(records, key) || ledger[key].missing_since) throw new CodingError("not_found");
    return { ...result, ...one(name, saved.accounts[user.email]?.[key]) };
  }

  function checkWrite(request, types = ["application/json"]) {
    const { headers } = request;
    const origin = headers.get("origin");
    const expected = [headers.get("host"), URL.parse(env.VIBE_URL || "")?.host].filter(Boolean);
    if (!holds("sameOrigin", { site: headers.get("sec-fetch-site"), expected,
      origin: origin ? URL.parse(origin)?.host ?? "invalid origin" : undefined })) throw new CodingError("cross_site");
    if (!types.includes(headers.get("content-type")?.split(";")[0].trim())) throw new CodingError("invalid_request");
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

  // Names one provider and model on every new task, so the session shows what Core will run.
  function pickRoute(scope, body, { projects, providers }, settings, wanted = {}) {
    const project = projects?.find(row => row.id === scope);
    const known = Object.entries(providers ?? {}).map(([name, row]) => ({ name, type: row?.type, model: row?.model,
      connected: row?.connected, models: (row?.models ?? []).map(item => item?.model).join(" ") }));
    const batch = Array.isArray(body.tasks);
    const tasks = (batch ? body.tasks : [body]).filter(object);
    // A session's own choice comes first, then the user's default. auto leaves the model to the project and Core.
    const asked = verdict("modelChoice", wanted);
    if (!asked.ok) throw new CodingError("invalid_request");
    const family = asked.family && known.find(row => row.type === asked.family && row.connected);
    if (asked.family && !family) throw new CodingError("model_unavailable");
    for (const task of tasks) {
      if (family) Object.assign(task, { provider: family.name, model: asked.model, ...(asked.effort && { effort: asked.effort }) });
      const { ok, ...pick } = verdict("jobPick", { smart: { true: "on", false: "off" }[settings.auto_model_selection],
        levels: [task, ...(batch ? [body] : []), project ?? {}].map(({ provider, model }) => ({ provider, model })), providers: known });
      if (!ok) throw new CodingError("invalid_request");
      for (const [key, value] of Object.entries(pick)) {
        if (value) task[key] = value;
        else delete task[key];
      }
    }
    // Every task of a batch now has its own names, so the batch needs none.
    if (batch) for (const key of ["provider", "model"]) delete body[key];
  }

  // Adds what the paths of a repository say to status.
  function learn(status, blobs, truncated) {
    // Keep each batch within the facts bridge's map limit.
    for (let index = 0; index <= blobs.length; index += 256) {
      Object.assign(status, verdict("repoStatus", { files: blobs.slice(index, index + 256).map(row => row.path),
        previous: status.blasto_status, spec: status.spec, complete: truncated === false }));
    }
  }

  // Reads the default branch of one repository. status keeps what was learned before a failure.
  async function scanTree(value, context, status, listing) {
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
    listing?.(blobs, truncated);
    learn(status, blobs, truncated);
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

  async function publicBoard(value) {
    const status = verdict("repoStatus", {});
    let files;
    await scanTree(value, false, status, (blobs, truncated) => { files = [blobs, truncated]; });
    return { status, ...await readBoard(publicFiles(send, value), value, ...files) };
  }

  // A repository that is not public is read by Core with the account's own GitHub connection. Its token stays in Core.
  async function privateBoard(token, scope, value) {
    const status = verdict("repoStatus", {});
    const read = query => call(token, "github/files?" + new URLSearchParams({ project: scope, repo: value, ...query }));
    const { files, truncated } = await read();
    learn(status, files, truncated);
    const contents = async rows => {
      const found = await read({ sha: rows.map(row => row.sha).join() });
      return found.files.map(({ text }) => typeof text === "string" ? { status: 200, text } : { status: 404 });
    };
    return { status, ...await readBoard(contents, value, files, truncated) };
  }

  // The rules board of one repository of the project. A read that worked is reused like a scan, a failure never is.
  // The board of a repository of the project with the answers of its reports, or only the board when it cannot be read.
  async function readRules(user, token, scope, selected) {
    const { projects } = await call(token, "projects?project=" + encodeURIComponent(scope));
    const project = projects.find(row => row.id === scope);
    const value = ask("scanRepo", { repo: selected, primary: project?.primary_repo, repos: project?.repos });
    if (!holds("repositoryName", { value })) return { board: unknownBoard("") };
    try {
      return await remembered(user.email, "rules\n" + scope + "\n" + value, async () => {
        const { status, board, answers } = await publicBoard(value).catch(() => privateBoard(token, scope, value));
        return { answers, board: { ...board, language_advice: status.language_advice } };
      });
    } catch (error) {
      if (error.license) throw error;
      return { board: unknownBoard(value) };
    }
  }
  // The hidden examples are added after the shared read, so a change to the vault shows at once.
  const board = async (user, token, bot, scope, selected) => vault.shown(user.email, scope, bot, await readRules(user, token, scope, selected));

  // Text tasks carry a short summary of the contracts in their repository.
  async function prepare(user, token, scope, body, wanted = {}) {
    const [listed, settings] = await Promise.all([
      call(token, "projects?project=" + encodeURIComponent(scope)).catch(error => {
        if (error.license) throw error;
        return {}; // The submission itself reports an unreachable Core.
      }),
      modelSettings(user, token, scope),
    ]);
    const tasks = (Array.isArray(body.tasks) ? body.tasks : [body]).filter(object);
    const repos = listed.projects?.find(row => row.id === scope)?.repos;
    for (const { repo } of tasks) {
      const refusal = ask("taskRepo", { repo, repos });
      if (refusal) throw new CodingError(refusal);
    }
    if (body.repos !== undefined) {
      const { repos: chosen, ...rest } = body, field = rest.spec || !rest.prompt ? "spec" : "prompt", text = rest[field];
      const { code, repo, note } = verdict("sessionRepos", { repo: rest.repo, repos: chosen, project_repos: repos,
        batch: rest.tasks !== undefined || !!rest.spec_url || jsonTasks(rest.spec), address: /^https?:\/\/\S+$/.test(String(text).trim()) });
      if (code) throw new CodingError(code);
      delete body.repos;
      body.repo = repo;
      if (note && typeof text === "string" && text.trim()) body[field] = text + "\n\n" + note;
    }
    const repoOf = task => task.repo ?? body.repo;
    const scans = new Map(await Promise.all(Array.from(new Set(tasks.map(repoOf)),
      async repo => [repo, await inspect(user, token, scope, repo, listed)])));
    for (const task of tasks) attachContext(task, scans.get(repoOf(task)).context);
    pickRoute(scope, body, listed, settings, wanted);
  }

  const vault = createVault({ account, saveAccount, time });
  const fixes = createFixes({ account, saveAccount, time, settled });
  // The fixes of a project with how each did, newest first. A job that Vibe has not saved whole yet is read from Core.
  async function listFixes(user, token, scope) {
    // Core says how each job stands now. A stopped job can be resumed elsewhere, and its saved details are then out of date.
    // Only an outage lets the saved copy stand in. A refusal from Core, such as lost access, ends the list.
    await refresh(user, token, "jobs", scope).catch(error => {
      if (!["core_unavailable", "DATABASE_UNAVAILABLE"].includes(error.code)) throw error;
    });
    const { records, ledger } = account(user.email), rows = saved.accounts[user.email] ?? {};
    // A job that Core no longer has is gone from every list of Coding, and from this one before the newest are taken.
    const ids = fixes.ids(user.email, scope).filter(id => !ledger["jobs/" + scope + "/" + id]?.missing_since);
    const { take } = verdict("fixListing", { count: ids.length });
    const found = await Promise.all(ids.slice(0, take).map(async id => {
      const key = "jobs/" + scope + "/" + id;
      // Saved details stand in only for a job that has ended and has not changed since they were saved.
      const whole = records[key] && settled(records[key]) && copied(rows[key], ledger[key]?.source_version) && rows[key].data;
      const job = whole ? { ...records[key], ...rows[key].data }
        : await call(token, "jobs/" + id + "?project=" + encodeURIComponent(scope)).catch(error => {
          if (error.license) throw error;
          return null;
        });
      return job?.task_id ? { task_id: id, ...fixes.view(user.email, scope, job).fix } : null;
    }));
    return { fixes: found.filter(Boolean) };
  }

  // Without a store there are no files, and a message that names some is refused.
  const files = stored && createFiles(stored, time, report, wait);
  function attach(email, body, field) {
    if (files) return files.attach(email, body, field);
    if (body.attachment_ids !== undefined) throw new CodingError("attachment_missing");
    return [];
  }
  async function serveFile(user, request, url) {
    const { action, id } = files ? fileRoute(request.method, url.pathname) : {};
    if (action === "policy") return ok({ policy: files.policy });
    if (action === "upload") {
      checkWrite(request, ["application/json", "multipart/form-data"]);
      if ((await credentials(user, request.headers)).bot) throw new CodingError("bot_account");
      return Response.json(ok({ attachment: await files.upload(user.email, request) }), { status: 201, headers: { "Cache-Control": "no-store" } });
    }
    const response = action === "download" && await files.download(user.email, id, url.searchParams.get("inline") === "1", async (scope, job) =>
      call((await credentials(user, request.headers)).token, "jobs/" + job + "?project=" + encodeURIComponent(scope)).then(() => true, error => {
        if (["not_found", "forbidden"].includes(error.code)) return false;
        throw error;
      }));
    if (!response) throw new CodingError("not_found");
    return response;
  }

  const chat = createChat({ files, account, saveAccount, saveDetails, archived: archivedAt, call, time, report,
    details: email => saved.accounts[email] ?? {},
    fits: data => {
      const { length } = JSON.stringify(data);
      return length <= maxDetail && saved.size + length <= maxDetails;
    },
    prepare: ({ user, token, scope }, task) => prepare(user, token, scope, task),
    saveJob: ({ user, token, scope }, job) => keep(user, token, "jobs/" + job.task_id, scope, job, ++clock),
    refresh: ({ user, token, scope }) => refresh(user, token, "jobs", scope),
    fail: code => new CodingError(code),
  });

  const queued = () => Object.keys(main.accounts).some(email => chat.pending(email).length);
  /** Sends queued messages while nobody has the page open. Answers whether some still wait. */
  async function sendQueued(allowed = () => true) {
    await main.ready();
    if (!queued()) return false;
    if (!await allowed()) return true;
    for (const user of await users()) {
      const scopes = new Set(chat.pending(user.email).map(row => row.scope));
      if (!scopes.size || readOnly(user, env)) continue;
      try {
        const { token, bot } = await credentials(user);
        for (const scope of bot ? [] : scopes) {
          await refresh(user, token, "jobs", scope);
          await chat.sendReady({ user, token, scope });
        }
      } catch (error) {
        // Without a token or a live sign-in the messages wait until this person is back.
        if (!["core_token_missing", "core_sign_in_rejected"].includes(error.code)) report(error);
      }
    }
    return queued();
  }

  const ok = data => ({ ok: true, api_version, ...data });
  const refusalFor = (user, method) => ask("codingAccess", { signed_in: !!user, verified: !!user?.verified,
    viewer: !!user && readOnly(user, env), method });

  async function dispatch(request) {
    await main.ready();
    const user = await sessionUser(request.headers, database, env, send, passes);
    const refusal = refusalFor(user, request.method);
    if (refusal) throw new CodingError(refusal);
    const url = new URL(request.url);
    if (!url.pathname.startsWith(base)) return serveFile(user, request, url);
    const page = verdict("pageRoute", { method: request.method, path: url.pathname.slice(base.length) });
    if (!page.action) return serve(user, request);
    const scope = url.searchParams.get("project") ?? "default";
    if (!holds("codingQuery", { names: [...url.searchParams.keys()], allowed: page.query, scope })) throw new CodingError("invalid_request");
    // Every part goes through the same rules as its own request.
    const read = (path, query, held) => serve(user, new Request(new URL(base + path + (query ? "?" + new URLSearchParams(query) : ""), url),
      { headers: request.headers }), held);
    if (page.action === "bootstrap") return bootstrap(read, scope, url.searchParams);
    return streamJob(user, request.headers, held => read("jobs/" + page.id, { project: scope }, held));
  }

  // What the coding page needs to start, in one answer. Without the projects there is no page, so only that failure counts.
  // Any other part is null after a failure, and the page asks for it again.
  async function bootstrap(read, scope, query) {
    const optional = part => part.catch(error => {
      if (error.license) throw error;
      return null;
    });
    const archived = query.get("include_archived");
    // The projects go first, because the saved copy waits for them too.
    const projects = read("projects", { project: scope });
    const listing = read("state", { project: scope, ...(archived !== null && { include_archived: archived }) });
    const openJob = async () => {
      const id = query.get("job") ?? openingJob((await listing).jobs)?.task_id;
      return id ? read("jobs/" + encodeURIComponent(id), { project: scope }) : null;
    };
    const [allowed, state, job] = await Promise.all([projects, ...[listing, openJob()].map(optional)]);
    return ok({ project: scope, projects: allowed, state, job });
  }

  // One open job as server-sent events. One reader here replaces the polls of the browser. Core holds each read until
  // the job changes. An older Core cannot, and a full one does not, so that one is read once a second.
  // The stream sends the job when it changes, a comment while nothing does, and the reason when the page should stop following.
  const watchers = new Map();
  // Core does not know about a change in Vibe, such as a queued message, so that change ends the wait here.
  const wake = email => watchers.get(email)?.forEach(changed => changed());
  async function streamJob(user, headers, read) {
    const streams = watchers.get(user.email) ?? new Set();
    if (streams.size >= live.each) throw new CodingError("rate_limited");
    let open = true, stale = false, tell;
    const changed = () => { stale = true; tell?.(); };
    watchers.set(user.email, streams.add(changed));
    function leave() {
      if (!open) return;
      open = false;
      streams.delete(changed);
      if (!streams.size) watchers.delete(user.email);
      tell?.();
    }
    // The first read decides whether there is a stream at all, so a refusal keeps its usual status and message.
    let job, held = {};
    try { job = await read(held); } catch (error) { leave(); throw error; }
    // The pause after an answer. Core gets a second when it answered at once without a change. That is each time for an
    // older Core, and also for one without room for another wait.
    let rest = held.revision ? live.gap : live.every;
    const encoder = new TextEncoder();
    async function follow(put) {
      const event = (name, data) => put("event: " + name + "\ndata: " + JSON.stringify(data) + "\n\n");
      const started = now();
      let shown, spoken = started, confirmed;
      const refused = async () => {
        const found = await sessionAccount(headers, database, env, send);
        confirmed = found?.confirmed_at;
        return refusalFor(found?.user, "GET");
      };
      // Reads the job again. Core holds the read, unless something is due or already changed.
      async function next() {
        const before = held.revision, asked = now();
        held = { revision: before, wait: stale ? 0 : Number(ask("streamHold", { revision: before,
          quiet: now() - spoken, confirmed: now() - confirmed, open: now() - started })) };
        stale = false;
        const reading = read(held);
        const found = held.wait ? await Promise.race([reading, new Promise(resolve => { tell = resolve; })]) : await reading;
        tell = undefined;
        rest = !found || held.revision !== before ? live.gap : held.wait && now() - asked >= held.wait * 1000 ? 0 : live.every;
        if (found || !open) return found ?? job;
        reading.catch(() => {});
        stale = false;
        return read(held = {});
      }
      put("retry: " + live.retry + "\n\n");
      while (open) {
        const text = visible(job);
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
        if (rest) await wait(rest);
        if (!open) return;
        try {
          // A check that is still new tells how long Core may hold the read.
          if (!(now() - confirmed < live.heartbeat) && await refused()) return event("end", { reason: "session" });
          job = await next();
          // Nothing leaves on a check that became too old while Core answered.
          if (!(now() - confirmed < live.session) && await refused()) return event("end", { reason: "session" });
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

  async function serve(user, request, held) {
    const url = new URL(request.url);
    const path = url.pathname.slice(base.length);
    const { method, headers } = request;
    const viewer = readOnly(user, env);

    if (method === "GET" && path === "status") {
      let connection = { connected: true, can_write: true };
      try { connection.can_write = !(await credentials(user, headers)).bot && !viewer; }
      catch (error) { connection = { connected: false, can_write: false, code: error.code }; }
      return ok({ ...connection, owner: user.role === "owner", migration: migrationStatus(user.email) });
    }
    if (method === "POST" && path === "migrate") {
      checkWrite(request);
      if (user.role !== "owner") throw new CodingError("owner_only");
      const { token } = await credentials(user, headers).catch(() => ({}));
      if (!coreUrl(env) && !token) throw new CodingError("core_not_connected");
      return ok(await migrate(token?.session && { user, token }));
    }

    const asked = verdict("chatRoute", { method, path });

    const { token, bot } = await credentials(user, headers);
    if (method === "GET" && path === "copy") return ok(await copy(user, token, url.searchParams, requestSurface(headers, {})));
    const local = verdict("jobRoute", { method, path });
    const scope = url.searchParams.get("project") ?? "default";
    if (asked.action) {
      if (!holds("codingQuery", { names: [...url.searchParams.keys()], allowed: ["project"], scope })) throw new CodingError("invalid_request");
      checkWrite(request);
      if (bot) throw new CodingError("bot_account");
      const body = await request.json().catch(() => method === "DELETE" ? {} : null);
      if (!holds("codingBody", { path, record: object(body), names: Object.keys(body ?? {}),
        allowed: asked.action === "send" ? ["text", "mode", "attachment_ids"] : [], reserved: false })) throw new CodingError("invalid_request");
      const decision = jobLifecycle({ method, section: "messages", archived: !!archivedAt(user.email, scope, asked.id), canWrite: !viewer });
      if (!decision.allow) throw new CodingError(decision.reason);
      await findJob(user, token, scope, asked.id);
      const context = { user, token, scope, surface: requestSurface(headers, {}), approval_id: body.approval_id };
      attach(user.email, body, "text");
      return ok(await chat.serve(context, asked, body));
    }
    if (local.found) {
      if (!holds("codingQuery", { names: [...url.searchParams.keys()], allowed: ["project"], scope })) throw new CodingError("invalid_request");
      let body = {};
      if (method !== "GET") {
        checkWrite(request);
        if (bot) throw new CodingError("bot_account");
        body = await request.json().catch(() => ({}));
        if (!holds("codingBody", { path, record: object(body), names: Object.keys(body ?? {}), allowed: local.section === "tags" ? ["add", "remove"] : [], scope: body?.scope, reserved: false })) {
          throw new CodingError("invalid_request");
        }
      }
      await findJob(user, token, scope, local.id);
      const archived = !!archivedAt(user.email, scope, local.id);
      const decision = jobLifecycle({ method, section: local.section, archived, canWrite: !bot && !viewer });
      if (!decision.allow) throw new CodingError(decision.reason);
      if (local.local && local.section === "tags") {
        const result = jobTags({ current: tagsOf(user.email, scope, local.id), add: body?.add, remove: body?.remove });
        if (!result.ok) throw new CodingError(result.reason);
        await saveAccount(user.email, previous => {
          const tags = { ...previous.tags }, key = archiveKey(scope, local.id);
          if (result.tags.length) tags[key] = result.tags; else delete tags[key];
          return { tags };
        });
        return ok({ job: { task_id: local.id, user_tags: tagsOf(user.email, scope, local.id) } });
      }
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
        { method: "POST", body: {}, surface: requestSurface(headers, {}) });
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
    }
    const job = verdict("jobPath", { path });
    if (job.found && method !== "GET") {
      const decision = jobLifecycle({ method, section: job.section, archived: !!archivedAt(user.email, scope, job.id),
        canWrite: !bot && !viewer });
      if (!decision.allow) throw new CodingError(decision.reason);
    }
    if (path === "repository-status") return ok(await inspect(user, token, scope, url.searchParams.get("repo")));
    if (path === "rules") return ok(await board(user, token, bot, scope, url.searchParams.get("repo")));
    if (path === "default-model") {
      if (method === "PUT") {
        const asked = verdict("modelChoice", { model: body.model_choice, effort: body.effort });
        if (!asked.ok) throw new CodingError("invalid_request");
        await saveAccount(user.email, () => ({ default_model: choiceOf(asked) }));
      }
      return ok(defaultModel(user.email));
    }
    if (path === "vault" || path.startsWith("vault/")) {
      if (!holds("vaultOpen", { bot: !!bot })) throw new CodingError("bot_account");
      // A new example needs a project of the account, so nobody fills the store under made-up names.
      const known = path !== "vault" || method === "GET" ||
        (await call(token, "projects?project=" + encodeURIComponent(scope))).projects.some(row => row.id === scope);
      const answer = method === "GET" ? { examples: vault.entries(user.email, scope) }
        : await vault.change(user.email, scope, bot, path, body, known);
      if (answer.code) throw new CodingError(answer.code);
      return ok(answer);
    }
    if (path === "fixes" && method === "GET") return ok(await listFixes(user, token, scope));
    if (path === "fixes" || path === "examples") {
      // The task goes the way of every other task, with the same checks, route and repository summary.
      const submit = async task => {
        const target = new URL(base + "tasks/submit", url);
        target.searchParams.set("project", scope);
        const inner = new Headers(headers);
        inner.delete("content-length");
        // An approval that Core granted for this request goes along, or Core would ask for it again.
        const approved = body.approval_id === undefined ? {} : { approval_id: body.approval_id };
        const sent = await serve(user, new Request(target, { method, headers: inner, body: JSON.stringify({ ...task, ...approved }) }), held);
        if (!sent?.task_ids?.[0]) throw new CodingError("unconfirmed");
        return sent.task_ids[0];
      };
      const read = await readRules(user, token, scope, body.repo);
      const answer = path === "fixes" ? await fixes.request(user.email, scope, bot, body, read, submit) : exampleTask(bot, body, read);
      if (answer.code) throw new CodingError(answer.code);
      return ok(answer.task ? { task_id: await submit(answer.task) } : answer);
    }
    let starter;
    if (path === "projects" && method === "POST") {
      starter = verdict("starter", { starter_preset: body.starter_preset });
      delete body.starter_preset;
    }
    // Only messages accept attachment_ids. A batch has no single message to add them to.
    const field = path === "tasks/submit" ? body.spec || !body.prompt ? "spec" : "prompt" : method === "POST" && { answer: "answer", append: "text" }[job.section];
    if (body?.attachment_ids !== undefined && (body.tasks || body.spec_url)) throw new CodingError("invalid_request");
    const attached = field ? attach(user.email, body, field) : [];
    if (path === "tasks/submit") {
      // Callers never name a provider or model. A session may ask for a listed model, and the server resolves it.
      for (const row of [body, ...(Array.isArray(body.tasks) ? body.tasks : [])]) if (object(row)) for (const key of ["provider", "model"]) delete row[key];
      const { model_choice: model, effort } = body;
      delete body.model_choice;
      delete body.effort;
      await prepare(user, token, scope, body, { model, effort, ...savedDefault(user.email) });
    }
    if (attached.length) body[field] += await files.contents(attached);
    if (job.found && method === "POST" && job.section === "resume") await chat.beforeResume({ user, token, scope }, job.id);
    if (now() >= nextRun) migrate().catch(report);
    const surface = requestSurface(headers, body);
    const list = path === "projects" && method === "GET" ? readProjects(user, token, url.search, surface) : undefined;
    const order = list?.order ?? ++clock;
    const forward = () => list?.data ?? call(token, path + url.search, { method, body, held, surface });
    const data = await (attached.length && job.found
      ? files.deliver(attached, scope + "/" + job.id, forward, () => call(token, "jobs/" + job.id + "?project=" + encodeURIComponent(scope))) : forward())
      .finally(() => {
        if (method !== "GET") projectReads.clear();
        if (holds("forgetsScans", { method, path })) forgetScans(user.email);
      });
    if (attached.length && !job.found) await files.shareSent(attached, scope + "/" + data.task_ids?.[0]);
    if (path === "projects" && method === "GET") data.starter_presets = catalog("starters");
    if (starter) Object.assign(data, starter);
    // View tokens open a browser session without signing in, so they stay on the server.
    if (path.endsWith("/stream")) delete data.view_token;
    if (method === "GET") {
      await keep(user, token, path, scope, data, order).catch(report);
      if (path === "connections") return { accounts: githubAccounts(data, scope) };
      if (path === "state") {
        if (!bot && !viewer) void chat.sendReady({ user, token, scope });
        const view = codingView(data, account(user.email).archived, scope, includeArchived(url.searchParams.get("include_archived") ?? ""), account(user.email).tags);
        if (!Array.isArray(view?.jobs)) return view;
        await saved.ready().catch(report);
        return { ...view, jobs: chat.list(user.email, scope, dated(user.email, scope, view.jobs.map(shown))) };
      }
      if (job.found && data && typeof data === "object") {
        data.archived_at = archivedAt(user.email, scope, job.id);
        data.user_tags = tagsOf(user.email, scope, job.id);
        if (data.task_id) return { ...shown(data), ...chat.view(user.email, scope, data), ...fixes.view(user.email, scope, data) };
      }
    } else if (route.sync) {
      if (job.found && job.section === "delete") await forgetJob(user.email, scope, job.id).catch(report);
      refresh(user, token, route.sync, scope).catch(report);
    }
    return data;
  }

  // The coding page needs the GitHub account names only.
  function githubAccounts(data, scope) {
    return (data.connections ?? [])
      .filter(row => holds("codingAccount", { provider: row.provider, limited: !!row.projects, projects: row.projects, scope }))
      .map(row => ({ id: row.id, account_label: row.account_label, is_default: row.is_default === true }));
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
      if (error instanceof FileError) status = Number(plain("codingStatus", code));
      if (error.license) ({ status, body: details } = denial(error.license, accept));
      else if (code === "DATABASE_UNAVAILABLE") details = { error: t("database.unavailable", language) };
      else if (error.ssoError) details = { error: t("sso." + code, language) };
      else if (!(error instanceof CodingError || error instanceof FileError)) {
        report(error);
        [status, code] = [500, "unavailable"];
      }
      return Response.json({ ok: false, api_version, code, ...(error.values && { values: error.values }),
        ...(details ?? { error: t("coding.error." + code, language, error.values) }) }, { status, headers: { "Cache-Control": "no-store" } });
    }
  }
  return { handle, migrate, queued, sendQueued, attachments: !!files };
}

export async function serveCoding(req, res, url, coding) {
  const file = !url.pathname.startsWith(base), limit = file ? maxUpload : maxBody;
  const headers = new Headers(req.headers);
  let size = Number(headers.get("content-length")) || 0, body;
  // A file goes straight to its reader, because a Worker has little memory for a second copy.
  if (file && size && size <= limit) {
    body = ReadableStream.from(async function* () {
      let read = 0;
      for await (const chunk of req) {
        if ((read += chunk.length) > size) throw new FileError("attachment_invalid");
        yield new Uint8Array(chunk);
      }
    }());
  } else {
    const chunks = [];
    size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    }
    if (size && req.method !== "GET") body = Buffer.concat(chunks);
  }
  const code = file ? "attachment_too_large" : "too_large";
  const response = size > limit
    ? Response.json({ ok: false, api_version, code,
      error: t("coding.error." + code, resolveLanguage({ acceptLanguage: headers.get("accept-language") }), { limit: maxFile }) }, { status: 413 })
    : await coding.handle(new Request(url, { method: req.method, headers, body: req.method === "GET" ? undefined : body, duplex: "half" }));
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  if (!response.headers.get("content-type")?.startsWith("text/event-stream")) return res.end(Buffer.from(await response.arrayBuffer()));
  const reader = response.body.getReader();
  res.on("close", () => reader.cancel().catch(() => {}));
  res.flushHeaders?.();
  for (let part; !(part = await reader.read()).done;) res.write(part.value);
  res.end();
}
