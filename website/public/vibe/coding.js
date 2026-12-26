import { action, starterChoices } from "./ui.mjs";
import { localizePage, showSuspension, translatedValue } from "./i18n.mjs";
import { localeFor } from "./languages.mjs";
import { formatDateTime, formatTime, localTimeZone } from "./datetime.mjs";
import { guardedFetch, mountTrust } from "./trust.mjs";
import { activitySteps, patchFiles } from "./activity.mjs";
import { markdown } from "./markdown.mjs";
import { enhanceRepoInput, mountRepoPickers } from "./repo-picker.mjs";
import { fillProjectCap, loadLicense, mountTrialBanner } from "./upsell.mjs";

const { copy, lang } = localizePage();
const c = (key, values) => copy("coding." + key, values);
const number = new Intl.NumberFormat(localeFor(lang), { maximumFractionDigits: 1 }).format;
const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const join = (...parts) => parts.flat().filter(Boolean).join(" · ");
const list = value => value.split(",").map(item => item.trim()).filter(Boolean);
const encode = encodeURIComponent;
const pick = (key, names, fallback) => names.includes(key) ? c(key) : fallback;

const params = new URLSearchParams(location.search);
const stored = key => { try { return localStorage.getItem("vibe.coding." + key); } catch { return null; } };
const remember = (key, value) => { try { localStorage.setItem("vibe.coding." + key, value); } catch { /* Storage disabled */ } };
const project = params.get("project") || stored("project") || "default";

// ui.mjs sets this before the page starts. Controls marked data-extra are hidden but stay wired.
const minimal = document.documentElement.hasAttribute("data-vibe-minimal");
const chatPages = ["work", "input", "review"];
let page = "work", sequence = 0, inspection = 0, saving = false;
let state = { jobs: [], nodes: [], counts: {}, provider_metrics: {} };
let starters = [], scan = 0;
let current, providers = {}, paused, selected = "", shownJob = "", offline = false, drafting = false, showArchived = false;
let pendingDelete = "";
// Jobs whose details Core Safety blocked. Live updates skip them until someone opens one again or changes something.
const blocked = new Set();
// The account's choice for messages sent while a task runs. The saved copy covers a failed load.
let sendMode = stored("chat_send_mode") === "steer" ? "steer" : "queue";

function node(tag, props = {}, ...children) {
  const item = document.createElement(tag);
  const { dataset, ...rest } = props;
  Object.assign(item, rest);
  Object.assign(item.dataset, dataset);
  item.append(...children.filter(child => child !== null && child !== undefined && child !== ""));
  return item;
}
const row = (...children) => node("div", { className: "row" }, ...children);
const badge = (text, status) => node("span", { className: "badge", dataset: status ? { status } : {} }, text);
const option = (text, value = text) => new Option(text, value);

async function api(path, body, method = body ? "POST" : "GET") {
  const url = new URL("/api/coding/" + path, location.origin);
  if (!/^(?:v1\/|trust\/|projects|status|migrate|preferences)/.test(path) || path === "projects" && method === "GET") {
    url.searchParams.set("project", project);
  }
  let response;
  try {
    response = await guardedFetch(url, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  } catch (error) {
    if (error.trust) throw error;
    throw Object.assign(Error(c(body ? "error.unconfirmed" : "error.core_unavailable")), { code: body ? "unconfirmed" : "core_unavailable" });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const text = translatedValue("trust." + data.code, lang, data.error || c("error.unavailable"));
    throw Object.assign(Error(translatedValue("coding.error." + data.code, lang, text)),
      { status: response.status, code: data.code, data });
  }
  // A new turn or any other change can make blocked details readable again.
  if (method !== "GET") blocked.clear();
  return data;
}

function show(box, error) {
  if (!showSuspension(box, error.data, lang)) box.textContent = error.message;
}
// Runs one action, shows its error next to the open dialog or at the top, and re-enables the control.
async function run(control, task, question) {
  if (question && !confirm(question)) return;
  const box = control?.closest("dialog")?.querySelector("[role=alert]") ?? $("error");
  box.textContent = "";
  if (control?.matches("button")) return action(control, task, {
    // Use the existing alert. Retrying here must go through confirmation and validation again.
    errorBox: document.createElement("div"), statusStrip: $("counts"), onError: error => show(box, error),
  });
  if (control) control.disabled = true;
  try { await task(); } catch (error) { show(box, error); }
  finally { if (control) control.disabled = false; }
}
function button(text, task, className = "", question) {
  const item = node("button", { type: "button", className }, text);
  item.onclick = () => run(item, task, question);
  return item;
}
const click = (id, task, question) => { $(id).onclick = event => run(event.currentTarget, task, question); };
function submit(form, task) {
  form.onsubmit = event => {
    event.preventDefault();
    run(event.submitter ?? form.querySelector("button.primary, button"), task);
  };
}
function copyButton(id, text) {
  click(id, async () => {
    await navigator.clipboard.writeText(text);
    BlastoUI.toast(c("copied"), { kind: "success" });
  });
}
for (const item of all("dialog button[value=close]")) item.onclick = () => item.closest("dialog").close();
function openForm(id) {
  const form = $(id).querySelector("form");
  form.reset();
  $(id).querySelector("[role=alert]").textContent = "";
  $(id).showModal();
  return form;
}

// Projects
function modelNames(info) {
  const served = info.type === "model_server" ? state.nodes.filter(item => item.role === "model_server").flatMap(item => item.models) : [];
  const family = info.type === "claude" ? ["opus", "sonnet", "haiku"] : [];
  return [...new Set([info.model, ...served, ...family].filter(Boolean))];
}
// The composer offers every model in one menu. Rebuild it only when the choices change.
function modelMenu() {
  const box = $("workPick"), old = box.querySelector("select");
  const choices = Object.entries(providers).map(([name, info]) => [name, modelNames(info)]);
  const automatic = current?.model || current?.provider || c("automatic");
  const key = JSON.stringify([automatic, choices]);
  if (box.dataset.key === key || (old && old === document.activeElement)) return;
  box.dataset.key = key;
  const menu = node("select", { ariaLabel: c("model") }, option(automatic, ""), ...choices.map(([name, models]) =>
    node("optgroup", { label: name }, ...(models.length ? models : [null]).map(model =>
      option(model ?? name, JSON.stringify({ provider: name, model }))))));
  menu.value = old?.value ?? "";
  if (menu.selectedIndex < 0) menu.value = "";
  box.replaceChildren(menu);
}
function picker(id, blank, chosen = {}) {
  const names = [...new Set([...Object.keys(providers), chosen.provider].filter(Boolean))];
  const provider = node("select", { ariaLabel: c("provider") }, option(blank, ""), ...names.map(name => option(name)));
  const options = node("datalist", { id: id + "Models" });
  const model = node("input", { ariaLabel: c("model") });
  model.setAttribute("list", options.id);
  const update = () => {
    const info = providers[provider.value] ?? {};
    model.disabled = !provider.value;
    model.placeholder = provider.value && info.model ? c("model_default", { model: info.model }) : c("model");
    options.replaceChildren(...modelNames(info).map(name => option(name)));
  };
  provider.value = chosen.provider ?? "";
  model.value = chosen.model ?? "";
  provider.onchange = () => { model.value = ""; update(); };
  model.onfocus = update;
  update();
  $(id).replaceChildren(provider, model, options);
}
function picked(id) {
  const [provider, model] = $(id).children;
  if (!model) return provider?.value ? JSON.parse(provider.value) : { provider: null, model: null };
  return { provider: provider.value || null, model: model.value.trim() || null };
}
function openProject(id) {
  remember("project", id);
  const home = location.pathname.endsWith("/coding.html") ? "/vibe/coding.html" : "/vibe/";
  location.assign(home + "?project=" + encode(id));
}
let licenseStatus = null;
async function migrateArchivedProjects() {
  let ids = [];
  try { ids = JSON.parse(localStorage.getItem("vibe.coding.archived") || "[]"); } catch { ids = []; }
  if (!Array.isArray(ids) || !ids.length) return;
  for (const id of ids) {
    try { await api("projects/" + encode(id) + "/archive", {}); } catch { /* Keep going. */ }
  }
  try { localStorage.removeItem("vibe.coding.archived"); } catch { /* Storage disabled */ }
}
$("projects").onchange = event => openProject(event.target.value);

async function loadProjects(data) {
  data ??= await api("projects?include_archived=1");
  starters = data.starter_presets ?? [];
  providers = data.providers ?? providers;
  const visible = data.projects.filter(item => !item.archived_at || item.id === project);
  current = visible.find(item => item.id === project);
  if (!current && visible.length) return openProject(visible[0].id);
  $("projects").replaceChildren(...visible.map(item => option(item.name, item.id)));
  $("projects").value = project;
  $("editProject").disabled = !current;
  const own = [current?.provider, current?.model].filter(Boolean).join(" / ");
  if (minimal) modelMenu();
  else picker("workPick", own ? c("project_default", { model: own }) : c("automatic"));
  $("github").replaceChildren(...(current?.repos ?? []).map(repo => node("a", { href: "https://github.com/" + repo,
    target: "_blank", rel: "noopener noreferrer" }, repo + " ↗")));
  const key = "vibe.starter." + project;
  const spec = $("spec");
  let starter;
  try {
    if (!spec.value) starter = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
  } catch { /* Storage disabled */ }
  if (!spec.value) spec.value = starter ?? current?.tasks_url ?? "";
  updateComposer();
  showRepos(current?.repos ?? []);
}
function showRepos(repos) {
  const names = current?.repos.length ? repos : ["", ...repos];
  const repoPicker = enhanceRepoInput($("repo"), {
    compact: true, allowEmpty: !current?.repos.length, ariaLabel: c("target_repository"),
    project: () => project, accountId: () => $("githubAccount").value,
    onChange: () => {
      remember("repo." + project, $("repo").value);
      repositoryStatus();
    },
  });
  repoPicker.setRepos(current?.repos ?? []);
  const saved = stored("repo." + project);
  repoPicker.value = names.includes(saved) ? saved : current?.primary_repo ?? "";
  repositoryStatus();
}

async function repositoryStatus() {
  if (minimal) return;
  const request = ++scan, repo = $("repo").value, box = $("repoStatus");
  box.replaceChildren();
  const data = await api("repository-status?repo=" + encode(repo)).catch(() => ({}));
  if (request !== scan) return;
  const status = data.spec_status ?? "unknown";
  box.append(badge(c("spec_" + status)));
  if (data.blasto_status === "present") box.append(badge(c("blasto_present")));
  if (data.action) {
    const start = button(c("job_" + status), async () => {
      await api("tasks/submit", { spec: data.action, repo, ...picked("workPick") });
      BlastoUI.toast(c("job_queued"), { kind: "success" });
      await refresh();
    });
    if (status === "missing") start.title = c("lock_routes");
    box.append(start);
  }
  if (data.rules) box.append(button(c("write_rules"), () => {
    $("spec").value = [data.rules, $("spec").value].filter(Boolean).join("\n");
    $("spec").focus();
  }));
}

const github = () => $("githubAccount").value ? { account_id: $("githubAccount").value } : {};
const githubQuery = () => $("githubAccount").value ? "account_id=" + encode($("githubAccount").value) : "";
async function loadGitHub() {
  const { accounts } = await api("connections");
  const select = $("githubAccount"), saved = stored("github." + project);
  select.replaceChildren(...accounts.map(item => option(item.account_label || "GitHub", item.id)));
  select.value = (accounts.find(item => item.id === saved) ?? accounts.find(item => item.is_default) ?? accounts[0])?.id ?? "";
  select.hidden = accounts.length < 2;
  if (accounts.length) await loadRepos();
}
// The picker may have asked before the account was known, so it asks again.
async function loadRepos() {
  if (!$("repo").repoPicker) showRepos(current?.repos ?? []);
  const names = await $("repo").repoPicker.reload();
  if (names && !current?.repos.length) showRepos(names);
}
$("githubAccount").onchange = event => run(event.target, async () => {
  remember("github." + project, $("githubAccount").value);
  await loadRepos();
});

async function projectForm(record) {
  const form = openForm("projectDialog"), fields = form.elements;
  form.querySelector("h2").textContent = c(record ? "edit_project" : "new_project");
  fields.id.disabled = !!record;
  starterChoices(form, record ? [] : starters, lang);
  fields.repos.required = !record || record.id !== "default";
  const repoPicker = enhanceRepoInput(fields.repos, { multiple: true, project: () => project });
  if (record) {
    for (const key of ["id", "name", "tasks_url", "max_active_tasks"]) fields[key].value = record[key] ?? "";
    repoPicker.value = [record.primary_repo, ...record.repos.filter(repo => repo !== record.primary_repo)].filter(Boolean).join(", ");
  } else repoPicker.value = "";
  picker("projectPick", c("automatic"), record);
  submit(form, async () => {
    const repos = list(fields.repos.value);
    const body = { name: fields.name.value, repos, primary_repo: repos[0] ?? null, tasks_url: fields.tasks_url.value || null,
      max_active_tasks: Number(fields.max_active_tasks.value) || null, ...picked("projectPick") };
    if (record) {
      await api("projects/" + record.id, body, "PUT");
      $("projectDialog").close();
      await loadProjects();
    } else {
      const created = await api("projects", { ...body, id: fields.id.value, starter_preset: fields.starter_preset?.value });
      if (created.starter_brief) {
        try { sessionStorage.setItem("vibe.starter." + created.id, created.starter_brief); } catch { /* Storage disabled */ }
      }
      openProject(created.id);
    }
  });
  if (!record) {
    licenseStatus ??= await loadLicense();
    const listed = await api("projects?include_archived=1").catch(() => ({ projects: [] }));
    fillProjectCap($("projectCap"), licenseStatus, lang, {
      active: (listed.projects || []).filter(item => !item.archived_at).length,
      currentId: project,
      onArchive: async id => {
        try {
          await api("projects/" + encode(id) + "/archive", {});
          $("projectDialog").close();
          await loadProjects();
        } catch (error) { form.querySelector("[role=alert]").textContent = error.message; }
      },
    });
  } else $("projectCap").hidden = true;
}
click("newProject", async () => projectForm());
click("editProject", async () => projectForm(current));

// New work
// The focused composer also answers a question, adds to a waiting task and steers or queues while one runs.
// A finished or empty session starts a new one.
function replyTo() {
  const job = minimal && selected && inspected?.task_id === selected ? inspected : null;
  if (job?.archived_at) return;
  return { needs_human: "answer", waiting: "append", running: sendMode, paused: "steer", stopped: "steer" }[job?.status];
}
const otherMode = () => sendMode === "queue" ? "steer" : "queue";
function updateComposer() {
  const box = $("spec"), reply = replyTo();
  if (minimal) box.placeholder = c(reply === "answer" ? "your_answer" : reply === "append" ? "add_instructions" : reply ? "add_message" : selected ? "describe_next" : "describe_change");
  if (!CSS.supports("field-sizing", "content")) {
    box.style.height = "auto";
    box.style.height = box.scrollHeight + "px";
  }
  const running = minimal && inspected?.task_id === selected && inspected?.status === "running", typed = !!box.value.trim();
  $("stop").hidden = !running || typed;
  $("send").hidden = running && !typed;
  const choosing = running && !!reply;
  $("sendMode").hidden = !choosing;
  $("sendMode").value = sendMode;
  $("sendOther").hidden = !choosing || !typed;
  $("sendOther").textContent = c(otherMode());
  $("send").ariaLabel = $("send").title = c(choosing ? sendMode : "send");
}
function setSendMode(mode) {
  sendMode = mode;
  remember("chat_send_mode", mode);
  updateComposer();
}
const loadSendMode = async () => setSendMode((await api("preferences")).chat_send_mode);
$("sendMode").onchange = event => run(event.target, async () => {
  const previous = sendMode;
  setSendMode(event.target.value);
  try { await api("preferences", { chat_send_mode: sendMode }, "PUT"); }
  catch (error) { setSendMode(previous); throw error; }
});
// Shows the short state while a steering request runs. Refreshing then replaces it with the task's own state.
async function steering(task) {
  $("state").hidden = false;
  $("state").textContent = c("steering");
  shownJob.text = "";
  try { await task(); }
  catch (error) {
    inspect().catch(() => {});
    throw error;
  }
}
async function reply(kind) {
  const box = $("spec"), id = selected, text = box.value.trim();
  if (!text) return;
  const send = () => ["queue", "steer"].includes(kind) ? api("jobs/" + id + "/messages", { text, mode: kind })
    : api("jobs/" + id + "/" + kind, kind === "answer" ? { answer: text } : { text });
  box.readOnly = true;
  try { await (kind === "steer" ? steering(send) : send()); }
  finally { box.readOnly = false; }
  box.value = "";
  updateComposer();
  await refresh();
}
$("sendOther").onclick = event => run(event.currentTarget, () => reply(otherMode()));
$("spec").addEventListener("input", updateComposer);
$("spec").addEventListener("keydown", event => {
  // On touch keyboards Enter adds a line, as people expect there.
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || matchMedia("(pointer: coarse)").matches) return;
  event.preventDefault();
  if ($("spec").value.trim() && !$("send").disabled) $("submit").requestSubmit($("send"));
});
$("stop").onclick = event => {
  const id = selected;
  run(event.currentTarget, async () => {
    await api("jobs/" + id + "/stop", {});
    await refresh();
  }, c("confirm_interrupt", { id: titleOf(inspected) }));
};
submit($("submit"), async () => {
  const status = $("queueStatus"), spec = $("spec").value.trim();
  status.textContent = "";
  if (!spec) return;
  const kind = replyTo();
  if (kind) return reply(kind);
  const repo = $("repo").value, choice = picked("workPick");
  let body = { spec, kind: $("kind").value, work_type: $("workType").value, repo, ...choice };
  if (/^[[{]/.test(spec)) {
    let value;
    try { value = JSON.parse(spec); } catch { /* Plain text can start with a bracket. */ }
    if (value) {
      const { tasks = Array.isArray(value) ? value : [value], serial, depends_on } = value;
      body = { tasks, serial, depends_on, repo, ...choice };
      if (!value.tasks) delete body.depends_on;
    }
  }
  const ids = list($("dependsOn").value);
  if (ids.length) {
    if (body.depends_on !== undefined && !Array.isArray(body.depends_on)) throw Error(c("depends_on_list"));
    body.depends_on = [...new Set([...body.depends_on ?? [], ...ids])];
  }
  if ($("serial").checked) {
    if (!body.tasks) throw Error(c("paste_a_json_task_array"));
    body.serial = true;
  }
  let queued;
  $("spec").readOnly = true;
  try {
    const { task_ids, routes } = await api("tasks/submit", body);
    status.className = "good";
    status.textContent = join(c("queued_count", { count: number(task_ids.length) }), routes?.length === 1 && routeText(routes[0]));
    queued = task_ids[0];
    if (!minimal) BlastoUI.toast(status.textContent, { kind: "success" });
    $("spec").value = $("dependsOn").value = "";
    $("serial").checked = false;
  } catch (error) {
    if (error.code === "conflict") throw Error(c("duplicate_task_id"));
    if (error.code === "invalid_request") throw Error(c("could_not_queue_work"));
    throw error;
  } finally { $("spec").readOnly = false; }
  // A new session belongs in the active list, including when the composer started it from Archived.
  if (showArchived) {
    showArchived = false;
    $("archivedToggle").setAttribute("aria-pressed", "false");
  }
  await refresh();
  // Open the session that just started.
  const job = minimal && state.jobs.find(item => [item.task_id, item.id].includes(queued));
  if (job) select(job.task_id);
  updateComposer();
});

// Jobs
const statuses = ["running", "waiting", "needs_human", "review", "completed", "blocked", "paused", "stopped",
  "validated", "pr", "merged", "closed", "pushed"];
const statusText = job => job.review?.cleared ? c("cleared") : statuses.includes(job.status) ? c("status." + job.status) : job.status;
const workTypes = ["ui_ux", "backend_code", "quick_edit", "review_analysis", "chat", "voice"];
const routeText = route => route?.model ? join(route.model, route.family, route.speed, pick(route.work_type, workTypes)) : "";
// What ran the task, or what it resolved to before a result, with its family and speed.
function modelText(job) {
  const route = job.resolved ?? {};
  const [provider, model] = job.result_provider ? [job.result_provider, job.result_model] : [job.provider, route.model || job.model];
  return join([provider, model].filter(Boolean).join(" / "), route.model !== model && route.model, route.family, route.speed);
}
// A task without a title is named after the first line of its prompt.
const titleOf = job => (job.title !== job.task_id && job.title) || job.prompt?.trim().split("\n")[0].slice(0, 80) || job.task_id;
const kindText = kind => c({ research: "memo", plan: "plan" }[kind] ?? "code");
const reviewView = job => job.review.trashed ? "trash" : job.review.cleared ? "cleared" : "ready";
const taskActions = { waiting: ["pause", "stop"], running: ["pause", "stop"], paused: ["resume", "stop"], stopped: ["resume"], needs_human: ["stop"] };
const matches = (job, query) => !query || [job.task_id, job.title, job.prompt, job.repo, job.provider, job.result_provider, job.stream,
  job.review?.folder, ...job.review?.labels ?? []].some(value => value?.toLowerCase().includes(query));

let view = "ready", shown = [], listed = "", noticeTimer, inspected, filter = "all";
const checked = new Map();
const activeStatus = status => ["running", "waiting", "paused", "blocked"].includes(status);
const doneStatus = status => ["completed", "validated", "merged", "closed", "pushed"].includes(status);
const sorts = ["recent", "created", "oldest", "name"];
let sort = sorts.includes(stored("sort")) ? stored("sort") : "recent";
$("sort").value = sort;
$("sort").onchange = event => {
  sort = event.target.value;
  remember("sort", sort);
  run(event.target, renderJobs);
};
function sortJobs(jobs, order) {
  const created = job => Date.parse(job.created_at) || 0, active = job => Date.parse(job.updated_at) || created(job);
  // Core lists new jobs last, which decides between equal or missing dates.
  const latest = [...jobs].reverse();
  if (order === "name") return [...jobs].sort((a, b) => titleOf(a).localeCompare(titleOf(b), lang, { sensitivity: "base", numeric: true }));
  if (order === "oldest") return [...jobs].sort((a, b) => created(a) - created(b));
  if (order === "created") return latest.sort((a, b) => created(b) - created(a));
  return latest.sort((a, b) => active(b) - active(a));
}

function renderJobs() {
  const query = $("search").value.trim().toLowerCase(), previous = shown.findIndex(job => job.task_id === selected);
  const reviewing = page === "review";
  if (reviewing) shown = reviewList(query);
  else shown = state.jobs.filter(job => !job.review?.trashed && Boolean(job.archived_at) === showArchived
    && (page !== "input" || job.status === "needs_human") && matches(job, query)
    && (filter === "all" || filter === "input" || filter === "review" || (filter === "active" && activeStatus(job.status))
      || (filter === "done" && doneStatus(job.status))));
  shown = sortJobs(shown, sort);
  const fleet = new Map(state.jobs.filter(job => job.id).map(job => [job.id, job]));
  $("taskIds").replaceChildren(...Array.from(fleet, ([id, job]) => option((job.title || job.prompt).slice(0, 60), id)));
  const rows = shown.map(job => {
    const waiting = job.status === "waiting" ? (job.depends_on ?? []).filter(id => !["review", "completed"].includes(fleet.get(id)?.status)) : [];
    return { id: job.task_id, version: job.review?.version, title: titleOf(job), status: job.status, text: statusText(job),
      detail: join(job.title && job.title !== job.task_id && job.task_id, reviewing ? kindText(job.kind) : job.node_id || job.provider || job.stream,
        !reviewing && routeText(job.resolved), waiting.length && c("waiting_for", { ids: waiting.join(", ") })),
      snippet: reviewing ? job.prompt : "", tags: reviewing ? [job.review.folder, ...job.review.labels].filter(Boolean) : [] };
  });
  const key = JSON.stringify([page, view, filter, showArchived, rows]);
  if (key !== listed) {
    listed = key;
    if (!rows.length) $("jobs").textContent = reviewing ? c(query || $("folder").value || $("label").value ? "no_matching_work" : "empty." + view)
      : c(showArchived ? "no_archived" : minimal ? "no_sessions" : "no_jobs_here_yet");
    else $("jobs").replaceChildren(...rows.map(jobRow));
  }
  if (!shown.some(job => job.task_id === selected)) {
    selected = drafting || !chatPages.includes(page) ? "" : shown[Math.min(Math.max(0, previous), shown.length - 1)]?.task_id ?? "";
  }
  selectionChanged();
  return inspect();
}
function jobRow(item) {
  const open = node("button", { type: "button" }, node("b", {}, item.title), " ", page === "review" ? null : badge(item.text, item.status),
    node("small", { dataset: { extra: "" } }, item.detail), item.snippet && node("span", { className: "snippet" }, item.snippet), ...item.tags.map(tag => badge(tag)));
  open.onclick = () => { select(item.id); closeDrawer(); };
  const line = node("div", { className: "job", dataset: { id: item.id } });
  if (page === "review") {
    const check = node("input", { type: "checkbox", ariaLabel: c("select_item", { id: item.id }) });
    check.onchange = () => {
      if (check.checked) checked.set(item.id, item.version);
      else checked.delete(item.id);
      selectionChanged();
    };
    line.append(check);
  }
  line.append(open);
  if (page !== "review") line.append(jobMenu(item));
  return line;
}
function jobMenu(item) {
  const archived = Boolean(state.jobs.find(job => job.task_id === item.id)?.archived_at);
  const menu = node("details", { className: "job-menu" });
  const summary = node("summary", { ariaLabel: c("session_actions") }, node("span", {}, "…"));
  const list = node("div", { className: "menu" });
  list.append(button(c(archived ? "unarchive" : "archive"), async () => {
    menu.open = false;
    await api("jobs/" + item.id + "/" + (archived ? "unarchive" : "archive"), {});
    if (!archived && selected === item.id) selected = "";
    await refresh();
  }));
  list.append(button(c("delete"), () => { menu.open = false; confirmDelete(item.id, item.title); }, "bad"));
  menu.append(summary, list);
  menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    for (const other of $("jobs").querySelectorAll(".job-menu[open]")) if (other !== menu) other.open = false;
  });
  return menu;
}
function confirmDelete(id, title) {
  pendingDelete = id;
  $("deleteMessage").textContent = c("confirm_delete_session", { name: title || id });
  $("deleteDialog").showModal();
}
function select(id) {
  if (!chatPages.includes(page)) open("work");
  drafting = !id;
  selected = id;
  blocked.delete(id);
  selectionChanged();
  $("jobs").querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  run(null, inspect);
}
$("search").oninput = () => { checked.clear(); run(null, renderJobs); };

function showBlocked(id) {
  if (shownJob.text === "blocked") return;
  shownJob = { id, text: "blocked" };
  inspected = undefined;
  clearJob();
  $("activity").replaceChildren(node("p", { className: "bad" }, c("details_blocked")), button(copy("ui.retry"), async () => select(id)));
  $("activity").firstChild.setAttribute("role", "alert");
  selectionChanged();
}
function clearJob() {
  for (const key of ["meta", "modelRoute", "pull", "actions", "history", "queued", "prompt", "activity", "output", "branch", "changes"]) $(key).replaceChildren();
  for (const key of ["modelRoute", "answer", "append", "state", "changes", "prLink", "more", "queued", "nextTurn"]) $(key).hidden = true;
  $("more").open = false;
  $("append").reset();
  updateComposer();
}
async function inspect() {
  const request = ++inspection, id = selected;
  if (shownJob.id !== id) {
    shownJob = { id };
    inspected = undefined;
    $("title").textContent = id ? titleOf(state.jobs.find(job => job.task_id === id) ?? { task_id: id })
      : c({ usage: "ai_usage_load", machines: "machines", schedules: "schedules" }[page] ?? (minimal ? "new_session" : "select_a_job"));
    clearJob();
  }
  if (!id) return;
  if (!offline && blocked.has(id)) return showBlocked(id);
  let job;
  try { job = offline ? (await api("copy?job=" + encode(id))).job : await api("jobs/" + id); }
  catch (error) {
    if (error.code !== "safety_blocked") throw error;
    // A refusal that arrives after a retry or a new turn must not stop the newer read.
    if (request !== inspection || id !== selected) return;
    blocked.add(id);
    return showBlocked(id);
  }
  if (request !== inspection || id !== selected) return;
  // A queued message became the next turn of the session on screen, so follow it. An older turn opened by hand stays.
  if (!job.chat_next) shownJob.latest = true;
  else if (shownJob.latest && state.jobs.some(item => item.task_id === job.chat_next)) return select(job.chat_next);
  const text = JSON.stringify([page, job]);
  if (text === shownJob.text) return;
  shownJob.text = text;
  inspected = job;
  const ran = job.result_provider ? [job.result_provider, job.result_model] : [job.provider, job.model];
  const route = routeText(job.resolved);
  $("title").textContent = titleOf(job);
  $("branch").textContent = job.branch ?? "";
  $("meta").textContent = join(job.archived_at && c("archived"), statusText(job), job.title && job.title !== job.task_id && job.task_id, job.repo, job.node_id || job.stream,
    ran.filter(Boolean).join(" / "), route && c("model_route", { route }), job.routing_reason);
  const used = modelText(job);
  $("modelRoute").textContent = used && c("model_route", { route: used });
  $("modelRoute").hidden = !used;
  showPull(job);
  $("actions").replaceChildren(...[...taskActions[job.status] ?? []].map(action => taskButton(job, action)),
    button(c(job.archived_at ? "unarchive" : "archive"), async () => {
      await api("jobs/" + job.task_id + "/" + (job.archived_at ? "unarchive" : "archive"), {});
      if (!job.archived_at) selected = "";
      await refresh();
    }),
    button(c("delete"), () => confirmDelete(job.task_id, titleOf(job)), "bad"));
  $("append").hidden = !["waiting", "running"].includes(job.status) || Boolean(job.archived_at);
  $("more").hidden = false;
  showHistory(job);
  showQueue(job);
  $("nextTurn").hidden = !job.chat_next;
  $("nextTurn").onclick = () => select(job.chat_next);
  $("prompt").replaceChildren(...(job.chat_messages ?? [job.prompt, ...(job.additions ?? []).map(item => item.text)]).filter(Boolean)
    .map(text => node("p", { className: "you" }, text)),
    ...(job.depends_on?.length ? [node("small", { dataset: { extra: "" } }, c("depends_on", { ids: job.depends_on.join(", ") }))] : []));
  $("state").hidden = !["waiting", "paused", "stopped", "blocked"].includes(job.status);
  const last = job.chat_history?.at(-1);
  $("state").textContent = job.status === "waiting" && last?.task_id === job.task_id && last.status === "interrupted" ? c("steering") : statusText(job);
  showActivity(job);
  showOutput(job);
  const question = job.human_question ?? {}, asked = JSON.stringify(question);
  $("answer").hidden = job.status !== "needs_human" || Boolean(job.archived_at);
  if (!$("answer").hidden && shownJob.asked !== asked) {
    shownJob.asked = asked;
    const input = minimal ? $("spec") : $("answer").querySelector("input");
    if (!minimal) input.value = "";
    $("question").replaceChildren(markdown([question.question, question.context].filter(Boolean).join("\n\n")));
    $("options").replaceChildren(...(question.options ?? []).map(value => button(value, async () => { input.value = value; input.focus(); updateComposer(); })));
  }
  updateComposer();
  selectionChanged();
}
// Earlier turns of the session, with what an interrupted turn had shown.
function showHistory(job) {
  const turns = job.chat_history ?? [], text = JSON.stringify(turns);
  if (shownJob.history === text) return;
  shownJob.history = text;
  $("history").replaceChildren(...turns.map(turn => node("section", { className: "turn" },
    ...turn.messages.map(message => node("p", { className: "you" }, message)),
    node("div", { className: "activity" }, ...activityParts(turn, false, Infinity), turn.question && node("div", { className: "message" }, markdown(turn.question))),
    node("div", { className: "output" }, ...reportParts(turn), ...[patchFiles(turn.patch)].filter(files => files.length).map(files => diffCard(files))),
    turn.status === "finished" ? null : node("p", { className: "ended" }, c(turn.status === "interrupted" ? "interrupted" : "status.stopped")),
    turn.status === "finished" && turn.trimmed ? button(c("open_full_output"), () => select(turn.task_id)) : null)));
}
function showQueue(job) {
  const items = job.chat_queue ?? [], path = "jobs/" + job.task_id + "/messages/";
  const control = (item, label, task) => Object.assign(button(c(label), task), { ariaLabel: c(label) + ": " + item.text });
  $("queued").hidden = !items.length;
  $("queued").replaceChildren(...items.map((item, index) => node("li", {},
    badge(c(item.failed ? "not_sent" : index ? "queued" : "next_up"), item.failed && "blocked"),
    node("span", { className: "text", title: item.text }, item.text),
    ...(job.archived_at ? [] : [
      control(item, job.status === "running" ? "steer" : "send_now", async () => {
        await steering(() => api(path + item.id + "/steer", {}));
        await refresh();
      }),
      control(item, "remove", async () => {
        await api(path + item.id, {}, "DELETE");
        await refresh();
      })]))));
}
function showActivity(job) {
  $("activity").replaceChildren(...activityParts(job, $("activity").querySelector("details")?.open ?? false));
}
function activityParts(job, open, limit) {
  const steps = activitySteps(job, limit).map(({ step, text, current }) => text ? node("div", { className: "message" }, markdown(text)) :
    node("p", { className: current ? "good" : "step" }, c("activity." + step + (current || step === "writing" ? "" : "_done"))));
  const raw = (job.events ?? []).map(event => [event.summary, event.data && JSON.stringify(event.data, null, 2)].filter(Boolean).join("\n"))
    .filter(Boolean).map(text => node("pre", {}, text));
  if (job.error) raw.unshift(node("pre", { className: "minus" }, job.error));
  return [...(steps.length || raw.length ? [node("h3", {}, c("live_activity"))] : []), ...steps,
    ...(job.error ? [node("p", { className: "bad" }, c("task_failed"))] : []),
    ...(raw.length ? [node("details", { open }, node("summary", {}, c("technical_details")), ...raw)] : [])];
}
const counts = ({ added, removed }) => node("span", { className: "pm" }, node("span", { className: "plus" }, "+" + number(added)), " ",
  node("span", { className: "minus" }, "-" + number(removed)));
function diffCard(files, opened) {
  return node("section", { className: "diffs" },
    node("header", {}, c("files_changed", { count: number(files.length) }), counts(total(files))),
    ...files.map(file => node("details", { open: opened ? opened.has(file.name) : files.length === 1 || file.lines.length <= 40, dataset: { file: file.name } },
      node("summary", {}, node("span", { className: "name" }, file.name || c("patch")), counts(file)),
      node("pre", { className: "diff", tabIndex: 0 }, ...file.lines.map(line => node("span", { className: "line " + line.kind },
        node("span", { className: "n" }, line.number ? String(line.number) : ""), node("span", { className: "s" }, { add: "+", del: "-" }[line.kind] ?? ""),
        node("code", {}, line.text + "\n")))))));
}
const total = files => ({ added: files.reduce((sum, file) => sum + file.added, 0), removed: files.reduce((sum, file) => sum + file.removed, 0) });
function reportParts(job) {
  const parts = job.report ? [markdown(job.report)] : [];
  if (job.tasks) parts.push(node("h3", {}, c("plan")), node("pre", {}, typeof job.tasks === "string" ? job.tasks : JSON.stringify(job.tasks, null, 2)));
  return parts;
}
function showOutput(job) {
  const box = $("output"), parts = reportParts(job);
  if (job.pr_error) parts.unshift(node("p", { className: "bad" }, c("pr_error")));
  const files = patchFiles(job.patch);
  $("changes").hidden = !files.length;
  if (files.length) {
    // A refresh keeps the files the user opened or closed.
    const card = box.querySelector(".diffs");
    parts.push(diffCard(files, card && new Set([...card.querySelectorAll("details[open]")].map(item => item.dataset.file))));
    const { added, removed } = total(files);
    $("changes").replaceChildren(counts({ added, removed }));
    $("changes").setAttribute("aria-label", c("show_changes", { added: number(added), removed: number(removed) }));
  }
  if (page === "review" && !parts.length) parts.push(node("p", {}, c("no_output")));
  box.replaceChildren(...parts);
}
$("changes").onclick = () => $("output").querySelector(".diffs")?.scrollIntoView({ block: "start" });
function taskButton(job, action) {
  const question = job.status === "running" ? "confirm_interrupt" : "";
  return button(c(action + "_task"), async () => {
    await api("jobs/" + job.task_id + "/" + action, {});
    await refresh();
  }, "", question && c(question, { id: job.task_id }));
}
submit($("answer"), async () => {
  await api("jobs/" + selected + "/answer", { answer: $("answer").querySelector("input").value });
  await refresh();
});
submit($("append"), async () => {
  const box = $("append").querySelector("textarea");
  await api("jobs/" + selected + (inspected?.status === "running" ? "/messages" : "/append"), { text: box.value });
  box.value = "";
  await refresh();
});

// Pull requests
const parsePull = value => /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/i.exec(value);
function pullState(job) {
  return job.merge_status || { pr: "open", merged: "merged", closed: "closed" }[job.status] || (job.pr_url && !job.pr_unlinked ? "open" : "");
}
function mergeButton(repo, pull, sha, onMerged) {
  return button(c("merge", { number: pull }), async () => {
    const result = await api("github/pulls/merge", { repo, number: pull, sha, ...github() });
    if (result.merged !== true) throw Error(c("pr_unconfirmed"));
    await refresh();
    onMerged?.();
  }, onMerged ? "" : "primary", c("pr_confirm_merge", { repo, number: pull, sha: sha.slice(0, 8) }));
}
function showPull(job) {
  const box = $("pull"), task_id = job.task_id;
  const url = job.pr || (job.pr_unlinked ? "" : job.pr_url);
  $("prLink").hidden = true;
  const editable = job.id && (job.kind ?? "code") === "code" && ["review", "completed"].includes(job.status);
  async function link(repo, pull) {
    await api("github/pulls/link", { task_id, repo, number: pull, ...github() });
    await refresh();
  }
  if (!url) {
    // Keep a number being typed while the job refreshes.
    if (box.dataset.task === task_id && editable && box.querySelector("input")) return;
    box.replaceChildren();
    box.dataset.task = task_id;
    if (!editable) return;
    const target = job.repo || $("repo").value;
    const hint = target ? c("pr_number_or_url", { repo: target }) : c("pr_url_hint");
    const field = node("input", { placeholder: hint, ariaLabel: hint });
    box.append(node("details", { className: "prlink", open: !minimal }, node("summary", {}, c("pr_link")), row(field, button(c("add"), async () => {
      const value = field.value.trim(), match = parsePull(value);
      const pull = Number(match?.[2] ?? /^#?([1-9]\d*)$/.exec(value)?.[1]);
      if (!Number.isSafeInteger(pull) || (!target && !match)) throw Error(c("pr_invalid"));
      if (match && job.repo && match[1].toLowerCase() !== job.repo.toLowerCase()) throw Error(c("pr_wrong_repo", { repo: job.repo }));
      await link(job.repo || match?.[1] || target, pull);
    }))));
    return;
  }
  box.dataset.task = task_id;
  const match = parsePull(url), status = pullState(job);
  const refs = join(job.pr_title, job.branch, job.pr_head && c(editable ? "pr_head" : "pr_tested_head", { sha: job.pr_head.slice(0, 8) }),
    job.merge_commit && c("pr_commit", { sha: job.merge_commit.slice(0, 8) }));
  const label = ["open", "merged", "closed"].includes(status) ? c("pr_" + status) : c("pr_unknown");
  if (match) {
    $("prLink").hidden = false;
    $("prLink").href = match[0];
    $("prLink").textContent = "#" + match[2];
    $("prLink").title = label;
    $("prLink").dataset.status = status;
    $("prLink").setAttribute("aria-label", match[1] + "#" + match[2] + ", " + label);
  }
  const card = node("div", { className: "prcard" },
    row(badge(label),
      match ? node("a", { href: match[0], target: "_blank", rel: "noopener noreferrer" }, match[1] + "#" + match[2] + " ↗") : url),
    node("small", { dataset: { extra: "" } }, refs));
  box.replaceChildren(card);
  if (!editable || !match) return;
  const [, repo] = match, pull = Number(match[2]);
  card.append(row(
    status === "open" && job.pr_head ? mergeButton(repo, pull, job.pr_head) : null,
    status !== "merged" ? button(c("pr_refresh"), () => link(repo, pull)) : null,
    button(c("pr_unlink"), () => link(repo, null), "", c("pr_confirm_unlink", { repo, number: pull, task: task_id }))));
}
click("pulls", async () => {
  const repos = current?.repos.length ? current.repos : [$("repo").value].filter(Boolean);
  if (!repos.length) throw Error(c("choose_repository"));
  const box = $("pullList");
  box.replaceChildren();
  for (const repo of repos) {
    const pulls = await api("github/pulls?repo=" + encode(repo) + "&" + githubQuery());
    box.append(node("h3", {}, repo));
    if (!pulls.length) box.append(node("p", {}, c("no_pull_requests")));
    for (const pull of pulls) {
      const line = row(node("a", { href: "https://github.com/" + repo + "/pull/" + pull.number, target: "_blank", rel: "noopener noreferrer" },
        "#" + pull.number + " " + pull.title), pull.draft ? badge(c("pr_draft")) : null,
        mergeButton(repo, pull.number, pull.head.sha, () => line.remove()));
      box.append(line);
    }
  }
});

// Review
function filterOptions(select, every, none, values) {
  const chosen = select.value;
  const names = [...new Set([...values, chosen].filter(value => value?.trim()))].sort();
  const key = JSON.stringify(names);
  if (select.dataset.names === key) return;
  select.dataset.names = key;
  select.replaceChildren(option(every, ""), option(none, " "), ...names.map(name => option(name)));
  select.value = chosen;
}
function reviewList(query) {
  const jobs = state.jobs.filter(job => job.review);
  for (const tab of $("views").children) {
    tab.setAttribute("aria-pressed", tab.dataset.view === view);
    tab.querySelector("b").textContent = number(jobs.filter(job => reviewView(job) === tab.dataset.view).length);
  }
  filterOptions($("folder"), c("all_folders"), c("unfiled"), jobs.map(job => job.review.folder));
  filterOptions($("label"), c("all_labels"), c("unlabeled"), jobs.flatMap(job => job.review.labels));
  const folder = $("folder").value, label = $("label").value;
  $("resetFilters").hidden = !(query || folder || label);
  return jobs.filter(({ review, ...job }) => reviewView({ review }) === view && (!folder || review.folder === folder.trim()) &&
    (!label || (label === " " ? !review.labels.length : review.labels.includes(label))) && matches({ ...job, review }, query));
}
function selectionChanged() {
  const reviewing = page === "review";
  // A live refresh must never widen a selection or move it to a newer version.
  const versions = new Map(shown.map(job => [job.task_id, job.review?.version]));
  for (const [id, version] of checked) if (versions.get(id) !== version) checked.delete(id);
  for (const line of $("jobs").querySelectorAll(".job")) {
    line.querySelector("button").setAttribute("aria-current", line.dataset.id === selected);
    if (reviewing) line.querySelector("input").checked = checked.has(line.dataset.id);
  }
  $("selection").hidden = $("shortcuts").hidden = !reviewing || !shown.length;
  $("selectAll").checked = checked.size > 0 && checked.size === shown.length;
  $("selectAll").indeterminate = checked.size > 0 && checked.size < shown.length;
  $("selected").textContent = checked.size ? c("selected_count", { count: number(checked.size) }) : c("item_count", { count: number(shown.length) });
  $("approveAll").hidden = view !== "ready" || !shown.length || checked.size > 0;
  $("approveAll").textContent = c($("resetFilters").hidden ? "approve_all" : "approve_matches", { count: number(shown.length) });
  const ready = checked.size || (inspected?.review && inspected.task_id === selected && versions.get(selected) === inspected.review.version);
  $("reviewActions").hidden = !reviewing || !ready;
  const allowed = view === "trash" ? ["restore"] : [view === "ready" ? "approve" : "reopen", "move", "labels", "trash"];
  for (const item of $("reviewActions").children) {
    item.hidden = !allowed.includes(item.dataset.action);
    item.disabled = saving;
  }
}
for (const tab of $("views").children) tab.onclick = () => {
  view = tab.dataset.view;
  checked.clear();
  $("reviewNotice").hidden = true;
  run(null, renderJobs);
};
$("folder").onchange = $("label").onchange = () => { checked.clear(); run(null, renderJobs); };
$("resetFilters").onclick = () => {
  for (const id of ["search", "folder", "label"]) $(id).value = "";
  checked.clear();
  run(null, renderJobs);
};
$("selectAll").onchange = () => {
  const every = $("selectAll").checked;
  checked.clear();
  if (every) for (const job of shown) checked.set(job.task_id, job.review.version);
  selectionChanged();
};
document.addEventListener("keydown", event => {
  if (page !== "review" || event.ctrlKey || event.metaKey || event.altKey ||
      event.target.matches("input, select, textarea") || document.querySelector("dialog[open]")) return;
  const index = shown.findIndex(job => job.task_id === selected);
  if (index < 0) return;
  if (event.key === "x") $("jobs").children[index].querySelector("input").click();
  const next = event.key === "j" ? shown[index + 1] : event.key === "k" ? shown[index - 1] : null;
  if (next) select(next.task_id);
});
function reviewNotice(text, undo) {
  clearTimeout(noticeTimer);
  $("reviewNotice").querySelector("span").textContent = text;
  $("undo").hidden = !undo;
  $("undo").onclick = undo ?? null;
  $("reviewNotice").hidden = false;
  noticeTimer = setTimeout(() => { $("reviewNotice").hidden = true; }, 8000);
}
const past = { approve: "done.approve", reopen: "done.reopen", trash: "done.trash", restore: "done.restore",
  move: "done.move", add_label: "done.add_label", remove_label: "done.remove_label" };
async function saveReview(action, items, value, undoing = false) {
  if (saving) return;
  saving = true;
  $("reviewDialog").close();
  selectionChanged();
  try {
    const { items: updated } = await api("review", { action, items, ...(value !== undefined && { value }) });
    for (const { task_id, version } of updated) if (checked.has(task_id)) checked.set(task_id, version);
    for (const job of state.jobs) {
      const item = updated.find(row => row.task_id === job.task_id);
      if (item && job.review) job.review.version = item.version;
    }
    const inverse = { approve: "reopen", reopen: "approve", trash: "restore", restore: "trash" }[action];
    reviewNotice(c(action === "move" && !value ? "done.unfile" : past[action], { count: number(items.length), name: value ?? "" }),
      inverse && !undoing ? () => saveReview(inverse, updated, undefined, true) : null);
  } catch (error) {
    if (error.code === "conflict") reviewNotice(c("work_changed"));
    else show($("error"), error);
  } finally {
    saving = false;
    await run(null, refresh);
  }
}
// Captures the exact items and versions when an action opens, even during live updates.
function reviewAction(action, targets, every = false) {
  if (saving || !targets.length) return;
  const items = targets.map(job => ({ task_id: job.task_id, version: job.review.version }));
  const move = action === "move", labels = action === "labels", naming = move || labels;
  if (!naming && !every && items.length === 1) return saveReview(action, items);
  const form = openForm("reviewDialog"), input = $("reviewName"), title = c(action === "trash" ? "move_to_trash" : action);
  const names = items.slice(0, 5).map(item => item.task_id).join(", ");
  form.querySelector("h2").textContent = join(title, c("item_count", { count: number(items.length) }));
  $("reviewSummary").textContent = [naming ? "" : c("hint." + action),
    items.length > 5 ? c("more_count", { names, count: number(items.length - 5) }) : names].filter(Boolean).join(" ");
  form.querySelector("button.primary").textContent = move ? c("create_and_move") : labels ? c("add_label") : title;
  $("nameLabel").hidden = !naming;
  $("nameLabel").querySelector("span").textContent = c(move ? "new_folder" : "new_label");
  const known = new Set(naming ? state.jobs.filter(job => job.review).flatMap(job => move ? [job.review.folder ?? ""] : job.review.labels) : []);
  if (move) known.add("");
  $("choices").replaceChildren(...[...known].sort().map(name => {
    const used = targets.filter(job => move ? (job.review.folder ?? "") === name : job.review.labels.includes(name)).length;
    return row(node("span", {}, join(name || c("unfiled"), used && c("used_count", { used: number(used), count: number(items.length) }))),
      used < items.length ? button(c(move ? "move_here" : "add"), () => saveReview(move ? "move" : "add_label", items, name)) : null,
      labels && used ? button(c("remove"), () => saveReview("remove_label", items, name)) : null);
  }));
  submit(form, async () => {
    const value = input.value.trim();
    if (naming && (!value || [...value].length > 48 || /\p{Cc}/u.test(value))) throw Error(c("enter_a_name"));
    await saveReview(labels ? "add_label" : action, items, naming ? value : undefined);
  });
}
$("approveAll").onclick = () => reviewAction("approve", shown, true);
for (const item of $("reviewActions").children) item.onclick = () =>
  reviewAction(item.dataset.action, checked.size ? shown.filter(job => checked.has(job.task_id)) : [inspected]);

// AI usage
function meter(percent, low = false) {
  const fill = node("div", { className: low ? "fill low" : "fill" });
  fill.style.width = Math.min(100, Math.max(0, percent)) + "%";
  return node("div", { className: "track" }, fill);
}
function quotaReset(value) {
  if (!value || !/^\d{4}-\d\d-\d\d(?:T| |$)/.test(value)) return value ?? "";
  if (new Date(value) <= Date.now()) return c("reset_due");
  return c("reset", { when: value.length === 10 ? formatDateTime(value + "T12:00:00Z", lang) : formatDateTime(value, lang) });
}
function renderUsage() {
  const cards = Object.entries(state.provider_metrics ?? {}).map(([name, item]) => {
    const quota = item.quota_remaining_pct, active = item.active_jobs ?? 0, max = item.max_concurrency || 1;
    return node("article", {}, row(node("strong", {}, name), badge(c("cost." + (["included", "free", "paid"].includes(item.cost) ? item.cost : "included")))),
      node("p", {}, quota == null ? c("quota_unavailable") : c("quota_remaining", { percent: number(quota) })), quota == null ? null : meter(quota, quota < 15),
      node("small", {}, quotaReset(item.quota_reset_at)),
      node("p", {}, c("active_of", { active: number(active), max: number(max) })), meter(100 * active / max),
      node("p", {}, join(["completed", "failed", "fallbacks", "rate_limits"].map(key => c("metric." + key, { count: number(item[key] ?? 0) })))),
      node("small", {}, join(item.policy, c("metric.weight", { count: number(item.weight ?? 1) }), c("metric.average", { seconds: number(item.avg_duration_s ?? 0) }),
        c("metric.cooldown", { seconds: number(Math.ceil(item.cooldown_remaining_s ?? 0)) }))));
  });
  $("usage").replaceChildren(...(cards.length ? cards : [node("p", {}, c("no_usage"))]));
}

// Machines
const health = status => pick(status, ["online", "offline", "stale"], status);
const gib = bytes => number(bytes / 2 ** 30);
function machine(item) {
  const paused = item.paused === true;
  const name = node("strong", {}, join(item.node_id, health(item.status), item.health !== item.status && health(item.health),
    paused && c("status.paused"), item.revoked && c("revoked")));
  const pause = item.revoked ? null : button(c(paused ? "resume" : "pause"), async () => {
    await api("nodes/" + item.node_id + "/" + (paused ? "resume" : "pause"), {});
    await refresh();
  });
  const revoke = item.revoked ? null : button(c("revoke"), async () => {
    await api("nodes/" + item.node_id + "/revoke", {});
    await refresh();
  }, "bad", c("confirm_revoke", { id: item.node_id }));
  const remove = item.revoked === true ? button(c("delete"), async () => {
    await api("nodes/" + item.node_id + "/delete", {});
    await refresh();
  }, "bad", c("confirm_delete_machine", { id: item.node_id })) : null;
  if (item.role === "model_server") {
    return node("article", {}, name, node("p", {}, join(c("model_server"), item.backend, item.endpoint_url, item.labels, item.models)),
      node("p", {}, c("active_of", { active: number(item.active_requests ?? 0), max: number(item.max_concurrency) })), row(pause, revoke, remove));
  }
  const { capabilities: able = {}, telemetry = {}, active_leases: leases = [] } = item;
  const tools = Object.entries(able.toolchains ?? {}).map(([tool, version]) => (tool + " " + version).trim());
  const low = telemetry.disk_free_pct < 10;
  return node("article", {}, name,
    node("p", {}, join(item.managed ? "Cloudflare Container" : item.hostname, item.version, item.repo, item.labels, item.providers)),
    node("p", {}, join(c("active_of", { active: number(leases.length), max: number(item.max_concurrency) }), leases.map(lease =>
      [lease.title !== lease.task_id && lease.title, (lease.project ?? "default") + "/" + lease.task_id].filter(Boolean).join(" ")))),
    item.disk_free_pct == null ? null : node("p", {}, join(c("disk_free", { percent: number(item.disk_free_pct) }),
      c("ram_used", { percent: number(item.ram_pressure_pct ?? 0) }), c("failures", { count: number(item.failure_streak ?? 0) }))),
    telemetry.disk_total_bytes ? node("p", { className: low ? "bad" : "" }, c(low ? "low_disk" : "disk", { free: gib(telemetry.disk_free_bytes), total: gib(telemetry.disk_total_bytes) })) : null,
    telemetry.disk_total_bytes ? meter(100 - telemetry.disk_free_pct, low) : null,
    node("small", {}, join(telemetry.mem_total_bytes && c("ram", { total: gib(telemetry.mem_total_bytes) }), telemetry.cpu_count && c("cpus", { count: number(telemetry.cpu_count) }),
      telemetry.load_avg && c("load", { values: telemetry.load_avg.map(number).join(" ") }), able.os, able.arch, tools, item.toolchains,
      able.features && c(able.features.includes("browser") ? "browser_ready" : "no_browser"), able.features?.filter(name => name !== "browser"))),
    row(item.revoked ? null : button(c("recover"), async () => {
      await api("workers/" + item.node_id + "/recover", {});
      await refresh();
    }, "", c("confirm_recover", { id: item.node_id })), pause, revoke, remove));
}
async function renderMachines(request) {
  $("nodes").replaceChildren(...(state.nodes.length ? state.nodes.map(machine) : [node("p", {}, c("no_machines"))]));
  const [{ sessions }, { workspaces }] = await Promise.all([api("browser/sessions?status=active"), api("workspaces?project_id=" + encode(project))]);
  if (request !== sequence) return;
  $("browsers").replaceChildren(...(sessions.length ? sessions.map(item => node("article", {}, node("strong", {}, item.title || item.url),
    node("p", {}, join(item.url, item.worker_id, item.bot_id, c(item.controller === "human" ? "human_in_control" : "ai_in_control"))),
    button(c("watch"), () => watch(watching = item.id)))) : [node("p", {}, c("no_browser_sessions"))]));
  $("workspaces").replaceChildren(...(workspaces.length ? workspaces.map(item => node("article", {},
    node("p", {}, join(item.workspace_id, item.worker_id, item.status)), button(c("clean_up"), async () => {
      await api("workspaces/" + item.workspace_id, {}, "DELETE");
      await refresh();
    }, "", c("confirm_workspace", { id: item.workspace_id })))) : [node("p", {}, c("no_workspaces"))]));
}
click("addMachine", async () => {
  const { join_command } = await api("nodes/tokens", {});
  $("joinCommand").textContent = join_command.replace(/^\S+ /, "blasto ");
  copyButton("copyJoin", $("joinCommand").textContent);
  $("machineDialog").showModal();
});
$("machineDialog").onclose = () => {
  $("joinCommand").textContent = "";
  $("copyJoin").onclick = null;
};

const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const serverForm = $("serverDialog").querySelector("form");
serverForm.elements.mode.onchange = () => {
  const external = serverForm.elements.mode.value === "external";
  $("serverModels").hidden = !external;
  serverForm.elements.models.required = external;
  $("serverNote").textContent = c(external ? "server_external_note" : "server_agent_note");
};
click("addServer", async () => {
  openForm("serverDialog");
  serverForm.elements.mode.onchange();
});
submit(serverForm, async () => {
  const fields = serverForm.elements, endpoint = URL.parse(fields.endpoint_url.value);
  if (!endpoint || !["http:", "https:"].includes(endpoint.protocol) || /[@?#]/.test(endpoint.href) || endpoint.port === "0") throw Error(c("server_invalid"));
  const item = { node_id: fields.node_id.value, backend: fields.backend.value, endpoint_url: endpoint.href,
    max_concurrency: Number(fields.max_concurrency.value), labels: list(fields.labels.value) };
  if (fields.mode.value === "external") {
    await api("nodes/model-server", { ...item, models: list(fields.models.value) });
    $("serverDialog").close();
    return refresh();
  }
  const { control_plane, token } = await api("nodes/tokens", { role: "model_server" });
  if (!$("serverDialog").open) return;
  const command = fields.mode.value === "cli" ? "blasto model-server" :
    "docker run --rm -e BLASTO_NODE_TOKEN python:3.12-slim sh -c " +
    quote('pip install -q https://github.com/blastoinc/core/archive/refs/heads/main.zip && exec blasto model-server "$@"') + " sh";
  $("serverCommand").textContent = "(read -rsp " + quote(c("server_prompt") + " ") + " BLASTO_NODE_TOKEN && export BLASTO_NODE_TOKEN && " + command +
    " --control-plane " + quote(control_plane) + " --node-id " + quote(item.node_id) + " --backend " + item.backend +
    " --endpoint-url " + quote(item.endpoint_url) + " --max-concurrency " + item.max_concurrency + " --labels=" + quote(item.labels.join(",")) + ")";
  copyButton("copyServer", $("serverCommand").textContent);
  copyButton("copyToken", token);
  serverForm.hidden = true;
  $("serverPreset").hidden = false;
});
$("serverDialog").onclose = () => {
  serverForm.hidden = false;
  $("serverPreset").hidden = true;
  $("serverCommand").textContent = "";
  $("copyToken").onclick = null;
};

click("addContainer", async () => {
  const names = Object.keys(providers).filter(name =>
    ["openrouter", "openai_compatible", "workers_ai", "model_server"].includes(providers[name].type || name));
  $("apiProviders").replaceChildren(...names.map(name => option(name)));
  const form = openForm("containerDialog");
  form.elements.providers.value = names[0] ?? "openrouter";
  submit(form, async () => {
    const fields = form.elements;
    const result = await api("nodes/container", { name: fields.name.value, labels: list(fields.labels.value),
      max_concurrency: Number(fields.max_concurrency.value), providers: list(fields.providers.value) });
    $("containerDialog").close();
    $("machineStatus").textContent = result.hint ? c("container_hint") : c("starting", { id: result.node.node_id });
    await refresh();
  });
});

let watched, watching, watchTimer;
async function watch(id) {
  clearTimeout(watchTimer);
  const frame = await api("browser/sessions/" + id + "/stream");
  const dialog = $("browserDialog");
  if (watching !== id) return;
  if (!dialog.open) {
    dialog.querySelector("[role=alert]").textContent = "";
    dialog.showModal();
  }
  watched = frame;
  if (frame.status !== "active") return dialog.close();
  const human = frame.controller === "human";
  dialog.querySelector("h2").textContent = frame.title || c("browser");
  dialog.querySelector("[role=status]").textContent = join(frame.url, c(human ? "you_have_control" : "ai_has_control"));
  if (frame.frame?.startsWith("data:image/")) $("frame").src = frame.frame;
  $("typing").hidden = !human;
  $("takeover").textContent = c(human ? "hand_back_to_ai" : "take_control");
  watchTimer = setTimeout(() => watch(id).catch(error => {
    if (dialog.open) show(dialog.querySelector("[role=alert]"), error);
  }), 1000);
}
$("frame").alt = c("live_browser_view");
$("browserDialog").onclose = () => {
  clearTimeout(watchTimer);
  watching = undefined;
  $("typing").reset();
  $("frame").removeAttribute("src");
};
async function browser(verb, data) {
  const id = watched.session_id;
  try { await api("browser/sessions/" + id + "/" + verb, { ...data, actor: "human" }); }
  catch (error) { throw error.code === "conflict" ? Error(c("session_closed")) : error; }
  await watch(id);
}
click("takeover", () => browser("control", { controller: watched.controller === "human" ? "ai" : "human" }));
$("frame").onclick = event => {
  if (watched?.controller !== "human") return;
  const { width, height } = watched.viewport, { clientWidth, clientHeight } = $("frame");
  run($("takeover"), () => browser("action", { action: "click", x: Math.round(event.offsetX * width / clientWidth),
    y: Math.round(event.offsetY * height / clientHeight) }));
};
submit($("typing"), async () => {
  const input = $("typing").querySelector("input");
  await browser("action", { action: "type", text: input.value });
  input.value = "";
});
click("enter", () => browser("action", { action: "key", key: "Enter" }));

// Schedules
function triggerText(trigger) {
  if (trigger.kind === "interval") return c("schedule_every", { count: number(trigger.every_seconds) });
  if (trigger.kind === "event") return join(c("schedule_event"), trigger.event_type);
  return join(c("schedule_daily"), formatTime(trigger.time, lang), trigger.timezone);
}
function scheduleForm(record) {
  const form = openForm("scheduleDialog"), fields = form.elements, trigger = record?.trigger ?? {};
  const values = { name: record?.name, prompt: record?.task.prompt, kind: trigger.kind ?? "interval", every_seconds: trigger.every_seconds ?? 3600,
    time: trigger.time, timezone: trigger.timezone ?? localTimeZone(), event_type: trigger.event_type };
  for (const [key, value] of Object.entries(values)) fields[key].value = value ?? "";
  fields.kind.onchange = () => {
    for (const label of form.querySelectorAll("[data-kind]")) {
      label.hidden = label.querySelector("input").disabled = label.dataset.kind !== fields.kind.value;
    }
  };
  fields.kind.onchange();
  submit(form, async () => {
    const kind = fields.kind.value;
    const next = kind === "daily" ? { kind, time: fields.time.value, timezone: fields.timezone.value } :
      kind === "event" ? { kind, event_type: fields.event_type.value, filter: trigger.filter } : { kind, every_seconds: Number(fields.every_seconds.value) };
    const task = { ...record?.task, prompt: fields.prompt.value };
    if (!record && $("repo").value) task.repo = $("repo").value;
    const body = { name: fields.name.value, task, project: record?.project ?? project };
    if (!record || JSON.stringify(next) !== JSON.stringify(record.trigger)) body.trigger = next;
    try { await api("v1/schedules" + (record ? "/" + record.id : ""), body, record ? "PATCH" : "POST"); }
    catch (error) { throw error.status === 400 ? Error(c("schedule_invalid")) : error; }
    $("scheduleDialog").close();
    await refresh();
  });
}
click("addSchedule", async () => scheduleForm());
let scheduleText = "";
function renderSchedules(schedules) {
  const text = JSON.stringify(schedules);
  if (text === scheduleText) return;
  scheduleText = text;
  const sources = { core: "Blasto Core", bots: "Blasto Bots", vibe: "Blasto Vibe" };
  $("schedules").replaceChildren(...(schedules.length ? schedules.map(item => {
    const active = item.status === "active", path = "v1/schedules/" + item.id;
    const action = (key, name) => button(c(key), async () => { await api(path + "/" + name, {}); await refresh(); });
    const last = !item.last_run ? "schedule_never" : item.last_run.status === "submitted" ? "schedule_submitted" : "failed";
    const history = node("div");
    return node("article", {}, row(node("strong", {}, item.name), badge(c(active ? "schedule_active" : "status.paused"))),
      node("small", {}, join(item.project, triggerText(item.trigger), c("schedule_source", { source: sources[item.source?.kind] ?? item.source?.kind ?? "" }), item.source?.bot_id)),
      node("p", {}, join(item.next_run_at && c("schedule_next", { time: formatDateTime(item.next_run_at, lang) }), c("schedule_last", { status: c(last) }))),
      row(button(c("edit"), async () => scheduleForm(item)), active ? action("pause", "pause") : action("resume", "resume"), action("schedule_run", "run"),
        button(c("schedule_runs"), async () => {
          const { runs = [] } = await api(path + "/runs");
          history.replaceChildren(...(runs.length ? runs.slice(0, 20).map(entry => node("p", {}, join(
            formatDateTime(entry.started_at, lang), c(entry.status === "submitted" ? "schedule_submitted" : "failed"), entry.job_id))) :
            [node("p", {}, c("schedule_never"))]));
        }),
        button(c("delete"), async () => {
          await api(path, {}, "DELETE");
          await refresh();
        }, "bad", c("schedule_delete", { name: item.name }))), history);
  }) : [node("p", {}, c("schedule_none"))]));
}

// Queue controls
const toggleLabel = node("span");
$("toggle").append(toggleLabel);
click("toggle", async () => { await api("control", { action: paused ? "resume" : "pause" }); await refresh(); });
async function loadStops() {
  const { stops } = await api("trust/kill-switch");
  $("resumeAll").hidden = !stops.some(stop => stop.scope === "tenant");
}
click("pauseAll", async () => {
  await api("trust/kill-switch/pause", { scope: "tenant" });
  await loadStops();
  await refresh();
}, c("confirm_pause_all"));
$("resumeAll").onclick = event => {
  const reason = prompt(c("resume_reason"))?.trim();
  if (!reason) return;
  return run(event.currentTarget, async () => {
    await api("trust/kill-switch/resume", { scope: "tenant", reason });
    await loadStops();
    await refresh();
  });
};

// The saved copy keeps finished work readable while Blasto Core is unreachable.
async function savedState() {
  const saved = await api(showArchived ? "copy?include_archived=1" : "copy");
  if (!current) await loadProjects(saved);
  $("notice").textContent = saved.synced_at ? c("offline_since", { time: formatDateTime(saved.synced_at, lang) }) : c("offline_copy");
  return { ...saved, nodes: [], provider_metrics: {} };
}
// The saved copy also helps while Core Safety cannot pass requests on.
const coreLost = error => ["core_unavailable", "safety_unavailable"].includes(error.code);
async function refresh() {
  const request = ++sequence;
  let next, lost = false;
  try { next = await api(showArchived ? "state?include_archived=1" : "state"); }
  catch (error) {
    if (!coreLost(error)) throw error;
    next = await savedState();
    lost = true;
  }
  if (request !== sequence || saving) return;
  state = { nodes: [], provider_metrics: {}, ...next };
  offline = lost;
  $("notice").hidden = !lost;
  paused = state.paused;
  // The focused UI shows this control only while work is held, so nobody waits on a paused queue.
  const held = minimal && paused && !lost;
  if (held) {
    $("notice").textContent = c("queue_paused");
    $("notice").hidden = false;
  }
  $("toggle").hidden = lost || minimal && !paused;
  // Keep the mutable toggle label intact while runAction temporarily replaces it.
  toggleLabel.textContent = c(paused ? "start" : "pause");
  BlastoUI.statusStrip.update($("counts"), {
    kind: lost || paused ? "warning" : "success",
    label: lost ? copy("ui.offline") : paused ? c("status.paused") : copy("ui.active"),
    summary: c("job_counts", { running: number(state.counts.running ?? 0), waiting: number(state.counts.waiting ?? 0) }),
  });
  $("inputCount").textContent = number(state.counts.needs_human ?? 0);
  $("reviewCount").textContent = number(state.jobs.filter(job => job.review && reviewView(job) === "ready").length);
  const live = state.jobs.filter(job => !job.review?.trashed && !job.archived_at);
  if ($("allCount")) $("allCount").textContent = number(live.length);
  if ($("activeCount")) $("activeCount").textContent = number(live.filter(job => activeStatus(job.status)).length);
  if ($("inputFilterCount")) $("inputFilterCount").textContent = number(state.counts.needs_human ?? 0);
  if ($("reviewFilterCount")) $("reviewFilterCount").textContent = $("reviewCount").textContent;
  if ($("doneCount")) $("doneCount").textContent = number(live.filter(job => doneStatus(job.status)).length);
  for (const chip of $("filters")?.children ?? []) chip.setAttribute("aria-pressed", chip.dataset.filter === filter);
  if (minimal) modelMenu();
  if (chatPages.includes(page)) return renderJobs();
  // The session list stays in the rail next to the other pages.
  if (minimal) await renderJobs();
  if (page === "usage") return renderUsage();
  if (page === "machines") return lost ? undefined : renderMachines(request);
  renderSchedules(lost ? state.schedules : (await api("v1/schedules")).schedules);
}

function open(name) {
  page = name;
  if (name === "input") filter = "input";
  else if (name === "review") filter = "review";
  else if (name === "work" && !["all", "active", "done"].includes(filter)) filter = "all";
  selected = "";
  listed = "";
  shownJob = {};
  document.body.dataset.page = page;
  checked.clear();
  for (const tab of $("tabs").children) tab.setAttribute("aria-current", tab.dataset.page === page);
  for (const section of all("[data-on]")) section.hidden = !section.dataset.on.split(" ").includes(page) && !(minimal && section === $("panes"));
  $("reviewNotice").hidden = true;
  run(null, refresh);
}
for (const tab of $("tabs").children) tab.onclick = () => open(tab.dataset.page);
for (const chip of $("filters").children) chip.onclick = () => {
  filter = chip.dataset.filter;
  open(filter === "input" ? "input" : filter === "review" ? "review" : "work");
};
$("newTask").onclick = () => {
  // A filtered list would hide the task that this session starts.
  if (showArchived) {
    showArchived = false;
    $("archivedToggle").setAttribute("aria-pressed", "false");
  }
  if (page !== "work" || filter !== "all") {
    filter = "all";
    open("work");
  }
  select("");
  closeDrawer();
  $("spec").focus();
};
$("newSession").onclick = () => $("newTask").click();
$("archivedToggle").onclick = () => {
  showArchived = !showArchived;
  $("archivedToggle").setAttribute("aria-pressed", String(showArchived));
  listed = "";
  selected = "";
  run(null, refresh);
};
$("cancelDelete").onclick = () => { pendingDelete = ""; $("deleteDialog").close(); };
$("confirmDelete").onclick = () => {
  const id = pendingDelete;
  if (!id) return;
  run($("confirmDelete"), async () => {
    $("deleteDialog").close();
    pendingDelete = "";
    await api("jobs/" + id + "/delete", {});
    if (selected === id) selected = "";
    await refresh();
  });
};

// The session rail collapses on wide screens and slides over the chat on phones and tablets.
const wide = matchMedia("(min-width: 1024px)");
const railShown = () => wide.matches ? !document.body.classList.contains("rail-closed") : document.body.classList.contains("rail-open");
function showRail(shown) {
  const drawer = !wide.matches;
  document.body.classList.toggle("rail-open", drawer && shown);
  if (!drawer) document.body.classList.toggle("rail-closed", !shown);
  $("railToggle").setAttribute("aria-expanded", shown);
  // Keep the keyboard in the open drawer and its toggle.
  for (const item of [document.querySelector("main"), ...all("header.app-bar > :not(.bar-actions), .bar-actions > :not(#railToggle)")]) item.inert = drawer && shown;
}
function closeDrawer() {
  if (!document.body.classList.contains("rail-open")) return;
  showRail(false);
  $("railToggle").focus();
}
$("railToggle").onclick = () => {
  const shown = !railShown();
  showRail(shown);
  if (wide.matches) remember("rail", shown ? "open" : "closed");
  else if (shown) $("newTask").focus();
};
$("scrim").onclick = closeDrawer;
wide.addEventListener("change", () => showRail(wide.matches && stored("rail") !== "closed"));
showRail(wide.matches && stored("rail") !== "closed");
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
  const menu = $("jobs").querySelector(".job-menu[open]");
  if (menu) {
    menu.open = false;
    menu.querySelector("summary").focus();
  } else if ($("more").open) {
    $("more").open = false;
    $("more").querySelector("summary").focus();
  } else closeDrawer();
});
document.addEventListener("click", event => {
  if (!$("more").contains(event.target) || event.target.closest("#actions button")) $("more").open = false;
  for (const menu of $("jobs").querySelectorAll(".job-menu[open]")) {
    if (!menu.contains(event.target)) menu.open = false;
  }
});

// Settings sits behind the account at the bottom of the rail.
async function loadAccount() {
  const response = await fetch("/api/auth/me", { cache: "no-store" });
  const name = (await response.json()).user?.email?.split("@")[0];
  if (!response.ok || !name) return;
  $("accountName").textContent = name;
  $("avatar").textContent = name.split(/[._-]+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  $("account").setAttribute("aria-label", name + ", " + copy("ui.settings"));
}

let copying = false;
async function loadStatus() {
  const { owner, migration } = await api("status");
  $("migrate").hidden = !owner;
  copying = !migration.completed_at || migration.pending_details > 0;
  $("copyStatus").textContent = !migration.completed_at ? c("copy_pending") : join(
    c("copy_done", { time: formatDateTime(migration.completed_at, lang) }),
    migration.pending_details && c("copy_details", { count: number(migration.pending_details) }));
}
click("migrate", async () => {
  const total = await api("migrate", {});
  const counts = Object.fromEntries(["imported", "updated", "skipped", "missing"].map(key => [key, number(total[key])]));
  await loadStatus();
  $("copyStatus").textContent = join(c("copy_result", counts), total.errors.length && c("copy_errors", { count: number(total.errors.length) }));
});

mountRepoPickers();
import("./help.mjs");
fetch("/api/capabilities?view=workspace").then(response => response.json()).then(mountTrust).catch(() => {});
run(null, async () => {
  licenseStatus = await loadLicense();
  mountTrialBanner(licenseStatus, lang);
  try { await migrateArchivedProjects(); await loadProjects(); } catch (error) { if (!coreLost(error)) throw error; }
  open(["work", "input", "review", "usage", "machines", "schedules"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "work");
  for (const load of [loadStatus, loadGitHub, loadStops, loadAccount, loadSendMode]) load().catch(() => {});
  let busy = false, failed = false;
  setInterval(async () => {
    if (busy || document.hidden || saving || document.querySelector("dialog[open]")) return;
    busy = true;
    try {
      await refresh();
      if (failed) $("error").textContent = "";
      failed = false;
      if (copying) await loadStatus();
    } catch (error) {
      failed = true;
      show($("error"), error);
    }
    busy = false;
  }, 5000);
});
