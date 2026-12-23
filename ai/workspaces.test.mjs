import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createVibeHandler } from "./vibe-server.mjs";

function client(handler, user, workspace) {
  const headers = { "x-blasto-user-id": user, "x-blasto-workspace-id": workspace };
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
