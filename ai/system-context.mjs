import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export const api_version = "2026-12-22";
const categories = ["background", "interest", "preference", "convention", "project_learning", "goal"];
const services = ["core", "vibe", "bots", "vibe-mobile", "bots-mobile", "vibe-app", "bots-app"];
const peers = { core_url: "", vibe_url: "", bots_url: "" };
const service = "vibe";

export function check(condition, message, status = 400, code = "invalid_request") {
  if (!condition) throw Object.assign(new Error(message), { status, code });
}

export function required(value, field) {
  check(typeof value === "string" && value.trim(), "Provide a non-empty " + field + ".");
  return value.trim();
}

function validate(entry) {
  required(entry.id, "id");
  required(entry.content, "content");
  check(categories.includes(entry.category), "Unknown context category.");
  check(services.includes(entry.source_service) && typeof entry.source_ref === "string", "Invalid source.");
  check(Number.isFinite(entry.confidence) && entry.confidence >= 0 && entry.confidence <= 1,
    "Confidence must be between 0 and 1.");
  check(typeof entry.pinned === "boolean" && typeof entry.active === "boolean", "Use boolean flags.");
  check(Number.isSafeInteger(entry.version) && entry.version >= 1, "Invalid entry version.");
  check(typeof entry.updated_at === "string" && /^\d{4}-\d\d-\d\dT.*Z$/.test(entry.updated_at) &&
    Number.isFinite(Date.parse(entry.updated_at)), "Use a UTC timestamp.");
  return entry;
}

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
      check(value === "" || (typeof value === "string" && URL.canParse(value) &&
        /^https?:\/\//i.test(value) && !/[?#]/.test(value) && !new URL(value).username &&
        !new URL(value).password), "Use an HTTP or HTTPS peer URL.");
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
        // Version orders edits. At equal clocks a forget wins, then a pin.
        const order = row.version - old.version || Date.parse(row.updated_at) - Date.parse(old.updated_at) ||
          Number(old.active) - Number(row.active) || Number(row.pinned) - Number(old.pinned);
        if (order <= 0) continue;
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
  const path = url.pathname.slice("/api/context/system".length);
  if (!path && method === "GET") return store.list(Object.fromEntries(url.searchParams));
  if (path === "/learn" && method === "POST") return store.learn(body);
  if (path === "/settings" && method === "PUT") return store.settings(body);
  if (path === "/sync" && method === "POST") return store.sync(body);
  if (/^\/[^/]+$/.test(path) && ["PATCH", "DELETE"].includes(method)) {
    return store.update(decodeURIComponent(path.slice(1)), body, method === "DELETE");
  }
}
