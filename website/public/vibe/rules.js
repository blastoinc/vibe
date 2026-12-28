// The rules board page. rules-view.mjs builds what the server answered.
import { localizePage, translatedValue } from "./i18n.mjs";
import { boardView, fixesView } from "./rules-view.mjs";

const { copy, lang } = localizePage();
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const stored = () => { try { return localStorage.getItem("vibe.coding.project"); } catch { return null; } };
const project = params.get("project") || stored() || "default";
$("back").href += "?project=" + encodeURIComponent(project);

function create(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

// Reads a route of the project, or sends body to it.
async function read(path, body, query = {}) {
  const url = new URL("/api/coding/" + path, location.origin);
  for (const [name, value] of Object.entries({ project, ...query })) if (value) url.searchParams.set(name, value);
  const response = await fetch(url, { method: body ? "POST" : "GET", headers: { Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(translatedValue("coding.error." + data.code, lang, copy("rules.unavailable")));
  return data;
}

function show(view) {
  $("status").textContent = view.status;
  $("advice").textContent = view.advice;
  $("advice").hidden = !view.advice;
  $("summary").hidden = !view.summary.length;
  $("summary").replaceChildren(...view.summary);
  $("board").replaceChildren(...view.cards);
  $("notes").replaceChildren(...view.notes);
}
const blank = status => ({ status, advice: "", summary: [], cards: [], notes: [] });

// Only the answer for the latest choice is shown. An earlier one that arrives late is dropped.
// The board of one repository never stays under the name of another: it goes when another
// repository is chosen, and when the board of the chosen one cannot be read.
let canWrite = false, asked = 0, shown;
// A fix is a task in Coding. Its line here says how it did.
async function showFixes() {
  const { fixes } = await read("fixes").catch(() => ({}));
  $("fixes").replaceChildren(...fixesView(fixes, copy, create, project));
}
async function open(repo, quiet) {
  const turn = ++asked;
  if (repo !== shown) show(blank(""));
  if (!quiet) $("status").textContent = copy("rules.loading");
  try {
    const board = await read("rules", undefined, { repo });
    if (turn !== asked) return;
    show(boardView(board, copy, create, canWrite));
    shown = repo;
  } catch (error) {
    if (turn !== asked) return;
    show(blank(error.message));
    shown = undefined;
  }
}

$("pick").onsubmit = event => {
  event.preventDefault();
  open($("repo").value);
  // A task may have ended since the page opened, so its fix is read again too.
  showFixes();
};
$("repo").onchange = () => open($("repo").value);

// A form of an operation adds a hidden example. A form of a question answers it: kept hidden, or added to the spec by a task.
$("board").addEventListener("submit", async event => {
  const form = event.target.closest("form[data-operation], form[data-answer]");
  if (!form) return;
  event.preventDefault();
  // One answer is sent once. While a request is under way the form takes no other.
  if (form.dataset.busy) return;
  form.dataset.busy = "1";
  const said = form.querySelector("[role=status]"), expected = Number(form.elements.expected.value);
  const buttons = [...form.querySelectorAll("button")], toSpec = event.submitter?.value === "spec";
  for (const button of buttons) button.disabled = true;
  let started = false;
  try {
    if (form.dataset.answer) {
      const answer = { operation: form.dataset.answer, inputs: JSON.parse(form.dataset.inputs), expected }, rule = form.elements.rule.value.trim();
      if (toSpec) {
        await read("examples", { repo: $("repo").value, ...answer, ...(rule && { rule }) });
        said.textContent = copy("rules.answer.started");
        started = true;
        return;
      }
      await read("vault", { ...answer, ...(rule && { note: rule }) });
    } else {
      const inputs = Object.fromEntries([...form.querySelectorAll("[data-input]")].map(field => [field.dataset.input, Number(field.value)]));
      const note = form.elements.note.value.trim();
      await read("vault", { operation: form.dataset.operation, inputs, expected, ...(note && { note }) });
    }
    await open($("repo").value, true);
  } catch (error) {
    said.textContent = error.message;
  } finally {
    delete form.dataset.busy;
    // After a task has started, the answer cannot be sent to the spec a second time.
    for (const button of buttons) button.disabled = started && button.value === "spec";
  }
});
$("board").addEventListener("click", async event => {
  const button = event.target.closest("[data-remove], [data-fix]");
  if (!button) return;
  const { remove, fix, operation } = button.dataset;
  button.disabled = true;
  try {
    if (fix) {
      await read("fixes", { repo: $("repo").value, operation, example: fix });
      await showFixes();
      $("status").textContent = copy("rules.fix.started");
      $("status").scrollIntoView({ block: "nearest" });
    } else {
      await read("vault/" + remove + "/delete", {});
      await open($("repo").value, true);
    }
  } catch (error) {
    $("status").textContent = error.message;
    $("status").scrollIntoView({ block: "nearest" });
    button.disabled = false;
  }
});

try {
  ({ can_write: canWrite = false } = await read("status"));
  const { projects = [] } = await read("projects");
  const repos = projects.find(row => row.id === project)?.repos ?? [];
  $("repo").replaceChildren(...repos.map(name => create("option", name)));
  if (repos.includes(params.get("repo"))) $("repo").value = params.get("repo");
  await Promise.all([open($("repo").value), showFixes()]);
} catch (error) {
  $("status").textContent = error.message;
}
