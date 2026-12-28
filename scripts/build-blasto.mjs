import { readFileSync, readdirSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const compiler = process.env.BLASTO_BIN || "blasto";
const entry = "blasto/main.blasto";
const target = ["--target", "wasm32-wasip1"];
const output = "generated/blasto/program.wasm";
process.env.PATH = join(homedir(), ".cargo/bin") + delimiter + process.env.PATH;

function run(...args) {
  const result = spawnSync(compiler, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// The Blasto CLI for coding jobs is also named blasto. It cannot compile.
function checkCompiler() {
  const { stdout, status } = spawnSync(compiler, ["--help"], { encoding: "utf8" });
  if (status !== 0 || !stdout.includes("Blasto compiler")) {
    console.error("Set BLASTO_BIN to the Blasto compiler from https://github.com/blastoinc/blasto");
    process.exit(1);
  }
}

const sums = "generated/blasto/SHA256SUMS";
const sources = () => readdirSync("blasto").filter(name => name.endsWith(".blasto")).sort().map(name => "blasto/" + name);
const checksum = () => [...sources(), output].map(path =>
  createHash("sha256").update(readFileSync(path)).digest("hex") + "  " + path + "\n").join("");

if (process.argv.includes("--check")) {
  if (readFileSync(sums, "utf8") !== checksum()) throw new Error("Rebuild with node scripts/build-blasto.mjs");
  const { invoke } = await import("../blasto/blasto-runtime.mjs");
  if (invoke("cache") !== "no-store") throw new Error("Invalid Blasto Worker module");
} else if (process.argv.includes("--test-only")) {
  checkCompiler();
  run("test", entry);
  // The unoptimized test harness exceeds the WASM local-variable limit.
  run("test", entry, ...target, "--release");
} else {
  checkCompiler();
  mkdirSync("generated/blasto", { recursive: true });
  run("build", entry, ...target, "--release", "-o", output);
  chmodSync(output, 0o644);
  writeFileSync(sums, checksum());
}
