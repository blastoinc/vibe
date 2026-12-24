import { ask, holds, plain } from "../blasto/facts.mjs";

// blasto/turnstile.blasto decides when forms are protected and which results count.
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

function trim(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function turnstileConfig(env = {}) {
  const siteKey = trim(env.TURNSTILE_SITE_KEY);
  const secretKey = trim(env.TURNSTILE_SECRET_KEY);
  const required = trim(env.TURNSTILE_REQUIRED) === "true";
  const mode = ask("turnstileMode", { site: !!siteKey, secret: !!secretKey, required: String(required) });
  return { siteKey, secretKey, required, mode, ready: mode === "ready", enabled: mode !== "off" };
}

export function turnstileCsp(env) {
  return plain("csp", turnstileConfig(env).siteKey ? "turnstile" : "account");
}

export function turnstileToken(body = {}) {
  const token = body["cf-turnstile-response"] ?? body.cf_turnstile_response;
  return trim(token);
}

export function clientIp(req) {
  const headers = req?.headers || {};
  const cf = trim(headers["cf-connecting-ip"]);
  if (cf) return cf;
  const forwarded = trim(headers["x-forwarded-for"]);
  if (forwarded) return forwarded.split(",")[0].trim();
  return trim(req?.socket?.remoteAddress);
}

function addHost(hosts, value) {
  const raw = trim(value);
  if (!raw) return;
  try {
    const host = raw.includes("://") ? new URL(raw).hostname : raw.split(":")[0];
    if (host) hosts.add(host.toLowerCase());
  } catch {}
}

export function allowedHostnames(req, env = {}) {
  const hosts = new Set();
  addHost(hosts, req?.headers?.host);
  addHost(hosts, req?.headers?.["x-blasto-public-origin"]);
  addHost(hosts, env.VIBE_URL);
  return hosts;
}

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code, turnstileError: code });
}

export async function verifyTurnstile(token, env, ip, expectedAction, options = {}) {
  const config = turnstileConfig(env);
  if (!config.enabled) return;
  const response = trim(token);
  const refusal = ask("turnstileInput", { mode: config.mode, length: response.length });
  if (refusal === "TURNSTILE_UNAVAILABLE") fail(403, "Turnstile is not configured", refusal);
  if (refusal) fail(400, refusal === "TURNSTILE_REQUIRED" ? "Turnstile token required" : "Invalid Turnstile token", refusal);
  const send = options.send || fetch;
  let result;
  try {
    const reply = await send(SITEVERIFY, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: config.secretKey, response, remoteip: ip || undefined }),
      signal: AbortSignal.timeout(10000),
    });
    result = await reply.json();
  } catch {
    fail(403, "Turnstile verification failed", "TURNSTILE_FAILED");
  }
  const allowed = options.hostnames instanceof Set ? options.hostnames : allowedHostnames(options.req, env);
  if (!holds("turnstileVerdict", { success: result?.success, hostname: result?.hostname, hosts: [...allowed],
    expected: expectedAction, action: result?.action })) {
    fail(403, "Turnstile verification failed", "TURNSTILE_FAILED");
  }
}

export async function guardTurnstile(req, body, env, expectedAction, options = {}) {
  await verifyTurnstile(turnstileToken(body), env, clientIp(req), expectedAction, {
    ...options, req, hostnames: allowedHostnames(req, env),
  });
}
