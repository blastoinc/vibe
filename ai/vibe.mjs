// The sample CLI stays offline. Callers explicitly create VCS clients and start the workspace server.
export * from "./vcs.mjs";
export { API_VERSION, capabilities, createVibeServer, createVibeStore, handleVibeRequest } from "./bridge.mjs";
import { realpathSync } from "node:fs";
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

// Each row is family, model, speed. Speeds match the low, medium and high tiers
// in blastoinc/core agent_foreman/presets.py.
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

const invalid = "Check the offline sample and its revision.";
const invalidPick = "Use a listed flow, model and voice model.";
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
    mode: "Blasto Vibe offline sample", app: sample.title, ...pickModels(picks), connections, dependencies, questions,
  };
  return { view, prompt: build ? buildPrompt(build.status) : null };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const flags = new Map([["--flow", "flow"], ["--model", "model"], ["--voice-model", "voiceModel"]]);
    const picks = {};
    while (flags.has(args.at(-2))) {
      const [flag, value] = args.splice(-2);
      requireThat(!Object.hasOwn(picks, flags.get(flag)), invalidPick);
      picks[flags.get(flag)] = value;
    }
    requireThat(args.length === 1 || args.length === 2, invalid);
    console.log(JSON.stringify(rehearse(args[0], args[1], undefined, undefined, picks).view, null, 2));
  } catch {
    console.error("Use steakhouse, steakhouse@2, steakhouse@3, steakhouse@4 or shop with optional develop, build or deploy. Check the saved samples. " +
      "Then optionally --flow chat, code or voice, and --model or --voice-model with auto or an ID from the README.");
    process.exitCode = 1;
  }
}
