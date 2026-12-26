import { action, starterChoices } from "./ui.mjs";
import { mountSchedules } from "./schedules.mjs";
import { showSuspension, t } from "./i18n.mjs";

import { guardedFetch } from "./trust.mjs";
import { browserLanguage } from "./languages.mjs";
import { formatDateTime } from "./datetime.mjs";
import { enhanceRepoInput } from "./repo-picker.mjs";
import { fillProjectCap, loadLicense, mountTrialBanner } from "./upsell.mjs";

const locale = browserLanguage();
const word = key => t("workspace." + key, locale);
const roleName = role => ["collaborator", "editor"].includes(role) ? word(role) :
  ["admin", "viewer"].includes(role) ? t("setup.role." + role, locale) : role;
const byId = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const user = params.get("user_id") || "default";
const workspace = params.get("workspace_id") || "default";
byId("identity").textContent = user + " / " + workspace;
const repo = element("input", "");
repo.name = "repo";
repo.dataset.repoPicker = "";
repo.dataset.allowEmpty = "true";
repo.placeholder = t("schedules.optionalRepo", locale);
repo.setAttribute("aria-label", repo.placeholder);
byId("create").querySelector("button").before(repo);
enhanceRepoInput(repo, { allowEmpty: true, ariaLabel: repo.placeholder });
let current;
let revision = 0;

async function api(path = "", method = "GET", body) {
  const response = await guardedFetch("/api/projects" + path, {
    method, body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", "X-Blasto-User-Id": user,
      "X-Blasto-Workspace-Id": workspace },
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { data });
  return data;
}

function run(task, control, toast) {
  byId("error").textContent = "";
  if (control) return action(control, task, {
    toast, onError: error => showSuspension(byId("error"), error.data, locale),
  });
  return task().catch(error => {
    const node = byId("error");
    if (!showSuspension(node, error.data, locale)) node.textContent = error.message;
  });
}

function element(tag, text, className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function button(text, task) {
  const node = element("button", text);
  node.onclick = () => run(task, node);
  return node;
}

function list(id, projects) {
  const nav = byId(id);
  nav.textContent = projects.length ? "" : word("empty");
  for (const project of projects) {
    const node = element("button", project.archived_at ? project.name + " · " + word("archived") : project.name);
    node.onclick = () => run(() => select(project));
    node.dataset.id = project.id;
    nav.append(node);
  }
}

function listQuery() {
  return byId("showArchived").checked ? "?include_archived=1" : "";
}

async function load(preferred) {
  const query = listQuery();
  const [{ projects, user_id, starter_presets }, { projects: shared }] = await Promise.all([api(query), api("/shared" + query)]);
  byId("identity").textContent = user_id + " / " + workspace;
  starterChoices(byId("create"), starter_presets, locale);
  const mine = projects.filter(p => p.owner_user_id === user_id && p.workspace_id === workspace);
  const license = await loadLicense();
  mountTrialBanner(license, locale);
  fillProjectCap(byId("projectCap"), license, locale, {
    active: mine.filter(item => !item.archived_at).length,
    currentId: mine.find(item => !item.archived_at)?.id,
    onArchive: async id => {
      await api("/" + encodeURIComponent(id) + "/archive", "POST", {});
      await load();
    },
  });
  list("mine", mine);
  list("shared", shared);
  const project = projects.find(p => p.id === preferred) || mine[0] || shared[0];
  if (project) await select(project);
  else {
    current = undefined;
    byId("title").textContent = word("start");
    byId("archivedNote").hidden = true;
    byId("manage").hidden = true;
    byId("activity").hidden = true;
    byId("sharing").hidden = true;
    byId("schedules").hidden = true;
  }
}

function manage(project) {
  const archived = Boolean(project.archived_at);
  const admin = project.role === "admin";
  byId("archivedNote").hidden = !archived;
  byId("archivedNote").textContent = archived
    ? t("workspace.archivedAt", locale, { time: formatDateTime(project.archived_at, locale) }) : "";
  const bar = byId("manage");
  bar.replaceChildren();
  bar.hidden = !admin;
  if (!admin) return;
  const path = "/" + encodeURIComponent(project.id);
  if (archived) {
    bar.append(button(word("unarchive"), async () => {
      await api(path + "/unarchive", "POST", {});
      await load(project.id);
    }));
  } else {
    bar.append(button(word("archive"), async () => {
      await api(path + "/archive", "POST", {});
      await load(byId("showArchived").checked ? project.id : undefined);
    }));
  }
  bar.append(button(word("delete"), () => confirmDelete(project)));
}

function confirmDelete(project) {
  byId("deleteMessage").textContent = t("workspace.confirmDelete", locale, { name: project.name });
  byId("deleteDialog").showModal();
}

async function select(project) {
  const archiveChanged = Boolean(current?.archived_at) !== Boolean(project.archived_at);
  if (current?.id !== project.id || archiveChanged) {
    if (project.archived_at) {
      byId("schedules").hidden = true;
      byId("schedules").replaceChildren();
    } else mountSchedules(byId("schedules"), project, api, locale);
    byId("invite").reset();
    byId("post").reset();
  }
  current = project;
  const version = ++revision;
  const path = "/" + encodeURIComponent(project.id);
  for (const node of document.querySelectorAll("aside nav button")) {
    node.setAttribute("aria-current", node.dataset.id === project.id);
  }
  byId("title").textContent = project.name + " · " + roleName(project.role);
  byId("starterBrief")?.remove();
  if (project.starter_brief) {
    const brief = element("p", project.starter_brief);
    brief.id = "starterBrief";
    byId("title").after(brief);
  }
  manage(project);
  const archived = Boolean(project.archived_at);
  byId("activity").hidden = false;
  byId("sharing").hidden = archived || project.role !== "admin";
  byId("post").hidden = archived || project.role === "viewer";
  byId("shares").replaceChildren();
  byId("feed").textContent = t("ui.loading", locale);
  const filter = byId("marked").checked ? "?marked=true" : "";
  const [{ activity }, access] = await Promise.all([
    api(path + "/activity" + filter), !archived && project.role === "admin" && api(path + "/shares"),
  ]);
  if (revision !== version) return;
  for (const share of access?.shares ?? []) {
    const row = element("div", share.user_id + " · " + roleName(share.role), "row");
    row.append(button(word("remove"), async () => {
      await api(path + "/shares/" + encodeURIComponent(share.user_id), "DELETE");
      await load(current.id);
    }));
    byId("shares").append(row);
  }
  byId("feed").textContent = activity.length ? "" : word("noActivity");
  for (const entry of activity) {
    const node = element("div", "", "entry");
    const bot = entry.author.kind === "bot";
    node.append(element("span", bot ? "◆ " + word("bot") : word("human"), bot ? "bot" : "human"),
      element("strong", entry.author.name), " · " + entry.kind + " · ",
      element("small", formatDateTime(entry.created_at, locale)), element("p", entry.message));
    if (entry.marked) node.append(element("strong", "★ " + (entry.mark_label || word("star"))));
    if (!archived && project.role !== "viewer") {
      const label = element("input", "");
      label.placeholder = word("label");
      label.setAttribute("aria-label", label.placeholder);
      const row = element("div", "", "row");
      if (!entry.marked) row.append(label);
      row.append(button(entry.marked ? word("unmark") : word("mark"), async () => {
        await api(path + "/activity/" + encodeURIComponent(entry.id) + "/mark", "PATCH",
          { marked: !entry.marked, mark_label: label.value.trim() });
        await select(current);
      }));
      node.append(row);
    }
    byId("feed").append(node);
  }
}

function form(id, success, submit) {
  byId(id).onsubmit = event => {
    event.preventDefault();
    const form = event.target;
    run(async () => {
      const result = await submit(Object.fromEntries(new FormData(form)));
      form.reset();
      // A failed refresh must not offer to repeat a committed write.
      await run(() => load(result.project?.id ?? current.id));
    }, event.submitter || form.querySelector("button"), word(success));
  };
}

form("create", "created", data => api("", "POST", data));
form("invite", "sharedSaved", ({ recipient, role }) => api("/" + encodeURIComponent(current.id) + "/shares",
  "POST", { [recipient.includes("@") ? "email" : "user_id"]: recipient, role }));
form("post", "posted", data => api("/" + encodeURIComponent(current.id) + "/activity", "POST", data));
byId("marked").onchange = () => run(() => select(current));
byId("showArchived").onchange = () => run(() => load(current?.id));
byId("cancelDelete").onclick = () => byId("deleteDialog").close();
byId("confirmDelete").onclick = () => {
  const project = current;
  if (!project) return;
  run(async () => {
    byId("deleteDialog").close();
    await api("/" + encodeURIComponent(project.id), "DELETE");
    // A failed refresh must not offer to repeat a committed deletion.
    await run(() => load());
  }, byId("confirmDelete"), word("deleted"));
};
// Imports link to /vibe/index.html?project=ID.
run(() => load(params.get("project")));
