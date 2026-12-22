import { guarded, TrustError, trustFailure } from "./trust.mjs";

export const providers = Object.freeze(["github", "bitbucket", "origin"]);
export const products = Object.freeze(["core", "vibe", "bots", "blasto"]);
const originApi = "https://api.cursor.com/v1/origin";

const metadata = {
  api_version: "2026-12",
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
  check(typeof value === "string" && /^[\w.-]+$/.test(value) && !/^\.+$/.test(value), "Invalid path component");
  return value;
}

export function detectProvider(url, api = process.env.ORIGIN_API_URL || originApi) {
  const host = parseUrl(url.replace(/^git@([^:]+):/, "ssh://git@$1/"))?.hostname;
  if (host === "github.com") return "github";
  if (host === "bitbucket.org") return "bitbucket";
  if (["origin.cursor.com", "origin.grok.com", "cursor.com", "grok.com", parseUrl(api)?.hostname].includes(host) && host)
    return "origin";
  throw Object.assign(new Error("Unknown repository host"), { status: 400 });
}

export function normalizeRepo(input, api) {
  if (typeof input === "string") input = { url: input };
  let { provider, owner, name, url } = input;
  if (url) {
    const remote = parseUrl(required(url, "url").replace(/^git@([^:]+):/, "ssh://git@$1/"));
    check(remote && ["https:", "ssh:"].includes(remote.protocol) && !remote.password &&
      (!remote.username || remote.username === "git") && !remote.search && !remote.hash, "Invalid repository URL");
    const detected = detectProvider(remote.href, api);
    check(!provider || provider === detected, "Provider and URL disagree");
    provider = detected;
    const parts = remote.pathname.slice(1).replace(/\/$/, "").replace(/\.git$/, "").split("/");
    if (provider === "origin" && parts.length === 3 && ["git", "codebase"].includes(parts[0])) parts.shift();
    check(parts.length === 2, "Expected owner/repository");
    [owner, name] = parts;
  }
  check(providers.includes(provider), "Unknown provider");
  const fullName = segment(owner) + "/" + segment(name);
  const host = { github: "github.com", bitbucket: "bitbucket.org", origin: "cursor.com/codebase" }[provider];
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
      check(/^[1-9]\d*$/.test(String(number)), "Invalid pull number");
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
        check(["approve", "request_changes", "comment"].includes(event), "Invalid review event");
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
        check(typeof run === "string" && /^(?:[\w-]+|\{[\da-f-]+\})$/i.test(run), "Invalid run ID");
        await post(actionsPath() + (bb ? "" : "/") + encodeURIComponent(run) + (bb ? "/stopPipeline" : "/cancel"));
        return { requested: true };
      },
      async mergeStatus(number) {
        const row = await request(pathFor(number));
        const pr = pull(row);
        const state = row.version?.potentialMergeCommit?.state ?? row.mergeable_state;
        const blocked = pr.state !== "open" || row.draft || ["blocked", "dirty", "merge_conflict"].includes(state) ||
          row.participants?.some(p => p.state === "changes_requested");
        return { ...pr, mergeable: blocked ? false : row.mergeable ?? (state === "prepared" ? true : null),
          detail: state ?? "unknown" };
      },
      async merge(number, { strategy, sha }) {
        check(["merge", "squash", "rebase"].includes(strategy), "Choose a merge strategy");
        check(!(origin && api === originApi && strategy === "rebase"), "Origin does not support rebase", 422);
        const path = pathFor(number) + "/merge";
        const result = bb ? await post(path, { merge_strategy: { merge: "merge_commit", rebase: "rebase_fast_forward", squash: "squash" }[strategy] }) :
          origin ? await post(path, { mergeMethod: strategy, expectedHeadSha: sha }) :
          await request(path, "PUT", { merge_method: strategy, sha });
        return { merged: result.merged ?? (result.pullRequest ?? result).state?.toLowerCase() === "merged" };
      },
      listLinks: () => [...links.values()].filter(link => link.repo === id),
      bind({ product, workspace, url }) {
        check(products.includes(product), "Unknown product");
        required(workspace, "workspace");
        const target = parseUrl(url);
        check(target?.protocol === "https:" && !target.username && !target.password, "Expected HTTPS workspace URL");
        const link = { repo: id, provider, product, workspace, url: target.href };
        links.set(JSON.stringify([id, product, workspace]), link);
        return link;
      },
    };
  }

  return { connectRepo, listRepos: () => [...repos.values()], repository };
}

async function route(request, vcs, { pathname, searchParams }, options) {
  const match = /^\/api\/vcs\/(providers|repos|pulls|actions|cross-links)(?:\/([^/]+)(?:\/(reviews|merge-status|merge|cancel))?)?$/.exec(pathname);
  check(match, "Unknown endpoint", 404);
  const [, resource, id, operation] = match;
  const post = request.method === "POST";
  check(post || request.method === "GET", "Method not allowed", 405);
  const input = post ? await request.json().catch(() => null) : Object.fromEntries(searchParams);
  check(input && typeof input === "object" && !Array.isArray(input), "Expected a JSON object");
  if (!id && resource === "providers" && !post) return providers;
  if (!id && resource === "repos") return post ? vcs.connectRepo(input) : vcs.listRepos();
  const client = vcs.repository(input.repo);
  const run = (action, execute, calls = 1) =>
    guarded(request, options, { action, input, calls }, execute);
  const read = (execute, calls) => run("connector.read", execute, calls);
  if (!id) {
    if (resource === "pulls") return post ? run("connector.invoke", client.createPull) : read(client.listPulls);
    if (resource === "actions") return post ? run("connector.invoke", client.triggerAction) : read(client.listActions);
    if (resource === "cross-links") return post ? client.bind(input) : client.listLinks();
  }
  if (resource === "pulls" && id) {
    if (!operation && !post) return read(() => client.getPull(id));
    if (operation === "reviews") return post ? run("vcs.review", body => client.submitReview(id, body),
      input.repo.startsWith("bitbucket:") && input.body && input.event && input.event !== "comment" ? 2 : 1)
      : read(() => client.listReviews(id), 2);
    if (operation === "merge-status" && !post) return read(() => client.mergeStatus(id));
    if (operation === "merge" && post) return run(input.repo.startsWith("github:") ? "github.merge" : "connector.invoke",
      async (body, user) => {
        if (user) {
          const current = await client.mergeStatus(id);
          if (!current.mergeable || !current.sha || current.sha !== body.sha || current.base !== body.base)
            throw new TrustError(409, "approval_invalid");
        }
        return client.merge(id, body);
      }, 2);
  }
  if (resource === "actions" && operation === "cancel" && post)
    return run("connector.invoke", () => client.cancelAction(decodeURIComponent(id)));
  check(false, "Method not allowed", 405);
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
