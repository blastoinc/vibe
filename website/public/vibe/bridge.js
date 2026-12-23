import { guardedFetch } from "./trust.mjs";
import { browserLanguage } from "./languages.mjs";
import { formatDateTime } from "./datetime.mjs";
import { t, translatedValue } from "./i18n.mjs";

const locale = browserLanguage();
const find = selector => document.querySelector(selector);
let selected;

async function api(path, method = "GET", data) {
  find("#error").textContent = "";
  const response = await guardedFetch("/api/" + path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.ok) {
    const failed = result.checks?.filter(check => !check.ok).map(check => check.field);
    throw new Error([result.message, ...(failed ?? [])].join(" · "));
  }
  return result;
}

function showError(error) {
  find("#error").textContent = error.message;
}

function add(parent, tag, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}

async function refresh() {
  const { projects } = await api("vibe/projects");
  const nav = find("nav");
  const article = find("article");
  nav.replaceChildren();
  article.replaceChildren();
  const current = projects.find(row => row.id === selected) ?? projects[0];
  if (!current) return add(article, "p", "Add a project to start a shared timeline.");
  selected = current.id;
  function tree(parent, container) {
    for (const row of projects.filter(project => project.parent_id === parent)) {
      const button = add(container, "button", row.name);
      button.setAttribute("aria-current", row === current);
      button.onclick = () => {
        selected = row.id;
        refresh().catch(showError);
      };
      tree(row.id, add(container, "div"));
    }
  }
  tree(null, nav);
  add(article, "small", current.status);
  add(article, "h2", current.name);
  add(article, "p", current.description);
  add(article, "h3", "Linked Bot conversations");
  add(article, "p", current.linked_threads.join(" · ") || "No conversations linked yet.");
  add(article, "h3", "Shared timeline");
  const form = add(article, "form");
  const note = add(form, "input");
  note.required = true;
  note.placeholder = "Share a note with Bots";
  note.setAttribute("aria-label", note.placeholder);
  add(form, "button", "Post");
  form.onsubmit = event => {
    event.preventDefault();
    api("vibe/projects/" + current.id + "/context", "POST", { summary: note.value })
      .then(refresh).catch(showError);
  };
  for (const entry of current.context_entries.reverse()) {
    const item = add(article, "section");
    add(item, "small", [entry.origin, entry.author, entry.thread_id,
      formatDateTime(entry.created_at, locale)].filter(Boolean).join(" · "));
    add(item, "p", entry.summary);
    if (entry.details) {
      const details = add(item, "details");
      add(details, "summary", "Details");
      add(details, "pre", JSON.stringify(entry.details, null, 2));
    }
  }
}

find("#refresh").onclick = () => refresh().catch(showError);
find("#create").onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  api("vibe/projects", "POST", Object.fromEntries(new FormData(form))).then(({ project }) => {
    selected = project.id;
    form.reset();
    return refresh();
  }).catch(showError);
};

async function setup() {
  const { config, fields, recommended } = await api("storage/config");
  const form = find("#storage");
  const output = find("output");
  for (const [group, choices] of Object.entries(fields)) {
    const box = add(find("#providers"), "fieldset");
    add(box, "legend", group.replaceAll("_", " "));
    const select = add(add(box, "label", "Provider"), "select");
    select.name = group + ".provider";
    for (const key of Object.keys(choices)) {
      const label = group === "database" ? translatedValue("database." + key, locale, key) : key;
      select.add(new Option(recommended?.[group] === key ? `${label} (${t("database.recommended", locale)})` : label, key));
    }
    select.value = config[group].provider;
    const inputs = add(box, "div");
    select.onchange = () => {
      inputs.replaceChildren();
      for (const spec of choices[select.value]) {
        const key = spec.replace(/\?$/, "");
        const input = add(add(inputs, "label", spec), "input");
        input.name = group + "." + key;
        if (select.value === config[group].provider) input.value = config[group][key] ?? "";
      }
    };
    select.onchange();
  }
  form.oninput = () => { output.value = ""; };
  form.onsubmit = event => {
    event.preventDefault();
    const data = { database: {}, object_storage: {} };
    for (const [name, value] of new FormData(form)) {
      const [group, key] = name.split(".");
      if (value) data[group][key] = value;
    }
    const test = event.submitter?.value === "test";
    output.value = "";
    api(test ? "storage/test" : "storage/config", test ? "POST" : "PUT", data)
      .then(() => {
        if (!test) Object.assign(config, data);
        output.value = test ? "Valid configuration · Offline check only" : "Saved";
      }).catch(showError);
  };
}

refresh().catch(showError);
setup().catch(showError);
