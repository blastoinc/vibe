// The sample reviewer remains offline. Only --serve opens a local listener.
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { createRecovery } from "./recovery.mjs";
import { object } from "./migrations.mjs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { exact, read, requireThat } from "./context.mjs";

const stages = ["develop", "build", "deploy"];
// Labels live only in this table. A saved app must explicitly list the
// matching stage and scope. Never search for a substitute label.
function steakhouse(revision, service, file, buildStatus) {
  const connected = buildStatus === "connected";
  return {
    app: "steakhouse", title: "Alder & Ember", revision, buildStatus,
    inventory: file + ".json", suggestions: file + "-replies.json",
    connections: connected ? ["Cloudflare", service] : ["Cloudflare"],
    tasks: {
      develop: { task: "Menu preview", service: "Cloudflare", scope: "group", label: "Menu preview" },
      build: connected
        ? { task: "Mobile build", service, scope: "app", label: "Restaurant build" }
        : { task: "Mobile build", service },
      deploy: { task: "Restaurant site", service: "Cloudflare", scope: "app", label: "Dining site" },
    },
  };
}

// Pick the sample independently of both saved files, even if they agree.
const samples = new Map([
  ["steakhouse", steakhouse(1, "Codemagic", "vibe-steakhouse", "recommended")],
  ["steakhouse@2", steakhouse(2, "Bitrise", "vibe-steakhouse-2", "recommended")],
  ["steakhouse@3", steakhouse(3, "Bitrise", "vibe-steakhouse-3", "connected")],
  ["steakhouse@4", steakhouse(4, "Bitrise", "vibe-steakhouse-4", "disconnected")],
  ["shop", {
    app: "shop", title: "Shop", revision: 1, buildStatus: "connected",
    inventory: "vibe-shop.json", suggestions: "vibe-shop-replies.json",
    connections: ["AWS", "Codemagic"],
    tasks: {
      develop: { task: "Catalog", service: "AWS", scope: "account", label: "Catalog archive" },
      build: { task: "Mobile build", service: "Codemagic", scope: "app", label: "Shop build" },
      deploy: { task: "Shop page", service: "AWS", scope: "app", label: "Shop site" },
    },
  }],
]);

const invalid = "Check the offline sample and its revision.";
const local = file => read(new URL(file, import.meta.url));

function checkSample(sample, data, fields) {
  exact(data, ["app", "revision", "buildService", "buildStatus", ...fields]);
  requireThat(data.app === sample.app && data.revision === sample.revision &&
    data.buildService === sample.tasks.build.service && data.buildStatus === sample.buildStatus, invalid);
}

function inventoryFor(sample, data) {
  checkSample(sample, data, ["connections", "secretReferences"]);
  requireThat(same(data.connections, sample.connections) &&
    Array.isArray(data.secretReferences) && data.secretReferences.length <= stages.length, invalid);
  const references = new Set();
  for (const row of data.secretReferences) {
    exact(row, ["stage", "scope"]);
    requireThat(stages.includes(row.stage) && !references.has(row.stage), invalid);
    const expected = sample.tasks[row.stage];
    requireThat(data.connections.includes(expected.service) && expected.scope === row.scope, invalid);
    references.add(row.stage);
  }
  return stages.map(stage => {
    const { task, service, scope, label } = sample.tasks[stage];
    // Both a recommendation and a disconnection lack a build reference.
    const status = stage === "build" ? sample.buildStatus : "connected";
    requireThat((status === "connected") === references.has(stage), invalid);
    return { stage, task, service, status, secretReferences: references.has(stage) ? [{ scope, label }] : [] };
  });
}

// Only the selected sample's build status varies in the prompt.
function buildPrompt(status) {
  return `Mobile build service ${status}.` +
    ' Suggest one topic. Return only {"topic":"existing"} for an existing account, ' +
    '{"topic":"schedule"} for build timing or {"topic":"none"} to stay quiet.\n';
}

function reviewBuild(sample, saved) {
  checkSample(sample, saved, ["stage", "replies"]);
  requireThat(saved.stage === "build" &&
    Array.isArray(saved.replies) && saved.replies.length >= 1 && saved.replies.length <= 8, invalid);
  let existing = false;
  for (const reply of saved.replies) {
    exact(reply, ["topic"]);
    requireThat(["existing", "schedule", "none"].includes(reply.topic), invalid);
    if (reply.topic === "existing") existing = true;
  }
  return existing && sample.buildStatus === "recommended"
    ? [`Does this app already have a ${sample.tasks.build.service} account it can use for builds?`] : [];
}

export function rehearse(selection, stage, inventory, saved) {
  const sample = samples.get(selection);
  requireThat(sample && (stage === undefined || stages.includes(stage)), invalid);
  const all = inventoryFor(sample, inventory === undefined ? local(sample.inventory) : inventory);
  const dependencies = all.filter(row => stage === undefined || row.stage === stage);
  const connections = [...new Set(dependencies.filter(row => row.status === "connected").map(row => row.service))];
  const build = dependencies.find(row => row.stage === "build");
  const questions = build ? reviewBuild(sample, saved === undefined ? local(sample.suggestions) : saved) : [];
  const view = { mode: "Blasto Vibe offline sample", app: sample.title, connections, dependencies, questions };
  return { view, prompt: build ? buildPrompt(build.status) : null };
}

const api = {
  api_version: "2026-12-22",
  capabilities: ["versioned_migrations", "crash_recovery_rollback"],
};

async function options(req, field) {
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) throw Error();
  }
  const input = body ? JSON.parse(body) : {};
  if (!object(input) || Object.keys(input).some(key => key !== field)) throw Error();
  if (field === "dry_run" && field in input && typeof input[field] !== "boolean") throw Error();
  if (field === "snapshot_id" && field in input &&
      (typeof input[field] !== "string" || !/^[a-f0-9]{64}$/.test(input[field]))) throw Error();
  return input[field];
}

export function createVibeServer(dir = process.env.VIBE_DATA_DIR || join(homedir(), ".blasto", "vibe")) {
  const settings = readFileSync(new URL("settings.html", import.meta.url));
  const engine = createRecovery(dir);
  engine.boot();
  const routes = new Map([
    ["GET /api/health", [engine.status]],
    ["GET /api/migrations/status", [engine.status]],
    ["POST /api/migrations/run", [engine.run, "dry_run"]],
    ["GET /api/recovery/snapshots", [() => ({ snapshots: engine.snapshots() })]],
    ["POST /api/recovery/snapshots", [engine.snapshot]],
    ["POST /api/recovery/rollback", [engine.rollback, "snapshot_id"]],
    ["POST /api/recovery/crash-report", [engine.reportCrash]],
  ]);
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    function reply(code, data) {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ...api, ...data }));
    }
    const host = req.headers.host;
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host) ||
        (req.headers.origin && req.headers.origin !== "http://" + host) ||
        req.headers["sec-fetch-site"] === "cross-site")
      return reply(403, { error: "Local requests only" });
    const path = req.url.split("?")[0];
    if (req.method === "GET" && ["/", "/settings"].includes(path)) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(settings);
    }
    const route = routes.get(req.method + " " + path);
    if (!route) return reply(404, { error: "Unknown endpoint" });
    let value;
    try { if (req.method === "POST") value = await options(req, route[1]); }
    catch { return reply(400, { error: "Invalid request" }); }
    try { reply(200, route[0](value)); }
    catch (error) {
      reply(409, { error: error.code === "BUSY" ? "Migration in progress" :
        "Operation failed. Check system health and snapshot integrity.", ...engine.status() });
    }
  });
  function stable() {
    try { engine.stable(); }
    catch { console.error("Blasto Vibe could not verify startup state."); }
  }
  const timer = setTimeout(stable, 60_000);
  timer.unref();
  server.once("close", () => { clearTimeout(timer); stable(); });
  return server;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--serve") {
    const server = createVibeServer();
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
    server.listen(Number(process.env.PORT || 3000), "127.0.0.1", () => {
      console.log("Blasto Vibe http://127.0.0.1:" + server.address().port + "/settings");
    });
  } else {
    try {
      requireThat(args.length === 1 || args.length === 2, invalid);
      console.log(JSON.stringify(rehearse(...args).view, null, 2));
    } catch {
      console.error("Use steakhouse, steakhouse@2, steakhouse@3, steakhouse@4 or shop with optional develop, build or deploy. Check the saved samples.");
      process.exitCode = 1;
    }
  }
}
