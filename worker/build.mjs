// Builds the Cloudflare Worker bundle for the Vibe origin (Durable Object) from ai/ sources.
// Usage: npm ci && node worker/build.mjs
import { build, transform } from "esbuild";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { codingStyles, pageStyles } from "../ai/assets.mjs";

const root = new URL("..", import.meta.url).pathname;
const W = join(root, "worker");
const fsAlias = {
  name: "fs-shim",
  setup(b) {
    b.onResolve({ filter: /^node:fs$/ }, () => ({ path: join(W, "fs-shim.mjs") }));
    b.onResolve({ filter: /^node:fs\/promises$/ }, () => ({ path: join(W, "fs-promises-shim.mjs") }));
  },
};
const blastoProgram = {
  name: "blasto-program",
  setup(b) {
    b.onResolve({ filter: /^#blasto-program$/ }, () => ({ path: join(root, "blasto/blasto-program.mjs") }));
    b.onResolve({ filter: /\.wasm$/ }, args => ({ path: args.path, external: true }));
  },
};

const compiled = { minify: true, sourcemap: false, legalComments: "none" };
const minify = async (code, options) => (await transform(code, { ...compiled, ...options })).code;
// Bundles stay readable until their asset URLs are replaced. Minifying first would break the patterns.
async function bundle(entry) {
  const { outputFiles } = await build({
    entryPoints: [join(root, entry)], bundle: true, platform: "node", format: "esm", write: false,
    sourcemap: false, legalComments: "none", plugins: [fsAlias, blastoProgram], external: ["mysql2/promise"],
  });
  return outputFiles[0].text;
}
const writeBundle = async (name, code) =>
  writeFileSync(join(W, name), await minify(code, { platform: "node", format: "esm" }));

let vibe = await bundle("ai/vibe-server.mjs");
vibe = vibe.replace(/new URL\("\.\.\/website\/public" \+ (path\d*), import\.meta\.url\)/g, '"/blasto-assets" + $1');
await writeBundle("vibe-bundle.mjs", vibe);

let acct = await bundle("ai/server.mjs");
acct = acct.replace(/new URL\("\.\.\/website\/public([^"]*)"(?:, import\.meta\.url)?\)/g, '"/blasto-assets$1"');
acct = acct.split('new URL("../website/public/vibe/" + name, import.meta.url)').join('"/blasto-assets/vibe/" + name');
acct = acct.replace(/new URL\("\.\.\/website\/public\/vibe" \+ (file\d*), import\.meta\.url\)/g, '"/blasto-assets/vibe" + $1');
acct = acct.split('var root = "/blasto-assets/vibe/";').join('var root = "/blasto-assets/vibe/";');
acct = acct.replace(/new URL\((page), root\)/g, "root + ($1)");
await writeBundle("account-bundle.mjs", acct);

// Only these types ship, so source maps and anything else are left out.
const types = {
  ".svg": text => text,
  ".html": text => text,
  ".css": text => minify(text, { loader: "css" }),
  ".js": text => minify(text, { loader: "js" }),
  ".mjs": text => minify(text, { loader: "js" }),
  ".json": text => JSON.stringify(JSON.parse(text)),
  ".woff2": font => font,
};
const assets = {};
async function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const compile = types[extname(name)];
    if (statSync(p).isDirectory()) await walk(p);
    else if (compile) {
      assets["/" + relative(join(root, "website/public"), p)] =
        Buffer.from(await compile(readFileSync(p, extname(name) === ".woff2" ? undefined : "utf8"))).toString("base64");
    }
  }
}
await walk(join(root, "website/public/vibe"));
const read = path => Buffer.from(assets[path], "base64");
assets[codingStyles] = pageStyles(read("/vibe/coding.html").toString(), read).toString("base64");
writeFileSync(join(W, "assets.mjs"), "export const assets = " + JSON.stringify(assets) + ";\n");
console.log("built", Object.keys(assets).length, "assets");
