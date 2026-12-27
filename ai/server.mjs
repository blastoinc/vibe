import { serveSwitcher, switcherAssets, uiAssets } from "./app-switcher.mjs";
import { allowInline, sendAsset, versionedPage } from "./assets.mjs";
import { protect } from "./licensing.mjs";

import { coreRequest, coreUrl, discoveryWithTrust, serveTrust, TrustError, trustFailure } from "./trust.mjs";
import { signupCapabilities, signupService, handleWaitlist, waitlistPath, inviteCode, address, input, check } from "./signup.mjs";
import { guardTurnstile, turnstileConfig, turnstileCsp } from "./turnstile.mjs";
import { helpAssets, helpCapabilities, helpScope, serveHelp } from "./help.mjs";
import { acknowledgeSignedIn, acknowledgeStartup, personalCoreToken } from "./walkthrough.mjs";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { accounts, digest, lifetimes, passwordHash, preferences, secret } from "./accounts.mjs";
import { catalog, allows, ask, holds, plain, verdict } from "../blasto/facts.mjs";
import { cookieNamed, handleBackchannelLogout, handleCallback, localCookie, logoutUrl, markerCookies, passwordLogin, readOnly,
  returnPath, revokeAndLogout, savedReturnPath, sessionCookie, ssoDiscovery, ssoEnabled, ssoError, ssoFailure, ssoPath,
  ssoSetupError, ssoUser, startLogin, stateCookie, tokenSession } from "./core-sso.mjs";
import { databaseSetup, openDatabase } from "./database.mjs";
import { createMailer } from "./email.mjs";
import { accounts as workspaceAccounts, createVibeServer, keepSending } from "./vibe-server.mjs";
import { fileDocument } from "./coding.mjs";

import { reviewSamples } from "./vibe.mjs";
import { normalizeLanguage, resolveLanguage } from "../website/public/vibe/languages.mjs";
import { t } from "../website/public/vibe/i18n.mjs";

const root = new URL("../website/public/vibe/", import.meta.url);
const assets = new Map([
  ...uiAssets,
  ...switcherAssets,
  ["index.html", "text/html"], ["coding.html", "text/html"],
  ...["review", "languages", "datetime", "i18n"].map(name => [name + ".mjs", "text/javascript"]),
  ["locales/en.json", "application/json"], ["locales/es.json", "application/json"],
]);

export function handleRequest(req, res) {
  const url = URL.parse(req.url, "http://localhost");
  if (!url) {
    res.writeHead(400);
    return res.end();
  }
  const { pathname, searchParams } = url;
  const locale = resolveLanguage({
    preferred_language: searchParams.get("preferred_language"),
    locale: searchParams.get("locale"),
    acceptLanguage: req.headers["accept-language"],
  });
  res.setHeader("Vary", "Accept-Language");
  res.setHeader("Content-Language", locale);
  try {
    if (pathname === "/vibe/api") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify(reviewSamples({ locale })));
    }
    if (pathname === "/" || pathname === "/vibe") {
      res.writeHead(302, { Location: "/vibe/" + (searchParams.size ? "?" + searchParams : "") });
      return res.end();
    }
    const file = pathname.startsWith("/repo-icons/") ? pathname.slice(1)
      : pathname === "/vibe/" ? "index.html" : pathname.replace(/^\/vibe\//, "");
    if (!assets.has(file)) {
      res.writeHead(404);
      return res.end();
    }
    const page = file === "index.html" ? "coding.html" : file;
    const body = readFileSync(new URL(page, root));
    res.setHeader("Content-Type", assets.get(file) + "; charset=utf-8");
    return res.end(page === "coding.html" ? body.toString().replace('lang="en"', `lang="${locale}"`) : body);
  } catch {
    res.writeHead(500, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ locale, error: t("failure", locale) }));
  }
}

// Keep the setup server's public URLs separate from the workspace and license pages.
const setupAssets = new Map([
  ...Array.from([...helpAssets.keys(), ...switcherAssets.keys()], name => ["/vibe/" + name, "/" + name]),
  ...Array.from(switcherAssets.keys()).filter(name => name.startsWith("repo-icons/")).map(name => ["/" + name, "/" + name]),
  ["/", "/setup.html"],
  ["/vibe/setup.html", "/setup.html"],
  ["/vibe/setup.js", "/setup.js"],
  ["/vibe/setup.css", "/setup.css"],
  ["/vibe/onboarding.mjs", "/onboarding.mjs"],
  ["/settings.js", "/setup.js"],
  ["/settings.css", "/setup.css"],
]);
const modules = [...setupAssets.keys()].filter(path => /^\/vibe\/.*\.(mjs|json)$/.test(path));
const readAsset = file => readFile(new URL("../website/public/vibe" + file, import.meta.url));
const discovery = { api_version: 1, ...helpCapabilities, ...signupCapabilities, system_context: true, context_global: true, memory_import: true,
  capabilities: [...Object.keys(helpCapabilities), "system_context", "context_global", "memory_import", "setup_walkthrough", "database_setup_choice", "email_preferences",
  "email_verification", "password_reset", "invites", "email_notifications", "mobile_sessions", ...Object.keys(signupCapabilities)] };

export { candidates, switcherAssets } from "./app-switcher.mjs";

export function createVibe({ switcherApps, env = process.env, sendCore = fetch, sendAdmin = fetch, sendTurnstile = fetch, file = env.VIBE_DB, document, now = Date.now,
  publicOrigin, accountCsp, mail = createMailer(env, fetch, item => {
    if (env.VIBE_DEV_OUTBOX === "1") console.log(item.text);
  }) } = {}) {
  const origin = new URL(env.VIBE_URL || "http://localhost:8787").origin;
  // The Worker supplies the address for email links per request. Origin checks always use origin.
  const emailOrigin = req => publicOrigin?.(req) ?? origin;
  const { redeem, waitlist } = signupService(env, sendAdmin);
  const pending = new Set();
  const database = accounts(document ?? file, now);
  const options = { database, env, send: sendCore, switcherApps };
  const { state, save, issue, lookup, consume, limited } = database;
  const find = email => state.users.find(user => user.email === email);
  const sso = ssoEnabled(env);
  const admin = user => holds("accountAdmin", { role: user?.role, sso });
  const publicUser = user => ({ email: user.email, role: user.role, verified: user.verified,
    ...(sso && { app_role: user.app_role, permissions: user.permissions, read_only: readOnly(user, env) }) });
  const config = digest([mail.mode, env.EMAIL_FROM, env.EMAIL_REPLY_TO, env.CLOUDFLARE_ACCOUNT_ID].join("|"));
  function status() {
    return { mode: mail.mode, configured: mail.mode !== "outbox",
      tested: mail.mode !== "outbox" && state.test === config };
  }
  function heartbeatToken(service) {
    if (service === "core") return env.CORE_API_TOKEN || env.VIBE_CORE_TOKEN;
    return env["VIBE_" + service.toUpperCase() + "_TOKEN"];
  }
  function walkthrough(user) {
    const { worker, core, bots } = state;
    const linked = service => !!heartbeatToken(service);
    return { ...discovery, rule_example: catalog("ruleExample"), dismissed: !!user.dismissed,
      database: { provider: document?.provider ?? "local", ...databaseSetup }, steps: verdict("setupSteps", {
        now: now(), owner: state.users.some(admin), storage: !!(document ?? file), email: status(),
        tokens: { worker: linked("worker"), core: linked("core"), bots: linked("bots") }, seen: { worker, core, bots },
        paired: state.sessions.some(s => s.mobile && s.email === user.email && s.expires > now()),
      }) };
  }
  async function send(email, type, options) {
    // A link must never reach an inbox before its token is stored.
    if (document) await document.flush();
    try {
      await mail.send(email, type, options);
    } catch {
      check(false, 502, "Email delivery failed");
    }
  }
  function background(promise) {
    promise.catch(() => console.warn("Blasto Vibe email delivery failed"));
  }
  async function link(email, type, base) {
    const token = issue(email, type);
    return send(email, type, { url: base + "/#" + type + "=" + token });
  }
  async function notify(email, event, detail, base) {
    const subject = ask("notificationSubject", { event, detail });
    check(subject);
    const target = find(email);
    check(target, 404);
    if (target.verified && target.preferences[event]) {
      await send(email, "notification", { message: [subject, detail].filter(Boolean).join("\n"), url: base });
    }
  }
  // Browser redirects and the signed notice from Core. Returns nothing once it has answered.
  async function ssoRoute(req, res, pathname) {
    const base = emailOrigin(req);
    let target;
    switch (plain("ssoRoute", req.method + " " + pathname.slice(ssoPath.length))) {
      case "login":
        target = await startLogin(req, env, base, new URL(req.url, base).searchParams.get("prompt") === "none");
        break;
      case "callback":
        // The state works once, also when sign-in fails.
        res.setHeader("Set-Cookie", stateCookie(base));
        target = await handleCallback(req, database, env, base, sendCore);
        break;
      case "logout": return handleBackchannelLogout(req, database, env, sendCore);
      default: check(false, 404);
    }
    if (document) await document.flush();
    res.writeHead(302, { Location: target.location, "Set-Cookie": target.cookies });
    res.end();
  }
  async function route(req, res) {
    const { action, managed } = JSON.parse(plain("accountRoute", req.method + " " + req.url.split("?")[0]));
    const body = await input(req);
    const bearer = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const cookie = req.headers.cookie?.match(/(?:^|; *)vibe=([a-f0-9]+)/)?.[1];
    const session = lookup(state.sessions, bearer || cookie);
    const signedIn = async () => sso ? ssoUser(database, { bearer, cookie }, env, sendCore) : session && find(session.email);
    const ok = { ok: true };
    const base = emailOrigin(req);
    if (action === "health") return ok;
    if (action === "capabilities") return discoveryWithTrust({ ...discovery, ...ssoDiscovery(env) }, options);
    if (action === "me") {
      const user = await signedIn();
      if (user) void acknowledgeSignedIn({ env, send: sendCore }, user.email);
      const next = returnPath(req);
      return { ...discovery, ...ssoDiscovery(env), help_scope: user ? helpScope(user) : null,
        ownerNeeded: !sso && !state.users.length,
        turnstile_site_key: turnstileConfig(env).siteKey || null,
        ...(sso && { sso_logout_url: logoutUrl(env, base) }),
        ...(next && { return_path: next }),
        user: user ? publicUser(user) : null };
    }
    // Core creates accounts and changes passwords while it handles sign-in.
    if (sso && managed) throw ssoError("MANAGED_BY_CORE");
    if (action === "heartbeat") {
      check(allows("heartbeatService", body.service));
      check(bearer && bearer === heartbeatToken(body.service), 403);
      state[body.service] = now();
      save();
      return ok;
    }
    if (action === "forgot") {
      await guardTurnstile(req, body, env, "forgot-password", { send: sendTurnstile });
      const email = typeof body.email === "string" ? body.email.toLowerCase() : "";
      if (!limited(email, "reset")) {
        setImmediate(() => {
          if (find(email)) background(link(email, "password_reset", base));
        });
      }
      return ok;
    }
    if (action === "confirm") {
      const row = consume(body.token, "email_verification");
      check(row);
      find(row.email).verified = true;
      save();
      return ok;
    }
    if (action === "reset") {
      await guardTurnstile(req, body, env, "reset-password", { send: sendTurnstile });
      check(lookup(state.tokens, body.token, "password_reset"));
      const credentials = await newPassword(body.password);
      const row = consume(body.token, "password_reset");
      check(row);
      Object.assign(find(row.email), credentials);
      state.sessions = state.sessions.filter(s => s.email !== row.email);
      save();
      background(send(row.email, "security_alert"));
      return ok;
    }
    if (sso && action === "login") {
      check(!limited(String(body.email ?? body.username).toLowerCase(), "login"), 429, "Try again in 15 minutes");
      const { user, token } = await passwordLogin(body, database, env, sendCore);
      const language = normalizeLanguage(body.preferred_language) ?? normalizeLanguage(body.locale);
      if (language && language !== user.preferred_language) {
        user.preferred_language = language;
        save();
      }
      res.setHeader("Set-Cookie", [sessionCookie(base, token), ...markerCookies(base, { step: "signed_in" })]);
      return { ...ok, user: publicUser(user), token };
    }
    // Works without asking Core, so that people can always sign out.
    if (sso && action === "logout") {
      // The next visit must not sign the same Core session back in.
      res.setHeader("Set-Cookie", [sessionCookie(base), ...markerCookies(base, { step: "signed_out" })]);
      return revokeAndLogout(database, session ?? tokenSession(bearer, env), env, base, sendCore);
    }
    if (action === "signup" || action === "login") {
      const email = address(body.email);
      const signup = action === "signup";
      // Native apps keep password login with mobile: true. Browser forms send a Turnstile token.
      if (signup || body.mobile !== true) {
        await guardTurnstile(req, body, env, signup ? "signup" : "login", { send: sendTurnstile });
      }
      let account = find(email);
      if (signup) {
        const code = inviteCode(body);
        const owner = !state.users.length;
        const admit = (stage, findInvite) => {
          const exists = !!find(email);
          const refusal = Number(ask("signupRefusal", { stage, owner, exists, empty: !state.users.length, pending: pending.has(key),
            key: owner && !!env.VIBE_OWNER_KEY && body.token === env.VIBE_OWNER_KEY,
            invited: !owner && !(exists && stage === "store") && findInvite(body.token, "invite")?.email === email }));
          check(!refusal, refusal);
        };
        const invited = (token, type) => lookup(state.tokens, token, type);
        const key = owner ? "owner" : email;
        admit("admit", invited);
        const credentials = await newPassword(body.password);
        admit("claim", invited);
        pending.add(key);
        try { await redeem(code, email, body.username); }
        finally { pending.delete(key); }
        admit("store", consume);
        account = { email, ...credentials, role: owner ? "owner" : "member",
          preferences: { ...preferences }, verified: !owner };
        state.users.push(account);
      } else {
        check(!limited(email, "login"), 429, "Try again in 15 minutes");
        check(typeof body.password === "string");
        const hash = await passwordHash(body.password, account?.salt || secret());
        check(account && timingSafeEqual(Buffer.from(hash), Buffer.from(account.hash)), 401, "Invalid login");
      }
      const language = normalizeLanguage(body.preferred_language) ?? normalizeLanguage(body.locale);
      if (language) account.preferred_language = language;
      const token = secret();
      const mobile = body.mobile === true;
      state.sessions.push({ hash: digest(token), email, mobile, expires: now() + lifetimes.session });
      save();
      if (signup) {
        background(send(email, "welcome_signup", { url: base }));
        if (!account.verified) background(link(email, "email_verification", base));
      }
      void acknowledgeSignedIn({ env, send: sendCore }, email);
      if (mobile) return { ...ok, token };
      res.setHeader("Set-Cookie", localCookie(origin, token));
      return ok;
    }
    if (action === "notify" && bearer && bearer === env.VIBE_WORKER_TOKEN) {
      await notify(address(body.email), body.event, body.message ?? "", base);
      return ok;
    }
    const user = await signedIn();
    check(user, 401, "Sign in first");
    switch (action) {
      case "theme":
      case "saveTheme": {
        const write = action === "saveTheme";
        const refusal = Number(ask("themeRefusal", { verified: !!user.verified, write, site: req.headers["sec-fetch-site"],
          theme: body.theme_preference }));
        check(!refusal, refusal);
        // Only Core's verified SSO subject can select a delegated profile.
        const personal = personalCoreToken(env, user.email);
        const userId = !personal && sso && user.core_sub;
        const token = personal || (userId && (env.CORE_API_TOKEN || env.VIBE_CORE_TOKEN));
        const base = coreUrl(env) || (sso && env.CORE_SSO_URL.trim());
        check(base && token, 503);
        const send = !coreUrl(env) && env.CORE?.fetch
          ? (url, init) => env.CORE.fetch(new Request(url, init)) : sendCore;
        const response = await coreRequest({ env: { CORE_URL: base }, send }, "/api/profile/theme", {
          token, userId, method: req.method, body: write ? { theme_preference: body.theme_preference } : undefined,
        });
        const data = await response.json().catch(() => null);
        check(response.ok && allows("themeName", data?.theme_preference), 502);
        return { theme_preference: data.theme_preference };
      }
      case "logout":
        state.sessions = state.sessions.filter(row => row !== session);
        save();
        return ok;
      case "verify":
        check(!limited(user.email, "verify"), 429, "Try again in 15 minutes");
        await link(user.email, "email_verification", base);
        return ok;
      case "progress":
        check(typeof body.dismissed === "boolean");
        user.dismissed = body.dismissed;
        save();
        return walkthrough(user);
      case "walkthrough": return walkthrough(user);
      case "savePreferences":
        Object.assign(user.preferences, verdict("preferenceChanges",
          Object.fromEntries(Object.keys(preferences).map(key => [key, body[key]]))));
        save();
        // Fall through to return the effective preferences.
      case "preferences":
        return { ...user.preferences, security_alert: true, password_reset: true };
    }
    check(admin(user), 403, "Owner access required");
    switch (action) {
      case "emailStatus": return status();
      case "emailTest":
        state.test = null;
        save();
        await send(user.email, "notification", { message: "Cloudflare Email Sending test" });
        state.test = config;
        save();
        return status();
      case "invite": {
        if (sso) throw ssoError("MANAGED_BY_CORE");
        const email = address(body.email);
        check(!find(email));
        await link(email, "invite", base);
        return ok;
      }
      case "notify":
        await notify(address(body.email), body.event, body.message ?? "", base);
        return ok;
      default: check(false, 404);
    }
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", accountCsp ?? turnstileCsp(env));
    if (waitlistPath(req.url)) return handleWaitlist(req, res, waitlist, { env, send: sendTurnstile });
    try {
      const url = new URL(req.url, origin);
      const file = setupAssets.get(url.pathname);
      if (req.method === "GET" && file) {
        if (url.pathname === "/" || url.pathname === "/vibe/setup.html") {
          if (document) await document.ready();
          const header = req.headers?.cookie;
          const token = header?.match(/(?:^|; *)vibe=([a-f0-9]+)/)?.[1];
          const session = lookup(state.sessions, token);
          let user = null, unavailable = false;
          try {
            user = sso ? await ssoUser(database, { cookie: token }, env, sendCore) : session && find(session.email);
          } catch (error) {
            if (!(error.ssoError && error.code === "CORE_UNAVAILABLE")) throw error;
            unavailable = true;
          }
          const visit = ask("ssoVisit", { sso, signed_in: !!user, unavailable,
            error: url.searchParams.has("sso_error"), skip: !!cookieNamed(header, "blasto_sso_skip"),
            attempted: !!cookieNamed(header, "blasto_sso_auto") });
          if (visit === "silent") {
            try {
              const target = await startLogin(req, env, emailOrigin(req), true);
              res.writeHead(302, { Location: target.location, "Set-Cookie": target.cookies, "Cache-Control": "no-store" });
              return res.end();
            } catch { /* Core is unreachable, so the sign-in card stays available. */ }
          }
        }
        res.setHeader("Content-Type", file.endsWith(".svg") ? "image/svg+xml" : file.endsWith(".json") ? "application/json" : file.endsWith("js") ? "text/javascript" :
          file.endsWith("css") ? "text/css" : file.endsWith(".woff2") ? "font/woff2" : "text/html; charset=utf-8");
        const body = await readAsset(file);
        if (!file.endsWith(".html")) return sendAsset(req, res, url, body);
        const bodies = new Map(await Promise.all(Array.from(setupAssets, async ([path, file]) => [path, await readAsset(file)])));
        const { page, inline } = versionedPage(body.toString(), modules, path => bodies.get(path));
        res.setHeader("Content-Security-Policy", allowInline(accountCsp ?? turnstileCsp(env), inline));
        return res.end(page);
      }
      res.setHeader("Content-Type", "application/json");
      if (req.headers.origin && req.method !== "GET") check(req.headers.origin === origin, 403);
      if (document) await document.ready();
      if (url.pathname.startsWith("/api/trust/")) return await serveTrust(req, res, url, options);
      if (req.method === "GET" && url.pathname === "/api/app-switcher") return await serveSwitcher(req, res, options);
      if (url.pathname.startsWith("/api/help/")) return await serveHelp(req, res, url, options);
      const result = sso && url.pathname.startsWith(ssoPath) ? await ssoRoute(req, res, url.pathname) : await route(req, res);
      if (res.headersSent) return;
      if (document) await document.flush();
      res.end(JSON.stringify(result));
    } catch (error) {
      res.statusCode = error.status || 500;
      if (error instanceof TrustError) {
        const failure = trustFailure(error, req.headers);
        res.statusCode = failure.status;
        return res.end(await failure.text());
      }
      if (error.code === "DATABASE_UNAVAILABLE") {
        const locale = resolveLanguage({ acceptLanguage: req.headers["accept-language"] });
        return res.end(JSON.stringify({ error: t("database.unavailable", locale), code: error.code }));
      }
      if (error.ssoError) {
        const failure = ssoFailure(error, req.headers);
        if (!req.url.startsWith(ssoPath) || req.method !== "GET" || !req.headers.accept?.includes("text/html")) {
          return res.end(JSON.stringify(failure));
        }
        res.writeHead(302, { Location: ssoSetupError(error.code, returnPath(req) || savedReturnPath(req)), "Cache-Control": "no-store" });
        return res.end();
      }
      if (error.signupError) {
        if (error.retryAfter) res.setHeader("Retry-After", error.retryAfter);
        const locale = resolveLanguage({ acceptLanguage: req.headers["accept-language"] });
        const code = error.signupError;
        return res.end(JSON.stringify({ ok: false, api_version: "1", error: code, locale,
          message: t("signup." + code, locale) }));
      }
      res.end(JSON.stringify({ error: error.status ? error.message : "Server error",
        ...(error.turnstileError ? { code: error.turnstileError } : {}) }));
    }
  });
  void acknowledgeStartup({ env, send: sendCore });
  return { server, mail, hasOwner: () => state.users.some(admin) };
}

async function newPassword(password) {
  check(holds("passwordAllowed", { text: typeof password === "string", length: password?.length }), 400, "Use at least 12 characters");
  const salt = secret();
  return { salt, hash: await passwordHash(password, salt) };
}

if (/(^|\/)server\.mjs$/.test(process.argv[1] || "") && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--viewer")) {
    const file = process.env.VIBE_STATE || "vibe-state.json";
    const database = await openDatabase();
    const server = createVibeServer(file, database ? {
      contextDocument: database.document,
      document: await database.document("workspace", existsSync(file) ? readFileSync(file, "utf8") : undefined),
      database: async () => workspaceAccounts({ text: await database.read("accounts") }, Date.now, true),
      coding: { document: await database.document("coding"), details: await database.document("coding-details") },
    } : {
      coding: { document: fileDocument(file.replace(/(\.json)?$/, "-coding.json")),
        details: fileDocument(file.replace(/(\.json)?$/, "-coding-details.json")) },
    });
    protect(keepSending(server)).listen(Number(process.env.PORT || 3000), "127.0.0.1");
  } else {
    const env = { VIBE_OWNER_KEY: secret(), ...process.env };
    const file = env.VIBE_DB || ".vibe.json";
    const database = await openDatabase(env);
    const document = await database?.document("accounts", existsSync(file) ? readFileSync(file, "utf8") : undefined);
    const { server, hasOwner } = createVibe({ env, file, document });
    protect(server).listen(Number(env.PORT || 8787), "127.0.0.1", () => {
      console.log("Blasto Vibe", env.VIBE_URL || "http://localhost:8787");
      if (!process.env.VIBE_OWNER_KEY && !hasOwner() && !ssoEnabled(env)) console.log("Initial owner key:", env.VIBE_OWNER_KEY);
    });
  }
}
