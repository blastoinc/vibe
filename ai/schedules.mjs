import { allows, holds, verdict } from "../blasto/facts.mjs";
import { checkWrite, coreRequest, discoverCore, guarded, jobRoute, safetyOutage, TrustError } from "./trust.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { t } from "../website/public/vibe/i18n.mjs";

const base = "/api/v1/schedules";
const pageSize = 10;
// blasto/schedules.blasto owns the routes, ownership checks and plans.
const record = value => value && typeof value === "object" && !Array.isArray(value);
const success = fields => ({ ok: true, api_version: "v1", ...fields });

function requireInput(valid) {
  if (!valid) throw new TrustError(400, "invalid_request");
}

export function repository(value) {
  requireInput(holds("repositoryName", { value }));
  return value.trim();
}

function scheduleInput(body, project, previous, lang) {
  const { preset, name, trigger } = body;
  const plan = verdict("schedulePlan", { editing: !!previous, preset, name, trigger: record(trigger) ? {} : trigger,
    task: record(body.task) ? {} : body.task, touches_task: ["prompt", "task", "repo"].some(key => key in body) });
  requireInput(plan.ok);
  const input = {};
  if (plan.name) input.name = name ?? t("schedules.bugs", lang);
  if (plan.trigger) {
    input.trigger = trigger ?? { kind: "daily", time: "09:00", timezone: body.timezone ?? "UTC" };
  }
  if (plan.task) {
    const task = typeof body.task === "string" ? { prompt: body.task } : body.task;
    // Core replaces the whole task on PATCH. Keep existing routing when editing the prompt.
    const saved = preset ? { kind: "research", prompt: t("schedules.bugPrompt", lang) } : { ...previous?.task };
    for (const key of ["prompt", "title", "kind", "repo", "provider", "model", "labels"]) {
      if (task && key in task) saved[key] = task[key];
    }
    if ("prompt" in body) saved.prompt = body.prompt;
    const repo = ("repo" in body ? body.repo : saved.repo) ?? project.repo;
    requireInput(holds("scheduleTask", { prompt: saved.prompt, preset: plan.preset, repo: !!repo }));
    input.task = { ...saved, repo: repo == null ? null : repository(repo) };
    input.source = { kind: "vibe", vibe_project_id: project.id };
    if (input.task.repo) input.source.repo = input.task.repo;
  }
  return input;
}

function coreClient(options, userId) {
  const token = (options.env ?? process.env).CORE_API_TOKEN;
  if (!token?.trim()) throw new TrustError(503);
  async function request(path, method = "GET", body, route) {
    const response = await coreRequest(options, path, { userId, token, method, body, route });
    const data = await response.json().catch(() => null);
    if (safetyOutage(response, data)) throw new TrustError(503, "safety_unavailable");
    if (!response.ok) throw new TrustError(response.status, data?.code, data ?? {});
    if (!record(data)) throw new TrustError();
    return data;
  }
  async function schedules(path, method, body) {
    const data = await request(base + path, method, body);
    if (data.api_version !== "v1" || data.ok !== true) throw new TrustError();
    return data;
  }
  async function withFindings(schedule, run) {
    if (!allows("scheduleId", run.job_id)) return run;
    // Job reports are read on demand. Never expose the raw job, prompt, logs or patch.
    const query = new URLSearchParams({ project: schedule.project });
    // The schedule may have been edited since this run, so only the run itself can name its model.
    const job = await request("/api/jobs/" + run.job_id + "?" + query, "GET", undefined, jobRoute(run)).catch(error => {
      if (error.status === 402) throw error;
      return null;
    });
    if (!job || !holds("scheduleReport", { user: userId,
      wanted: { job: run.job_id, schedule: schedule.id, run: run.run_id, project: schedule.source.vibe_project_id },
      job: { job: job.task_id, schedule: job.schedule_id, run: job.schedule_run_id, kind: job.source_context?.kind,
        project: job.source_context?.vibe_project_id, owner: job.owner_user_id } })) {
      return { ...run, job_status: "unavailable" };
    }
    const findings = [job.report, job.findings, job.summary, job.result].find(value => typeof value === "string" && value.trim());
    return { ...run, job_status: job.status, findings };
  }
  return { schedules, withFindings };
}

// The project callback reads current state, including revocations during Core calls.
export async function handleSchedules(request, url, body, options, user, projects) {
  const { method } = request;
  const headers = new Headers(request.headers);
  if (!user) throw new TrustError(401, "unauthorized");
  if (!holds("scheduleUser", { verified: !!user.verified, email: user.email })) throw new TrustError(403, "forbidden");
  const get = method === "GET";
  if (!get) {
    checkWrite(headers, options.env ?? process.env);
    if (headers.get("x-blasto-surface") === "carplay" || body.surface === "carplay") {
      throw new TrustError(403, "carplay_forbidden");
    }
  }
  const { ok, global, project: projectKey, id, action } = verdict("scheduleRoute", { method, path: url.pathname });
  if (!ok) throw new TrustError(404, "not_found");
  const projectId = global ? url.searchParams.get("project_id") : decodeURIComponent(projectKey);
  function projectAccess() {
    const project = projects().find(p => p.id === projectId);
    if (!project) throw new TrustError(404, "not_found");
    if (!get && !holds("roleAllows", { role: project.role, minimum: "editor" })) throw new TrustError(403, "forbidden");
    return project;
  }
  if (projectId) projectAccess();
  const discovery = await discoverCore(options);
  if (!discovery.schedules) throw new TrustError(503);
  const { schedules, withFindings } = coreClient(options, user.email);
  const owned = row => holds("scheduleOwned", { user: user.email, owner: row?.owner_user_id, kind: row?.source?.kind,
    id: row?.id, project: row?.source?.vibe_project_id, wanted: projectId });
  if (get && !id) {
    const query = new URLSearchParams({ source_kind: "vibe" });
    if (projectId) query.set("vibe_project_id", projectId);
    const status = url.searchParams.get("status");
    if (status) {
      requireInput(allows("scheduleStatus", status));
      query.set("status", status);
    }
    const result = await schedules("?" + query);
    if (!Array.isArray(result.schedules)) throw new TrustError();
    const visible = new Set(projects().map(p => p.id));
    const rows = result.schedules.filter(row => owned(row) && visible.has(row.source.vibe_project_id) &&
      (!status || row.status === status));
    if (global) return success({ schedules: rows });
    const recent = rows.filter(row => row.last_run?.schedule_id === row.id)
      .sort((a, b) => Date.parse(b.last_run.started_at) - Date.parse(a.last_run.started_at)).slice(0, pageSize);
    const runs = await Promise.all(recent.map(row => withFindings(row, row.last_run)));
    projectAccess();
    return success({ schedules: rows, runs });
  }

  const path = id ? "/" + id : "";
  const previous = id && (await schedules(path)).schedule;
  if (id && (!owned(previous) || previous.id !== id)) throw new TrustError(404, "not_found");
  if (get) {
    projectAccess();
    const offset = Number(url.searchParams.get("offset") ?? 0);
    requireInput(holds("scheduleOffset", { offset }));
    const { runs } = await schedules(path + "/runs");
    if (!Array.isArray(runs)) throw new TrustError();
    const history = runs.filter(run => run?.schedule_id === id);
    const page = history.slice(offset, offset + pageSize);
    const results = await Promise.all(page.map(run => withFindings(previous, run)));
    projectAccess();
    return success({ runs: results, next_offset: offset + pageSize < history.length ? offset + pageSize : null });
  }

  const project = projectAccess();
  const lang = resolveLanguage({ preferred_language: user.preferred_language, locale: user.locale,
    acceptLanguage: headers.get("accept-language") });
  const input = !id || method === "PATCH" ? scheduleInput(body, project, previous, lang) : {};
  return guarded(request, options, {
    discovery, action: method === "DELETE" ? "data.delete" : "tasks.write",
    input: { ...input, approval_id: body.approval_id }, validate: projectAccess,
  }, async effective => {
    projectAccess();
    const { approval_id, workspace_id, ...payload } = effective;
    const result = await schedules(path + (action ? "/" + action : ""), method,
      method === "DELETE" ? undefined : payload);
    projectAccess();
    if (method === "DELETE") {
      if (result.deleted !== true || result.id !== id) throw new TrustError();
      return success({ deleted: true, id });
    }
    if (!owned(result.schedule) || (id && result.schedule.id !== id)) throw new TrustError();
    if (action === "run" && result.run?.schedule_id !== id) throw new TrustError();
    return success({ schedule: result.schedule, run: result.run });
  });
}
