import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { accounts, digest } from "./accounts.mjs";
import { createVibeHandler } from "./vibe-server.mjs";
import { t as translate } from "../website/public/vibe/i18n.mjs";

function client(handler, user, workspace, extra = {}) {
  const headers = Object.fromEntries(Object.entries({ "x-blasto-user-id": user, "x-blasto-workspace-id": workspace, ...extra })
    .filter(([, value]) => value !== undefined));
  return async (path, method = "GET", body, expected = 200, version = "2026-12-22") => {
    let status = 200;
    let result;
    await handler({
      headers, method, url: "/api/" + path,
      async *[Symbol.asyncIterator]() {
        if (body) yield Buffer.from(JSON.stringify(body));
      },
    }, {
      setHeader() {},
      writeHead(code) { status = code; },
      end(data) { result = JSON.parse(data); },
    });
    assert.equal(status, expected, method + " " + path + " " + JSON.stringify(result));
    assert.equal(result.api_version, version);
    return result;
  };
}

test("legacy defaults, capabilities and persistent workspace isolation", async t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "state.json");
  writeFileSync(file, JSON.stringify({ projects: [{ id: "old", name: "Old" }], settings: { theme: "dark" } }));
  const handler = createVibeHandler(file);
  const api = client(handler);
  assert.deepEqual((await api("capabilities")).capabilities, {
    in_app_docs: true, help_assistant: true,
    invite_codes: true, invite_only_signup: true, waitlist: true, waitlist_enabled: true,
    multi_tenant_workspaces: true, project_sharing: true, vibe_bot_activity: true,
  });
  assert.equal((await api("projects/old")).project.workspace_id, "default");
  const owner = client(handler, "alex", "work");
  await owner("projects/old", "GET", null, 404);
  const { project } = await api("projects", "POST", { user_id: "alex", workspace_id: "work", name: "One" });
  assert.equal((await owner("projects?user_id=b")).projects[0].id, project.id);
  for (const key of ["settings", "context"]) {
    await owner(key, "PUT", { [key]: { color: "blue" } });
    assert.equal((await api(key + "?workspace_id=work&user_id=alex"))[key].color, "blue");
    for (const other of [client(handler, "alex", "home"), client(handler, "b", "work")]) {
      assert.deepEqual((await other(key))[key], {});
      assert.deepEqual((await other("projects")).projects, []);
      await other("projects/" + project.id, "GET", null, 404);
    }
  }
  const restored = createVibeHandler(file);
  assert.equal((await client(restored)("settings")).settings.theme, "dark");
  assert.equal((await client(restored, "alex", "work")("context")).context.color, "blue");
});

test("sharing grants only the selected permissions and revocation is immediate", async () => {
  const handler = createVibeHandler();
  const owner = client(handler, "owner", "work");
  const guest = client(handler, "g@example.com", "personal");
  const path = "projects/" + (await owner("projects", "POST", { name: "A" })).project.id;
  const shares = path + "/shares";
  const activity = path + "/activity";
  const grant = role => owner(shares, "POST", { email: "g@example.com", role });
  await owner(shares, "POST", { user_id: "x", role: "owner" }, 400);
  await grant("viewer");
  assert.equal((await guest("projects/shared")).projects[0].role, "viewer");
  assert.equal((await guest(path)).project.name, "A");
  await guest(activity, "POST", { message: "No" }, 403);
  await guest(activity + "/x/mark", "PATCH", { marked: true }, 403);
  await guest(shares, "GET", null, 403);
  await grant("collaborator");
  const { entry } = await guest(activity, "POST", { message: "Hello" });
  assert.equal(entry.author.id, "g@example.com");
  assert.equal(entry.author.kind, "human");
  await guest(activity + "/" + entry.id + "/mark", "PATCH", { marked: true });
  await guest(path, "PATCH", { name: "B" }, 403);
  await grant("editor");
  await guest(path, "PATCH", { name: "B" });
  await guest(path, "DELETE", null, 403);
  await guest(shares, "POST", { user_id: "other", role: "admin" }, 403);
  assert.equal((await grant("admin")).shares.length, 1);
  assert.equal((await guest(shares)).owner_user_id, "owner");
  await guest(shares, "POST", { user_id: "other", role: "viewer" });
  await guest(shares + "/other", "DELETE");
  await owner(shares + "/g%40example.com", "DELETE");
  await guest(activity, "GET", null, 404);
  assert.deepEqual((await guest("projects/shared")).projects, []);
});

test("archive, unarchive, list filtering and delete keep authorization and stored records", async t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-archive-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "state.json");
  writeFileSync(file, JSON.stringify({ projects: [{ id: "legacy", name: "Legacy" }] }));
  const handler = createVibeHandler(file);
  const owner = client(handler, "owner", "work");
  const editor = client(handler, "editor", "personal");
  const guest = client(handler, "guest", "personal");
  const stranger = client(handler, "other", "work");
  assert.equal((await client(handler)("projects/legacy")).project.archived_at, null);
  assert.equal((await client(handler)("projects")).projects[0].id, "legacy");

  const { project } = await owner("projects", "POST", { name: "Shop" });
  const path = "projects/" + project.id;
  assert.equal(project.archived_at, null);
  await owner(path + "/shares", "POST", { user_id: "editor", role: "editor" });
  await owner(path + "/shares", "POST", { user_id: "guest", role: "viewer" });
  await editor(path + "/archive", "POST", {}, 403);
  await guest(path + "/archive", "POST", {}, 403);
  await stranger(path + "/archive", "POST", {}, 404);
  await stranger(path, "DELETE", null, 404);

  const archived = await owner(path + "/archive", "POST", {});
  assert.equal(typeof archived.project.archived_at, "string");
  assert.equal((await owner(path + "/archive", "POST", {})).project.archived_at, archived.project.archived_at);
  assert.deepEqual((await owner("projects")).projects.map(row => row.id), []);
  assert.deepEqual((await guest("projects/shared")).projects, []);
  assert.equal((await owner("projects?include_archived=1")).projects[0].id, project.id);
  assert.equal((await guest("projects/shared?include_archived=true")).projects[0].id, project.id);
  assert.equal((await owner(path)).project.archived_at, archived.project.archived_at);
  await owner(path, "PATCH", { name: "Nope" }, 409);
  await owner(path + "/activity", "POST", { message: "Nope" }, 409);
  await owner(path + "/shares", "POST", { user_id: "guest", role: "editor" }, 409);
  await guest(path + "/unarchive", "POST", {}, 403);
  assert.equal((await owner(path, "PATCH", { name: "Nope" }, 409)).error, translate("workspace.archivedBlocked", "en"));
  const spanish = client(handler, "owner", "work", { "accept-language": "es" });
  assert.equal((await spanish(path, "PATCH", { name: "Nope" }, 409)).error, translate("workspace.archivedBlocked", "es"));

  const restored = await owner(path + "/unarchive", "POST", {});
  assert.equal(restored.project.archived_at, null);
  assert.equal((await owner(path + "/unarchive", "POST", {})).project.archived_at, null);
  assert.equal((await owner("projects")).projects[0].id, project.id);
  await owner(path, "PATCH", { name: "Market" });

  await owner(path + "/archive", "POST", {});
  await owner(path, "DELETE");
  await owner(path, "GET", null, 404);
  await guest(path, "GET", null, 404);
  assert.deepEqual((await owner("projects?include_archived=1")).projects, []);
  await owner("projects/missing", "DELETE", null, 404);
  await owner("projects/missing/archive", "POST", {}, 404);

  const again = createVibeHandler(file);
  assert.equal((await client(again)("projects/legacy")).project.name, "Legacy");
  assert.deepEqual((await client(again, "owner", "work")("projects")).projects, []);
});

test("bot attribution, project scope, filters, marking and validation", async () => {
  const handler = createVibeHandler();
  const api = client(handler);
  const bot = client(handler, "ci", "automation");
  const path = "projects/" + (await api("projects", "POST", { name: "Build" })).project.id;
  await api(path + "/shares", "POST", { user_id: "ci", role: "collaborator" });
  const feed = path + "/activity";
  const author = { kind: "bot", id: "ci", bot_id: "build", name: "Build bot" };
  const { entry } = await bot(feed, "POST", { author, message: "Ready", kind: "review", target_ref: "pr/1" });
  assert.deepEqual(entry.author, author);
  assert.equal(entry.workspace_id, "default");
  assert.equal(entry.marked, false);
  await api(feed, "POST", { message: "Thanks" });
  const mark = feed + "/" + entry.id + "/mark";
  await bot(mark, "PATCH", { marked: "false" }, 400);
  await bot(feed, "POST", { message: " ", author }, 400);
  await bot(feed, "POST", { message: "Oops", kind: "invalid" }, 400);
  await bot(mark, "PATCH", { marked: true, mark_label: "Follow up", tags: ["ci"] });
  const result = await api(feed + "?author_kind=bot&marked=true&kind=review");
  assert.equal(result.marked_count, 1);
  assert.deepEqual(result.activity, [{ ...entry, marked: true, mark_label: "Follow up", tags: ["ci"] }]);
  assert.deepEqual((await api(feed + "?author_kind=human&marked=true")).activity, []);
  assert.deepEqual((await api(feed + "?kind=alert")).activity, []);
  const cleared = await api(mark, "PATCH", { marked: false });
  assert.equal(cleared.entry.mark_label, undefined);
  assert.deepEqual(cleared.entry.tags, ["ci"]);
  assert.equal((await api(feed)).marked_count, 0);
});

test("workspace project creation persists only recognized starter choices", async () => {
  const api = client(createVibeHandler());
  const { starter_presets, starter_briefs } = await api("projects");
  assert.deepEqual(starter_presets, ["blasto", "guardrail"]);
  for (const starter_preset of starter_presets) {
    const { project } = await api("projects", "POST", { name: "Sample", starter_preset });
    assert.equal(project.starter_brief, starter_briefs[starter_preset]);
    assert.equal((await api("projects/" + project.id)).project.starter_preset, starter_preset);
  }
  const { project } = await api("projects", "POST", { name: "Other", starter_preset: "unknown" });
  assert.equal(project.starter_brief, undefined);
});

// The bundle that Blasto Pulse builds in src/research.ts.
const bundle = (project = {}, more = {}) => ({
  api_version: "1",
  project: { id: "opportunity", workspace_id: "pulse-workspace", run_id: "run", title: " Recovery queue ", problem: "Follow-ups",
    target_customer: "Clinics", evidence: ["Interviews"], mvp_scope: ["Queue"], architecture: "Worker", tags: ["ops"],
    score: { pulse_score: 81 }, worksheets: [{ id: "sheet", sections: [{ id: "scope", options: ["a", "b"] }], completion_pct: 50 }],
    research: { industry: "Health", lenses: ["pain"] }, owner_user_id: "intruder@example.org", ...project },
  markdown: "# Recovery queue\n\nPlan", ...more,
});

function importer(extra = {}, options = {}) {
  const database = accounts(null, Date.now);
  database.state.users.push({ email: "ann@example.org", role: "owner", verified: true, core_sub: "core-ann" },
    { email: "bob@example.org", role: "member", verified: true });
  for (const name of ["ann", "bob"]) {
    database.state.sessions.push({ email: name + "@example.org", hash: digest(name), expires: Date.now() + 60000 });
  }
  const handler = createVibeHandler(undefined, { database, env: { VIBE_API_TOKEN: "service-secret",
    VIBE_URL: "https://vibe.example.org/", ...extra }, ...options });
  // The caller of client() is the identity header, so each test names its own.
  const as = (user, authorization, headers) => client(handler, user, undefined, { authorization, ...headers });
  return { as, database, service: (id, email, headers) => as(id, "Bearer service-secret",
    { "x-blasto-user-email": email, ...headers }) };
}

test("a service imports a bundle for the account it names by ID, then by email", async () => {
  const { as, service } = importer();
  const result = await service("core-ann", "bob@example.org")("projects/import", "POST", bundle(), 201);
  const { project } = result;
  assert.equal(result.ok, true);
  assert.equal(result.id, project.id);
  assert.equal(result.project_id, project.id);
  assert.equal(result.url, "https://vibe.example.org/vibe/index.html?project=" + project.id);
  assert.notEqual(project.id, "opportunity");
  assert.equal(project.name, "Recovery queue");
  assert.equal(project.owner_user_id, "ann@example.org");
  assert.equal(project.workspace_id, "default");
  assert.equal(project.role, "admin");
  assert.equal(project.archived_at, null);
  assert.equal(project.starter_brief, bundle().markdown);
  const { imported_at, ...handoff } = project.handoff;
  assert.ok(Date.parse(imported_at));
  const { title, workspace_id, owner_user_id, ...kept } = bundle().project;
  assert.deepEqual(handoff, { source: "pulse", api_version: "1", ...kept });

  // Pulse and Vibe can have different IDs for one person.
  const byEmail = await service("pulse-id", " BOB@Example.org ")("projects/import", "POST", bundle(), 201);
  assert.equal(byEmail.project.owner_user_id, "bob@example.org");
  const ann = as("ann@example.org", "Bearer ann");
  const bob = as("bob@example.org", "Bearer bob");
  assert.deepEqual((await ann("projects")).projects.map(row => [row.id, row.handoff]), [[project.id, undefined]]);
  assert.deepEqual((await ann("projects/" + project.id)).project.handoff, project.handoff);
  assert.deepEqual((await bob("projects")).projects.map(row => row.id), [byEmail.id]);
  await bob("projects/" + project.id, "GET", null, 404);
  await ann("projects/" + project.id + "/activity", "POST", { message: "Started" });
  await ann("projects/" + project.id, "PATCH", { name: "Queue" });
  await ann("projects/" + project.id, "DELETE");
});

test("imports fail closed without a session, a valid token or a known account", async () => {
  const { as, service } = importer();
  const send = (caller, status, method = "POST") => caller("projects/import", method, method === "POST" ? bundle() : null, status);
  for (const authorization of [undefined, "Bearer wrong", "Bearer service-secret2", "service-secret", "Basic service-secret"]) {
    assert.equal((await send(as("ann@example.org", authorization), 401)).error, "Sign in required");
  }
  // An encoded path is the same route, and an unset token never matches.
  await as("ann@example.org")("projects/%69mport", "POST", bundle(), 401);
  for (const VIBE_API_TOKEN of [undefined, "", " "]) {
    await send(importer({ VIBE_API_TOKEN }).as("ann@example.org", "Bearer undefined"), 401);
  }
  assert.equal((await send(service(), 400)).error, translate("import.identity", "en"));
  assert.equal((await send(service("nobody", "nobody@example.org", { "accept-language": "es" }), 404)).error,
    translate("import.unknownUser", "es"));
  for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
    await send(service("core-ann"), 405, method);
    await send(as("ann@example.org", "Bearer ann"), 405, method);
  }
  await as("ann@example.org", "Bearer ann")("projects/import/archive", "POST", {}, 404);
  // A session imports for itself whatever identity it claims, and never from another site.
  assert.equal((await send(as("bob@example.org", "Bearer ann", { "x-blasto-user-email": "bob@example.org" }), 201))
    .project.owner_user_id, "ann@example.org");
  await send(as("ann@example.org", "Bearer ann", { "sec-fetch-site": "cross-site" }), 403);
  assert.equal((await as("bob@example.org", "Bearer bob")("projects")).projects.length, 0);
});

test("imports check the bundle and keep optional fields optional", async () => {
  const { service } = importer();
  const api = service("core-ann");
  const refused = async (body, key) => assert.equal((await api("projects/import", "POST", body, 400)).error, translate(key, "en"));
  for (const api_version of [undefined, 1, "2"]) await refused(bundle({}, { api_version }), "import.version");
  for (const project of [undefined, null, [], "x"]) await refused(bundle({}, { project }), "import.project");
  for (const title of [undefined, "", "  ", 5]) await refused(bundle({ title }), "import.title");
  for (const markdown of [undefined, "", 5, []]) await refused(bundle({}, { markdown }), "import.markdown");
  for (const fields of [{ id: 5 }, { summary: [] }, { worksheets: {} }, { worksheets: ["x"] }, { worksheets: [null] },
    { research: [] }]) await refused(bundle(fields), "import.fields");
  assert.equal((await api("projects")).projects.length, 0);
  const least = { api_version: "1", project: { title: "Shop", summary: null }, markdown: "Plan" };
  const { project } = await api("projects/import", "POST", least, 201);
  assert.deepEqual(Object.keys(project.handoff), ["source", "api_version", "imported_at"]);
  // Plans may be longer than other requests, up to the import limit.
  const long = "é".repeat(100000);
  assert.equal((await api("projects/import", "POST", bundle({ summary: "Short" }, { markdown: long }), 201)).project.starter_brief, long);
  await api("projects/import", "POST", bundle({}, { markdown: "é".repeat(140000) }), 413);
});

test("a service import passes Core trust with the named account's own credential", async () => {
  const calls = [];
  let answer = { decision: "allow", audit_id: "a" };
  const { service } = importer({ CORE_URL: "https://core.example.org", VIBE_CORE_USER_TOKENS: '{"ann@example.org":"personal"}' }, {
    async send(url, init) {
      if (url.pathname === "/api/capabilities") {
        return Response.json({ capabilities: { trust_guardrails: { api_version: "v1", base: "/api/trust", risk_tiers: true } } });
      }
      // The startup check-in with Core is not part of the import.
      if (url.pathname.startsWith("/api/trust/")) calls.push([url.pathname, init.headers.Authorization]);
      return Response.json({ ok: true, api_version: "v1", ...answer });
    } });
  await service("core-ann")("projects/import", "POST", bundle(), 201);
  assert.deepEqual(calls, [["/api/trust/evaluate", "Bearer personal"], ["/api/trust/actions/commit", "Bearer personal"]]);
  await service(undefined, "bob@example.org")("projects/import", "POST", bundle(), 403, "v1");
  assert.equal(calls.length, 2);
  answer = { decision: "deny", code: "forbidden" };
  await service("core-ann")("projects/import", "POST", bundle(), 403, "v1");
});

test("a free license allows one active workspace project and archive frees the slot", async t => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
  const hour = 3600000;
  const time = hours => new Date(Date.now() + hours * hour).toISOString();
  const manifest = { plan: "free", is_trial: false, license_id: "id", tenant_id: "tenant",
    issuedAt: time(-1), nextCheckInAt: time(1), expires_at: null, offlineGraceHours: 72,
    state: "active", access: "active", entitlements: { products: ["vibe"] } };
  const payload = Buffer.from(JSON.stringify(manifest)).toString("base64url");
  const signed = payload + "." + signBytes(null, Buffer.from(payload), privateKey).toString("base64url");
  const env = { BLASTO_ADMIN_URL: "https://admin.example", LICENSE_ED25519_PUBLIC_KEY: spki, BLASTO_LICENSE_KEY: "free-key" };
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, api_version: "1", ...manifest, signed }));
  const handler = createVibeHandler(null, { env });
  const api = client(handler, "alex", "work");
  const first = await api("projects", "POST", { name: "One" });
  await api("projects", "POST", { name: "Two" }, 403);
  await api("projects/" + first.project.id + "/archive", "POST", {});
  const second = await api("projects", "POST", { name: "Two" });
  await api("projects/" + first.project.id + "/unarchive", "POST", {}, 403);
  await api("projects/" + second.project.id + "/archive", "POST", {});
  await api("projects/" + first.project.id + "/unarchive", "POST", {});
  const listed = await api("projects?include_archived=1");
  assert.equal(listed.projects.filter(project => !project.archived_at).length, 1);
});

test("a persisted activation key still enforces the free project limit", async t => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
  const hour = 3600000;
  const time = hours => new Date(Date.now() + hours * hour).toISOString();
  const manifest = { plan: "free", is_trial: false, license_id: "id", tenant_id: "tenant",
    issuedAt: time(-1), nextCheckInAt: time(1), expires_at: null, offlineGraceHours: 72,
    state: "active", access: "active", entitlements: { products: ["vibe"] } };
  const payload = Buffer.from(JSON.stringify(manifest)).toString("base64url");
  const signed = payload + "." + signBytes(null, Buffer.from(payload), privateKey).toString("base64url");
  const dir = mkdtempSync(join(tmpdir(), "vibe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "license.json"), JSON.stringify({ key: "activated-free" }));
  const env = { BLASTO_ADMIN_URL: "https://admin.example", LICENSE_ED25519_PUBLIC_KEY: spki };
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, api_version: "1", ...manifest, signed }));
  const handler = createVibeHandler(null, { env, dataDir: dir });
  const api = client(handler, "alex", "work");
  await api("projects", "POST", { name: "One" });
  await api("projects", "POST", { name: "Two" }, 403);
});
