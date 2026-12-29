import { action, markdown, starterChoices } from "./ui.mjs";
import { localizePage, showSuspension, translatedValue } from "./i18n.mjs";
import { localeFor } from "./languages.mjs";
import { formatDateTime, formatTime, localTimeZone } from "./datetime.mjs";
import { guardedFetch, mountTrust } from "./trust.mjs";
import { activitySteps, patchFiles, taskFailure } from "./activity.mjs";
import { enhanceRepoInput, mountRepoPickers, repoName } from "./repo-picker.mjs";
import { pullsChange, sessionPulls } from "./pulls.mjs";
import { openSessionRepos, sessionChoice } from "./session-repos.mjs";
import { choiceFields, choiceName, efforts, modelSlug, models, readChoice } from "./model-picker.mjs";
import { sharedRead } from "./shared-fetch.mjs";

const { copy, lang } = localizePage();
const c = (key, values) => copy("coding." + key, values);
const number = new Intl.NumberFormat(localeFor(lang), { maximumFractionDigits: 1 }).format;
const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const join = (...parts) => parts.flat().filter(Boolean).join(" · ");
const encode = encodeURIComponent;

const params = new URLSearchParams(location.search);
const stored = key => { try { return localStorage.getItem("vibe.coding." + key); } catch { return null; } };
const remember = (key, value) => { try { localStorage.setItem("vibe.coding." + key, value); } catch { /* Storage disabled */ } };
const project = params.get("project") || stored("project") || "default";
// The rules board opens for this project, which may differ from the one last stored.
$("rules").href += "?project=" + encodeURIComponent(project);
// A workspace project whose plan still needs a repository, such as an import from Blasto Pulse.
const handoff = params.get("handoff");

const chatPages = ["work"];
let page = "work", sequence = 0, inspection = 0, saving = false;
// The last answer of each opened session, so going back to one shows it at once.
const sessions = new Map(), maxSessions = 20;
let state = { jobs: [], nodes: [], counts: {}, provider_metrics: {}, sessions };
// Times for the Performance panel of the browser. They are never sent anywhere and hold no session, name or text.
// began has the session that each time waits for.
const began = {};
function startTime(name, id) {
  began[name] = id;
  performance.mark("blasto " + name);
}
function endTime(name, id) {
  if (began[name] !== id) return;
  delete began[name];
  performance.measure("blasto " + name, "blasto " + name);
}
// Answers the page received before it asked for them. Each one is used once.
const early = new Map();
// The sessions that are being read because the pointer rests on them. Opening one joins its request.
const coming = new Map();
// The live stream of the open session and the message on its way to the server.
let live, sending;
// The page starts with Vibe's saved copy. Until the first answer of Blasto Core is on screen, every change but an
// archive or a delete waits for firstAnswer. opening is the session that this answer brings, and copied is the saved
// copy of that session. Buttons that depend on the state of a session are off while its copy is on screen.
let firstAnswer, opening, copied;
// The sessions archived or deleted before that answer came. Core may have read it before them.
const changedEarly = new Set();
const isCopy = job => !!job && job === copied;
let starters = [];
// The accepted files, once the server offers uploads, and the files that wait in the composer.
let uploads, attachments = [];
let current, chosen = [], providers = {}, paused, selected = "", shownJob = "", offline = false, drafting = false, showArchived = false;
let pendingDelete = [];
// Sessions chosen in the list with Shift or Command/Ctrl, and the row a Shift range starts from.
const picked = new Set();
let anchor = "";

function node(tag, props = {}, ...children) {
  const item = document.createElement(tag);
  const { dataset, ...rest } = props;
  Object.assign(item, rest);
  Object.assign(item.dataset, dataset);
  item.append(...children.filter(child => child !== null && child !== undefined && child !== ""));
  return item;
}
const row = (...children) => node("div", { className: "row" }, ...children);
const badge = (text, status, dot) => node("span", { className: "badge", dataset: { ...status && { status }, ...dot && { dot } } }, text);
const option = (text, value = text) => new Option(text, value);

// The open stream already holds the current session, so reading it again would only cost time.
function known(path) {
  if (live?.job && path === "jobs/" + live.id) return live.job;
  const data = early.get(path);
  early.delete(path);
  return data;
}
function keepSession(path, data) {
  const id = /^jobs\/([^/]+)$/.exec(path)?.[1];
  if (!id) return;
  sessions.delete(id);
  sessions.set(id, data);
  if (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value);
}
// A change of one session, given as own, neither waits for the first answer nor drops what was read for other sessions.
async function api(path, body, method = body ? "POST" : "GET", own) {
  if (firstAnswer && method !== "GET" && !own) await firstAnswer;
  if (firstAnswer && own) changedEarly.add(own);
  if (method === "GET" && coming.has(path)) await coming.get(path);
  const ready = method === "GET" && known(path);
  if (ready) {
    keepSession(path, ready);
    return ready;
  }
  const url = new URL("/api/coding/" + path, location.origin);
  if (!/^(?:v1\/|trust\/|projects|status|migrate)/.test(path) || path === "projects" && method === "GET") {
    url.searchParams.set("project", project);
  }
  try {
    const data = await answered(await reach(url, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }));
    if (method === "GET") keepSession(path, data);
    return data;
  } finally {
    // Read everything again after a change, also after a refused one.
    if (method !== "GET") {
      for (const key of own ? ["state", "jobs/" + own] : [...early.keys()]) early.delete(key);
      if (own) coming.delete("jobs/" + own);
      else coming.clear();
      if (live && (!own || live.id === own)) live.job = undefined;
    }
  }
}
// Reads a session before it is opened, so it is often there when the click comes.
function prefetch(id) {
  const path = "jobs/" + id;
  if (offline || id === opening || sessions.has(id) || coming.has(path)) return;
  coming.set(path, api(path).then(job => { if (coming.delete(path)) early.set(path, job); }, () => coming.delete(path)));
}
async function reach(url, options) {
  try { return await guardedFetch(url, options); }
  catch (error) {
    if (error.trust) throw error;
    const code = options.body ? "unconfirmed" : "core_unavailable";
    throw Object.assign(Error(c("error." + code)), { code });
  }
}
async function answered(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const text = translatedValue("trust." + data.code, lang, data.error || c("error.unavailable"));
    throw Object.assign(Error(data.values ? c("error." + data.code, data.values) : translatedValue("coding.error." + data.code, lang, text)),
      { status: response.status, code: data.code, data });
  }
  return data;
}

function show(box, error) {
  if (!showSuspension(box, error.data, lang)) box.textContent = error.message;
}
// Runs one action, shows its error next to the open dialog or at the top, and re-enables the control.
async function run(control, task, question) {
  if (question && !await BlastoUI.confirmDialog(question, { confirmLabel: control.textContent })) return;
  const box = control?.closest("dialog")?.querySelector("[role=alert]") ?? $("error");
  box.textContent = "";
  if (control?.matches("button")) return action(control, task, {
    // Use the existing alert. Retrying here must go through confirmation and validation again.
    errorBox: document.createElement("div"), onError: error => show(box, error),
  });
  if (control) control.disabled = true;
  try { await task(); } catch (error) { show(box, error); }
  finally { if (control) control.disabled = false; }
}
function button(text, task, className = "", question) {
  const item = node("button", { type: "button", className }, text);
  item.onclick = () => run(item, task, question);
  return item;
}
const click = (id, task, question) => { $(id).onclick = event => run(event.currentTarget, task, question); };
function submit(form, task) {
  form.onsubmit = event => {
    event.preventDefault();
    run(event.submitter ?? form.querySelector("button.primary, button"), task);
  };
}
function copyButton(id, text) {
  click(id, async () => {
    await navigator.clipboard.writeText(text);
    BlastoUI.toast(c("copied"), { kind: "success" });
  });
}
for (const item of all("dialog button[value=close]")) item.onclick = () => item.closest("dialog").close();
function openForm(id) {
  const form = $(id).querySelector("form");
  form.reset();
  $(id).querySelector("[role=alert]").textContent = "";
  $(id).showModal();
  return form;
}

function openProject(id, query = "") {
  remember("project", id);
  const home = location.pathname.endsWith("/coding.html") ? "/vibe/coding.html" : "/vibe/";
  location.assign(home + "?project=" + encode(id) + query);
}
$("projects").onchange = event => openProject(event.target.value);

let listedProjects;
function showProjects(projects) {
  const text = JSON.stringify(projects.map(({ id, name }) => [id, name]));
  if (text === listedProjects) return;
  listedProjects = text;
  $("projects").replaceChildren(...projects.map(item => option(item.name, item.id)));
  $("projects").value = project;
}
// The plan that starts the next session.
const starterKey = "vibe.starter." + project;
const waitingPlan = () => { try { return sessionStorage.getItem(starterKey); } catch { return null; } };
async function loadProjects(data) {
  data ??= await api("projects");
  starters = data.starter_presets ?? [];
  providers = data.providers ?? providers;
  current = data.projects.find(item => item.id === project);
  if (!current && data.projects.length) return openProject(data.projects[0].id, handoff ? "&handoff=" + encode(handoff) : "");
  showProjects(data.projects);
  const spec = $("spec");
  const starter = spec.value ? null : waitingPlan();
  try { sessionStorage.removeItem(starterKey); } catch { /* Storage disabled */ }
  // A plan starts a new session, also in a project that already has some.
  if (starter) drafting = true;
  if (!spec.value) spec.value = starter ?? current?.tasks_url ?? "";
  chosen = sessionChoice(stored("repo." + project), current);
  updateComposer();
}
// The repositories of the next session, main one first. An open session that takes messages shows its own.
function showRepos() {
  const job = replyTo() ? inspected : null;
  const names = job ? job.repos ?? [job.repo].filter(Boolean) : chosen;
  $("repoName").textContent = names[0] ?? c("current_checkout");
  $("repoCount").textContent = names.length > 1 ? "+" + number(names.length - 1) : "";
  $("repo").disabled = !!job || !current;
  $("repo").title = names.join(", ");
  $("repo").ariaLabel = join(c(job ? "session_repositories" : "choose_repositories"), names.join(", ") || c("current_checkout"));
}
function chooseRepos(names) {
  chosen = names;
  remember("repo." + project, names.join(","));
  showRepos();
}
$("repo").onclick = () => openSessionRepos({
  project, accountId: $("githubAccount").value, own: current.repos, chosen, onDone: chooseRepos,
  onAdded: (repos, id) => {
    // The page may show another project by the time Core answers.
    if (id !== project) return;
    current = { ...current, repos, primary_repo: current.primary_repo ?? repos[0] };
    chooseRepos(sessionChoice(chosen.join(","), current));
  },
});

const github = () => $("githubAccount").value ? { account_id: $("githubAccount").value } : {};
const githubQuery = () => $("githubAccount").value ? "account_id=" + encode($("githubAccount").value) : "";
async function loadGitHub() {
  const { accounts } = await api("connections");
  const select = $("githubAccount"), saved = stored("github." + project);
  select.replaceChildren(...accounts.map(item => option(item.account_label || "GitHub", item.id)));
  select.value = (accounts.find(item => item.id === saved) ?? accounts.find(item => item.is_default) ?? accounts[0])?.id ?? "";
  select.hidden = accounts.length < 2;
}
$("githubAccount").onchange = () => remember("github." + project, $("githubAccount").value);

// Asks where to build a plan, then opens it in the composer of a project with that repository.
async function loadHandoff(connections) {
  const workspace = async (options = {}) => (await answered(await reach(new URL("/api/projects/" + encode(handoff), location.origin),
    { headers: { "Content-Type": "application/json" }, ...options }))).project;
  const plan = await workspace();
  const form = openForm("handoffDialog"), input = form.elements.repo, account = $("handoffAccount");
  $("handoffName").textContent = plan.name;
  const picker = enhanceRepoInput(input, { allowEmpty: false, project: () => project, accountId: () => account.value });
  picker.value = plan.repo ?? "";
  account.onchange = () => picker.reload();
  // The page's own account menu cannot be used behind the dialog, so the dialog has one too.
  connections.then(() => {
    const { children, value, hidden } = $("githubAccount");
    account.replaceChildren(...Array.from(children, item => option(item.textContent, item.value)));
    account.value = value;
    account.hidden = hidden;
    if (!hidden) picker.reload();
  });
  submit(form, async () => {
    const repo = repoName(input.value);
    if (!repo) throw Error(c("error.repo_required"));
    await workspace({ method: "PATCH", body: JSON.stringify({ repo }) });
    const { projects } = await api("projects");
    const target = projects.find(item => item.repos?.some(name => name.toLowerCase() === repo.toLowerCase()))
      ?? await api("projects", { id: crypto.randomUUID(), name: plan.name, repos: [repo], primary_repo: repo });
    sessionStorage.setItem("vibe.starter." + target.id, plan.starter_brief ?? "");
    remember("repo." + target.id, target.repos?.find(name => name.toLowerCase() === repo.toLowerCase()) ?? repo);
    if (account.value) remember("github." + target.id, account.value);
    openProject(target.id);
  });
}

// Files
const fileSize = bytes => new Intl.NumberFormat(localeFor(lang), { style: "unit", maximumFractionDigits: 1,
  unit: bytes < 1048576 ? "kilobyte" : "megabyte" }).format(bytes < 1048576 ? Math.max(.1, bytes / 1024) : bytes / 1048576);
function fileLinks(files) {
  return files?.length ? node("div", { className: "files" }, ...files.map(file => node("a", { className: "file", href: file.download_url,
    download: file.name, title: c("download_file", { name: file.name }) },
    uploads?.inline_content_types.includes(file.content_type) && node("img", { src: file.download_url + "?inline=1", alt: "", loading: "lazy" }),
    node("span", {}, file.name), node("small", {}, fileSize(file.size_bytes))))) : null;
}
const messageParts = (text, files) => [node("p", { className: "you" }, text), fileLinks(files)].filter(Boolean);
// Quick checks before the upload. The server repeats them and also reads the content.
function checkFiles(files) {
  const { max_attachments_per_message: count, max_total_bytes: total } = uploads;
  const refuse = (code, values) => c("error.attachment_" + code, values);
  if (files.length > count) throw Error(refuse("count", { limit: count }));
  for (const { name, size } of files) {
    const extension = name.toLowerCase().match(/\.tar\.(?:gz|bz2|xz)$|\.[^.]*$/)?.[0] ?? "";
    const limit = Math.max(0, ...Object.values(uploads.categories)
      .filter(group => group.types.some(type => type.extensions.includes(extension))).map(group => group.max_bytes));
    const problem = uploads.blocked_extensions.includes(extension) ? refuse("blocked") : !limit ? refuse("type")
      : !size ? refuse("empty") : size > limit ? refuse("too_large", { limit: limit / 1048576 }) : "";
    if (problem) throw Error(join(name, problem));
  }
  if (files.reduce((sum, file) => sum + file.size, 0) > total) throw Error(refuse("total", { limit: total / 1048576 }));
}
function setFiles(items) {
  attachments = items;
  $("files").hidden = !items.length;
  $("files").replaceChildren(...items.map(item => {
    const remove = node("button", { type: "button", ariaLabel: c("remove_file", { name: item.file.name }) }, "×");
    remove.onclick = () => setFiles(attachments.filter(other => other !== item));
    return node("span", { className: "file" }, node("span", {}, item.file.name), node("small", {}, fileSize(item.file.size)), remove);
  }));
  updateComposer();
}
// Each session keeps its unsent text and files and the place where the person was reading, while the page is open.
const places = new Map();
function write({ text = "", files = [] }) {
  $("spec").value = text;
  setFiles(files);
}
function changePlace(from, to) {
  const top = $("thread").scrollTop;
  places.set(from, { text: $("spec").value, files: attachments, top, heights: top ? Array.from($("history").children, turn => turn.offsetHeight) : [] });
  write(places.get(to) ?? { text: to ? "" : current?.tasks_url ?? "" });
}
// The unsent text goes along when the page itself moves on, for example to the next turn of a session.
function carry(to) {
  if (!$("spec").value && !attachments.length) return;
  places.set(to, { text: $("spec").value, files: attachments });
  write({});
}
const addFiles = files => run(null, async () => {
  const next = [...attachments, ...[...files].map(file => ({ file }))];
  checkFiles(next.map(item => item.file));
  setFiles(next);
});
// Finished uploads are kept, so sending again uploads only what is missing.
async function uploadFiles(items) {
  for (const item of items) {
    if (item.id) continue;
    const body = new FormData();
    body.append("file", item.file);
    item.id = (await answered(await reach("/api/attachments", { method: "POST", body }))).attachment.id;
  }
  return items.length ? { attachment_ids: items.map(item => item.id) } : {};
}
async function loadUploads() {
  const response = await fetch("/api/attachments/policy");
  if (!response.ok) return;
  uploads = (await response.json()).policy;
  $("attach").hidden = !uploads;
  $("attach").title = c("attach_files");
}
$("attach").onclick = () => $("fileInput").click();

// The model of each session. A session that has not started keeps its choice under "new" until Core accepts it.
// Without one it starts with the user's default, which the server keeps and sends with its saved copy.
let ownModel;
const modelKey = id => "model." + (id || "new");
const pickedModel = id => stored(modelKey(id)) ? readChoice(stored(modelKey(id))) : id ? undefined : ownModel;
const modelChoice = id => pickedModel(id) ?? readChoice();
function setOwnModel({ model_choice: model, effort }) {
  ownModel = readChoice(JSON.stringify({ model, effort }));
  showModel();
}
function showModel() {
  const name = choiceName(modelChoice(selected));
  $("modelName").hidden = !name;
  $("modelName").textContent = name ?? "";
  $("model").title = c("model_button") + ": " + (name ?? c("model_auto"));
}
function chooseModel(choice) {
  remember(modelKey(selected), JSON.stringify(choice));
  showModel();
  showModelDialog();
}
function showModelDialog() {
  const now = modelChoice(selected), row = models.find(item => item.id === now.model);
  const option = (id, name, speed, text) => {
    const button = node("button", { type: "button", className: "model-option" },
      node("b", {}, name), speed ? node("span", {}, c("model_speed_" + speed)) : "", node("small", {}, text),
      ownModel?.model === id ? node("small", {}, c("model_own")) : "");
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", String(now.model === id));
    button.onclick = () => chooseModel({ model: id, effort: "" });
    return button;
  };
  $("modelList").replaceChildren(option("auto", c("model_auto"), "", c("model_auto_desc")),
    ...models.map(item => option(item.id, item.name, item.speed, c("model_" + modelSlug(item.id)))));
  $("effortBox").hidden = !row?.effort;
  $("effortList").replaceChildren(...efforts.map(level => {
    const button = node("button", { type: "button" }, c("model_effort_" + (level || "default")));
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", String(now.effort === level));
    button.onclick = () => chooseModel({ model: now.model, effort: level });
    return button;
  }));
  $("modelNext").hidden = !selected;
  $("modelOwn").hidden = !ownModel || ownModel.model === now.model && ownModel.effort === now.effort;
}
$("model").onclick = () => {
  showModelDialog();
  $("modelDialog").showModal();
};
$("modelDone").onclick = () => $("modelDialog").close();
click("modelOwn", async () => {
  setOwnModel(await api("default-model", { effort: "", ...choiceFields(modelChoice(selected)) }, "PUT"));
  showModelDialog();
});
$("fileInput").onchange = event => {
  const files = [...event.target.files];
  event.target.value = "";
  addFiles(files);
};
$("spec").addEventListener("paste", event => {
  // Office apps add a picture of copied text, and people mean the text.
  const { files, types } = event.clipboardData;
  if (!uploads || !files.length || types.includes("text/plain")) return;
  event.preventDefault();
  addFiles(files);
});
const chatArea = document.querySelector("main");
const dropping = shown => { $("dropHint").hidden = !shown; };
chatArea.addEventListener("dragover", event => {
  if (!uploads || !event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  dropping(true);
});
chatArea.addEventListener("dragleave", event => { if (!chatArea.contains(event.relatedTarget)) dropping(false); });
chatArea.addEventListener("drop", event => {
  dropping(false);
  if (!uploads || !event.dataTransfer?.files.length) return;
  event.preventDefault();
  addFiles(event.dataTransfer.files);
});

// New work
// The composer also answers a question, adds to a waiting task and sends a message while one runs.
// The server queues that message or steers with it, as the user chose in Blasto Core.
// A session whose turn ended takes the message as its next turn, so an answer to the agent's last question stays in the session.
// Only an empty composer, with no session open, starts a new one.
function replyTo() {
  if (!selected) return;
  // A session that is open but not loaded yet, or in a state we do not know, still takes a message. Only an empty composer starts a session.
  const job = inspected?.task_id === selected ? inspected : state.jobs.find(item => [item.task_id, item.id].includes(selected));
  if (job?.archived_at) return;
  return { needs_human: "answer", waiting: "append" }[job?.status] ?? "message";
}
function updateComposer() {
  const box = $("spec"), reply = replyTo();
  box.placeholder = c(reply === "answer" ? "your_answer" : reply === "append" ? "add_instructions" : reply ? "add_message" : selected ? "describe_next" : "describe_change");
  if (!CSS.supports("field-sizing", "content")) {
    box.style.height = "auto";
    box.style.height = box.scrollHeight + "px";
  }
  const running = inspected?.task_id === selected && inspected?.status === "running", typed = !!box.value.trim() || attachments.length > 0;
  $("stop").hidden = !running || typed;
  $("send").hidden = running && !typed;
  $("send").ariaLabel = $("send").title = c("send");
  showRepos();
  showModel();
}
// Shows the short state while a steering request runs. Refreshing then replaces it with the task's own state.
async function steering(task) {
  $("state").hidden = false;
  $("state").textContent = c("steering");
  shownJob.text = "";
  try { await task(); }
  catch (error) {
    inspect().catch(() => {});
    throw error;
  }
}
// Shows a message and a short status before the server answers. The task sets sent once the message is accepted.
// A message that was not accepted goes back into the composer, above anything typed since.
async function sendMessage(text, task) {
  const box = $("spec"), message = sending = { id: selected, sent: false }, files = attachments;
  const progress = node("p", { className: "good", role: "status" }, c(files.length ? "uploading_files" : "activity.working"));
  $("sending").replaceChildren(node("p", { className: "you" }, text || files.map(item => item.file.name).join(", ")), progress);
  box.value = "";
  setFiles([]);
  showSending();
  $("sending").scrollIntoView({ block: "end" });
  try {
    const uploaded = await uploadFiles(files);
    progress.textContent = c("activity.working");
    await task(message, uploaded);
  } catch (error) {
    if (!message.sent) {
      const here = (shownJob.id ?? "") === message.id;
      const since = here ? { text: box.value, files: attachments } : places.get(message.id) ?? { text: "", files: [] };
      const back = { ...since, text: [text, since.text].filter(part => part.trim()).join("\n\n"), files: [...files, ...since.files] };
      if (here) write(back);
      else places.set(message.id, back);
    }
    throw error;
  } finally {
    sending = undefined;
    showSending();
    updateComposer();
  }
}
function showSending() {
  const box = $("sending");
  box.hidden = sending?.id !== selected;
  if (!sending) box.replaceChildren();
}
async function reply(kind) {
  const id = selected, text = $("spec").value.trim();
  if (!text && !attachments.length || sending) return;
  await sendMessage(text, async (message, files) => {
    await (kind === "message" ? api("jobs/" + id + "/messages", { text, ...files })
      : api("jobs/" + id + "/" + kind, { [kind === "answer" ? "answer" : "text"]: text, ...files }));
    message.sent = true;
    await refresh();
  });
}
$("spec").addEventListener("input", updateComposer);
$("spec").addEventListener("keydown", event => {
  // On touch keyboards Enter adds a line, as people expect there.
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || matchMedia("(pointer: coarse)").matches) return;
  event.preventDefault();
  if (($("spec").value.trim() || attachments.length) && !$("send").disabled) $("submit").requestSubmit($("send"));
});
$("stop").onclick = event => {
  const id = selected;
  run(event.currentTarget, async () => {
    await api("jobs/" + id + "/stop", {});
    await refresh();
  }, c("confirm_interrupt", { id: titleOf(inspected) }));
};
// The new session keeps the model it started with, and the next new session starts on the default again.
function keepModel(id) {
  remember(modelKey(id), JSON.stringify(pickedModel("")) ?? "");
  remember(modelKey(""), "");
}
// One id for a draft until Core accepts it. A retry after a lost answer then finds the first task and never adds a second.
let draftId;
submit($("submit"), async () => {
  if (firstAnswer) {
    const id = selected;
    await firstAnswer;
    if (selected !== id) throw Error(c("not_sent_here"));
  }
  const spec = $("spec").value.trim();
  if (!spec && !attachments.length || sending) return;
  const kind = replyTo();
  if (kind) return reply(kind);
  startTime("first word");
  const id = draftId ??= "task-" + crypto.randomUUID();
  const body = { id, spec, kind: "code", work_type: "auto", repo: chosen[0] ?? "", ...(chosen.length > 1 && { repos: chosen }), ...choiceFields(pickedModel("")) };
  await sendMessage(spec, async (message, files) => {
    let queued;
    try {
      const { task_ids } = await api("tasks/submit", { ...body, ...files });
      message.sent = true;
      queued = task_ids[0];
      draftId = undefined;
      keepModel(queued);
    } catch (error) {
      // Our own id again means the first try reached Core, so the task is already queued.
      if (error.code === "conflict") {
        message.sent = true;
        queued = id;
        draftId = undefined;
        keepModel(queued);
      } else if (error.code === "invalid_request") throw Error(c("could_not_queue_work"));
      else throw error;
    }
    // A new session belongs in the active list, including when the composer started it from Archived.
    if (showArchived) {
      showArchived = false;
      $("archivedToggle").setAttribute("aria-pressed", "false");
    }
    await refresh();
    // Open the session that just started. The message stays on screen until the session shows it.
    const job = state.jobs.find(item => [item.task_id, item.id].includes(queued));
    if (!job) return;
    if ((shownJob.id ?? "") === message.id) carry(job.task_id);
    message.id = began["first word"] = job.task_id;
    await select(job.task_id);
  });
});

// Jobs
const statuses = ["running", "waiting", "needs_human", "review", "completed", "blocked", "paused", "stopped",
  "validated", "pr", "merged", "closed", "pushed"];
const statusText = job => job.review?.cleared ? c("cleared") : statuses.includes(job.status) ? c("status." + job.status) : job.status;
// Work can go on only with a live worker. Core reports which workers are offline, so the clock of this device does not matter.
// Without a list of workers, or for a worker this account may not see, the status of the task decides.
function hasWorker(job) {
  const live = item => !item.revoked && item.status !== "offline";
  const workers = state.nodes.filter(item => (item.role ?? "worker") === "worker");
  if (job.status === "running") return workers.filter(item => item.node_id === job.node_id).every(live);
  return !workers.length || workers.some(live);
}
// The dot of a session in the list: blue works, red has a conflict or error, yellow has a pull request still to merge or waits for an answer,
// green has all its pull requests merged. No dot when nothing was merged and nothing needs a reply.
function dotOf(job) {
  const pulls = sessionPulls(job).map(pull => pull.status), status = job.status;
  if (["blocked", "failed", "error"].includes(status) || pulls.includes("conflict")) return "red";
  if (["running", "waiting"].includes(status)) return hasWorker(job) ? "blue" : "yellow";
  if (status === "needs_human") return "yellow";
  if (pulls.includes("open")) return "yellow";
  if (status === "merged" || pulls.includes("merged") && pulls.every(pull => ["merged", "closed", "archived"].includes(pull))) return "green";
  return "";
}
const routeText = route => route?.model ? join(route.model, route.family, route.speed) : "";
// What ran the task, or what it resolved to before a result, with its family and speed.
function modelText(job) {
  const route = job.resolved ?? {};
  const [provider, model] = job.result_provider ? [job.result_provider, job.result_model] : [job.provider, route.model || job.model];
  return join([provider, model].filter(Boolean).join(" / "), route.model !== model && route.model, route.family, route.speed);
}
// A task without a title is named after the first line of its prompt. A session keeps the name of its first turn.
const titleOf = job => job.chat_title || (job.title !== job.task_id && job.title) || job.prompt?.trim().split("\n")[0].slice(0, 80) || job.task_id;
const taskActions = { waiting: ["pause", "stop"], running: ["pause", "stop"], paused: ["resume", "stop"], stopped: ["resume"], needs_human: ["stop"] };

let shown = [], listed = "", inspected;
// Sessions on their way into or out of the archive. The list shows them there before the server answers.
const moving = new Map();
const isArchived = job => moving.get(job.task_id) ?? Boolean(job.archived_at);
async function archive(id, archived) {
  const turns = turnsOf([...state.jobs, inspected].find(job => job?.task_id === id) ?? { task_id: id }), opened = turns.includes(selected);
  id = turns.at(-1);
  moving.set(id, archived);
  if (opened && archived) selected = "";
  renderJobs().catch(() => {});
  const next = selected;
  try { await api("jobs/" + id + "/" + (archived ? "archive" : "unarchive"), {}, "POST", id); }
  catch (error) {
    moving.delete(id);
    // Back to where it was, unless the person has opened another session since.
    if (opened && selected === next) selected = id;
    renderJobs().catch(() => {});
    throw error;
  }
  // The list already shows the move, so Core need not answer before the page goes on.
  const job = state.jobs.find(item => item.task_id === id);
  if (job) job.archived_at = archived ? new Date().toISOString() : null;
  moving.delete(id);
  refresh().catch(() => {});
  return renderJobs();
}
// Every turn of a session is a job of its own. The newest one stands for the session, so the list shows each session once.
const turnsOf = job => job?.chat_jobs ?? [job?.task_id];
const newestTurn = job => turnsOf(job).at(-1) === job.task_id;
// The row of the open session, also while an earlier turn of it is on screen.
const openRow = () => shown.find(job => turnsOf(job).includes(selected))?.task_id;
function sortJobs(jobs) {
  const created = job => Date.parse(job.created_at) || 0, active = job => Date.parse(job.updated_at) || created(job);
  // Core lists new jobs last, which decides between equal or missing dates.
  return [...jobs].reverse().sort((a, b) => active(b) - active(a));
}

function renderJobs() {
  const previous = shown.findIndex(job => job.task_id === openRow());
  shown = sortJobs(state.jobs.filter(job => !job.review?.trashed && newestTurn(job) && isArchived(job) === showArchived));
  const rows = shown.map(job => ({ id: job.task_id, version: job.review?.version, title: titleOf(job), status: job.status, dot: dotOf(job), text: statusText(job), tags: tagsOf(job) }));
  const key = JSON.stringify([showArchived, rows]);
  if (key !== listed) {
    listed = key;
    if (!rows.length) $("jobs").textContent = c(showArchived ? "no_archived" : "no_sessions");
    else $("jobs").replaceChildren(...rows.map(jobRow));
  }
  if (!openRow()) {
    selected = drafting ? "" : shown[Math.min(Math.max(0, previous), shown.length - 1)]?.task_id ?? "";
    // Unsent text goes along, except when the person archives the session.
    const left = shownJob.id;
    if (left !== undefined && left !== selected && !moving.has(left) && (!inspected || isCopy(inspected))) carry(selected);
  }
  selectionChanged();
  const screen = "blasto first screen";
  if (!performance.getEntriesByName(screen).length) performance.measure(screen);
  return inspect();
}
// Names that people put on sessions. Vibe keeps them, and Core never sees them.
const tagsOf = job => Array.isArray(job?.user_tags) ? job.user_tags : [];
let tagTargets = [];
function openTags(ids) {
  tagTargets = ids;
  $("tagInput").value = "";
  $("tagDialog").querySelector("[role=alert]").textContent = "";
  renderTags();
  $("tagDialog").showModal();
}
function renderTags() {
  const jobs = tagTargets.map(id => state.jobs.find(job => job.task_id === id)).filter(Boolean);
  const own = new Map(), known = new Map();
  for (const job of jobs) for (const name of tagsOf(job)) own.set(name.toLowerCase(), { name, count: (own.get(name.toLowerCase())?.count ?? 0) + 1 });
  for (const job of state.jobs) for (const name of tagsOf(job)) if (!own.has(name.toLowerCase())) known.set(name.toLowerCase(), name);
  $("tagCurrent").replaceChildren(...[...own.values()].map(({ name, count }) => {
    const chip = button((count < jobs.length ? c("tag_partial", { name, count, total: jobs.length }) : name) + " ×", () => changeTags({ remove: [name] }), "tag");
    chip.setAttribute("aria-label", c("tag_remove", { name }));
    return chip;
  }));
  $("tagChoices").replaceChildren(...[...known.values()].map(name => node("option", { value: name })));
}
// Every chosen session changes by the same names, so one answer cannot undo another.
async function changeTags(change) {
  const ids = tagTargets;
  const results = await Promise.allSettled(ids.map(id => api("jobs/" + id + "/tags", change, "POST", id)));
  results.forEach((result, index) => {
    const job = state.jobs.find(item => item.task_id === ids[index]);
    if (job && result.status === "fulfilled") job.user_tags = result.value.job.user_tags;
  });
  renderJobs().catch(() => {});
  renderTags();
  const failed = results.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
}
function jobRow(item) {
  const open = node("button", { type: "button" }, node("b", {}, item.title), " ", badge(item.text, item.status, item.dot),
    ...item.tags.length ? [node("span", { className: "tags" }, ...item.tags.map(name => node("span", { className: "tag" }, name)))] : []);
  open.onclick = event => {
    if (event.shiftKey || event.metaKey || event.ctrlKey) return pick(item.id, event);
    picked.clear();
    anchor = item.id;
    select(item.id);
    closeDrawer();
  };
  let resting;
  open.addEventListener("pointerenter", () => {
    resting = setTimeout(prefetch, 100, item.id);
    // The full title shows on hover only when the row cuts it off.
    const label = open.firstElementChild;
    open.title = label.scrollWidth > label.clientWidth ? item.title : "";
  });
  open.addEventListener("pointerleave", () => clearTimeout(resting));
  open.addEventListener("pointerdown", () => prefetch(item.id));
  const line = node("div", { className: "job", dataset: { id: item.id } });
  line.append(open, jobMenu(item));
  return line;
}
function pick(id, event) {
  const ids = shown.map(job => job.task_id);
  if (event.shiftKey) {
    const from = ids.indexOf(anchor || openRow()), to = ids.indexOf(id);
    if (from < 0) picked.add(id);
    else for (const key of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) picked.add(key);
    window.getSelection()?.removeAllRanges();
  } else {
    // The open session joins the first Command or Ctrl pick.
    const own = openRow();
    if (!picked.size && own && own !== id) picked.add(own);
    if (!picked.delete(id)) picked.add(id);
    anchor = id;
  }
  selectionChanged();
}
function showBulk() {
  for (const id of picked) if (!shown.some(job => job.task_id === id)) picked.delete(id);
  $("bulk").hidden = !picked.size;
  $("bulkCount").textContent = c("selected_count", { count: picked.size });
  $("bulkArchive").textContent = c(showArchived ? "unarchive" : "archive");
  for (const line of $("jobs").querySelectorAll(".job")) line.classList.toggle("picked", picked.has(line.dataset.id));
}
function jobMenu(item) {
  const archived = isArchived(state.jobs.find(job => job.task_id === item.id));
  const menu = node("details", { className: "job-menu" });
  const summary = node("summary", { ariaLabel: c("session_actions") }, node("span", {}, "…"));
  const list = node("div", { className: "menu" });
  list.append(button(c(archived ? "unarchive" : "archive"), () => {
    menu.open = false;
    return archive(item.id, !archived);
  }));
  list.append(button(c("tags"), () => { menu.open = false; openTags(picked.has(item.id) ? [...picked] : [item.id]); }));
  list.append(button(c("delete"), () => { menu.open = false; confirmDelete(item.id, item.title); }, "bad"));
  menu.append(summary, list);
  menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    for (const other of $("jobs").querySelectorAll(".job-menu[open]")) if (other !== menu) other.open = false;
  });
  return menu;
}
function confirmDelete(id, title) {
  pendingDelete = [id];
  $("deleteMessage").textContent = c("confirm_delete_session", { name: title || id });
  $("deleteDialog").showModal();
}
function select(id) {
  if (!chatPages.includes(page)) open("work");
  drafting = !id;
  selected = id;
  if (id !== shownJob.id) startTime("session opened", id);
  // Someone who leaves the session no longer waits for its first word.
  if (id !== began["first word"]) delete began["first word"];
  selectionChanged();
  $("jobs").querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  return run(null, inspect);
}
function clearJob() {
  for (const key of ["modelRoute", "fixCheck", "pull", "actions", "history", "queued", "prompt", "activity", "output", "branch", "changes"]) $(key).replaceChildren();
  for (const key of ["modelRoute", "fixCheck", "answer", "state", "changes", "prLink", "more", "queued", "nextTurn"]) $(key).hidden = true;
  $("more").open = false;
  updateComposer();
}
async function inspect() {
  const request = ++inspection, id = selected;
  let job;
  if (shownJob.id !== id) {
    if (shownJob.id !== undefined) changePlace(shownJob.id, id);
    shownJob = { id };
    inspected = undefined;
    $("title").textContent = id ? titleOf(state.jobs.find(job => job.task_id === id) ?? { task_id: id })
      : c("new_session");
    clearJob();
    if (id) {
      job = state.sessions?.get(id);
      if (!job) $("activity").replaceChildren(node("div", { className: "skeleton", role: "status", ariaLabel: c("loading") },
        node("i"), node("i"), node("i")));
    }
  }
  if (!id || !job && id === opening) return;
  const kept = !!job;
  if (!kept) try { job = offline ? (await api("copy?job=" + encode(id))).job : await api("jobs/" + id); }
  catch (error) {
    if (request === inspection && shownJob.text === undefined) $("activity").replaceChildren();
    throw error;
  }
  if (request !== inspection || id !== selected) return;
  // A queued message became the next turn of the session on screen, so follow it. An older turn opened by hand stays.
  if (!job.chat_next) shownJob.latest = true;
  else if (shownJob.latest && state.jobs.some(item => item.task_id === job.chat_next)) return carry(job.chat_next), select(job.chat_next);
  const text = JSON.stringify([page, job]);
  if (text === shownJob.text && !isCopy(inspected)) return;
  const first = shownJob.text === undefined;
  shownJob.text = text;
  inspected = job;
  $("title").textContent = titleOf(job);
  $("branch").textContent = job.branch ?? "";
  const used = modelText(job);
  $("modelRoute").textContent = used && c("model_route", { route: used });
  $("modelRoute").hidden = !used;
  // How a fix from the rules board did. The server decides it.
  const { fix } = job;
  $("fixCheck").textContent = fix ? c("fix." + fix.status, fix) + (fix.sensitive?.length ? " " + c("fix.sensitive") : "") : "";
  $("fixCheck").hidden = !fix;
  showPull(job);
  $("actions").replaceChildren(...[...taskActions[job.status] ?? []].map(action => taskButton(job, action)),
    button(c(job.archived_at ? "unarchive" : "archive"), () => archive(job.task_id, !job.archived_at)),
    button(c("delete"), () => confirmDelete(job.task_id, titleOf(job)), "bad"));
  for (const item of $("actions").children) item.disabled = isCopy(job);
  $("more").hidden = false;
  showHistory(job);
  showQueue(job);
  $("nextTurn").hidden = !job.chat_next;
  $("nextTurn").onclick = () => select(job.chat_next);
  const messages = (job.chat_messages ?? [job.prompt, ...(job.additions ?? []).map(item => item.text)]).filter(Boolean);
  if (changed("prompt", [messages, job.chat_attachments, !uploads])) {
    $("prompt").replaceChildren(...messages.flatMap((text, index) => messageParts(text, job.chat_attachments?.[index])));
  }
  $("state").hidden = !["waiting", "paused", "stopped", "blocked"].includes(job.status);
  const last = job.chat_history?.at(-1);
  $("state").textContent = job.status === "waiting" && last?.task_id === job.task_id && last.status === "interrupted" ? c("steering") : statusText(job);
  showActivity(job);
  if (changed("output", [job.report, job.tasks, job.patch, job.pr_error])) showOutput(job);
  const question = job.human_question ?? {}, asked = JSON.stringify(question);
  $("answer").hidden = job.status !== "needs_human" || Boolean(job.archived_at);
  if (!$("answer").hidden && shownJob.asked !== asked) {
    shownJob.asked = asked;
    const input = $("spec");
    $("question").replaceChildren(markdown([question.question, question.context].filter(Boolean).join("\n\n")));
    $("options").replaceChildren(...(question.options ?? []).map(value => button(value, async () => { input.value = value; input.focus(); updateComposer(); })));
  }
  updateComposer();
  selectionChanged();
  if (first) {
    endTime("session opened", id);
    const { top = 0, heights = [] } = places.get(id) ?? {};
    // The browser has not measured the turns that it skips, so they get the height they had.
    Array.from($("history").children).slice(0, heights.length).forEach((turn, index) => { turn.style.containIntrinsicBlockSize = "auto " + heights[index] + "px"; });
    $("thread").scrollTop = top;
  }
  if (!kept) return;
  // The kept copy is on screen, so now read the current one. Only that one tells whether this is the latest turn.
  shownJob.latest = false;
  return inspect();
}
// Whether a part of the open session differs from what is on screen. A part that did not change is left alone,
// so open details, selected text and the reading place stay.
function changed(key, value) {
  const text = JSON.stringify(value);
  if (shownJob[key] === text) return false;
  shownJob[key] = text;
  return true;
}
// Draws a list with one element for each item and keeps the elements of the items that did not change.
function renew(id, items, draw) {
  const box = $(id), texts = items.map(item => JSON.stringify(item)), before = shownJob[id];
  if (!before) box.replaceChildren();
  shownJob[id] = texts;
  const old = [...box.children];
  let from = 0;
  const elements = items.map((item, index) => {
    const found = before?.indexOf(texts[index], from) ?? -1;
    if (found < 0) return draw(item);
    from = found + 1;
    return old[found];
  });
  for (const element of old) if (!elements.includes(element)) element.remove();
  elements.forEach((element, index) => { if (box.children[index] !== element) box.insertBefore(element, box.children[index] ?? null); });
}
// Earlier turns of the session, with what an interrupted turn had shown.
function showHistory(job) {
  renew("history", job.chat_history ?? [], turn => node("section", { className: "turn" },
    ...turn.messages.flatMap((message, index) => messageParts(message, turn.attachments?.[index])),
    node("div", { className: "activity" }, ...activityItems(turn, Infinity).map(activityPart), turn.question && node("div", { className: "message" }, markdown(turn.question))),
    node("div", { className: "output" }, ...resultParts(turn)),
    turn.status === "finished" ? null : node("p", { className: "ended" }, c(turn.status === "interrupted" ? "interrupted" : "status.stopped")),
    turn.status === "finished" && turn.trimmed ? button(c("open_full_output"), () => select(turn.task_id)) : null));
}
function showQueue(job) {
  const items = job.chat_queue ?? [], path = "jobs/" + job.task_id + "/messages/";
  const control = (item, label, task) => Object.assign(button(c(label), task), { ariaLabel: c(label) + ": " + item.text, disabled: isCopy(job) });
  $("queued").hidden = !items.length;
  $("queued").replaceChildren(...items.map((item, index) => node("li", {},
    badge(c(item.failed ? "not_sent" : index ? "queued" : "next_up"), item.failed && "blocked"),
    node("span", { className: "text", title: item.text }, item.text),
    fileLinks(item.attachments),
    ...(job.archived_at ? [] : [
      control(item, job.status === "running" ? "steer" : "send_now", async () => {
        await steering(() => api(path + item.id + "/steer", {}));
        await refresh();
      }),
      control(item, "remove", async () => {
        await api(path + item.id, {}, "DELETE");
        await refresh();
      })]))));
}
const holdsPlace = globalThis.CSS?.supports?.("overflow-anchor", "auto");
function showActivity(job) {
  if (job.partial) shownJob.written = job.partial;
  const thread = $("thread"), { scrollTop, scrollHeight } = thread, items = activityItems(job, undefined, shownJob.written);
  renew("activity", items, activityPart);
  if (job.report || items.some(item => item.text)) endTime("first word", job.task_id);
  // Text that grows below the reading place would move it in a browser that does not hold it.
  if (!holdsPlace && scrollTop < 0) thread.scrollTop = scrollTop + scrollHeight - thread.scrollHeight;
}
function activityItems(job, limit, written) {
  const steps = activitySteps(job, limit, written);
  return [...(steps.length ? [{ title: "live_activity" }] : []), ...steps, ...(job.error ? [{ failure: taskFailure(job.error) }] : [])];
}
function activityPart({ title, failure, step, detail, text, current }) {
  if (title) return node("h3", {}, c(title));
  if (failure) return node("p", { className: "bad" }, c(failure.key, failure.values));
  return text ? node("div", { className: "message" }, markdown(text)) :
    node("p", { className: current ? "good" : "step" }, c("activity." + step + (current || step === "writing" ? "" : "_done")),
      detail && node("span", { className: "detail", title: detail }, detail));
}
const counts = ({ added, removed }) => node("span", { className: "pm" }, node("span", { className: "plus" }, "+" + number(added)), " ",
  node("span", { className: "minus" }, "-" + number(removed)));
function diffCard(files) {
  return node("section", { className: "diffs" },
    ...files.map(file => node("details", { dataset: { file: file.name } },
      node("summary", {}, node("span", { className: "name" }, file.name || c("patch")), counts(file)),
      node("pre", { className: "diff", tabIndex: 0 }, ...file.lines.map(line => node("span", { className: "line " + line.kind },
        node("span", { className: "n" }, line.number ? String(line.number) : ""), node("span", { className: "s" }, { add: "+", del: "-" }[line.kind] ?? ""),
        node("code", {}, line.text + "\n")))))));
}
function changeList(files, opened) {
  if (!files.length) return null;
  const { added, removed } = total(files);
  return node("details", { className: "changes", open: opened },
    node("summary", {}, c("show_changes", { added: number(added), removed: number(removed) })),
    diffCard(files));
}
function resultParts(job) {
  const parts = reportParts(job);
  const files = patchFiles(job.patch);
  const list = changeList(files, false);
  if (list) parts.push(list);
  return parts;
}
const total = files => ({ added: files.reduce((sum, file) => sum + file.added, 0), removed: files.reduce((sum, file) => sum + file.removed, 0) });
function reportParts(job) {
  const parts = job.report ? [markdown(job.report)] : [];
  if (job.tasks) parts.push(node("h3", {}, c("plan")), node("pre", {}, typeof job.tasks === "string" ? job.tasks : JSON.stringify(job.tasks, null, 2)));
  return parts;
}
function showOutput(job) {
  const box = $("output"), parts = resultParts(job);
  if (job.pr_error) parts.unshift(node("p", { className: "bad" }, c("pr_error")));
  const files = patchFiles(job.patch);
  $("changes").hidden = !files.length;
  if (files.length) {
    const { added, removed } = total(files);
    $("changes").replaceChildren(counts({ added, removed }));
    $("changes").setAttribute("aria-label", c("show_changes", { added: number(added), removed: number(removed) }));
  }
  box.replaceChildren(...parts);
}
$("changes").onclick = () => {
  const list = $("output").querySelector(".changes");
  if (list) {
    list.open = true;
    list.scrollIntoView({ block: "start" });
  }
};
submit($("answer"), async () => {
  await api("jobs/" + selected + "/answer", { answer: $("spec").value });
  $("spec").value = "";
  await refresh();
});
function taskButton(job, action) {
  const question = job.status === "running" ? "confirm_interrupt" : "";
  return button(c(action + "_task"), async () => {
    await api("jobs/" + job.task_id + "/" + action, {});
    await refresh();
  }, "", question && c(question, { id: job.task_id }));
}
// Pull requests
function mergeButton(repo, pull, sha) {
  return button(c("merge"), async () => {
    const result = await api("github/pulls/merge", { repo, number: pull, sha, strategy: "squash", ...github() });
    if (result.merged !== true) throw Error(c("pr_unconfirmed"));
    await refresh();
  }, "primary", c("pr_confirm_merge", { repo, number: pull, sha: sha.slice(0, 8) }));
}
// Every pull request of the session with its status. A change in the job redraws it.
function pullList(job) {
  const pulls = sessionPulls(job);
  if (!pulls.length) return "";
  return node("ul", { className: "pulls", ariaLabel: c("pull_requests") }, ...pulls.map(pull => node("li", {},
    node("span", { className: "pull-status", "data-status": pull.status }, c("pr_" + (pull.status || "unknown"))),
    node("a", { href: pull.url, target: "_blank", rel: "noopener noreferrer" }, pull.title || pull.repo + " #" + pull.number))));
}
function showPull(job) {
  const url = job.pr || (job.pr_unlinked ? "" : job.pr_url), pulls = sessionPulls(job);
  const own = sessionPulls({ ...job, prs: [] }).length ? pulls[0] : null;
  // After a follow-up message the latest pull request of the earlier turns stays in the top bar.
  const pull = own ?? pulls.at(-1);
  $("prLink").hidden = !pull;
  if (pull) {
    $("prLink").href = pull.url;
    $("prLink").textContent = c("open_pr") + " · " + c("pr_" + (pull.status || "unknown"));
    $("prLink").title = c("pr_" + (pull.status || "unknown"));
    $("prLink").dataset.status = pull.status;
    $("prLink").setAttribute("aria-label", c("open_pr"));
  }
  // The card and its merge button are only about the pull request of this turn.
  const card = url && node("div", { className: "prcard" },
    node("p", {}, job.pr_title || c("pr_ready")),
    own ? node("span", { className: "pull-status", "data-status": own.status }, c("pr_" + (own.status || "unknown"))) : null,
    own ? node("a", { className: "btn btn-primary", href: own.url, target: "_blank", rel: "noopener noreferrer" }, c("open_pr")) : null);
  $("pull").replaceChildren(card || "", pullList(job));
  const editable = job.id && (job.kind ?? "code") === "code" && ["review", "completed", "pr"].includes(job.status);
  if (!editable || own?.status !== "open" || !job.pr_head) return;
  card.append(Object.assign(mergeButton(own.repo, own.number, job.pr_head), { disabled: isCopy(job) }));
}

// Review
function selectionChanged() {
  showBulk();
  const own = openRow();
  for (const line of $("jobs").querySelectorAll(".job")) {
    line.querySelector("button").setAttribute("aria-current", line.dataset.id === own);
  }
  const ready = inspected?.review && inspected.task_id === selected && !inspected.review.cleared && !inspected.review.trashed;
  $("reviewActions").hidden = !ready || saving;
  for (const item of $("reviewActions").children) item.disabled = saving || isCopy(inspected);
  showSending();
  follow();
}
async function approveReview() {
  if (saving || !inspected?.review) return;
  const { task_id, review: { version } } = inspected;
  saving = true;
  selectionChanged();
  let refused;
  try { await api("review", { action: "approve", items: [{ task_id, version }] }); }
  catch (error) { refused = error; }
  saving = false;
  if (refused) {
    // Read the session again, so the next try uses its current version. It may also be approved by now.
    await refresh().catch(selectionChanged);
    if (!state.jobs.find(job => job.task_id === task_id)?.review?.cleared) {
      throw refused.code === "conflict" ? Error(c("approve_conflict")) : refused;
    }
  }
  BlastoUI.toast(c("cleared"), { kind: "success" });
  if (!refused) await refresh();
}
for (const item of $("reviewActions").children) item.onclick = () => run(item, approveReview);

// Queue controls
const toggleLabel = node("span");
$("toggle").append(toggleLabel);
click("toggle", async () => { await api("control", { action: paused ? "resume" : "pause" }); await refresh(); });
// The saved copy keeps finished work readable while Blasto Core is unreachable.
async function savedState() {
  const saved = await api(showArchived ? "copy?include_archived=1" : "copy");
  if (!current) await loadProjects(saved);
  $("notice").textContent = saved.synced_at ? c("offline_since", { time: formatDateTime(saved.synced_at, lang) }) : c("offline_copy");
  return { ...saved, nodes: [], provider_metrics: {} };
}
const coreLost = error => error.code === "core_unavailable";
let reached = false;
async function refresh() {
  const request = ++sequence;
  let next, lost = false;
  reached = false;
  try { next = await api(showArchived ? "state?include_archived=1" : "state"); }
  catch (error) {
    if (!coreLost(error)) throw error;
    next = await savedState();
    lost = true;
  }
  reached = !lost;
  if (request !== sequence || saving) return;
  state = { nodes: [], provider_metrics: {}, sessions, ...next };
  offline = lost;
  $("notice").hidden = !lost;
  paused = state.paused;
  // Show this control only while work is held, so nobody waits on a paused queue.
  if (paused && !lost) {
    $("notice").textContent = c("queue_paused");
    $("notice").hidden = false;
  }
  $("toggle").hidden = lost || !paused;
  // Keep the mutable toggle label intact while runAction temporarily replaces it.
  toggleLabel.textContent = c(paused ? "start" : "pause");
  return renderJobs();
}

function open() {
  page = "work";
  selected = "";
  listed = "";
  shownJob = {};
  document.body.dataset.page = page;
  return run(null, refresh);
}
$("newTask").onclick = () => {
  if (showArchived) {
    showArchived = false;
    $("archivedToggle").setAttribute("aria-pressed", "false");
  }
  select("");
  closeDrawer();
  $("spec").focus();
};
$("newSession").onclick = () => $("newTask").click();
// A browser tab keeps Command+N or Ctrl+N for a new window and never tells the page. An installed Vibe and the desktop
// app pass it on. With Shift and O it works everywhere, so the page shows the keys that work in this window.
const mac = /Mac|iP/.test(navigator.platform);
const ownWindow = !!window.blastoDesktop || matchMedia("(display-mode: standalone), (display-mode: minimal-ui)").matches;
const newKeys = mac ? ownWindow ? "⌘N" : "⇧⌘O" : ownWindow ? "Ctrl+N" : c("new_session_keys");
$("newKeys").textContent = newKeys;
$("newSession").title = c("new_session") + " (" + newKeys + ")";
for (const id of ["newTask", "newSession"])
  $(id).setAttribute("aria-keyshortcuts", mac ? "Meta+N Meta+Shift+O" : "Control+N Control+Shift+O");
document.addEventListener("keydown", event => {
  const [main, other] = mac ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
  if (!main || other || event.altKey || event.key.toLowerCase() !== (event.shiftKey ? "o" : "n")) return;
  if (document.querySelector("dialog[open]")) return;
  event.preventDefault();
  if (!event.repeat) $("newTask").click();
});
// The desktop app opens a new session from any page with this address.
function openNew() {
  if (location.hash !== "#new") return;
  history.replaceState(null, "", location.pathname + location.search);
  if (!document.querySelector("dialog[open]")) $("newTask").click();
}
window.addEventListener("hashchange", openNew);
$("archivedToggle").onclick = () => {
  showArchived = !showArchived;
  $("archivedToggle").setAttribute("aria-pressed", String(showArchived));
  listed = "";
  selected = "";
  run(null, refresh);
};
$("cancelDelete").onclick = () => { pendingDelete = []; $("deleteDialog").close(); };
$("confirmDelete").onclick = () => {
  const ids = pendingDelete;
  if (!ids.length) return;
  run($("confirmDelete"), async () => {
    $("deleteDialog").close();
    pendingDelete = [];
    // The rows leave the list at once. A refused delete brings them back with the next list.
    const jobs = state.jobs, turns = ids.map(id => turnsOf(jobs.find(job => job.task_id === id) ?? { task_id: id })), gone = turns.flat();
    state = { ...state, jobs: jobs.filter(job => !gone.includes(job.task_id)) };
    for (const id of gone) { sessions.delete(id); picked.delete(id); }
    if (gone.includes(selected)) selected = "";
    renderJobs().catch(() => {});
    // The newest turn goes first. When Core refuses it, the session keeps its earlier turns.
    const results = await Promise.allSettled(turns.map(async own => {
      for (const id of own.toReversed()) await api("jobs/" + id + "/delete", {}, "POST", id);
    }));
    const failed = results.find(result => result.status === "rejected");
    if (failed) {
      state = { ...state, jobs };
      renderJobs().catch(() => {});
      throw failed.reason;
    }
    refresh().catch(() => {});
  });
};
$("bulkArchive").onclick = () => run($("bulkArchive"), async () => {
  const ids = [...picked], archived = !showArchived;
  picked.clear();
  const results = await Promise.allSettled(ids.map(id => archive(id, archived)));
  const failed = results.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
});
$("bulkTags").onclick = () => openTags([...picked]);
$("tagDone").onclick = () => $("tagDialog").close();
submit($("tagForm"), async () => {
  const name = $("tagInput").value;
  if (!name.trim()) return;
  await changeTags({ add: [name] });
  $("tagInput").value = "";
});
$("bulkDelete").onclick = () => {
  pendingDelete = [...picked];
  $("deleteMessage").textContent = c("confirm_delete_sessions", { count: pendingDelete.length });
  $("deleteDialog").showModal();
};
$("bulkClear").onclick = () => { picked.clear(); selectionChanged(); };
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && picked.size && !document.querySelector("dialog[open]")) $("bulkClear").click();
});

// The session rail collapses on wide screens and slides over the chat on phones and tablets.
const wide = matchMedia("(min-width: 1024px)");
const railShown = () => wide.matches ? !document.body.classList.contains("rail-closed") : document.body.classList.contains("rail-open");
function showRail(shown) {
  const drawer = !wide.matches;
  document.body.classList.toggle("rail-open", drawer && shown);
  if (!drawer) document.body.classList.toggle("rail-closed", !shown);
  $("railToggle").setAttribute("aria-expanded", shown);
  // Keep the keyboard in the open drawer and its toggle.
  for (const item of [document.querySelector("main"), ...all("header.app-bar > :not(.bar-actions), .bar-actions > :not(#railToggle)")]) item.inert = drawer && shown;
}
function closeDrawer() {
  if (!document.body.classList.contains("rail-open")) return;
  showRail(false);
  $("railToggle").focus();
}
// The apps and account sheet opens over the drawer on phones, so the drawer closes first.
$("appsMenu").addEventListener("click", () => showRail(false));
$("railToggle").onclick = () => {
  const shown = !railShown();
  showRail(shown);
  if (wide.matches) remember("rail", shown ? "open" : "closed");
  else if (shown) $("newTask").focus();
};
// Dragging or using the arrow keys on the rail edge widens or narrows the column on wide screens.
const railBounds = [200, 560];
const setRail = width => document.body.style.setProperty("--rail", Math.min(railBounds[1], Math.max(railBounds[0], Math.round(width))) + "px");
const savedRail = Number(stored("railWidth"));
if (savedRail) setRail(savedRail);
const railWidth = () => $("rail").getBoundingClientRect().width;
$("railResize").addEventListener("pointerdown", event => {
  const handle = $("railResize"), start = event.clientX, from = railWidth();
  handle.setPointerCapture(event.pointerId);
  document.body.classList.add("rail-resizing");
  const move = e => setRail(from + (e.clientX - start) * (document.dir === "rtl" ? -1 : 1));
  const stop = () => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", stop);
    handle.removeEventListener("pointercancel", stop);
    document.body.classList.remove("rail-resizing");
    remember("railWidth", Math.round(railWidth()));
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", stop);
  handle.addEventListener("pointercancel", stop);
});
$("railResize").addEventListener("keydown", event => {
  const step = { ArrowLeft: -16, ArrowRight: 16 }[event.key];
  if (!step) return;
  event.preventDefault();
  setRail(railWidth() + step);
  remember("railWidth", Math.round(railWidth()));
});
$("scrim").onclick = closeDrawer;
wide.addEventListener("change", () => showRail(wide.matches && stored("rail") !== "closed"));
showRail(wide.matches && stored("rail") !== "closed");
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
  const menu = $("jobs").querySelector(".job-menu[open]");
  if (menu) {
    menu.open = false;
    menu.querySelector("summary").focus();
  } else if ($("more").open) {
    $("more").open = false;
    $("more").querySelector("summary").focus();
  } else closeDrawer();
});
document.addEventListener("click", event => {
  if (!$("more").contains(event.target) || event.target.closest("#actions button")) $("more").open = false;
  for (const menu of $("jobs").querySelectorAll(".job-menu[open]")) {
    if (!menu.contains(event.target)) menu.open = false;
  }
});

// Settings sits behind the account at the bottom of the rail.
async function loadAccount() {
  const { ok, data } = await sharedRead("/api/auth/me");
  const name = data?.user?.email?.split("@")[0];
  if (!ok || !name) return;
  $("avatar").textContent = name.split(/[._-]+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  $("account").setAttribute("aria-label", name + ", " + copy("ui.settings"));
  $("account").title = name;
}

// The open session streams its changes while it can still change. Polling covers every moment without a stream.
let rest = 0;
const following = status => ["waiting", "running", "needs_human"].includes(status);
// A session with a pull request that can still change keeps streaming, so a merge or conflict shows at once.
const listening = job => following(job?.status) || pullsChange(job ?? {});
function follow() {
  const id = !offline && !document.hidden && !isCopy(inspected) && chatPages.includes(page) && inspected?.task_id === selected && listening(inspected) ? selected : "";
  if ((live?.id ?? "") === id) return;
  live?.source.close();
  live = undefined;
  if (!id || rest || !globalThis.EventSource) return;
  const source = new EventSource("/api/coding/jobs/" + encode(id) + "/stream?project=" + encode(project));
  const mine = live = { id, source, age: 0 };
  // Another attempt starts after a pause in seconds.
  const stop = pause => {
    source.close();
    if (live !== mine) return;
    live = undefined;
    rest = pause;
  };
  source.addEventListener("job", event => {
    if (live !== mine) return;
    mine.age = 0;
    mine.job = JSON.parse(event.data);
    if (document.querySelector("dialog[open]")) return;
    const changed = inspected?.status !== mine.job.status;
    inspect().then(() => changed && !sending && refresh()).catch(() => {});
  });
  source.addEventListener("end", () => stop(5));
  source.onerror = () => {
    // The browser connects again on its own, unless the server refused the stream.
    if (source.readyState === EventSource.CLOSED) stop(30);
    else mine.job = undefined;
  };
}
const working = () => reached && chatPages.includes(page) &&
  state.jobs.some(job => !job.archived_at && (job.status === "running" || job.status === "waiting" && !paused));

// One request brings everything the first screen needs. Without it, each part loads on its own.
async function loadFirst() {
  const first = await api("bootstrap");
  if (first.projects) early.set("projects", first.projects);
  // An answer read before an archive or a delete would bring that session back, so the page reads again instead.
  if (first.state && !changedEarly.size) early.set("state", first.state);
  if (first.job && !changedEarly.has(first.job.task_id)) early.set("jobs/" + first.job.task_id, first.job);
}
// Vibe's saved copy fills the screen while Core works on the first answer. Core has confirmed the account for it too.
async function showCopy() {
  const saved = await api("copy?opening=1");
  if (saved.default_model) setOwnModel(saved.default_model);
  // Once the page has asked for a current list, the copy would only bring back an older one.
  if (sequence || !saved.online || !saved.projects.some(item => item.id === project)) return;
  state = { ...state, jobs: saved.jobs };
  opening = saved.job?.task_id;
  if (saved.detail_saved) sessions.set(opening, copied = saved.job);
  if (waitingPlan()) drafting = true;
  showProjects(saved.projects);
  document.body.dataset.page = page;
  setTimeout(() => {
    if (sequence) return;
    $("notice").textContent = copy("ui.stillWorking");
    $("notice").hidden = false;
  }, 2000);
  await renderJobs();
}

mountRepoPickers();
import("./help.mjs");
fetch("/api/capabilities?view=workspace").then(response => response.json()).then(mountTrust).catch(() => {});
loadAccount().catch(() => {});
openNew();
run(null, async () => {
  let drawn;
  const start = async () => {
    await loadFirst().catch(() => {});
    try { await loadProjects(); } catch (error) { if (!coreLost(error)) throw error; }
    opening = undefined;
    // The list and the session of the copy stay, so an equal answer changes nothing on screen.
    drawn = listed ? run(null, refresh) : open();
  };
  const started = start();
  firstAnswer = started.then(() => drawn, () => {
    sequence++;
    $("notice").hidden = true;
  }).then(() => { firstAnswer = undefined; });
  showCopy().catch(() => {});
  await started;
  const connections = loadGitHub().catch(() => {});
  if (handoff) run(null, () => loadHandoff(connections));
  loadUploads().catch(() => {});
  let busy = false, failed = false, seconds = 0;
  async function update() {
    seconds++;
    if (rest) rest--;
    // A stream lasts under a minute before the browser opens the next one, so a quiet older one is lost.
    if (live && ++live.age > 60) {
      live.source.close();
      live = undefined;
    }
    follow();
    if (busy || document.hidden || saving || sending || document.querySelector("dialog[open]")) return;
    // Active work refreshes every second. A quiet page, or one that streams its open session, does so every fifth.
    const slow = seconds % 5 !== 0;
    if (slow && (live?.job || !working())) return;
    busy = true;
    early.clear();
    try {
      await refresh();
      if (failed) $("error").textContent = "";
      failed = false;
    } catch (error) {
      failed = true;
      show($("error"), error);
    }
    busy = false;
  }
  setInterval(update, 1000);
  document.addEventListener("visibilitychange", () => {
    follow();
    if (document.hidden) return;
    seconds = 4;
    update();
  });
});
