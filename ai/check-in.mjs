import { createHash, createPublicKey, verify } from "node:crypto";
import { Buffer } from "node:buffer";
import { t } from "../website/public/vibe/i18n.mjs";
import { languageFromAcceptLanguage } from "../website/public/vibe/languages.mjs";

export function failure(status) {
  return { ok: false, api_version: "1", mode: "licensed", valid: false, status,
    entitlements: {}, grace_until: null };
}

const hour = 3600000;
const record = value => value && typeof value === "object" && !Array.isArray(value);
export const credential = value => typeof value === "string" && value.trim().length > 0 && value.length <= 8192;

// Only expose license fields, never the response envelope or the key.
function normalize(data, mode, tenant, blocked = false) {
  const products = data.entitlements?.products;
  if ((tenant && data.tenant_id !== tenant) || !Array.isArray(products) ||
      !(products.includes("vibe") || products.includes("*"))) return failure("invalid");
  const now = Date.now();
  const date = value => typeof value === "string" ? Date.parse(value) : NaN;
  const due = date(data.nextCheckInAt);
  const expires = data.expires_at;
  const end = due + data.offlineGraceHours * hour;
  if (!Number.isFinite(data.offlineGraceHours) || data.offlineGraceHours < 0 ||
      !Number.isFinite(end)) return failure("invalid");
  if (data.state === "expired" || (expires !== null && now >= date(expires))) {
    return suspension(data, "expired");
  }
  if (data.state === "revoked") return suspension(data, "revoked");
  if (blocked || data.access !== "active" || !["active", "grace"].includes(data.state) ||
      !(date(data.issuedAt) <= now) || !(expires === null || now < date(expires)) ||
      now >= end) {
    return suspension(data, data.state === "suspended_unpaid" ? "suspended_unpaid" : "suspended");
  }
  const status = now < due ? "active" : "grace";
  const days = data.is_trial && expires !== null ? Math.ceil((date(expires) - now) / (24 * hour)) : null;
  const result = {
    ok: true, api_version: "1", mode, valid: true, status, plan: data.plan ?? "licensed",
    is_comped: data.is_comped === true, is_trial: data.is_trial === true,
    trial_days_remaining: days, expires_at: expires,
    entitlements: data.entitlements, grace_until: new Date(end).toISOString(),
  };
  // Signed tenant configuration stays out of public license status responses.
  return Object.defineProperty(result, "instance_urls", { value: data.tenant?.instance_urls ?? data.instance_urls });
}

export function suspension(data, status = "suspended_unpaid") {
  let renewUrl = "https://blasto.dev/";
  try {
    const url = new URL(data?.renewUrl);
    if (url.protocol === "https:" && !url.username && !url.password) renewUrl = url.href;
  } catch { /* Use the public site. */ }
  return { ...failure(status), code: "LICENSE_SUSPENDED", renewUrl };
}

export function verifyOffline(signed, spki, tenant, blocked = false, mode = "offline") {
  try {
    const [, payload, signature] = /^([\w-]+)\.([\w-]+)$/.exec(signed);
    const publicKey = createPublicKey(spki.startsWith("-----BEGIN PUBLIC KEY-----")
      ? spki.replaceAll("\\n", "\n")
      : { key: Buffer.from(spki, "base64url"), type: "spki", format: "der" });
    const bytes = Buffer.from(signature, "base64url");
    if (publicKey.asymmetricKeyType === "ed25519" && bytes.toString("base64url") === signature &&
        verify(null, Buffer.from(payload), publicKey, bytes)) {
      return normalize(JSON.parse(Buffer.from(payload, "base64url")), mode, tenant, blocked);
    }
  } catch { /* Reject malformed keys and manifests. */ }
  return failure("invalid");
}

export async function post({ env, fetch = globalThis.fetch }, action, body) {
  try {
    const url = new URL(env.BLASTO_ADMIN_URL);
    if (url.protocol !== "https:" && !(env.BLASTO_LOCAL_MODE === "true" &&
        url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
      return failure("invalid");
    }
    const path = action === "checkin" ? "/api/v1/licenses/checkin" : "/api/licenses/" + action;
    const target = env.BLASTO_ADMIN_URL.replace(/\/+$/, "") + path;
    const init = {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000), redirect: "error",
    };
    // Workers on one Cloudflare account reach Admin through a service binding. An injected fetch wins.
    const bound = fetch === globalThis.fetch && typeof env.ADMIN?.fetch === "function";
    const response = await (bound ? env.ADMIN.fetch(target, init) : fetch(target, init));
    const data = await response.json().catch(() => null);
    if (action === "checkin") {
      if (response.status >= 500) return failure("unavailable");
      if (response.status === 402 || (response.status === 200 && data?.ok === true)) {
        return { signed: data?.signed, blocked: response.status === 402 };
      }
      return failure("invalid");
    }
    if (response.status === 402 || data?.status === "suspended_unpaid" ||
        data?.code === "LICENSE_SUSPENDED") return suspension(data ?? {});
    if (response.status >= 500) return failure("unavailable");
    return response.ok && record(data) ? data : failure("invalid");
  } catch { return failure("unavailable"); }
}

// Disposable per-process/isolate cache. Never persist credentials or trust a cached verdict.
const manifests = new Map();

export async function checkIn(settings, key = settings.env.BLASTO_LICENSE_KEY?.trim()) {
  if (!credential(key)) return failure("missing_key");
  const env = settings.env;
  if (!env.BLASTO_ADMIN_URL) return failure("admin_required");
  const spki = env.LICENSE_ED25519_PUBLIC_KEY || env.BLASTO_LICENSE_PUBLIC_KEY;
  if (!spki) return failure("invalid");
  const tenant = (env.LICENSE_TENANT_ID || env.BLASTO_LICENSE_TENANT_ID || env.BLASTO_TENANT_ID)?.trim();
  const id = createHash("sha256").update(JSON.stringify([env.BLASTO_ADMIN_URL, tenant, spki, key])).digest("hex");
  const data = await post(settings, "checkin", { license_key: key, tenant_id: tenant || undefined });
  if (data.status === "unavailable") {
    return !settings.liveOnly && manifests.has(id) ? verifyOffline(manifests.get(id), spki, tenant) : data;
  }
  manifests.delete(id);
  const result = verifyOffline(data.signed, spki, tenant, data.blocked, "online");
  if (result.valid) {
    if (manifests.size >= 64) manifests.delete(manifests.keys().next().value);
    manifests.set(id, data.signed);
  }
  return result;
}

export function denial(result, acceptLanguage) {
  const unpaid = result.status === "suspended_unpaid";
  const error = t(unpaid ? "license.unpaid" : "license.denied", languageFromAcceptLanguage(acceptLanguage));
  const unavailable = result.status === "unavailable";
  return { status: unavailable ? 503 : 402,
    body: { ...result, error, code: unavailable ? "LICENSE_REQUIRED" : "LICENSE_SUSPENDED" } };
}
