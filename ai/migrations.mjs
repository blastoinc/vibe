import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ask } from "../blasto/facts.mjs";

// blasto/recovery.blasto decides which state and migrations are safe. It answers with the problem, if any.
function accept(op, evidence) {
  const problem = ask(op, evidence);
  if (problem) throw Error(problem);
}

export function checksum(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function atomicWrite(path, value) {
  const temp = path + "." + randomUUID() + ".tmp";
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify(value) + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
    const dir = openSync(dirname(path), "r");
    try { fsyncSync(dir); } finally { closeSync(dir); }
  } catch (error) {
    try { unlinkSync(temp); } catch {}
    throw error;
  }
}

export function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

// Publish a nonempty directory in one rename. A live owner never expires.
// Reapers can unlink only the unique marker they observed on the dead owner.
export function withLock(dir, work) {
  const lock = join(dir, "migration.lock");
  const token = process.pid + "-" + randomUUID();
  const candidate = lock + "." + token;
  mkdirSync(candidate);
  writeFileSync(join(candidate, token), "");
  let held = false;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        renameSync(candidate, lock);
        held = true;
        break;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
        try {
          const [owner] = readdirSync(lock);
          const pid = Number(owner?.split("-")[0]);
          if (!Number.isSafeInteger(pid) || pid <= 0 || alive(pid)) break;
          unlinkSync(join(lock, owner));
          rmdirSync(lock);
        } catch (race) {
          if (!["ENOENT", "ENOTEMPTY"].includes(race.code)) throw race;
        }
      }
    }
    if (!held) throw Object.assign(Error("Migration in progress"), { code: "BUSY" });
    return work();
  } finally {
    const path = held ? lock : candidate;
    unlinkSync(join(path, token));
    try { rmdirSync(path); } catch (e) {
      if (!["ENOENT", "ENOTEMPTY"].includes(e.code)) throw e;
    }
  }
}

export function object(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function version(state) {
  return Object.hasOwn(state, "schema_version") ? state.schema_version : 0;
}

export function verify(state) {
  const record = object(state);
  const { _sha256, ...data } = record ? state : {};
  accept("stateProblem", { record, version: record ? version(state) : undefined, signed: _sha256 !== undefined,
    matches: _sha256 === checksum(data) });
  return state;
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

// Steps are append-only. Expand first, dual-read old fields throughout the
// compatibility window. Contract only fields explicitly retired in an earlier release.
export const steps = [
  { expand: state => ({ settings: {}, ...state }) },
];

export function migrate(state, plan = steps) {
  verify(state);
  const target = plan.length;
  accept("migrationProblem", { version: version(state), target, settings: true, changed: [] });
  while (version(state) < plan.length) {
    const index = version(state);
    const { _sha256, schema_version, ...old } = state;
    const step = plan[index];
    const next = step.expand(structuredClone(old));
    const settings = object(next) && object(next.settings);
    const changed = !settings ? [] : Object.keys(old)
      .filter(key => !Object.hasOwn(next, key) || !isDeepStrictEqual(next[key], old[key]))
      .map(key => ({ removed: !Object.hasOwn(next, key), contracted: !!step.contract?.includes(key),
        retired: plan.slice(0, index).some(s => s.retire?.includes(key)) }));
    accept("migrationProblem", { version: index, target, settings, changed });
    const data = { ...next, schema_version: index + 1 };
    state = verify({ ...data, _sha256: checksum(data) });
  }
  accept("migrationProblem", { version: version(state), target, settings: !version(state) || object(state.settings), changed: [] });
  return state;
}
