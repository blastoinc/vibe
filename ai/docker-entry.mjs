// Docker starts here. Without Core sign-in the image stays the workspace server.
// With CORE_SSO_URL it also serves the account server, the same way the Worker does.
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { protect } from "./licensing.mjs";
import { createVibe } from "./server.mjs";
import { accounts, createVibeServer } from "./vibe-server.mjs";
import { fileDocument } from "./coding.mjs";
import { openDatabase } from "./database.mjs";
import { ssoEnabled } from "./core-sso.mjs";
import { switcherAssets, uiAssets } from "./app-switcher.mjs";

const ACCOUNT_API = ["/api/capabilities", "/api/help/", "/api/trust", "/api/auth/", "/api/setup/", "/api/email/",
  "/api/notifications/", "/api/invites", "/api/v1/waitlist"];
const ACCOUNT_PAGES = new Set(["/api/app-switcher", "/api/profile/theme", "/vibe/onboarding.mjs",
  ...Array.from([...switcherAssets.keys(), ...uiAssets.keys()], name => "/vibe/" + name),
  ...Array.from(switcherAssets.keys()).filter(name => name.startsWith("repo-icons/")).map(name => "/" + name),
  "/", "/settings.js", "/settings.css", "/vibe/setup.html", "/vibe/setup.js", "/vibe/setup.css",
  "/vibe/help.css", "/vibe/help.mjs", "/vibe/trust.css", "/vibe/trust.mjs", "/vibe/i18n.mjs", "/vibe/languages.mjs",
  "/vibe/datetime.mjs", "/vibe/auth-alert.mjs", "/vibe/locales/en.json", "/vibe/locales/es.json"]);

const isAccountPath = pathname => ACCOUNT_PAGES.has(pathname) || ACCOUNT_API.some(path => pathname === path || pathname.startsWith(path));
const hostName = () => process.env.BLASTO_LOCAL_MODE === "true" ? "127.0.0.1" : process.env.VIBE_HOST || "127.0.0.1";

function publicOrigin(req, env) {
  const configured = URL.parse(env.VIBE_URL || "");
  if (configured && /^https?:$/.test(configured.protocol)) return configured.origin;
  const host = req.headers.host || "127.0.0.1";
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  return (local ? "http://" : "https://") + host;
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}

async function proxy(req, res, port, extra = {}) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value && name !== "host" && name !== "connection") headers.set(name, Array.isArray(value) ? value.join(",") : value);
  }
  for (const [name, value] of Object.entries(extra)) {
    if (value) headers.set(name, value);
    else headers.delete(name);
  }
  const chunks = [];
  if (req.method !== "GET" && req.method !== "HEAD") for await (const chunk of req) chunks.push(chunk);
  const upstream = await fetch("http://127.0.0.1:" + port + req.url, {
    method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual",
  });
  const out = {};
  upstream.headers.forEach((value, name) => { if (name !== "set-cookie") out[name] = value; });
  res.writeHead(upstream.status, out);
  const cookies = upstream.headers.getSetCookie();
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  res.end(Buffer.from(await upstream.arrayBuffer()));
}

async function workspaceOnly() {
  const file = process.env.VIBE_STATE || "vibe-state.json";
  const database = await openDatabase();
  const server = createVibeServer(file, database ? {
    document: await database.document("workspace", existsSync(file) ? readFileSync(file, "utf8") : undefined),
    database: async () => accounts({ text: await database.read("accounts") }, Date.now, true),
    coding: { document: await database.document("coding"), details: await database.document("coding-details") },
  } : {
    coding: { document: fileDocument(file.replace(/(\.json)?$/, "-coding.json")),
      details: fileDocument(file.replace(/(\.json)?$/, "-coding-details.json")) },
  });
  protect(server).listen(Number(process.env.PORT || 3000), hostName());
}

async function withCoreSignIn() {
  const env = process.env;
  const port = Number(env.PORT || 3000);
  const file = env.VIBE_STATE || "vibe-state.json";
  const accountsFile = env.VIBE_DB || "/data/vibe-accounts.json";
  const database = await openDatabase(env);
  const stored = path => existsSync(path) ? readFileSync(path, "utf8") : undefined;
  const accountsDoc = database ? await database.document("accounts", stored(accountsFile)) : undefined;
  const canonical = env.VIBE_URL || "http://localhost:" + port;
  const { server: accountServer } = createVibe({
    env: { ...env, VIBE_URL: canonical, VIBE_DB: accountsFile },
    file: accountsFile,
    document: accountsDoc,
    publicOrigin: req => req.headers["x-blasto-public-origin"] || canonical,
  });
  const workspaceServer = createVibeServer(file, {
    env,
    document: database ? await database.document("workspace", stored(file)) : undefined,
    database: () => accounts({ text: accountsDoc ? accountsDoc.text : stored(accountsFile) }, Date.now, true),
    coding: database ? {
      document: await database.document("coding"), details: await database.document("coding-details"),
    } : {
      document: fileDocument(file.replace(/(\.json)?$/, "-coding.json")),
      details: fileDocument(file.replace(/(\.json)?$/, "-coding-details.json")),
    },
  });
  const accountPort = await listen(accountServer);
  const workspacePort = await listen(workspaceServer);
  const outer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
      const origin = publicOrigin(req, env);
      if (req.method === "GET" && url.pathname === "/api/auth/sso/login" && new URL(origin).host !== url.host) {
        res.writeHead(302, { Location: origin + url.pathname, "Cache-Control": "no-store" });
        return res.end();
      }
      const extra = { "x-blasto-public-origin": origin };
      const site = req.headers.origin && URL.parse(req.headers.origin);
      if (site?.host === url.host) extra.origin = new URL(canonical).origin;
      const workspaceInfo = url.pathname === "/api/capabilities" && url.searchParams.get("view") === "workspace";
      if (isAccountPath(url.pathname) && !workspaceInfo) return await proxy(req, res, accountPort, extra);

      const me = await fetch("http://127.0.0.1:" + accountPort + "/api/auth/me", { headers: {
        cookie: req.headers.cookie || "", authorization: req.headers.authorization || "",
        "accept-language": req.headers["accept-language"] || "",
      } });
      if (me.status === 503) {
        res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        return res.end(await me.text());
      }
      const user = me.ok ? (await me.json().catch(() => null))?.user : null;
      if (!user) {
        const wantsHtml = req.method === "GET" && (req.headers.accept || "").includes("text/html") && !url.pathname.startsWith("/api/");
        if (wantsHtml) {
          res.writeHead(302, { Location: "/", "Cache-Control": "no-store" });
          return res.end();
        }
        res.writeHead(401, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        return res.end(JSON.stringify({ ok: false, error: "Sign in required" }));
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        const fetchSite = req.headers["sec-fetch-site"];
        if (fetchSite === "cross-site" || (site && site.host !== url.host)) {
          res.writeHead(403, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ ok: false, error: "Cross-site write denied" }));
        }
      }
      extra["x-blasto-user-id"] = user.email;
      extra["x-blasto-workspace-id"] = "default";
      extra["x-blasto-public-origin"] = "";
      await proxy(req, res, workspacePort, extra);
    } catch {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Server error" }));
    }
  });
  protect(outer).listen(port, hostName());
}

if (process.argv[1]?.endsWith("docker-entry.mjs") && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (ssoEnabled(process.env)) await withCoreSignIn();
  else await workspaceOnly();
}
