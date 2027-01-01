import { timingSafeEqual } from "node:crypto";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { digest } from "./accounts.mjs";
import { allows, ask, holds, plain, verdict } from "../blasto/facts.mjs";

// blasto/signup.blasto owns the flags, the errors and their statuses. Codes stay here.
export const signupCapabilities = (claimable = false) => verdict("signupCapabilities", { claimable });

function fail(code) {
  throw Object.assign(new Error(code), { status: Number(plain("signupStatus", code)), signupError: code });
}

// The operator's own code for the first account. The form sends it as token, and other Blasto apps use the other names.
export function requireSetupCode(body, env, limited) {
  const expected = env.VIBE_OWNER_KEY?.trim();
  const given = body.token || body.setup_code || body.invite_code || body.inviteCode;
  const problem = ask("setupCodeProblem", { configured: !!expected, limited: !!expected && limited(),
    matches: !!expected && typeof given === "string" && timingSafeEqual(Buffer.from(digest(given.trim())), Buffer.from(digest(expected))) });
  if (problem) fail(problem);
}

export function signupFailure({ signupError: code }, acceptLanguage) {
  const locale = resolveLanguage({ acceptLanguage });
  return { ok: false, api_version: "1", error: code, locale, message: t("signup." + code, locale) };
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

// Blasto is free, so nobody needs a license or has to ask for access. Older apps and pages still use these addresses.
// They get a fixed answer, and what they send is not read. Answers whether the request was one of these.
export function answeredRetired(req, res) {
  const path = req.url.split("?")[0];
  const license = plain("licenseAnswer", req.method + " " + path);
  const waitlist = allows("waitlistPath", path);
  if (!license && !waitlist) return false;
  res.setHeader("Cache-Control", "no-store");
  if (waitlist) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return true;
    }
  }
  const code = req.method === "POST" ? "WAITLIST_CLOSED" : "Invalid input";
  if (waitlist) res.statusCode = Number(plain("signupStatus", code));
  res.setHeader("Content-Type", "application/json");
  res.end(license || JSON.stringify(signupFailure({ signupError: code }, req.headers["accept-language"])));
  return true;
}
