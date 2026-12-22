import { createPublicKey, verify } from "node:crypto";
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
function normalize(data, mode) {
  if (data.status === "suspended_unpaid" || data.code === "LICENSE_SUSPENDED") {
    return suspension(data);
  }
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

export function suspension(data) {
  let renewUrl = "https://blasto.dev/";
  try {
    const url = new URL(data?.renewUrl);
    if (url.protocol === "https:" && !url.username && !url.password) renewUrl = url.href;
  } catch { /* Use the public site. */ }
  return { ...failure("suspended_unpaid"), code: "LICENSE_SUSPENDED", renewUrl };
}

export function verifyOffline(key, pem) {
  const match = /^BLASTO-([\w-]+)\.([\w-]+)$/.exec(key);
  if (!pem || !match) return failure("invalid");
  try {
    const [, payload, signature] = match;
    const publicKey = createPublicKey(pem.replaceAll("\\n", "\n"));
    if (publicKey.asymmetricKeyType !== "ed25519" ||
        !verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64url"))) {
      return failure("invalid");
    }
    const claims = JSON.parse(Buffer.from(payload, "base64url"));
    if (record(claims)) return normalize(claims, "offline");
  } catch { /* Reject malformed keys and payloads. */ }
  return failure("invalid");
}

export async function post({ env, fetch = globalThis.fetch }, action, body) {
  try {
    const url = new URL(env.BLASTO_ADMIN_URL);
    if (url.protocol !== "https:" && !(env.BLASTO_LOCAL_MODE === "true" &&
        url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
      return failure("invalid");
    }
    const response = await fetch(env.BLASTO_ADMIN_URL.replace(/\/+$/, "") + "/api/licenses/" + action, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000), redirect: "error",
    });
    const data = await response.json().catch(() => null);
    if (response.status === 402 || data?.status === "suspended_unpaid" ||
        data?.code === "LICENSE_SUSPENDED") return suspension(data ?? {});
    if (response.status >= 500) return failure("unavailable");
    return response.ok && record(data) ? data : failure("invalid");
  } catch { return failure("unavailable"); }
}

export async function checkIn(settings, key = settings.env.BLASTO_LICENSE_KEY?.trim()) {
  if (!credential(key)) return failure("missing_key");
  const signed = verifyOffline(key, settings.env.BLASTO_LICENSE_PUBLIC_KEY);
  if (!signed.valid) return signed;
  if (!settings.env.BLASTO_ADMIN_URL) return failure("admin_required");
  const data = await post(settings, "verify", { license_key: key });
  if (data.status === "unavailable") return failure("unavailable");
  return typeof data.valid === "boolean" ? normalize(data, "online") : failure("invalid");
}

export function denial(result, acceptLanguage) {
  const unpaid = result.code === "LICENSE_SUSPENDED";
  const error = t(unpaid ? "license.unpaid" : "license.denied", languageFromAcceptLanguage(acceptLanguage));
  return { status: unpaid ? 402 : result.status === "unavailable" ? 503 : 403,
    body: { ...result, error, code: result.code ?? "LICENSE_REQUIRED" } };
}
