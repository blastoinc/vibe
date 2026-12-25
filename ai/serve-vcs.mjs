import { serveSwitcher, switcherAssets } from "./app-switcher.mjs";
import { protect } from "./licensing.mjs";

import { discoveryWithTrust, serveTrust } from "./trust.mjs";
import { helpAssets } from "./help.mjs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createVcs, handleVcsRequest } from "./vcs.mjs";

const vcs = createVcs();
const host = "127.0.0.1:8787";
const base = "http://" + host;

protect(createServer(async (req, res) => {
  try {
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== base) ||
        (req.method === "POST" && req.headers["content-type"] !== "application/json"))
      return res.writeHead(403).end();
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
    res.setHeader("Cache-Control", "no-store");
    const url = new URL(req.url, base);
    const path = url.pathname;
    if (req.method === "GET" && path === "/api/app-switcher") return await serveSwitcher(req, res);
    const name = path.slice("/vibe/".length);
    const type = helpAssets.get(name) || switcherAssets.get(name)
      || ({ "repo-picker.mjs": "text/javascript", "repo-picker.css": "text/css" })[name];
    if (path.startsWith("/vibe/") && type) {
      res.setHeader("Content-Type", type);
      return res.end(await readFile(new URL("../website/public/vibe/" + name, import.meta.url)));
    }
    if (path === "/api/capabilities") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify(await discoveryWithTrust({ api_version: "2026-12-22", capabilities: {} })));
    }
    if (path.startsWith("/api/trust/")) return await serveTrust(req, res, url);
    if (["/", "/vcs.js", "/languages.mjs", "/i18n.mjs", "/repo-picker.mjs", "/repo-picker.css",
      "/locales/en.json", "/locales/es.json"].includes(path)) {
      const js = path.endsWith("js") || path.endsWith(".mjs");
      const asset = new URL("../website/public/vibe" + (path === "/" ? "/vcs.html" : path), import.meta.url);
      res.setHeader("Content-Type", path.endsWith(".json") ? "application/json" : path.endsWith(".css") ? "text/css"
        : js ? "text/javascript" : "text/html; charset=utf-8");
      return res.end(await readFile(asset));
    }
    if (!req.url.startsWith("/api/vcs/")) return res.writeHead(404).end();
    const request = new Request(base + req.url, {
      method: req.method, headers: req.headers, body: req.method === "POST" ? req : undefined, duplex: "half",
    });
    const result = await handleVcsRequest(request, vcs);
    res.writeHead(result.status, Object.fromEntries(result.headers)).end(await result.text());
  } catch {
    res.writeHead(400).end();
  }
})).listen(8787, "127.0.0.1", () => console.log("Vibe source control " + base));
