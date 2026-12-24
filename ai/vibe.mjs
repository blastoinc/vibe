import { switcherAssets, uiAssets } from "./app-switcher.mjs";
import { protect } from "./licensing.mjs";
// The sample reviewer remains offline. Only --serve opens a local listener.
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { createRecovery } from "./recovery.mjs";
import { object } from "./migrations.mjs";
import { createVibeServer as createWorkspaceServer } from "./bridge.mjs";
export * from "./vcs.mjs";
export { API_VERSION, capabilities, createVibeStore, handleVibeRequest } from "./bridge.mjs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { exact, read, requireThat } from "./context.mjs";

import { localizeReview } from "../website/public/vibe/review.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { formatDateTime } from "../website/public/vibe/datetime.mjs";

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

// Each row is family, model, speed. Speeds match the low, medium and high tiers
// in the Blasto Core presets.
const catalog = rows => new Map(rows.map(([family, model, speed]) => {
  const id = `${family}/${model}`;
  return [id, { id, family, speed }];
}));
const models = catalog([
  ["claude", "haiku", "fast"],
  ["claude", "sonnet", "standard"],
  ["claude", "opus", "deep"],
  ["codex", "gpt-6-luna", "fast"],
  ["codex", "gpt-6.2-sol", "deep"],
  ["gemini", "flash-lite", "fast"],
  ["gemini", "flash", "standard"],
  ["gemini", "pro", "deep"],
]);
// Core has no voice model defaults yet, so these are Vibe's own.
const voiceModels = catalog([
  ["openai", "gpt-realtime-mini", "fast"],
  ["openai", "gpt-realtime", "standard"],
  ["gemini", "gemini-live-2.5-flash-native-audio", "fast"],
  ["elevenlabs", "eleven_flash_v2_5", "fast"],
  ["elevenlabs", "eleven_multilingual_v2", "standard"],
  ["elevenlabs", "eleven_v3", "deep"],
]);
// What "auto" means. Chat and voice favor a fast reply, code a standard model.
const autoModels = new Map([["chat", "claude/haiku"], ["code", "claude/sonnet"], ["voice", "claude/haiku"]]);
const autoVoiceModel = "openai/gpt-realtime-mini";

const invalid = t("invalid");
const invalidPick = t("invalidPick");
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
    ? [t("account", "en", { service: sample.tasks.build.service })] : [];
}

function pick(choices, selection, auto) {
  const choice = choices.get(selection === "auto" ? auto : selection);
  requireThat(choice, invalidPick);
  return { selection, ...choice };
}

function pickModels({ flow = "chat", model = "auto", voiceModel = "auto", ...unknown }) {
  requireThat(autoModels.has(flow) && !Object.keys(unknown).length, invalidPick);
  return {
    model: { ...pick(models, model, autoModels.get(flow)), flow },
    voice: pick(voiceModels, voiceModel, autoVoiceModel),
  };
}

// picks may set flow, model and voiceModel. The default is chat with auto models.
export function rehearse(selection, stage, inventory, saved, picks = {}) {
  const sample = samples.get(selection);
  requireThat(sample && (stage === undefined || stages.includes(stage)), invalid);
  const all = inventoryFor(sample, inventory === undefined ? local(sample.inventory) : inventory);
  const dependencies = all.filter(row => stage === undefined || row.stage === stage);
  const connections = [...new Set(dependencies.filter(row => row.status === "connected").map(row => row.service))];
  const build = dependencies.find(row => row.stage === "build");
  const questions = build ? reviewBuild(sample, saved === undefined ? local(sample.suggestions) : saved) : [];
  const view = {
    mode: t("mode"), app: sample.title, ...pickModels(picks), connections, dependencies, questions,
  };
  return { view, prompt: build ? buildPrompt(build.status) : null };
}

// Leave the original view and machine prompt intact for existing consumers.
export function reviewSamples(preferences = {}) {
  const locale = resolveLanguage(preferences);
  const reviewedAt = Date.now();
  const reviews = Array.from(samples, ([id, { app, revision }]) =>
    localizeReview({ id, app, revision, view: rehearse(id).view }, locale));
  return { locale, reviewedAt, reviewed: formatDateTime(reviewedAt, locale), reviews };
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

export function createVibeServer(options) {
  return typeof options === "string" ? createRecoveryServer(options) : createWorkspaceServer(options);
}

export function createRecoveryServer(dir = process.env.VIBE_DATA_DIR || join(homedir(), ".blasto", "vibe")) {
  const settings = readFileSync(new URL("settings.html", import.meta.url), "utf8");
  const assets = new Map([...uiAssets.keys(), ...switcherAssets.keys(), "datetime.mjs", "languages.mjs", "i18n.mjs", "locales/en.json", "locales/es.json"]
    .flatMap(name => {
      const body = readFileSync(new URL("../website/public/vibe/" + name, import.meta.url));
      return name.startsWith("repo-icons/") ? [["/" + name, body], ["/vibe/" + name, body]] : [["/" + name, body]];
    }));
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
    if (req.method === "GET" && assets.has(path)) {
      res.setHeader("Content-Type", path.endsWith(".json") ? "application/json" : path.endsWith(".css") ? "text/css" : path.endsWith(".svg") ? "image/svg+xml" : "text/javascript");
      return res.end(assets.get(path));
    }
    if (req.method === "GET" && ["/", "/settings"].includes(path)) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      const query = new URLSearchParams(req.url.split("?")[1] || "");
      const lang = resolveLanguage({ preferred_language: query.get("preferred_language"),
        locale: query.get("locale"), acceptLanguage: req.headers["accept-language"] });
      return res.end(settings.replace("{{lang}}", lang).replace("{{heading}}", t("health.heading", lang)));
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

if (/(^|\/)vibe\.mjs$/.test(process.argv[1] || "") && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--serve") {
    const server = createRecoveryServer();
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
    protect(server).listen(Number(process.env.PORT || 3000), "127.0.0.1", () => {
      console.log("Blasto Vibe http://127.0.0.1:" + server.address().port + "/settings");
    });
  } else {
    try {
      const flags = new Map([["--flow", "flow"], ["--model", "model"], ["--voice-model", "voiceModel"]]);
      const picks = {};
      while (flags.has(args.at(-2))) {
        const [flag, value] = args.splice(-2);
        requireThat(!Object.hasOwn(picks, flags.get(flag)), invalidPick);
        picks[flags.get(flag)] = value;
      }
      requireThat(args.length === 1 || args.length === 2, invalid);
      const { view } = rehearse(args[0], args[1], undefined, undefined, picks);
      if (process.env.VIBE_LOCALE) {
        const locale = resolveLanguage({ locale: process.env.VIBE_LOCALE });
        const [id] = args;
        const { app, revision } = samples.get(id);
        const { title, stages, questions } = localizeReview({ id, app, revision, view }, locale);
        view.locale = locale;
        view.localized = { mode: t("mode", locale), title, stages, questions };
      }
      console.log(JSON.stringify(view, null, 2));
    } catch {
      console.error(t("usage", process.env.VIBE_LOCALE));
      process.exitCode = 1;
    }
  }
}
