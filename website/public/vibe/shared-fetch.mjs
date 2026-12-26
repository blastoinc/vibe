// Several modules on one page ask for the same account facts. They share the running request and its answer for a moment.
const life = 5000;
const answers = new Map();

/** Reads a private JSON address once for every caller. Failed reads are never kept. */
export function sharedRead(path) {
  const kept = answers.get(path);
  if (kept && (!kept.at || Date.now() - kept.at < life)) return kept.answer;
  const entry = { at: 0 };
  const drop = () => { if (answers.get(path) === entry) answers.delete(path); };
  entry.answer = fetch(path, { cache: "no-store" }).then(async response => {
    const data = await response.json().catch(() => null);
    entry.at = Date.now();
    if (!response.ok) drop();
    return { ok: response.ok, status: response.status, data };
  }).catch(error => { drop(); throw error; });
  answers.set(path, entry);
  return entry.answer;
}

/** Drops every answer, for example after someone signs in or out. */
export const forgetReads = () => answers.clear();
