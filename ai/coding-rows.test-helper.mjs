import { digest } from "./accounts.mjs";
import { accountRows, detailRows } from "./coding-copy.mjs";
import { readRows } from "./database.mjs";

// Saved rows of the coding copy in memory. text shows them as the one document that earlier releases kept,
// and such a document can also be given to start with.
function memoryRows(earlier, { unpack }) {
  const rows = new Map();
  return {
    rows,
    read: () => readRows(rows, earlier && digest(earlier), () => earlier),
    onRestore() {}, async ready() {}, async flush() {},
    write(changes) {
      for (const [id, text] of changes) {
        if (text === undefined) rows.delete(id);
        else rows.set(id, text);
      }
    },
    get text() {
      const accounts = {};
      for (const { account, key, value } of readRows(rows).rows.map(text => JSON.parse(text)).sort((a, b) => a.order - b.order)) {
        if (value !== undefined) (accounts[account] ??= {})[key] = value;
      }
      return rows.size ? JSON.stringify({ accounts: Object.fromEntries(Object.entries(accounts).map(([email, entry]) => [email, unpack(entry)])) }) : undefined;
    },
  };
}
export const memoryCoding = (document, details) =>
  ({ document: memoryRows(document, accountRows), details: memoryRows(details, detailRows) });
