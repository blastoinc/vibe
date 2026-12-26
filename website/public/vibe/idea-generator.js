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
  find("#add select").innerHTML = options("interest");
  run(startInterview);
}

function choiceLabel(label) {
  return translatedValue("idea.choice." + label, lang, label);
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
let session, starters = [];
let busy = false;

function escapeText(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

async function request(path, method = "GET", body) {
  const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok || data.ok === false) throw Object.assign(Error(copy("idea.failure")), { status: response.status });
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

function remember(entry) {
  const key = value => value.trim().toLowerCase().replace(/\s+/g, " ");
  if (!memory.entries.some(row => row.category === entry.category && key(row.content) === key(entry.content))) {
    memory.entries.push({ ...entry, active: true, pinned: false, id: String(++previewId) });
  }
}

async function readMemory(query = "") {
  if (offline) return memory;
  const data = await request(contextPath + query);
  memory.auto_learn = data.auto_learn;
  return data;
}

async function learn(entries) {
  if (!memory.auto_learn || !entries.length) return;
  if (offline) entries.forEach(remember);
  else await request(contextPath + "/learn", "POST", { entries });
}

async function start() {
  try {
    if (serverIdeas) ({ session, starter_presets: starters = [] } = await request(sessions, "POST", {}));
    else {
      // The server selects approved company and personal entries by the same rules as its own interviews.
      const { entries, prompt } = await readMemory("?scope=all&include_prompt=true");
      session = interview.start(String(++previewId), prompt?.entries ?? entries, prompt?.text);
    }
  } catch (error) {
    // Memory belongs to an account. A workspace without one opens the unsaved preview.
    if (error.status !== 401 || session) throw error;
    offline = true;
    serverIdeas = find("#mode").hidden = false;
    session = interview.start(String(++previewId), memory.entries);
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
        button.textContent = copy("idea.starter." + starter_preset);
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

async function context() {
  const data = await readMemory();
  find("#auto").checked = data.auto_learn;
  find("#entries").replaceChildren();
  for (const entry of data.entries) {
    const card = document.createElement("article");
    card.innerHTML = `<select aria-label="${copy("idea.category")}">${options(entry.category)}</select>
      <textarea aria-label="${copy("idea.entry")}">${escapeText(entry.content)}</textarea><div class="row">
      <button>${copy("idea.save")}</button><button>${entry.pinned ? copy("idea.unpin") : copy("idea.pin")}</button><button>${copy("idea.forget")}</button></div>`;
    const [save, pin, forget] = card.querySelectorAll("button");
    function change(button, body) {
      run(async () => {
        if (!offline) await request(contextPath + "/" + encodeURIComponent(entry.id), body ? "PATCH" : "DELETE", body);
        else if (body) Object.assign(entry, body);
        else memory.entries.splice(memory.entries.indexOf(entry), 1);
        await context();
      }, button);
    }
    save.onclick = () => {
      const content = card.querySelector("textarea").value.trim();
      if (content) change(save, { content, category: card.querySelector("select").value });
    };
    pin.onclick = () => change(pin, { pinned: !entry.pinned });
    forget.onclick = () => change(forget);
    find("#entries").append(card);
  }
  if (!drawer.open) drawer.showModal();
}

find("#reset").onclick = event => run(start, event.currentTarget);
find("#context").onclick = event => run(context, event.currentTarget);
find("#close").onclick = () => drawer.close();
find("#auto").onchange = event => run(async () => {
  const auto_learn = event.target.checked;
  if (!offline) await request(contextPath + "/settings", "PUT", { auto_learn });
  memory.auto_learn = auto_learn;
});
find("#add").onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const entry = { category: find("#add select").value, content: find("#add textarea").value.trim() };
    if (!entry.content) return;
    if (offline) remember(entry);
    else await request(contextPath + "/learn", "POST", { entry, explicit: true });
    find("#add textarea").value = "";
    await context();
  }, event.submitter);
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

function controls(q, answer = {}) {
  const value = answer.value ?? q.default_value ?? "";
  const label = escapeText(promptText(q));
  let html;
  if (q.input_type === "select" || q.input_type === "multiselect") {
    const multiple = q.input_type === "multiselect";
    const choices = q.options.map(option => {
      const selected = [].concat(value).includes(option.value);
      const text = escapeText(choiceLabel(option.value)) + (option.recommended ? " ★ " + copy("idea.recommended") : "");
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
    previewIdea = source?.ideas.find(item => item.id === (body.idea_id ?? source.selected));
    sheet = planning.create(String(++previewId), body.topic ?? previewIdea?.title ??
      source?.profile.interests ?? copy("idea.project"), previewIdea, source?.profile);
  } else sheet = (await request("/api/worksheets", "POST", { ...body, existing_repo: find("#existing").checked })).worksheet;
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
      sheet = (await request(path, submit ? "POST" : "PATCH", { answers: sheet.answers })).worksheet;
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
    const { blastospec } = await request("/api/worksheets/" + sheet.id + "/export", "POST", { answers: sheet.answers });
    download("service.blastospec", JSON.stringify(blastospec, null, 2) + "\n", "application/json");
  }, event.currentTarget);
  find("#export").onclick = () => download("blasto-vibe-plan.md", planning.markdown(sheet), "text/markdown");
  function download(name, text, type) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type }));
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
  };
}
