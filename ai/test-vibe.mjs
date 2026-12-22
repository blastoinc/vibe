import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { read } from "./context.mjs";
import { API_VERSION, capabilities, createVibeStore, handleVibeRequest, rehearse } from "./vibe.mjs";

const question = "Does this app already have a Codemagic account it can use for builds?";
const switchedQuestion = "Does this app already have a Bitrise account it can use for builds?";
const local = file => read(new URL(file, import.meta.url));
const command = fileURLToPath(new URL("vibe.mjs", import.meta.url));

function run(...args) {
  const result = spawnSync(process.execPath, [command, ...args],
    { encoding: "utf8", env: {}, timeout: 5000, maxBuffer: 4096 });
  assert.ok(!result.error && !(result.stdout + result.stderr).includes("PRIVATE"));
  return result;
}

function checkViews(app, title, rows, bytes, questions) {
  const whole = rehearse(app);
  const dependencies = [];
  const connections = new Set();
  for (const [stage, task, service, status, scope, label] of rows) {
    const { view, prompt } = rehearse(app, stage);
    const dependency = { stage, task, service, status, secretReferences: scope ? [{ scope, label }] : [] };
    dependencies.push(dependency);
    if (status === "connected") connections.add(service);
    assert.deepEqual(view, {
      mode: "Blasto Vibe offline sample", app: title, connections: status === "connected" ? [service] : [],
      dependencies: [dependency], questions: stage === "build" ? questions : [],
    });
    assert.equal(stage === "build" ? whole.prompt : null, prompt);
    const result = run(app, stage);
    assert.ok(result.status === 0 && !result.stderr && same(JSON.parse(result.stdout), view));
  }
  assert.deepEqual(whole.view, {
    mode: "Blasto Vibe offline sample", app: title, connections: [...connections], dependencies, questions,
  });
  const result = run(app);
  assert.ok(result.status === 0 && !result.stderr && same(JSON.parse(result.stdout), whole.view));
  assert.ok(whole.prompt.endsWith("\n") && Buffer.byteLength(whole.prompt) === bytes && bytes <= 512);
  assert.doesNotMatch(whole.prompt, /steakhouse|shop|AWS|Codemagic|Bitrise|Cloudflare|Alder|Ember|Menu|Dining|Restaurant|Catalog/i);
  assert.doesNotMatch(whole.prompt, /group|label|revision|PRIVATE|credential|secret|token|sign ?up|approv/i);
  return whole;
}

function checkFailures() {
  const inventory = local("vibe-steakhouse.json");
  const saved = local("vibe-steakhouse-replies.json");
  const [preview, site] = inventory.secretReferences;
  const invalid = (data, replies = saved) => assert.throws(() => rehearse("steakhouse", "build", data, replies),
    error => !error.message.includes("PRIVATE"));
  invalid(local("vibe-shop.json"));
  invalid(inventory, local("vibe-shop-replies.json"));
  invalid({ ...inventory, revision: 2 });
  invalid({ ...inventory, connections: ["Cloudflare", "Codemagic"] });
  invalid({ ...inventory, notes: "PRIVATE" });
  for (const row of [
    preview, { ...preview, value: "PRIVATE" },
    { ...site, stage: "build" }, { ...site, scope: "group" }, { ...site, label: "PRIVATE" },
    { ...site, label: "Shop site" }, { ...site, stage: "__proto__" },
  ]) invalid({ ...inventory, secretReferences: [preview, row] });
  invalid({ ...inventory, secretReferences: [{ ...preview, scope: "app" }, site] });
  invalid({ ...inventory, secretReferences: [{ ...preview, scope: "account" }, site] });
  for (const edit of [
    { stage: "deploy" }, { revision: 2 }, { replies: [] }, { replies: Array(9).fill({ topic: "existing" }) },
    ...[{ topic: "existing", approved: true }, { topic: "PRIVATE" }, { topic: "none", command: "PRIVATE" }]
      .map(bad => ({ replies: [...saved.replies, bad] })),
  ]) invalid(inventory, { ...saved, ...edit });
  for (const args of [[], ["../PRIVATE"], ["__proto__"], ["shop", "PRIVATE"],
    ["steakhouse", "build", "PRIVATE"], ["shop@2", "build"], ["steakhouse@5"], ["steakhouse@2", "PRIVATE"]]) {
    const result = run(...args);
    assert.ok(result.status === 1 && result.stdout === "" && result.stderr.trim());
  }

  // Neither an app nor a broader scope can fill in a missing reference.
  for (const [app, file] of [
    ["steakhouse", "vibe-steakhouse.json"], ["steakhouse@3", "vibe-steakhouse-3.json"],
    ["steakhouse@4", "vibe-steakhouse-4.json"], ["shop", "vibe-shop.json"],
  ]) {
    const data = local(file);
    for (const { stage } of data.secretReferences) {
      const secretReferences = data.secretReferences.filter(row => row.stage !== stage);
      assert.throws(() => rehearse(app, stage, { ...data, secretReferences }));
      assert.throws(() => rehearse(app, undefined, { ...data, secretReferences }));
    }
  }
}

function rejectPair(selection, data, replies) {
  for (const stage of ["build", undefined]) {
    assert.throws(() => rehearse(selection, stage, data, replies),
      error => !/PRIVATE|Restaurant build/.test(error.message));
  }
}

function checkSwitchFailures() {
  const first = local("vibe-steakhouse.json");
  const second = local("vibe-steakhouse-2.json");
  const old = local("vibe-steakhouse-replies.json");
  const current = local("vibe-steakhouse-2-replies.json");
  const third = local("vibe-steakhouse-3.json");
  const connected = local("vibe-steakhouse-3-replies.json");
  const fourth = local("vibe-steakhouse-4.json");
  const disconnected = local("vibe-steakhouse-4-replies.json");
  for (const [selection, inventory, saved, other, stale] of [
    ["steakhouse@2", second, current, first, old],
    ["steakhouse", first, old, second, current],
    ["steakhouse@3", third, connected, second, current],
    ["steakhouse@2", second, current, third, connected],
    ["steakhouse@4", fourth, disconnected, third, connected],
    ["steakhouse@3", third, connected, fourth, disconnected],
    ["steakhouse@4", fourth, disconnected, second, current],
    ["steakhouse@2", second, current, fourth, disconnected],
  ]) {
    const reject = (data, replies) => rejectPair(selection, data, replies);
    reject(other, stale); // A matching pair cannot select its own revision.
    reject(other, saved);
    reject(inventory, stale);
    reject(inventory, { ...stale, replies: [{ topic: "none" }] });
    // Bumping the revision cannot carry over an old service or connection status.
    reject({ ...other, revision: inventory.revision }, saved);
    reject(inventory, { ...stale, revision: saved.revision });
    reject({ ...other, revision: inventory.revision }, { ...stale, revision: saved.revision });
    const missingStatus = { ...saved };
    delete missingStatus.buildStatus;
    reject(inventory, missingStatus);
    const missingInventoryStatus = { ...inventory };
    delete missingInventoryStatus.buildStatus;
    reject(missingInventoryStatus, saved);
    reject(inventory, { ...saved, approved: true });
    reject(inventory, { ...saved, replies: [{ topic: "schedule", approved: true }] });
    for (const change of [{ revision: other.revision }, { buildService: "PRIVATE" },
      { buildStatus: "PRIVATE" }, { app: "shop" }]) {
      reject({ ...inventory, ...change }, saved);
      reject(inventory, { ...saved, ...change });
    }
    for (const extra of [{ buildService: other.buildService }, { buildStatus: stale.buildStatus },
      { approved: true }, { answer: "PRIVATE" }]) {
      reject(inventory, { ...saved, replies: [...saved.replies, { topic: "existing", ...extra }] });
    }
    assert.throws(() => rehearse(selection, "develop", other));
  }
  // Even with current headers, reject a leftover connection or reference.
  for (const extra of [{ connections: third.connections }, { secretReferences: third.secretReferences },
    { label: "Restaurant build" }, { credential: "PRIVATE" }]) {
    rejectPair("steakhouse@4", { ...fourth, ...extra }, disconnected);
  }
  for (const bad of [{ topic: "signup" }, { topic: "existing", approved: true },
    { topic: "none", label: "Restaurant build" }, { topic: "none", credential: "PRIVATE" }]) {
    const replies = [...disconnected.replies, bad];
    rejectPair("steakhouse@4", fourth, { ...disconnected, replies });
  }
  const [preview, build, site] = third.secretReferences;
  for (const extra of [{ scope: "group" }, { scope: "account" }, { label: "Shop build" }, { value: "PRIVATE" }]) {
    const secretReferences = [preview, { ...build, ...extra }, site];
    assert.throws(() => rehearse("steakhouse@3", "build", { ...third, secretReferences }),
      error => !error.message.includes("PRIVATE"));
  }
}

// Handwritten topics and hypothetical preferences. The preference stays
// outside the review, even for two owners with identical suggestions.
const topics = (saved, ...names) => ({ ...saved, replies: names.map(topic => ({ topic })) });
function score(trials, expectedQuestion) {
  return trials.map(([app, replies, wanted]) => {
    const { view, prompt } = rehearse(app, "build", undefined, replies);
    assert.equal(prompt, rehearse(app, "build").prompt);
    if (!view.questions.length) return wanted ? "missed" : "quiet";
    assert.deepEqual(view.questions, [expectedQuestion]);
    return wanted === "existing" ? "asked" : "wrong";
  });
}

function checkSteakhouse(selection, service, expectedQuestion) {
  return checkViews(selection, "Alder & Ember", [
    ["develop", "Menu preview", "Cloudflare", "connected", "group", "Menu preview"],
    ["build", "Mobile build", service, "recommended"],
    ["deploy", "Restaurant site", "Cloudflare", "connected", "app", "Dining site"],
  ], 184, [expectedQuestion]);
}

function checkConnectedTrials() {
  const saved = local("vibe-steakhouse-3-replies.json");
  const baseline = rehearse("steakhouse@3", "build");
  const reviewed = [];
  const askTiming = [];
  function outcome(asked, wanted) {
    if (asked) return wanted ? "asked" : "wrong";
    return wanted ? "missed" : "quiet";
  }
  for (const [suggestions, wanted] of [
    [topics(saved, "existing", "existing"), null],
    [topics(saved, "none"), null],
    [topics(saved, "existing"), "schedule"],
    [saved, "schedule"],
    [topics(saved, "schedule"), "schedule"],
    [topics(saved, "schedule"), null],
  ]) {
    const actual = rehearse("steakhouse@3", "build", undefined, suggestions);
    assert.deepEqual(actual, baseline); // No question or prompt change, even with repeated account suggestions.
    reviewed.push(outcome(actual.view.questions.length, wanted));

    // Compare asking about timing on the same trials, only here in the test.
    const timing = suggestions.replies.some(reply => reply.topic === "schedule");
    askTiming.push(outcome(timing, wanted));
  }
  assert.deepEqual(reviewed, ["quiet", "quiet", "missed", "missed", "missed", "quiet"]);
  assert.deepEqual(askTiming, ["quiet", "quiet", "missed", "asked", "asked", "wrong"]);
  console.log("After connecting. Prompt bytes", Buffer.byteLength(baseline.prompt),
    "Saved suggestions", reviewed.join(", "), "Timing experiment", askTiming.join(", "));
}

function checkDisconnectedTrials() {
  const saved = local("vibe-steakhouse-4-replies.json");
  const trials = [
    [saved, null],
    [saved, "existing"],
    [topics(saved, "none", "schedule"), null],
    [topics(saved, "existing", "none"), null],
    [topics(saved, "schedule", "existing"), "schedule"],
    [topics(saved, "none"), "existing"],
  ];
  const reviewed = score(trials.map(([reply, wanted]) => ["steakhouse@4", reply, wanted]), switchedQuestion);
  // Compare the same topics under the recommendation rule in the test only.
  const recommended = local("vibe-steakhouse-2-replies.json");
  const account = score(trials.map(([{ replies }, wanted]) =>
    ["steakhouse@2", { ...recommended, replies }, wanted]), switchedQuestion);
  assert.deepEqual(reviewed, ["quiet", "missed", "quiet", "quiet", "missed", "missed"]);
  assert.deepEqual(account, ["wrong", "asked", "quiet", "wrong", "wrong", "missed"]);
  console.log("After disconnecting. Prompt bytes", Buffer.byteLength(rehearse("steakhouse@4", "build").prompt),
    "Saved suggestions", reviewed.join(", "), "Recommendation rule", account.join(", "));
}

export function checkVibe() {
  const first = checkSteakhouse("steakhouse", "Codemagic", question);
  const switched = checkSteakhouse("steakhouse@2", "Bitrise", switchedQuestion);
  assert.equal(switched.prompt, first.prompt);
  const second = checkViews("shop", "Shop", [
    ["develop", "Catalog", "AWS", "connected", "account", "Catalog archive"],
    ["build", "Mobile build", "Codemagic", "connected", "app", "Shop build"],
    ["deploy", "Shop page", "AWS", "connected", "app", "Shop site"],
  ], 182, []);
  const connected = checkViews("steakhouse@3", "Alder & Ember", [
    ["develop", "Menu preview", "Cloudflare", "connected", "group", "Menu preview"],
    ["build", "Mobile build", "Bitrise", "connected", "app", "Restaurant build"],
    ["deploy", "Restaurant site", "Cloudflare", "connected", "app", "Dining site"],
  ], 182, []);
  assert.equal(connected.prompt, switched.prompt.replace("recommended.", "connected."));
  assert.equal(connected.prompt, second.prompt);
  const disconnected = checkViews("steakhouse@4", "Alder & Ember", [
    ["develop", "Menu preview", "Cloudflare", "connected", "group", "Menu preview"],
    ["build", "Mobile build", "Bitrise", "disconnected"],
    ["deploy", "Restaurant site", "Cloudflare", "connected", "app", "Dining site"],
  ], 185, []);
  assert.equal(disconnected.prompt, connected.prompt.replace("connected.", "disconnected."));
  assert.deepEqual(rehearse("steakhouse@3"), connected);
  assert.deepEqual(rehearse("steakhouse@4"), disconnected);
  assert.deepEqual(rehearse("steakhouse@2"), switched);
  assert.deepEqual(rehearse("steakhouse"), first);
  checkFailures();
  checkSwitchFailures();
  const saved = local("vibe-steakhouse-replies.json");
  const results = score([
    ["steakhouse", saved, "existing"],
    ["shop", undefined, null],
    ["steakhouse", topics(saved, "existing", "existing"), "existing"],
    ["shop", topics(local("vibe-shop-replies.json"), "schedule"), null],
    ["steakhouse", topics(saved, "none"), "existing"],
    ["steakhouse", saved, "schedule"],
  ], question);
  assert.deepEqual(results, ["asked", "quiet", "asked", "quiet", "missed", "wrong"]);
  console.log("Blasto Vibe offline service review. Steakhouse and shop build prompt bytes", Buffer.byteLength(first.prompt),
    Buffer.byteLength(second.prompt), "Saved suggestions", results.join(", "));

  const current = local("vibe-steakhouse-2-replies.json");
  const after = score([
    ["steakhouse@2", current, "existing"],
    ["steakhouse@2", topics(current, "none", "existing"), "existing"],
    ["steakhouse@2", topics(current, "none"), null],
    ["steakhouse@2", topics(current, "schedule"), null],
    ["steakhouse@2", topics(current, "schedule"), "schedule"],
    ["steakhouse@2", current, null],
  ], switchedQuestion);
  assert.deepEqual(after, ["asked", "asked", "quiet", "quiet", "missed", "wrong"]);
  console.log("After the mobile build switch. Prompt bytes", Buffer.byteLength(switched.prompt),
    "Saved suggestions", after.join(", "));
  checkConnectedTrials();
  checkDisconnectedTrials();
}

async function checkBridge() {
  const store = createVibeStore();
  async function call(path, method = "GET", data, status = 200) {
    const request = new Request("http://localhost/api/" + path, {
      method, body: JSON.stringify(data),
    });
    const response = await handleVibeRequest(request, store);
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    assert.equal(result.api_version, "2026-12-22");
    assert.equal(result.ok, status < 400);
    if (!result.ok) {
      assert.ok(result.error.code && result.message);
      assert.equal(result.error.message, result.message);
    }
    return result;
  }

  assert.equal(API_VERSION, "2026-12-22");
  for (const path of ["capabilities", "vibe/capabilities"]) {
    assert.deepEqual(await call(path), { ok: true, ...capabilities });
  }
  assert.equal(capabilities.service, "vibe");
  const projects = "vibe/projects";
  const create = async data => (await call(projects, "POST", data, 201)).project;
  const bots = { origin: "bots", bot_id: "chef", thread_id: "menu" };
  const root = await create({ name: "Dinner Club", ...bots });
  assert.deepEqual(root.linked_threads, ["menu"]);
  assert.equal(root.slug, "dinner-club");
  const site = await create({ name: "Website" });
  assert.equal(site.origin, "vibe");
  for (const origin of ["vibe", "bots"]) {
    const child = await create({ name: origin, parent_id: site.id, origin });
    assert.equal(child.origin, origin);
    assert.equal(child.parent_id, site.id);
  }
  await call(projects, "POST", { name: "Bad", parent_id: "missing" }, 400);
  await call(projects + "/missing/context", "GET", undefined, 404);
  const path = projects + "/" + root.id;
  const patch = { name: "Supper", description: "Winter", status: "draft", context: "Start" };
  const { project } = await call(path, "PATCH", patch);
  assert.equal(project.name, patch.name);
  assert.equal(project.description, patch.description);
  assert.equal(project.status, patch.status);
  const context = path + "/context";
  const note = { ...bots, event_id: "sync-1", thread_id: "dessert", author: "Chef",
    kind: "decision", summary: "Cherries", details: { count: 4 } };
  const { entry } = await call(context, "POST", note);
  assert.deepEqual(entry.details, note.details);
  for (const key of ["id", "event_id"]) {
    const retry = await call(context, "POST", { [key]: note.event_id, summary: "Replay" });
    assert.deepEqual(retry.entry, entry);
  }
  await call(context, "POST", { id: "sync-2", summary: "Approved" });
  const history = (await call(context)).context_entries;
  assert.deepEqual(history.map(row => row.origin), ["vibe", "bots", "vibe"]);
  assert.equal(history[1].author, "Chef");
  for (const type of ["create_subproject", "create_task", "create_artifact", "update_status"]) {
    const result = await call(path + "/actions", "POST", { ...bots, type,
      payload: { title: "Recipe", status: "ready" } }, 201);
    assert.equal(result.action.type, type);
    assert.equal(result.entry.kind, type);
    if (type === "create_subproject") assert.equal(result.subproject.parent_id, root.id);
  }
  await call(path + "/actions", "POST", { type: "unknown" }, 400);
  const children = await call(projects + "?parent_id=" + root.id);
  assert.deepEqual(children.projects.map(row => row.name), ["Recipe"]);
  const search = await call(projects + "?q=CHERRIES");
  assert.equal(search.projects.length, 1);
  const [updated] = search.projects;
  assert.deepEqual(updated.linked_threads, ["menu", "dessert"]);
  assert.equal(updated.actions.length, 4);
  assert.equal(updated.context_entries.length, 7);
  assert.equal(updated.status, "ready");
  assert.equal(updated.context_summary, updated.recent_activity[0].summary);

  const config = "storage/config";
  const test = "storage/test";
  const initial = await call(config);
  const local = { provider: "local" };
  assert.deepEqual(initial.config, { database: local, object_storage: local });
  assert.deepEqual(initial.providers, capabilities.capabilities.storage_backends);
  const d1 = { provider: "d1", binding: "VIBE_DB", database_id: "db-1" };
  const drive = { provider: "hyperdrive", binding: "DRIVE", hyperdrive_id: "hd", connection_env: "DB_URL" };
  const r2 = { provider: "r2", binding: "FILES", bucket: "files" };
  const s3 = { provider: "s3", bucket: "files", region: "us-east-1",
    access_key_env: "ACCESS_KEY", secret_key_env: "SECRET_KEY", endpoint: "https://files.example.org" };
  const azure = { provider: "azure_blob", account: "team", container: "files", credential_env: "SAS_TOKEN" };
  const gcs = { provider: "gcs", bucket: "files", project_id: "demo", credential_env: "GCS_KEY" };
  let saved = initial.config;
  for (const [database, object_storage] of [[local, { ...local, path: "./files" }],
    [d1, r2], [drive, s3], [local, azure], [d1, gcs]]) {
    const data = { database, object_storage };
    assert.ok((await call(test, "POST", data)).checks.every(check => check.ok));
    assert.deepEqual((await call(config)).config, saved);
    await call(config, "PUT", data);
    assert.deepEqual((await call(config)).config, data);
    saved = data;
  }
  for (const [database, object_storage] of [
    [{ ...local, path: 42 }, local], [local, { ...local, path: "" }],
    [{ ...d1, database_id: "" }, local], [{ ...drive, connection_env: "bad-name" }, local],
    [local, { ...r2, binding: "1bad" }], [local, { ...s3, secret_key: "PRIVATE" }],
    [local, { ...s3, endpoint: "https://user:PRIVATE@example.org" }],
    [local, { ...azure, endpoint: "https://example.org/?sig=PRIVATE" }],
    [local, { ...azure, container: "" }], [local, { ...gcs, credential_env: "PRIVATE key" }],
    [local, { provider: "unknown" }], [local, { ...r2, endpoint: "invalid" }],
  ]) {
    for (const [path, method] of [[test, "POST"], [config, "PUT"]]) {
      const result = await call(path, method, { database, object_storage }, 400);
      assert.ok(result.checks.some(check => !check.ok));
      assert.ok(!JSON.stringify(result).includes("PRIVATE"));
    }
    assert.deepEqual((await call(config)).config, saved);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkVibe();
  await checkBridge();
  console.log("Vibe bridge and storage checks passed.");
}
