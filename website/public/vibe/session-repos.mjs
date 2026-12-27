// The dialog that chooses the repositories of a new session and adds repositories to the project.
import { t } from "./i18n.mjs";
import { browserLanguage } from "./languages.mjs";
import { badgeOf, coding, filterRepos, listedRepos, node, notConnected, openCreate, repoName } from "./repo-picker.mjs";

const label = (key, values) => t("sessionRepos." + key, browserLanguage(), values);
// The server checks this limit again.
const most = 10;

/** The saved choice without repositories that left the project. A project that lists repositories always uses one. */
export function sessionChoice(saved, project) {
  const own = project?.repos ?? [];
  const names = String(saved ?? "").split(",").filter(name => name && (!own.length || own.includes(name))).slice(0, most);
  return names.length || !project?.primary_repo ? names : [project.primary_repo];
}

/** Adds one repository to the project as Core has it now and answers with the whole list. */
export async function addToProject(id, name) {
  const { projects } = await coding("projects");
  const repos = projects.find(item => item.id === id)?.repos ?? [];
  if (repos.includes(name)) return repos;
  await coding("projects/" + encodeURIComponent(id), { repos: [...repos, name] }, "PUT");
  return [...repos, name];
}

/**
 * Opens the dialog. The first chosen repository is the main one. own lists the repositories of the project,
 * and a project without any can use every repository of the GitHub account.
 */
export function openSessionRepos({ project, accountId, own, chosen, onAdded, onDone }) {
  let listed = own, picked = chosen, github = [], loading = false, failure, busy = "";
  const dialog = node("dialog", { className: "session-repos" });
  const title = node("h2", { id: "sessionReposTitle" }, label("title"));
  const search = node("input", { type: "search", autocomplete: "off", placeholder: label("search") });
  const list = node("div", { className: "session-repos-list" });
  const note = node("p", { className: "session-repos-note", role: "status" });
  const error = node("p", { className: "bad", role: "alert" });
  dialog.setAttribute("aria-labelledby", title.id);
  search.setAttribute("aria-label", label("search"));

  function button(text, className, action) {
    const item = node("button", { type: "button", className }, text);
    item.onclick = action;
    return item;
  }

  function toggle(name) {
    picked = picked.includes(name) ? picked.filter(item => item !== name) : [...picked, name];
    render();
  }

  async function add(name) {
    if (busy) return;
    busy = name;
    error.textContent = "";
    render();
    try {
      const repos = await addToProject(project, name);
      // The first repository of a project ends the free choice, so only listed ones stay picked.
      picked = picked.filter(item => repos.includes(item));
      if (!picked.includes(name) && picked.length < most) picked = [...picked, name];
      listed = repos;
      onAdded(repos, project);
      note.textContent = label("added", { name });
    } catch (problem) { error.textContent = problem.message || label("addFailed"); }
    busy = "";
    render();
  }

  function choice(item, addable) {
    const name = item.full_name, index = picked.indexOf(name);
    const box = node("input", { type: "checkbox", checked: index >= 0, disabled: index < 0 && picked.length >= most });
    box.dataset.repo = name;
    box.onchange = () => toggle(name);
    const row = node("div", { className: "session-repos-row" }, node("label", {}, box, node("span", {}, name)));
    if (item.private !== undefined) row.append(badgeOf(item));
    if (index === 0 && picked.length > 1) row.append(node("span", { className: "session-repos-main" }, label("main")));
    if (index > 0) {
      const main = button(label("makeMain"), "", () => {
        picked = [name, ...picked.filter(other => other !== name)];
        render();
      });
      main.setAttribute("aria-label", label("makeMainNamed", { name }));
      row.append(main);
    }
    if (addable) row.append(addButton(name));
    return row;
  }

  function addButton(name) {
    const item = button(label(busy === name ? "adding" : "add"), "", () => add(name));
    item.disabled = !!busy;
    item.setAttribute("aria-label", label("addNamed", { name }));
    return item;
  }

  function section(heading, rows, hint) {
    return node("section", {}, node("h3", {}, heading), hint && node("p", { className: "session-repos-note" }, hint), ...rows);
  }

  function render() {
    const focused = document.activeElement?.dataset?.repo;
    const typed = repoName(search.value), limited = listed.length > 0;
    const known = name => github.find(item => item.full_name === name) ?? { full_name: name };
    const others = github.filter(item => !listed.includes(item.full_name));
    // A picked or typed repository that GitHub did not list stays usable.
    for (const name of [...(limited ? [] : picked), ...(/^[\w.-]+\/[\w.-]+$/.test(typed) ? [typed] : [])]) {
      if (![...listed, ...others.map(item => item.full_name)].some(item => item.toLowerCase() === name.toLowerCase())) others.unshift({ full_name: name });
    }
    const found = filterRepos(others, typed), parts = [];
    if (limited) {
      const rows = filterRepos(listed.map(known), typed).map(item => choice(item));
      parts.push(section(label("inProject"), rows.length ? rows : [node("p", { className: "session-repos-note" }, label("empty"))]));
    }
    const rows = found.map(item => limited
      ? node("div", { className: "session-repos-row" }, node("span", {}, item.full_name), item.private !== undefined && badgeOf(item), addButton(item.full_name))
      : choice(item, true));
    if (loading) rows.push(node("p", { className: "session-repos-note", role: "status" }, label("loading")));
    else if (failure) {
      rows.push(node("p", { className: "session-repos-note" }, label(notConnected(failure) ? "notConnected" : "loadFailed"), " ",
        !notConnected(failure) && button(t("ui.retry", browserLanguage()), "", load)));
    } else if (!rows.length) rows.push(node("p", { className: "session-repos-note" }, label("empty")));
    parts.push(section(label(limited ? "addToProject" : "yourRepos"), rows, !limited && label("openProject")));
    const top = list.scrollTop;
    list.replaceChildren(...parts);
    list.scrollTop = top;
    // The rows are new, so keyboard focus moves to the same repository again.
    if (focused) [...list.querySelectorAll("input")].find(item => item.dataset.repo === focused)?.focus();
    done.disabled = !!busy || limited && !picked.length;
  }

  async function load() {
    loading = true;
    failure = undefined;
    render();
    try {
      const query = new URLSearchParams({ project });
      if (accountId) query.set("account_id", accountId);
      github = listedRepos(await coding("github/repos?" + query));
    } catch (problem) { failure = problem; }
    loading = false;
    render();
  }

  const done = button(label("done"), "primary", () => {
    onDone(picked);
    dialog.close();
  });
  const create = button(label("create"), "", () => openCreate({ query: search.value.trim(), project, accountId,
    onCreated: item => {
      github = [item, ...github];
      search.value = "";
      return add(item.full_name);
    } }));
  search.oninput = render;
  dialog.append(title, node("p", { className: "session-repos-note" }, label("help")), search, list, note, error,
    node("div", { className: "row" }, done, button(label("cancel"), "", () => dialog.close()), create));
  // A click on the backdrop reaches the dialog itself.
  dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return load();
}
