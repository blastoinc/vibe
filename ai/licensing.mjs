import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function selfHosted() {
  return {
    ok: true, api_version: "1", mode: "self_hosted", valid: true, status: "active",
    plan: "self_hosted", is_comped: false, is_trial: false, trial_days_remaining: null,
    expires_at: null, entitlements: {
      products: ["core", "vibe", "bots", "pulse"], max_users: 0, max_workers: 0,
      max_bots: 0, max_projects: 0, storage_gb: 0, shared_spaces: true, ai_features: true,
    }, grace_until: null,
  };
}

function failure(status) {
  return { ok: false, api_version: "1", mode: "licensed", valid: false, status,
    entitlements: {}, grace_until: null };
}

const hour = 3600000;
const record = value => value && typeof value === "object" && !Array.isArray(value);
const credential = value => typeof value === "string" && value.trim().length > 0 && value.length <= 8192;

// Only expose license fields, never the response envelope or the key.
function normalize(data, mode) {
  const status = data.status ?? "active";
  if (data.valid === false || data.ok === false || !["active", "trial", "trialing"].includes(status)) {
    return failure(["expired", "revoked", "suspended"].includes(status) ? status : "invalid");
  }
  const expires = data.expires_at ?? null;
  let days = data.trial_days_remaining ?? null;
  if (expires !== null) {
    const remaining = Date.parse(expires) - Date.now();
    if (typeof expires !== "string" || !Number.isFinite(remaining)) return failure("invalid");
    if (remaining <= 0) return failure("expired");
    if (data.is_trial) days = Math.ceil(remaining / (24 * hour));
  }
  return {
    ok: true, api_version: "1", mode, valid: true, status, plan: data.plan ?? "licensed",
    is_comped: data.is_comped === true, is_trial: data.is_trial === true,
    trial_days_remaining: days, expires_at: expires,
    entitlements: record(data.entitlements) ? data.entitlements : {}, grace_until: null,
  };
}

export function verifyOffline(key, secret) {
  const match = /^BLASTO-([\w-]+)\.([\w-]+)$/.exec(key);
  if (!secret || !match) return failure("invalid");
  const [, payload, signature] = match;
  const expected = createHmac("sha256", secret).update(payload).digest();
  const actual = Buffer.from(signature, /^[a-f0-9]{64}$/i.test(signature) ? "hex" : "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return failure("invalid");
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url"));
    if (record(data)) return normalize(data, "offline");
  } catch { /* Malformed payload. */ }
  return failure("invalid");
}

function config({ env = process.env, dataDir = ".blasto", fetch = globalThis.fetch } = {}) {
  const hours = Number(env.BLASTO_LICENSE_GRACE_HOURS ?? 168);
  return {
    url: env.BLASTO_ADMIN_URL?.replace(/\/+$/, ""), secret: env.BLASTO_LICENSE_SIGNING_SECRET,
    key: env.BLASTO_LICENSE_KEY?.trim(), fetch, dataDir,
    grace: Number.isFinite(hours) && hours >= 0 ? hours * hour : 168 * hour,
    activation: join(dataDir, "license.json"), cache: join(dataDir, "verification.json"),
  };
}

function read(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function save(settings, file, value) {
  mkdirSync(settings.dataDir, { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

async function post(settings, action, body) {
  try {
    const response = await settings.fetch(settings.url + "/api/licenses/" + action, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000), redirect: "error",
    });
    if (response.status >= 500) return null;
    if (!response.ok) return failure("invalid");
    const result = await response.json();
    return record(result) ? result : failure("invalid");
  } catch { return null; }
}

async function verify(key, settings, allowGrace) {
  if (!credential(key)) return failure("invalid");
  if (!settings.url) return verifyOffline(key, settings.secret);
  const id = createHash("sha256").update(JSON.stringify([settings.url, key])).digest("hex");
  const data = await post(settings, "verify", { license_key: key });
  if (data) {
    const result = typeof data.valid === "boolean" ? normalize(data, "online") : failure("invalid");
    if (result.valid) {
      save(settings, settings.cache, { id, checked: Date.now(), result });
    } else if (read(settings.cache)?.id === id) {
      rmSync(settings.cache, { force: true });
    }
    return result;
  }

  // Only a previous online success for this exact Admin and key can grant grace.
  const cached = allowGrace && read(settings.cache);
  if (cached?.id === id && cached.checked <= Date.now()) {
    const result = normalize(cached.result, "grace");
    const until = Math.min(cached.checked + settings.grace,
      result.expires_at ? Date.parse(result.expires_at) : Infinity);
    if (result.valid && Date.now() < until) {
      return { ...result, grace_until: new Date(until).toISOString() };
    }
  }
  return failure("unavailable");
}

export async function getLicenseStatus(options) {
  const settings = config(options);
  if (settings.key) return verify(settings.key, settings, true);
  const saved = read(settings.activation);
  if (saved !== undefined) return verify(saved?.key, settings, true);
  return settings.url || settings.secret ? failure("missing_key") : selfHosted();
}

export async function activateLicense(key, options) {
  const settings = config(options);
  if (settings.key) return failure("environment_key");
  if (!credential(key)) return failure("invalid");
  const result = await verify(key.trim(), settings, false);
  if (result.valid) save(settings, settings.activation, { key: key.trim() });
  return result;
}

export async function redeemCode(code, options) {
  const settings = config(options);
  if (settings.key) return failure("environment_key");
  if (!settings.url) return failure("admin_required");
  if (!credential(code)) return failure("invalid");
  const data = await post(settings, "redeem", { code: code.trim() });
  if (!data) return failure("unavailable");
  if (data.ok === false || data.valid === false) return failure("invalid");
  return activateLicense(data.license_key, options);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > 16384) return null;
    chunks.push(Buffer.from(chunk));
  }
  try { return JSON.parse(Buffer.concat(chunks)); }
  catch { return null; }
}

// Mount behind the host's admin authorization. Return false for unrelated routes.
export async function handleLicenseRequest(req, res, options) {
  const route = req.url.split("?")[0];
  const status = route === "/api/license/status";
  const activate = route === "/api/license/activate";
  if (!status && !activate && route !== "/api/license/redeem") return false;
  function send(code, result) {
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(result));
    return true;
  }
  try {
    const method = status ? "GET" : "POST";
    if (req.method !== method) {
      res.setHeader("Allow", method);
      return send(405, failure("method_not_allowed"));
    }
    if (status) return send(200, await getLicenseStatus(options));
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      return send(415, failure("json_required"));
    }
    const body = await readBody(req);
    const result = activate ? await activateLicense(body?.license_key, options)
      : await redeemCode(body?.code, options);
    return send(result.valid ? 200 : result.status === "unavailable" ? 503 : 400, result);
  } catch {
    return send(500, failure("internal_error"));
  }
}
