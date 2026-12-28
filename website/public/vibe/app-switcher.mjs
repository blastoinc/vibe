import { loadedLanguages, t, showSuspension } from "./i18n.mjs";
import { browserLanguage } from "./languages.mjs";
import { forgetReads, sharedRead } from "./shared-fetch.mjs";

// The shared Blasto UI owns the app list, its order, the 9-dot menu and the list in the mobile menu.
const shared = () => globalThis.BlastoUI;

export function matches(apps, query) {
  const term = query.trim().toLowerCase();
  return apps.filter(app => [app.name, app.description].filter(Boolean).join(" ").toLowerCase().includes(term));
}

export function move(index, key, length) {
  if (!length) return -1;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  return (index + (key === "ArrowUp" ? -1 : 1) + length) % length;
}

// Default apps for signed-out pages and failed, missing or empty answers. The hostname picks Cloud, production or
// development. On other hosts Vibe itself stays on this server.
export function defaultApps(hostname = location.hostname, origin = location.origin) {
  const hosted = /(^|\.)blasto\.dev$/.test(hostname);
  return shared().getDefaultApps({ hostname }).map(app => app.id === "vibe" && !hosted ? { ...app, web_url: origin } : app);
}

export { defaultCoreHome } from "./core-home.mjs";

// The apps from the server, with missing names and addresses filled in, or every app when there are none.
export function resolveApps(entitled, hostname, origin) {
  const workspace = shared().workspaceApps(entitled, { hostname });
  if (workspace) return workspace;
  const defaults = defaultApps(hostname, origin);
  const known = new Map(defaults.map(app => [app.id, app]));
  const apps = (Array.isArray(entitled) ? entitled : []).filter(app => known.has(app?.id));
  if (!apps.length) return defaults;
  return shared().sortSwitcherApps(apps.map(app => {
    const fallback = known.get(app.id);
    return { ...fallback, ...app, name: app.name || fallback.name, web_url: app.web_url || fallback.web_url };
  }));
}

export function describe(app, lang) {
  const text = locale => t("switcher_desc_" + app.id.replaceAll("-", "_"), locale);
  return { ...app, description: text(lang), descriptions: Object.fromEntries(loadedLanguages().map(name => [name, text(name)])) };
}

function element(tag, attributes = {}, text = "") {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.textContent = text;
  return node;
}

export function iconSrc(id) {
  const path = globalThis.location?.pathname || "";
  const protocol = globalThis.location?.protocol || "";
  let modulePath = "";
  try { modulePath = new URL(import.meta.url).pathname; } catch { /* Tests may omit URL. */ }
  // Recovery and a static server rooted at the vibe folder load /app-switcher.mjs.
  if (protocol === "file:" || modulePath === "/app-switcher.mjs") {
    return "./repo-icons/" + id + ".svg";
  }
  // Hosted Vibe serves the workspace at / and nested pages under /vibe/.
  if (path === "/" || path === "/vibe" || path.startsWith("/vibe/")) {
    return "/vibe/repo-icons/" + id + ".svg";
  }
  return "./repo-icons/" + id + ".svg";
}

// Cmd+K or Ctrl+K searches the same apps. current() returns the apps on show.
function quickJump(lang, current, closeMenus) {
  const dialog = element("dialog", { id: "app-jump", role: "dialog", "aria-modal": true, "aria-label": t("switcher_shortcut_hint", lang) });
  const field = element("input", { role: "combobox", "aria-controls": "app-results", "aria-expanded": true,
    "aria-autocomplete": "list", "aria-label": t("switcher_aria_label", lang), placeholder: t("switcher_search_placeholder", lang) });
  const list = element("div", { role: "listbox", id: "app-results", "aria-label": t("switcher_menu_label", lang) });
  const search = element("div", { class: "app-search" });
  const dismiss = element("button", { type: "button", "aria-label": t("switcher_close", lang) }, "Esc");
  search.append(element("i", { "aria-hidden": true }), field, dismiss);
  dialog.append(search, list);
  document.body.append(dialog);

  let results = [], selected = -1;
  function activate(app, event) {
    dialog.close();
    if (app.id === "vibe") return;
    if (event.metaKey || event.ctrlKey || event.button === 1) window.open(app.web_url, "_blank", "noopener,noreferrer");
    else location.assign(app.web_url);
  }
  function row(app) {
    const node = element("button", { class: "blasto-app-item", type: "button", tabindex: -1, role: "option", id: "jump-" + app.id });
    const copy = element("span", { class: "blasto-app-item-copy" });
    copy.append(element("span", { class: "blasto-app-item-name" }, app.name),
      element("span", { class: "blasto-app-item-desc" }, app.description));
    node.append(element("img", { class: "blasto-app-item-icon", src: iconSrc(app.icon_key), alt: "" }), copy);
    if (app.id === "vibe") {
      node.setAttribute("aria-current", "page");
      node.append(element("span", { class: "blasto-app-item-check", role: "img", "aria-label": t("switcher_current_badge", lang) }, "✓"));
    }
    node.onclick = event => activate(app, event);
    node.onauxclick = event => { if (event.button === 1) activate(app, event); };
    return node;
  }
  function select(index) {
    selected = index;
    field.removeAttribute("aria-activedescendant");
    if (!results.length) return;
    Array.from(list.children).forEach((item, i) => item.setAttribute("aria-selected", i === index));
    field.setAttribute("aria-activedescendant", list.children[index].id);
    list.children[index].scrollIntoView({ block: "nearest" });
  }
  field.oninput = () => {
    results = matches(current(), field.value);
    list.replaceChildren(...results.map(row));
    if (!results.length) list.append(element("div", { role: "status" }, t("switcher_no_results", lang)));
    select(0);
  };
  dismiss.onclick = () => dialog.close();
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
  document.addEventListener("keydown", event => {
    const { key } = event;
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "k") {
      // One app needs no switcher, so it has no shortcut either.
      if (current().length < 2 || (!dialog.open && document.querySelector("dialog[open]"))) return;
      closeMenus();
      if (!dialog.open) dialog.showModal();
      field.value = "";
      field.oninput();
      field.focus();
    } else if (!dialog.open) return;
    else if (key === "Escape") dialog.close();
    else if (key === "Tab") (document.activeElement === field ? dismiss : field).focus();
    else if (key === "ArrowDown" || key === "ArrowUp") select(move(selected, key, results.length));
    else if (key === "Enter" && event.target === field) {
      if (results.length) activate(results[selected], event);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  return dialog;
}

export function mount(root) {
  const lang = browserLanguage();
  let switcher, generation = 0, last = 0, revision, signedOut = false;
  function show(apps) {
    const options = { apps: resolveApps(apps).map(app => describe(app, lang)), currentApp: "vibe", lang, iconUrl: app => iconSrc(app.icon_key) };
    if (switcher) switcher.update(options);
    else switcher = shared().initAppSwitcher({ trigger: root.querySelector("[data-blasto-app-switcher]"), ...options });
  }
  // Forgets the last answer and drops any that is still on its way.
  function reset(apps) {
    forgetReads();
    generation++;
    revision = undefined;
    last = 0;
    show(apps);
  }
  // A suspended workspace offers no other apps. A single app hides the switcher.
  const suspend = () => { signedOut = true; reset([{ id: "vibe" }]); };
  const logout = () => { signedOut = true; reset(); };
  async function refresh() {
    if (signedOut) return;
    const request = ++generation;
    last = Date.now();
    let response;
    try { response = await sharedRead("/api/app-switcher"); }
    catch { /* A failed or unreadable answer shows every app. */ }
    if (request !== generation) return;
    const data = response?.data;
    if (response?.status === 402) {
      suspend();
      const notice = document.getElementById("error") || document.getElementById("notice") || element("p");
      if (showSuspension(notice, data, lang)) {
        notice.hidden = false;
        if (!notice.isConnected) root.parentElement.after(notice);
      }
      return;
    }
    const answer = response?.ok ? data?.switcher : undefined;
    if (answer && revision === answer.revision) return;
    revision = answer?.revision;
    show(answer?.entitled_apps);
  }
  function resume() {
    if (!document.hidden && Date.now() - last >= 60000) refresh();
  }
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("vibe-auth", () => { signedOut = false; reset(); refresh(); });
  window.addEventListener("vibe-suspended", suspend);
  const sessions = typeof BroadcastChannel === "function" ? new BroadcastChannel("vibe-session") : null;
  if (sessions) sessions.onmessage = logout;
  window.addEventListener("vibe-logout", () => { logout(); sessions?.postMessage("logout"); });
  window.addEventListener("pageshow", event => {
    if (event.persisted) { reset(); refresh(); }
  });
  window.addEventListener("entitlements-changed", () => { forgetReads(); refresh(); });
  reset();
  quickJump(lang, () => switcher.apps, () => { switcher.close(); shared().closeNavSheet(); });
  refresh();
}

export async function mountSignOut() {
  const account = document.querySelector(".blasto-topbar-account");
  // The setup page has its own button.
  if (!account || document.getElementById("logout")) return;
  const lang = browserLanguage();
  const button = element("button", { id: "logout", type: "button", hidden: "" }, t("auth.sign_out", lang));
  account.append(button);
  const hide = () => { button.hidden = true; };
  // Asks anew for each sign-in. Other modules on the page share this answer.
  async function signedIn() {
    forgetReads();
    try {
      const { ok, data } = await sharedRead("/api/auth/me");
      button.hidden = !ok || !data?.user;
      if (!button.hidden) window.dispatchEvent?.(new Event("vibe-signed-in"));
    } catch {
      hide();
    }
  }
  button.onclick = async () => {
    button.disabled = true;
    try {
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith("vibe.help.")) sessionStorage.removeItem(key);
      }
    } catch { /* Storage may be disabled. */ }
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error();
      window.dispatchEvent?.(new Event("vibe-logout"));
      location.assign(data.logout_url || "/");
    } catch {
      button.disabled = false;
      window.BlastoUI?.toast(t("ui.failed", lang), { kind: "error" });
    }
  };
  window.addEventListener("vibe-auth", signedIn);
  window.addEventListener("vibe-logout", hide);
  window.addEventListener("vibe-suspended", hide);
  await signedIn();
}

if (typeof document !== "undefined") {
  const root = document.getElementById("app-switcher");
  if (root && shared()) mount(root);
  mountSignOut();
}
