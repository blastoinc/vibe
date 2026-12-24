import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ask, holds, verdict } from "../blasto/facts.mjs";

export const api_version = "2026-12-22";
const peers = { core_url: "", vibe_url: "", bots_url: "" };
const service = "vibe";

export function check(condition, message, status = 400, code = "invalid_request") {
  if (!condition) throw Object.assign(new Error(message), { status, code });
}

export function required(value, field) {
  check(typeof value === "string" && value.trim(), "Provide a non-empty " + field + ".");
  return value.trim();
}

// blasto/system_context.blasto owns the entry rules, the merge order and the routes.
function validate(entry) {
  const { id, content, category, source_service, source_ref, confidence, pinned, active, version, updated_at } = entry;
  const problem = ask("contextEntry", { id, content, category, source_service, source_ref, confidence, pinned, active,
    version, updated_at, dated: Number.isFinite(Date.parse(updated_at)) });
  check(!problem, problem);
  return entry;
}

const clock = ({ version, updated_at, active, pinned }) => ({ version, time: Date.parse(updated_at), active, pinned });

function normalized(text) {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function match(rows, entry) {
  return rows.find(row => row.id === entry.id) || rows.find(row =>
    row.category === entry.category && normalized(row.content) === normalized(entry.content));
}

function timestamp(old) {
  return new Date(Math.max(Date.now(), old ? Date.parse(old.updated_at) + 1 : 0)).toISOString();
}

function pick(input, keys) {
  return Object.fromEntries(keys.filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
}

const editable = ["category", "content", "confidence", "active", "pinned"];
const fields = [...editable, "id", "source_service", "source_ref", "version", "updated_at"];

export class SystemContextStore {
  constructor({ filePath } = {}) {
    this.filePath = filePath;
    this.state = filePath && existsSync(filePath) ? JSON.parse(readFileSync(filePath, "utf8")) :
      { revision: 0, auto_learn: true, peers: { ...peers }, entries: [] };
  }

  get revision() { return this.state.revision; }

  save(changes, count = 1) {
    const next = { ...this.state, ...changes, revision: this.revision + count };
    if (this.filePath) {
      const temp = this.filePath + "." + randomUUID();
      writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
      renameSync(temp, this.filePath);
    }
    this.state = next;
    return next.revision;
  }

  list({ category, q = "", include_forgotten } = {}) {
    const entries = this.state.entries.filter(row =>
      (row.active || include_forgotten === "true" || include_forgotten === true) &&
      (!category || category === row.category) && normalized(row.content).includes(normalized(q)));
    return { ...this.state, service, entries, capabilities: ["system_context", "sync", "auto_learn"] };
  }

  settings(body) {
    const auto_learn = body.auto_learn === undefined ? this.state.auto_learn : body.auto_learn;
    check(typeof auto_learn === "boolean", "Use a boolean for auto_learn.");
    const next = { ...this.state.peers };
    for (const key of Object.keys(peers)) {
      const value = Object.hasOwn(body, key) ? body[key] : body.peers?.[key];
      if (value === undefined) continue;
      const url = typeof value === "string" && URL.canParse(value) && new URL(value);
      check(holds("contextPeer", { value, parses: !!url, credentials: !!(url.username || url.password) }),
        "Use an HTTP or HTTPS peer URL.");
      next[key] = value.replace(/\/+$/, "");
    }
    const revision = this.save({ auto_learn, peers: next });
    return { auto_learn, peers: next, revision };
  }

  learn({ entry, entries = [], explicit }) {
    if (!this.state.auto_learn && explicit !== true) {
      return { skipped: true, learned: [], revision: this.revision };
    }
    check(Array.isArray(entries), "Provide an array of entries.");
    const rows = [...this.state.entries];
    const learned = [];
    for (const input of entry === undefined ? entries : [entry, ...entries]) {
      check(input && typeof input === "object", "Provide a context entry.");
      const values = pick(input, [...editable, "source_service", "source_ref"]);
      const byId = rows.find(row => row.id === input.id);
      values.content = required(Object.hasOwn(input, "content") ? input.content : byId?.content, "content");
      const old = byId || match(rows, values);
      if (old && !old.active && explicit !== true) continue;
      const row = validate({
        source_service: service, source_ref: "", confidence: 1, pinned: false,
        ...old, active: true, ...values, id: old?.id ?? input.id ?? randomUUID(),
        version: (old?.version ?? 0) + 1, updated_at: timestamp(old),
      });
      if (old?.pinned && explicit !== true) row.pinned = true;
      if (old) rows[rows.indexOf(old)] = row;
      else rows.push(row);
      learned.push(row);
    }
    if (learned.length) this.save({ entries: rows }, learned.length);
    return { learned, entries: this.list().entries, revision: this.revision };
  }

  update(id, body, forget = false) {
    const rows = [...this.state.entries];
    const old = rows.find(row => row.id === id);
    check(old, "Context entry not found.", 404, "not_found");
    const changes = forget ? { active: false, pinned: false } : pick(body, editable);
    check(Object.keys(changes).length, "Provide an editable field.");
    const entry = validate({ ...old, ...changes, version: old.version + 1, updated_at: timestamp(old) });
    rows[rows.indexOf(old)] = entry;
    return { entry, revision: this.save({ entries: rows }), ...(forget && { forgotten: true }) };
  }

  sync({ entries = [] } = {}) {
    check(Array.isArray(entries), "Provide an array of entries.");
    const rows = [...this.state.entries];
    let merged_count = 0;
    for (const input of entries) {
      check(input && typeof input === "object", "Provide a context entry.");
      const row = validate(pick(input, fields));
      const old = match(rows, row);
      if (old) {
        if (!holds("contextNewer", { new: clock(row), old: clock(old) })) continue;
        row.id = old.id;
        rows[rows.indexOf(old)] = row;
      } else rows.push(row);
      merged_count++;
    }
    if (merged_count) this.save({ entries: rows }, merged_count);
    // Peer revisions are independent. Send a full delta including tombstones.
    return { service, revision: this.revision, merged_count, entries: rows, delta: rows };
  }

  async syncWithPeers(fetchImpl = fetch) {
    const { core_url, bots_url } = this.state.peers;
    let merged_count = 0;
    for (const url of new Set([core_url, bots_url].filter(Boolean))) {
      const response = await fetchImpl(url + "/api/context/system/sync", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Blasto-Surface": "vibe" },
        body: JSON.stringify({ source_service: service, revision: this.revision, entries: this.state.entries }),
      });
      check(response.ok, "Peer sync failed.", 502, "sync_failed");
      const data = await response.json();
      check(data.ok && Array.isArray(data.delta ?? data.entries), "Invalid peer response.", 502, "sync_failed");
      merged_count += this.sync({ entries: data.delta ?? data.entries }).merged_count;
    }
    return { merged_count, revision: this.revision };
  }
}

export function handleSystemContext(store, method, url, body) {
  const { kind, id } = verdict("systemContextRoute", { method, path: url.pathname });
  if (kind === "list") return store.list(Object.fromEntries(url.searchParams));
  if (kind === "learn") return store.learn(body);
  if (kind === "settings") return store.settings(body);
  if (kind === "sync") return store.sync(body);
  if (kind) return store.update(decodeURIComponent(id), body, kind === "forget");
}

// Project only public contract fields into the rules program.
export function codingContext(status, spec) {
  const rules = spec?.invariants?.map?.(row => row?.rule);
  const contracts = spec?.provides?.flatMap?.(row => [
    { id: row?.id }, ...(row?.endpoints ?? []).map(({ method, path }) => ({ method, path })),
    ...(row?.capabilities ?? []).map(id => ({ id })),
  ]);
  return ask("specContext", { status, rules, contracts });
}

export function attachContext(task, context) {
  const { prompt, spec } = task;
  Object.assign(task, verdict("withSpec", { prompt, spec, context }));
}
