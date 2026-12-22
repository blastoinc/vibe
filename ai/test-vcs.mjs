import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createVcs, handleVcsRequest, normalizeRepo } from "./vcs.mjs";

export async function checkVcs() {
  const providers = ["github", "bitbucket", "origin"];
  const metadata = {
    api_version: "2026-12",
    capabilities: {
      vcs_providers: providers, actions: true, pulls: true, reviews: true,
      merge_management: true, cross_product_bindings: true,
    },
  };
  assert.equal(normalizeRepo("git@github.com:blastoinc/vibe.git").provider, "github");
  assert.equal(normalizeRepo("https://bitbucket.org/blastoinc/vibe").provider, "bitbucket");
  assert.equal(normalizeRepo("https://origin.cursor.com/git/blastoinc/vibe.git").provider, "origin");
  assert.equal(normalizeRepo("https://cursor.com/codebase/blastoinc/vibe").provider, "origin");
  assert.throws(() => normalizeRepo("https://github.com.example.com/blastoinc/vibe"));
  assert.throws(() => normalizeRepo({ provider: "origin", url: "https://github.com/blastoinc/vibe" }));
  assert.throws(() => normalizeRepo({ provider: "github", owner: "..", name: "vibe" }));

  const calls = [];
  const replies = [];
  const vcs = createVcs({
    env: { ORIGIN_API_URL: "https://origin.example/v1/", GITHUB_TOKEN: "gh", BITBUCKET_TOKEN: "bb", ORIGIN_TOKEN: "or" },
    fetch: async (url, { method, headers, body }) => {
      calls.push({ url, method, auth: headers.Authorization, body: body && JSON.parse(body) });
      assert.ok(replies.length, "Unexpected request " + url);
      const reply = replies.shift();
      return reply instanceof Response ? reply : Response.json(reply);
    },
  });
  let repo;
  async function api(path, payload, status = 200) {
    const url = new URL("/api/vcs/" + path, "http://localhost");
    if (repo) url.searchParams.set("repo", repo);
    const result = await handleVcsRequest(new Request(url, payload && {
      method: "POST", body: JSON.stringify({ repo, ...payload }),
    }), vcs);
    const value = await result.json();
    assert.equal(result.status, status, JSON.stringify(value));
    if (status === 200 && ["/api/vcs/providers", "/api/vcs/cross-links"].includes(url.pathname)) {
      assert.equal(result.headers.get("X-API-Version"), metadata.api_version);
      assert.deepEqual(JSON.parse(result.headers.get("X-VCS-Capabilities")), metadata.capabilities);
    }
    return value;
  }
  assert.deepEqual(await api("providers"), providers);
  assert.deepEqual(await api("providers?metadata=1"), { ...metadata, providers });
  await api("pulls", undefined, 404);
  await api("repos", { provider: "unknown", owner: "blastoinc", name: "vibe" }, 400);
  for (const provider of providers) {
    const bb = provider === "bitbucket";
    const origin = provider === "origin";
    const root = (bb ? "https://api.bitbucket.org/2.0/repositories/" :
      origin ? "https://origin.example/v1/repos/" : "https://api.github.com/repos/") + "blastoinc/vibe";
    const auth = "Bearer " + (bb ? "bb" : origin ? "or" : "gh");
    const connected = await api("repos", { provider, owner: "blastoinc", name: "vibe" });
    repo = connected.id;
    assert.equal(repo, provider + ":blastoinc/vibe");
    const pulls = bb ? "/pullrequests" : "/pulls";
    const pr = pulls + "/7";
    const input = { title: "Update", head: "topic", base: "main", body: "Details" };
    const create = bb ? { title: "Update", description: "Details", source: { branch: { name: "topic" } },
      destination: { branch: { name: "main" } } } : input;
    const row = bb ? { ...create, id: 7, state: "OPEN" } :
      { number: "7", state: "open", title: input.title, head: { ref: "topic" }, base: { ref: "main" },
        ...(origin ? { version: { potentialMergeCommit: { state: "prepared" } } } : { mergeable: true }) };
    function expect(path, method = "GET", body) {
      assert.deepEqual(calls.shift(), { url: root + path, method, auth, body });
    }
    replies.push(bb ? { values: [row] } : origin ? { pullRequests: [row] } : [row], row, row);
    assert.equal((await api("pulls"))[0].id, "7");
    expect(pulls);
    assert.equal((await api("pulls/7")).head, "topic");
    expect(pr);
    assert.equal((await api("pulls", input)).base, "main");
    expect(pulls, "POST", create);

    const comments = (bb || origin ? pr : "/issues/7") + "/comments";
    const comment = bb ? { content: { raw: "Hello" } } : { body: "Hello" };
    replies.push(bb ? { participants: [{ approved: true }] } : origin ? { reviews: [{ verdict: "approve" }] } :
      [{ state: "APPROVED" }], bb ? { values: [comment] } : origin ? { comments: [comment] } : [comment], comment, {});
    const reviews = await api("pulls/7/reviews");
    assert.equal(reviews[1].body, "Hello");
    expect(bb ? pr : pr + "/reviews");
    expect(comments);
    await api("pulls/7/reviews", { body: "Hello" });
    expect(comments, "POST", comment);
    await api("pulls/7/reviews", { event: "approve" });
    expect(pr + (bb ? "/approve" : "/reviews"), "POST", bb ? undefined :
      origin ? { verdict: "approve", body: "" } : { event: "APPROVE", body: "" });

    const runs = bb ? "/pipelines/" : "/actions/runs";
    replies.push(bb ? { values: [{ uuid: "{abc}", state: { name: "RUNNING" } }] } :
      { workflow_runs: [{ id: 12, status: "queued" }] }, bb ? { uuid: "{abc}" } :
      new Response(null, { status: 204 }), new Response(null, { status: 202 }));
    const [run] = await api("actions");
    expect(runs);
    await api("actions", { workflow: "ci.yml", ref: "main" });
    expect(bb ? runs : "/actions/workflows/ci.yml/dispatches", "POST", bb ?
      { target: { type: "pipeline_ref_target", ref_type: "branch", ref_name: "main",
        selector: { type: "custom", pattern: "ci.yml" } } } : { ref: "main" });
    await api("actions/" + encodeURIComponent(run.id) + "/cancel", {});
    expect(bb ? runs + "%7Babc%7D/stopPipeline" : runs + "/12/cancel", "POST");

    replies.push(row, { ...row, state: "closed" });
    assert.equal((await api("pulls/7/merge-status")).mergeable, bb ? null : true);
    assert.equal((await api("pulls/7/merge-status")).mergeable, false);
    expect(pr);
    expect(pr);
    await api("pulls/7/merge", undefined, 405);
    await api("pulls/7/merge", { strategy: "auto" }, 400);
    assert.equal(calls.length, 0);
    for (const strategy of ["merge", "squash", "rebase"]) {
      replies.push(bb ? { state: "MERGED" } : origin ? { pullRequest: { state: "merged" } } : { merged: true });
      assert.equal((await api("pulls/7/merge", { strategy })).merged, true);
      expect(pr + "/merge", bb || origin ? "POST" : "PUT", bb ?
        { merge_strategy: { merge: "merge_commit", squash: "squash", rebase: "rebase_fast_forward" }[strategy] } :
        origin ? { mergeMethod: strategy } : { merge_method: strategy });
    }
    assert.deepEqual(await api("cross-links"), []);
    const links = [];
    for (const product of ["core", "vibe", "bots", "blasto"]) {
      const binding = { product, workspace: "team", url: "https://example.com/" + product };
      const link = { ...binding, repo, provider };
      links.push(link);
      assert.deepEqual(await api("cross-links", binding), link);
      assert.deepEqual(await api("cross-links?metadata=1", binding), { ...metadata, link });
    }
    assert.deepEqual(await api("cross-links"), links);
    assert.deepEqual(await api("cross-links?metadata=1"), { ...metadata, links });
    await api("cross-links", { product: "bots", workspace: "team", url: "javascript:alert(1)" }, 400);
    replies.push(new Response("private", { status: 403 }));
    assert.deepEqual(await api("pulls", undefined, 403), { error: provider + " returned HTTP 403" });
    expect(pulls);
    assert.equal(replies.length + calls.length, 0);
  }
  assert.equal((await api("repos")).length, 3);
  const native = createVcs({ env: {}, fetch: assert.fail });
  const client = native.repository(native.connectRepo("https://origin.cursor.com/blastoinc/vibe").id);
  await assert.rejects(client.merge(7, { strategy: "rebase" }), /does not support/);
  await assert.rejects(client.listActions(), /gateway/);
  console.log("VCS provider and endpoint checks passed");
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await checkVcs();
}
