import { t } from "../website/public/vibe/i18n.mjs";
import { normalizeLanguage, resolveLanguage } from "../website/public/vibe/languages.mjs";
import { guardTurnstile } from "./turnstile.mjs";

export const signupCapabilities = { invite_codes: true, invite_only_signup: true, waitlist: true, waitlist_enabled: true };
const errors = { INVITE_REQUIRED: 400, INVITE_INVALID: 404, INVITE_REVOKED: 410, INVITE_EXPIRED: 410, INVITE_EXHAUSTED: 410 };

let warnedOffline = false;

function fail(code = "ADMIN_UNAVAILABLE", status = errors[code] || 503, retryAfter) {
  throw Object.assign(new Error(code), { status, signupError: code, retryAfter });
}

export function inviteCode(body) {
  const raw = body.invite_code ?? body.inviteCode;
  if (typeof raw !== "string" || !raw.trim()) fail("INVITE_REQUIRED");
  return raw.trim().toUpperCase();
}

export function signupService(env, send) {
  if (env.BLASTO_INVITE_CODES?.trim() && !warnedOffline) {
    warnedOffline = true;
    console.warn("BLASTO_INVITE_CODES offline/CI override active. Blasto Admin invite redemption is disabled.");
  }

  async function post(path, body) {
    const headers = { "Content-Type": "application/json" };
    if (path === "invites/redeem") {
      const secret = env.BLASTO_INVITE_SERVICE_SECRET?.trim();
      if (!secret) fail("INVITE_SERVICE_UNAVAILABLE");
      headers["X-Blasto-Service-Secret"] = secret;
    }
    const origin = env.ADMIN_API_URL || env.BLASTO_ADMIN_URL || "https://admin.blasto.dev";
    let response, result;
    try {
      response = await send(origin.replace(/\/+$/, "") + "/api/v1/" + path, {
        method: "POST", headers, body: JSON.stringify(body),
        redirect: "manual", signal: AbortSignal.timeout(10000),
      });
    } catch { fail(); }
    if (response.status === 429) fail("RATE_LIMITED", 429, response.headers?.get("Retry-After"));
    if (path === "invites/redeem" && [401, 503].includes(response.status)) fail("INVITE_SERVICE_UNAVAILABLE");
    try {
      result = await response.json();
    } catch { fail(); }
    if (response.status !== 200 || result?.ok !== true || result.api_version !== "1") {
      if (typeof result?.error === "string" && Object.hasOwn(errors, result.error)) fail(result.error);
      if (path === "waitlist" && response.status === 400) fail("Invalid input", 400);
      fail();
    }
    return result.data;
  }

  async function redeem(code, email, username) {
    if (env.BLASTO_INVITE_CODES?.trim()) {
      if (!env.BLASTO_INVITE_CODES.toUpperCase().split(/[\s,]+/).includes(code)) fail("INVITE_INVALID");
      return;
    }
    username = (typeof username === "string" && username.trim()) || email.split("@")[0];
    const data = await post("invites/redeem", { code, email, username, product: "vibe" });
    if (data?.redeemed !== true) fail();
  }

  async function waitlist(body, email) {
    const fields = { email };
    for (const key of ["name", "company", "use_case", "language", "source"]) {
      if (body[key] === undefined) continue;
      if (typeof body[key] !== "string") fail("Invalid input", 400);
      fields[key] = body[key].trim();
    }
    if (!fields.name) fail("Invalid input", 400);
    fields.language = normalizeLanguage(fields.language) || "en";
    fields.source ||= "vibe";
    const data = await post("waitlist", fields);
    if (!data?.request?.id || data.request.status !== "pending") fail();
    return { ok: true, api_version: "1", data: { request: { id: data.request.id, status: "pending" } } };
  }
  return { redeem, waitlist };
}

export function check(ok, status = 400, message = "Invalid or expired request") {
  if (!ok) throw Object.assign(new Error(message), { status });
}
export function address(value) {
  check(typeof value === "string" && value.length <= 254 && /^[^@\s<>;,]+@[^@\s<>;,]+\.[^@\s<>;,]+$/u.test(value));
  return value.toLowerCase();
}
export async function input(req) {
  if (req.method === "GET") return {};
  check(req.headers["content-type"]?.split(";")[0] === "application/json", 415);
  let data = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    data += chunk;
    check(data.length <= 8192, 413);
  }
  try {
    const body = JSON.parse(data || "{}");
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {}
  check(false);
}

export const waitlistPath = path => path === "/api/waitlist" || path === "/api/v1/waitlist";

export async function handleWaitlist(req, res, waitlist, options = {}) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  res.setHeader("Content-Type", "application/json");
  try {
    check(req.method === "POST", 405);
    const body = await input(req);
    await guardTurnstile(req, body, options.env || {}, "waitlist", options);
    res.end(JSON.stringify(await waitlist(body, address(body.email))));
  } catch (error) {
    if (error.retryAfter) res.setHeader("Retry-After", error.retryAfter);
    res.statusCode = error.status || 500;
    const locale = resolveLanguage({ acceptLanguage: req.headers["accept-language"] });
    const code = error.signupError || error.turnstileError || "Invalid input";
    res.end(JSON.stringify({ ok: false, api_version: "1", error: code, locale, message: t("signup." + code, locale) }));
  }
}
