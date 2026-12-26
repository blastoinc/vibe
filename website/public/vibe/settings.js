import { action, starterChoices } from "./ui.mjs";
import { browserLanguage } from "./languages.mjs";
import { formatDate, formatDateTime } from "./datetime.mjs";
import { t, translatedValue, showSuspension } from "./i18n.mjs";
import { guardedFetch, mountTrust } from "./trust.mjs";
import { enhanceRepoInput, mountRepoPickers } from "./repo-picker.mjs";
import { fillCapNote, fillProjectCap, freeCapacity, loadLicense, mountTrialBanner, upgradeHref } from "./upsell.mjs";

const locale = browserLanguage();
const label = (key, values) => t("license." + key, locale, values);
const copy = (key, values) => t(key, locale, values);
const badge = document.querySelector("#status");
const detail = document.querySelector("#detail");
const message = document.querySelector("#message");
const errorBox = document.querySelector("#error");
let licenseStatus = null;

function enableForms(enabled) {
  for (const fields of document.querySelectorAll("[data-panel=license] fieldset")) fields.disabled = !enabled;
}

function display(data) {
  if (showSuspension(detail, data, locale)) {
    badge.classList.remove("active");
    badge.textContent = "";
    return;
  }
  badge.classList.toggle("active", data.valid && data.mode !== "grace");
  badge.textContent = data.valid ? label(data.mode === "grace" ? "grace" : data.is_trial ? "trial" : "active")
    : translatedValue("license." + data.status, locale, label("inactive"));
  const info = [];
  if (data.valid) {
    info.push(data.mode === "self_hosted" ? label("selfHosted") : data.plan);
    if (data.is_comped) info.push(label("complimentary"));
    const days = data.trial_days_remaining;
    if (data.is_trial && days != null) info.push(label(days === 1 ? "day" : "days", { count: days }));
    if (data.expires_at) info.push(t("expires", locale, { when: formatDate(data.expires_at, locale) }));
    if (data.grace_until) info.push(t("graceEnds", locale, { when: formatDateTime(data.grace_until, locale) }));
  } else {
    info.push(label(data.status === "unavailable" ? "retry" : "prompt"));
  }
  detail.textContent = info.join(" · ");
  const planBadge = document.querySelector("#planBadge");
  const upgradeLink = document.querySelector("#upgradeLink");
  if (planBadge) {
    planBadge.hidden = !freeCapacity(data);
    planBadge.textContent = freeCapacity(data) ? label("planFree") : "";
  }
  if (upgradeLink) {
    upgradeLink.hidden = !(data.valid && (freeCapacity(data) || data.is_trial));
    upgradeLink.href = upgradeHref(data);
  }
  mountTrialBanner(data, locale);
  fillCapNote(document.querySelector("#workerCap"), data, locale, "workers");
  fillCapNote(document.querySelector("#memberCap"), data, locale, "members");
}

async function loadStatus() {
  try {
    const response = await fetch("/api/license/status", { cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (!response.ok && response.status !== 402) return;
    const data = await response.json();
    if (data.api_version !== "1" || typeof data.valid !== "boolean") return;
    licenseStatus = data;
    display(data);
    enableForms(true);
  } catch { /* Keep the static, disabled view. */ }
}

for (const form of document.querySelectorAll("[data-panel=license] form")) {
  form.addEventListener("submit", event => {
    event.preventDefault();
    const input = form.querySelector("input");
    const activate = input.id === "key";
    const button = event.submitter || form.querySelector("button");
    if (!input.value.trim()) return;
    action(button, async () => {
      const value = input.value.trim();
      enableForms(false);
      message.textContent = "";
      try {
        const response = await fetch("/api/license/" + (activate ? "activate" : "redeem"), {
          method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
          body: JSON.stringify(activate ? { license_key: value } : { code: value }),
          signal: AbortSignal.timeout(20000),
        });
        const data = await response.json();
        if (response.status === 402 && data.code === "LICENSE_SUSPENDED") {
          display(data);
          throw Error(t("license.unpaid", locale));
        }
        if (!response.ok || !data.valid) {
          const errors = { environment_key: "managed", admin_required: "admin",
            invalid: activate ? "checkKey" : "checkCode", expired: "expiredError" };
          throw Error(label(errors[data.status] || "failure"));
        }
        display(data);
        form.reset();
        message.textContent = label(activate ? "activated" : "redeemed");
      } catch (error) {
        throw error instanceof TypeError || error.name === "TimeoutError" ? Error(label("network")) : error;
      } finally {
        enableForms(true);
      }
    }, { toast: label(activate ? "activated" : "redeemed") });
  });
}

const mobile = window.matchMedia("(max-width: 900px)");
const shell = document.querySelector(".settings-shell");
const content = document.querySelector(".scontent");
const back = document.querySelector(".settings-back");
const sections = [...document.querySelectorAll("[data-section]")];
let activeSection;

function syncSection() {
  const hash = location.hash.slice(1);
  const selected = sections.find(item => item.dataset.section === hash);
  const previous = activeSection;
  activeSection = selected || (mobile.matches ? null : sections[0]);
  shell.classList.toggle("has-detail", !!selected);
  for (const item of sections) {
    item.setAttribute("aria-current", item === activeSection);
  }
  for (const panel of document.querySelectorAll("[data-panel]")) {
    panel.hidden = panel.dataset.panel !== activeSection?.dataset.section;
  }
  if (mobile.matches && previous !== activeSection) {
    if (selected) {
      content.scrollTop = 0;
      back.focus({ preventScroll: true });
    } else {
      previous?.focus();
    }
  }
}

for (const item of sections) {
  item.onclick = () => {
    const hash = "#" + item.dataset.section;
    if (mobile.matches) history.pushState({ fromSettingsList: true }, "", hash);
    else history.replaceState(history.state, "", hash);
    syncSection();
  };
}
back.onclick = () => {
  if (history.state?.fromSettingsList) return history.back();
  // A direct link has no list entry to go back to.
  history.replaceState(null, "", location.pathname + location.search);
  syncSection();
};
window.addEventListener("popstate", syncSection);
window.addEventListener("hashchange", syncSection);
mobile.addEventListener("change", syncSection);
syncSection();

// Help and Trust add their own controls to the top bar. Settings opens them from its list.
for (const item of document.querySelectorAll("[data-opens]")) {
  item.onclick = () => {
    const entry = document.getElementById(item.dataset.opens);
    if (entry) return entry.click();
    if (item.dataset.opens === "trust-entry") document.querySelector("#trustOff").hidden = false;
  };
}

async function coding(path, body, method = body ? "POST" : "GET") {
  const url = new URL("/api/coding/" + path, location.origin);
  if (!/^(?:v1\/|trust\/|projects|status|preferences)/.test(path) || path === "projects" && method === "GET") {
    url.searchParams.set("project", currentProject);
  }
  const response = await fetch(url, {
    method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || copy("coding.error.unavailable")), { data });
  return data;
}

let currentProject = "default";
let projects = [], starters = [];
let workspaceProjects = [];

function card(title, sub, extra) {
  const article = document.createElement("article");
  article.className = "pcard";
  const name = document.createElement("b");
  name.textContent = title;
  const meta = document.createElement("div");
  meta.className = "sub";
  meta.textContent = sub;
  article.append(name, meta);
  if (extra) article.append(extra);
  return article;
}

function renderProjects() {
  const visible = projects.filter(item => !item.archived_at);
  document.querySelector("#projectCards").replaceChildren(...(visible.length ? visible.map(item => {
    const extra = document.createElement("div");
    extra.className = "row";
    const open = document.createElement("a");
    open.href = "/vibe/?project=" + encodeURIComponent(item.id);
    open.textContent = copy("coding.title");
    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = copy("coding.edit_project");
    edit.onclick = () => openProjectForm(item);
    extra.append(open, edit);
    return card(item.name || item.id, (item.repos || []).join(" · ") || item.id, extra);
  }) : [card(copy("settings.no_projects"), "")]));
  const repos = visible.flatMap(item => (item.repos || []).map(repo => ({ repo, project: item.name || item.id, model: item.model || copy("coding.automatic") })));
  document.querySelector("#repoTable").replaceChildren(...(repos.length ? repos.map(row => {
    const line = document.createElement("p");
    line.textContent = [row.repo, row.project, row.model].join(" · ");
    return line;
  }) : [Object.assign(document.createElement("p"), { textContent: copy("settings.no_projects") })]));
  const archivedBox = document.querySelector("#archivedList");
  const hiddenProjects = projects.filter(item => item.archived_at);
  archivedBox.replaceChildren(...hiddenProjects.map(item => {
    const row = document.createElement("div");
    row.className = "drow";
    const text = document.createElement("div");
    text.innerHTML = "";
    const title = document.createElement("b");
    title.textContent = item.name || item.id;
    const note = document.createElement("span");
    note.textContent = copy("settings.archived");
    text.append(title, note);
    const restore = document.createElement("button");
    restore.type = "button";
    restore.textContent = copy("settings.restore");
    restore.onclick = async () => {
      try {
        await coding("projects/" + encodeURIComponent(item.id) + "/unarchive", {});
        await loadCoding();
      } catch (error) { errorBox.textContent = error.message; }
    };
    row.append(text, restore);
    return row;
  }));
}

function openProjectForm(record) {
  const dialog = document.querySelector("#projectDialog");
  const form = dialog.querySelector("form");
  form.reset();
  starterChoices(form, record ? [] : starters, locale);
  form.querySelector("[role=alert]").textContent = "";
  form.querySelector("h2").textContent = copy(record ? "coding.edit_project" : "coding.new_project");
  form.elements.id.disabled = !!record;
  const picker = enhanceRepoInput(form.elements.repos, {
    multiple: true, project: () => currentProject,
  });
  if (record) {
    for (const key of ["id", "name", "tasks_url", "max_active_tasks"]) form.elements[key].value = record[key] ?? "";
    picker.value = [record.primary_repo, ...(record.repos || []).filter(repo => repo !== record.primary_repo)]
      .filter(Boolean).join(", ");
  } else picker.value = "";
  const active = projects.filter(item => !item.archived_at).length;
  fillProjectCap(dialog.querySelector("#projectCap"), licenseStatus, locale, {
    active: record ? 0 : active, currentId: currentProject,
    onArchive: async id => {
      try {
        await coding("projects/" + encodeURIComponent(id) + "/archive", {});
        dialog.close();
        await loadCoding();
      } catch (error) { form.querySelector("[role=alert]").textContent = error.message; }
    },
  });
  dialog.showModal();
  form.onsubmit = async event => {
    event.preventDefault();
    const repos = form.elements.repos.value.split(",").map(item => item.trim()).filter(Boolean);
    const body = {
      name: form.elements.name.value, repos, primary_repo: repos[0] ?? null,
      tasks_url: form.elements.tasks_url.value || null,
      max_active_tasks: Number(form.elements.max_active_tasks.value) || null,
    };
    try {
      if (record) await coding("projects/" + record.id, body, "PUT");
      else {
        const created = await coding("projects", { ...body, id: form.elements.id.value,
          starter_preset: form.elements.starter_preset?.value });
        if (created.starter_brief) {
          try { sessionStorage.setItem("vibe.starter." + created.id, created.starter_brief); } catch { /* Storage disabled */ }
          location.assign("/vibe/?project=" + encodeURIComponent(created.id));
          return;
        }
      }
      dialog.close();
      await loadCoding();
    } catch (error) {
      form.querySelector("[role=alert]").textContent = error.message;
    }
  };
}
document.querySelector("#projectDialog button[value=close]").onclick = () => document.querySelector("#projectDialog").close();
document.querySelector("#newProject").onclick = () => openProjectForm();

document.querySelector("#archiveProject").onclick = async () => {
  const id = currentProject;
  if (!id || projects.find(item => item.id === id)?.archived_at) return;
  if (!confirm(copy("settings.confirm_archive", { id }))) return;
  try {
    await coding("projects/" + encodeURIComponent(id) + "/archive", {});
    await loadCoding();
  } catch (error) { errorBox.textContent = error.message; }
};
document.querySelector("#deleteProject").onclick = async () => {
  const id = document.querySelector("#deleteWorkspace").value;
  const workspace = workspaceProjects.find(item => item.id === id);
  if (!workspace) {
    errorBox.textContent = copy(workspaceProjects.length ? "settings.select_workspace_project" : "settings.no_workspace_project");
    return;
  }
  if (!confirm(copy("settings.confirm_delete", { id: workspace.name }))) return;
  try {
    await workspaceApi("/" + encodeURIComponent(workspace.id), "DELETE");
    await loadWorkspace();
  } catch (error) {
    errorBox.textContent = error.message;
  }
};

document.querySelector("#pauseAll").onclick = async event => {
  if (!confirm(copy("coding.confirm_pause_all"))) return;
  try {
    await coding("trust/kill-switch/pause", { scope: "tenant" });
    document.querySelector("#resumeAll").hidden = false;
  } catch (error) { errorBox.textContent = error.message; }
};
document.querySelector("#resumeAll").onclick = async () => {
  const reason = prompt(copy("coding.resume_reason"))?.trim();
  if (!reason) return;
  try {
    await coding("trust/kill-switch/resume", { scope: "tenant", reason });
    document.querySelector("#resumeAll").hidden = true;
  } catch (error) { errorBox.textContent = error.message; }
};

// What a chat message does while a task runs. Coding reads the same browser copy when it cannot load the setting.
const sendMode = document.querySelector("#sendMode");
let savedMode = "queue";
function showSendMode(mode) {
  sendMode.value = savedMode = mode;
  try { localStorage.setItem("vibe.coding.chat_send_mode", mode); } catch { /* Storage disabled */ }
}
sendMode.onchange = async () => {
  const status = document.querySelector("#sendModeStatus");
  status.textContent = errorBox.textContent = "";
  sendMode.disabled = true;
  try {
    showSendMode((await coding("preferences", { chat_send_mode: sendMode.value }, "PUT")).chat_send_mode);
    status.textContent = copy("coding.saved");
  } catch (error) {
    sendMode.value = savedMode;
    errorBox.textContent = error.message;
  } finally { sendMode.disabled = false; }
};
async function loadSendMode() {
  try { savedMode = localStorage.getItem("vibe.coding.chat_send_mode") === "steer" ? "steer" : "queue"; } catch { /* Storage disabled */ }
  sendMode.value = savedMode;
  showSendMode((await coding("preferences")).chat_send_mode);
}

async function loadCoding() {
  const data = await coding("projects?include_archived=1");
  starters = data.starter_presets ?? [];
  projects = data.projects || [];
  currentProject = data.active_project || projects[0]?.id || "default";
  renderProjects();
  const providers = data.providers || {};
  document.querySelector("#providerCards").replaceChildren(...Object.entries(providers).map(([name, info]) =>
    card(name, [info.model, info.type].filter(Boolean).join(" · "))));
  try {
    const state = await coding("state");
    document.querySelector("#machineCards").replaceChildren(...((state.nodes || []).length ? state.nodes.map(item =>
      card(item.node_id, [health(item.status), item.paused && copy("coding.status.paused")].filter(Boolean).join(" · "))) :
      [card(copy("coding.no_machines"), "")]));
    document.querySelector("#usageCards").replaceChildren(...Object.entries(state.provider_metrics || {}).map(([name, item]) =>
      card(name, copy("coding.active_of", { active: item.active_jobs ?? 0, max: item.max_concurrency || 1 }))));
  } catch { /* Core may be offline. */ }
  try {
    const { schedules } = await coding("v1/schedules");
    document.querySelector("#scheduleCards").replaceChildren(...((schedules || []).length ? schedules.map(item =>
      card(item.name, item.prompt || item.id)) : [card(copy("coding.schedule_none"), "")]));
  } catch { /* Schedules stay empty when Core is unavailable. */ }
  try {
    const { stops } = await coding("trust/kill-switch");
    document.querySelector("#resumeAll").hidden = !(stops || []).some(stop => stop.scope === "tenant");
  } catch { /* Trust controls stay in their default state. */ }
}

async function workspaceApi(path = "", method = "GET", body) {
  const response = await guardedFetch("/api/projects" + path, {
    method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || copy("coding.error.unavailable")), { data });
  return data;
}

const health = status => ["online", "offline", "stale"].includes(status) ? copy("coding." + status) : status;

async function loadWorkspace() {
  const data = await workspaceApi();
  workspaceProjects = data.projects || [];
  document.querySelector("#workspaceProjects").replaceChildren(...workspaceProjects.map(item =>
    card(item.name, [item.repo, item.role].filter(Boolean).join(" · "))));
  const select = document.querySelector("#deleteWorkspace");
  const chosen = select.value;
  select.replaceChildren(new Option(copy("settings.select_workspace"), ""),
    ...workspaceProjects.map(item => new Option(item.name, item.id)));
  select.value = workspaceProjects.some(item => item.id === chosen) ? chosen : "";
  const members = [];
  for (const project of workspaceProjects) {
    if (project.role !== "admin") continue;
    try {
      const shares = await workspaceApi("/" + encodeURIComponent(project.id) + "/shares");
      for (const share of shares.shares || []) members.push(card(share.display_name || share.user_id, project.name + " · " + share.role));
    } catch { /* Skip projects the account cannot list. */ }
  }
  document.querySelector("#memberList").replaceChildren(...(members.length ? members : [card(copy("settings.no_members"), "")]));
}

document.querySelector("#createWorkspace").onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  try {
    await workspaceApi("", "POST", { name: form.name.value, repo: form.repo.value || undefined });
    form.reset();
    await loadWorkspace();
  } catch (error) { errorBox.textContent = error.message; }
};

if (location.protocol !== "file:") {
  mountRepoPickers();
  loadStatus();
  fetch("/api/capabilities?view=workspace").then(response => response.json()).then(mountTrust).catch(() => {});
  loadCoding().catch(error => { errorBox.textContent = error.message; });
  loadWorkspace().catch(() => {});
  loadSendMode().catch(() => {});
  import("./help.mjs");
}
