// Runtime bridge for Blasto coding-job classification. Policy lives in coding.blasto.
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

export function codingView(data) {
  if (!data || !Array.isArray(data.jobs)) return data;
  const { keep, counts } = view(data.jobs);
  return { ...data, jobs: data.jobs.filter((_, index) => keep[index]), counts };
}
