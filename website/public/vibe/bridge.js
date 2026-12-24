import { action, trackForm } from "./ui.mjs";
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
  const nav = find("aside nav");
  const article = find("article");
  nav.replaceChildren();
  article.replaceChildren();
  const current = projects.find(row => row.id === selected) ?? projects[0];
  if (!current) return add(article, "p", t("workspace.startTimeline", locale));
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
  add(article, "h3", t("workspace.conversations", locale));
  add(article, "p", current.linked_threads.join(" · ") || t("workspace.noConversations", locale));
  add(article, "h3", t("workspace.timeline", locale));
  const form = add(article, "form");
  const note = add(form, "input");
  note.required = true;
  note.placeholder = t("workspace.shareNote", locale);
  note.setAttribute("aria-label", note.placeholder);
  add(form, "button", t("workspace.post", locale));
  form.onsubmit = event => {
    event.preventDefault();
    action(event.submitter || form.querySelector("button"), async () => {
      await api("vibe/projects/" + current.id + "/context", "POST", { summary: note.value });
      await refresh().catch(showError);
    }, { toast: t("workspace.posted", locale) });
  };
  for (const entry of current.context_entries.reverse()) {
    const item = add(article, "section");
    add(item, "small", [entry.origin, entry.author, entry.thread_id,
      formatDateTime(entry.created_at, locale)].filter(Boolean).join(" · "));
    add(item, "p", entry.summary);
    if (entry.details) {
      const details = add(item, "details");
      add(details, "summary", t("ui.details", locale));
      add(details, "pre", JSON.stringify(entry.details, null, 2));
    }
  }
}

find("#refresh").onclick = event => action(event.currentTarget, refresh);
find("#create").onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  action(event.submitter || form.querySelector("button"), async () => {
    const { project } = await api("vibe/projects", "POST", Object.fromEntries(new FormData(form)));
    selected = project.id;
    form.reset();
    await refresh().catch(showError);
  }, { toast: t("workspace.created", locale) });
};

async function setup() {
  const { config, fields, recommended } = await api("storage/config");
  const form = find("#storage");
  const output = find("output");
  for (const [group, choices] of Object.entries(fields)) {
    const box = add(find("#providers"), "fieldset");
    add(box, "legend", t(group === "database" ? "database.title" : "workspace.objects", locale));
    const select = add(add(box, "label", t("vcs.provider", locale)), "select");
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
  const save = trackForm(form);
  form.oninput = () => { output.value = ""; };
  form.onsubmit = event => {
    event.preventDefault();
    const test = event.submitter?.value === "test";
    const button = event.submitter || form.querySelector("[value=save]");
    action(button, async () => {
      const data = { database: {}, object_storage: {} };
      for (const [name, value] of new FormData(form)) {
        const [group, key] = name.split(".");
        if (value) data[group][key] = value;
      }
      output.value = "";
      if (test) {
        await api("storage/test", "POST", data);
        output.value = t("workspace.valid", locale);
      } else {
        await save(() => api("storage/config", "PUT", data));
        Object.assign(config, data);
      }
    }, { toast: !test && t("ui.savedNow", locale) });
  };
}

refresh().catch(showError);
setup().catch(showError);
