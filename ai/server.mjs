import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { reviewSamples } from "./vibe.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { t } from "../website/public/vibe/i18n.mjs";

const root = new URL("../website/public/vibe/", import.meta.url);
const assets = new Map([
  ["index.html", "text/html"], ["viewer.css", "text/css"],
  ...["viewer", "review", "languages", "datetime", "i18n"].map(name => [name + ".mjs", "text/javascript"]),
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
    const file = pathname === "/vibe/" ? "index.html" : pathname.replace(/^\/vibe\//, "");
    if (!assets.has(file)) {
      res.writeHead(404);
      return res.end();
    }
    const body = readFileSync(new URL(file, root), "utf8");
    res.setHeader("Content-Type", assets.get(file) + "; charset=utf-8");
    return res.end(file === "index.html" ? body.replace('lang="en"', `lang="${locale}"`) : body);
  } catch {
    res.writeHead(500, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ locale, error: t("failure", locale) }));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createServer(handleRequest).listen(3000, "127.0.0.1");
}
