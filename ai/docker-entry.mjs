// Docker starts here. Without Core sign-in the image stays the workspace server.
// With CORE_SSO_URL it also serves the account server, the same way the Worker does.
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { protect } from "./licensing.mjs";
import { createVibe } from "./server.mjs";
import { accounts, createVibeServer, keepSending, publicOrigin, serviceTokenValid } from "./vibe-server.mjs";
import { fileDocument } from "./coding.mjs";
import { openDatabase } from "./database.mjs";
import { ssoEnabled } from "./core-sso.mjs";
import { switcherAssets } from "./app-switcher.mjs";
import { passHeader, sessionPasses } from "./session-pass.mjs";
import { catalog } from "../blasto/facts.mjs";
import { decide } from "../blasto/policy.mjs";

const SWITCHER_PAGES = new Set([...Array.from(switcherAssets.keys(), name => "/vibe/" + name),
  ...Array.from(switcherAssets.keys()).filter(name => name.startsWith("repo-icons/")).map(name => "/" + name)]);
const hostName = () => process.env.BLASTO_LOCAL_MODE === "true" ? "127.0.0.1" : process.env.VIBE_HOST || "127.0.0.1";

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
  // A visitor who leaves also ends a live stream behind this proxy.
  const left = new AbortController();
  res.on("close", () => left.abort());
  const upstream = await fetch("http://127.0.0.1:" + port + req.url, {
    method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual", signal: left.signal,
  });
  const out = {};
  upstream.headers.forEach((value, name) => { if (name !== "set-cookie") out[name] = value; });
  const cookies = upstream.headers.getSetCookie();
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  res.writeHead(upstream.status, out);
  if (!out["content-type"]?.startsWith("text/event-stream")) return res.end(Buffer.from(await upstream.arrayBuffer()));
  res.flushHeaders();
  try { for await (const part of upstream.body) res.write(part); }
  catch (error) { if (!left.signal.aborted) throw error; }
  res.end();
}

async function workspaceOnly() {
  const file = process.env.VIBE_STATE || "vibe-state.json";
  const database = await openDatabase();
  const server = createVibeServer(file, database ? {
    contextDocument: database.document,
    document: await database.document("workspace", existsSync(file) ? readFileSync(file, "utf8") : undefined),
    database: async () => accounts({ text: await database.read("accounts") }, Date.now, true),
    coding: { document: await database.document("coding"), details: await database.document("coding-details") },
  } : {
    coding: { document: fileDocument(file.replace(/(\.json)?$/, "-coding.json")),
      details: fileDocument(file.replace(/(\.json)?$/, "-coding-details.json")) },
  });
  protect(keepSending(server)).listen(Number(process.env.PORT || 3000), hostName());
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
  const passes = sessionPasses();
  const workspaceServer = createVibeServer(file, {
    env,
    contextDocument: database?.document,
    passes,
    publicOrigin: req => req.headers["x-blasto-public-origin"],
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
  const workspacePort = await listen(keepSending(workspaceServer, env));
  const outer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
      const origin = publicOrigin(req, env);
      const route = decide("route", { path: url.pathname, method: req.method, sso: true, asset: SWITCHER_PAGES.has(url.pathname),
        view: url.searchParams.get("view") ?? "", moved: new URL(origin).host !== url.host,
        serviceTokenValid: serviceTokenValid(req.headers.authorization, env) });
      if (route === "canonical") {
        res.writeHead(302, { Location: origin + url.pathname + url.search, "Cache-Control": "no-store" });
        return res.end();
      }
      const extra = { "x-blasto-public-origin": origin };
      const site = req.headers.origin && URL.parse(req.headers.origin);
      if (decide("accountOrigin", { origin: site?.host ?? "", host: url.host }) === "canonical") extra.origin = new URL(canonical).origin;
      if (route === "account") return await proxy(req, res, accountPort, extra);
      const identity = catalog("identity");
      // The workspace server checks the token again and finds the account that the service names.
      if (route === "service") {
        return await proxy(req, res, workspacePort, { ...extra, [identity.workspace]: identity.id });
      }

      const me = await fetch("http://127.0.0.1:" + accountPort + "/api/auth/me", { headers: {
        cookie: req.headers.cookie || "", authorization: req.headers.authorization || "",
        "accept-language": req.headers["accept-language"] || "",
      } });
      const session = decide("session", { sso: true, status: me.status });
      if (session === "unavailable") {
        res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        return res.end(await me.text());
      }
      const user = session === "read" ? (await me.json().catch(() => null))?.user : null;
      const action = decide("workspace", { signedIn: !!user, method: req.method, path: url.pathname, query: url.search, sso: true,
        accept: req.headers.accept ?? "", site: req.headers["sec-fetch-site"] ?? "", host: url.host,
        origin: site ? site.host || "invalid origin" : "" });
      if (action.startsWith("/")) {
        res.writeHead(302, { Location: action, "Cache-Control": "no-store" });
        return res.end();
      }
      if (action === "unauthorized") {
        res.writeHead(401, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        return res.end(JSON.stringify({ ok: false, error: "Sign in required" }));
      }
      if (action === "forbidden") {
        res.writeHead(403, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: false, error: "Cross-site write denied" }));
      }
      // A peer has no session identity. The workspace authenticates its
      // Bearer against the company document before opening personal memory.
      extra[identity.user] = user?.email;
      extra[identity.workspace] = identity.id;
      // The session was confirmed above, so the workspace server does not ask again for this request.
      const pass = user && passes.issue(user.email);
      try { await proxy(req, res, workspacePort, { ...extra, [passHeader]: pass?.key }); } finally { pass?.end(); }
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
