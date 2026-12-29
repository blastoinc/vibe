// Vibe's copy of the coding data. It is in memory, and each session of an account is a saved row of its own.
// A read answers first and its changes are saved right after it. A write is saved before it is confirmed.
// Every save holds all changes until then, so none brings back older data. Blasto Core still has what a read
// brought, so after a crash in between the next read copies it again.
import { digest } from "./accounts.mjs";
import { importedRow } from "./database.mjs";

const pause = delay => new Promise(resolve => setTimeout(resolve, delay));

// The rows of an account: one for all that Vibe keeps of a session or another record, and one for the rest.
const parts = { records: "", ledger: "", archived: "jobs/", tags: "jobs/", queue: "jobs/", fixes: "jobs/", vault: "vault/" };
export const accountRows = {
  pack({ chat_send_mode, ...account }) {
    const rows = {};
    for (const [part, prefix] of Object.entries(parts)) {
      for (const [key, value] of Object.entries(account[part] ?? {})) (rows[prefix + key] ??= {})[part] = value;
      delete account[part];
    }
    return Object.keys(account).length ? { ...rows, "": account } : rows;
  },
  unpack({ "": rest, ...rows }) {
    const account = { ...rest };
    for (const [part, prefix] of Object.entries(parts)) {
      account[part] = Object.fromEntries(Object.entries(rows).filter(([, row]) => Object.hasOwn(row, part))
        .map(([key, row]) => [key.slice(prefix.length), row[part]]));
    }
    return account;
  },
};
/** The details are saved as they are: each entry is a row. */
export const detailRows = { pack: rows => rows, unpack: rows => rows };

const same = (before, after) => before === after || !!before && !!after &&
  [...Object.keys(before), ...Object.keys(after)].every(name => before[name] === after[name]);

/** later is the pause before a save that nobody waits for. hold keeps a Worker alive until that save has ended. */
export function openCopy({ store, rows: { pack, unpack }, later, hold = () => {}, report }) {
  // accounts is the present copy and written the saved one. known has the place, source and length of each saved row.
  let accounts, written, known, size, last, imported, unsaved, saving;
  const nameOf = (account, key) => account + "\n" + key;

  function load() {
    known = new Map();
    size = last = 0;
    const saved = {}, { rows, earlier } = store.read();
    for (const { account, key, value, ...row } of rows.map(text => JSON.parse(text)).sort((a, b) => a.order - b.order)) {
      known.set(nameOf(account, key), row);
      size += row.length;
      last = row.order;
      if (value !== undefined) (saved[account] ??= {})[key] = value;
    }
    written = Object.fromEntries(Object.entries(saved).map(([account, rows]) => [account, unpack(rows)]));
    accounts = written;
    unsaved = false;
    if (earlier) importEarlier(earlier);
  }

  // Earlier releases kept all accounts in one document. It stays as it was, so that they can still start from it.
  // It is read again only after such a release has changed it. Then the entries that differ from the last import count.
  function importEarlier({ id, text }) {
    accounts = { ...written };
    for (const [account, entry] of Object.entries(JSON.parse(text).accounts ?? {})) {
      const rows = { ...pack(accounts[account] ?? {}) }, given = pack(entry ?? {});
      // An imported entry that is gone was deleted by the earlier release. One without a source is only known here.
      for (const key of Object.keys(rows)) {
        const name = nameOf(account, key), row = known.get(name);
        if (!row?.source || Object.hasOwn(given, key)) continue;
        known.set(name, { ...row, source: undefined });
        delete rows[key];
      }
      for (const [key, value] of Object.entries(given)) {
        const name = nameOf(account, key), row = known.get(name), source = digest(JSON.stringify(value));
        if (row?.source === source) continue;
        known.set(name, { order: ++last, length: 0, ...row, source });
        rows[key] = value;
      }
      accounts[account] = unpack(rows);
    }
    imported = id;
    unsaved = true;
    copy.save().catch(report);
  }

  function write(next) {
    const changes = new Map(), rows = new Map();
    for (const account of Object.keys(next)) {
      if (next[account] === written[account]) continue;
      const before = pack(written[account] ?? {}), after = pack(next[account]);
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (same(before[key], after[key])) continue;
        const name = nameOf(account, key), { order = ++last, source } = known.get(name) ?? {};
        // Without its value, a row that came from the earlier document says that it was deleted here.
        const value = JSON.stringify(after[key]), row = value || source ? { order, source, length: value?.length ?? 0 } : undefined;
        changes.set(digest(name), row && JSON.stringify({ account, key, ...row }).slice(0, -1) + (value ? ',"value":' + value : "") + "}");
        rows.set(name, row);
      }
    }
    if (imported) changes.set(importedRow, JSON.stringify(imported));
    if (changes.size) store.write(changes);
    for (const [name, row] of rows) {
      if (row) known.set(name, row);
      else known.delete(name);
    }
    size = known.values().reduce((total, row) => total + row.length, 0);
    accounts = written = next;
    imported = undefined;
    unsaved = false;
  }

  // One save at a time. A failed one is tried again with the next change, not in a loop.
  function saveSoon() {
    if (!unsaved || saving) return;
    const ended = () => { saving = undefined; };
    saving = pause(later).then(() => {
      if (unsaved) write(accounts);
      return store.flush();
    }).then(() => { ended(); saveSoon(); }, error => { ended(); report(error); });
    hold(saving);
  }

  const copy = {
    get accounts() { return accounts; },
    /** The length of the saved rows, plus what changed since. */
    get size() { return size; },
    /** Resolves when the stored copy can be used. Call it before a change. */
    ready: () => store.ready(),
    async save(account, entry) {
      write(account === undefined ? accounts : { ...accounts, [account]: entry });
      await store.flush();
    },
    saveLater(account, entry, added = 0) {
      accounts = { ...accounts, [account]: entry };
      size += added;
      unsaved = true;
      saveSoon();
    },
  };
  load();
  store.onRestore(load);
  return copy;
}
