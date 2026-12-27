#!/usr/bin/env node
// Watch a GitHub pull request for unresolved review threads from Codex, other bots and people.
//
//   node scripts/pr-watch.mjs list    [pr] [--repo owner/name]
//   node scripts/pr-watch.mjs watch   [pr] [--repo owner/name] [--interval 60] [--once]
//   node scripts/pr-watch.mjs reply   <threadId> (--body text | --body-file path) [--resolve]
//   node scripts/pr-watch.mjs resolve <threadId>
//
// `pr` is a number or a pull request URL; without it the PR of the current branch is used.
// `watch` prints one JSON line per thread that needs attention (stdout is the event stream for
// the Monitor tool). A merged PR keeps being watched: a `merged` event is printed once and later
// threads carry `prState: "MERGED"`, so the session can fix them in a new PR. A `closed` event
// (closed without merging) ends the watch. Each thread is
// claimed in the local temp directory before it is printed, so several sessions can watch the
// same PR without handling a thread twice. A thread needs attention when its last comment was
// not written by the account gh is signed in as, so the session's own replies never re-trigger it.
// Claims older than two hours are reclaimed, so a crashed session does not hide a thread forever.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const STALE_MS = 2 * 60 * 60 * 1000;
const BOOLEAN_FLAGS = new Set(["once", "resolve"]);

export function needsAttention(thread, viewer) {
  const last = thread.comments.nodes.at(-1);
  return !thread.isResolved && Boolean(last) && last.author?.login !== viewer;
}

// Returns true when this process now owns the key. Stale claims are taken over.
export function claim(dir, key) {
  const file = join(dir, createHash("sha256").update(key).digest("hex").slice(0, 32));
  const create = () => {
    closeSync(openSync(file, "wx"));
    return true;
  };
  try {
    return create();
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    if (Date.now() - statSync(file).mtimeMs < STALE_MS) return false;
    try { unlinkSync(file); } catch (unlinkErr) { if (unlinkErr.code !== "ENOENT") throw unlinkErr; }
    try { return create(); } catch (retryErr) { if (retryErr.code === "EEXIST") return false; throw retryErr; }
  }
}

export function describeThread(pr, thread) {
  return {
    event: "thread",
    threadId: thread.id,
    pr: pr.url,
    prState: pr.state,
    path: thread.path,
    line: thread.line ?? thread.originalLine,
    outdated: thread.isOutdated,
    comments: thread.comments.nodes.map(c => ({
      author: c.author?.login ?? "ghost",
      bot: c.author?.__typename === "Bot",
      body: c.body,
      url: c.url,
      createdAt: c.createdAt,
    })),
  };
}

const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      url state
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line originalLine
          comments(first: 100) { nodes { id body url createdAt author { login __typename } } }
        }
      }
    }
  }
}`;

function gh(args, stdin) {
  return new Promise((resolve, reject) => {
    const child = execFile("gh", args, { maxBuffer: 64 << 20 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${stderr.trim() || err.message}`));
      resolve(stdout);
    });
    if (stdin !== undefined) child.stdin.end(stdin);
  });
}

async function graphql(query, variables = {}) {
  const out = JSON.parse(await gh(["api", "graphql", "--input", "-"], JSON.stringify({ query, variables })));
  if (out.errors?.length) throw new Error(out.errors.map(e => e.message).join("; "));
  return out.data;
}

async function resolvePr(positional, opts) {
  const url = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(positional[0] ?? "");
  if (url) return { owner: url[1], name: url[2], number: Number(url[3]) };
  const [owner, name] = (opts.repo ?? (await gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"])).trim()).split("/");
  const number = Number(positional[0] ?? (await gh(["pr", "view", "--json", "number", "--jq", ".number"])).trim());
  return { owner, name, number };
}

async function fetchPr(pr) {
  let cursor = null;
  const threads = [];
  let meta;
  let viewer;
  do {
    const data = await graphql(THREADS_QUERY, { owner: pr.owner, name: pr.name, number: pr.number, cursor });
    const found = data.repository?.pullRequest;
    if (!found) throw new Error(`Pull request ${pr.owner}/${pr.name}#${pr.number} not found`);
    viewer = data.viewer.login;
    meta = { url: found.url, state: found.state };
    threads.push(...found.reviewThreads.nodes);
    cursor = found.reviewThreads.pageInfo.hasNextPage ? found.reviewThreads.pageInfo.endCursor : null;
  } while (cursor);
  return { ...meta, viewer, threads: threads.filter(t => !t.isResolved) };
}

const emit = event => process.stdout.write(JSON.stringify(event) + "\n");
const log = message => process.stderr.write(`[pr-watch] ${message}\n`);
const sleep = ms => new Promise(done => setTimeout(done, ms));

function claimDir(pr) {
  const dir = join(tmpdir(), "blasto-pr-watch", `${pr.owner}-${pr.name}-${pr.number}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function watch(pr, { interval, once }) {
  const dir = claimDir(pr);
  let announcedMerge = false;
  for (;;) {
    let snapshot;
    try {
      snapshot = await fetchPr(pr);
    } catch (err) {
      if (once) throw err;
      log(`fetch failed, retrying: ${err.message}`);
      await sleep(interval * 1000);
      continue;
    }
    if (snapshot.state === "CLOSED") {
      emit({ event: "closed", pr: snapshot.url, state: snapshot.state });
      return;
    }
    if (snapshot.state === "MERGED" && !announcedMerge) {
      announcedMerge = true;
      emit({ event: "merged", pr: snapshot.url, state: snapshot.state });
    }
    for (const thread of snapshot.threads.filter(t => needsAttention(t, snapshot.viewer))) {
      const last = thread.comments.nodes.at(-1);
      if (claim(dir, `${thread.id}:${last.id}`)) emit(describeThread(snapshot, thread));
    }
    if (once) return;
    await sleep(interval * 1000);
  }
}

async function list(pr) {
  const snapshot = await fetchPr(pr);
  for (const thread of snapshot.threads) emit({ ...describeThread(snapshot, thread), needsAttention: needsAttention(thread, snapshot.viewer) });
}

const RESOLVE_MUTATION = `mutation($threadId: ID!) { resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } } }`;
const REPLY_MUTATION = `mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) { comment { id url } }
}`;

async function reply(threadId, body, { resolve }) {
  const data = await graphql(REPLY_MUTATION, { threadId, body });
  const out = { event: "replied", threadId, url: data.addPullRequestReviewThreadReply.comment.url };
  if (resolve) out.resolved = (await graphql(RESOLVE_MUTATION, { threadId })).resolveReviewThread.thread.isResolved;
  emit(out);
}

async function resolve(threadId) {
  const thread = (await graphql(RESOLVE_MUTATION, { threadId })).resolveReviewThread.thread;
  emit({ event: "resolved", threadId: thread.id, resolved: thread.isResolved });
}

function parse(argv) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) positional.push(arg);
    else if (BOOLEAN_FLAGS.has(arg.slice(2))) opts[arg.slice(2)] = true;
    else opts[arg.slice(2)] = argv[++i];
  }
  return { opts, positional };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { opts, positional } = parse(rest);
  if (command === "list") return list(await resolvePr(positional, opts));
  if (command === "watch") {
    const interval = Math.max(15, Number(opts.interval ?? 60));
    return watch(await resolvePr(positional, opts), { interval, once: Boolean(opts.once) });
  }
  if (command === "reply") {
    const body = opts["body-file"] ? readFileSync(opts["body-file"], "utf8") : opts.body;
    if (!positional[0] || !body) throw new Error("usage: reply <threadId> (--body text | --body-file path) [--resolve]");
    return reply(positional[0], body.trim(), { resolve: Boolean(opts.resolve) });
  }
  if (command === "resolve" && positional[0]) return resolve(positional[0]);
  throw new Error("usage: pr-watch.mjs list|watch|reply|resolve (see the header of scripts/pr-watch.mjs)");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    log(err.message);
    process.exitCode = 1;
  });
}
