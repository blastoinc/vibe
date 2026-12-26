import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ask, catalog, each, holds, verdict } from "../blasto/facts.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { openStore, sessionUser } from "./accounts.mjs";
import { readOnly, ssoEnabled } from "./core-sso.mjs";
import { atomicWrite } from "./migrations.mjs";
import { redactContext, scrubMemory } from "./context-redaction.mjs";
import { parseMemoryImport } from "./memory-import.mjs";
import { selectContextPrompt } from "./context-prompt.mjs";
export { formatContextPrompt } from "./context-prompt.mjs";

export const api_version = "2026-12-22";
const service = "vibe";
const org_id = "default";
const policy = catalog("contextPolicy");
const limits = policy.import;
const peers = policy.peers;
const peerFields = peers.map(name => name + "_url");
const emptyPeers = Object.fromEntries(peerFields.map(key => [key, ""]));
const editable = ["category", "content", "confidence", "active", "pinned", "required"];
const learnedFields = [...editable, "source_service", "source_ref"];
const fields = [...learnedFields, "id", "version", "updated_at", "scope", "status", "clear_epoch"];
const defaults = scope => ({ scope, status: "approved", clear_epoch: 0, ...(scope === "global" && { required: false }) });
const sensitive = ({ id, content, source_ref }) => [id, content, source_ref].some(value =>
  typeof value === "string" && redactContext(value, true) !== value);
const wireEntry = row => pick(row, [...fields, "org_id"]);
const record = value => value && typeof value === "object" && !Array.isArray(value);
const digest = value => createHash("sha256").update(value).digest();

// The account server links Core subjects to local accounts. Never use project identity headers here.
const contextActor = account => ({ sub: account.core_sub || account.email, role: account.role });

export function check(condition, message, status = 400, code = "invalid_request") {
  if (!condition) throw Object.assign(new Error(message), { status, code });
}

export function required(value, field) {
  check(typeof value === "string" && value.trim(), "Provide a non-empty " + field + ".");
  return value.trim();
}

function refuse(code) {
  if (code) check(false, t("memory." + code, "en"), policy.errors[code], code);
}

function pick(input, keys) {
  return Object.fromEntries(keys.filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
}

function entryFacts(entry, expected) {
  const { id, content, category, source_service, source_ref, confidence, pinned, active, version, updated_at,
    scope, status, required, clear_epoch } = entry;
  // Only the shape of free text reaches the rules. In particular, a personal note can contain credentials.
  const filled = value => typeof value === "string" && value.trim() ? "text" : "";
  return { id: filled(id), content: filled(content), category, source_service,
    source_ref: typeof source_ref === "string" ? "" : null, confidence, pinned, active, version, updated_at,
    scope, expected, status, required, clear_epoch, secret: expected === "global" && sensitive(entry),
    dated: typeof updated_at === "string" && Number.isFinite(Date.parse(updated_at)) };
}

function validate(entries, expected) {
  for (const problem of each("contextEntry", entries.map(entry => entryFacts(entry, expected)))) {
    if (problem === "secret_detected") refuse(problem);
    check(!problem, problem);
  }
  for (const entry of entries) if (entry.scope === "user") delete entry.required;
  return entries;
}

const clock = ({ version, updated_at, active, pinned, scope, clear_epoch }) =>
  ({ version, time: Date.parse(updated_at), active, pinned, scope, clear_epoch });

function normalized(text) {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function sameContent(row, entry) {
  return row.category === entry.category && normalized(row.content) === normalized(entry.content);
}

function match(rows, entry) {
  return rows.find(row => row.id === entry.id) || rows.find(row => sameContent(row, entry));
}

const memoryKey = row => row.category + "\n" + normalized(row.content);

// Finds the same row as match() without reading every row again for each entry of a large snapshot or import.
class EntryIndex {
  constructor(rows) {
    this.rows = [];
    this.ids = new Map();
    this.keys = new Map();
    for (const row of rows) this.push(row);
  }

  find(entry) { return this.ids.get(entry.id) ?? this.keys.get(memoryKey(entry))?.[0]; }

  push(row) {
    if (!this.ids.has(row.id)) this.ids.set(row.id, this.rows.length);
    this.place(row, this.rows.length);
  }

  // A replacement keeps the id of the row before it.
  replace(at, row) {
    const key = memoryKey(this.rows[at]);
    this.keys.set(key, this.keys.get(key).filter(other => other !== at));
    this.place(row, at);
  }

  place(row, at) {
    const key = memoryKey(row);
    this.rows[at] = row;
    this.keys.set(key, [...this.keys.get(key) ?? [], at].sort((a, b) => a - b));
  }
}

function timestamp(old) {
  return new Date(Math.max(Date.now(), old ? Date.parse(old.updated_at) + 1 : 0)).toISOString();
}

// Read the stream once, before decoding JSON or multipart. An upload allowance
// applies only to the two import operations, never to arbitrary context writes.
export async function readContextBody(request, url) {
  const { kind } = contextRoute(request.method, url);
  const type = request.headers?.["content-type"] ?? "";
  const multipart = kind === "importPreview" && /^multipart\/form-data\b/i.test(type);
  const limit = kind === "importCommit" || kind === "importPreview" ? limits.body : policy.limit;
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += Buffer.byteLength(chunk);
    if (size > limit) refuse("too_large");
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  if (!size) return {};
  const data = Buffer.concat(chunks);
  if (multipart) {
    try {
      const form = await new Response(data, { headers: { "Content-Type": type } }).formData();
      if (form.getAll("file").length !== 1) refuse("invalid_request");
      return Object.fromEntries(form);
    } catch { refuse("invalid_request"); }
  }
  let body;
  try { body = JSON.parse(data.toString()); }
  catch { refuse("invalid_json"); }
  if (!record(body)) refuse("invalid_request");
  return body;
}

function reviewImport(parsed, scope, entries) {
  const { source, format_detected, rows } = parsed;
  const matches = new Map(entries.map(row => [memoryKey(row), row]).reverse());
  const counts = { new: 0, duplicate: 0, forgotten_before: 0, secret_removed: 0, dropped_secret: 0, skipped: parsed.skipped };
  const candidates = rows.map(row => {
    const remember = row.conversation && /\bremember\s+that\s+/i.exec(row.content);
    const content = remember ? row.content.slice(remember.index + remember[0].length).trim() : row.content;
    return { row, content, dropped: row.dropped || (!!remember && scrubMemory(content).dropped), remember: !!remember };
  });
  const categories = each("contextImportCategory", candidates.map(({ row, content, remember }) => ({ scope,
    words: normalized(content).slice(0, 32), length: content.length,
    category: row.category, conversation: row.conversation, remember })));
  const known = candidates.flatMap((candidate, i) => categories[i] ? [{ ...candidate, ...JSON.parse(categories[i]) }] : []);
  counts.skipped += candidates.length - known.length;
  known.forEach((candidate, index) => {
    const key = memoryKey(candidate);
    candidate.candidate_id = "c" + (index + 1);
    candidate.old = matches.get(key);
    if (!candidate.old) matches.set(key, { id: candidate.candidate_id });
  });
  const reviews = each("contextImportReview", known.map(({ row, old, dropped }) => ({ scope, fromCompany: row.scope === "global",
    duplicate: !!old, forgotten: old?.active === false, redacted: row.redacted, dropped, contact: row.contact })));
  const items = known.map(({ row, candidate_id, category, content, confidence, old }, index) => {
    const { status, selected, note } = JSON.parse(reviews[index]);
    counts[status]++;
    return { index, candidate_id, category, content, confidence, status, selected, ...(note && { note }),
      ...(row.pinned !== undefined && { pinned: row.pinned }), duplicate_of: old ? redactContext(old.id, true) : null,
      redactions: row.redacted ? [row.contact ? "contact" : "secret"] : [] };
  });
  counts.previously_forgotten = counts.forgotten_before;
  counts.redacted = counts.secret_removed;
  return { source, format_detected, counts, items };
}

function selectedEntries(preview, items, source_ref) {
  const byId = new Map(preview.items.map(item => [item.candidate_id, item]));
  const company = preview.scope === "global";
  const edits = items.map(edit => {
    const index = typeof edit === "number" ? edit : edit?.index;
    const item = index === undefined ? byId.get(edit?.candidate_id) : Number.isInteger(index) && preview.items[index];
    const known = !!item && (edit?.candidate_id === undefined || edit.candidate_id === item.candidate_id);
    const value = edit?.content === undefined ? item?.content : edit.content;
    const category = edit?.category === undefined ? item?.category : edit.category;
    const { content, dropped } = scrubMemory(typeof value === "string" ? value.trim() : "", company, limits.item);
    return { item, category, content, facts: { known, status: item?.status, selected: edit?.selected,
      category: typeof category === "string" ? redactContext(category, true) : null,
      length: content.length, dropped, unsafe: redactContext(content, company) !== content } };
  });
  const select = rows => {
    const answers = each("contextImportSelected", rows.map(row => row.facts));
    return rows.filter((_, i) => answers[i] === "true");
  };
  // Ask again with the repeats marked, because an item counts as used only after a selection of it was accepted.
  const used = new Set();
  const accepted = select(edits);
  for (const { item, facts } of accepted) {
    facts.repeated = used.has(item);
    used.add(item);
  }
  return (used.size === accepted.length ? accepted : select(accepted)).map(({ item, category, content }) => ({
    category, content, source_service: service, source_ref, confidence: item.confidence, ...(item.pinned && { pinned: true }) }));
}

// Previews use the same durable backend as memory, in a separate private document.
class StoredDocument {
  constructor(path, open) {
    this.path = path;
    this.open = open;
  }

  read() {
    return this.path && existsSync(this.path) ? readFileSync(this.path, "utf8") : undefined;
  }

  // Share one versioned database document across overlapping requests. A failed
  // save is reloaded by the database before the next request can use it.
  async ready() {
    if (this.open && !this.document) {
      this.opening ??= Promise.resolve(this.open()).then(document => {
        this.load(document.text);
        document.onRestore(text => this.load(text));
        this.document = document;
      }).finally(() => { this.opening = undefined; });
      await this.opening;
    }
    await this.document?.ready();
    await this.document?.flush();
  }

  write(next) {
    if (this.open) this.document.write(JSON.stringify(next));
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      atomicWrite(this.path, next);
    }
  }
}

class ImportPreviews extends StoredDocument {
  constructor(path, open) {
    super(path, open);
    this.load(this.read());
  }

  load(text) {
    this.records = new Map(Object.entries(text ? JSON.parse(text) : {}));
    this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    if (!this.records.size) return;
    const first = this.records.values().next().value;
    this.timer = setTimeout(() => this.prune().catch(() => {}), Math.max(0, first.expires - Date.now()));
    this.timer.unref?.();
  }

  async persist() {
    this.write(Object.fromEntries(this.records));
    this.schedule();
    await this.document?.flush();
  }

  // An idle Worker can be evicted. Enforce expiry on access even if a timer never ran.
  async prune() {
    const now = Date.now();
    let changed = false;
    for (const [id, preview] of this.records) {
      if (preview.expires <= now) {
        this.records.delete(id);
        changed = true;
      }
    }
    if (changed) await this.persist();
  }
}

// One document per scope. Legacy files are read lazily with defaults and keep their original path.
class ContextDocument extends StoredDocument {
  constructor(path, scope, open, legacyPeers) {
    super(path, open);
    this.scope = scope;
    this.load(this.read(), legacyPeers);
  }

  load(text, legacyPeers) {
    const { scope } = this;
    const data = text ? JSON.parse(text) : {};
    this.state = { revision: 0, auto_learn: scope === "user", clear_epoch: 0, cleared_at: null, ...data,
      entries: (data.entries ?? []).map(row => ({ ...defaults(scope), ...row, scope, pinned: row.active && row.pinned })) };
    if (scope === "global") this.state.peers = { ...emptyPeers, ...pick(data.peers ?? legacyPeers ?? {}, peerFields) };
  }

  save(changes, count) {
    const next = { ...this.state, ...changes, revision: this.state.revision + count };
    this.write(next);
    this.state = next;
  }
}

// Stage both partitions before writing either. Peer revisions are independent, so deltas include tombstones.
function merge(document, scope, entries, epoch = 0, at, actor) {
  const state = document.state;
  const time = typeof at === "string" ? Date.parse(at) : NaN;
  const decision = ask("contextEpoch", { epoch, at, time, dated: Number.isFinite(time),
    old: state.clear_epoch, oldTime: Date.parse(state.cleared_at) });
  if (decision === "invalid_request") refuse(decision);
  const adopt = decision === "adopt";
  const clear_epoch = adopt ? epoch : state.clear_epoch;
  const cleared_at = adopt ? at : state.cleared_at;
  const cutoff = { clear_epoch, cleared_time: Date.parse(cleared_at) };
  const changed = new Set();
  function applyCutoff(rows) {
    const flags = each("contextFlags", rows.map(row => ({ ...cutoff, new: clock(row) })));
    return rows.map((row, i) => ({ ...row, ...JSON.parse(flags[i]) }));
  }
  const live = adopt ? state.entries.filter(row => row.active) : [];
  const cleared = new Map(applyCutoff(live).map((row, i) => [live[i], row]).filter(([, row]) => !row.active));
  for (const row of cleared.values()) {
    changed.add(row.id);
    if (scope === "global") row.updated_by = actor;
  }
  validate([...cleared.values()], scope);
  const index = new EntryIndex(state.entries.map(old => cleared.get(old) ?? old));
  for (const input of entries) check(record(input), "Provide a context entry.");
  const incoming = applyCutoff(validate(entries.map(input => ({ ...defaults(scope), ...pick(input, fields) })), scope));
  // Compare many rows at once. A row that can match a waiting one first lets those settle.
  let waiting = [];
  const names = row => ["id\n" + row.id, memoryKey(row)];
  const taken = new Set();
  function settle() {
    const newer = each("contextNewer", waiting.map(({ row, old }) => ({ ...cutoff, new: clock(row), old: clock(old) })));
    waiting.forEach(({ row, old, at }, i) => {
      if (newer[i] !== "true") return;
      index.replace(at, { ...row, id: old.id });
      changed.add(old.id);
    });
    waiting = [];
    taken.clear();
  }
  for (const row of incoming) {
    if (scope === "global") Object.assign(row, { org_id, updated_by: actor });
    if (names(row).some(name => taken.has(name))) settle();
    const at = index.find(row);
    if (at === undefined) {
      index.push(row);
      changed.add(row.id);
      continue;
    }
    const old = index.rows[at];
    waiting.push({ row, old, at });
    for (const name of [...names(row), ...names(old)]) taken.add(name);
  }
  settle();
  return () => {
    if (adopt || changed.size) document.save({ entries: index.rows, clear_epoch, cleared_at }, changed.size);
    return changed.size;
  };
}

export class SystemContextStore {
  constructor({ filePath, globalFilePath, ownerRef = "owner", actor, sso = !!process.env.CORE_SSO_URL || !!actor,
    serviceTokens = {}, fetchImpl = fetch, directory = filePath && dirname(filePath), openDocument } = {}) {
    this.filePath = filePath;
    this.directory = directory;
    this.openDocument = openDocument;
    this.ownerRef = ownerRef;
    this.actor = actor ?? (sso ? {} : { sub: ownerRef });
    this.sso = sso;
    this.serviceTokens = serviceTokens;
    this.fetchImpl = fetchImpl;
    const owner = new ContextDocument(filePath, "user");
    this.users = new Map([[ownerRef, owner]]);
    // Peer URLs used to live in the standalone owner's file.
    this.global = new ContextDocument(globalFilePath ?? (directory && join(directory, "org_context", org_id + ".json")), "global",
      openDocument && (() => openDocument("system-context-global:" + org_id)), owner.state.peers);
  }

  // The anonymous loopback owner's file is never an account's personal document.
  forAccounts() {
    return Object.assign(Object.create(this), { users: new Map(), actor: {}, sso: true, ownerRef: undefined });
  }

  // Server-only view. Neither body fields nor identity headers create a signed-in user.
  forUser({ sub, role }) {
    return Object.assign(Object.create(this), { actor: { sub, role }, sso: true });
  }

  personal(sub = this.actor.sub) {
    if (!this.users.has(sub)) {
      const hash = digest(sub).toString("hex");
      const path = this.directory && join(this.directory, "users", hash, "system_context.json");
      // The SQL document name is limited to 64 characters.
      this.users.set(sub, new ContextDocument(path, "user",
        this.openDocument && (() => this.openDocument("system-context:" + hash.slice(0, 48)))));
    }
    return this.users.get(sub);
  }

  async previews() {
    const owner = this.personal();
    owner.previews ??= new ImportPreviews(owner.path && owner.path + ".imports",
      this.openDocument && (() => this.openDocument("memory-import:" + digest(this.actor.sub).toString("hex").slice(0, 48))));
    await owner.previews.ready();
    await owner.previews.prune();
    return owner.previews;
  }

  async importPreview({ text, file, source, format = source ?? "auto", scope = "user" }) {
    const extension = typeof file?.name === "string" ? file.name.match(/\.([a-z]+)$/i)?.[1].toLowerCase() : undefined;
    const upload = typeof file?.arrayBuffer === "function";
    this.authorize("importPreview", scope, { format: typeof format === "string" ? redactContext(format, true) : null,
      extension, file: upload, text: typeof text === "string" && !!text.trim(), invalid: file !== undefined && !upload });
    let parsed;
    try { parsed = await parseMemoryImport({ text, file, format, scope }, limits); }
    catch (error) { refuse(error.code === "too_large" ? "too_large" : "invalid_request"); }
    const { entries } = scope === "global" ? this.global.state : this.state;
    const result = reviewImport(parsed, scope, entries);
    const previews = await this.previews();
    const preview_id = "imp_" + randomUUID();
    const expires = Date.now() + limits.ttl;
    previews.records.set(preview_id, { scope, expires, source: result.source, items: result.items });
    await previews.persist();
    // Also support clients using the original candidate_id vocabulary.
    const candidates = result.items.map(row => row.status === "forgotten_before"
      ? { ...row, status: "previously_forgotten" } : row);
    return { ...this.info(scope), preview_id, expires_at: new Date(expires).toISOString(), ...result, candidates };
  }

  async importCommit({ preview_id = "", items = [], sync = true, scope = "user" }) {
    this.authorize("import", scope);
    const previews = await this.previews();
    const preview = previews.records.get(preview_id);
    const { imports = {} } = (scope === "global" ? this.global : this.personal()).state;
    this.authorize("importCommit", scope, { owned: preview?.scope === scope,
      current: preview?.expires > Date.now() && !Object.hasOwn(imports, preview_id),
      sync, invalid: !Array.isArray(items), oversized: items?.length > limits.rows });
    const entries = selectedEntries(preview, items, "import:" + preview.source + ":" + preview_id);
    // Claim synchronously so two overlapping commits cannot consume the same review.
    const learned = this.importEntries(scope, entries, preview_id, preview.expires);
    previews.records.delete(preview_id);
    try { await this.flush(); }
    catch (error) {
      previews.records.set(preview_id, preview);
      throw error;
    }
    // The memory now holds the marker of this import. A preview that could not be removed stays unusable until it expires.
    await previews.persist().catch(() => {});
    const imported_count = learned.filter(row => row.version === 1).length;
    const merged_count = entries.length - imported_count;
    const { peer_status, unsupported_scopes } = sync && learned.length
      ? await this.syncWithPeers(this.fetchImpl, scope, true, true) : { peer_status: {}, unsupported_scopes: [] };
    return { ...this.info(scope), imported_count, merged_count, skipped_count: items.length - entries.length, peers: peer_status, peer_status, unsupported_scopes };
  }

  // Save the entries together with a marker of their preview, so a crash cannot leave a spent preview usable.
  importEntries(scope, values, preview_id, expires) {
    this.authorize("learn", scope, { explicit: true, source_service: service, secret: scope === "global" && values.some(sensitive) });
    const document = scope === "global" ? this.global : this.personal();
    const { entries, imports = {}, auto_learn: enabled, clear_epoch: epoch } = document.state;
    const index = new EntryIndex(entries);
    // Edits can make two items equal. The later one adds to the earlier one.
    const unique = new Map();
    for (const row of values) unique.set(memoryKey(row), { ...unique.get(memoryKey(row)), ...row });
    const changes = Array.from(unique.values(), row => {
      const at = index.find(row);
      return { at, old: index.rows[at], values: row };
    });
    const learned = this.edits("learn", scope, changes, { explicit: true, enabled, epoch });
    learned.forEach((row, i) => changes[i].old ? index.replace(changes[i].at, row) : index.push(row));
    const current = Object.entries(imports).filter(([, time]) => time > Date.now());
    if (learned.length) {
      document.save({ entries: index.rows, imports: Object.fromEntries([...current, [preview_id, expires]]) }, learned.length);
    }
    return learned;
  }

  async flush(sub = this.actor.sub) {
    await Promise.all([this.global.document?.flush(), this.users.get(sub)?.document?.flush()]);
  }

  enableAutoSync(waitUntil) {
    this.waitUntil = waitUntil;
    this.pending = new Set();
  }

  // Coalesce a burst per document. A peer merge never schedules another exchange.
  save(scope, changes, count) {
    const document = scope === "global" ? this.global : this.personal();
    document.save(changes, count);
    if (!this.pending || this.pending.has(document) || !peerFields.some(key => this.global.state.peers[key])) return;
    this.pending.add(document);
    const sync = new Promise(resolve => setTimeout(resolve, policy.debounceMs)).then(async () => {
      this.pending.delete(document);
      await this.flush();
      await this.syncWithPeers(this.fetchImpl, scope, false, true);
      await this.flush();
    }).catch(() => {}); // Local commits stand. The next exchange retries the full snapshot.
    this.waitUntil?.(sync);
  }

  get state() { return this.personal().state; }
  get revision() { return this.state.revision; }
  get admin() { return holds("globalContextAdmin", { sso: this.sso, role: this.actor.role }); }

  authorize(action, scope, facts = {}) {
    refuse(ask("contextRequest", { action, scope, signedIn: !!this.actor.sub, admin: this.admin, sso: this.sso, ...facts }));
  }

  info(scope, user = this.personal()) {
    const company = this.global.state;
    const { revision, clear_epoch = 0, cleared_at = null } = user?.state ?? {};
    return { scope, can_edit_global: this.admin, capabilities: policy.capabilities,
      revision: scope === "global" ? company.revision : revision, clear_epoch, cleared_at,
      global_revision: company.revision, global_clear_epoch: company.clear_epoch, global_cleared_at: company.cleared_at,
      global_auto_learn: company.auto_learn };
  }

  token(name) {
    const key = name + "_token";
    return this.serviceTokens[key]?.token || this.global.state.peer_tokens?.[key];
  }

  preferences() {
    return { auto_learn: this.state.auto_learn, peers: { ...this.global.state.peers },
      peer_auth: Object.fromEntries(peers.map(name => [name, !!this.token(name)])) };
  }

  list({ scope = "user", category, source_service, pinned, q = "", include_forgotten, include_inactive, include_suggested } = {}) {
    this.authorize("list", scope, { source_service, pinned });
    const admin = this.admin;
    const enabled = flag => flag === "true" || flag === true;
    const inactive = enabled(include_forgotten) || enabled(include_inactive);
    const suggested = enabled(include_suggested);
    const query = normalized(q);
    const rows = ["global", "user"].filter(tier => scope === "all" || scope === tier)
      .flatMap(tier => tier === "global" ? this.global.state.entries : this.state.entries);
    const visible = each("contextVisible", rows.map(row => ({ active: row.active, pinned: row.pinned, status: row.status,
      matches: (!category || category === row.category) && (!source_service || source_service === row.source_service) &&
        normalized(row.content).includes(query), admin, inactive, suggested, pin: pinned })));
    const entries = rows.filter((_, index) => visible[index] === "true").map(row => {
      const entry = pick(row, fields);
      if (row.scope === "global") Object.assign(entry, { org_id, ...(admin && { updated_by: row.updated_by }) });
      return entry;
    });
    return { ...this.info(scope), ...this.preferences(), service, multi_user: !!this.multiUser, entries };
  }

  settings(body) {
    const shared = ["global_auto_learn", "peers", "peer_tokens", ...peerFields].some(key => Object.hasOwn(body, key));
    const invalid = ["peers", "peer_tokens"].some(key => Object.hasOwn(body, key) && !record(body[key]));
    this.authorize("settings", "user", { shared, invalid, auto_learn: body.auto_learn, global_auto_learn: body.global_auto_learn });
    const company = this.global.state;
    const next = { ...company.peers };
    const peer_tokens = { ...company.peer_tokens };
    for (const name of peers) {
      const key = name + "_url";
      const value = Object.hasOwn(body, key) ? body[key] : body.peers?.[key];
      const field = name + "_token";
      const token = body.peer_tokens?.[field];
      if (value !== undefined || token !== undefined) {
        const url = typeof value === "string" && URL.canParse(value) && new URL(value);
        // Never pass userinfo, path, query, fragment or a token to the rules.
        const prefix = typeof value === "string" && value.match(/^[a-z]+:\/\//i)?.[0];
        if (!holds("contextPeer", { value: value === undefined || value === "" ? "" : prefix || null, parses: !!url,
          credentials: !!(url.username || url.password), suffix: /[?#]/.test(value),
          invalidToken: token !== undefined && (typeof token !== "string" || /[^!-~]/.test(token)) })) refuse("invalid_request");
        if (value !== undefined) next[key] = value.replace(/\/+$/, "");
      }
      if (token === undefined) continue;
      if (token) peer_tokens[field] = token;
      else delete peer_tokens[field];
    }
    if (shared) this.global.save({ peers: next, peer_tokens, auto_learn: body.global_auto_learn ?? company.auto_learn }, 1);
    if (body.auto_learn !== undefined) this.personal().save({ auto_learn: body.auto_learn }, 1);
    return { ...this.info("user"), ...this.preferences() };
  }

  edits(action, scope, changes, { explicit, at, epoch, enabled, forgotten, suggested } = {}) {
    const plans = each("contextEdit", changes.map(({ old, values }) => ({ action, scope, explicit, enabled, forgotten, suggested,
      old: old && pick(old, ["active", "pinned", "status", "version"]), active: values.active, pinned: values.pinned })));
    const rows = changes.map(({ old, values }, i) => {
      const plan = JSON.parse(plans[i]);
      return plan.skip ? undefined : { ...defaults(scope), source_service: service, source_ref: "", confidence: 1,
        ...old, ...values, ...plan, id: old?.id ?? values.id ?? randomUUID(), clear_epoch: epoch, updated_at: at ?? timestamp(old),
        ...(scope === "global" && { org_id, updated_by: this.actor.sub }) };
    });
    validate(rows.filter(Boolean), scope);
    return rows;
  }

  edit(action, scope, old, values, options) {
    return this.edits(action, scope, [{ old, values }], options)[0];
  }

  learn({ scope, entry, entries = [], explicit, required: rule, source_service }) {
    const batch = Array.isArray(entries) ? (entry === undefined ? entries : [entry, ...entries]) : [];
    const company = batch.some(row => row?.scope === "global");
    const decided = ask("contextLearnScope", { scoped: scope !== undefined, company });
    const inferred = decided !== "stated";
    if (inferred) scope = decided;
    this.authorize("learn", scope, { required: rule, explicit, source_service, shared: company,
      secret: scope === "global" && batch.some(row => record(row) && sensitive(row)), invalid: !Array.isArray(entries) });
    const document = scope === "global" ? this.global : this.personal();
    const { auto_learn: enabled, clear_epoch: epoch } = document.state;
    // A suggestion never changes how the other entries of its batch are handled.
    const off = [false, true].map(suggested => !!verdict("contextEdit", { action: "learn", scope, enabled, explicit, suggested }).skip);
    const disabled = row => off[Number(row?.status === "suggested")];
    const rows = [...document.state.entries];
    const learned = [];
    for (const input of batch) {
      check(record(input), "Provide a context entry.");
      this.authorize("learn", scope, { pinned: input.pinned, required: input.required, source_service: input.source_service,
        status: input.status, active: input.active, clear_epoch: input.clear_epoch,
        invalid: (input.scope ?? (inferred ? "user" : scope)) !== scope || input.scope === null });
      if (disabled(input)) continue;
      const values = pick(input, [...learnedFields, "id"]);
      if (rule !== undefined && values.required === undefined) values.required = rule;
      const byId = rows.find(row => row.id === input.id);
      values.content = required(Object.hasOwn(input, "content") ? input.content : byId?.content, "content");
      const old = byId || match(rows, values);
      const candidate = { category: values.category ?? old?.category, content: values.content };
      const forgotten = rows.some(row => !row.active && sameContent(row, candidate));
      const row = this.edit("learn", scope, old, values, { explicit, enabled, epoch, forgotten, suggested: input.status === "suggested" });
      if (!row) continue;
      if (old) rows[rows.indexOf(old)] = row;
      else rows.push(row);
      learned.push(row);
    }
    if (batch.length ? batch.every(disabled) : off[0]) return { ...this.info(scope), skipped: true, learned: [] };
    if (learned.length) this.save(scope, { entries: rows }, learned.length);
    return { ...this.info(scope), learned, entries: this.list({ scope }).entries };
  }

  update(id, body, forget = false, scope = "user", pin = false) {
    const action = forget ? "forget" : pin ? "pin" : "update";
    const values = pick(body, forget ? [] : pin ? ["pinned"] : editable);
    this.authorize(action, scope, { pinned: values.pinned, required: values.required,
      active: values.active });
    const document = scope === "global" ? this.global : this.personal();
    const rows = [...document.state.entries];
    const old = rows.find(row => row.id === id);
    if (!old) refuse("not_found");
    check(pin || forget || Object.keys(values).length, "Provide an editable field.");
    const entry = this.edit(action, scope, old, values, { epoch: document.state.clear_epoch });
    rows[rows.indexOf(old)] = entry;
    this.save(scope, { entries: rows }, 1);
    return { ...this.info(scope), entry, ...(forget && { forgotten: true }) };
  }

  approve({ ids }) {
    this.authorize("approve", "global", { invalid: !Array.isArray(ids) || !ids.length ||
      ids.some(id => typeof id !== "string" || !id.trim()) });
    const selected = new Set(ids);
    const approved = [];
    const entries = this.global.state.entries.map(old => {
      if (!selected.has(old.id)) return old;
      const row = this.edit("approve", "global", old, {}, { epoch: this.global.state.clear_epoch });
      if (row) approved.push(row);
      return row ?? old;
    });
    if (approved.length) this.save("global", { entries }, approved.length);
    return { ...this.info("global"), approved };
  }

  async clear({ scope = "user", confirm, disable_auto_learn } = {}) {
    this.authorize("clear", scope, { confirm, disable_auto_learn });
    const document = scope === "global" ? this.global : this.personal();
    const clear_epoch = document.state.clear_epoch + 1;
    const cleared_at = new Date().toISOString();
    const rows = this.edits("clear", scope, document.state.entries.map(old => ({ old, values: {} })), { epoch: clear_epoch, at: cleared_at });
    const entries = document.state.entries.map((old, i) => rows[i] ?? old);
    const cleared_count = rows.filter(Boolean).length;
    document.save({ entries, clear_epoch, cleared_at, ...(disable_auto_learn && { auto_learn: false }) }, cleared_count);
    await this.flush();
    const { peer_status, unsupported_scopes } = await this.syncWithPeers(this.fetchImpl, scope, true);
    return { ...this.info(scope), auto_learn: this.state.auto_learn, cleared_count, peer_status, unsupported_scopes };
  }

  export({ scope = "user", format = "json", include_inactive, include_forgotten } = {}) {
    this.authorize("export", scope, { format });
    const entries = this.list({ scope, include_inactive, include_forgotten }).entries.map(row => {
      const entry = wireEntry(row);
      for (const key of ["id", "content", "source_ref"]) entry[key] = redactContext(entry[key], row.scope === "global");
      if (entry.content !== row.content && !/[\p{L}\p{N}]/u.test(entry.content.replaceAll("[REDACTED]", ""))) {
        entry.dropped_secret = true;
      }
      return entry;
    });
    const data = format === "markdown" ? { markdown: entries.map(row =>
      "- [" + row.scope + ", " + row.category + "] " + row.content).join("\n") } : { entries };
    return { ...this.info(scope), format, ...data };
  }

  // Service credentials are scoped to this installation. Caller-supplied roles and owner flags are ignored.
  authenticate(authorization) {
    const bearer = authorization?.match(/^Bearer (.+)$/i)?.[1];
    if (!bearer) return;
    const hash = digest(bearer);
    for (const name of peers) {
      const token = this.token(name);
      if (token && timingSafeEqual(hash, digest(token))) {
        const issued = this.serviceTokens[name + "_token"];
        return { name, owner: !!issued?.token && issued.owner === true };
      }
    }
  }

  syncPlan(body, peer, remote) {
    const { entries = [], global_entries = [], user_ref } = body;
    const mixed = Array.isArray(entries) && entries.some(row => row?.scope === "global");
    const company = mixed || ["global_entries", "global_clear_epoch", "global_cleared_at"].some(k => Object.hasOwn(body, k));
    const personal = Array.isArray(entries) && entries.some(row => row?.scope !== "global") ||
      Object.hasOwn(body, "clear_epoch") || Object.hasOwn(body, "cleared_at");
    const hasRef = typeof user_ref === "string" && !!user_ref.trim();
    const snapshot = company || personal || Object.hasOwn(body, "source_service") || Object.hasOwn(body, "entries");
    const { scope, target, push } = verdict("contextSyncPlan", { scope: body.scope, company, personal,
      hasRef, peer: !!peer, remote, snapshot });
    this.authorize("sync", scope, { revision: body.revision, global_revision: body.global_revision,
      source_service: body.source_service, peer: !!peer, ownerPeer: peer?.owner && !!this.ownerRef,
      hasRef, personal: scope !== "global", sameOrg: body.org_id === org_id,
      wrongOrg: body.org_id !== undefined && body.org_id !== org_id, untrusted: remote && !peer,
      invalid: !Array.isArray(entries) || !Array.isArray(global_entries) || (peer && user_ref !== undefined && !hasRef) });
    const sub = { subject: user_ref, owner: this.ownerRef, session: this.actor.sub }[target];
    return { sub, scope, push };
  }

  sync(body = {}, { peer, remote = false, exchange = false } = {}) {
    const { entries = [], global_entries = [] } = body;
    const { sub, scope, push } = this.syncPlan(body, peer, remote);
    const user = sub ? this.personal(sub) : null;
    const actor = peer ? "peer:" + peer.name : sub;
    const applyUser = scope !== "global" && merge(user, "user", entries.filter(row => row?.scope !== "global"),
      body.clear_epoch, body.cleared_at, actor);
    const applyGlobal = scope !== "user" && merge(this.global, "global",
      [...global_entries, ...entries.filter(row => row?.scope === "global")], body.global_clear_epoch, body.global_cleared_at, actor);
    const merged_count = (applyUser ? applyUser() : 0) + (applyGlobal ? applyGlobal() : 0);
    const response = status => {
      const rows = applyUser ? user.state.entries : [];
      const global = this.global.state.entries;
      return { ...this.info(scope, user), service, merged_count, entries: rows, delta: rows, unsupported_scopes: [],
        ...(peer && { can_edit_global: false }), ...(applyUser && { user_ref: sub }),
        ...(applyGlobal && { org_id, global_entries: peer ? global.map(wireEntry) : global }), ...status };
    };
    return exchange && push ? this.syncWithPeers(this.fetchImpl, scope).then(response) : response();
  }

  async syncWithPeers(fetchImpl = this.fetchImpl, scope = "all", pushOnly = false, automatic = false) {
    const peer_status = {};
    const unsupported = new Set();
    let merged_count = 0;
    for (const name of peers) {
      const url = this.global.state.peers[name + "_url"];
      if (!url) continue;
      const token = this.token(name);
      const address = URL.parse(url);
      if (!address) {
        peer_status[name] = { ok: false, unsupported_scopes: [] };
        continue;
      }
      const { protocol, hostname } = address;
      const { personal: user, company: global, unsupported: missingGlobal } = verdict("contextOutbound", {
        scope, automatic, name, token: !!token, admin: this.admin, owner: this.actor.sub === this.ownerRef, https: protocol === "https:",
        loopback: ["localhost", "127.0.0.1", "[::1]"].includes(hostname),
      });
      const payload = { source_service: service, scope: global ? scope : "user",
        revision: user ? this.revision : this.global.state.revision };
      const headers = { "Content-Type": "application/json", "X-Blasto-Surface": service };
      if (token) {
        headers.Authorization = "Bearer " + token;
        payload.org_id = org_id;
      }
      if (user) Object.assign(payload, { entries: this.state.entries, user_ref: this.actor.sub,
        clear_epoch: this.state.clear_epoch, cleared_at: this.state.cleared_at });
      if (global) Object.assign(payload, { org_id, global_entries: this.global.state.entries.map(wireEntry),
        global_clear_epoch: this.global.state.clear_epoch, global_cleared_at: this.global.state.cleared_at });
      if (!global && !user) {
        peer_status[name] = { ok: false, unsupported_scopes: missingGlobal ? ["global"] : [] };
        if (missingGlobal) unsupported.add("global");
        continue;
      }
      try {
        const response = await fetchImpl(url + "/api/context/system/sync", { method: "POST", headers,
          redirect: "error", signal: AbortSignal.timeout(5000), body: JSON.stringify(payload) });
        if (!response.ok) refuse("sync_failed");
        const data = await response.json();
        const entries = data?.entries ?? data?.delta;
        const decision = ask("contextPeerReply", { ok: data?.ok, personal: user, company: global,
          rows: Array.isArray(entries) && entries.every(row => row?.scope !== "global"),
          wrongUser: data?.user_ref !== undefined && data.user_ref !== this.actor.sub,
          supports: Array.isArray(data?.global_entries) || data?.capabilities?.includes("context_global"),
          unsupported: data?.unsupported_scopes?.includes("global"), sameOrg: data?.org_id === org_id });
        if (decision === "failed") refuse("sync_failed");
        const supported = decision === "global";
        const missing = missingGlobal || (global && !supported) ? ["global"] : [];
        if (missing.length) unsupported.add("global");
        if (!pushOnly && (user || supported)) {
          const reply = { ...(user && { user_ref: this.actor.sub, entries,
            clear_epoch: data.clear_epoch ?? 0, cleared_at: data.cleared_at }),
            ...(supported && { org_id: data.org_id, global_entries: data.global_entries ?? [],
              global_clear_epoch: data.global_clear_epoch ?? 0, global_cleared_at: data.global_cleared_at }) };
          merged_count += this.sync(reply, { peer: token ? { name } : undefined, remote: true }).merged_count;
        }
        peer_status[name] = { ok: true, unsupported_scopes: missing };
      } catch {
        // A failed peer cannot undo a local clear. Never echo remote messages, URLs or credentials.
        peer_status[name] = { ok: false, unsupported_scopes: [] };
      }
    }
    return { merged_count, revision: scope === "global" ? this.global.state.revision : this.revision,
      peer_status, unsupported_scopes: [...unsupported] };
  }
}

// Resolve a fresh identity for every request. A mobile session Bearer has the
// same restrictions as a browser cookie. Only a peer can choose a user_ref.
export function contextCaller(store, { env, database, send, passes, standalone = false, visitor, waitUntil }) {
  store.enableAutoSync(waitUntil);
  const signedIn = store.forAccounts();
  return async (request, area, expected) => {
    const db = await openStore(database, env);
    const { users } = db.state;
    const managed = holds("contextAccounts", { hosted: !standalone && !visitor, sso: ssoEnabled(env), accounts: !!users.length });
    const headers = new Headers(request.headers);
    const user = managed && await sessionUser(headers, db, env, send, passes);
    const authorization = user ? undefined : headers.get("authorization");
    const scoped = managed ? signedIn.forUser(user ? contextActor(user) : {}) : visitor?.(headers) ?? store;
    scoped.multiUser = users.length > 1;
    await scoped.global.ready();
    const peer = scoped.authenticate(authorization);
    const write = request.method !== "GET";
    scoped.authorize(peer && area === "context/system" ? "sync" : "session", "user", {
      peer: !!peer, badToken: !!authorization && !peer, readOnly: write && !!user && readOnly(user, env),
      crossSite: write && !holds("sameOrigin", { site: headers.get("sec-fetch-site"),
        origin: headers.get("origin") || undefined, expected }),
    });
    if (managed && (user || peer?.owner)) {
      const owner = (user ? [user] : users).find(({ role }) => holds("accountAdmin", { role, sso: false }));
      if (owner) scoped.ownerRef = contextActor(owner).sub;
    }
    return { scoped, authorization, key: managed ? scoped.actor.sub : scoped };
  };
}

// Match the encoded path and decode only the segment that can name an entry.
function contextRoute(method, { pathname }) {
  const segment = pathname.split("/")[4];
  return verdict("systemContextRoute", { method, path: pathname, id: segment && decodeURIComponent(segment) });
}

export function handleSystemContext(store, method, url, body = {}, { authorization, remote } = {}) {
  const { kind, id } = contextRoute(method, url);
  const query = Object.fromEntries(url.searchParams);
  const peer = store.authenticate(authorization);
  if (authorization) store.authorize(kind, "user", { badToken: !peer, peer: !!peer });
  const run = () => dispatch(store, kind, id, query, body, peer, remote);
  return withDocuments(store, peer ? store.syncPlan(body, peer, remote).sub : store.actor.sub, run);
}

// Database documents load before the work and are saved before the answer.
export async function withDocuments(store, sub, run) {
  if (!store.openDocument) return run();
  if (sub) await store.personal(sub).ready();
  const result = await run();
  await store.flush(sub);
  return result;
}

function dispatch(store, kind, id, query, body, peer, remote) {
  if (kind === "list") {
    const result = store.list(query);
    // An interview in the page gets the same selection as one on the server.
    return query.include_prompt === "true" ? { ...result, prompt: selectContextPrompt(result.entries) } : result;
  }
  if (kind === "export") return store.export(query);
  if (kind === "learn") return store.learn(body);
  if (kind === "settings") return store.settings(body);
  if (kind === "clear") return store.clear(body);
  if (kind === "approve") return store.approve(body);
  if (kind === "sync") return store.sync(body, { peer, remote, exchange: true });
  if (kind === "importCommit" || kind === "importPreview") {
    const request = { scope: query.scope, ...body };
    return kind === "importPreview" ? store.importPreview(request) : store.importCommit(request);
  }
  if (kind) return store.update(id, body, kind === "forget", query.scope, kind === "pin");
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
