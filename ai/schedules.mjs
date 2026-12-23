import { checkWrite, coreRequest, discoverCore, guarded, TrustError } from "./trust.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import { t } from "../website/public/vibe/i18n.mjs";

const base = "/api/v1/schedules";
const pageSize = 10;
const record = value => value && typeof value === "object" && !Array.isArray(value);
const validId = id => typeof id === "string" && /^[\w-][\w.-]*$/.test(id);
const success = fields => ({ ok: true, api_version: "v1", ...fields });

function requireInput(valid) {
  if (!valid) throw new TrustError(400, "invalid_request");
}

export function repository(value) {
  requireInput(typeof value === "string" && /^[\w.-]+\/[\w.-]+$/.test(value.trim()) &&
    !value.includes("..") && !value.trim().split("/").includes("."));
  return value.trim();
}

function scheduleInput(body, project, previous, lang) {
  const { preset, name, trigger } = body;
  if (preset !== undefined) requireInput(!previous && preset === "daily_bug_review");
  if (name !== undefined) requireInput(typeof name === "string" && name.trim());
  if (trigger !== undefined) requireInput(record(trigger));
  const input = {};
  if (name !== undefined || preset) input.name = name ?? t("schedules.bugs", lang);
  if (trigger !== undefined || preset) {
    input.trigger = trigger ?? { kind: "daily", time: "09:00", timezone: body.timezone ?? "UTC" };
  }
  if (!previous || ["prompt", "task", "repo"].some(key => key in body)) {
    const task = typeof body.task === "string" ? { prompt: body.task } : body.task;
    requireInput(task === undefined || record(task));
    // Core replaces the whole task on PATCH. Keep existing routing when editing the prompt.
    const saved = preset ? { kind: "research", prompt: t("schedules.bugPrompt", lang) } : { ...previous?.task };
    for (const key of ["prompt", "title", "kind", "repo", "provider", "model", "labels"]) {
      if (task && key in task) saved[key] = task[key];
    }
    if ("prompt" in body) saved.prompt = body.prompt;
    requireInput(typeof saved.prompt === "string" && saved.prompt.trim());
    const repo = ("repo" in body ? body.repo : saved.repo) ?? project.repo;
    requireInput(!preset || repo);
    input.task = { ...saved, repo: repo == null ? null : repository(repo) };
    input.source = { kind: "vibe", vibe_project_id: project.id };
    if (input.task.repo) input.source.repo = input.task.repo;
  }
  requireInput(previous ? Object.keys(input).length : record(input.trigger));
  return input;
}

function coreClient(options, userId) {
  const token = (options.env ?? process.env).CORE_API_TOKEN;
  if (!token?.trim()) throw new TrustError(503);
  async function request(path, method = "GET", body) {
    const response = await coreRequest(options, path, { userId, token, method, body });
    const data = await response.json().catch(() => null);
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
    if (!validId(run.job_id)) return run;
    // Job reports are read on demand. Never expose the raw job, prompt, logs or patch.
    const query = new URLSearchParams({ project: schedule.project });
    const job = await request("/api/jobs/" + run.job_id + "?" + query).catch(error => {
      if (error.status === 402) throw error;
      return null;
    });
    if (!job || job.task_id !== run.job_id || job.schedule_id !== schedule.id ||
        job.schedule_run_id !== run.run_id || job.source_context?.kind !== "vibe" ||
        job.source_context.vibe_project_id !== schedule.source.vibe_project_id ||
        (job.owner_user_id != null && job.owner_user_id !== userId)) {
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
  if (!user.verified || typeof user.email !== "string" ||
      !/^[!-~]{1,128}$/.test(user.email) || /[/\\]|\.\./.test(user.email)) {
    throw new TrustError(403, "forbidden");
  }
  const get = method === "GET";
  if (!get) {
    checkWrite(headers, options.env ?? process.env);
    if (headers.get("x-blasto-surface") === "carplay" || body.surface === "carplay") {
      throw new TrustError(403, "carplay_forbidden");
    }
  }
  const global = url.pathname === "/api/schedules";
  const match = /^\/api\/projects\/([^/]+)\/schedules(?:\/([^/]+)(?:\/(pause|resume|run|runs))?)?$/.exec(url.pathname);
  const [, projectKey, id, action] = match ?? [];
  const methods = global ? ["GET"] : !id ? ["GET", "POST"] :
    !action ? ["PATCH", "DELETE"] : [action === "runs" ? "GET" : "POST"];
  if ((!global && !match) || (id && !validId(id)) || !methods.includes(method)) {
    throw new TrustError(404, "not_found");
  }
  const projectId = global ? url.searchParams.get("project_id") : decodeURIComponent(projectKey);
  function projectAccess() {
    const project = projects().find(p => p.id === projectId);
    if (!project) throw new TrustError(404, "not_found");
    if (!get && !["editor", "admin"].includes(project.role)) throw new TrustError(403, "forbidden");
    return project;
  }
  if (projectId) projectAccess();
  const discovery = await discoverCore(options);
  if (!discovery.schedules) throw new TrustError(503);
  const { schedules, withFindings } = coreClient(options, user.email);
  const owned = row => row?.owner_user_id === user.email && row.source?.kind === "vibe" &&
    (!projectId || row.source.vibe_project_id === projectId) && validId(row.id);
  if (get && !id) {
    const query = new URLSearchParams({ source_kind: "vibe" });
    if (projectId) query.set("vibe_project_id", projectId);
    const status = url.searchParams.get("status");
    if (status) {
      requireInput(["active", "paused"].includes(status));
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
    requireInput(Number.isSafeInteger(offset) && offset >= 0);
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
