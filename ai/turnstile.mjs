const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const CSP = "default-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'";
const TURNSTILE_CSP = CSP +
  "; script-src 'self' https://challenges.cloudflare.com" +
  "; frame-src https://challenges.cloudflare.com" +
  "; connect-src 'self' https://challenges.cloudflare.com";

function trim(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function turnstileConfig(env = {}) {
  const siteKey = trim(env.TURNSTILE_SITE_KEY);
  const secretKey = trim(env.TURNSTILE_SECRET_KEY);
  const required = trim(env.TURNSTILE_REQUIRED) === "true";
  const ready = Boolean(siteKey && secretKey);
  // Stay off only when neither key is set and Turnstile is not required.
  const enabled = required || Boolean(siteKey || secretKey);
  return { siteKey, secretKey, required, ready, enabled };
}

export function turnstileCsp(env) {
  return turnstileConfig(env).siteKey ? TURNSTILE_CSP : CSP;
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
  if (!config.ready) fail(403, "Turnstile is not configured", "TURNSTILE_UNAVAILABLE");
  const response = trim(token);
  if (!response) fail(400, "Turnstile token required", "TURNSTILE_REQUIRED");
  if (response.length > 2048) fail(400, "Invalid Turnstile token", "TURNSTILE_FAILED");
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
  if (result?.success !== true) fail(403, "Turnstile verification failed", "TURNSTILE_FAILED");
  const hostname = trim(result.hostname).toLowerCase();
  const allowed = options.hostnames instanceof Set ? options.hostnames : allowedHostnames(options.req, env);
  if (!hostname || !allowed.has(hostname)) {
    fail(403, "Turnstile verification failed", "TURNSTILE_FAILED");
  }
  if (expectedAction && result.action !== expectedAction) {
    fail(403, "Turnstile verification failed", "TURNSTILE_FAILED");
  }
}

export async function guardTurnstile(req, body, env, expectedAction, options = {}) {
  await verifyTurnstile(turnstileToken(body), env, clientIp(req), expectedAction, {
    ...options, req, hostnames: allowedHostnames(req, env),
  });
}
