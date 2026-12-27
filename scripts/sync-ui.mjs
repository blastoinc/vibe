// node scripts/sync-ui.mjs [path/to/branding] [--check]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const root = join(import.meta.dirname, "..");
const source = process.argv.slice(2).find(arg => arg !== "--check") || join(root, "../branding");
const web = "website/public/vibe/";
const bytes = path => readFileSync(join(source, path));
const read = path => bytes(path).toString();
function sync(name, contents) {
  const path = join(root, name);
  if (process.argv.includes("--check")) return assert.equal(readFileSync(path).compare(Buffer.from(contents)), 0, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

assert.equal(JSON.parse(read("ui/version.json")).version, "2.4.1");
assert.ok(read("ui/blasto-ui.css").includes(read("tokens/brand-tokens.css").trim()));
for (const file of ["ui/version.json", "ui/theme-head-snippet.html", "tokens/brand-tokens.css", "tokens/brand-tokens.json"]) {
  sync("vendor/branding/" + file, read(file));
}
for (const file of ["blasto-ui.css", "blasto-ui.js"]) sync(web + file, read("ui/" + file));
// The font rules lead ui.css, which every page loads. The files stay next to it.
const rules = read("fonts/blasto-fonts.css"), ui = readFileSync(join(root, web, "ui.css"), "utf8");
sync(web + "ui.css", rules + ui.slice(ui.indexOf("/* Vibe palette:")));
for (const name of ["outfit", "geist", "geist-mono"]) for (const end of [".woff2", "-LICENSE.txt"]) {
  sync(web + "fonts/" + name + end, bytes("fonts/" + name + end));
}
// Same synchronous script on every page, including the strict self-only setup CSP.
sync(web + "theme-head.js", read("ui/theme-head-snippet.html").match(/^<script>\n([\s\S]+)<\/script>\s*$/)[1]);
