import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createVibeHandler } from "./vibe-server.mjs";
import { t as translate } from "../website/public/vibe/i18n.mjs";

function client(handler, user, workspace, extra = {}) {
  const headers = { "x-blasto-user-id": user, "x-blasto-workspace-id": workspace, ...extra };
  return async (path, method = "GET", body, expected = 200) => {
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
    assert.equal(result.api_version, "2026-12-22");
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
