import { mountSchedules } from "./schedules.mjs";
import { showSuspension, t } from "./i18n.mjs";

import { guardedFetch } from "./trust.mjs";
import { browserLanguage } from "./languages.mjs";
import { formatDateTime } from "./datetime.mjs";

const locale = browserLanguage();
const byId = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const user = params.get("user_id") || "default";
const workspace = params.get("workspace_id") || "default";
byId("identity").textContent = user + " / " + workspace;
const repo = element("input", "");
repo.name = "repo";
repo.placeholder = t("schedules.optionalRepo", locale);
repo.setAttribute("aria-label", repo.placeholder);
byId("create").querySelector("button").before(repo);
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

function run(task) {
  byId("error").textContent = "";
  task().catch(error => {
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
  node.onclick = () => run(task);
  return node;
}

function list(id, projects) {
  const nav = byId(id);
  nav.textContent = projects.length ? "" : "No projects yet";
  for (const project of projects) {
    const node = button(project.name, () => select(project));
    node.dataset.id = project.id;
    nav.append(node);
  }
}

async function load(preferred) {
  const [{ projects, user_id }, { projects: shared }] = await Promise.all([api(), api("/shared")]);
  byId("identity").textContent = user_id + " / " + workspace;
  const mine = projects.filter(p => p.owner_user_id === user_id && p.workspace_id === workspace);
  list("mine", mine);
  list("shared", shared);
  const project = projects.find(p => p.id === preferred) || mine[0] || shared[0];
  if (project) await select(project);
}

async function select(project) {
  if (current?.id !== project.id) {
    mountSchedules(byId("schedules"), project, api, locale);
    byId("invite").reset();
    byId("post").reset();
  }
  current = project;
  const version = ++revision;
  const path = "/" + encodeURIComponent(project.id);
  for (const node of document.querySelectorAll("nav button")) {
    node.setAttribute("aria-current", node.dataset.id === project.id);
  }
  byId("title").textContent = project.name + " · " + project.role;
  byId("activity").hidden = false;
  byId("sharing").hidden = project.role !== "admin";
  byId("post").hidden = project.role === "viewer";
  byId("shares").replaceChildren();
  byId("feed").textContent = "Loading…";
  const filter = byId("marked").checked ? "?marked=true" : "";
  const [{ activity }, access] = await Promise.all([
    api(path + "/activity" + filter), project.role === "admin" && api(path + "/shares"),
  ]);
  if (revision !== version) return;
  for (const share of access?.shares ?? []) {
    const row = element("div", share.user_id + " · " + share.role, "row");
    row.append(button("Remove", async () => {
      await api(path + "/shares/" + encodeURIComponent(share.user_id), "DELETE");
      await load(current.id);
    }));
    byId("shares").append(row);
  }
  byId("feed").textContent = activity.length ? "" : "No matching activity";
  for (const entry of activity) {
    const node = element("div", "", "entry");
    const bot = entry.author.kind === "bot";
    node.append(element("span", bot ? "◆ Bot" : "Human", bot ? "bot" : "human"),
      element("strong", entry.author.name), " · " + entry.kind + " · ",
      element("small", formatDateTime(entry.created_at, locale)), element("p", entry.message));
    if (entry.marked) node.append(element("strong", "★ " + (entry.mark_label || "Marked")));
    if (project.role !== "viewer") {
      const label = element("input", "");
      label.placeholder = "Optional mark label";
      label.setAttribute("aria-label", label.placeholder);
      const row = element("div", "", "row");
      if (!entry.marked) row.append(label);
      row.append(button(entry.marked ? "Unmark" : "Mark", async () => {
        await api(path + "/activity/" + encodeURIComponent(entry.id) + "/mark", "PATCH",
          { marked: !entry.marked, mark_label: label.value.trim() });
        await select(current);
      }));
      node.append(row);
    }
    byId("feed").append(node);
  }
}

function form(id, submit) {
  byId(id).onsubmit = event => {
    event.preventDefault();
    const form = event.target;
    run(async () => {
      const result = await submit(Object.fromEntries(new FormData(form)));
      form.reset();
      await load(result.project?.id ?? current.id);
    });
  };
}

form("create", data => api("", "POST", data));
form("invite", ({ recipient, role }) => api("/" + encodeURIComponent(current.id) + "/shares",
  "POST", { [recipient.includes("@") ? "email" : "user_id"]: recipient, role }));
form("post", data => api("/" + encodeURIComponent(current.id) + "/activity", "POST", data));
byId("marked").onchange = () => run(() => select(current));
run(() => load());
