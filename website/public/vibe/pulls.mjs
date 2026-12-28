// The pull requests attached to a session and their status.
const link = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/i;
const known = ["open", "conflict", "closed", "archived", "merged"];

/** One status word for a pull request. A merged or closed one wins over a stale conflict flag. */
export function pullStatus(pull, job = {}) {
  const raw = String(pull.merge_status ?? pull.status ?? pull.state ?? "").toLowerCase();
  if (pull.merged || raw === "merged") return "merged";
  if (raw === "closed" && (pull.archived || job.archived_at)) return "archived";
  if (raw === "closed") return "closed";
  if (pull.archived || raw === "archived") return "archived";
  if (raw === "conflict" || raw === "conflicting" || pull.mergeable === false || pull.mergeable_state === "dirty") return "conflict";
  if (known.includes(raw)) return raw;
  return raw ? "" : "open";
}

/** The pull requests of a job: the optional prs list plus the single linked one, once each. */
export function sessionPulls(job) {
  const list = Array.isArray(job.prs) ? job.prs.map(item => typeof item === "string" ? { url: item } : item) : [];
  const single = job.pr || (job.pr_unlinked ? "" : job.pr_url);
  const known = job.merge_status ?? { pr: "open", merged: "merged", closed: "closed" }[job.status];
  if (single) list.unshift({ url: single, title: job.pr_title, merge_status: known });
  const found = new Map();
  for (const item of list) {
    const match = link.exec(String(item?.url ?? ""));
    if (!match) continue;
    const url = "https://github.com/" + match[1] + "/pull/" + match[2], key = url.toLowerCase(), first = found.get(key);
    const pull = { url, repo: match[1], number: Number(match[2]), title: item.title ?? "", status: pullStatus(item, job) };
    // The newest turn may not know the status of its pull request. The list does.
    found.set(key, first ? { ...first, title: first.title || pull.title, status: known ? first.status : pull.status } : pull);
  }
  return [...found.values()];
}

/** True while a pull request can still change on GitHub, so the session keeps listening. */
export const pullsChange = job => sessionPulls(job).some(pull => ["open", "conflict", ""].includes(pull.status));
