
const g = globalThis;
g.__vibeFiles ??= new Map();
const files = g.__vibeFiles;
export function bindSql(s) { g.__vibeSql = s; }
export function loadFiles() {
  files.clear();
  for (const row of g.__vibeSql.exec("SELECT path, data FROM vibe_files").toArray()) files.set(row.path, Buffer.from(row.data));
}
function norm(p) { return String(p).replace(/^file:\/\//, ""); }
export function existsSync(p) { return files.has(norm(p)); }
export function readFileSync(p, opts) { const k = norm(p); if (!files.has(k)) { const e = new Error("ENOENT: " + k); e.code = "ENOENT"; throw e; } const b = files.get(k); return opts ? b.toString(typeof opts === "string" ? opts : opts.encoding) : b; }
export function writeFileSync(p, data) { const k = norm(p); const b = Buffer.from(data); files.set(k, b); g.__vibeSql.exec("INSERT OR REPLACE INTO vibe_files (path, data) VALUES (?, ?)", k, b); }
export function renameSync(a, b) { const ka = norm(a), kb = norm(b); const v = files.get(ka); files.delete(ka); files.set(kb, v); g.__vibeSql.exec("DELETE FROM vibe_files WHERE path = ?", ka); g.__vibeSql.exec("INSERT OR REPLACE INTO vibe_files (path, data) VALUES (?, ?)", kb, v); }
export function mkdirSync() {}
export default { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync };
export function rmSync(p) { const k = norm(p); files.delete(k); g.__vibeSql.exec("DELETE FROM vibe_files WHERE path = ?", k); }
export function seed(path, buf) { files.set(path, Buffer.from(buf)); }
function unsupported(name) { return function () { const e = new Error("ENOSYS: " + name + " is not available in the Vibe Worker"); e.code = "ENOSYS"; throw e; }; }
export const realpathSync = p => norm(p);
export const readdirSync = () => [];
export const mkdtempSync = unsupported("mkdtempSync");
export const unlinkSync = unsupported("unlinkSync");
export const rmdirSync = unsupported("rmdirSync");
export const openSync = unsupported("openSync");
export const closeSync = unsupported("closeSync");
export const readSync = unsupported("readSync");
export const fstatSync = unsupported("fstatSync");
export const constants = { O_RDONLY: 0, O_NOFOLLOW: 0 };
export const fsyncSync = unsupported("fsyncSync");
