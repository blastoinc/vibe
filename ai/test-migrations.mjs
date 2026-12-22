import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { once } from "node:events";
import { atomicWrite, checksum, migrate, readJson, steps, withLock } from "./migrations.mjs";
import { createRecovery } from "./recovery.mjs";
import { createVibeServer } from "./vibe.mjs";

function fixture(t, options) {
  const dir = mkdtempSync(join(tmpdir(), "vibe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.json");
  const journal = join(dir, "recovery.json");
  const legacy = { projects: [{ name: "Shop" }], preferences: { theme: "light" } };
  atomicWrite(path, legacy);
  return { dir, path, journal, legacy, engine: createRecovery(dir, options) };
}

test("atomic replacement preserves old bytes on serialization failure and hides unfinished snapshots", t => {
  const { dir, path, legacy, engine } = fixture(t);
  assert.throws(() => atomicWrite(path, { unsupported: 1n }));
  assert.deepEqual(readJson(path), legacy);
  assert.ok(!readdirSync(dir).some(name => name.endsWith(".tmp")));
  const { snapshot_id } = engine.snapshot();
  const file = join(dir, "snapshots", snapshot_id + ".json");
  assert.equal(checksum(readJson(file)), snapshot_id);
  writeFileSync(file + ".tmp", "{");
  assert.equal(engine.snapshots().length, 1);
  assert.deepEqual(readJson(file).state, legacy);
});

test("dry runs validate without writing, migrations are idempotent and preserve old fields", t => {
  const { path, engine, legacy, journal } = fixture(t);
  assert.equal(engine.run(true).changed, true);
  assert.deepEqual(readJson(path), legacy);
  assert.throws(() => readJson(journal), { code: "ENOENT" });
  assert.deepEqual(engine.snapshots(), []);
  assert.equal(engine.run().schema_version, 1);
  const before = readFileSync(path);
  assert.deepEqual(readJson(path), migrate(legacy));
  assert.equal(engine.run().changed, false);
  assert.deepEqual(readFileSync(path), before);
  assert.equal(engine.snapshots().length, 1);
  assert.equal(engine.rollback().schema_version, 0);
  assert.deepEqual(readJson(path), legacy);
});

test("contraction needs prior retirement and cannot silently change a legacy value", () => {
  const contract = { contract: ["old"], expand: () => ({ settings: {} }) };
  assert.throws(() => migrate({ old: true }, [...steps, contract]), /Incompatible/);
  assert.throws(() => migrate({ old: 1 }, [{ expand: () => ({ settings: {}, old: 2 }) }]), /Incompatible/);
  assert.equal(migrate({ old: true }, [{ ...steps[0], retire: ["old"] }, contract]).schema_version, 2);
});

test("lock rejects competing writers, releases after errors and reclaims dead owners", t => {
  const { dir, engine } = fixture(t);
  assert.throws(() => withLock(dir, () => {
    for (const operation of [engine.run, engine.snapshot, engine.rollback])
      assert.throws(operation, { code: "BUSY" });
    throw Error("stop");
  }), /stop/);
  mkdirSync(join(dir, "migration.lock"));
  writeFileSync(join(dir, "migration.lock", "2147483647-dead"), "");
  assert.equal(engine.run().changed, true);
});

test("failed migration restores verified preimage and stays in safe mode on restart", t => {
  const { path, engine, legacy, dir } = fixture(t, { plan: [{ expand() {
    atomicWrite(path, { damaged: true });
    throw Error("step failed");
  } }] });
  assert.throws(() => engine.run(), /step failed/);
  assert.deepEqual(readJson(path), legacy);
  assert.equal(engine.status().recovery_status, "rolled_back");
  assert.equal(createRecovery(dir).boot().safe_mode, true);
  assert.equal(createRecovery(dir).run().safe_mode, false);
});

test("startup repairs damaged state and refuses a tampered snapshot", t => {
  const { path, dir, engine } = fixture(t);
  engine.boot();
  engine.stable();
  const good = readJson(path);
  atomicWrite(path, { ...good, projects: [] });
  assert.throws(() => engine.run(true), /checksum/);
  const health = engine.boot();
  assert.equal(health.safe_mode, true);
  assert.deepEqual(readJson(path), good);
  const file = join(dir, "snapshots", health.last_known_good_snapshot + ".json");
  atomicWrite(file, { ...readJson(file), state: {} });
  assert.throws(() => engine.rollback(), /checksum/);
  assert.deepEqual(readJson(path), good);
  assert.ok(engine.snapshots().some(row => !row.verified));
});

test("interrupted journal recovers before running any further migrations", t => {
  const { engine, path, journal, legacy } = fixture(t);
  engine.run();
  atomicWrite(journal, { ...readJson(journal), pending: true });
  assert.equal(engine.boot().reason, "interrupted");
  assert.deepEqual(readJson(path), legacy);
});

test("watchdog persists dead boots and expires reports outside the rolling window", t => {
  let time = 1000;
  const { engine, journal, path, legacy } = fixture(t, { now: () => time });
  engine.boot();
  engine.reportCrash();
  time += 60001;
  assert.equal(engine.reportCrash().watchdog.crashes, 1);
  engine.reportCrash();
  atomicWrite(journal, { ...readJson(journal), boot: { pid: 2147483647, time } });
  const health = engine.boot();
  assert.equal(health.reason, "crash_loop");
  assert.equal(health.safe_mode, true);
  assert.deepEqual(readJson(path), legacy);
});

test("invalid first boot enters safe mode and preserves unverified input", t => {
  const { path, engine } = fixture(t);
  writeFileSync(path, "{");
  assert.equal(engine.boot().recovery_status, "rollback_unavailable");
  assert.equal(engine.status().safe_mode, true);
  assert.equal(readFileSync(path, "utf8"), "{");
});

test("local Settings and versioned HTTP endpoints", async t => {
  const { dir } = fixture(t);
  const server = createVibeServer(dir);
  let request;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    request = (url, init) => fetch(base + url, init);
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    t.diagnostic("Loopback blocked. Exercising the HTTP request listener in memory.");
    const [handle] = server.listeners("request");
    request = async (url, { method = "GET", headers, body } = {}) => {
      const req = Object.assign(Readable.from(body ? [body] : []), {
        url, method, headers: { host: "localhost", origin: headers?.Origin },
      });
      let response;
      await handle(req, {
        status: 200, setHeader() {}, writeHead(code) { this.status = code; },
        end(data) { response = new Response(data, { status: this.status }); },
      });
      return response;
    };
  }
  async function api(route, body, code = 200) {
    const response = await request("/api/" + route, body === undefined ? {} :
      { method: "POST", body: JSON.stringify(body) });
    assert.equal(response.status, code);
    const data = await response.json();
    assert.equal(data.api_version, "2026-12-22");
    assert.deepEqual(data.capabilities, ["versioned_migrations", "crash_recovery_rollback"]);
    return data;
  }
  try {
    assert.match(await (await request("/settings")).text(), /System Health/);
    const health = await api("health");
    assert.equal(health.safe_mode, false);
    assert.equal(health.schema_version, 1);
    assert.equal(health.recovery_status, "ready");
    assert.equal((await api("migrations/status")).migration_status, "current");
    const saved = await api("recovery/snapshots", {});
    assert.equal((await api("recovery/snapshots")).snapshots.length, 2);
    await api("recovery/rollback", { snapshot_id: "../state" }, 400);
    await api("recovery/rollback", { snapshot_id: "a".repeat(64) }, 409);
    await api("migrations/run", { dry_run: "false" }, 400);
    assert.equal((await api("recovery/rollback", {})).last_known_good_snapshot, saved.snapshot_id);
    await api("recovery/rollback", { snapshot_id: health.last_known_good_snapshot });
    assert.equal((await api("migrations/run", { dry_run: true })).changed, true);
    assert.equal((await api("health")).schema_version, 0);
    assert.equal((await api("migrations/run", {})).schema_version, 1);
    for (let i = 1; i <= 3; i++)
      assert.equal((await api("recovery/crash-report", {})).safe_mode, i === 3);
    assert.equal((await request("/api/recovery/rollback",
      { method: "POST", headers: { Origin: "https://example.org" } })).status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test("a newer storage format is left intact even with a known good backup", t => {
  const { engine, path } = fixture(t);
  engine.run();
  const newer = { schema_version: 42, extra: "future" };
  atomicWrite(path, newer);
  assert.equal(engine.boot().migration_status, "unsupported");
  assert.throws(() => engine.run());
  assert.deepEqual(readJson(path), newer);
});

test("a damaged recovery journal allows only explicit verified recovery", t => {
  const { engine, journal, path, legacy } = fixture(t);
  const id = engine.snapshot().snapshot_id;
  engine.run();
  writeFileSync(journal, "{");
  assert.equal(engine.boot().recovery_status, "invalid_journal");
  assert.throws(() => engine.rollback());
  assert.equal(engine.rollback(id).recovery_status, "rolled_back");
  assert.deepEqual(readJson(path), legacy);
});

test("failed dry runs leave the state and journal untouched", t => {
  const { engine, path, journal } = fixture(t);
  atomicWrite(path, { settings: "unsupported" });
  assert.throws(() => engine.run(true), /settings/);
  assert.deepEqual(readJson(path), { settings: "unsupported" });
  assert.throws(() => readJson(journal), { code: "ENOENT" });
  assert.deepEqual(engine.snapshots(), []);
});

test("automatic rollback refuses corrupted backup bytes and leaves damaged state for inspection", t => {
  const { engine, path, dir } = fixture(t);
  const { last_known_good_snapshot } = engine.boot();
  const file = join(dir, "snapshots", last_known_good_snapshot + ".json");
  writeFileSync(file, "{}");
  writeFileSync(path, "damaged");
  const health = engine.boot();
  assert.equal(health.safe_mode, true);
  assert.equal(health.recovery_status, "rollback_unavailable");
  assert.equal(readFileSync(path, "utf8"), "damaged");
});
