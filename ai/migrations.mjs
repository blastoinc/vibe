import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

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
  if (!object(state) || !Number.isSafeInteger(version(state)) || version(state) < 0)
    throw Error("Invalid state");
  const { _sha256, ...data } = state;
  if ((version(state) || _sha256 !== undefined) && _sha256 !== checksum(data))
    throw Error("State checksum mismatch");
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
  if (version(state) > plan.length) throw Error("Unsupported newer schema");
  while (version(state) < plan.length) {
    const index = version(state);
    const { _sha256, schema_version, ...old } = state;
    const step = plan[index];
    const next = step.expand(structuredClone(old));
    if (!object(next) || !object(next.settings)) throw Error("Invalid settings");
    for (const key of Object.keys(old)) {
      const retired = plan.slice(0, index).some(s => s.retire?.includes(key));
      if (step.contract?.includes(key) && retired && !Object.hasOwn(next, key)) continue;
      if (!Object.hasOwn(next, key) || !isDeepStrictEqual(next[key], old[key]))
        throw Error("Incompatible migration");
    }
    const data = { ...next, schema_version: index + 1 };
    state = verify({ ...data, _sha256: checksum(data) });
  }
  if (version(state) && !object(state.settings)) throw Error("Invalid settings");
  return state;
}
