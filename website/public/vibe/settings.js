import { starterChoices } from "./ui.mjs";
import { browserLanguage, localeFor } from "./languages.mjs";
import { formatDate, formatDateTime } from "./datetime.mjs";
import { t, translatedValue, showSuspension } from "./i18n.mjs";
import { guardedFetch, mountTrust } from "./trust.mjs";
import { enhanceRepoInput, mountRepoPickers } from "./repo-picker.mjs";
import { defaultCoreHome } from "./core-home.mjs";

const locale = browserLanguage();
const label = (key, values) => t("license." + key, locale, values);
const copy = (key, values) => t(key, locale, values);
const badge = document.querySelector("#status");
const detail = document.querySelector("#detail");
const message = document.querySelector("#message");
const errorBox = document.querySelector("#error");
const archivedKey = "vibe.coding.archived";

const archived = () => {
  try { return JSON.parse(localStorage.getItem(archivedKey) || "[]"); } catch { return []; }
};
const saveArchived = ids => {
  try { localStorage.setItem(archivedKey, JSON.stringify(ids)); } catch { /* Storage disabled */ }
};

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
  const renew = document.querySelector("#renewLicense");
  const href = typeof data.renewUrl === "string" && /^https:\/\//.test(data.renewUrl) ? data.renewUrl : "https://blasto.dev/";
  renew.href = href;
  renew.hidden = data.valid && data.mode !== "grace";
}

async function loadStatus() {
  try {
    const response = await fetch("/api/license/status", { cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (!response.ok && response.status !== 402) return;
    const data = await response.json();
    if (data.api_version !== "1" || typeof data.valid !== "boolean") return;
    display(data);
  } catch { /* Keep the static view. */ }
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
  };
}

async function coding(path, body, method = body ? "POST" : "GET") {
  const url = new URL("/api/coding/" + path, location.origin);
  if (!/^(?:v1\/|trust\/|projects|status)/.test(path) || path === "projects" && method === "GET") {
    url.searchParams.set("project", currentProject);
  }
  const response = await guardedFetch(url, {
    method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || copy("coding.error.unavailable")), { data });
  return data;
}

let currentProject = "default";
let projects = [], starters = [];
let workspaceProjects = [];
let workspaceCurrent;
let activityRevision = 0;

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
  const hidden = new Set(archived());
  const visible = projects.filter(item => !hidden.has(item.id));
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
  const hiddenProjects = projects.filter(item => hidden.has(item.id));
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
    restore.onclick = () => {
      saveArchived(archived().filter(id => id !== item.id));
      renderProjects();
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

document.querySelector("#archiveProject").onclick = () => {
  const id = currentProject;
  if (!id || archived().includes(id)) return;
  if (!confirm(copy("settings.confirm_archive", { id }))) return;
  saveArchived([...archived(), id]);
  renderProjects();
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

async function loadCoding() {
  const data = await coding("projects");
  starters = data.starter_presets ?? [];
  projects = data.projects || [];
  currentProject = data.active_project || projects[0]?.id || "default";
  renderProjects();
}

function machineCard(item) {
  const number = value => new Intl.NumberFormat(localeFor(locale), { maximumFractionDigits: 1 }).format(value);
  const join = (...parts) => parts.flat().filter(Boolean).join(" · ");
  const status = { online: copy("coding.online"), offline: copy("coding.offline"), stale: copy("coding.stale") }[item.status] ?? item.status;
  const { telemetry = {}, active_leases: leases = [] } = item;
  const server = item.role === "model_server";
  const article = document.createElement("article");
  const line = (tag, text, className = "") => {
    if (text) article.append(Object.assign(document.createElement(tag), { textContent: text, className }));
  };
  line("strong", join(item.node_id, status, item.paused === true && copy("coding.status.paused"), item.revoked && copy("coding.revoked")));
  line("p", server ? join(copy("coding.model_server"), item.backend, item.endpoint_url, item.models)
    : join(item.managed ? "Cloudflare Container" : item.hostname, item.version, item.repo, item.labels, item.providers));
  if (item.max_concurrency) {
    line("p", copy("coding.active_of", { active: number(server ? item.active_requests ?? 0 : leases.length), max: number(item.max_concurrency) }));
  }
  if (telemetry.disk_free_pct < 10) {
    const gib = bytes => number(bytes / 2 ** 30);
    line("p", copy("coding.low_disk", { free: gib(telemetry.disk_free_bytes), total: gib(telemetry.disk_total_bytes) }), "bad");
  }
  const actions = document.createElement("div");
  actions.className = "row";
  const act = (text, verb, question) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    if (question) button.className = "del";
    button.onclick = async () => {
      if (question && !confirm(question)) return;
      button.disabled = true;
      errorBox.textContent = "";
      try {
        await coding("nodes/" + encodeURIComponent(item.node_id) + "/" + verb, {});
        await loadMachines();
      } catch (error) { errorBox.textContent = error.message; }
      finally { button.disabled = false; }
    };
    actions.append(button);
  };
  if (item.revoked) act(copy("coding.delete"), "delete", copy("coding.confirm_delete_machine", { id: item.node_id }));
  else {
    if (item.paused === true) act(copy("coding.resume"), "resume");
    else act(copy("coding.pause"), "pause");
    act(copy("coding.revoke"), "revoke", copy("coding.confirm_revoke", { id: item.node_id }));
  }
  article.append(actions);
  return article;
}

async function loadMachines() {
  const list = document.querySelector("#machineList");
  if (!list.childElementCount) list.textContent = copy("ui.loading");
  try {
    const { nodes = [] } = await coding("state");
    if (nodes.length) list.replaceChildren(...nodes.map(machineCard));
    else list.textContent = copy("coding.no_machines");
  } catch (error) {
    if (!list.childElementCount) list.textContent = "";
    throw error;
  }
}

const machineDialog = document.querySelector("#machineDialog");
const joinCommand = document.querySelector("#joinCommand");
const showMachines = () => {
  if (activeSection?.dataset.section !== "machines") return;
  loadMachines().catch(error => { errorBox.textContent = error.message; });
};
document.querySelector("#addMachine").onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  errorBox.textContent = "";
  try {
    const { join_command } = await coding("nodes/tokens", {});
    joinCommand.textContent = join_command.replace(/^\S+ /, "blasto ");
    machineDialog.showModal();
  } catch (error) { errorBox.textContent = error.message; }
  finally { button.disabled = false; }
};
document.querySelector("#copyJoin").onclick = async () => {
  await navigator.clipboard.writeText(joinCommand.textContent);
  globalThis.BlastoUI.toast(copy("coding.copied"), { kind: "success" });
};
document.querySelector("#closeMachine").onclick = () => machineDialog.close();
// The command holds a one-time secret, so it leaves the page with the dialog.
machineDialog.onclose = () => {
  joinCommand.textContent = "";
  showMachines();
};

async function coreHome() {
  try {
    const data = await fetch("/api/app-switcher", { cache: "no-store" }).then(response => response.json());
    const url = data.switcher?.entitled_apps?.find(app => app.id === "core")?.web_url;
    if (typeof url === "string" && /^https?:\/\//.test(url)) return url.replace(/\/$/, "");
  } catch { /* Keep the Core address for this host. */ }
  return defaultCoreHome();
}

async function linkCore() {
  const home = await coreHome();
  for (const [id, path] of [["coreKeys", "/"], ["coreUsage", "/"],
    ["coreTrust", "/"], ["coreSchedules", "/"], ["coreSetup", "/"]]) {
    const link = document.querySelector("#" + id);
    if (link) link.href = home + path;
  }
}

async function workspaceApi(path = "", method = "GET", body) {
  const response = await guardedFetch("/api/projects" + path, {
    method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || copy("coding.error.unavailable")), { data });
  return data;
}

function activityRole(role) {
  return ["collaborator", "editor"].includes(role) ? copy("workspace." + role)
    : ["admin", "viewer"].includes(role) ? copy("setup.role." + role) : role;
}

async function showActivity(project) {
  workspaceCurrent = project;
  const section = document.querySelector("#projectActivity");
  section.hidden = !project;
  if (!project) return;
  document.querySelector("#activityTitle").textContent = project.name + " · " + copy("workspace.activity");
  const archived = Boolean(project.archived_at);
  document.querySelector("#postActivity").hidden = archived || project.role === "viewer";
  const version = ++activityRevision;
  const path = "/" + encodeURIComponent(project.id);
  const filter = document.querySelector("#markedActivity").checked ? "?marked=true" : "";
  const feed = document.querySelector("#activityFeed");
  feed.textContent = copy("ui.loading");
  const { activity } = await workspaceApi(path + "/activity" + filter);
  if (activityRevision !== version) return;
  feed.replaceChildren();
  if (!activity.length) {
    feed.textContent = copy("workspace.noActivity");
    return;
  }
  for (const entry of activity) {
    const node = document.createElement("div");
    node.className = "entry";
    const bot = entry.author?.kind === "bot";
    const kind = document.createElement("span");
    kind.className = bot ? "bot" : "human";
    kind.textContent = bot ? "◆ " + copy("workspace.bot") : copy("workspace.human");
    const author = document.createElement("strong");
    author.textContent = entry.author?.name || "";
    const when = document.createElement("small");
    when.textContent = formatDateTime(entry.created_at, locale);
    const message = document.createElement("p");
    message.textContent = entry.message;
    node.append(kind, author, " · " + (entry.kind || "") + " · ", when, message);
    if (entry.marked) {
      const mark = document.createElement("strong");
      mark.textContent = "★ " + (entry.mark_label || copy("workspace.star"));
      node.append(mark);
    }
    if (!archived && project.role !== "viewer") {
      const row = document.createElement("div");
      row.className = "row";
      const label = document.createElement("input");
      label.placeholder = copy("workspace.label");
      label.setAttribute("aria-label", label.placeholder);
      if (!entry.marked) row.append(label);
      const mark = document.createElement("button");
      mark.type = "button";
      mark.textContent = copy(entry.marked ? "workspace.unmark" : "workspace.mark");
      mark.onclick = async () => {
        try {
          await workspaceApi(path + "/activity/" + encodeURIComponent(entry.id) + "/mark", "PATCH",
            { marked: !entry.marked, mark_label: label.value.trim() });
          await showActivity(workspaceCurrent);
        } catch (error) { errorBox.textContent = error.message; }
      };
      row.append(mark);
      node.append(row);
    }
    feed.append(node);
  }
}

async function loadWorkspace(preferred) {
  const archived = document.querySelector("#showArchived").checked;
  const data = await workspaceApi(archived ? "?include_archived=1" : "");
  workspaceProjects = data.projects || [];
  document.querySelector("#workspaceProjects").replaceChildren(...workspaceProjects.map(item => {
    const extra = document.createElement("div");
    extra.className = "row";
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = copy("workspace.activity");
    open.onclick = () => showActivity(item).catch(error => { errorBox.textContent = error.message; });
    extra.append(open);
    if (item.role === "admin") {
      const archive = document.createElement("button");
      archive.type = "button";
      archive.textContent = copy(item.archived_at ? "workspace.unarchive" : "workspace.archive");
      archive.onclick = async () => {
        try {
          await workspaceApi("/" + encodeURIComponent(item.id) + (item.archived_at ? "/unarchive" : "/archive"), "POST", {});
          await loadWorkspace(item.id);
        } catch (error) { errorBox.textContent = error.message; }
      };
      extra.append(archive);
    }
    return card(item.name, [item.repo, activityRole(item.role), item.archived_at && copy("workspace.archived")].filter(Boolean).join(" · "), extra);
  }));
  const select = document.querySelector("#deleteWorkspace");
  const chosen = select.value;
  select.replaceChildren(new Option(copy("settings.select_workspace"), ""),
    ...workspaceProjects.map(item => new Option(item.name, item.id)));
  select.value = workspaceProjects.some(item => item.id === chosen) ? chosen : "";
  const shareTarget = document.querySelector("#shareTarget");
  const shareChosen = shareTarget.value;
  const adminProjects = workspaceProjects.filter(item => item.role === "admin");
  shareTarget.replaceChildren(...adminProjects.map(item => new Option(item.name, item.id)));
  shareTarget.value = adminProjects.some(item => item.id === shareChosen) ? shareChosen : adminProjects[0]?.id ?? "";
  const members = [];
  for (const project of adminProjects) {
    try {
      const shares = await workspaceApi("/" + encodeURIComponent(project.id) + "/shares");
      for (const share of shares.shares || []) {
        const extra = document.createElement("div");
        extra.className = "row";
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = copy("settings.remove_member");
        remove.onclick = async () => {
          try {
            await workspaceApi("/" + encodeURIComponent(project.id) + "/shares/" + encodeURIComponent(share.user_id), "DELETE");
            await loadWorkspace();
          } catch (error) { errorBox.textContent = error.message; }
        };
        extra.append(remove);
        const role = ["collaborator", "editor"].includes(share.role) ? copy("workspace." + share.role)
          : ["admin", "viewer"].includes(share.role) ? copy("setup.role." + share.role) : share.role;
        members.push(card(share.display_name || share.user_id, project.name + " · " + role, extra));
      }
    } catch { /* Skip projects the account cannot list. */ }
  }
  document.querySelector("#memberList").replaceChildren(...(members.length ? members : [card(copy("settings.no_members"), "")]));
  const selected = preferred || new URLSearchParams(location.search).get("project") || workspaceCurrent?.id;
  await showActivity(workspaceProjects.find(item => item.id === selected) ?? workspaceProjects.at(0));
}

document.querySelector("#showArchived").onchange = () => loadWorkspace().catch(error => { errorBox.textContent = error.message; });
document.querySelector("#markedActivity").onchange = () => showActivity(workspaceCurrent).catch(error => { errorBox.textContent = error.message; });
document.querySelector("#postActivity").onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  if (!workspaceCurrent) return;
  try {
    await workspaceApi("/" + encodeURIComponent(workspaceCurrent.id) + "/activity", "POST", { message: form.message.value });
    form.reset();
    await showActivity(workspaceCurrent);
  } catch (error) { errorBox.textContent = error.message; }
};

document.querySelector("#createWorkspace").onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  try {
    const created = await workspaceApi("", "POST", { name: form.name.value, repo: form.repo.value || undefined });
    form.reset();
    await loadWorkspace(created.project?.id);
  } catch (error) { errorBox.textContent = error.message; }
};

document.querySelector("#shareProject").onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  const recipient = form.recipient.value.trim();
  try {
    await workspaceApi("/" + encodeURIComponent(form.project.value) + "/shares", "POST",
      { [recipient.includes("@") ? "email" : "user_id"]: recipient, role: form.role.value });
    form.recipient.value = "";
    await loadWorkspace();
  } catch (error) { errorBox.textContent = error.message; }
};

async function setupApi(path, body, method = body ? "POST" : "GET") {
  const response = await fetch("/api/" + path, {
    method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.error || copy("coding.error.unavailable"));
  return data;
}

async function loadSetup() {
  const me = await setupApi("auth/me");
  const admin = ["owner", "admin"].includes(me.user?.role);
  document.querySelector("#setupAdmin").hidden = !admin;
  document.querySelector("#inviteMember").hidden = me.sso_enabled === true;
  if (admin) {
    try {
      const status = await setupApi("email/status");
      document.querySelector("#delivery").textContent = status.configured ?
        copy(status.tested ? "setup.accepted" : "setup.testPending") : copy("setup.outbox");
    } catch { /* Email status stays empty when Core is unavailable. */ }
  }
  const prefs = await setupApi("notifications/email/preferences");
  const form = document.querySelector("#preferences");
  for (const box of form.querySelectorAll("input")) box.checked = !!prefs[box.name];
  form.hidden = false;
}

document.querySelector("#testEmail").onclick = async () => {
  try {
    const status = await setupApi("email/test", {});
    document.querySelector("#delivery").textContent = copy(status.tested ? "setup.testSent" : "setup.localTest");
  } catch (error) { errorBox.textContent = error.message; }
};
document.querySelector("#inviteMember").onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  try {
    await setupApi("invites", { email: form.email.value });
    form.reset();
  } catch (error) { errorBox.textContent = error.message; }
};
document.querySelector("#preferences").onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  const data = {};
  for (const box of form.querySelectorAll("input")) data[box.name] = box.checked;
  try {
    await setupApi("notifications/email/preferences", data, "PUT");
    form.querySelector(".form-status").textContent = copy("setup.saved");
  } catch (error) { errorBox.textContent = error.message; }
};

if (location.protocol !== "file:") {
  mountRepoPickers();
  loadStatus();
  fetch("/api/capabilities?view=workspace").then(response => response.json()).then(mountTrust).catch(() => {});
  // Machines need the current project, so a direct link waits for it.
  loadCoding().catch(error => { errorBox.textContent = error.message; }).then(showMachines);
  document.querySelector("[data-section=machines]").addEventListener("click", showMachines);
  window.addEventListener("hashchange", showMachines);
  loadWorkspace().catch(() => {});
  loadSetup().catch(() => {});
  linkCore().catch(() => {});
  import("./help.mjs");
}
