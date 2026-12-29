// The saved rows of the coding copy, on local files and through the real database adapter over SQLite.
// worker/test-worker.mjs covers Durable Object storage and D1.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { accountRows, detailRows, openCopy } from "./coding-copy.mjs";
import { databaseCoding, localCoding } from "./coding.mjs";
import { openDatabase } from "./database.mjs";

const storages = {
  files(t) {
    const dir = mkdtempSync(join(tmpdir(), "vibe-copy-"));
    t.after(() => rmSync(dir, { recursive: true }));
    const file = name => join(dir, "state-" + name);
    return {
      file, stores: async () => localCoding(join(dir, "state.json")),
      earlier: name => existsSync(file(name + ".json")) ? readFileSync(file(name + ".json"), "utf8") : undefined,
      earlierSaves: (name, text) => writeFileSync(file(name + ".json"), text),
    };
  },
  database() {
    const sqlite = new DatabaseSync(":memory:"), saves = [];
    // Like D1, a batch is one transaction. fail breaks one before its last statement.
    const DB = { fail: false, prepare: sql => ({ bind: (...params) => ({ sql, params }) }), async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(({ sql, params }, index) => {
          assert.ok(params.length <= 100, "D1 takes 100 values in a statement");
          if (DB.fail && sql.startsWith("REPLACE") && index === statements.length - 1) throw new Error("connection lost");
          const statement = sqlite.prepare(sql);
          return sql.startsWith("SELECT") ? { results: statement.all(...params), meta: {} }
            : { results: [], meta: { changes: Number(statement.run(...params).changes) } };
        });
        sqlite.exec("COMMIT");
        if (statements[0].sql.startsWith("UPDATE")) saves.push(statements);
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    } };
    const open = () => openDatabase({ VIBE_DATABASE: "d1", DB });
    return {
      DB, saves, stores: async () => databaseCoding(await open()),
      earlier: async name => (await open()).read(name),
      async earlierSaves(name, text) {
        const document = await (await open()).document(name);
        document.write(text);
        await document.flush();
      },
    };
  },
};
const each = (name, run) => {
  for (const [storage, setup] of Object.entries(storages)) test(name + ", " + storage, t => run(t, setup(t)));
};
const errors = [];
const start = async storage => {
  const { document, details } = await storage.stores(), report = error => errors.push(error.message);
  const open = (store, rows) => openCopy({ store, rows, later: 1, report });
  const copies = { main: open(document, accountRows), saved: open(details, detailRows) };
  await Promise.all([document.flush(), details.flush()]).catch(() => {});
  return copies;
};
const plain = value => JSON.parse(JSON.stringify(value));

const owner = "owner@example.org", member = "member@example.org";
const session = (name, more) => ({ id: name, task_id: name, status: "review", title: "Sesión “" + name + "” 🚀 it's", ...more });
const before = {
  coding: { version: 1, accounts: {
    [owner]: { records: { "projects/default": { id: "default" }, "jobs/default/z": session("z"), "jobs/default/a": session("a") },
      ledger: { "projects/default": { source_version: "1" }, "jobs/default/z": { source_version: "2" }, "jobs/default/a": { source_version: "3" } },
      runs: [{ version: 1, errors: [] }], migration: { version: 1, completed_at: "2026-12-01T00:00:00.000Z" },
      archived: { "default/z": "2026-12-02T00:00:00.000Z" }, queue: { "default/a": [{ id: "m", text: "Más" }] } },
    [member]: { records: {}, ledger: {}, runs: [], archived: {}, queue: { "default/only-queued": [{ id: "n", text: "Next" }] } },
  } },
  "coding-details": { version: 1, accounts: { [owner]: {
    "jobs/default/a": { version: "3", data: { events: [{ type: "message", summary: "Done" }], patch: "é".repeat(1100000) } },
    "chat/default/a": { jobs: ["a"], texts: {}, turns: [{ task_id: "a", status: "stopped", messages: ["Hi"] }] },
  } } },
};
const accountsOf = ({ main, saved }) => [plain(main.accounts), plain(saved.accounts)];
// Old documents have none of these collections. Reading into the current shape
// initializes them without changing the source document.
const migrated = Object.fromEntries(Object.entries(before.coding.accounts).map(([id, account]) =>
  [id, { ...account, fixes: {}, tags: {}, vault: {} }]));
const expected = [migrated, before["coding-details"].accounts];
async function withEarlier(storage, documents = before) {
  for (const [name, value] of Object.entries(documents)) await storage.earlierSaves(name, JSON.stringify(value));
}
const change = (copy, account, part, key, value) => {
  const entry = copy.accounts[account], values = { ...entry[part], [key]: value };
  if (value === undefined) delete values[key];
  return copy.save(account, { ...entry, [part]: values });
};

each("session fixes and vault rows survive reopening a migrated workspace", async (t, storage) => {
  await withEarlier(storage);
  const { main } = await start(storage);
  const fixes = [{ id: "review-1" }], examples = [{ id: "example-1" }];
  await change(main, owner, "fixes", "default/a", fixes);
  await change(main, owner, "vault", "default", examples);
  const { main: restored } = await start(storage);
  assert.deepEqual(plain(restored.accounts[owner]), {
    ...migrated[owner], fixes: { "default/a": fixes }, vault: { default: examples },
  });
  assert.deepEqual(plain(restored.accounts[member]), migrated[member]);
  assert.deepEqual(JSON.parse(await storage.earlier("coding")), before.coding);
});

each("the copy of an earlier release becomes one row per session and stays as it was", async (t, storage) => {
  await withEarlier(storage);
  const first = await start(storage);
  assert.deepEqual(accountsOf(first), expected);
  assert.deepEqual(Object.keys(first.main.accounts[owner].records), Object.keys(before.coding.accounts[owner].records), "in the same order");
  for (const [name, value] of Object.entries(before)) assert.deepEqual(JSON.parse(await storage.earlier(name)), value);
  const { document, details } = await storage.stores();
  assert.deepEqual([document.read(), details.read()].map(({ rows, earlier }) => [rows.length, earlier]), [[6, undefined], [2, undefined]]);
  const again = await start(storage);
  assert.deepEqual(accountsOf(again), expected);
  assert.deepEqual(Object.keys(again.main.accounts[owner].records), Object.keys(before.coding.accounts[owner].records));
  assert.equal(again.saved.size, first.saved.size);
});

each("without an earlier copy the rows start empty", async (t, storage) => {
  assert.deepEqual(accountsOf(await start(storage)), [{}, {}]);
  const { main } = await start(storage);
  await main.save(owner, { records: { "projects/a": { id: "a" } }, ledger: {}, runs: [], archived: {}, queue: {} });
  assert.deepEqual(plain((await start(storage)).main.accounts)[owner].records, { "projects/a": { id: "a" } });
});

each("a later release continues after an earlier one ran in between", async (t, storage) => {
  await withEarlier(storage);
  const copies = await start(storage);
  await change(copies.main, owner, "archived", "default/a", "2026-12-05T00:00:00.000Z");
  await change(copies.main, owner, "records", "jobs/default/new", session("new"));
  for (const part of ["records", "ledger", "archived"]) {
    await change(copies.main, owner, part, part === "archived" ? "default/z" : "jobs/default/z");
  }
  // The earlier release starts from its own document and saves it.
  const older = JSON.parse(await storage.earlier("coding"));
  older.accounts[member].queue["default/only-queued"].push({ id: "o", text: "Later" });
  older.accounts[owner].records["jobs/default/back"] = session("back");
  await storage.earlierSaves("coding", JSON.stringify(older));
  const { accounts } = (await start(storage)).main;
  assert.equal(accounts[owner].archived["default/a"], "2026-12-05T00:00:00.000Z", "what only the later release changed stays");
  assert.deepEqual(Object.keys(accounts[owner].records).sort(), ["jobs/default/a", "jobs/default/back", "jobs/default/new", "projects/default"]);
  assert.equal(accounts[owner].archived["default/z"], undefined, "a deleted session stays deleted");
  assert.deepEqual(accounts[member].queue["default/only-queued"].map(item => item.id), ["n", "o"]);
  assert.deepEqual(plain((await start(storage)).main.accounts), plain(accounts));
});

each("a session that an earlier release deleted does not come back", async (t, storage) => {
  await withEarlier(storage);
  const copies = await start(storage);
  await change(copies.main, owner, "records", "jobs/default/new", session("new"));
  await change(copies.main, owner, "queue", "default/new", [{ id: "q", text: "Next" }]);
  await copies.saved.save(owner, { ...copies.saved.accounts[owner], "jobs/default/new": { version: "9", data: { events: [] } } });
  // Back in the earlier release, someone deletes one session and leaves everything else.
  const [older, details] = await Promise.all(["coding", "coding-details"].map(async name => JSON.parse(await storage.earlier(name))));
  const { records, ledger, queue } = older.accounts[owner];
  for (const [rows, key] of [[records, "jobs/default/a"], [ledger, "jobs/default/a"], [queue, "default/a"],
    [details.accounts[owner], "jobs/default/a"], [details.accounts[owner], "chat/default/a"]]) delete rows[key];
  delete older.accounts[member];
  await withEarlier(storage, { coding: older, "coding-details": details });
  for (let run = 0; run < 2; run++) {
    const { main, saved } = await start(storage), entry = main.accounts[owner];
    assert.deepEqual(Object.keys(entry.records), ["projects/default", "jobs/default/z", "jobs/default/new"]);
    assert.deepEqual(Object.keys(entry.ledger), ["projects/default", "jobs/default/z"]);
    assert.deepEqual([Object.keys(entry.archived), Object.keys(entry.queue)], [["default/z"], ["default/new"]]);
    assert.deepEqual(Object.keys(saved.accounts[owner]), ["jobs/default/new"], "what only the later release has stays");
    assert.deepEqual(plain(main.accounts[member]), migrated[member], "an account that the earlier release did not load stays");
  }
  const { document, details: rows } = await storage.stores();
  for (const { rows: texts } of [document.read(), rows.read()]) assert.ok(!texts.some(text => text.includes("default/a")), "nothing of it is left");
  // Once it is gone, the same key counts as new.
  records["jobs/default/a"] = session("a");
  await storage.earlierSaves("coding", JSON.stringify(older));
  assert.ok((await start(storage)).main.accounts[owner].records["jobs/default/a"]);
});

each("many changes read back the same", async (t, storage) => {
  await withEarlier(storage);
  let { main, saved } = await start(storage), seed = 7;
  const random = limit => (seed = seed * 48271 % 2147483647) % limit;
  for (let turn = 0; turn < 120; turn++) {
    const account = [owner, member][random(2)], id = "s" + random(9), value = random(4) ? session(id, { turn }) : undefined;
    await change(main, account, "records", "jobs/default/" + id, value);
    await change(main, account, ["archived", "queue"][random(2)], "default/" + id, random(3) ? "mark " + turn : undefined);
    const rows = { ...saved.accounts[account], ["jobs/default/" + id]: { version: String(turn), data: { patch: "ñ".repeat(random(3) * 90000) } } };
    if (!random(4)) delete rows["jobs/default/" + id];
    if (random(2)) await saved.save(account, rows);
    else saved.saveLater(account, rows);
    if (random(12)) continue;
    await saved.save();
    const copies = await start(storage);
    assert.deepEqual(accountsOf(copies), accountsOf({ main, saved }));
    assert.equal(copies.saved.size, saved.size);
    ({ main, saved } = copies);
  }
});

test("a save writes only the sessions that changed", async t => {
  const storage = storages.database(t);
  await withEarlier(storage);
  const { main } = await start(storage);
  storage.saves.length = 0;
  await change(main, owner, "archived", "default/a", "2026-12-05T00:00:00.000Z");
  assert.equal(storage.saves.length, 1);
  const rows = storage.saves[0].filter(({ sql }) => sql.startsWith("REPLACE"));
  assert.deepEqual(rows.map(({ params }) => params.length), [4]);
  assert.equal(JSON.parse(rows[0].params[3]).key, "jobs/default/a");
  await main.save();
  assert.equal(storage.saves.length, 1, "nothing changed");
});

test("no statement is longer than one part, however large the sessions are", async t => {
  const storage = storages.database(t);
  const { main } = await start(storage);
  storage.saves.length = 0;
  const records = Object.fromEntries(Array.from({ length: 60 }, (_, index) => ["jobs/default/" + index, { id: "" + index, prompt: "x".repeat(index < 4 ? 1200000 : 900) }]));
  await main.save(owner, { ...main.accounts[owner], records });
  const lengths = storage.saves.flat().filter(({ sql }) => sql.startsWith("REPLACE"))
    .map(({ params }) => params.reduce((total, value) => total + String(value).length, 0));
  assert.ok(lengths.length > 9 && lengths.every(length => length < 505000), lengths.join(" "));
  assert.deepEqual((await start(storage)).main.accounts[owner].records, records);
});

test("an import that broke off is done again, database", async t => {
  const storage = storages.database(t);
  await withEarlier(storage);
  storage.DB.fail = true;
  errors.length = 0;
  const { error } = console;
  console.error = () => {};
  const { main } = await start(storage).finally(() => { console.error = error; });
  assert.deepEqual(errors, ["Database unavailable", "Database unavailable"]);
  assert.deepEqual((await storage.stores()).document.read().rows, [], "nothing of it was saved");
  await assert.rejects(change(main, owner, "archived", "default/a", "now"), { code: "DATABASE_UNAVAILABLE" });
  storage.DB.fail = false;
  await main.ready();
  await change(main, owner, "archived", "default/a", "now");
  const again = await start(storage);
  assert.equal(again.main.accounts[owner].archived["default/a"], "now");
  assert.deepEqual(Object.keys(again.main.accounts[owner].records), Object.keys(before.coding.accounts[owner].records));
  assert.deepEqual(plain(again.saved.accounts), expected[1]);
});

test("an import or a save that broke off is left out as a whole, files", async t => {
  const storage = storages.files(t), rows = storage.file("coding-rows.jsonl");
  await withEarlier(storage);
  await start(storage);
  truncateSync(rows, Math.floor(statSync(rows).size / 2));
  const { main } = await start(storage);
  assert.deepEqual(plain(main.accounts), expected[0]);
  await change(main, owner, "archived", "default/a", "now");
  const { size } = statSync(rows);
  await change(main, owner, "archived", "default/a", "later");
  truncateSync(rows, size + 20);
  const next = await start(storage);
  assert.equal(next.main.accounts[owner].archived["default/a"], "now");
  await change(next.main, owner, "archived", "default/a", "again");
  assert.equal((await start(storage)).main.accounts[owner].archived["default/a"], "again");
  assert.equal(statSync(rows).mode & 0o777, 0o600);
});

test("a local file is written anew when most of it is out of date", async t => {
  const storage = storages.files(t), rows = storage.file("coding-details-rows.jsonl"), { saved } = await start(storage);
  let largest = 0;
  for (let turn = 0; turn < 40; turn++) {
    await saved.save(owner, { "jobs/default/a": { version: String(turn), data: { patch: "x".repeat(200000) } } });
    largest = Math.max(largest, statSync(rows).size);
  }
  assert.ok(largest < 2000000, String(largest));
  assert.equal((await start(storage)).saved.accounts[owner]["jobs/default/a"].version, "39");
  appendFileSync(rows, "[[\"torn");
  assert.equal((await start(storage)).saved.accounts[owner]["jobs/default/a"].version, "39");
});

test("a second server cannot save over the rows of the first", async t => {
  const storage = storages.database(t);
  await withEarlier(storage);
  const one = await start(storage), two = await start(storage), logged = [], { error } = console;
  await change(one.main, owner, "archived", "default/a", "one");
  console.error = (...args) => logged.push(args.join(" "));
  try { await assert.rejects(change(two.main, owner, "queue", "default/a", []), { status: 503 }); }
  finally { console.error = error; }
  assert.deepEqual(logged, ["Blasto Vibe database: Another process saved coding first"]);
  await two.main.ready();
  assert.equal(two.main.accounts[owner].archived["default/a"], "one");
  await change(two.main, owner, "archived", "default/z", "two");
  const { archived, queue } = (await start(storage)).main.accounts[owner];
  assert.deepEqual([archived, queue["default/a"].length], [{ "default/a": "one", "default/z": "two" }, 1]);
});
