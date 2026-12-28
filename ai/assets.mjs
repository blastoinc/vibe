// Browser caching for the static files of every launcher. blasto/delivery.blasto decides how long each file may stay.
import { createHash } from "node:crypto";
import { ask } from "../blasto/facts.mjs";

// Buffers stay the same object while a host keeps files in memory, so each one is hashed once.
const hashes = new WeakMap();
export function contentHash(body) {
  if (!hashes.has(body)) hashes.set(body, createHash("sha256").update(body).digest("hex").slice(0, 16));
  return hashes.get(body);
}

const rules = new Map();
function cacheRule(path, current) {
  const key = current + path;
  if (!rules.has(key)) rules.set(key, ask("assetCache", { path, current }));
  return rules.get(key);
}

const matches = (header, etag) => !!header && header.split(",").some(tag => ["*", etag].includes(tag.trim().replace(/^W\//, "")));

/** The status and caching headers of one known file. version is the ?v= value and seen the If-None-Match header. */
export function assetAnswer(path, body, version, seen) {
  const hash = contentHash(body), etag = '"' + hash + '"';
  return { status: matches(seen, etag) ? 304 : 200,
    headers: { "Cache-Control": cacheRule(path, version === hash), ETag: etag } };
}

/** Sends a known file from a Node server. Pages keep the no-store header that the server already set. */
export function sendAsset(req, res, url, body) {
  const { status, headers } = assetAnswer(url.pathname, body, url.searchParams.get("v"), req.headers?.["if-none-match"]);
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.statusCode = status;
  res.end(status === 304 ? undefined : body);
}

// The Coding page gets all its styles as one file, so its first paint waits for one request. The worker build and the
// Node servers make the file from the links in the page, so the sources stay apart.
export const codingStyles = "/vibe/coding-page.css";
const styleLinks = /<link rel="stylesheet" href="(\/vibe\/[\w-]+\.css)">\n/g;
export const pageStyles = (html, read) => Buffer.from([...html.matchAll(styleLinks)].map(([, path]) => read(path)).join("\n"));
export function oneStyleFile(html) {
  let first = `<link rel="stylesheet" href="${codingStyles}">\n`;
  return html.replace(styleLinks, () => [first, first = ""][0]);
}

/**
 * A page whose scripts, styles, fonts and icons name their content, so browsers can keep them for good. The import map gives
 * every nested import the same address, and each module still loads once. read(path) answers a file or nothing.
 */
export function versionedPage(html, modules, read) {
  const address = path => {
    const body = read(path);
    return body ? path + "?v=" + contentHash(body) : path;
  };
  const imports = JSON.stringify({ imports: Object.fromEntries(modules.map(path => [path, address(path)])) });
  const page = html.replace(/\b(src|href)="(\/[\w./-]+\.(?:js|mjs|css|svg|woff2))"/g, (match, name, path) => `${name}="${address(path)}"`)
    .replace(/<(?:link rel="modulepreload"|script type="module")/, tag => `<script type="importmap">${imports}</script>\n${tag}`);
  return { page, inline: "'sha256-" + createHash("sha256").update(imports).digest("base64") + "'" };
}

/** The same policy, which also accepts the one inline import map of this page. */
export const allowInline = (csp, inline) => /script-src /.test(csp)
  ? csp.replace(/script-src [^;]*/, "$& " + inline) : csp + "; script-src 'self' " + inline;
