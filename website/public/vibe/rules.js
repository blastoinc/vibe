// The rules board page. rules-view.mjs builds what the server answered.
import { localizePage, translatedValue } from "./i18n.mjs";
import { boardView } from "./rules-view.mjs";

const { copy, lang } = localizePage();
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const stored = () => { try { return localStorage.getItem("vibe.coding.project"); } catch { return null; } };
const project = params.get("project") || stored() || "default";

function create(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

async function read(path) {
  const response = await fetch("/api/coding/" + path, { headers: { Accept: "application/json" } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(translatedValue("coding.error." + data.code, lang, copy("rules.unavailable")));
  return data;
}

async function open(repo) {
  $("status").textContent = copy("rules.loading");
  try {
    const board = await read("rules?project=" + encodeURIComponent(project) + (repo ? "&repo=" + encodeURIComponent(repo) : ""));
    const view = boardView(board, copy, create);
    $("status").textContent = view.status;
    $("advice").textContent = view.advice;
    $("advice").hidden = !view.advice;
    $("summary").hidden = !view.summary.length;
    $("summary").replaceChildren(...view.summary);
    $("board").replaceChildren(...view.cards);
    $("notes").replaceChildren(...view.notes);
  } catch (error) {
    $("status").textContent = error.message;
  }
}

$("pick").onsubmit = event => {
  event.preventDefault();
  open($("repo").value);
};
$("repo").onchange = () => open($("repo").value);

try {
  const { projects = [] } = await read("projects?project=" + encodeURIComponent(project));
  const repos = projects.find(row => row.id === project)?.repos ?? [];
  $("repo").replaceChildren(...repos.map(name => create("option", name)));
  if (repos.includes(params.get("repo"))) $("repo").value = params.get("repo");
  await open($("repo").value);
} catch (error) {
  $("status").textContent = error.message;
}
