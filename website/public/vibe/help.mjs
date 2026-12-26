import { guardedFetch } from "./trust.mjs";
import { t, showSuspension } from "./i18n.mjs";
import { browserLanguage } from "./languages.mjs";
import { markdown } from "./markdown.mjs";

const prefix = "vibe.help.";
function purge(keep) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix) && key !== keep) sessionStorage.removeItem(key);
    }
  } catch { /* Storage may be disabled. */ }
}

const language = browserLanguage();
const label = name => t("help." + name, language);
function element(tag, text, className = "") {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}
function button(text, click) {
  const node = element("button", text);
  node.type = "button";
  node.onclick = click;
  return node;
}

const dialog = element("dialog");
dialog.id = "vibe-help";
dialog.lang = language;
dialog.setAttribute("aria-label", label("open"));
const entry = button(label("open"), () => openHelp("docs"));
entry.id = "help-entry";
(document.querySelector(".blasto-topbar-nav .app-actions") || document.querySelector(".app-actions") || document.querySelector(".blasto-topbar-nav") || document.querySelector("header")).append(entry);
document.body.append(dialog);

let generation = 0;
let shortcut;
function route() {
  const tab = location.hash.match(/^#help\/(docs|assistant)$/)?.[1] ||
    new URLSearchParams(location.search).get("help");
  if (["docs", "assistant"].includes(tab)) {
    shortcut = tab;
    if (!entry.hidden) openHelp(tab);
  }
}
window.addEventListener("hashchange", route);
dialog.onclose = () => {
  generation++;
  dialog.replaceChildren();
  const url = new URL(location.href);
  if (url.hash.startsWith("#help/")) url.hash = "";
  url.searchParams.delete("help");
  history.replaceState(null, "", url);
  shortcut = undefined;
};

export function helpSession(scope) {
  purge(scope ? prefix + scope : null);
  entry.hidden = !scope;
  if (!scope) {
    dialog.close();
  } else if (shortcut) openHelp(shortcut);
}

async function openHelp(tab) {
  const current = ++generation;
  const close = button(label("close"), () => dialog.close());
  const status = element("p", label("waiting"));
  dialog.replaceChildren(close, status);
  if (!dialog.open) dialog.showModal();
  try {
    const response = await fetch("/api/help/docs?lang=" + language);
    const data = await response.json();
    if (generation !== current) return;
    if (showSuspension(status, data, language)) return;
    const scope = response.headers.get("X-Vibe-Help-User");
    if (!response.ok || !scope) {
      if (response.status === 401) purge();
      status.textContent = response.status === 401 ? label("signin") : label("error");
      return;
    }
    render(data, scope, tab, close, current);
  } catch {
    status.textContent = label("error");
  }
}

function render({ rule_example, articles, categories, app_version }, scope, tab, close, current) {
  const key = prefix + scope;
  purge(key);
  let messages = [];
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (Array.isArray(saved)) messages = saved.slice(-24);
  } catch { /* Keep the conversation in memory. */ }

  const tabs = element("div", "", "help-row");
  const docs = element("div");
  const chat = element("div");
  const reader = button(label("docs"), () => show("docs"));
  const assistant = button(label("assistant"), () => show("assistant"));
  tabs.append(reader, assistant, close);
  dialog.replaceChildren(tabs, docs, chat);
  function show(view) {
    docs.hidden = view !== "docs";
    chat.hidden = !docs.hidden;
    reader.setAttribute("aria-pressed", String(!docs.hidden));
    assistant.setAttribute("aria-pressed", String(!chat.hidden));
    dialog.scrollTop = 0;
    if (chat.hidden) search.focus();
    else {
      question.focus();
      log.scrollTop = log.scrollHeight;
    }
  }

  const filters = element("div", "", "help-row");
  const search = element("input");
  search.type = "search";
  search.placeholder = label("search");
  search.setAttribute("aria-label", search.placeholder);
  const category = element("select");
  category.setAttribute("aria-label", label("all"));
  category.add(new Option(label("all"), ""));
  for (const name of categories) category.add(new Option(name, name));
  filters.append(search, category);
  const list = element("div");
  docs.append(element("small", "Blasto Vibe · " + app_version), filters, list);
  const fold = value => value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  function filter(target) {
    list.replaceChildren();
    const terms = fold(search.value.trim()).split(/\s+/);
    for (const article of articles) {

      if (category.value && category.value !== article.category) continue;
      const text = fold(Object.values(article).join(" "));
      if (!target && !terms.every(term => text.includes(term))) continue;
      const item = element("details");
      item.open = target === article.id;
      item.append(element("summary", article.title), element("strong", article.summary),
        element("p", article.body));
      if (article.id === rule_example?.article) {
        item.append(element("p", label("rule")), element("pre", JSON.stringify(rule_example.spec, null, 2)),
          element("pre", rule_example.test));
      }
      if (item.open) list.prepend(item);
      else list.append(item);
    }
    if (!list.childElementCount) list.append(element("p", label("empty")));
  }
  search.oninput = category.onchange = () => filter();
  filter();

  const log = element("div", "", "help-log");
  log.setAttribute("role", "log");
  const status = element("div");
  status.setAttribute("role", "status");
  const form = element("form", "", "help-row");
  const question = element("textarea");
  question.required = true;
  question.maxLength = 4000;
  question.placeholder = label("question");
  question.setAttribute("aria-label", question.placeholder);
  const send = element("button", label("send"));
  const clear = button(label("clear"), () => {
    messages = [];
    draw();
  });
  form.append(question, send, clear);
  chat.append(log, status, form);
  function draw() {
    log.replaceChildren(element("p", label("intro")));
    for (const message of messages) {
      const turn = element("div", "", "help-" + message.role);
      turn.append(message.role === "assistant" ? markdown(message.content) : element("p", message.content));
      for (const id of message.sources || []) {
        const article = articles.find(a => a.id === id);
        if (article) turn.append(button(article.title, () => {
          search.value = "";
          category.value = "";
          filter(id);
          show("docs");
        }));
      }
      log.append(turn);
    }
    log.scrollTop = log.scrollHeight;
    try { sessionStorage.setItem(key, JSON.stringify(messages)); } catch { /* Session only. */ }
  }
  draw();
  form.onsubmit = async event => {
    event.preventDefault();
    const content = question.value.trim();
    if (!content || send.disabled) return;
    send.disabled = clear.disabled = question.disabled = true;
    const turns = [...messages, { role: "user", content }].slice(-24);
    status.textContent = label("waiting");
    try {
      const response = await guardedFetch("/api/help/ask", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Vibe-Help-User": scope },
        body: JSON.stringify({ language, page: location.pathname,
          platform: navigator.userAgent.includes("Electron") ? "desktop" : "web",
          messages: turns.map(({ role, content }) => ({ role, content: content.slice(0, 4000) })) }),
      });
      const data = await response.json();
      if (current !== generation) return;
      if ([401, 403].includes(response.status)) {
        purge();
        dialog.replaceChildren(close, element("p", label("signin")));
        return;
      }
      if (!response.ok) throw Error();
      messages = [...turns, { role: "assistant", content: data.answer,
        sources: data.citations.map(c => c.id) }].slice(-24);
      question.value = status.textContent = "";
      draw();
    } catch (error) {
      status.textContent = error.trust ? error.message : label("error");
    } finally {
      send.disabled = clear.disabled = question.disabled = false;
      if (current === generation && !chat.hidden) question.focus();
    }
  };
  show(tab);
}

entry.hidden = !!document.getElementById("access");
route();
