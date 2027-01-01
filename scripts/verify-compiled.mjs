// Checks that customer packages contain only compiled output.
// Usage: node scripts/verify-compiled.mjs [--bundles] [directory ...]
// --bundles checks the output of worker/build.mjs. Each directory is a built package to scan.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { parseArgs } from "node:util";

const root = join(import.meta.dirname, "..");
const read = path => readFileSync(join(root, path), "utf8");
const { values, positionals } = parseArgs({ options: { bundles: { type: "boolean" } }, allowPositionals: true });
const code = new Set([".js", ".mjs", ".css"]);

function checkFile(name, text) {
  assert.doesNotMatch(name, /\.(map|ts|blasto)$|(^|\/)(test-[^/]*|spec\/.*)$|\.test\./, name + " must not ship");
  assert.ok(!text.includes("sourceMappingURL"), name + " references a source map");
}
// A shipped script or style must differ from the repository file at the same path.
function checkCompiled(name, text, source) {
  if (code.has(extname(name)) && existsSync(join(root, source))) {
    assert.notEqual(text.trim(), read(source).trim(), name + " is raw source");
  }
}

const stages = read("Dockerfile").split(/^FROM /m).slice(1);
assert.ok(stages.length > 1, "Dockerfile must use a multi-stage build");
const runtime = stages.pop();
const esbuild = stages.join("").split("\n").filter(line => /^RUN .*\besbuild@/.test(line));
for (const line of esbuild) {
  assert.match(line, /--minify\b/, "Dockerfile must minify: " + line);
  assert.match(line, /--legal-comments=none\b/, "Dockerfile must drop comments: " + line);
  assert.doesNotMatch(line, /--sourcemap/, "Dockerfile must not create source maps");
}
assert.ok(esbuild.some(line => line.includes(" ai/vibe-server.mjs ")), "Dockerfile must minify ai/vibe-server.mjs");
assert.ok(esbuild.some(line => line.includes(" ai/docker-entry.mjs ")), "Dockerfile must minify ai/docker-entry.mjs");
for (const type of ["js", "css", "mjs"]) {
  assert.ok(esbuild.some(line => line.includes(`'*.${type}'`) && line.includes("--outdir=/out/website")),
    `Dockerfile must minify website .${type} files`);
}
for (const line of runtime.split("\n").filter(line => /^(COPY|ADD) /.test(line))) {
  assert.match(line, /^COPY (--from=bundle \/out\/\S+ \S+|LICENSE \.)$/, "The runtime stage copies uncompiled files: " + line);
}

for (const path of ["wrangler.jsonc", "worker/wrangler.jsonc"]) {
  const config = JSON.parse(read(path).replace(/^\s*\/\/.*$/gm, ""));
  assert.equal(config.upload_source_maps, false, path + " must set upload_source_maps to false");
  assert.equal(config.minify, true, path + " must set minify to true");
}

if (values.bundles) {
  for (const name of ["vibe-bundle.mjs", "account-bundle.mjs", "assets.mjs"]) {
    const text = read("worker/" + name);
    checkFile(name, text);
    assert.doesNotMatch(text, /\.map["'`]/, name + " contains a .map entry");
    // esbuild labels each source file with a comment unless the bundle is minified.
    assert.doesNotMatch(text, /^\/\/ (ai|website|worker|node_modules)\//m, name + " is not minified");
    if (name !== "assets.mjs") assert.ok(text.includes("/blasto-assets"), name + " lost its asset paths");
  }
  const { assets } = await import("../worker/assets.mjs");
  assert.ok(Object.keys(assets).length, "assets.mjs is empty");
  for (const [name, data] of Object.entries(assets)) {
    const text = Buffer.from(data, "base64").toString();
    checkFile(name, text);
    checkCompiled(name, text, "website/public" + name);
  }
}

for (const directory of positionals) {
  const files = readdirSync(directory, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  assert.ok(files.length, directory + " is empty");
  if (values.bundles) {
    // Every Worker with rules carries the Blasto program. Only the gateway (ai/worker.mjs) goes without, because it
    // hands each request on as it is. An import there would be a rule, and then it needs the program too.
    const passThrough = files.some(entry => entry.name === "worker.js") && !/\bimport\b/.test(read("ai/worker.mjs"));
    assert.ok(passThrough || files.some(entry => entry.name.endsWith(".wasm")), directory + " lacks the Blasto module");
  }
  for (const entry of files) {
    const path = join(entry.parentPath, entry.name);
    const name = path.slice(join(directory, "/").length);
    if (extname(name) === ".wasm") {
      assert.ok(readFileSync(path).equals(readFileSync(join(root, "generated/blasto/program.wasm"))),
        name + " differs from the checked Blasto build");
    }
    const text = readFileSync(path, "utf8");
    checkFile(name, text);
    checkCompiled(name, text, name);
  }
}
console.log("Blasto Vibe packages contain only compiled output");
