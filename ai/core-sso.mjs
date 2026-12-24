// Optional sign-in through Blasto Core, the OpenID Connect provider of the stack. Active only when
// CORE_SSO_URL is set. store is the result of accounts() and send replaces fetch in tests.
import { createHash, randomBytes } from "node:crypto";
import { digest, preferences, secret } from "./accounts.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";

export const ssoPath = "/api/auth/sso/";
const checkEvery = 15000;
// accounts.mjs imports this module, so nothing here may use its exports while loading.
const day = 86400000;
const sessionLife = 7 * day;
const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const logoutEvent = "http://schemas.openid.net/event/backchannel-logout";
const statuses = { INVALID_LOGIN: 401, SIGN_IN_REQUIRED: 401, MFA_REQUIRED: 403, ACCESS_DENIED: 403, READ_ONLY: 403,
  MANAGED_BY_CORE: 403, ACCOUNT_CONFLICT: 409, SIGN_IN_FAILED: 400, CORE_UNAVAILABLE: 503 };

export function ssoError(code) {
  return Object.assign(new Error(code), { ssoError: true, code, status: statuses[code] });
}
export function ssoFailure({ code }, headers) {
  const locale = resolveLanguage({ acceptLanguage: new Headers(headers).get("accept-language") });
  return { ok: false, code, locale, error: t("sso." + code, locale) };
}

export const ssoEnabled = env => !!env.CORE_SSO_URL?.trim();
export const ssoDiscovery = env => {
  if (!ssoEnabled(env)) return { sso_enabled: false };
  const data = { sso_enabled: true, sso_login_url: ssoPath + "login" };
  try { data.password_reset_url = new URL(coreUrl(env)).origin + "/"; } catch {}
  return data;
};
export const ssoSetupError = code => "/?sso_error=" + encodeURIComponent(code);

const clientId = env => env.CORE_SSO_CLIENT_ID || "vibe";
function coreUrl(env) {
  const url = URL.parse(env.CORE_SSO_URL.trim());
  // A bad setting must not fall back to local sign-in.
  if (!url || (url.protocol !== "https:" &&
    !/^http:\/\/(?:127\.0\.0\.1|(?:[a-z0-9-]+\.)*localhost)(?::\d+)?$/.test(url.origin))) throw ssoError("CORE_UNAVAILABLE");
  return (url.origin + url.pathname).replace(/\/+$/, "");
}
const issuer = env => new URL(coreUrl(env)).origin;
export const logoutUrl = (env, publicOrigin) =>
  coreUrl(env) + "/logout?post_logout_redirect_uri=" + encodeURIComponent(publicOrigin + "/");

const cookie = (name, value, seconds, origin) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}` +
  (origin.startsWith("https:") ? "; Secure" : "");
// Lax, because the browser arrives from Core's site right after sign-in.
export const sessionCookie = (origin, token = "") => cookie("vibe", token, token ? sessionLife / 1000 : 0, origin);
export const stateCookie = (origin, value = "") => cookie("blasto_sso_state", value, value ? 300 : 0, origin);

// Passing fields makes an authenticated form POST.
async function call(env, send = fetch, path, fields) {
  const url = coreUrl(env) + path;
  const init = { redirect: "manual", signal: AbortSignal.timeout(10000) };
  if (fields) {
    init.method = "POST";
    init.body = new URLSearchParams({ client_id: clientId(env),
      ...(env.CORE_SSO_CLIENT_SECRET && { client_secret: env.CORE_SSO_CLIENT_SECRET }), ...fields });
  }
  let response, data;
  try {
    response = await (env.CORE?.fetch ? env.CORE.fetch(new Request(url, init)) : send(url, init));
    data = await response.json();
  } catch { throw ssoError("CORE_UNAVAILABLE"); }
  if (response.status >= 500 || ["invalid_client", "unauthorized_client"].includes(data?.error)) {
    console.error("Blasto Core sign-in:", path, response.status);
    throw ssoError("CORE_UNAVAILABLE");
  }
  return { ok: response.ok, data: data ?? {} };
}

async function exchange(env, send, fields, refused) {
  const { ok, data } = await call(env, send, "/token", fields);
  if (ok) return data;
  throw ssoError({ access_denied: "ACCESS_DENIED", mfa_required: "MFA_REQUIRED" }[data.error] ?? refused);
}

const decode = part => JSON.parse(Buffer.from(part, "base64url").toString());

// The claims of a token that Core signed for this client.
async function verify(env, send, now, token, typ) {
  const invalid = () => ssoError("SIGN_IN_FAILED");
  try {
    const parts = String(token).split(".");
    const [header, claims] = parts.slice(0, 2).map(decode);
    const seconds = now() / 1000;
    if (parts.length !== 3 || header.alg !== "RS256" || header.typ !== typ || claims.iss !== issuer(env) ||
        claims.aud !== clientId(env) || !(claims.exp > seconds - 30) || !(claims.iat < seconds + 30)) throw invalid();
    const { data } = await call(env, send, "/.well-known/jwks.json");
    const { kty, n, e } = data.keys.find(key => key.kid === header.kid);
    const key = await crypto.subtle.importKey("jwk", { kty, n, e }, algorithm, false, ["verify"]);
    if (!await crypto.subtle.verify(algorithm, key, Buffer.from(parts[2], "base64url"),
      Buffer.from(parts[0] + "." + parts[1]))) throw invalid();
    return claims;
  } catch (error) { throw error.ssoError ? error : invalid(); }
}

const allowed = ({ core_role, app_role, permissions }) => core_role === "owner" ||
  (!!app_role && app_role !== "none") || permissions.some(name => name.startsWith("vibe:"));

// Core's answers by session ID or access token. Requests that arrive together share one check, and so do
// callers that hold a read-only copy of the accounts.
const answers = new WeakMap();
function introspect(env, send, now, token) {
  if (!answers.has(env)) answers.set(env, new Map());
  const recent = answers.get(env);
  for (const [key, row] of recent) if (now() - row.at >= checkEvery) recent.delete(key);
  const key = digest(token);
  if (recent.has(key)) return recent.get(key).claims;
  const at = now();
  const claims = (async () => {
    const { ok, data } = await call(env, send, "/introspect", { token, app: "vibe" });
    if (!ok || typeof data.active !== "boolean") throw ssoError("CORE_UNAVAILABLE");
    if (!data.active || !data.sub || !data.sid) return null;
    const permissions = Array.isArray(data.permissions) ? data.permissions.filter(name => typeof name === "string") : [];
    const found = { ...data, permissions, checked_at: at };
    return allowed(found) ? found : null;
  })();
  recent.set(key, { at, claims });
  // An outage is not an answer.
  claims.catch(() => recent.delete(key));
  return claims;
}

function vibeRole({ core_role, permissions }) {
  if (core_role === "owner") return "owner";
  if (permissions.includes("vibe:admin")) return "admin";
  return permissions.some(name => ["vibe:chat", "vibe:code"].includes(name)) ? "member" : "viewer";
}
export const readOnly = (user, env) => ssoEnabled(env) && user.role === "viewer";

// Finds or creates the local account of a Core user and applies their current access.
// Returns the account and whether it changed.
function provision({ state }, claims) {
  const { sub, app_role, permissions } = claims;
  let user = state.users.find(row => row.core_sub === sub);
  if (!user) {
    // The name identifies the account in projects and headers. Only a real email may look like one.
    const name = [claims.email, claims.username, sub].find((value, index) => typeof value === "string" &&
      (index ? /^\w[\w.-]*$/ : /^[^@\s<>;,]+@[^@\s<>;,]+\.[^@\s<>;,]+$/u).test(value)).toLowerCase();
    user = state.users.find(row => row.email === name);
    if (user?.core_sub) throw ssoError("ACCOUNT_CONFLICT");
    if (!user) {
      // No password produces this hash.
      user = { email: name, salt: secret(), hash: randomBytes(64).toString("hex"), preferences: { ...preferences } };
      state.users.push(user);
    }
  }
  const access = { core_sub: sub, role: vibeRole(claims), app_role: app_role ?? "none", permissions, verified: true };
  const changed = Object.keys(access).some(key => JSON.stringify(user[key]) !== JSON.stringify(access[key]));
  return { user: Object.assign(user, access), changed };
}

const save = store => { if (!store.readOnly) store.save(); };
const revoked = ({ state }, sid) => !!state.revoked_sids?.some(row => row.sid === sid);
function endSessions(store, sid, remember) {
  const { state, now } = store;
  state.sessions = state.sessions.filter(row => row.core_sid !== sid);
  // Every local session of this Core session has expired by then.
  if (remember && !revoked(store, sid)) (state.revoked_sids ??= []).push({ sid, expires: now() + sessionLife + day });
  save(store);
}

async function startSession(store, env, send, sid, mobile) {
  const { state, now } = store;
  const claims = await introspect(env, send, now, sid);
  if (!claims) throw ssoError("ACCESS_DENIED");
  const { user } = provision(store, claims);
  const token = secret();
  state.sessions.push({ hash: digest(token), email: user.email, mobile, expires: now() + sessionLife, core_sid: claims.sid,
    checked_at: claims.checked_at, app_role: user.app_role, permissions: user.permissions });
  save(store);
  return { user, token };
}

// Returns where to send the browser and the cookies to set.
export async function startLogin(req, env, publicOrigin) {
  const [state, nonce, verifier] = Array.from({ length: 3 }, () => randomBytes(32).toString("base64url"));
  const query = new URLSearchParams({ response_type: "code", client_id: clientId(env),
    redirect_uri: publicOrigin + ssoPath + "callback", scope: "openid profile email", state, nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
  return { location: coreUrl(env) + "/authorize?" + query,
    cookies: [stateCookie(publicOrigin, [state, nonce, verifier].join("."))] };
}

export async function handleCallback(req, store, env, publicOrigin, send) {
  const query = new URL(req.url, publicOrigin).searchParams;
  const [, state, nonce, verifier] =
    req.headers.cookie?.match(/(?:^|; *)blasto_sso_state=([\w-]+)\.([\w-]+)\.([\w-]+)(?:;|$)/) ?? [];
  if (!state || query.get("state") !== state) throw ssoError("SIGN_IN_FAILED");
  if (query.get("error") === "access_denied") throw ssoError("ACCESS_DENIED");
  if (!query.get("code")) throw ssoError("SIGN_IN_FAILED");
  const tokens = await exchange(env, send, { grant_type: "authorization_code", code: query.get("code"),
    redirect_uri: publicOrigin + ssoPath + "callback", code_verifier: verifier }, "SIGN_IN_FAILED");
  const claims = await verify(env, send, store.now, tokens.id_token, "JWT");
  if (claims.nonce !== nonce || typeof claims.sid !== "string") throw ssoError("SIGN_IN_FAILED");
  const { token } = await startSession(store, env, send, claims.sid, false);
  return { location: "/", cookies: [sessionCookie(publicOrigin, token), stateCookie(publicOrigin)] };
}

// Older apps send a password to Vibe. Core checks it.
export async function passwordLogin(body, store, env, send) {
  const username = body.email ?? body.username;
  if (typeof username !== "string" || !username.trim() || username.length > 254 ||
      typeof body.password !== "string" || !body.password) throw ssoError("INVALID_LOGIN");
  const { sid } = await exchange(env, send, { grant_type: "password", username: username.trim(), password: body.password,
    scope: "openid profile email", ...(typeof body.mfa_code === "string" && { mfa_code: body.mfa_code }) }, "INVALID_LOGIN");
  if (typeof sid !== "string") throw ssoError("CORE_UNAVAILABLE");
  return startSession(store, env, send, sid, body.mobile === true);
}

// Core confirms a session at most every 15 seconds. An outage throws and keeps the session.
export async function validateSession(store, session, env, send) {
  const { state, now } = store;
  const sid = session.core_sid;
  if (!sid) return false;
  if (revoked(store, sid)) {
    endSessions(store, sid);
    return false;
  }
  if (now() - session.checked_at < checkEvery) return true;
  const claims = await introspect(env, send, now, sid);
  if (!claims) {
    endSessions(store, sid);
    return false;
  }
  // Someone may have signed out while Core answered.
  const current = state.sessions.find(row => row.hash === session.hash);
  if (!current || revoked(store, sid)) return false;
  const { user, changed } = provision(store, claims);
  Object.assign(current, { checked_at: claims.checked_at, app_role: user.app_role, permissions: user.permissions });
  if (changed) save(store);
  return true;
}

// Only an access token that Core issued to a Vibe app is worth asking Core about.
function accessToken(token, env) {
  if (token?.split(".").length !== 3) return;
  let claims;
  try { claims = decode(token.split(".")[1]); } catch { return; }
  if (claims?.iss === issuer(env) && claims.app === "vibe" && claims.token_use === "access" &&
      typeof claims.sid === "string") return claims;
}
// Enough of a session to sign out an app that holds a Core access token.
export function tokenSession(bearer, env) {
  const claims = accessToken(bearer, env);
  return claims && { core_sid: claims.sid };
}

// The account behind a Vibe session token, or behind a Core access token from a mobile or desktop app.
export async function ssoUser(store, { bearer, cookie }, env, send) {
  const { state, now, lookup } = store;
  if (accessToken(bearer, env)) {
    const claims = await introspect(env, send, now, bearer);
    if (!claims || revoked(store, claims.sid)) return;
    const { user, changed } = provision(store, claims);
    if (changed) save(store);
    return user;
  }
  const session = lookup(state.sessions, bearer || cookie);
  if (session && await validateSession(store, session, env, send)) {
    return state.users.find(row => row.email === session.email);
  }
}

export async function handleBackchannelLogout(req, store, env, send) {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 16384) throw ssoError("SIGN_IN_FAILED");
  }
  const claims = await verify(env, send, store.now, new URLSearchParams(text).get("logout_token"), "logout+jwt");
  if (typeof claims.sid !== "string" || !claims.sid || claims.nonce !== undefined || !claims.events?.[logoutEvent]) {
    throw ssoError("SIGN_IN_FAILED");
  }
  endSessions(store, claims.sid, true);
  return { ok: true };
}

// Ends the Core session in every app. The browser opens logout_url to clear the Core cookie as well.
export async function revokeAndLogout(store, session, env, publicOrigin, send) {
  const sid = session?.core_sid;
  if (sid) {
    endSessions(store, sid);
    // Remember the session only once Core has ended it, or the same person could not sign in again.
    const ended = await call(env, send, "/revoke", { token: sid }).then(result => result.ok, () => false);
    if (ended) endSessions(store, sid, true);
  }
  return { ok: true, logout_url: logoutUrl(env, publicOrigin) };
}
