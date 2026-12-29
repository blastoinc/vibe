// Runtime bridge for Blasto coding-job classification and archive policy. Policy lives in coding.blasto.
import { invoke } from "./blasto-runtime.mjs";

const text = value => typeof value === "string" ? value : "";
const list = value => Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
const batchSize = 1024;

function facts(job) {
  const row = job && typeof job === "object" ? job : {};
  const source = row.source?.kind ?? row.source ?? row.metadata?.source ?? row.metadata?.kind;
  return {
    title: text(row.title),
    prompt: text(row.prompt).slice(0, 512),
    kind: text(row.kind),
    work_type: text(row.work_type),
    mode: text(row.mode),
    bot_id: text(row.bot_id),
    source: text(source),
    labels: [...list(row.labels), ...list(row.tags), ...list(row.review?.labels)].slice(0, batchSize),
    status: text(row.status),
  };
}

function view(jobs) {
  const keep = [];
  const counts = {};
  for (let index = 0; index < jobs.length; index += batchSize) {
    const result = JSON.parse(invoke("codingView", JSON.stringify(jobs.slice(index, index + batchSize).map(facts))));
    keep.push(...result.keep);
    for (const row of result.counts) counts[row.status] = (counts[row.status] ?? 0) + row.count;
  }
  return { keep, counts };
}

export function botsChatJob(job) {
  return invoke("botsChatJob", JSON.stringify(facts(job))) === "true";
}

export function codingJobs(jobs) {
  const rows = Array.isArray(jobs) ? jobs : [];
  const { keep } = view(rows);
  return rows.filter((_, index) => keep[index]);
}

export function jobCounts(jobs) {
  return view(Array.isArray(jobs) ? jobs : []).counts;
}

export function jobListed(archived, includeArchived = false) {
  return invoke("jobListed", JSON.stringify({ archived: archived === true, includeArchived: includeArchived === true })) === "true";
}

export function jobsListed(rows) {
  const facts = Array.isArray(rows) ? rows.map(row => ({
    archived: row?.archived === true, includeArchived: row?.includeArchived === true,
  })) : [];
  const listed = [];
  for (let index = 0; index < facts.length; index += batchSize) {
    listed.push(...JSON.parse(invoke("jobsListed", JSON.stringify(facts.slice(index, index + batchSize)))));
  }
  return listed;
}

/** The session that the coding page opens first, or undefined. The winner of each batch joins the next one. */
export function openingJob(jobs) {
  let best;
  const rows = Array.isArray(jobs) ? jobs.filter(job => job && typeof job === "object") : [];
  for (let index = 0; index < rows.length; index += batchSize) {
    const batch = [...(best ? [best] : []), ...rows.slice(index, index + batchSize)];
    const place = Number(invoke("openingJob", JSON.stringify(batch.map(job => ({ hidden: !!job.review?.trashed || !!job.archived_at,
      id: String(jobId(job)), newest: String((Array.isArray(job.chat_jobs) && job.chat_jobs.at(-1)) || ""),
      active: Date.parse(job.updated_at) || Date.parse(job.created_at) || 0 })))));
    best = batch[place];
  }
  return best;
}

/** The tags of one session after adding and removing names. Blasto checks them. */
export function jobTags(input) {
  const names = value => Array.isArray(value) ? value.filter(item => typeof item === "string").slice(0, 100) : [];
  return JSON.parse(invoke("jobTags", JSON.stringify({ current: names(input?.current), add: names(input?.add), remove: names(input?.remove) })));
}

/** The tags of the next turn of a session, from its own, if any, and those of the turn before it. */
export function nextTags(own, previous) {
  return JSON.parse(invoke("nextTags", JSON.stringify({ tagged: !!own, own: own ?? [], previous: previous ?? [] })));
}

/** Which jobs of a session are its turns, its name and the turn that stands for it. */
export function sessionTurns(rows) {
  const line = value => text(value).trim().slice(0, 200).toWellFormed();
  return JSON.parse(invoke("sessionTurns", JSON.stringify(rows.map(({ id, gone, title, prompt }) =>
    ({ id, gone: !!gone, title: line(title), prompt: line(prompt) })))));
}

export function jobLifecycle(input) {
  return JSON.parse(invoke("jobLifecycle", JSON.stringify({
    method: typeof input?.method === "string" ? input.method : "",
    section: typeof input?.section === "string" ? input.section : "",
    archived: input?.archived === true,
    includeArchived: input?.includeArchived === true,
    canWrite: input?.canWrite === true,
  })));
}

export function includeArchived(value) {
  return invoke("includeArchived", typeof value === "string" ? value : "") === "true";
}

const jobId = job => job?.task_id || job?.id || "";

export function stampJobs(jobs, archived = {}, scope = "default", includeArchived = false, tags = {}) {
  const rows = Array.isArray(jobs) ? jobs : [];
  const stamps = rows.map(job => archived[scope + "/" + jobId(job)] ?? null);
  const listed = jobsListed(stamps.map(archived_at => ({ archived: !!archived_at, includeArchived: includeArchived === true })));
  return rows.flatMap((job, index) => listed[index] ? [{ ...job, archived_at: stamps[index], user_tags: tags[scope + "/" + jobId(job)] ?? [] }] : []);
}

export function codingView(data, archived = {}, scope = "default", showArchived = false, tags = {}) {
  if (!data || !Array.isArray(data.jobs)) return data;
  const { keep } = view(data.jobs);
  const coding = data.jobs.filter((_, index) => keep[index]);
  const jobs = stampJobs(coding, archived, scope, showArchived, tags);
  return { ...data, jobs, counts: jobCounts(stampJobs(coding, archived, scope, false)) };
}
