import { guarded, TrustError, trustFailure } from "./trust.mjs";
import { allows, ask, catalog, holds, plain, verdict } from "../blasto/facts.mjs";

// blasto/vcs.blasto owns hosts, routes, merge rules and guarded actions. This file calls the providers.
const known = catalog("vcsCatalog");
export const providers = Object.freeze(known.providers);
export const products = Object.freeze(known.products);
const originApi = "https://api.cursor.com/v1/origin";

const metadata = {
  api_version: known.api_version,
  capabilities: {
    vcs_providers: providers,
    actions: true,
    pulls: true,
    reviews: true,
    merge_management: true,
    cross_product_bindings: true,
  },
};

// URL.parse is unavailable on early Node 20 releases.
function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

function required(value, field) {
  check(typeof value === "string" && value.trim(), "Missing " + field);
  return value;
}

function segment(value) {
  check(allows("vcsSegment", value), "Invalid path component");
  return value;
}

export function detectProvider(url, api = process.env.ORIGIN_API_URL || originApi) {
  const host = parseUrl(url.replace(/^git@([^:]+):/, "ssh://git@$1/"))?.hostname;
  const provider = ask("vcsHost", { host, api: parseUrl(api)?.hostname });
  check(provider, "Unknown repository host");
  return provider;
}

export function normalizeRepo(input, api) {
  if (typeof input === "string") input = { url: input };
  let { provider, owner, name, url } = input;
  if (url) {
    const remote = parseUrl(required(url, "url").replace(/^git@([^:]+):/, "ssh://git@$1/"));
    check(remote && holds("vcsRemote", { protocol: remote.protocol, username: remote.username,
      password: !!remote.password, search: !!remote.search, hash: !!remote.hash }), "Invalid repository URL");
    const detected = detectProvider(remote.href, api);
    check(!provider || provider === detected, "Provider and URL disagree");
    provider = detected;
    const parts = ask("vcsPath", { provider, path: remote.pathname });
    check(parts, "Expected owner/repository");
    [owner, name] = JSON.parse(parts);
  }
  check(allows("vcsProvider", provider), "Unknown provider");
  const fullName = segment(owner) + "/" + segment(name);
  const host = plain("vcsWebHost", provider);
  return { id: provider + ":" + fullName, provider, owner, name, fullName, url: "https://" + host + "/" + fullName };
}

function pull(row) {
  return {
    id: String(row.number ?? row.id), title: row.title, body: row.body ?? row.description ?? "",
    state: row.merged ? "merged" : row.state?.toLowerCase(),
    head: row.head?.ref ?? row.source?.branch?.name, base: row.base?.ref ?? row.destination?.branch?.name,
    sha: row.head?.sha ?? row.source?.commit?.hash, url: row.html_url ?? row.webUrl ?? row.links?.html?.href,
  };
}

function review(row) {
  return {
    id: row.id, author: row.user?.login ?? row.user?.display_name ?? row.author?.login ?? row.author?.name,
    body: row.content?.raw ?? row.body ?? "", event: (row.verdict ?? row.state ?? "comment").toLowerCase(),
  };
}

export function createVcs({ fetch = globalThis.fetch, env = process.env } = {}) {
  const repos = new Map();
  const links = new Map();
  const api = (env.ORIGIN_API_URL || originApi).replace(/\/+$/, "");

  function connectRepo(input) {
    const repo = normalizeRepo(input, api);
    repos.set(repo.id, repo);
    return repo;
  }

  function repository(id) {
    const repo = repos.get(id);
    check(repo, "Connect the repository first", 404);
    const { provider, fullName } = repo;
    const bb = provider === "bitbucket";
    const origin = provider === "origin";
    const root = bb ? "https://api.bitbucket.org/2.0/repositories/" :
      (origin ? api : "https://api.github.com") + "/repos/";
    const pulls = bb ? "/pullrequests" : "/pulls";
    const token = env[provider.toUpperCase() + "_TOKEN"];

    async function request(path, method = "GET", data) {
      const headers = { Accept: "application/json" };
      if (token) headers.Authorization = "Bearer " + token;
      if (bb && env.BITBUCKET_EMAIL && token)
        headers.Authorization = "Basic " + Buffer.from(env.BITBUCKET_EMAIL + ":" + token).toString("base64");
      if (data) headers["Content-Type"] = "application/json";
      const response = await fetch(root + fullName + path, {
        method, headers, body: JSON.stringify(data), redirect: "error", signal: AbortSignal.timeout(30000),
      });
      check(response.ok, provider + " returned HTTP " + response.status, response.status);
      if (response.status === 204) return {};
      const text = await response.text();
      return text ? JSON.parse(text) : {};
    }

    const post = (path, data) => request(path, "POST", data);
    function pathFor(number) {
      check(allows("pullNumber", String(number)), "Invalid pull number");
      return pulls + "/" + number;
    }
    const comments = number => (bb || origin ? pathFor(number) : "/issues/" + number) + "/comments";
    function actionsPath() {
      check(!origin || api !== originApi, "Configure an Origin Actions gateway with ORIGIN_API_URL", 501);
      return bb ? "/pipelines/" : "/actions/runs";
    }

    return {
      async listPulls() {
        const rows = await request(pulls);
        return (bb ? rows.values : rows.pullRequests ?? rows).map(pull);
      },
      async getPull(number) {
        return pull(await request(pathFor(number)));
      },
      async createPull({ title, head, base, body = "" }) {
        required(title, "title");
        required(head, "head");
        required(base, "base");
        return pull(await post(pulls, bb ? {
          title, description: body, source: { branch: { name: head } }, destination: { branch: { name: base } },
        } : { title, head, base, body }));
      },
      async listReviews(number) {
        const path = pathFor(number);
        const [decisions, discussion] = await Promise.all([
          request(bb ? path : path + "/reviews"), request(comments(number)),
        ]);
        const rows = bb ? (decisions.participants ?? []).filter(p => p.state || p.approved)
          .map(p => ({ ...p, state: p.state || "approved" })) : decisions.reviews ?? decisions;
        return [...rows, ...(bb ? discussion.values : discussion.comments ?? discussion)].map(review);
      },
      async submitReview(number, { event = "comment", body = "" }) {
        const path = pathFor(number);
        check(allows("reviewEvent", event), "Invalid review event");
        if (event === "comment") {
          required(body, "comment");
          return review(await post(comments(number), bb ? { content: { raw: body } } : { body }));
        }
        if (bb) {
          if (body) await post(comments(number), { content: { raw: body } });
          await post(path + "/" + event.replace("_", "-"));
          return { event, body };
        }
        return review(await post(path + "/reviews", origin ? { verdict: event, body } : { event: event.toUpperCase(), body }));
      },
      async listActions() {
        const rows = await request(actionsPath());
        return (bb ? rows.values : rows.workflow_runs).map(run => ({
          id: String(run.uuid ?? run.id), name: run.name ?? run.target?.ref_name ?? run.build_number,
          status: run.conclusion ?? run.status ?? run.state?.result?.name ?? run.state?.name,
          url: run.html_url ?? run.links?.html?.href,
        }));
      },
      async triggerAction({ ref, workflow }) {
        required(ref, "ref");
        actionsPath();
        if (bb) {
          const target = { type: "pipeline_ref_target", ref_type: "branch", ref_name: ref };
          if (workflow) target.selector = { type: "custom", pattern: workflow };
          const run = await post("/pipelines/", { target });
          return { id: run.uuid };
        }
        await post("/actions/workflows/" + segment(workflow) + "/dispatches", { ref });
        return { requested: true };
      },
      async cancelAction(run) {
        check(allows("runId", run), "Invalid run ID");
        await post(actionsPath() + (bb ? "" : "/") + encodeURIComponent(run) + (bb ? "/stopPipeline" : "/cancel"));
        return { requested: true };
      },
      async mergeStatus(number) {
        const row = await request(pathFor(number));
        const pr = pull(row);
        const state = row.version?.potentialMergeCommit?.state ?? row.mergeable_state;
        const mergeable = verdict("vcsMergeable", { state: pr.state, draft: row.draft, detail: state, mergeable: row.mergeable,
          changes_requested: !!row.participants?.some(p => p.state === "changes_requested") });
        return { ...pr, mergeable, detail: state ?? "unknown" };
      },
      async merge(number, { strategy, sha }) {
        const plan = verdict("vcsMerge", { provider, strategy, gateway: api !== originApi });
        check(plan.status === 200, plan.message, plan.status);
        const path = pathFor(number) + "/merge";
        const result = bb ? await post(path, { merge_strategy: plan.strategy }) :
          origin ? await post(path, { mergeMethod: plan.strategy, expectedHeadSha: sha }) :
          await request(path, "PUT", { merge_method: plan.strategy, sha });
        return { merged: result.merged ?? (result.pullRequest ?? result).state?.toLowerCase() === "merged" };
      },
      listLinks: () => [...links.values()].filter(link => link.repo === id),
      bind({ product, workspace, url }) {
        const target = parseUrl(url);
        const problem = ask("vcsBinding", { product, workspace, protocol: target?.protocol,
          credentials: !!(target?.username || target?.password) });
        check(!problem, problem);
        const link = { repo: id, provider, product, workspace, url: target.href };
        links.set(JSON.stringify([id, product, workspace]), link);
        return link;
      },
    };
  }

  return { connectRepo, listRepos: () => [...repos.values()], repository };
}

async function route(request, vcs, { pathname, searchParams }, options) {
  const { status, kind, id } = verdict("vcsRoute", { method: request.method, path: pathname });
  check(status !== 404, "Unknown endpoint", 404);
  check(status !== 405 || kind, "Method not allowed", 405);
  const post = request.method === "POST";
  const input = post ? await request.json().catch(() => null) : Object.fromEntries(searchParams);
  check(input && typeof input === "object" && !Array.isArray(input), "Expected a JSON object");
  if (kind === "providers") return providers;
  if (kind === "connect") return vcs.connectRepo(input);
  if (kind === "repos") return vcs.listRepos();
  const client = vcs.repository(input.repo);
  if (kind === "bind") return client.bind(input);
  if (kind === "links") return client.listLinks();
  const execute = {
    pulls: client.listPulls, open: client.createPull, pull: () => client.getPull(id),
    reviews: () => client.listReviews(id), review: body => client.submitReview(id, body),
    status: () => client.mergeStatus(id), actions: client.listActions, trigger: client.triggerAction,
    cancel: () => client.cancelAction(decodeURIComponent(id)),
    async merge(body, user) {
      if (user) {
        const { mergeable, sha, base } = await client.mergeStatus(id);
        if (!holds("vcsApproved", { mergeable, sha, base, wanted_sha: body.sha, wanted_base: body.base })) {
          throw new TrustError(409, "approval_invalid");
        }
      }
      return client.merge(id, body);
    },
  }[kind];
  check(execute, "Method not allowed", 405);
  const { action, calls } = verdict("vcsPlan", { kind, repo: input.repo, body: input.body, event: input.event });
  return guarded(request, options, { action, input, calls }, execute);
}

export async function handleVcsRequest(request, vcs, options = {}) {
  try {
    const url = new URL(request.url);
    const data = await route(request, vcs, url, options);
    if (url.pathname === "/api/vcs/providers" || url.pathname === "/api/vcs/cross-links") {
      // Keep legacy arrays and binding objects intact unless the caller opts in.
      const headers = {
        "X-API-Version": metadata.api_version,
        "X-VCS-Capabilities": JSON.stringify(metadata.capabilities),
      };
      if (url.searchParams.get("metadata") === "1") {
        const key = url.pathname === "/api/vcs/providers" ? "providers" :
          request.method === "POST" ? "link" : "links";
        return Response.json({ ...metadata, [key]: data }, { headers });
      }
      return Response.json(data, { headers });
    }
    return Response.json(data);
  } catch (error) {
    if (error instanceof TrustError) return trustFailure(error, request.headers);
    const status = error.status || 502;
    return Response.json({ error: error.status ? error.message : "Provider request failed" }, { status });
  }
}
