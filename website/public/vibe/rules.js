// The rules board page. rules-view.mjs builds what the server answered.
import { localizePage, translatedValue } from "./i18n.mjs";
import { boardView } from "./rules-view.mjs";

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
};
$("repo").onchange = () => open($("repo").value);

// The hidden vault: add an example with the form of an operation, or remove one.
$("board").addEventListener("submit", async event => {
  const form = event.target.closest("form[data-operation]");
  if (!form) return;
  event.preventDefault();
  const inputs = Object.fromEntries([...form.querySelectorAll("[data-input]")].map(field => [field.dataset.input, Number(field.value)]));
  const note = form.elements.note.value.trim();
  try {
    await read("vault", { operation: form.dataset.operation, inputs, expected: Number(form.elements.expected.value), ...(note && { note }) });
    await open($("repo").value, true);
  } catch (error) {
    form.querySelector("[role=status]").textContent = error.message;
  }
});
$("board").addEventListener("click", async event => {
  const id = event.target.closest("[data-remove]")?.dataset.remove;
  if (!id) return;
  try {
    await read("vault/" + id + "/delete", {});
    await open($("repo").value, true);
  } catch (error) {
    $("status").textContent = error.message;
  }
});

try {
  ({ can_write: canWrite = false } = await read("status"));
  const { projects = [] } = await read("projects");
  const repos = projects.find(row => row.id === project)?.repos ?? [];
  $("repo").replaceChildren(...repos.map(name => create("option", name)));
  if (repos.includes(params.get("repo"))) $("repo").value = params.get("repo");
  await open($("repo").value);
} catch (error) {
  $("status").textContent = error.message;
}
