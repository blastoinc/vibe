import { t } from "./i18n.mjs";
import { browserLanguage } from "./languages.mjs";

const lang = () => browserLanguage();
const label = (key, values) => t("repoPicker." + key, lang(), values);

export function listedRepos(data) {
  const rows = Array.isArray(data) ? data : Array.isArray(data?.repos) ? data.repos : [];
  return rows.map(item => typeof item === "string" ? { full_name: item } : item)
    .filter(item => item && typeof item.full_name === "string" && item.full_name.includes("/"));
}

export function filterRepos(repos, query) {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return repos;
  return repos.filter(item => item.full_name.toLowerCase().includes(needle));
}

export function repoUrl(fullName) {
  return "https://github.com/" + fullName;
}

export function repoName(value) {
  const text = String(value || "").trim();
  const github = text.match(/github\.com\/([^/]+\/[^/#?]+)/i);
  return github ? github[1].replace(/\.git$/, "") : text;
}

export function storedRepo(name, asUrl = false) {
  const text = String(name || "").trim();
  if (!asUrl || /^https?:\/\//i.test(text) || !text.includes("/")) return text;
  return repoUrl(text);
}

function configText(value, fallback = "") {
  return typeof value === "function" ? value() : (value ?? fallback);
}

export function createdName(data) {
  return data?.full_name || data?.repo?.full_name || "";
}

function node(tag, props = {}, ...children) {
  const item = document.createElement(tag);
  Object.assign(item, props);
  item.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return item;
}

// Core answers 403 without a reason of its own when the account has no GitHub connection.
export function notConnected(error) {
  return ["github_not_connected", "forbidden"].includes(error?.code) || error?.status === 403 && !error.code;
}

function splitNames(value) {
  return String(value || "").split(",").map(item => item.trim()).filter(Boolean);
}

async function coding(path, body) {
  const url = new URL("/api/coding/" + path, location.origin);
  const { guardedFetch } = await import("./trust.mjs");
  const response = await guardedFetch(url, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || label("createFailed")), { data, status: response.status, code: data.code });
  return data;
}

export function enhanceRepoInput(input, options = {}) {
  if (!input) return;
  if (input.tagName === "SELECT" && input.dataset.repoPicker !== "ready") {
    const next = node("input", { type: "hidden", id: input.id, name: input.name, required: input.required });
    input.replaceWith(next);
    return enhanceRepoInput(next, options);
  }
  if (input.dataset.repoPicker === "ready") {
    input.repoPicker?.configure(options);
    return input.repoPicker;
  }
  const config = { ...options };
  const multiple = config.multiple === true || input.dataset.multiple === "true";
  const asUrl = config.asUrl === true || input.dataset.asUrl === "true";
  const allowEmpty = () => config.allowEmpty ?? (input.dataset.allowEmpty === "true" || !input.required);
  const project = () => configText(config.project, new URLSearchParams(location.search).get("project") ?? "default");
  const accountId = () => configText(config.accountId);
  const host = node("div", { className: "repo-picker" + (config.compact || input.dataset.compact === "true" ? " compact" : "") });
  const hidden = input;
  hidden.dataset.repoPicker = "ready";
  hidden.classList.add("repo-picker-value");
  hidden.type = "hidden";
  hidden.removeAttribute("placeholder");

  const chips = node("div", { className: "repo-picker-chips", hidden: !multiple });
  const field = node("input", {
    type: "search", className: "repo-picker-search", autocomplete: "off",
    placeholder: config.placeholder || label("search"),
  });
  field.setAttribute("aria-label", config.ariaLabel || hidden.getAttribute("aria-label") || label("search"));
  field.setAttribute("aria-expanded", "false");
  field.setAttribute("role", "combobox");
  const list = node("div", { className: "repo-picker-list", hidden: true, role: "listbox" });
  const status = node("small", { className: "repo-picker-status", role: "status" });
  const manual = node("input", {
    type: asUrl ? "url" : "text", className: "repo-picker-manual", hidden: true,
    placeholder: config.manualPlaceholder || (asUrl ? label("manualUrl") : label("manual")),
  });
  manual.setAttribute("aria-label", manual.placeholder);
  host.append(chips, field, list, manual, status);
  hidden.after(host);

  let repos = [];
  let given = [];
  let loads = 0;
  let selected = [];
  let connected = false;
  let open = false;

  const valueOf = name => storedRepo(name, asUrl);
  const nameOf = repoName;

  function emit() {
    hidden.value = multiple ? selected.map(valueOf).join(", ") : (selected[0] ? valueOf(selected[0]) : "");
    hidden.dispatchEvent(new Event("input", { bubbles: true }));
    hidden.dispatchEvent(new Event("change", { bubbles: true }));
    config.onChange?.(hidden.value);
  }

  function renderChips() {
    chips.replaceChildren(...selected.map(name => {
      const chip = node("span", { className: "repo-picker-chip" }, name);
      const remove = node("button", { type: "button", className: "repo-picker-remove" }, "×");
      remove.setAttribute("aria-label", label("remove", { name }));
      remove.onclick = () => {
        selected = selected.filter(item => item !== name);
        renderChips();
        emit();
      };
      chip.append(remove);
      return chip;
    }));
    chips.hidden = !multiple || !selected.length;
    if (!multiple) field.value = selected[0] || "";
  }

  function close() {
    open = false;
    list.hidden = true;
    field.setAttribute("aria-expanded", "false");
  }

  function choose(name) {
    if (!name) {
      if (!multiple && allowEmpty()) selected = [];
    } else if (multiple) {
      if (!selected.includes(name)) selected = [...selected, name];
      field.value = "";
    } else selected = [name];
    renderChips();
    emit();
    close();
  }

  function row(label, action, extra) {
    const button = node("button", { type: "button", className: "repo-picker-option" }, label);
    if (extra) button.append(extra);
    button.onclick = action;
    return button;
  }

  function renderList() {
    const query = field.value;
    const matches = filterRepos(repos, query);
    const items = [];
    if (!multiple && allowEmpty()) items.push(row(config.noneLabel || label("none"), () => choose("")));
    for (const item of matches) {
      const badge = node("span", { className: "repo-picker-badge" },
        label(item.private === true ? "privateBadge" : "publicBadge"));
      badge.dataset.private = item.private === true ? "true" : "false";
      items.push(row(item.full_name, () => choose(item.full_name), badge));
    }
    if (!matches.length) items.push(node("p", { className: "repo-picker-empty" }, label("empty")));
    items.push(row(label("create"), () => openCreate(query)));
    list.replaceChildren(...items);
    list.hidden = false;
    open = true;
    field.setAttribute("aria-expanded", "true");
  }

  function openCreate(query) {
    close();
    const dialog = node("dialog", { className: "repo-picker-dialog" });
    const form = node("form");
    const name = node("input", { name: "name", required: true, value: query.includes("/") ? query.split("/").pop() : query });
    const org = node("input", { name: "org", value: query.includes("/") ? query.split("/")[0] : "" });
    const description = node("input", { name: "description" });
    const priv = node("input", { name: "private", type: "checkbox", checked: true });
    const error = node("p", { className: "bad", role: "alert" });
    form.append(
      node("h2", {}, label("createTitle")),
      node("label", {}, label("name"), name),
      node("label", {}, label("org"), org),
      node("label", {}, label("description"), description),
      node("label", { className: "repo-picker-private" }, priv, label("private")),
      error,
      node("div", { className: "row" },
        node("button", { className: "primary" }, label("createAction")),
        node("button", { type: "button" }, label("cancel"))),
    );
    form.querySelector("button[type=button]").onclick = () => dialog.close();
    form.onsubmit = async event => {
      event.preventDefault();
      error.textContent = "";
      status.textContent = label("creating");
      try {
        const body = {
          name: name.value.trim(),
          private: priv.checked,
          auto_init: true,
          project: project(),
        };
        if (org.value.trim()) body.org = org.value.trim();
        if (description.value.trim()) body.description = description.value.trim();
        if (accountId()) body.account_id = accountId();
        const created = await coding("github/repos?project=" + encodeURIComponent(project()), body);
        const fullName = createdName(created);
        if (!fullName) throw Error(label("createFailed"));
        if (!repos.some(item => item.full_name === fullName)) {
          repos = [{ full_name: fullName, private: created.private !== false && created.repo?.private !== false }, ...repos];
        }
        dialog.close();
        choose(fullName);
        status.textContent = label("created");
      } catch (failure) {
        error.textContent = failure.message || label("createFailed");
        status.textContent = "";
      }
    };
    dialog.append(form);
    dialog.addEventListener("close", () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    name.focus();
  }

  // Also brings the list back after a failed load.
  function useList() {
    const typing = document.activeElement === manual || status.contains(document.activeElement);
    connected = true;
    status.replaceChildren();
    manual.hidden = !asUrl;
    if (!field.hidden) return;
    field.hidden = false;
    manual.required = false;
    renderChips();
    if (typing) field.focus();
  }

  function useManual(error) {
    connected = false;
    field.hidden = true;
    list.hidden = true;
    chips.hidden = true;
    manual.hidden = false;
    manual.required = hidden.required;
    manual.value = multiple ? selected.map(valueOf).join(", ") : (selected[0] ? valueOf(selected[0]) : hidden.value);
    if (notConnected(error) || error?.code === "github_sign_in_ended") {
      const connect = node("button", { type: "button" }, label("connect"));
      connect.onclick = async () => {
        const { connectGithub } = await import("./github-connect.mjs");
        if (await connectGithub()) await api.reload();
      };
      return status.replaceChildren(label(notConnected(error) ? "unavailable" : "ended"), " ", connect);
    }
    const retry = node("button", { type: "button" }, t("ui.retry", lang()));
    retry.onclick = () => api.reload();
    status.replaceChildren(label("loadFailed"), " ", retry);
  }

  manual.oninput = () => {
    selected = splitNames(manual.value).map(nameOf);
    hidden.value = manual.value.trim();
    hidden.dispatchEvent(new Event("input", { bubbles: true }));
    hidden.dispatchEvent(new Event("change", { bubbles: true }));
    config.onChange?.(hidden.value);
  };

  field.onfocus = () => { if (connected) renderList(); };
  field.oninput = () => { if (connected) renderList(); };
  field.onkeydown = event => {
    if (event.key === "Escape") close();
    if (event.key === "Enter") {
      event.preventDefault();
      const typed = field.value.trim();
      const match = filterRepos(repos, typed)[0];
      if (match) choose(match.full_name);
      else if (/^https?:\/\//i.test(typed) || typed.includes("/")) choose(nameOf(typed));
    }
  };
  document.addEventListener("click", event => {
    if (open && !host.contains(event.target)) close();
  });

  // Resolves to the repository names, or to nothing after a failure. Only the latest load counts.
  async function load() {
    const request = ++loads;
    try {
      const query = new URLSearchParams({ project: project() });
      if (accountId()) query.set("account_id", accountId());
      const found = listedRepos(await coding("github/repos?" + query));
      if (request !== loads) return;
      repos = found;
      addGiven();
      useList();
      return found.map(item => item.full_name);
    } catch (error) {
      if (request !== loads) return;
      if (given.length) useList();
      else useManual(error);
    }
  }

  function addGiven() {
    const extra = given.map(full_name => ({ full_name, private: repos.find(item => item.full_name === full_name)?.private }));
    repos = [...extra, ...repos.filter(item => !given.includes(item.full_name))];
  }

  const api = {
    get value() { return hidden.value; },
    set value(next) {
      selected = splitNames(next).map(nameOf);
      renderChips();
      hidden.value = multiple ? selected.map(valueOf).join(", ") : (selected[0] ? valueOf(selected[0]) : "");
      if (!connected) manual.value = hidden.value;
    },
    setRepos(names) {
      given = names.filter(Boolean);
      addGiven();
      if (given.length) useList();
    },
    reload: load,
    configure(next = {}) { Object.assign(config, next); },
    input: hidden,
  };
  hidden.repoPicker = api;
  hidden.form?.addEventListener("reset", () => { api.value = ""; });
  selected = splitNames(hidden.value).map(nameOf);
  renderChips();
  load();
  return api;
}

export function mountRepoPickers(root = document) {
  for (const input of root.querySelectorAll("[data-repo-picker]")) {
    if (input.dataset.repoPicker === "ready") continue;
    enhanceRepoInput(input, {
      multiple: input.dataset.multiple === "true",
      asUrl: input.dataset.asUrl === "true",
      compact: input.dataset.compact === "true",
      ...(input.dataset.allowEmpty === "true" ? { allowEmpty: true } : {}),
    });
  }
}
