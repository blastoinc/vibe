// Builds the Cloudflare Worker bundle for the Vibe origin (Durable Object) from ai/ sources.
// Usage: npm ci && node worker/build.mjs
import { build } from "esbuild";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const W = join(root, "worker");
const fsAlias = {
  name: "fs-shim",
  setup(b) {
    b.onResolve({ filter: /^node:fs$/ }, () => ({ path: join(W, "fs-shim.mjs") }));
    b.onResolve({ filter: /^node:fs\/promises$/ }, () => ({ path: join(W, "fs-promises-shim.mjs") }));
  },
};

await build({
  entryPoints: [join(root, "ai/vibe-server.mjs")], bundle: true, platform: "node", format: "esm",
  outfile: join(W, "vibe-bundle.mjs"), plugins: [fsAlias], external: ["mysql2/promise"],
});
let vibe = readFileSync(join(W, "vibe-bundle.mjs"), "utf8");
vibe = vibe.replace(/readFileSync\(new URL\("\.\.\/website\/public" \+ url\.pathname, import\.meta\.url\)\)/g,
  'readFileSync("/blasto-assets" + url.pathname)');
writeFileSync(join(W, "vibe-bundle.mjs"), vibe);

await build({
  entryPoints: [join(root, "ai/server.mjs")], bundle: true, platform: "node", format: "esm",
  outfile: join(W, "account-bundle.mjs"), plugins: [fsAlias], external: ["mysql2/promise"],
});
let acct = readFileSync(join(W, "account-bundle.mjs"), "utf8");
acct = acct.replace(/new URL\("\.\.\/website\/public([^"]*)"(?:, import\.meta\.url)?\)/g, '"/blasto-assets$1"');
acct = acct.split('new URL("../website/public/vibe/" + name, import.meta.url)').join('"/blasto-assets/vibe/" + name');
acct = acct.split('new URL("../website/public/vibe" + file2, import.meta.url)').join('"/blasto-assets/vibe" + file2');
acct = acct.split('new URL("settings.html", import.meta.url)').join('"/blasto-assets/ai/settings.html"');
acct = acct.split('var root = "/blasto-assets/vibe/";').join('var root = "/blasto-assets/vibe/";');
acct = acct.replace(/new URL\((file === "index\.html" \? "viewer\.html" : file), root\)/g, "root + ($1)");
writeFileSync(join(W, "account-bundle.mjs"), acct);

const types = { ".html": 1, ".css": 1, ".js": 1, ".mjs": 1, ".json": 1 };
const assets = {};
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (types[name.slice(name.lastIndexOf("."))]) {
      assets["/" + relative(join(root, "website/public"), p)] = readFileSync(p).toString("base64");
    }
  }
}
walk(join(root, "website/public/vibe"));
writeFileSync(join(W, "assets.mjs"), "export const assets = " + JSON.stringify(assets) + ";\n");
console.log("built", Object.keys(assets).length, "assets");
