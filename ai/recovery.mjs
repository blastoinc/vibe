import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { allows, ask, catalog, holds } from "../blasto/facts.mjs";
import {
  alive, atomicWrite, checksum, migrate, readJson, steps, verify, version, withLock,
} from "./migrations.mjs";

// blasto/recovery.blasto owns the crash limits, journal checks and startup decisions.
const { threshold, window_ms: windowMs } = catalog("recoveryPolicy");
const validId = id => allows("snapshotId", id);

function optional(path, fallback) {
  try { return readJson(path); }
  catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

export function createRecovery(dir, { now = Date.now, plan = steps } = {}) {
  const storage = join(dir, "state.json");
  const journal = join(dir, "recovery.json");
  const backups = join(dir, "snapshots");
  mkdirSync(backups, { recursive: true, mode: 0o700 });

  function meta() {
    const data = optional(journal, { crashes: [], safe_mode: false,
      recovery_status: "ready", last_known_good_snapshot: null });
    const { safe_mode, recovery_status, boot, last_known_good_snapshot } = data;
    if (!holds("journalValid", { safe_mode, recovery_status, boot, last_known_good_snapshot,
      crashes: Array.isArray(data.crashes) && data.crashes.every(Number.isFinite) })) throw Error("Invalid recovery journal");
    return data;
  }

  function state(m) {
    const value = optional(storage, m.last_known_good_snapshot ? null : {});
    return verify(value);
  }

  function load(id) {
    if (!validId(id)) throw Error("Invalid snapshot ID");
    const entry = readJson(join(backups, id + ".json"));
    if (checksum(entry) !== id) throw Error("Snapshot checksum mismatch");
    verify(entry.state);
    if (version(entry.state) > plan.length) throw Error("Unsupported schema");
    return entry;
  }

  function describe(id) {
    const entry = load(id);
    return { snapshot_id: id, created_at: entry.created_at,
      schema_version: version(entry.state), verified: true };
  }

  function save(value) {
    const entry = { created_at: new Date(now()).toISOString(), nonce: randomUUID(), state: verify(value) };
    const id = checksum(entry);
    atomicWrite(join(backups, id + ".json"), entry);
    return describe(id);
  }

  function snapshots() {
    return readdirSync(backups).filter(name => name.endsWith(".json") && validId(name.slice(0, -5)))
      .map(name => {
        const id = name.slice(0, -5);
        try { return describe(id); }
        catch { return { snapshot_id: id, verified: false }; }
      }).sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
  }

  function install(value) {
    atomicWrite(storage, value);
    if (checksum(verify(readJson(storage))) !== checksum(value)) throw Error("Write verification failed");
  }

  function restore(m, id) {
    const { state } = load(id);
    install(state);
    m.last_known_good_snapshot = id;
    m.recovery_status = "rolled_back";
    delete m.pending;
  }

  function fail(m, reason) {
    m.safe_mode = true;
    m.reason = reason;
    try { restore(m, m.last_known_good_snapshot); }
    catch { m.recovery_status = "rollback_unavailable"; }
    atomicWrite(journal, m);
  }

  function recent(m) {
    return m.crashes.filter(t => t > now() - windowMs && t <= now());
  }

  function status() {
    let m;
    try { m = meta(); }
    catch { m = { safe_mode: true, recovery_status: "invalid_journal", crashes: [], last_known_good_snapshot: null }; }
    let schema_version = null;
    try {
      // Never let an older binary replace an unknown newer storage format,
      // even if it cannot recognize that format's checksum.
      const raw = optional(storage, m.last_known_good_snapshot ? null : {});
      const v = version(raw);
      schema_version = Number.isSafeInteger(v) && v > plan.length ? v : version(verify(raw));
    } catch {}
    const migration_status = ask("migrationStatus", { version: schema_version, target: plan.length, pending: !!m.pending });
    return { schema_version, target_version: plan.length, migration_status,
      safe_mode: m.safe_mode, recovery_status: m.recovery_status, reason: m.reason,
      last_known_good_snapshot: m.last_known_good_snapshot,
      watchdog: { crashes: recent(m).length, threshold, window_ms: windowMs } };
  }

  function apply(m, dryRun) {
    const before = state(m);
    if (version(before) > plan.length) throw Error("Unsupported newer schema");
    const changed = version(before) < plan.length;
    if (dryRun) {
      migrate(before, plan);
      return { ...status(), dry_run: true, changed };
    }
    if (changed) {
      m.last_known_good_snapshot = save(before).snapshot_id;
      m.pending = true;
      atomicWrite(journal, m);
    }
    const after = migrate(before, plan);
    if (changed) install(after);
    delete m.pending;
    if (m.safe_mode) m.crashes = [];
    m.safe_mode = false;
    m.recovery_status = "ready";
    delete m.reason;
    if (!m.last_known_good_snapshot) m.last_known_good_snapshot = save(after).snapshot_id;
    atomicWrite(journal, m);
    return { ...status(), dry_run: false, changed };
  }

  function run(dryRun = false) {
    return withLock(dir, () => {
      const m = meta();
      try { return apply(m, dryRun); }
      catch (error) {
        if (!dryRun && status().migration_status !== "unsupported") fail(m, "migration_failed");
        throw error;
      }
    });
  }

  function boot() {
    return withLock(dir, () => {
      let m;
      try { m = meta(); } catch { return status(); }
      m.crashes = recent(m);
      if (m.boot && !alive(m.boot.pid)) m.crashes.push(m.boot.time);
      m.crashes = recent(m);
      m.boot = { pid: process.pid, time: now() };
      atomicWrite(journal, m);
      const next = ask("recoveryBoot", { unsupported: status().migration_status === "unsupported",
        pending: !!m.pending, crashes: m.crashes.length, safe_mode: m.safe_mode });
      if (next === "unsupported") {
        m.safe_mode = true;
        m.recovery_status = "unsupported";
        atomicWrite(journal, m);
      } else if (next === "interrupted" || next === "crash_loop") fail(m, next);
      else if (next === "migrate") {
        try { apply(m, false); }
        catch { fail(m, "startup_failed"); }
      }
      return status();
    });
  }

  function stable() {
    withLock(dir, () => {
      const m = meta();
      if (m.boot?.pid !== process.pid) return;
      delete m.boot;
      if (!m.safe_mode) {
        let value;
        try { value = state(m); }
        catch {
          if (status().migration_status !== "unsupported") fail(m, "startup_failed");
          return;
        }
        let previous;
        try { previous = load(m.last_known_good_snapshot).state; } catch {}
        if (!previous || checksum(previous) !== checksum(value))
          m.last_known_good_snapshot = save(value).snapshot_id;
      }
      atomicWrite(journal, m);
    });
  }

  function snapshot() {
    return withLock(dir, () => {
      const m = meta();
      const value = state(m);
      if (version(value) > plan.length) throw Error("Unsupported newer schema");
      const result = save(value);
      if (!m.safe_mode && !m.pending) {
        m.last_known_good_snapshot = result.snapshot_id;
        atomicWrite(journal, m);
      }
      return result;
    });
  }

  function rollback(id) {
    return withLock(dir, () => {
      let m;
      try { m = meta(); } catch (error) {
        if (!id) throw error;
        m = { crashes: [] };
      }
      restore(m, id ?? m.last_known_good_snapshot);
      m.safe_mode = version(state(m)) < plan.length;
      m.crashes = [];
      delete m.reason;
      atomicWrite(journal, m);
      return status();
    });
  }

  function reportCrash() {
    return withLock(dir, () => {
      const m = meta();
      m.crashes = [...recent(m), now()].slice(-threshold);
      if (m.crashes.length >= threshold && !m.safe_mode) fail(m, "crash_loop");
      else atomicWrite(journal, m);
      return status();
    });
  }

  return { boot, stable, status, snapshots, snapshot, rollback, reportCrash, run };
}
