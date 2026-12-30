import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { confirmedAt, ssoEnabled, ssoUser, tokenSession } from "./core-sso.mjs";
import { ask, catalog, holds } from "../blasto/facts.mjs";

export const digest = value => createHash("sha256").update(value).digest("hex");
export const secret = () => randomBytes(32).toString("hex");
// Lifetimes in milliseconds. blasto/accounts.blasto owns them and the account rules.
export const lifetimes = catalog("accountPolicy");
export const preferences = { human_needed: true, bot_activity: true, worker_health: true };

const derive = promisify(scrypt);
export async function passwordHash(password, salt) {
  return (await derive(password, salt, 64, { N: 65536, r: 8, p: 2, maxmem: 128 * 1024 ** 2 })).toString("hex");
}

const blank = () => ({ users: [], tokens: [], sessions: [], attempts: [] });

// One Node process owns the file or database document (see database.mjs).
// Mutations are synchronous, including token consumption.
export function accounts(source, now, readOnly = false) {
  const document = source && typeof source === "object" ? source : null;
  const file = document ? null : source;
  let state = document?.text ? JSON.parse(document.text) : blank();
  if (file) {
    try {
      state = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  function dropSendMode() {
    let changed = false;
    for (const user of state.users ?? []) {
      if (user && Object.hasOwn(user, "chat_send_mode")) {
        delete user.chat_send_mode;
        changed = true;
      }
    }
    return changed;
  }
  dropSendMode();
  document?.onRestore?.(text => {
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, text ? JSON.parse(text) : blank());
    if (dropSendMode() && !readOnly) queueMicrotask(() => {
      try { save(); } catch (error) { console.error("Blasto Vibe accounts:", error.message); }
    });
  });
  function save() {
    for (const key of ["tokens", "sessions", "attempts"]) {
      state[key] = state[key].filter(row => row.expires > now());
    }
    if (state.revoked_sids) state.revoked_sids = state.revoked_sids.filter(row => row.expires > now());
    document?.write(JSON.stringify(state));
    if (file) {
      writeFileSync(file + ".tmp", JSON.stringify(state), { mode: 0o600 });
      renameSync(file + ".tmp", file);
    }
  }
  function issue(email, type) {
    const token = secret();
    const expires = now() + (type === "password_reset" ? lifetimes.password_reset : lifetimes.token);
    state.tokens = state.tokens.filter(row => row.email !== email || row.type !== type);
    state.tokens.push({ email, type, hash: digest(token), expires });
    save();
    return token;
  }
  function lookup(rows, token, type) {
    if (typeof token !== "string") return;
    const hash = digest(token);
    return rows.find(row => row.hash === hash && row.type === type && row.expires > now());
  }
  function consume(token, type) {
    const row = lookup(state.tokens, token, type);
    if (row) state.tokens.splice(state.tokens.indexOf(row), 1);
    return row;
  }
  function limited(email, action) {
    const key = digest(action + email);
    if (state.attempts.length >= 4096) {
      state.attempts = state.attempts.filter(row => row.expires > now());
    }
    const matching = state.attempts.filter(row => row.key === key && row.expires > now()).length;
    if (!holds("attemptAllowed", { action, live: state.attempts.length, matching })) return true;
    state.attempts.push({ key, expires: now() + lifetimes.attempt });
    save();
    return false;
  }
  if (!readOnly) save();
  return { state, save, issue, lookup, consume, limited, now, readOnly };
}

// database may be a function that loads the accounts another process owns.
export const openStore = async (database, env) => (typeof database === "function" ? await database() : database) ??
  accounts(env.VIBE_DB || ".vibe.json", Date.now, true);

// Whether a request carries VIBE_API_TOKEN, the secret shared with Blasto Pulse. Only the answer reaches Blasto.
export function serviceTokenValid(authorization, env) {
  const expected = env.VIBE_API_TOKEN?.trim();
  const bearer = authorization?.match(/^Bearer (.+)$/i)?.[1];
  const hash = value => createHash("sha256").update(value).digest();
  return !!expected && !!bearer && timingSafeEqual(hash(bearer), hash(expected));
}

// Who an import belongs to. A service names the person by ID or email, and blasto/workspaces.blasto picks the match.
// Vibe identifies accounts by email or Core username, and by the Core subject after Core sign-in.
export async function importCaller(headers, database, env, send) {
  const service = serviceTokenValid(headers.get("authorization"), env);
  const found = {};
  const id = headers.get("x-blasto-user-id")?.trim();
  const email = headers.get("x-blasto-user-email")?.trim().toLowerCase();
  if (service) {
    const { users } = (await openStore(database, env)).state;
    if (id) found.id = users.find(user => user.core_sub === id) ?? users.find(user => user.email === id.toLowerCase());
    if (email) found.email = users.find(user => user.email.toLowerCase() === email);
  } else {
    found.session = await sessionUser(headers, database, env, send);
  }
  const caller = ask("importCaller", { serviceTokenValid: service, signedIn: !!found.session,
    id: !!id, email: !!email, byId: !!found.id, byEmail: !!found.email });
  return { service, account: found[caller], refusal: caller };
}

// passes holds the sessions that this process's own launcher has already confirmed for the running request.
export async function sessionUser(headers, database, env, send, passes) {
  const confirmed = passes?.email(headers);
  if (confirmed) return (await openStore(database, env)).state.users.find(user => user.email === confirmed);
  return (await sessionAccount(headers, database, env, send))?.user;
}

const sessionTokens = headers => ({ bearer: headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1],
  cookie: headers.get("cookie")?.match(/(?:^|; *)vibe=([a-f0-9]+)/)?.[1] });

/**
 * The ID of a person's Core session, with which this server may ask Core for them. It never leaves the server.
 * With headers it belongs to a request that sessionUser accepted for this user. Without them it is their newest sign-in.
 */
export async function coreSession(user, headers, database, env) {
  if (!ssoEnabled(env)) return;
  const { state, lookup, now } = await openStore(database, env);
  const { bearer, cookie } = headers ? sessionTokens(headers) : {};
  const app = tokenSession(bearer, env);
  const stored = headers ? lookup(state.sessions, bearer || cookie) :
    state.sessions.findLast(row => row.email === user.email && row.core_sid && row.expires > now());
  const use = ask("ssoPerson", { secret: !!env.CORE_SSO_CLIENT_SECRET, app: !!app, app_subject: app?.core_sub, subject: user.core_sub,
    stored: !!stored?.core_sid, stored_account: stored?.email, account: user.email });
  return { app, stored }[use]?.core_sid;
}

export async function sessionAccount(headers, database, env = process.env, send) {
  const { bearer, cookie } = sessionTokens(headers);
  if (!bearer && !cookie) return;
  const store = await openStore(database, env);
  if (ssoEnabled(env)) {
    const user = await ssoUser(store, { bearer, cookie }, env, send);
    if (!user) return;
    const session = store.lookup(store.state.sessions, bearer || cookie);
    return { session, user, confirmed_at: confirmedAt(store, bearer || cookie, env) };
  }
  const { state, lookup } = store;
  const session = lookup(state.sessions, bearer || cookie);
  if (session) return { session, user: state.users.find(user => user.email === session.email), confirmed_at: store.now() };
}
