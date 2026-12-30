// Keeps the shipped Blasto program, its manifest and the JavaScript bridge in step.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { invoke } from "../blasto/blasto-runtime.mjs";
import { allows, ask, catalog, each, facts, holds, verdict } from "../blasto/facts.mjs";
import { projectAccess } from "../blasto/projects.mjs";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
const list = (folder, pattern) => readdirSync(new URL(folder, root)).filter(name => pattern.test(name)).map(name => folder + name);
const modules = list("blasto/", /\.blasto$/);
const main = read("blasto/main.blasto");
const operations = [...main.matchAll(/^ {4}if \(op === "(\w+)"\)/gm)].map(match => match[1]);
const bridge = [...list("ai/", /^(?!test-).*(?<!\.test)\.mjs$/), ...list("blasto/", /\.mjs$/), "worker/entry.mjs"];

test("every operation has a bridge call and every bridge call has an operation", () => {
  assert.equal(new Set(operations).size, operations.length);
  assert.equal(operations.length, main.match(/op === "/g).length);
  const calls = bridge.flatMap(path =>
    [...read(path).matchAll(/\b(?:invoke|decide|ask|each|holds|verdict|fitting|plain|allows|catalog|accept)\(\s*"(\w+)"/g)].map(match => match[1]));
  assert.deepEqual([...new Set(calls)].sort(), operations.toSorted());
});

test("the manifest covers every module and the shipped program", () => {
  const paths = [...modules.sort(), "generated/blasto/program.wasm"];
  assert.equal(read("generated/blasto/SHA256SUMS"), paths.map(path =>
    createHash("sha256").update(readFileSync(new URL(path, root))).digest("hex") + "  " + path + "\n").join(""));
  for (const path of modules) {
    const name = path.slice("blasto/".length);
    if (name !== "main.blasto") assert.ok(main.includes(`from "./${name}"`), name + " is not part of the program");
  }
});

// Operations that read a fixed JSON shape from the bridge. All others also answer without any evidence.
const shapes = {
  gate: { valid: false, status: "", gateway: true, path: "/" },
  base: { protocol: "", hostname: "vibe.example" },
  route: { path: "/", view: "", asset: false, method: "GET", sso: false, moved: false, serviceTokenValid: false },
  accountOrigin: { origin: "", host: "" },
  session: { sso: true, status: 401 },
  workspace: { signedIn: false, method: "POST", path: "/api/projects", query: "", accept: "", sso: true, site: "", origin: "", host: "" },
  locale: [],
  projectLifecycle: { role: "", method: "DELETE", section: "", archived: false, includeArchived: false },
  projectListed: { role: "", method: "", section: "", archived: true, includeArchived: false },
  projectAccess: [{ owner: false, here: true, share: "", archived: false, includeArchived: false }],
  botsChatJob: { title: "", prompt: "", kind: "", work_type: "", mode: "", bot_id: "", source: "", labels: [], status: "" },
  codingView: [],
  jobLifecycle: { method: "POST", section: "archive", archived: false, includeArchived: false, canWrite: false },
  jobTags: { current: [], add: [], remove: [] },
  jobListed: { archived: true, includeArchived: false },
  jobsListed: [{ archived: true, includeArchived: false }],
  openingJob: [{ hidden: true, id: "a", newest: "", active: 0 }],
  nextTags: { tagged: false, own: [], previous: [] },
  sessionTurns: [],
  jobPath: {},
  jobRoute: {},
  contextEach: [],
};

test("the shipped program answers every operation on one line", () => {
  for (const op of operations) {
    const answer = invoke(op, JSON.stringify(shapes[op] ?? {}));
    assert.ok(!answer.includes("\n"), op);
    if (/^[[{]/.test(answer)) JSON.parse(answer);
  }
});

test("access rules refuse without evidence", () => {
  const refusals = {
    gate: "denied", session: "anonymous", workspace: "unauthorized", projectListed: "false",
    projectAccess: '[{"role":"","listed":true}]', roleAllows: "false", accountAdmin: "false", attemptAllowed: "false",
    passwordAllowed: "false", signupRefusal: "400", themeRefusal: "403", heartbeatService: "false", codingAccess: "sign_in",
    codingCredentials: "core_not_connected", codingQuery: "false", codingBody: "false", chatMessage: "invalid_request", chatStep: "hold", chatRetry: "false", chatUncertain: "false", jobListed: "false", openingJob: "-1",
    turnstileInput: "TURNSTILE_REQUIRED",
    turnstileVerdict: "false", credentialShape: "false", checkInReady: "missing_key", licenseReply: "invalid", licensedApps: "[]",
    ssoCallback: "SIGN_IN_FAILED", ssoClaims: "false", ssoAccessToken: "false", ssoSession: "none", ssoPerson: "none", ssoLogoutToken: "false",
    ssoPassword: "false", trustCredential: "forbidden", stopScope: "false", importCaller: "unauthorized", scheduleUser: "false", scheduleOwned: "false",
    returnPath: "", switcherOrigin: "false", bridgeOrigin: "false",
  };
  for (const [op, refusal] of Object.entries(refusals)) assert.equal(invoke(op, JSON.stringify(shapes[op] ?? {})), refusal, op);
  assert.equal(JSON.parse(invoke("projectLifecycle", JSON.stringify(shapes.projectLifecycle))).allow, false);
  assert.equal(JSON.parse(invoke("jobLifecycle", JSON.stringify(shapes.jobLifecycle))).allow, false);
  assert.equal(JSON.parse(invoke("jobRoute", JSON.stringify(shapes.jobRoute))).found, false);
  assert.equal(verdict("chatRoute", {}).action, "");
  assert.equal(verdict("chatPull", {}).url, "");
  for (const op of ["licenseManifest", "ssoAccess", "trustOutcome", "codingRoute", "workspaceRoute"]) {
    const { valid, allowed, found, status } = verdict(op, {});
    assert.ok(valid === false || allowed === false || found === false || status >= 400, op);
  }
});

test("evidence keeps its types and refuses what does not fit", () => {
  assert.deepEqual(JSON.parse(facts({ a: "1", b: 1, c: 1.5, d: null, e: undefined, f: [true], "g/~": {} })),
    { "/a": "s1:1", "/b": "i1", "/c": "n1.5", "/d": "z", "/f": "a1", "/f/0": "t", "/g~1~0": "o0" });
  assert.equal(facts({ a: "x".repeat(70001) }), '{"/a":"l70001:"}');
  assert.equal(facts({ a: Array(513).fill(0) }), '{"/a":"A"}');
  assert.equal(holds("passwordAllowed", { text: true, length: 11 }), false);
  assert.equal(holds("passwordAllowed", { text: true, length: 12 }), true);
  assert.equal(holds("passwordAllowed", { text: true, length: "12" }), false);
  assert.equal(holds("passwordAllowed", { text: "true", length: 12 }), false);
  for (const value of [undefined, null, 5, {}, "light\0", "\ud800", "x".repeat(70001)]) assert.equal(allows("themeName", value), false);
  assert.equal(allows("themeName", "light"), true);
  assert.equal(ask("choiceError", { list: "roles", value: "owner" }), "Expected one of viewer, collaborator, editor, admin");
  assert.equal(catalog("accountPolicy"), catalog("accountPolicy"));
});

test("only work on a saved record moves its activity date", () => {
  const saved = { known: true, saved: true, dated: true };
  const dates = value => Object.values(verdict("recordDates", value));
  assert.deepEqual(dates({}), ["now", "now"]);
  assert.deepEqual(dates({ known: false, saved: false, dated: false, changed: ["status"] }), ["now", "now"]);
  assert.deepEqual(dates({ ...saved, changed: ["status"] }), ["created_at", "now"]);
  assert.deepEqual(dates({ ...saved, changed: ["attachments", "resolved", "lease_expires_at"] }), ["created_at", "updated_at"]);
  assert.deepEqual(dates({ ...saved, dated: false, changed: ["resolved"] }), ["created_at", "imported_at"]);
  // What the bridge cannot send in full counts as activity.
  assert.deepEqual(dates({ ...saved, changed: Array(513).fill("resolved") }), ["created_at", "now"]);
});

test("a rule gives each row the same answer in a shared run", () => {
  const ops = bridge.flatMap(path => [...read(path).matchAll(/\beach\(\s*"(\w+)"/g)].map(match => match[1]));
  for (const op of ops) assert.deepEqual(each(op, [{}, {}]), [ask(op, {}), ask(op, {})], op);
  const rows = Array.from({ length: 601 }, (_, i) => ({ active: i % 3 > 0, matches: true, status: "x".repeat(i === 5 ? 90000 : 900) }));
  assert.deepEqual(each("contextVisible", rows), rows.map(row => String(row.active)));
  assert.deepEqual(each("contextVisible", []), []);
});

test("project roles hold across batches", () => {
  const projects = Array.from({ length: 1201 }, (_, index) => ({ owner_user_id: index % 2 ? "ann" : "bob", workspace_id: "w",
    shares: index % 3 ? [] : [{ user_id: "ann", role: "viewer" }], archived_at: index % 5 ? null : "2026-01-01" }));
  assert.deepEqual(projectAccess(projects, "ann", "w"), projects.map((_, index) => ({
    role: index % 2 ? "admin" : index % 3 ? "" : "viewer", listed: index % 5 !== 0 })));
  assert.equal(projectAccess(projects.slice(1, 2), "ann", "other")[0].role, "");
  assert.equal(projectAccess(projects.slice(1, 2), "ann")[0].role, "admin");
});
