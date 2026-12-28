import assert from "node:assert/strict";
import test from "node:test";
import { pullStatus, pullsChange, sessionPulls } from "../website/public/vibe/pulls.mjs";

const url = n => "https://github.com/blastoinc/vibe/pull/" + n;

test("maps every pull request status", () => {
  assert.equal(pullStatus({}), "open");
  assert.equal(pullStatus({ merged: true, mergeable: false }), "merged");
  assert.equal(pullStatus({ state: "closed" }), "closed");
  assert.equal(pullStatus({ state: "closed" }, { archived_at: "2026-01-01" }), "archived");
  assert.equal(pullStatus({ mergeable_state: "dirty" }), "conflict");
  assert.equal(pullStatus({ merge_status: "conflict" }), "conflict");
  assert.equal(pullStatus({ status: "weird" }), "");
});

test("lists the linked and extra pull requests once", () => {
  const job = { pr_url: url(1), merge_status: "merged", prs: [{ url: url(2), mergeable: false }, url(1), { url: "https://example.com/x" }] };
  assert.deepEqual(sessionPulls(job).map(p => [p.number, p.status]), [[1, "merged"], [2, "conflict"]]);
  assert.deepEqual(sessionPulls({ pr_url: url(3), pr_unlinked: true }), []);
  assert.deepEqual(sessionPulls({ pr_url: url(1) + "/", prs: [{ url: url(1) }] }).map(p => p.url), [url(1)]);
  // The newest turn may not know the status yet. The list does.
  const later = { pr_url: url(1), status: "review", prs: [{ url: url(1), title: "Shop", merge_status: "merged" }] };
  assert.deepEqual(sessionPulls(later).map(p => [p.title, p.status]), [["Shop", "merged"]]);
  assert.equal(sessionPulls({ ...later, merge_status: "conflict" })[0].status, "conflict");
  assert.equal(pullsChange(later), false);
  assert.equal(pullsChange(job), true);
  assert.equal(pullsChange({ pr_url: url(1), merge_status: "merged" }), false);
});
