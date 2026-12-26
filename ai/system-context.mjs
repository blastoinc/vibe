import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ask, catalog, each, holds, verdict } from "../blasto/facts.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { atomicWrite } from "./migrations.mjs";
import { redactContext } from "./context-redaction.mjs";
export { formatContextPrompt } from "./context-prompt.mjs";

export const api_version = "2026-12-22";
const service = "vibe";
const org_id = "default";
const policy = catalog("contextPolicy");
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

function validate(entry, expected) {
  const { id, content, category, source_service, source_ref, confidence, pinned, active, version, updated_at,
    scope, status, required, clear_epoch } = entry;
  // Only the shape of free text reaches the rules. In particular, a personal note can contain credentials.
  const filled = value => typeof value === "string" && value.trim() ? "text" : "";
  const secret = expected === "global" && sensitive(entry);
  const problem = ask("contextEntry", { id: filled(id), content: filled(content), category, source_service,
    source_ref: typeof source_ref === "string" ? "" : null, confidence, pinned, active, version, updated_at,
    scope, expected, status, required, clear_epoch, secret, dated: typeof updated_at === "string" && Number.isFinite(Date.parse(updated_at)) });
  if (problem === "secret_detected") refuse(problem);
  check(!problem, problem);
  if (scope === "user") delete entry.required;
  return entry;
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

function timestamp(old) {
  return new Date(Math.max(Date.now(), old ? Date.parse(old.updated_at) + 1 : 0)).toISOString();
}

// One document per scope. Legacy files are read lazily with defaults and keep their original path.
class ContextDocument {
  constructor(path, scope) {
    this.path = path;
    const data = path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    this.state = { revision: 0, auto_learn: scope === "user", clear_epoch: 0, cleared_at: null, ...data,
      entries: (data.entries ?? []).map(row => ({ ...defaults(scope), ...row, scope, pinned: row.active && row.pinned })) };
  }

  save(changes, count) {
    const next = { ...this.state, ...changes, revision: this.state.revision + count };
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      atomicWrite(this.path, next);
    }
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
  function applyCutoff(row) {
    const flags = verdict("contextFlags", { ...cutoff, new: clock(row) });
    return { ...row, ...flags };
  }
  const rows = state.entries.map(old => {
    if (!adopt || !old.active) return old;
    const row = applyCutoff(old);
    if (row.active) return old;
    changed.add(row.id);
    if (scope === "global") row.updated_by = actor;
    return validate(row, scope);
  });
  for (const input of entries) {
    check(record(input), "Provide a context entry.");
    const row = applyCutoff(validate({ ...defaults(scope), ...pick(input, fields) }, scope));
    const old = match(rows, row);
    if (scope === "global") Object.assign(row, { org_id, updated_by: actor });
    if (old) {
      if (!holds("contextNewer", { ...cutoff, new: clock(row), old: clock(old) })) continue;
      row.id = old.id;
      rows[rows.indexOf(old)] = row;
    } else rows.push(row);
    changed.add(row.id);
  }
  return () => {
    if (adopt || changed.size) document.save({ entries: rows, clear_epoch, cleared_at }, changed.size);
    return changed.size;
  };
}

export class SystemContextStore {
  constructor({ filePath, globalFilePath, ownerRef = "owner", actor, sso = !!process.env.CORE_SSO_URL || !!actor,
    serviceTokens = {}, fetchImpl = fetch } = {}) {
    this.filePath = filePath;
    this.ownerRef = ownerRef;
    this.actor = actor ?? (sso ? {} : { sub: ownerRef });
    this.sso = sso;
    this.serviceTokens = serviceTokens;
    this.fetchImpl = fetchImpl;
    const owner = new ContextDocument(filePath, "user");
    this.users = new Map([[ownerRef, owner]]);
    this.global = new ContextDocument(globalFilePath ?? (filePath && join(dirname(filePath), "org_context", org_id + ".json")), "global");
    // Peer URLs used to live in the standalone owner's file.
    this.global.state.peers = { ...emptyPeers, ...pick(this.global.state.peers ?? owner.state.peers ?? {}, peerFields) };
  }

  // Server-only view. Neither body fields nor identity headers create a signed-in user.
  forUser({ sub, role }) {
    return Object.assign(Object.create(this), { actor: { sub, role }, sso: true });
  }

  personal(sub = this.actor.sub) {
    if (!this.users.has(sub)) {
      const path = this.filePath && join(dirname(this.filePath), "users", digest(sub).toString("hex"), "system_context.json");
      this.users.set(sub, new ContextDocument(path, "user"));
    }
    return this.users.get(sub);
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
    return { ...this.info(scope), ...this.preferences(), service, entries };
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

  edit(action, scope, old, values, { explicit, at, epoch, enabled, forgotten, suggested } = {}) {
    const plan = verdict("contextEdit", { action, scope, explicit, enabled, forgotten, suggested,
      old: old && pick(old, ["active", "pinned", "status", "version"]), active: values.active, pinned: values.pinned });
    if (plan.skip) return;
    return validate({ ...defaults(scope), source_service: service, source_ref: "", confidence: 1,
      ...old, ...values, ...plan, id: old?.id ?? values.id ?? randomUUID(), clear_epoch: epoch, updated_at: at ?? timestamp(old),
      ...(scope === "global" && { org_id, updated_by: this.actor.sub }) }, scope);
  }

  learn({ scope, entry, entries = [], explicit, required: rule, source_service }) {
    const batch = Array.isArray(entries) ? (entry === undefined ? entries : [entry, ...entries]) : [];
    const company = batch.some(row => row?.scope === "global");
    const inferred = scope === undefined;
    if (inferred) scope = company ? "global" : "user";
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
    if (learned.length) document.save({ entries: rows }, learned.length);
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
    document.save({ entries: rows }, 1);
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
    if (approved.length) this.global.save({ entries }, approved.length);
    return { ...this.info("global"), approved };
  }

  async clear({ scope = "user", confirm, disable_auto_learn } = {}) {
    this.authorize("clear", scope, { confirm, disable_auto_learn });
    const document = scope === "global" ? this.global : this.personal();
    const clear_epoch = document.state.clear_epoch + 1;
    const cleared_at = new Date().toISOString();
    let cleared_count = 0;
    const entries = document.state.entries.map(old => {
      const row = this.edit("clear", scope, old, {}, { epoch: clear_epoch, at: cleared_at });
      if (row) cleared_count++;
      return row ?? old;
    });
    document.save({ entries, clear_epoch, cleared_at, ...(disable_auto_learn && { auto_learn: false }) }, cleared_count);
    const { peer_status, unsupported_scopes } = await this.syncWithPeers(this.fetchImpl, scope, true);
    return { ...this.info(scope), auto_learn: this.state.auto_learn, cleared_count, peer_status, unsupported_scopes };
  }

  export({ scope = "user", format = "json" } = {}) {
    this.authorize("export", scope, { format });
    const entries = this.list({ scope }).entries.map(row => {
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

  sync(body = {}, { peer, remote = false, exchange = false } = {}) {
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
      source_service: body.source_service, peer: !!peer, ownerPeer: peer?.owner,
      hasRef, personal: scope !== "global", sameOrg: body.org_id === org_id,
      wrongOrg: body.org_id !== undefined && body.org_id !== org_id, untrusted: remote && !peer,
      invalid: !Array.isArray(entries) || !Array.isArray(global_entries) || (peer && user_ref !== undefined && !hasRef) });
    const sub = { subject: user_ref, owner: this.ownerRef, session: this.actor.sub }[target];
    const user = target === "none" ? null : this.personal(sub);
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

  async syncWithPeers(fetchImpl = this.fetchImpl, scope = "all", pushOnly = false) {
    const peer_status = {};
    const unsupported = new Set();
    let merged_count = 0;
    for (const name of peers) {
      const url = this.global.state.peers[name + "_url"];
      if (!url) continue;
      const token = this.token(name);
      const { protocol, hostname } = new URL(url);
      const { personal: user, company: global, unsupported: missingGlobal } = verdict("contextOutbound", {
        scope, token: !!token, admin: this.admin, owner: this.actor.sub === this.ownerRef, https: protocol === "https:",
        loopback: ["localhost", "127.0.0.1", "[::1]"].includes(hostname),
      });
      const payload = { source_service: service, scope: global ? scope : "user",
        revision: user ? this.revision : this.global.state.revision };
      const headers = { "Content-Type": "application/json", "X-Blasto-Surface": service };
      if (token) headers.Authorization = "Bearer " + token;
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
  if (kind === "list") return store.list(query);
  if (kind === "export") return store.export(query);
  if (kind === "learn") return store.learn(body);
  if (kind === "settings") return store.settings(body);
  if (kind === "clear") return store.clear(body);
  if (kind === "approve") return store.approve(body);
  if (kind === "sync") return store.sync(body, { peer, remote, exchange: true });
  if (kind === "importCommit" || kind === "importPreview") {
    store.authorize(kind, body.scope ?? query.scope ?? "user");
    return; // Reserved for the importer.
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
