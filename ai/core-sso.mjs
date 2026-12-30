// Optional sign-in through Blasto Core, the OpenID Connect provider of the stack. Active only when
// CORE_SSO_URL is set. store is the result of accounts() and send replaces fetch in tests.
import { createHash, randomBytes } from "node:crypto";
import { digest, preferences, secret } from "./accounts.mjs";
import { allows, ask, catalog, holds, plain, verdict } from "../blasto/facts.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";

export const ssoPath = "/api/auth/sso/";
// blasto/sso.blasto owns the claims, access, session and cookie rules. Tokens and passwords stay here.
// accounts.mjs imports this module, so nothing here may use its exports while loading.
const { check: checkEvery, session: sessionLife, remember: rememberFor } = catalog("ssoPolicy");
const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const logoutEvent = "http://schemas.openid.net/event/backchannel-logout";

export function ssoError(code) {
  return Object.assign(new Error(code), { ssoError: true, code, status: Number(plain("ssoStatus", code)) });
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
export const ssoSetupError = (code, next) => "/?sso_error=" + encodeURIComponent(code) +
  (next ? "&next=" + encodeURIComponent(next) : "");
// The page to open after sign-in, or "" unless blasto/gateway.blasto finds it safe to follow.
export const returnPath = req => plain("returnPath", new URL(req.url, "http://localhost").searchParams.get("next") ?? "");
// The callback finds the page in the state cookie and checks it again, because a browser can change cookies.
const stateParts = req =>
  req.headers.cookie?.match(/(?:^|; *)blasto_sso_state=([\w-]+)\.([\w-]+)\.([\w-]+)(?:\.([\w-]+))?(?:;|$)/) ?? [];
export const savedReturnPath = req => plain("returnPath", Buffer.from(stateParts(req)[4] ?? "", "base64url").toString());

const clientId = env => env.CORE_SSO_CLIENT_ID || "vibe";
function coreUrl(env) {
  const url = URL.parse(env.CORE_SSO_URL.trim());
  // A bad setting must not fall back to local sign-in.
  if (!url || !allows("ssoIssuer", url.origin)) throw ssoError("CORE_UNAVAILABLE");
  return (url.origin + url.pathname).replace(/\/+$/, "");
}
const issuer = env => new URL(coreUrl(env)).origin;
export const logoutUrl = (env, publicOrigin) =>
  coreUrl(env) + "/logout?post_logout_redirect_uri=" + encodeURIComponent(publicOrigin + "/");

const cookie = (kind, name, value, origin) => name + "=" + value +
  ask("ssoCookie", { kind, set: !!value, secure: origin.startsWith("https:") });
export const sessionCookie = (origin, token = "") => cookie("session", "vibe", token, origin);
export const stateCookie = (origin, value = "") => cookie("state", "blasto_sso_state", value, origin);
// The browser markers that this step sets or clears. blasto/sso.blasto decides when silent checks pause.
export const markerCookies = (origin, step) => Object.entries(verdict("ssoMarkers", step))
  .filter(([, change]) => change !== "keep")
  .map(([kind, change]) => cookie(kind, "blasto_sso_" + kind, change === "set" ? "1" : "", origin));
export const localCookie = (origin, token) => cookie("local", "vibe", token, origin);
export const cookieNamed = (header, name) => header?.match(new RegExp("(?:^|; *)" + name + "=([^;]*)"))?.[1] ?? "";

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
  if (holds("ssoOutage", { status: response.status, error: data?.error })) {
    console.error("Blasto Core sign-in:", path, response.status);
    throw ssoError("CORE_UNAVAILABLE");
  }
  return { ok: response.ok, data: data ?? {} };
}

async function exchange(env, send, fields, refused) {
  const { ok, data } = await call(env, send, "/token", fields);
  if (ok) return data;
  throw ssoError(ask("ssoExchange", { error: data.error, refused }));
}

const decode = part => JSON.parse(Buffer.from(part, "base64url").toString());

// The claims of a token that Core signed for this client.
async function verify(env, send, now, token, typ) {
  const invalid = () => ssoError("SIGN_IN_FAILED");
  try {
    const parts = String(token).split(".");
    const [header, claims] = parts.slice(0, 2).map(decode);
    if (!holds("ssoClaims", { three: parts.length === 3, alg: header.alg, typ: header.typ, wanted: typ, iss: claims.iss,
      issuer: issuer(env), aud: claims.aud, client: clientId(env), exp: claims.exp, iat: claims.iat, now: now() / 1000 })) throw invalid();
    const { data } = await call(env, send, "/.well-known/jwks.json");
    const { kty, n, e } = data.keys.find(key => key.kid === header.kid);
    const key = await crypto.subtle.importKey("jwk", { kty, n, e }, algorithm, false, ["verify"]);
    if (!await crypto.subtle.verify(algorithm, key, Buffer.from(parts[2], "base64url"),
      Buffer.from(parts[0] + "." + parts[1]))) throw invalid();
    return claims;
  } catch (error) { throw error.ssoError ? error : invalid(); }
}

const access = ({ core_role, app_role, permissions }) => verdict("ssoAccess", { core_role, app_role, permissions });

// Core's answers by session ID or access token, and the checks that still wait for one. Requests that arrive
// together share one check, and so do callers that hold a read-only copy of the accounts.
const answers = new WeakMap();
function answersOf(env, now) {
  if (!answers.has(env)) answers.set(env, { recent: new Map(), asking: new Map() });
  const found = answers.get(env);
  for (const [key, row] of found.recent) if (now() - row.at >= checkEvery) found.recent.delete(key);
  return found;
}
const lastAnswer = (env, now, token) => answersOf(env, now).recent.get(digest(token));

// Asks Core now, or joins the check that is on its way. An outage throws and is not an answer.
function introspect(env, send, now, token) {
  const { recent, asking } = answersOf(env, now), key = digest(token);
  if (asking.has(key)) return asking.get(key);
  const at = now();
  const check = (async () => {
    const { ok, data } = await call(env, send, "/introspect", { token, app: "vibe" });
    if (!ok || typeof data.active !== "boolean") throw ssoError("CORE_UNAVAILABLE");
    const permissions = Array.isArray(data.permissions) ? data.permissions.filter(name => typeof name === "string") : [];
    const found = { ...data, permissions, checked_at: at };
    const claims = data.active && data.sub && data.sid && access(found).allowed ? found : null;
    recent.set(key, { at, claims });
    return claims;
  })().finally(() => asking.delete(key));
  asking.set(key, check);
  return check;
}

export const readOnly = (user, env) => holds("readOnly", { sso: ssoEnabled(env), role: user.role });

// Finds or creates the local account of a Core user and applies their current access.
// Returns the account and whether it changed.
function provision({ state }, claims) {
  const { sub, app_role, permissions } = claims;
  let user = state.users.find(row => row.core_sub === sub);
  if (!user) {
    // The name identifies the account in projects and headers. Only a real email may look like one.
    const field = ask("ssoIdentity", { email: claims.email, username: claims.username, sub });
    if (!field) throw ssoError("CORE_UNAVAILABLE");
    const name = claims[field].toLowerCase();
    user = state.users.find(row => row.email === name);
    if (user?.core_sub) throw ssoError("ACCOUNT_CONFLICT");
    if (!user) {
      // No password produces this hash.
      user = { email: name, salt: secret(), hash: randomBytes(64).toString("hex"), preferences: { ...preferences } };
      state.users.push(user);
    }
  }
  const current = { core_sub: sub, role: access(claims).role, app_role: app_role ?? "none", permissions, verified: true };
  const changed = Object.keys(current).some(key => JSON.stringify(user[key]) !== JSON.stringify(current[key]));
  return { user: Object.assign(user, current), changed };
}

const save = store => { if (!store.readOnly) store.save(); };
const revoked = ({ state }, sid) => !!state.revoked_sids?.some(row => row.sid === sid);
function endSessions(store, sid, remember) {
  const { state, now } = store;
  state.sessions = state.sessions.filter(row => row.core_sid !== sid);
  // Every local session of this Core session has expired by then.
  if (remember && !revoked(store, sid)) (state.revoked_sids ??= []).push({ sid, expires: now() + rememberFor });
  save(store);
}

async function startSession(store, env, send, sid, mobile) {
  const { state, now } = store;
  const last = lastAnswer(env, now, sid), claims = last ? last.claims : await introspect(env, send, now, sid);
  if (!claims) throw ssoError("ACCESS_DENIED");
  const { user } = provision(store, claims);
  const token = secret();
  state.sessions.push({ hash: digest(token), email: user.email, mobile, expires: now() + sessionLife, core_sid: claims.sid,
    checked_at: claims.checked_at, app_role: user.app_role, permissions: user.permissions });
  save(store);
  return { user, token };
}

// Returns where to send the browser and the cookies to set.
export async function startLogin(req, env, publicOrigin, silent = false) {
  const [state, nonce, verifier] = Array.from({ length: 3 }, () => randomBytes(32).toString("base64url"));
  const query = new URLSearchParams({ response_type: "code", client_id: clientId(env),
    redirect_uri: publicOrigin + ssoPath + "callback", scope: "openid profile email", state, nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
  if (silent) query.set("prompt", "none");
  const next = Buffer.from(returnPath(req)).toString("base64url");
  const cookies = [stateCookie(publicOrigin, [state, nonce, verifier, ...(next ? [next] : [])].join(".")),
    ...markerCookies(publicOrigin, { step: "start", silent })];
  return { location: coreUrl(env) + "/authorize?" + query, cookies };
}

export async function handleCallback(req, store, env, publicOrigin, send) {
  const query = new URL(req.url, publicOrigin).searchParams;
  const [, state, nonce, verifier] = stateParts(req);
  const refusal = ask("ssoCallback", { state: !!state && query.get("state") === state, error: query.get("error"),
    code: !!query.get("code") });
  // A silent check with no Core session returns to sign-in. Only now do further silent checks pause.
  if (refusal === "SIGN_IN_REQUIRED") {
    return { location: "/", cookies: [stateCookie(publicOrigin), ...markerCookies(publicOrigin, { step: "refused", code: refusal })] };
  }
  if (refusal) throw ssoError(refusal);
  const tokens = await exchange(env, send, { grant_type: "authorization_code", code: query.get("code"),
    redirect_uri: publicOrigin + ssoPath + "callback", code_verifier: verifier }, "SIGN_IN_FAILED");
  const claims = await verify(env, send, store.now, tokens.id_token, "JWT");
  if (claims.nonce !== nonce || typeof claims.sid !== "string") throw ssoError("SIGN_IN_FAILED");
  const { token } = await startSession(store, env, send, claims.sid, false);
  return { location: savedReturnPath(req) || "/", cookies: [sessionCookie(publicOrigin, token), stateCookie(publicOrigin),
    ...markerCookies(publicOrigin, { step: "signed_in" })] };
}

// Older apps send a password to Vibe. Core checks it.
export async function passwordLogin(body, store, env, send) {
  const username = body.email ?? body.username;
  if (!holds("ssoPassword", { username, password: typeof body.password === "string" && !!body.password })) {
    throw ssoError("INVALID_LOGIN");
  }
  const { sid } = await exchange(env, send, { grant_type: "password", username: username.trim(), password: body.password,
    scope: "openid profile email", ...(typeof body.mfa_code === "string" && { mfa_code: body.mfa_code }) }, "INVALID_LOGIN");
  if (typeof sid !== "string") throw ssoError("CORE_UNAVAILABLE");
  return startSession(store, env, send, sid, body.mobile === true);
}

// Applies an answer of Core to a session. Tells whether the session goes on.
function applyAnswer(store, session, claims) {
  const { state } = store, sid = session.core_sid;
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

// No session goes on for more than 15 seconds without an answer of Core. A request shortly before that asks Core
// in the background, so people who keep working do not wait. An outage throws once a request has to wait, and keeps the session.
export async function validateSession(store, session, env, send) {
  const { now } = store, sid = session.core_sid;
  const last = sid && lastAnswer(env, now, sid);
  // Another copy of the accounts can have a later answer than this one.
  const later = last?.at > session.checked_at;
  const known = ask("ssoSession", { sid: !!sid, revoked: !!sid && (last?.claims === null || revoked(store, sid)),
    age: now() - (later ? last.at : session.checked_at) });
  if (known === "ended") endSessions(store, sid);
  if (known === "ended" || known === "none") return false;
  if (known === "check") return applyAnswer(store, session, await introspect(env, send, now, sid));
  if (known === "renew") introspect(env, send, now, sid).then(claims => applyAnswer(store, session, claims)).catch(() => {});
  return !later || applyAnswer(store, session, last.claims);
}

// Only an access token that Core issued to a Vibe app is worth asking Core about.
function accessToken(token, env) {
  if (token?.split(".").length !== 3) return;
  let claims;
  try { claims = decode(token.split(".")[1]); } catch { return; }
  if (holds("ssoAccessToken", { iss: claims?.iss, issuer: issuer(env), app: claims?.app, token_use: claims?.token_use,
    sid: claims?.sid })) return claims;
}
// Enough of a session to sign out an app that holds a Core access token.
export function tokenSession(bearer, env) {
  const claims = accessToken(bearer, env);
  return claims && { core_sid: claims.sid, core_sub: claims.sub };
}
/** How this server asks Core for the person of a live Core session. Core checks the secret, the session and their access. */
export const personRequest = (env, sid) => ({
  base: coreUrl(env),
  headers: { "X-Blasto-Session": sid, Authorization: "Basic " +
    Buffer.from([clientId(env), env.CORE_SSO_CLIENT_SECRET].map(encodeURIComponent).join(":")).toString("base64") },
  send: env.CORE?.fetch && ((url, init) => env.CORE.fetch(new Request(url, init))),
});

// Keeps the Core session of an app with the others, so sign-out ends it too. Without a hash it signs nobody in to Vibe.
function retainSession({ state, now }, user, core_sid) {
  const stored = state.sessions.findLast(row => row.core_sid === core_sid);
  if (!holds("ssoRetain", { left: stored && stored.expires - now() })) return false;
  state.sessions = state.sessions.filter(row => row.hash || row.core_sid !== core_sid);
  state.sessions.push({ email: user.email, core_sid, expires: now() + sessionLife });
  return true;
}

// The account behind a Vibe session token, or behind a Core access token from a mobile or desktop app.
export async function ssoUser(store, { bearer, cookie }, env, send) {
  const { state, now, lookup } = store;
  if (accessToken(bearer, env)) {
    const last = lastAnswer(env, now, bearer);
    const known = ask("ssoSession", { sid: true, revoked: last?.claims === null, age: now() - last?.at });
    if (known === "renew") introspect(env, send, now, bearer).catch(() => {});
    const claims = known === "check" ? await introspect(env, send, now, bearer) : last.claims;
    if (!claims || revoked(store, claims.sid)) return;
    const { user, changed } = provision(store, claims);
    if (retainSession(store, user, claims.sid) || changed) save(store);
    return user;
  }
  const session = lookup(state.sessions, bearer || cookie);
  if (session && await validateSession(store, session, env, send)) {
    return state.users.find(row => row.email === session.email);
  }
}

/** When Core answered last for a sign-in that ssoUser just accepted. */
export const confirmedAt = ({ state, now, lookup }, token, env) =>
  lookup(state.sessions, token)?.checked_at ?? lastAnswer(env, now, token)?.at;

export async function handleBackchannelLogout(req, store, env, send) {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 16384) throw ssoError("SIGN_IN_FAILED");
  }
  const claims = await verify(env, send, store.now, new URLSearchParams(text).get("logout_token"), "logout+jwt");
  if (!holds("ssoLogoutToken", { sid: claims.sid, nonce: claims.nonce !== undefined, event: !!claims.events?.[logoutEvent] })) {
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
