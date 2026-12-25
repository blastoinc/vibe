import assert from "node:assert/strict";
import test from "node:test";
import { createdName, filterRepos, listedRepos, repoName, repoUrl, storedRepo } from "../website/public/vibe/repo-picker.mjs";

test("lists, filters and names GitHub repositories", () => {
  assert.deepEqual(listedRepos([{ full_name: "team/api", private: true }, "skip", { name: "nope" }]),
    [{ full_name: "team/api", private: true }]);
  assert.deepEqual(listedRepos({ repos: ["team/web"] }), [{ full_name: "team/web" }]);
  const repos = listedRepos([{ full_name: "team/api" }, { full_name: "team/web" }, { full_name: "other/api" }]);
  assert.deepEqual(filterRepos(repos, "TEAM/A").map(item => item.full_name), ["team/api"]);
  assert.equal(repoUrl("team/api"), "https://github.com/team/api");
  assert.equal(createdName({ repo: { full_name: "team/fresh" } }), "team/fresh");
  assert.equal(createdName({ full_name: "team/fresh" }), "team/fresh");
  assert.equal(repoName("https://github.com/team/api.git"), "team/api");
  assert.equal(storedRepo("team/api", true), "https://github.com/team/api");
  assert.equal(repoName("https://bitbucket.org/blastoinc/vibe"), "https://bitbucket.org/blastoinc/vibe");
  assert.equal(storedRepo("https://bitbucket.org/blastoinc/vibe", true), "https://bitbucket.org/blastoinc/vibe");
  assert.equal(storedRepo("https://origin.cursor.com/blastoinc/vibe", true), "https://origin.cursor.com/blastoinc/vibe");
});
