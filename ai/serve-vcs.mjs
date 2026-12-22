import { protect } from "./licensing.mjs";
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
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    res.setHeader("Cache-Control", "no-store");
    if (req.url === "/" || req.url === "/vcs.js") {
      const js = req.url === "/vcs.js";
      const asset = new URL("../website/public/vibe/vcs." + (js ? "js" : "html"), import.meta.url);
      res.setHeader("Content-Type", js ? "text/javascript" : "text/html; charset=utf-8");
      return res.end(await readFile(asset));
    }
    if (!req.url.startsWith("/api/vcs/")) return res.writeHead(404).end();
    const request = new Request(base + req.url, {
      method: req.method, body: req.method === "POST" ? req : undefined, duplex: "half",
    });
    const result = await handleVcsRequest(request, vcs);
    res.writeHead(result.status, Object.fromEntries(result.headers)).end(await result.text());
  } catch {
    res.writeHead(400).end();
  }
})).listen(8787, "127.0.0.1", () => console.log("Vibe source control " + base));
