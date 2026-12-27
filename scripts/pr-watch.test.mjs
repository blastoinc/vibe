import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claim, needsAttention } from "./pr-watch.mjs";

const thread = (lastAuthor, { isResolved = false } = {}) => ({
  id: "PRRT_1",
  isResolved,
  comments: { nodes: [{ id: "c1", author: { login: "chatgpt-codex-connector" } }, { id: "c2", author: { login: lastAuthor } }] },
});

test("needsAttention skips resolved threads and threads answered by the viewer", () => {
  assert.equal(needsAttention(thread("reviewer"), "me"), true);
  assert.equal(needsAttention(thread("me"), "me"), false);
  assert.equal(needsAttention(thread("reviewer", { isResolved: true }), "me"), false);
});

test("claim lets one owner take a key and reclaims stale claims", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-watch-test-"));
  assert.equal(claim(dir, "PRRT_1:c2"), true);
  assert.equal(claim(dir, "PRRT_1:c2"), false);
  assert.equal(claim(dir, "PRRT_1:c3"), true);

  const file = join(dir, createHash("sha256").update("PRRT_1:c2").digest("hex").slice(0, 32));
  const stale = new Date(Date.now() - 3 * 60 * 60 * 1000);
  utimesSync(file, stale, stale);
  assert.equal(claim(dir, "PRRT_1:c2"), true);
});
