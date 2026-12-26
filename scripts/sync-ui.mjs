// node scripts/sync-ui.mjs [path/to/branding] [--check]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const root = join(import.meta.dirname, "..");
const source = process.argv.slice(2).find(arg => arg !== "--check") || join(root, "../branding");
const web = "website/public/vibe/";
const read = path => readFileSync(join(source, path), "utf8");
function sync(name, contents) {
  const path = join(root, name);
  if (process.argv.includes("--check")) return assert.equal(readFileSync(path, "utf8"), contents, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

assert.equal(JSON.parse(read("ui/version.json")).version, "2.1.0");
assert.ok(read("ui/blasto-ui.css").includes(read("tokens/brand-tokens.css").trim()));
for (const file of ["ui/version.json", "ui/theme-head-snippet.html", "tokens/brand-tokens.css", "tokens/brand-tokens.json"]) {
  sync("vendor/branding/" + file, read(file));
}
for (const file of ["blasto-ui.css", "blasto-ui.js"]) sync(web + file, read("ui/" + file));
// Same synchronous script on every page, including the strict self-only setup CSP.
sync(web + "theme-head.js", read("ui/theme-head-snippet.html").match(/^<script>\n([\s\S]+)<\/script>\s*$/)[1]);
