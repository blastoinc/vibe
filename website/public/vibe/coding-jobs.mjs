// Blasto Bots chat turns share the Core default project queue with Vibe coding work.
// Hide those chat jobs from Vibe lists and counters without dropping coding tasks.

const chatTitle = /(?:^|\s)·\s*Chat\s*$/u;
const chatTag = /^(?:bot[-_ ]?chat|bots[-_ ]?chat)$/i;
const looseTag = /^(?:bot|bots|chat)$/i;
const botsSource = /^(?:bot|bots|blasto[-_ ]?bots)$/i;
const botPrompt = /^You are .+\. Role:/i;

const text = value => typeof value === "string" ? value : "";
const list = value => Array.isArray(value) ? value.map(text) : [];

function tagsOf(job) {
  return [...list(job.labels), ...list(job.tags), ...list(job.review?.labels)];
}

function sourceOf(job) {
  return text(job.source?.kind ?? job.source ?? job.metadata?.source ?? job.metadata?.kind);
}

export function botsChatJob(job) {
  if (!job || typeof job !== "object") return false;
  const title = text(job.title);
  const prompt = text(job.prompt);
  const tagged = tagsOf(job).some(tag => chatTag.test(tag.trim()));
  const looselyTagged = tagsOf(job).some(tag => looseTag.test(tag.trim()));
  const titled = chatTitle.test(title) || title === "Chat";
  const fromBots = botsSource.test(sourceOf(job)) || Boolean(job.bot_id);
  const chatWork = job.kind === "chat" || job.work_type === "chat" || job.work_type === "voice" || job.mode === "voice";
  if (titled || job.kind === "chat" || tagged) return true;
  if (looselyTagged && (fromBots || chatWork)) return true;
  if (fromBots && (chatWork || chatTitle.test(title) || botPrompt.test(prompt))) return true;
  return false;
}

export function codingJobs(jobs) {
  return (Array.isArray(jobs) ? jobs : []).filter(job => !botsChatJob(job));
}

export function jobCounts(jobs) {
  const counts = {};
  for (const job of codingJobs(jobs)) {
    if (job?.status) counts[job.status] = (counts[job.status] ?? 0) + 1;
  }
  return counts;
}

export function codingView(data) {
  if (!data || !Array.isArray(data.jobs)) return data;
  const jobs = codingJobs(data.jobs);
  return { ...data, jobs, counts: jobCounts(jobs) };
}
