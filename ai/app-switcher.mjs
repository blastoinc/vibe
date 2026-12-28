import { createHash } from "node:crypto";
import { sessionAccount } from "./accounts.mjs";
import { catalog, holds, plain, verdict } from "../blasto/facts.mjs";

// blasto/switcher.blasto owns the apps, their addresses and who may open them.
const apps = catalog("switcherCatalog");

// Shared browser dependencies served by every Vibe launcher.
export const uiAssets = new Map([
  ["theme-head.js", "text/javascript"], ["blasto-ui.js", "text/javascript"], ["blasto-ui.css", "text/css"],
  ["ui.mjs", "text/javascript"], ["ui.css", "text/css"],
  ...["outfit", "geist", "geist-mono"].map(name => ["fonts/" + name + ".woff2", "font/woff2"]),
]);

export const switcherAssets = new Map([
  ["app-switcher.mjs", "text/javascript"], ["app-switcher.css", "text/css"], ["shared-fetch.mjs", "text/javascript"],
  ...apps.map(({ id }) => ["repo-icons/" + id + ".svg", "image/svg+xml"]),
]);

export function origin(value, local) {
  const url = typeof value === "string" && URL.parse(value);
  if (url && holds("switcherOrigin", { value, protocol: url.protocol, hostname: url.hostname, port: url.port,
    local: local === "true" })) return url.origin;
}

export const siblingDomain = host => plain("siblingDomain", String(host || "").slice(0, 1024)) || undefined;

export function siblingOrigin(id, host) {
  const domain = siblingDomain(host);
  const entry = apps.find(app => app.id === id);
  return domain && entry ? origin("https://" + entry.host + "." + domain) : undefined;
}

// Transfer only public candidates from the license gate to the account handler.
export function candidates(license, env, host) {
  const urls = license?.instance_urls ?? license?.entitlements?.instance_urls;
  const licensed = verdict("licensedApps", { valid: license?.valid === true, status: license?.status, urls, host,
    code: license?.code, products: license?.entitlements?.products });
  const defaults = { vibe: env.VIBE_URL, core: env.CORE_SSO_URL };
  return apps.flatMap(({ id, name, uri_scheme }) => {
    if (!licensed.includes(id)) return [];
    const key = id.replace("-", "_").toUpperCase() + "_PUBLIC_URL";
    const web_url = origin(urls?.[id] ?? (env[key] || defaults[id]), env.BLASTO_LOCAL_MODE) || siblingOrigin(id, host);
    return web_url ? [{ id, name, icon_key: id, web_url, uri_scheme, sso_handoff: true }] : [];
  });
}

export function payload(offered, user, session) {
  // An app that holds a Core access token has no local session.
  const entitled = verdict("entitledApps", { operator: session?.core_sso?.operator, user: user.product_scopes,
    session: session?.product_scopes, core: session?.core_sso?.product_scopes });
  const entitled_apps = offered.filter(({ id }) => entitled.includes(id));
  const current_app = "vibe";
  const revision = createHash("sha256").update(JSON.stringify({ current_app, entitled_apps })).digest().readUIntBE(0, 6);
  return { api_version: "1", switcher: { current_app, revision, entitled_apps } };
}

export async function serveSwitcher(req, res, { database, env = process.env, switcherApps, send } = {}) {
  const account = await sessionAccount(new Headers(req.headers), database, env, send);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  if (!account?.user?.verified) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ error: "UNAUTHORIZED" }));
  }
  const offered = switcherApps ? switcherApps(req) : candidates(req.license, env, req.headers?.host);
  res.end(JSON.stringify(payload(offered, account.user, account.session)));
}
