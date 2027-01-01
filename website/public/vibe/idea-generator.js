// Local files cannot import JSON modules in browsers with opaque file origins.
if (location.protocol === "file:") {
  const script = document.createElement("script");
  script.src = "idea-preview.js";
  script.onload = () => initializeIdeas(window.ideaPreview);
  document.head.append(script);
} else {
  import("./ui.mjs").then(() => {
    // The worksheet recognizes its default English summary, so this page needs English beside its own language.
    import("./i18n.mjs").then(async i18n => {
      await i18n.loadLanguage("en").catch(() => {});
      initializeIdeas(i18n);
    });
    import("./app-switcher.mjs");
  });
}

let copy, lang, translatedValue, t;

function initializeIdeas(i18n) {
  ({ copy, lang } = i18n.localizePage());
  ({ translatedValue, t } = i18n);
  run(startInterview);
}

function choiceLabel(label) {
  return translatedValue("idea.choice." + label, lang, label);
}

// Why Vibe suggests Blasto or the current stack. The server decides. This page only shows it.
function adviceText(advice) {
  return advice?.reason ? `<p class="advice">★ ${copy("idea.advice." + advice.reason)}</p>` : "";
}

function promptText(q) {
  if (q.id === "target_users" && session.profile.interests) {
    return copy("idea.audienceTopic", { topic: session.profile.interests });
  }
  return copy("idea.question." + q.id);
}

const find = selector => document.querySelector(selector);
const workspace = find("#workspace");
const drawer = find("#idea-drawer");
const contextPath = "/api/context/system";
const sessions = "/api/idea-generator/sessions";
const categories = ["background", "interest", "preference", "convention", "project_learning", "goal"];
const memory = { auto_learn: true, entries: [] };
let offline = location.protocol === "file:";
let serverIdeas = false;
let previewId = 0;
let session, starters = [], advice;
let busy = false;

function escapeText(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

async function request(path, method = "GET", body) {
  const response = await fetch(path, body instanceof FormData ? { method, body } :
    { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok || data.ok === false) {
    const detail = data.error?.message || (typeof data.error === "string" && data.error);
    const message = translatedValue("memory." + (data.error?.code ?? data.code), lang, detail || copy("idea.failure"));
    throw Object.assign(Error(message), { status: response.status });
  }
  return data;
}

async function run(task, button) {
  if (busy) return;
  busy = true;
  try {
    if (button) {
      button.classList.add("btn", button.classList.contains("primary") ? "btn-primary" : "btn-secondary");
      return await BlastoUI.runAction(button, task);
    }
    await task();
  }
  catch { BlastoUI.toast(copy("idea.failure"), { kind: "error" }); }
  finally { busy = false; }
}

function remember(entry, explicit = false) {
  const key = value => value.trim().toLowerCase().replace(/\s+/g, " ");
  const old = memory.entries.find(row => row.category === entry.category && key(row.content) === key(entry.content));
  if (!old) memory.entries.push({ ...entry, active: true, pinned: false, id: String(++previewId) });
  else if (explicit) old.active = true;
}

async function readMemory(query = "") {
  if (offline) return query ? memory : { ...memory, entries: memory.entries.filter(row => row.active) };
  const data = await request(contextPath + query);
  memory.auto_learn = data.auto_learn;
  return data;
}

async function learn(entries) {
  if (!memory.auto_learn || !entries.length) return;
  if (offline) entries.forEach(entry => remember(entry));
  else await request(contextPath + "/learn", "POST", { entries });
}

async function start(fresh = false) {
  try {
    if (serverIdeas) ({ session, starter_presets: starters = [] } = await request(sessions, "POST", fresh ? { fresh } : {}));
    else {
      // The server selects approved company and personal entries by the same rules as its own interviews.
      const { entries, prompt } = await readMemory("?scope=all&include_prompt=true");
      session = interview.start(String(++previewId), prompt?.entries ?? entries, prompt?.text, fresh);
    }
  } catch (error) {
    // Memory belongs to an account. A workspace without one opens the unsaved preview.
    if (error.status !== 401 || session) throw error;
    offline = true;
    serverIdeas = find("#mode").hidden = false;
    session = interview.start(String(++previewId), memory.entries, undefined, fresh);
  }
  render();
}

async function step(action, body = {}) {
  let result;
  if (serverIdeas) {
    result = await request(sessions + "/" + session.id + "/" + action, "POST", body);
    if (result.session) session = result.session;
  } else {
    const idea = session.ideas.find(row => row.id === body.idea_id);
    if (action === "answer") interview.answer(session, interview.normalizeAnswer(body));
    if (action === "generate") interview.generate(session);
    if (action === "refine") interview.refine(session, idea, body.feedback);
    if (action === "create-project") {
      result = interview.project(session, idea, String(++previewId));
      await learn(interview.learning(session));
    }
  }
  if (result?.project) {
    workspace.innerHTML = `<article class="interview"><small>${copy("idea.created")}</small>
      <h1>${escapeText(result.project.name)}</h1><h2>${copy("idea.brief")}</h2><pre>${escapeText(result.starter_brief)}</pre>
      <h2>${copy("idea.spec")}</h2><pre>${escapeText(JSON.stringify(result.blasto_spec, null, 2))}</pre>
      <button class="primary">${copy("idea.download")}</button></article>`;
    workspace.querySelector("button").onclick = () => {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(result.project, null, 2)], { type: "application/json" }));
      link.download = result.project.app + ".json";
      link.click();
      URL.revokeObjectURL(link.href);
    };
  } else render();
}

function render() {
  const { ideas, next_question, progress, known_context, profile } = session;
  if (ideas.length) {
    workspace.innerHTML = `<h1>${copy("idea.direction")}</h1><div class="cards"></div>`;
    for (const idea of ideas) {
      const card = document.createElement("article");
      card.innerHTML = `<small>${escapeText(choiceLabel(idea.platform))}</small><h2>${escapeText(idea.title)}</h2>
        <p>${escapeText(idea.pitch)}</p><ul>${idea.core_features.map(x => "<li>" + escapeText(x) + "</li>").join("")}</ul>
        <b>${copy("idea.first")}</b><p>${escapeText(idea.mvp_scope)}</p><p>${escapeText(idea.recommended_stack.join(" · "))}</p>
        ${adviceText(idea.language_advice)}
        <b>${copy("idea.fit")}</b><p>${escapeText(idea.why_it_fits)}</p>
        <form><textarea required aria-label="${copy("idea.feedback")}" placeholder="${copy("idea.change")}"></textarea>
        <button>${copy("idea.refine")}</button></form><button class="plan">${copy("idea.planIdea")}</button><button class="primary">${copy("idea.create")}</button>`;
      card.querySelector("form").onsubmit = event => {
        event.preventDefault();
        const feedback = card.querySelector("textarea").value.trim();
        if (feedback) run(() => step("refine", { idea_id: idea.id, feedback }), event.submitter);
      };
      card.querySelector(".plan").onclick = event => run(() => newSheet({ session_id: session.id, idea_id: idea.id }), event.currentTarget);
      card.querySelector(".primary").onclick = event => run(() => step("create-project", { idea_id: idea.id }), event.currentTarget);
      for (const starter_preset of starters) {
        const button = document.createElement("button");
        button.textContent = copy("idea.starter." + starter_preset) +
          (starter_preset === idea.language_advice?.recommended ? " ★ " + copy("idea.recommended") : "");
        button.onclick = () => run(() => step("create-project", { idea_id: idea.id, starter_preset }), button);
        card.append(button);
      }
      find(".cards").append(card);
    }
    return;
  }
  workspace.innerHTML = `<section class="interview"><small>${copy("idea.progress", { count: progress.completed, total: progress.total })}</small>
    <progress value="${progress.completed}" max="${progress.total}"></progress>
    <h1>${escapeText(next_question ? promptText(next_question) : copy("idea.ready"))}</h1>
    ${known_context.length ? "<aside>" + copy("idea.using") + " · " + known_context.map(x => escapeText(x.content)).join(" · ") + "</aside>" : ""}
    <form>${next_question ? controls(next_question) :
      Object.entries(profile).map(([key, value]) => "<p><b>" + escapeText(copy("idea." + key)) + "</b> " + escapeText(value.split("; ").map(choiceLabel).join("; ")) + "</p>").join("")}
    <div class="actions"><button class="primary">${next_question ? copy("idea.continue") : copy("idea.generate")}</button></div></form></section>`;
  workspace.querySelector("form").onsubmit = event => {
    event.preventDefault();
    if (!next_question) return run(() => step("generate"), event.submitter);
    const { value, custom } = readAnswer(event.currentTarget, next_question);
    const body = { answer: value, custom, question_id: next_question.id };
    if (!/[^;\s]/.test(interview.normalizeAnswer(body))) return BlastoUI.toast(copy("idea.choose"), { kind: "warning" });
    run(() => step("answer", body), event.submitter);
  };
}

function options(selected) {
  return categories.map(key => `<option value="${key}" ${selected === key ? "selected" : ""}>${copy("idea." + key)}</option>`).join("");
}

const advanced = find("#advanced");
const confirmDialog = find("#memory-confirm");
const importDialog = find("#memory-import");
const search = find("#memory-search");
const peers = ["core", "vibe", "bots", "pulse", "command_center"];
let panel = memory, scope = "user", peerResults = {};
const company = () => scope === "global";
const canEdit = () => !company() || panel.can_edit_global;
const scopedRows = () => panel.entries.filter(row => (row.scope ?? "user") === scope);
const active = row => row.active !== false;
const saved = row => active(row) && row.status !== "suggested";

function memoryStatus(message = "", state = "saved") {
  const target = find(importDialog.open ? "#import-status" : "#memory-status");
  target.dataset.state = state;
  target.textContent = message;
}

// Keep the scope and selected items fixed during a request. Native modal dialogs handle focus and Escape.
async function memoryAction(task) {
  const dialog = importDialog.open ? importDialog : drawer;
  const body = find("#memory-body");
  if (body.inert) return;
  body.inert = importForm.inert = true;
  find("#close").disabled = true;
  dialog.oncancel = event => event.preventDefault();
  memoryStatus(copy("idea.working"), "saving");
  try {
    const message = await task();
    memoryStatus(message);
  } catch (error) {
    const shared = importDialog.open ? find("#import-target").value === "global" : company();
    if (importDialog.open && error.status === 404) {
      resetImport();
      memoryStatus(copy("idea.expired"), "error");
    } else {
      memoryStatus(error.status === 403 && shared ? copy("idea.adminOnly") :
        error.status ? error.message : copy("idea.failure"), "error");
    }
    find("#auto").checked = panel.auto_learn;
    find("#company-auto").checked = panel.global_auto_learn;
  } finally {
    body.inert = importForm.inert = false;
    find("#close").disabled = false;
    dialog.oncancel = null;
    if (dialog.open && !dialog.contains(document.activeElement)) {
      const control = dialog === drawer ? "#close" : preview ? "#import-items input:enabled" : "#import-source";
      (find(control) ?? find("#cancel-import")).focus({ preventScroll: true });
    }
  }
}

function context() {
  peerResults = {};
  find("#memory-body").hidden = true;
  drawer.showModal();
  return memoryAction(() => refreshMemory("user"));
}

async function refreshMemory(target) {
  panel = await readMemory("?scope=all&include_inactive=true&include_suggested=true");
  const tabs = panel.multi_user || panel.entries.some(row => row.scope === "global");
  find("#memory-tabs").hidden = !tabs;
  find("#memory-subtitle").textContent = copy(tabs ? "idea.shared" : "idea.private");
  if (target || (company() && !tabs)) selectScope(tabs ? target : "user");
  else drawMemory();
  find("#memory-body").hidden = false;
}

function selectScope(target) {
  scope = target;
  advanced.open = false;
  find("#personal").setAttribute("aria-pressed", String(!company()));
  find("#company").setAttribute("aria-pressed", String(company()));
  find("#add input").value = search.value = find("#source").value = "";
  find("#category").innerHTML = '<option value="">' + copy("idea.allCategories") + "</option>" + options();
  find("#forgotten").checked = find("#group").checked = find("#export-forgotten").checked = false;
  find("#export-scope").value = scope;
  memoryStatus();
  drawMemory();
}

function drawMemory() {
  find("#auto").checked = panel.auto_learn;
  find("#personal-auto").hidden = company();
  find("#memory-readonly").hidden = canEdit();
  find("#add").hidden = find("#memory-actions").hidden = !canEdit();
  find("#import").hidden = offline;
  find("#clear").textContent = copy(company() ? "idea.clearCompany" : "idea.clear");
  find("#clear").disabled = !scopedRows().some(active);
  find("#company-settings").hidden = !company() || !canEdit();
  find("#company-auto").checked = panel.global_auto_learn;
  find("#export-settings").hidden = offline;
  find("#export-scope").hidden = find("#memory-tabs").hidden;
  find("#sync-settings").hidden = offline || !canEdit();
  const sources = new Set(scopedRows().map(row => row.source_service).filter(Boolean));
  const source = find("#source");
  const previous = source.value;
  source.innerHTML = '<option value="">' + copy("idea.allApps") + "</option>";
  for (const app of sources) source.append(new Option(appName(app), app));
  source.value = sources.has(previous) ? previous : "";
  const large = scopedRows().filter(saved).length > 8;
  if (!large && !advanced.open) search.value = "";
  find(large ? "#quick-search" : "#filters").prepend(search);
  drawEntries();
  drawPeers();
}

function drawEntries() {
  const entries = find("#entries");
  // Use the same list in both layouts, with per-entry controls inside the disclosure only.
  find(advanced.open ? "#advanced-list" : "#simple-list").append(entries);
  entries.replaceChildren();
  const rows = scopedRows();
  const query = search.value.trim().toLowerCase();
  const category = find("#category").value;
  const source = find("#source").value;
  const forgotten = advanced.open && find("#forgotten").checked;
  const visible = rows.filter(row => (saved(row) || (forgotten && !active(row))) &&
    row.content.toLowerCase().includes(query) && (!advanced.open ||
      ((!category || row.category === category) && (!source || source === row.source_service))));
  visible.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  if (!visible.length) entries.textContent = copy(rows.some(saved) || forgotten ? "idea.noMatches" : "idea.empty");
  if (advanced.open && find("#group").checked) {
    for (const key of categories) {
      const matches = visible.filter(row => row.category === key);
      if (matches.length) entries.append(Object.assign(document.createElement("h3"), { textContent: copy("idea." + key) }));
      for (const row of matches) drawEntry(entries, row);
    }
  } else {
    for (const row of visible) drawEntry(entries, row);
  }
  const suggestions = find("#suggestions");
  suggestions.replaceChildren();
  if (advanced.open && company() && canEdit()) {
    const pending = rows.filter(row => active(row) && row.status === "suggested");
    if (!pending.length) suggestions.textContent = copy("idea.noSuggestions");
    for (const row of pending) drawEntry(suggestions, row);
  }
}

function drawEntry(list, row) {
  const card = document.createElement("div");
  card.className = "memory-item";
  const line = document.createElement("div");
  line.className = "row";
  const actions = document.createElement("div");
  actions.className = "actions";
  line.append(Object.assign(document.createElement("p"), { textContent: row.content }), actions);
  card.append(line);
  list.append(card);
  if (!active(row)) line.prepend(copy("idea.forgotten"));
  if (!canEdit()) return;
  const path = "/" + encodeURIComponent(row.id);
  const query = "?scope=" + scope;
  const edit = body => memoryAction(async () => {
    if (offline) Object.assign(row, body);
    else await request(contextPath + path + query, "PATCH", body);
    await refreshMemory();
  });
  function action(key, onclick, parent = actions) {
    const button = document.createElement("button");
    button.textContent = copy("idea." + key);
    button.className = "btn btn-ghost";
    button.onclick = onclick;
    parent.append(button);
  }
  if (!active(row)) {
    action("restore", () => edit({ active: true }));
    return;
  }
  function forget() {
    confirmMemory("idea.forget", copy(company() ? "idea.forgetCompany" : "idea.forgetPersonal"), false, async () => {
      if (offline) Object.assign(row, { active: false, pinned: false });
      else await request(contextPath + path + query, "DELETE");
      await refreshMemory();
    });
  }
  if (row.status === "suggested") {
    action("approve", () => memoryAction(async () => {
      await request(contextPath + "/global/approve", "POST", { ids: [row.id] });
      await refreshMemory();
    }));
    action("discard", forget);
    return;
  }
  action("edit", () => {
    card.innerHTML = `<form>
      <textarea required aria-label="${copy("idea.entry")}"></textarea>
      <div class="row"><select aria-label="${copy("idea.category")}">${options(row.category)}</select>
      <button class="primary">${copy("idea.save")}</button>
      <button type="button">${copy("idea.cancel")}</button></div></form>`;
    const text = card.querySelector("textarea");
    text.value = row.content;
    text.focus();
    card.querySelector("button[type=button]").onclick = drawEntries;
    card.querySelector("form").onsubmit = event => {
      event.preventDefault();
      const content = text.value.trim();
      if (content) return edit({ content, category: card.querySelector("select").value });
    };
  });
  action("forget", forget);
  if (!advanced.open) return;
  const tools = document.createElement("div");
  tools.className = "memory-tools row";
  card.append(tools);
  action(row.pinned ? "unpin" : "pin", () => edit({ pinned: !row.pinned }), tools);
  if (company()) {
    const label = document.createElement("label");
    label.className = "check";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = row.required;
    input.onchange = async () => {
      await edit({ required: input.checked });
      input.checked = row.required;
    };
    label.append(input, copy("idea.required"));
    tools.append(label);
    if (row.updated_by) tools.append(copy("idea.updatedBy", { name: row.updated_by }));
  }
}

function confirmMemory(title, message, clear, task) {
  find("#confirm-title").textContent = find("#confirm").textContent = copy(title);
  find("#confirm-message").textContent = message;
  find("#stop-learning").hidden = !clear;
  find("#disable-auto").checked = false;
  find("#confirm").onclick = () => {
    confirmDialog.close();
    return memoryAction(task);
  };
  confirmDialog.showModal();
}

find("#cancel-confirm").onclick = () => confirmDialog.close();
find("#clear").onclick = () => {
  const count = scopedRows().filter(active).length;
  const title = company() ? "idea.clearCompanyMessage" : "idea.clearPersonalMessage";
  const message = copy(title + (count === 1 ? "One" : ""), { count });
  confirmMemory(company() ? "idea.clearCompany" : "idea.clear", message, true, async () => {
    const disable_auto_learn = find("#disable-auto").checked;
    let result;
    if (offline) {
      for (const row of memory.entries) Object.assign(row, { active: false, pinned: false });
      if (disable_auto_learn) memory.auto_learn = false;
    } else {
      result = await request(contextPath + "/clear", "POST", { scope, confirm: "CLEAR", disable_auto_learn });
      peerResults[scope] = result.peer_status;
    }
    await refreshMemory();
    const removed = result?.cleared_count ?? count;
    return peerSummary(copy(removed === 1 ? "idea.clearedOne" : "idea.cleared", { count: removed }), true);
  });
};

find("#reset").onclick = event => run(async () => {
  previewIdea = undefined;
  sheet = undefined;
  await start(true);
  workspace.hidden = false;
}, event.currentTarget);
find("#context").onclick = () => run(context);
find("#close").onclick = () => drawer.close();
find("#personal").onclick = () => selectScope("user");
find("#company").onclick = () => selectScope("global");
advanced.ontoggle = () => {
  if (!advanced.open && scopedRows().filter(saved).length <= 8) search.value = "";
  drawEntries();
  if (advanced.open) advanced.querySelector("summary").scrollIntoView({ block: "nearest" });
};
search.oninput = drawEntries;
for (const selector of ["#category", "#source", "#group", "#forgotten"]) find(selector).onchange = drawEntries;

function saveSettings(settings) {
  return memoryAction(async () => {
    if (offline) Object.assign(memory, settings);
    else await request(contextPath + "/settings", "PUT", settings);
    await refreshMemory();
    return copy("idea.settingsSaved");
  });
}
find("#auto").onchange = event => saveSettings({ auto_learn: event.target.checked });
find("#company-auto").onchange = event => saveSettings({ global_auto_learn: event.target.checked });
find("#add").onsubmit = event => {
  event.preventDefault();
  const input = find("#add input");
  const entry = { category: "preference", content: input.value.trim() };
  if (!entry.content) return;
  return memoryAction(async () => {
    if (offline) remember(entry, true);
    else await request(contextPath + "/learn", "POST", { scope, entry, explicit: true });
    input.value = "";
    await refreshMemory();
  });
};

function appName(name) {
  const id = name.replace("command-center", "command_center");
  const [app, variant] = id.split("-");
  const label = copy("idea.app." + app);
  return variant ? copy(variant === "desktop" ? "idea.desktop" : "idea.mobile", { app: label }) : label;
}

function peerSummary(message = "", failuresOnly = false) {
  const results = message ? [message] : [];
  for (const [name, result] of Object.entries(peerResults[scope] ?? {})) {
    const ok = result.ok && !result.unsupported_scopes?.includes(scope);
    if (!ok || !failuresOnly) results.push(copy(ok ? "idea.synced" : "idea.syncFailed", { app: appName(name) }));
  }
  return results.join(" · ");
}

function drawPeers() {
  find("#peer-status").textContent = peerSummary();
  find("#peers").hidden = !panel.can_edit_global;
  const fields = find("#peer-fields");
  fields.replaceChildren();
  if (!panel.can_edit_global) return;
  for (const name of peers) {
    const group = document.createElement("fieldset");
    const configured = panel.peer_auth?.[name];
    group.innerHTML = `<legend>${appName(name)}</legend>
      <label>${copy("idea.peerUrl")}<input type="url" id="${name}-url"></label>
      <label>${copy("idea.token")}<input type="password" autocomplete="new-password" id="${name}-token"
        placeholder="${copy(configured ? "idea.keepToken" : "idea.newToken")}"></label>
      <label class="check" ${configured ? "" : "hidden"}><input type="checkbox" id="${name}-remove"> ${copy("idea.removeToken")}</label>`;
    fields.append(group);
    find("#" + name + "-url").value = panel.peers[name + "_url"];
  }
}

find("#peers").onsubmit = event => {
  event.preventDefault();
  const settings = { peers: {}, peer_tokens: {} };
  for (const name of peers) {
    const url = find("#" + name + "-url").value.trim();
    const token = find("#" + name + "-token").value;
    const remove = find("#" + name + "-remove").checked;
    if (url !== panel.peers[name + "_url"]) settings.peers[name + "_url"] = url;
    if (token || remove) settings.peer_tokens[name + "_token"] = remove ? "" : token;
  }
  return saveSettings(settings);
};
find("#sync").onclick = () => memoryAction(async () => {
  const data = await request(contextPath + "/sync", "POST", { scope });
  peerResults[scope] = data.peer_status;
  await refreshMemory();
  return peerSummary() || copy("idea.noPeers");
});

for (const format of ["json", "markdown"]) {
  find("#export-" + format).onclick = () => memoryAction(async () => {
    const target = find("#export-scope").value;
    const include = find("#export-forgotten").checked ? "&include_inactive=true" : "";
    const data = await request(contextPath + "/export?scope=" + target + "&format=" + format + include);
    const name = "blasto-memory-" + target;
    if (format === "json") download(name + ".json", JSON.stringify(data, null, 2), "application/json");
    else download(name + ".md", data.markdown, "text/markdown");
  });
}

const importForm = find("#import-form");
const importFile = find("#import-file");
const importText = find("#import-text");
const importTarget = find("#import-target");
const importSource = find("#import-source");
const submitImport = find("#import-submit");
let preview;
function resetImport() {
  preview = undefined;
  importForm.reset();
  find("#import-input").hidden = false;
  find("#import-items").replaceChildren();
  find("#import-counts").textContent = "";
  find("#import-target-label").hidden = !panel.can_edit_global;
  find("#import-destination").hidden = panel.can_edit_global;
  importTarget.value = scope;
  importSource.onchange();
  importTarget.onchange();
  submitImport.disabled = true;
  submitImport.textContent = copy("idea.preview");
}
importTarget.onchange = () => {
  find("#import-destination").textContent = copy(importTarget.value === "global" ? "idea.intoCompany" : "idea.intoPersonal");
};
importSource.onchange = () => {
  find("#source-hint").textContent = copy("idea.hint." + importSource.value);
};
find("#import").onclick = () => {
  resetImport();
  importDialog.showModal();
  memoryStatus();
};
find("#cancel-import").onclick = () => importDialog.close();
importDialog.onclose = resetImport;
importFile.onchange = () => {
  if (importFile.files.length) importText.value = "";
  submitImport.disabled = !importFile.files.length && !importText.value.trim();
};
importText.oninput = () => {
  importFile.value = "";
  submitImport.disabled = !importText.value.trim();
};
find("#drop-zone").ondragover = event => event.preventDefault();
find("#drop-zone").ondrop = event => {
  event.preventDefault();
  importFile.files = event.dataTransfer.files;
  importFile.onchange();
};

function reviewImport(data) {
  importFile.value = importText.value = "";
  const { items, counts } = data;
  if (!items.length) {
    resetImport();
    return copy("idea.noCandidates");
  }
  find("#import-input").hidden = true;
  find("#import-destination").hidden = false;
  find("#import-counts").textContent = copy("idea.importCounts", {
    total: items.length, added: counts.new, duplicates: counts.duplicate, skipped: counts.skipped ?? 0,
    forgotten: counts.forgotten_before, redacted: counts.secret_removed, dropped: counts.dropped_secret,
  });
  const controls = [];
  function countSelected() {
    const count = controls.filter(item => item.box.checked).length;
    submitImport.textContent = copy(count === 1 ? "idea.importOne" : "idea.importMany", { count });
    submitImport.disabled = !count;
  }
  const list = find("#import-items");
  for (const category of categories) {
    const matches = items.filter(item => item.category === category);
    if (matches.length) list.append(Object.assign(document.createElement("h3"), { textContent: copy("idea." + category) }));
    for (const item of matches) {
      const card = document.createElement("article");
      const dropped = item.status === "dropped_secret";
      const warning = dropped || item.status === "secret_removed";
      const badge = item.status === "forgotten_before" && data.scope === "global" ? "forgottenCompany" : item.status;
      card.innerHTML = `<div class="row">
        <label class="check"><input type="checkbox"><span class="memory-badge ${warning ? "sensitive" : ""}">${copy("idea.status." + badge)}</span></label>
        <select aria-label="${copy("idea.category")}">${options(category)}</select></div>
        <textarea rows="2" maxlength="500" aria-label="${copy("idea.entry")}"></textarea>`;
      if (item.note === "company_as_personal") card.append(copy("idea.asPersonal"));
      const box = card.querySelector("input");
      const text = card.querySelector("textarea");
      const select = card.querySelector("select");
      text.value = item.content;
      box.checked = !dropped && item.selected;
      box.disabled = select.disabled = text.disabled = dropped;
      box.onchange = countSelected;
      if (!dropped) controls.push({ index: item.index, box, text, select });
      list.append(card);
    }
  }
  countSelected();
  importDialog.scrollTop = 0;
  preview = { id: data.preview_id, target: data.scope, controls };
}

importForm.onsubmit = event => {
  event.preventDefault();
  return memoryAction(async () => {
    if (!preview) {
      const source = importSource.value;
      const scope = importTarget.value;
      let body = { source, scope, text: importText.value };
      if (importFile.files.length) {
        body = new FormData();
        body.set("source", source);
        body.set("scope", scope);
        body.set("file", importFile.files[0]);
      }
      return reviewImport(await request(contextPath + "/import/preview", "POST", body));
    }
    const items = preview.controls.filter(item => item.box.checked)
      .map(({ index, text, select }) => ({ index, content: text.value.trim(), category: select.value }));
    if (!items.length) return;
    const data = await request(contextPath + "/import/commit", "POST", {
      scope: preview.target, preview_id: preview.id, items, sync: true,
    });
    peerResults[data.scope] = data.peers;
    importDialog.close();
    await refreshMemory(data.scope);
    return peerSummary(copy("idea.importResult", {
      imported: data.imported_count, merged: data.merged_count, skipped: data.skipped_count,
    }));
  });
};

async function startInterview() {
  if (!offline) {
    // A workspace can host memory while interviews and worksheets run in the page.
    const discovery = await request("/api/capabilities").catch(() => ({}));
    const { capabilities } = discovery;
    const has = name => discovery[name] === true || (Array.isArray(capabilities)
      ? capabilities.includes(name) : capabilities?.[name] === true);
    serverIdeas = has("idea_generator");
    offline = !serverIdeas && !has("system_context");
  }
  find("#mode").hidden = !offline;
  if (location.hash === "#memory") {
    // Opening Memory from Settings must not start a new interview.
    drawer.onclose = () => location.replace("/vibe/settings.html?locale=" + lang);
    return context();
  }
  try { await start(); }
  finally {
    if (serverIdeas) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.id = "existing";
      label.append(input, copy("idea.existing"));
      find("#topic button").before(label);
    }
  }
}

const choiceText = option => choiceLabel(option.value) + (option.recommended ? " ★ " + copy("idea.recommended") : "");
function controls(q, answer = {}) {
  const value = answer.value ?? q.default_value ?? "";
  const label = escapeText(promptText(q));
  let html;
  if (q.input_type === "select" || q.input_type === "multiselect") {
    const multiple = q.input_type === "multiselect";
    const choices = q.options.map(option => {
      const selected = [].concat(value).includes(option.value);
      const text = escapeText(choiceText(option));
      const attr = 'value="' + escapeText(option.value) + '"';
      return multiple
        ? `<label class="choice ${option.recommended ? "recommended" : ""}">
            <input type="checkbox" ${attr} ${selected ? "checked" : ""}> ${text}</label>`
        : `<option ${attr} ${selected ? "selected" : ""}>${text}</option>`;
    }).join("");
    html = multiple ? `<div role="group" aria-label="${label}">${choices}</div>`
      : `<select aria-label="${label}"><option value="">${copy("idea.option")}</option>${choices}</select>`;
    if (q.allow_custom) {
      const input = q.question
        ? `<textarea class="custom" placeholder="${copy("idea.details")}"></textarea>`
        : `<input class="custom" type="text" value="${escapeText(answer.custom ?? "")}">`;
      html += `<label>${copy("idea.custom")}${input}</label>`;
    }
  } else {
    html = `<textarea aria-label="${label}">${escapeText(q.id === "experiment" && value === q.default_value ? copy("idea.default") : value)}</textarea>`;
  }
  return html;
}

function readAnswer(root, q) {
  const value = q.input_type === "multiselect"
    ? Array.from(root.querySelectorAll("input:checked"), input => input.value)
    : root.querySelector("select, textarea").value.trim();
  const custom = root.querySelector(".custom")?.value.trim();
  return custom === undefined ? { value } : { value, custom };
}

let sheet;
let previewIdea;

function showPlanner(open) {
  workspace.hidden = find("#reset").hidden = open;
  find("#planner").hidden = !open;
  find("#ideas").setAttribute("aria-pressed", String(!open));
  find("#plan").setAttribute("aria-pressed", String(open));
}

find("#ideas").onclick = () => showPlanner(false);
find("#plan").onclick = () => showPlanner(true);
find("#topic").onsubmit = event => {
  event.preventDefault();
  const topic = find("#topic input").value.trim();
  if (topic) run(() => newSheet({ topic }), event.submitter);
};
find("#from-session").onclick = event => run(() => newSheet({ session_id: session.id }), event.currentTarget);

async function newSheet(body) {
  if (!serverIdeas) {
    const source = body.session_id ? session : undefined;
    advice = undefined;
    previewIdea = source?.ideas.find(item => item.id === (body.idea_id ?? source.selected));
    sheet = planning.create(String(++previewId), body.topic ?? previewIdea?.title ??
      source?.profile.interests ?? copy("idea.project"), previewIdea, source?.profile);
  } else ({ worksheet: sheet, language_advice: advice } =
    await request("/api/worksheets", "POST", { ...body, existing_repo: find("#existing").checked }));
  showPlanner(true);
  renderSheet();
}

async function saveSheet(submit) {
  const form = find("#decisions");
  form.inert = true;
  BlastoUI.setFormDirty(form, "saving");
  try {
    if (!serverIdeas) {
      sheet.status = submit ? "submitted" : "in_progress";
      sheet.updated_at = new Date().toISOString();
      if (submit && previewIdea) previewIdea.planning_decisions = planning.decisions(sheet);
      if (submit) await learn(planning.learning(sheet));
    } else {
      const path = "/api/worksheets/" + sheet.id + (submit ? "/submit" : "");
      ({ worksheet: sheet, language_advice: advice } = await request(path, submit ? "POST" : "PATCH", { answers: sheet.answers }));
      find("#advice").innerHTML = adviceText(advice);
      // The choice marked as recommended follows the advice. What is selected stays selected.
      const language = sheet.sections.flatMap(section => section.questions).find(q => q.id === "language");
      for (const item of form.querySelectorAll("#field-language option")) {
        const option = language.options.find(row => row.value === item.value);
        if (option) item.textContent = choiceText(option);
      }
    }
    const message = submit ? copy("idea.applied") : copy("idea.draft");
    BlastoUI.setFormDirty(form, "saved", message);
    BlastoUI.toast(message, { kind: "success" });
  } catch (error) {
    BlastoUI.setFormDirty(form, "error");
    throw error;
  } finally { form.inert = false; }
}

function renderSheet() {
  find("#sheet").innerHTML = `<form id="decisions" class="interview">
    <small>${copy("idea.sheet")}</small>
    <h1>${escapeText(sheet.title)}</h1><p>${escapeText(sheet.summary === t("idea.summary", "en", { topic: sheet.title }) ? copy("idea.summary", { topic: sheet.title }) : sheet.summary)}</p>
    <label><span id="count"></span><progress></progress></label>
    <nav class="actions" aria-label="${copy("idea.sections")}">${sheet.sections.map(section =>
      `<a href="#section-${section.id}">${escapeText(copy("idea.section." + section.id))}</a>`).join("")}</nav>
    ${sheet.sections.map(section => `<section id="section-${section.id}">
      <h2>${escapeText(copy("idea.section." + section.id))}</h2>
      ${section.questions.map(q => `<fieldset id="field-${q.id}">
        <legend>${escapeText(promptText(q))}</legend>${controls(q, sheet.answers[q.id])}
        ${q.id === "language" ? `<div id="advice">${adviceText(advice)}</div>` : ""}
        ${q.id === "examples" ? `<p class="hint">${copy("idea.examplesHint")}</p><div id="spec-files" role="status"></div>` : ""}
        <label>${copy("idea.notes")}<textarea class="note">${escapeText(sheet.answers[q.id].note ?? "")}</textarea></label>
      </fieldset>`).join("")}</section>`).join("")}
    <p role="status" id="save-status" class="form-status">${copy("idea.review")}</p>
    <div class="actions"><button type="button" id="save">${copy("idea.saveDraft")}</button>
    <button type="button" id="export">${copy("idea.export")}</button>
    ${serverIdeas ? `<button type="button" id="exportSpec">${copy("idea.exportSpec")}</button>` : ""}
    <button class="primary">${copy("idea.apply")}</button></div></form>`;
  const questions = sheet.sections.flatMap(section => section.questions);
  const bar = find("#decisions progress");
  bar.max = questions.length;
  function progress() {
    bar.value = questions.filter(q => planning.decision(q, sheet.answers[q.id])).length;
    find("#count").textContent = copy("idea.answered", { count: bar.value, total: bar.max });
  }
  progress();
  for (const q of questions) {
    const field = find("#field-" + q.id);
    field.oninput = () => {
      sheet.answers[q.id] = { ...readAnswer(field, q), note: field.querySelector(".note").value.trim() };
      BlastoUI.setFormDirty(find("#decisions"), "dirty", copy("idea.unsaved"));
      progress();
    };
  }
  find("#decisions").onsubmit = event => {
    event.preventDefault();
    run(() => saveSheet(true), event.submitter);
  };
  find("#save").onclick = event => run(() => saveSheet(false), event.currentTarget);
  if (serverIdeas) find("#exportSpec").onclick = event => run(async () => {
    const { blastospec, decisions = [], questions: open = [], problems = [] } =
      await request("/api/worksheets/" + sheet.id + "/export", "POST", { answers: sheet.answers });
    download("service.blastospec", JSON.stringify(blastospec, null, 2) + "\n", "application/json");
    showSpecFiles(decisions, open, problems);
  }, event.currentTarget);
  find("#export").onclick = () => download("blasto-vibe-plan.md", planning.markdown(sheet), "text/markdown");
}

// The decision files and open questions that the server made from the examples.
// One button per file, because a browser may refuse several downloads from one click.
function showSpecFiles(decisions, open, problems) {
  const box = find("#spec-files");
  const files = [...decisions.map(row => [row.file, row.spec, copy("idea.examplesCount", { count: row.examples })]),
    ...open.map(row => [row.file, row.proposal, copy("idea.openQuestion")])];
  box.innerHTML = files.map(([file, , note], index) =>
    `<p><button type="button" data-file="${index}">${escapeText(file)}</button> ${escapeText(note)}</p>`).join("") +
    problems.map(row => `<p class="form-status" data-state="error">${escapeText(
      copy("idea.exampleProblem." + row.code, { line: row.line }))}</p>`).join("");
  for (const button of box.querySelectorAll("button")) {
    const [file, content] = files[button.dataset.file];
    button.onclick = () => download(file.split("/").pop(), JSON.stringify(content, null, 2) + "\n", "application/json");
  }
}

function download(name, text, type) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}
