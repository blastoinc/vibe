// The passwords and keys of one project. Blasto Core keeps the values and gives them to the project's coding jobs.
// Vibe passes a new value on and never saves, logs or returns one.
import { ask, holds, verdict } from "../blasto/facts.mjs";

/** call reaches Core with the user's own access, fail names an error. */
export async function projectKeys({ call, fail, scope, method, id, body }) {
  const { connections = [] } = await call("connections");
  const rows = connections.map(row => ({ row, owner: ask("keyOwner", { provider: row.provider, projects: row.projects, scope }) }))
    .filter(({ owner }) => owner);
  const view = (row, owner) => verdict("keyView", { id: row.id, label: row.account_label, name: row.env_vars?.[0], owner });
  if (method === "GET") return { keys: rows.map(({ row, owner }) => view(row, owner)) };
  // The rules get facts about a value, never the value.
  const { value } = body ?? {}, typed = typeof value === "string";
  if (method !== "DELETE" && !holds("keyRequest", { action: id ? "replace" : "add", label: body.label,
    typed, blank: !typed || !value.trim(), size: typed ? value.length : 0 })) throw fail("invalid_request");
  const approved = body?.approval_id ? { approval_id: body.approval_id } : {};
  if (!id) {
    const taken = connections.filter(row => row.provider === "custom").flatMap(row => row.env_vars ?? []);
    const label = body.label.normalize("NFKD").replace(/\p{M}/gu, ""), plain = ask("keyName", { label });
    // Only names that begin alike can collide, so an account with many keys still fits into one question.
    const name = ask("keyName", { label, taken: taken.filter(item => item.startsWith(plain)) });
    if (!name) throw fail("conflict");
    const account_label = body.label.trim();
    await call("connections", { method, body: { provider: "custom", name, value, account_label, projects: [scope], ...approved } });
    return { name };
  }
  // A key that other projects use too is not this project's to change.
  if (!rows.some(({ row, owner }) => row.id === id && owner === "own")) throw fail("not_found");
  await call("connections/" + encodeURIComponent(id), { method, body: { ...(method === "PATCH" && { value }), ...approved } });
  return { id };
}
