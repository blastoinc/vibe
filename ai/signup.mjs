import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { guardTurnstile } from "./turnstile.mjs";
import { allows, ask, holds, plain } from "../blasto/facts.mjs";

export const signupCapabilities = { invite_codes: true, invite_only_signup: true, waitlist: true, waitlist_enabled: true };

// blasto/signup.blasto maps replies and errors. Codes and the service secret stay here.
let warnedOffline = false;

function fail(code = "ADMIN_UNAVAILABLE", retryAfter) {
  throw Object.assign(new Error(code), { status: Number(plain("signupStatus", code)), signupError: code, retryAfter });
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
    const status = String(response.status);
    try { result = await response.json(); } catch { /* The status can still name the error. */ }
    // A reply without JSON never names an invite or input error.
    const error = result === undefined && status === "400" ? "ADMIN_UNAVAILABLE" :
      ask("signupReply", { path, status, ok: result?.ok, api_version: result?.api_version, error: result?.error });
    if (error) fail(error, error === "RATE_LIMITED" ? response.headers?.get("Retry-After") : undefined);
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
    const { name, company, use_case, language, source } = body;
    const defaults = ask("waitlistRequest", { name, company, use_case, language, source });
    if (!defaults) fail("Invalid input");
    const fields = { email };
    for (const key of ["name", "company", "use_case", "language", "source"]) {
      if (body[key] !== undefined) fields[key] = body[key].trim();
    }
    const { language: preferred, source: named } = JSON.parse(defaults);
    fields.language = preferred;
    if (!named) fields.source = "vibe";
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
  check(holds("emailAddress", { value }));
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

export const waitlistPath = path => allows("waitlistPath", path);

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
