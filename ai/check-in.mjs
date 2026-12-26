import { createHash, createPublicKey, verify } from "node:crypto";
import { Buffer } from "node:buffer";
import { ask, holds, plain, verdict } from "../blasto/facts.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { languageFromAcceptLanguage } from "../website/public/vibe/languages.mjs";

export function failure(status) {
  return { ok: false, api_version: "1", mode: "licensed", valid: false, status,
    entitlements: {}, grace_until: null };
}

const record = value => value && typeof value === "object" && !Array.isArray(value);
// Only the length of a key or code leaves this file. blasto/licensing.blasto owns the rules.
export const credential = value => typeof value === "string" &&
  holds("credentialShape", { filled: !!value.trim(), length: value.length });

// Only expose license fields, never the response envelope or the key.
function normalize(data, mode, tenant, blocked = false) {
  const now = Date.now();
  const date = value => typeof value === "string" ? Date.parse(value) : NaN;
  const due = date(data.nextCheckInAt);
  const expires = data.expires_at;
  const { status, valid, days, end, fallback } = verdict("licenseManifest", {
    tenant: tenant || "", tenant_id: data.tenant_id, products: data.entitlements?.products, hours: data.offlineGraceHours,
    now, due, issued: date(data.issuedAt), expires: expires === null ? null : date(expires),
    state: data.state, access: data.access, blocked, trial: !!data.is_trial,
  });
  if (!valid) return status === "invalid" ? failure(status) : suspension(data, status);
  const limits = verdict("licenseEntitlements", {
    plan: data.plan ?? "licensed", fallback: fallback === true,
    max_projects: data.entitlements?.max_projects, max_workers: data.entitlements?.max_workers,
    max_users: data.entitlements?.max_users,
  });
  const result = {
    ok: true, api_version: "1", mode, valid: true, status, plan: limits.plan,
    is_comped: data.is_comped === true, is_trial: fallback === true ? false : data.is_trial === true,
    trial_days_remaining: fallback === true ? null : days, expires_at: fallback === true ? null : expires,
    entitlements: { ...data.entitlements, max_projects: limits.max_projects, max_workers: limits.max_workers,
      max_users: limits.max_users, byok: true },
    fallback: fallback === true, grace_until: new Date(end).toISOString(),
  };
  // Signed tenant configuration stays out of public license status responses.
  return Object.defineProperty(result, "instance_urls", { value: data.tenant?.instance_urls ?? data.instance_urls });
}

export function suspension(data, status = "suspended_unpaid") {
  let renewUrl = "https://blasto.dev/";
  try {
    const url = new URL(data?.renewUrl);
    if (holds("renewable", { protocol: url.protocol, credentials: !!(url.username || url.password) })) renewUrl = url.href;
  } catch { /* Use the public site. */ }
  return { ...failure(status), code: "LICENSE_SUSPENDED", renewUrl };
}

export function verifyOffline(signed, spki, tenant, blocked = false, mode = "offline") {
  return verifiedManifest(signed, spki, tenant, blocked, mode) ?? failure("invalid");
}

function verifiedManifest(signed, spki, tenant, blocked, mode) {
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
}

export async function post({ env, fetch = globalThis.fetch }, action, body) {
  try {
    const url = new URL(env.BLASTO_ADMIN_URL);
    if (!holds("serviceUrl", { protocol: url.protocol, hostname: url.hostname, local: env.BLASTO_LOCAL_MODE === "true" })) {
      return failure("invalid");
    }
    const path = action === "checkin" ? "/api/v1/licenses/checkin" : "/api/licenses/" + action;
    const target = env.BLASTO_ADMIN_URL.replace(/\/+$/, "") + path;
    const init = {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000), redirect: "manual",
    };
    // Workers on one Cloudflare account reach Admin through a service binding. An injected fetch wins.
    const bound = fetch === globalThis.fetch && typeof env.ADMIN?.fetch === "function";
    const response = await (bound ? env.ADMIN.fetch(target, init) : fetch(target, init));
    const data = await response.json().catch(() => null);
    const reply = ask("licenseReply", { action, status: response.status, ok: data?.ok, state: data?.status,
      code: data?.code, record: !!record(data) });
    if (reply === "signed" || reply === "blocked") return { signed: data?.signed, blocked: reply === "blocked" };
    if (reply === "suspended") return suspension(data ?? {});
    return reply === "data" ? data : failure(reply);
  } catch { return failure("unavailable"); }
}

// Disposable per-process/isolate cache. Never persist credentials or trust a cached verdict.
const manifests = new Map();
const pending = new Map();

async function refresh(settings, id, key, tenant, spki) {
  const data = await post(settings, "checkin", { license_key: key, tenant_id: tenant || undefined });
  if (data.status === "unavailable") return data;
  const result = verifiedManifest(data.signed, spki, tenant, data.blocked, "online");
  if (result?.valid) {
    if (!manifests.has(id) && manifests.size >= 64) manifests.delete(manifests.keys().next().value);
    manifests.set(id, { signed: data.signed, checkedAt: Date.now() });
  } else {
    manifests.delete(id);
  }
  return result ?? failure("invalid");
}

export async function checkIn(settings, key = settings.env.BLASTO_LICENSE_KEY?.trim()) {
  const env = settings.env;
  const spki = env.LICENSE_ED25519_PUBLIC_KEY || env.BLASTO_LICENSE_PUBLIC_KEY;
  const missing = ask("checkInReady", { key: credential(key), admin: !!env.BLASTO_ADMIN_URL, public_key: !!spki });
  if (missing) return failure(missing);
  const tenant = (env.LICENSE_TENANT_ID || env.BLASTO_LICENSE_TENANT_ID || env.BLASTO_TENANT_ID)?.trim();
  const id = createHash("sha256").update(JSON.stringify([env.BLASTO_ADMIN_URL, tenant, spki, key])).digest("hex");
  let request = pending.get(id);
  if (!request) {
    const cached = manifests.get(id);
    if (!settings.liveOnly && cached && holds("licenseFresh", { now: Date.now(), checkedAt: cached.checkedAt })) {
      const result = verifyOffline(cached.signed, spki, tenant, false, "online");
      if (result.valid) return result;
    }
    request = refresh(settings, id, key, tenant, spki).finally(() => pending.delete(id));
    pending.set(id, request);
  }
  const result = await request;
  if (settings.liveOnly || result.status !== "unavailable") return result;
  const cached = manifests.get(id);
  if (!cached) return result;
  const offline = verifyOffline(cached.signed, spki, tenant);
  if (offline.valid) return offline;
  manifests.delete(id);
  return result;
}

export function denial(result, acceptLanguage) {
  const { status, code, key } = JSON.parse(plain("licenseDenial", String(result.status)));
  return { status, body: { ...result, error: t(key, languageFromAcceptLanguage(acceptLanguage)), code } };
}
