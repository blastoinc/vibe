import { createHash } from "node:crypto";
import { sessionAccount } from "./accounts.mjs";

const catalog = [
  ["command-center", "Command Center", "blasto-command-center://", "command"],
  ["core", "Blasto Core", null, "core"],
  ["vibe", "Blasto Vibe", "blasto-vibe://", "vibe"],
  ["pulse", "Blasto Pulse", "blasto-pulse://", "pulse"],
  ["bots", "Blasto Bots", "blasto-bots://", "bots"],
  ["admin", "Blasto Admin", null, "admin"],
];

// Shared browser dependencies served by every Vibe launcher.
export const uiAssets = new Map([
  ["theme-head.js", "text/javascript"], ["blasto-ui.js", "text/javascript"], ["blasto-ui.css", "text/css"],
  ["ui.mjs", "text/javascript"], ["ui.css", "text/css"],
]);

export const switcherAssets = new Map([
  ["app-switcher.mjs", "text/javascript"], ["app-switcher.css", "text/css"],
  ...catalog.map(([id]) => ["repo-icons/" + id + ".svg", "image/svg+xml"]),
]);

export function origin(value, local) {
  if (typeof value !== "string" ||
      !/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d+)?\/?$/i.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.port === "0") return;
  if (url.protocol === "http:" && !(local === "true" &&
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(value))) return;
  const host = url.hostname;
  if (host === "[::]" || host === "undefined" || host === "null") return;
  if (!host.startsWith("[") && (host.length > 253 ||
      host.split(".").some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)))) return;
  if (/(^|\.)(example(\.(com|net|org))?|invalid|localhost\.localdomain|0\.0\.0\.0)$|placeholder|change-?me|your[-.]?(domain|host)|customer-domain/i.test(host)) return;
  return url.origin;
}

export function siblingDomain(host) {
  const hostname = String(host || "").split(":")[0].toLowerCase();
  if (hostname === "dev.blasto.dev" || hostname.endsWith(".dev.blasto.dev")) return "dev.blasto.dev";
  if (hostname === "blasto.dev" || hostname.endsWith(".blasto.dev")) return "blasto.dev";
}

export function siblingOrigin(id, host) {
  const domain = siblingDomain(host);
  const entry = catalog.find(([app]) => app === id);
  return domain && entry ? origin("https://" + entry[3] + "." + domain) : undefined;
}

// Transfer only public candidates from the license gate to the account handler.
export function candidates(license, env, host) {
  if (!license?.valid || license.mode === "offline" || !["active", "grace"].includes(license.status) ||
      license.code === "LICENSE_SUSPENDED") return [];
  const products = license.entitlements?.products;
  if (!Array.isArray(products) || !(products.includes("vibe") || products.includes("*"))) return [];
  const urls = license.instance_urls ?? license.entitlements?.instance_urls;
  const defaults = { vibe: env.VIBE_URL, core: env.CORE_SSO_URL };
  return catalog.flatMap(([id, name, uri_scheme]) => {
    if (id !== "admin" && !products.includes("*") && !products.includes(id)) return [];
    const key = id.replace("-", "_").toUpperCase() + "_PUBLIC_URL";
    const web_url = origin(urls?.[id] ?? (env[key] || defaults[id]), env.BLASTO_LOCAL_MODE) || siblingOrigin(id, host);
    return web_url ? [{ id, name, icon_key: id, web_url, uri_scheme, sso_handoff: true }] : [];
  });
}

export function payload(apps, user, session) {
  const entitled_apps = apps.filter(({ id }) => {
    if (id === "admin") return session.core_sso?.operator === true;
    return [user.product_scopes, session.product_scopes, session.core_sso?.product_scopes]
      .every(scope => scope === undefined || (Array.isArray(scope) && scope.includes(id)));
  });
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
  const apps = switcherApps ? switcherApps(req) : candidates(req.license, env, req.headers?.host);
  res.end(JSON.stringify(payload(apps, account.user, account.session)));
}
