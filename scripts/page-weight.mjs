// Fails when opening the Coding page needs more compressed data than allowed. Raise a limit only on purpose, with the
// reason in the commit. Usage: node worker/build.mjs && node scripts/page-weight.mjs
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { createVibeServer } from "../ai/vibe-server.mjs";

// Compressed with gzip, in kB. A later visit only asks for the page again, because the browser keeps the files.
export const limits = { first: 171, later: 4 };
const links = [[".css", /url\(["']?(?!data:)([^"')]+)/g], ["js", /\b(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g]];

/** The compressed size of the page and of every file that it loads in one language. read(path) answers a shipped file. */
export function pageWeight(html, read, lang) {
  const sizes = new Map([["page", gzipSync(html).length / 1000]]);
  function visit(address) {
    const { pathname } = new URL(address);
    if (sizes.has(pathname) || pathname.includes("/locales/") && !pathname.endsWith(`/${lang}.json`)) return;
    const body = read(pathname), pattern = links.find(([type]) => pathname.endsWith(type))?.[1];
    sizes.set(pathname, (pathname.endsWith(".woff2") ? body : gzipSync(body)).length / 1000);
    if (pattern) for (const [, link] of body.toString().matchAll(pattern)) visit(new URL(link, address));
  }
  for (const [, path] of html.matchAll(/<(?:script|link|img)\b[^>]*\b(?:src|href)="(\/[^"]+)"/g)) visit("https://vibe.test" + path);
  return { sizes, first: [...sizes.values()].reduce((sum, size) => sum + size), later: sizes.get("page") };
}
export const tooHeavy = weight => Object.keys(limits).filter(visit => !(weight[visit] <= limits[visit]));

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { assets } = await import("../worker/assets.mjs");
  const server = createVibeServer(undefined, { env: {} }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const html = await (await fetch(`http://127.0.0.1:${server.address().port}/vibe/`)).text();
  server.close();
  const kB = size => size.toFixed(1).padStart(6) + " kB ";
  for (const lang of ["en", "es"]) {
    const weight = pageWeight(html, path => Buffer.from(assets[path], "base64"), lang);
    for (const [path, size] of weight.sizes) console.log(kB(size) + path);
    for (const visit of Object.keys(limits)) console.log(kB(weight[visit]) + `${lang}, ${visit} visit, limit ${limits[visit]} kB`);
    for (const visit of tooHeavy(weight)) {
      console.error(`The ${visit} visit is heavier than its limit.`);
      process.exitCode = 1;
    }
  }
}
