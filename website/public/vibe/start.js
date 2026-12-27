import { localizePage, showSuspension, translatedValue } from "./i18n.mjs";
import { guardedFetch, mountTrust } from "./trust.mjs";
import { connectGithub, node } from "./github-connect.mjs";

const { copy, lang } = localizePage();
const s = (key, values) => copy("start." + key, values);
const $ = id => document.getElementById(id);
const session = {
  get(key) { try { return sessionStorage.getItem("vibe." + key); } catch { return null; } },
  set(key, value) { try { value === null ? sessionStorage.removeItem("vibe." + key) : sessionStorage.setItem("vibe." + key, value); } catch { /* Storage disabled */ } },
};
const remember = (key, value) => { try { localStorage.setItem("vibe.coding." + key, value); } catch { /* Storage disabled */ } };

let project = "default", services = [], account = null, busy = false;

async function api(path, body, scope = project) {
  const url = new URL("/api/coding/" + path, location.origin);
  if (path !== "projects") url.searchParams.set("project", scope);
  let response;
  try {
    response = await guardedFetch(url, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  } catch (error) {
    if (error.trust) throw error;
    throw Object.assign(Error(s("lost")), { code: "core_unavailable" });
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  const text = translatedValue("trust." + data.code, lang, data.error || copy("coding.error.unavailable"));
  throw Object.assign(Error(translatedValue("start.error." + data.code, lang, translatedValue("coding.error." + data.code, lang, text))),
    { code: data.code, data });
}
function show(error) {
  if (!showSuspension($("error"), error.data, lang)) $("error").textContent = error.message;
}

// Ready-made descriptions. The parts in brackets are for the person to fill in.
const points = ["booking", "business", "shop", "form", "event", "tracker", "about", "quiz"];
const blank = text => /\[[^\]]+\]/.exec(text);
function selectBlank() {
  const box = $("idea"), next = blank(box.value);
  box.focus();
  if (next) box.setSelectionRange(next.index, next.index + next[0].length);
}
function choosePoint(id) {
  const box = $("idea"), ready = points.map(point => s("point." + point + ".text"));
  // Own words are only replaced after a yes.
  if (box.value.trim() && !ready.includes(box.value) && !confirm(s("points_replace"))) return;
  box.value = s("point." + id + ".text");
  box.oninput();
  $("error").textContent = "";
  selectBlank();
}
$("points").replaceChildren(...points.map(id => {
  const button = node("button", { type: "button" }, s("point." + id));
  button.onclick = () => choosePoint(id);
  return button;
}));

function renderServices() {
  $("services").replaceChildren(...services.map(service => {
    const button = node("button", { type: "button" }, s(account ? "another_account" : "connect", { service: service.name }));
    button.onclick = () => connect(service).catch(show);
    return node("div", { className: "service" },
      node("div", {}, node("b", {}, service.name), account
        ? node("p", { className: "good" }, s("connected_as", { name: account.account_label || service.name }))
        : node("p", {}, s("about." + service.id))), button);
  }));
  $("oneAccount").hidden = !account;
}
async function connect(service = services[0]) {
  $("error").textContent = "";
  const connected = await connectGithub({ signup: service?.signup });
  if (!connected) return false;
  account = connected;
  renderServices();
  $("repo").repoPicker?.reload();
  return true;
}

const stages = ["setting_up", "first_version"];
function progress(at) {
  $("progress").hidden = at < 0;
  $("progress").replaceChildren(...stages.map((stage, index) => {
    const line = node("li", {}, s(index < at ? stage + "_done" : stage));
    line.dataset.state = index < at ? "done" : index === at ? "now" : "next";
    return line;
  }));
}
function working(on) {
  busy = on;
  $("go").disabled = on;
  $("go").setAttribute("aria-busy", String(on));
}
const address = id => "/vibe/?project=" + encodeURIComponent(id);

// The same ID for the same start, also after a reload, so the server continues where the connection broke.
// Other words are another project, so they get a new ID.
function attempt(words) {
  const [saved, about] = JSON.parse(session.get("start.attempt") ?? "[]");
  const id = saved && about === words ? saved : crypto.randomUUID();
  session.set("start.attempt", JSON.stringify([id, words]));
  return id;
}
async function setUp(id, idea) {
  const body = { attempt: id, idea, private: $("private").checked };
  for (const [key, value] of Object.entries({ name: $("name").value.trim(), org: $("org").value.trim(),
    repo: $("repo").value.trim() })) if (value) body[key] = value;
  try { return await api("projects/start", body); }
  catch (error) {
    if (!["github_sign_in_ended", "github_not_connected"].includes(error.code)) throw error;
    // GitHub no longer accepts the saved sign-in, so ask for a new one and go on.
    if (!await connect()) throw error;
    return api("projects/start", body);
  }
}
$("start").onsubmit = async event => {
  event.preventDefault();
  const idea = $("idea").value.trim();
  if (!idea || busy) return;
  // Only the brackets of a starting point count. Brackets that people type themselves stay as they are.
  const open = blank(idea)?.[0];
  if (open && points.some(id => s("point." + id + ".text").includes(open))) {
    $("error").textContent = s("points_blank", { part: open });
    return selectBlank();
  }
  working(true);
  $("error").textContent = "";
  $("open").hidden = true;
  try {
    if (!account && !await connect()) return;
    progress(0);
    const id = attempt(idea);
    const made = await setUp(id, idea);
    progress(1);
    remember("project", made.project);
    remember("repo." + made.project, made.repo);
    if (account) remember("github." + made.project, account.id);
    session.set("start.attempt", null);
    session.set("start.idea", null);
    try { await api("tasks/submit", { id, spec: idea, kind: "code", work_type: "auto", repo: made.repo }, made.project); }
    catch (error) {
      // Blasto Core keeps one job for each ID, so a refused second copy means that the first one arrived.
      if (error.code === "conflict") return location.assign(address(made.project));
      // The project is there. Its page keeps the words ready to send again.
      // The answer can be lost after the work arrived, so the page also sends it under the same ID.
      session.set("starter." + made.project, idea);
      session.set("starter.id." + made.project, id);
      $("open").href = address(made.project);
      $("open").hidden = false;
      $("go").hidden = true;
      throw error;
    }
    location.assign(address(made.project));
  } catch (error) {
    progress(-1);
    show(error);
    if (["name_taken", "github_org_blocked"].includes(error.code)) $("options").open = true;
  } finally { working(false); }
};
$("idea").oninput = () => session.set("start.idea", $("idea").value);

// The picker needs the account list and is only for people who open the options.
$("options").addEventListener("toggle", async () => {
  if (!$("options").open || $("repo").repoPicker) return;
  const { enhanceRepoInput } = await import("./repo-picker.mjs");
  enhanceRepoInput($("repo"), { allowEmpty: true, noneLabel: s("make_new"), project: () => project, accountId: () => account?.id ?? "", ariaLabel: s("existing") });
});
// For people whose computer already has the project folder open. The message goes to the coding page unsent.
$("local").onclick = () => {
  remember("local", "1");
  if ($("idea").value.trim()) session.set("starter." + project, $("idea").value.trim());
  location.assign(address(project));
};

async function load() {
  $("idea").value = session.get("start.idea") ?? "";
  const data = await api("projects");
  const { projects = [], active_project } = data;
  project = active_project || projects[0]?.id || "default";
  const mine = projects.filter(row => row.repos?.length);
  $("existing").hidden = !mine.length;
  $("projects").replaceChildren(...mine.map(row => node("li", {}, node("a", { href: address(row.id) }, row.name))));
  ({ services, account } = await api("projects/start"));
  renderServices();
}
fetch("/api/capabilities?view=workspace").then(response => response.json()).then(mountTrust).catch(() => {});
load().catch(show);
$("idea").focus();
