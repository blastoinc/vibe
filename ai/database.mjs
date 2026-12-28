import { ask, catalog } from "../blasto/facts.mjs";

// Selects where Vibe keeps its state. VIBE_DATABASE is hyperdrive, d1, mysql or local.
// "local" is the built-in storage: a file on Node, Durable Object storage on Workers.
// Without it, Core's shared BLASTO_DATABASE applies: hyperdrive_mysql or d1. blasto/storage.blasto decides.
export const databaseSetup = catalog("databaseCatalog");

// D1 limits the size of a value, so a snapshot spans several rows.
const partSize = 500000;
const schema = [
  "CREATE TABLE IF NOT EXISTS vibe_documents (name VARCHAR(64) NOT NULL PRIMARY KEY, version VARCHAR(64) NOT NULL)",
  "CREATE TABLE IF NOT EXISTS vibe_document_parts (name VARCHAR(64) NOT NULL, version VARCHAR(64) NOT NULL, " +
    "part INT NOT NULL, data LONGTEXT NOT NULL, PRIMARY KEY (name, version, part))",
  "CREATE TABLE IF NOT EXISTS vibe_document_rows (name VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, " +
    "part INT NOT NULL, data LONGTEXT NOT NULL, PRIMARY KEY (name, id, part))",
];
const selectParts = "SELECT d.version, p.data FROM vibe_documents d LEFT JOIN vibe_document_parts p " +
  "ON p.name = d.name AND p.version = d.version WHERE d.name = ? ORDER BY p.part";
const claimVersion = "UPDATE vibe_documents SET version = ? WHERE name = ? AND version = ?";
// Inserts nothing unless this transaction claimed the version.
const insertPart = "INSERT INTO vibe_document_parts (name, version, part, data) " +
  "SELECT name, version, ?, ? FROM vibe_documents WHERE name = ? AND version = ?";
const deleteOldParts = "DELETE FROM vibe_document_parts WHERE name = ? AND version <> " +
  "(SELECT version FROM vibe_documents WHERE name = ?)";

// Rows are saved one by one, and all of them share the version of one entry in vibe_documents.
const selectVersions = "SELECT name, version FROM vibe_documents WHERE name IN (?, ?)";
const selectRows = "SELECT id, data FROM vibe_document_rows WHERE name = ? ORDER BY id, part";
// Fails as a duplicate, which undoes the whole transaction, unless this transaction claimed the version.
const requireVersion = "INSERT INTO vibe_documents (name, version) SELECT name, version FROM vibe_documents WHERE name = ? AND version <> ?";
const deleteRowParts = "DELETE FROM vibe_document_rows WHERE name = ? AND id = ? AND part >= ?";
const replaceRows = "REPLACE INTO vibe_document_rows (name, id, part, data) VALUES ";
// D1 takes 100 values in a statement. Together they are no longer than one part, far below the packet size of MySQL.
const rowsAtOnce = 25;

const insertFilePart = "INSERT INTO vibe_document_parts (name, version, part, data) VALUES (?, ?, ?, ?)";
const selectFileParts = "SELECT data FROM vibe_document_parts WHERE name = ? AND version = ? AND part >= ? AND part < ? ORDER BY part";

// Drivers run a list of [sql, ...params] in one transaction.
function d1(db) {
  return { insertIgnore: "INSERT OR IGNORE", async run(statements) {
    const results = await db.batch(statements.map(([sql, ...params]) => db.prepare(sql).bind(...params)));
    return results.map(({ results: rows, meta }) => ({ rows, changes: meta.changes }));
  } };
}

function mysql(options) {
  return { insertIgnore: "INSERT IGNORE", async run(statements) {
    // Loaded on demand so installs using local storage need no packages.
    const { createConnection } = await import("mysql2/promise");
    const connection = await createConnection({ ...options, disableEval: true });
    try {
      await connection.beginTransaction();
      const results = [];
      for (const [sql, ...params] of statements) {
        const [result] = await connection.query(sql, params);
        results.push(Array.isArray(result) ? { rows: result } : { changes: result.affectedRows });
      }
      await connection.commit();
      return results;
    } catch (error) {
      await connection.rollback().catch(() => {});
      throw error;
    } finally {
      await connection.end().catch(() => {});
    }
  } };
}

const hasD1 = env => typeof env.DB?.prepare === "function";

// VIBE_DATABASE and VIBE_DATABASE_URL win over the shared names. Compose passes unset values as "".
function selectProvider(env) {
  const provider = ask("databaseChoice", { vibe: env.VIBE_DATABASE || "", shared: env.BLASTO_DATABASE || "", d1: hasD1(env),
    worker: globalThis.navigator?.userAgent === "Cloudflare-Workers", hyperdrive: !!env.HYPERDRIVE });
  if (provider !== "ignored") return provider;
  console.warn("Blasto Vibe: BLASTO_DATABASE=d1 works only on a Cloudflare Worker. Using built-in storage. " +
    "Set VIBE_DATABASE=mysql and VIBE_DATABASE_URL to use MySQL.");
  return "local";
}

function connect(provider, env) {
  const uri = env.VIBE_DATABASE_URL || env.MYSQL_URL;
  const problem = ask("databaseProblem", { provider, d1: hasD1(env), host: !!env.HYPERDRIVE?.host,
    postgres: !!env.HYPERDRIVE?.connectionString?.startsWith("postgres"), mysql_url: !!uri?.startsWith("mysql://") });
  if (problem) throw new Error(problem);
  if (provider === "d1") return d1(env.DB);
  if (provider === "hyperdrive") {
    const { host, port, user, password, database } = env.HYPERDRIVE;
    return mysql({ host, port: Number(port), user, password, database });
  }
  // Core's older installer writes this exact URL form for its bundled server, which only the private Compose
  // network can reach. Without TLS the driver needs this option to sign in to MySQL 8.
  const bundled = /^mysql:\/\/[^@/?#]*@mysql:3306\/\w+$/.test(uri);
  return mysql({ uri, ...(bundled && { allowPublicKeyRetrieval: true }) });
}

const unavailable = () => Object.assign(new Error("Database unavailable"), { status: 503, code: "DATABASE_UNAVAILABLE" });

// ASCII JSON survives any column charset and can be split anywhere. No quote needs SQL escaping.
const encode = text => text.replace(/[^\x00-\x7f]|'/g, char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));

/** The row that names the earlier document whose content is already in the rows. */
export const importedRow = "imported";

/** What a store reads from its saved rows. earlier is the earlier document, unless it is in the rows already. */
export function readRows(saved, id, text) {
  const rows = new Map(saved), known = rows.get(importedRow);
  rows.delete(importedRow);
  return { rows: [...rows.values()], earlier: id && JSON.stringify(id) !== known ? { id, text: text() } : undefined };
}

async function readDocument(driver, name) {
  const [{ rows }] = await driver.run([[selectParts, name]]);
  return { version: rows[0]?.version, text: rows.map(row => row.data ?? "").join("") || undefined };
}

// The server holds the state in memory and calls write() synchronously, then awaits flush()
// before it answers. If a save fails or another process saved first, the memory copy is
// replaced with the stored one before the next request.
// merge joins what waits with a newer value. load reads the stored state again.
function savedInOrder({ save, merge, load }) {
  let last = Promise.resolve();
  let waiting, reloading;
  let broken = false;
  let restore = () => {};

  async function reload() {
    try {
      await load();
    } catch (error) {
      console.error("Blasto Vibe database:", error.message);
      throw unavailable();
    }
    broken = false;
    try { restore(); } catch (error) {
      broken = true;
      throw error;
    }
  }

  return {
    onRestore(callback) { restore = callback; },
    write(value) {
      if (broken) throw unavailable();
      if (waiting) {
        waiting.value = merge(waiting.value, value);
        return;
      }
      const batch = waiting = { value };
      last = last.then(() => {
        waiting = undefined;
        return save(batch.value);
      });
      last.catch(error => {
        if (!broken) console.error("Blasto Vibe database:", error.message);
        broken = true;
        waiting = undefined;
        last = Promise.resolve();
      });
    },
    async flush() {
      if (broken) throw unavailable();
      try { await last; } catch { throw unavailable(); }
    },
    async ready() {
      if (broken) await (reloading ??= reload().finally(() => { reloading = undefined; }));
    },
  };
}

async function openDocument(driver, provider, name, initial) {
  await driver.run([[driver.insertIgnore + " INTO vibe_documents (name, version) VALUES (?, '')", name]]);
  let version, text;
  const load = async () => { ({ version, text } = await readDocument(driver, name)); };
  await load();

  async function save(value) {
    const next = crypto.randomUUID();
    const data = encode(value);
    const statements = [[claimVersion, next, name, version]];
    for (let part = 0; part * partSize < data.length; part++) {
      statements.push([insertPart, part, data.slice(part * partSize, (part + 1) * partSize), name, next]);
    }
    statements.push([deleteOldParts, name, name]);
    const [claimed] = await driver.run(statements);
    if (claimed.changes !== 1) throw new Error("Another process saved " + name + " first");
    version = next;
  }

  const queue = savedInOrder({ save, load, merge: (_, value) => value });
  const document = {
    ...queue,
    provider,
    get text() { return text; },
    onRestore(callback) { queue.onRestore(() => callback(text)); },
    write(value) {
      queue.write(value);
      text = value;
    },
  };
  if (!version && initial) {
    document.write(initial);
    await document.flush();
  }
  return document;
}

// One row per entry of a document, so a save touches only what changed. See ai/coding-copy.mjs.
async function openRows(driver, name) {
  const lock = name + "/rows";
  await driver.run([[driver.insertIgnore + " INTO vibe_documents (name, version) VALUES (?, '')", lock]]);
  let version, loaded, counts;
  async function load() {
    const [{ rows: versions }, { rows }] = await driver.run([[selectVersions, name, lock], [selectRows, name]]);
    const saved = new Map(), versionOf = Object.fromEntries(versions.map(row => [row.name, row.version]));
    counts = new Map();
    for (const { id, data } of rows) {
      saved.set(id, (saved.get(id) ?? "") + data);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    version = versionOf[lock];
    loaded = readRows(saved, versionOf[name], () => "");
    if (loaded.earlier) loaded.earlier.text = (await readDocument(driver, name)).text;
  }
  await load();

  async function save(changes) {
    const next = crypto.randomUUID(), statements = [[claimVersion, next, lock, version], [requireVersion, lock, next]];
    const values = [], used = new Map();
    for (const [id, text] of changes) {
      const data = text === undefined ? "" : encode(text);
      let part = 0;
      for (; part * partSize < data.length; part++) values.push([name, id, part, data.slice(part * partSize, (part + 1) * partSize)]);
      if (part < (counts.get(id) ?? 0)) statements.push([deleteRowParts, name, id, part]);
      used.set(id, part);
    }
    while (values.length) {
      let length = 0;
      const next = values.slice(0, rowsAtOnce).findIndex(([, , , data]) => (length += data.length) > partSize);
      const some = values.splice(0, next < 0 ? rowsAtOnce : next);
      statements.push([replaceRows + some.map(() => "(?, ?, ?, ?)").join(", "), ...some.flat()]);
    }
    await driver.run(statements).catch(error => {
      throw /unique|duplicate/i.test(error.message) ? new Error("Another process saved " + name + " first") : error;
    });
    version = next;
    for (const [id, count] of used) counts.set(id, count);
  }

  const queue = savedInOrder({ save, load, merge: (waiting, changes) => new Map([...waiting, ...changes]) });
  return {
    ...queue,
    read: () => loaded,
    write(changes) {
      queue.write(changes);
      // The caller keeps the state from here on, so the texts need no memory.
      loaded = undefined;
    },
  };
}

// Files are saved once and never change, so each is a row set of its own. A small batch keeps every request to
// the database far below its size limits.
const fileVersion = "file";
function blobStore(driver) {
  return {
    async put(id, bytes) {
      const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const size = partSize / 4 * 3, statements = [];
      for (let part = 0; part * size < data.length; part++) {
        statements.push([insertFilePart, "file/" + id, fileVersion, part, () => data.toString("base64", part * size, (part + 1) * size)]);
      }
      for (let at = 0; at < statements.length; at += 4) {
        await driver.run(statements.slice(at, at + 4).map(statement => statement.map(value => typeof value === "function" ? value() : value)));
      }
    },
    async get(id) {
      const parts = [];
      for (let part = 0; ; part += 4) {
        const [{ rows }] = await driver.run([[selectFileParts, "file/" + id, fileVersion, part, part + 4]]);
        parts.push(...rows.map(row => Buffer.from(row.data, "base64")));
        if (rows.length < 4) return Buffer.concat(parts);
      }
    },
  };
}

// Resolves to null for built-in storage. Tables are created on first use.
export async function openDatabase(env = process.env) {
  const provider = selectProvider(env);
  if (provider === "local") return null;
  const driver = connect(provider, env);
  await driver.run(schema.map(sql => [sql]));
  return {
    provider,
    // initial imports existing local state, only while the document has never been saved.
    document: (name, initial) => openDocument(driver, provider, name, initial),
    // A document with one row per entry. It starts with what the document of the same name holds.
    rows: name => openRows(driver, name),
    blobs: blobStore(driver),
    read: async name => (await readDocument(driver, name)).text,
  };
}
