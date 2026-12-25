import { t, showSuspension } from "./i18n.mjs";
import { browserLanguage } from "./languages.mjs";

export const catalog = [
  ["command-center", "Command Center", "command"],
  ["core", "Blasto Core", "core"],
  ["vibe", "Blasto Vibe", "vibe"],
  ["pulse", "Blasto Pulse", "pulse"],
  ["bots", "Blasto Bots", "bots"],
  ["admin", "Blasto Admin", "admin"],
];

export const webCatalog = [
  ["command-center", "Command Center", "command"],
  ["vibe", "Blasto Vibe", "vibe"],
  ["pulse", "Blasto Pulse", "pulse"],
  ["bots", "Blasto Bots", "bots"],
  ["admin", "Blasto Admin", "admin"],
];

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

export function siblingDomain(hostname) {
  const host = String(hostname || "").split(":")[0].toLowerCase();
  if (host === "dev.blasto.dev" || host.endsWith(".dev.blasto.dev")) return "dev.blasto.dev";
  if (host === "blasto.dev" || host.endsWith(".blasto.dev")) return "blasto.dev";
}

export function switcherDomain(hostname) {
  return siblingDomain(hostname) || "blasto.dev";
}

export function fallbackApps(hostname = globalThis.location?.hostname, current = globalThis.location?.origin) {
  const domain = switcherDomain(hostname);
  const local = !siblingDomain(hostname);
  return webCatalog.map(([id, name, host]) => ({
    id, name, icon_key: id,
    web_url: id === "vibe" && local && current ? current : "https://" + host + "." + domain,
  }));
}

export function resolveApps(entitled, hostname = globalThis.location?.hostname, current = globalThis.location?.origin) {
  const payload = Array.isArray(entitled) ? entitled.filter(app => app?.id) : [];
  const byId = new Map(payload.map(app => [app.id, app]));
  const fallback = new Map(fallbackApps(hostname, current).map(app => [app.id, app]));
  const resolved = webCatalog.flatMap(([id, name]) => {
    const app = byId.get(id);
    if (!app) return [];
    const web_url = app.web_url || fallback.get(id)?.web_url;
    return web_url ? [{ ...fallback.get(id), ...app, name: app.name || name, icon_key: app.icon_key || id, web_url }] : [];
  });
  if (resolved.length) return resolved;
  const vibe = fallback.get("vibe");
  if (vibe) return [vibe];
  return [{ id: "vibe", name: "Blasto Vibe", icon_key: "vibe", web_url: current || "" }].filter(app => app.web_url);
}

function element(tag, attributes = {}, text = "") {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.textContent = text;
  return node;
}

function gridIcon() {
  const mark = element("span", { class: "app-grid", "aria-hidden": true });
  for (let i = 0; i < 9; i++) mark.append(element("i"));
  return mark;
}

function description(app, lang) {
  return t("switcher_desc_" + app.id.replaceAll("-", "_"), lang);
}

function label(node, app, lang) {
  const copy = element("span", { class: "app-copy" });
  copy.append(element("strong", {}, app.name), element("small", {}, description(app, lang)));
  node.append(element("img", { src: iconSrc(app.icon_key || app.id), alt: "" }), copy);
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

export function render(root, apps, lang) {
  const brand = root.firstElementChild;
  const list = resolveApps(apps).map(app => ({ ...app, description: description(app, lang) }));
  if (!list.length) return () => {};
  const trigger = element("button", { class: "app-switch", type: "button", "aria-haspopup": "menu",
    "aria-controls": "app-menu", "aria-expanded": false, "aria-label": t("switcher_aria_label", lang) });
  trigger.append(gridIcon());
  const menu = element("div", { id: "app-menu", role: "menu", "aria-label": t("switcher_menu_label", lang), hidden: "" });
  const dialog = element("dialog", { id: "app-jump", role: "dialog", "aria-modal": true, "aria-label": t("switcher_shortcut_hint", lang) });
  const field = element("input", { role: "combobox", "aria-controls": "app-results", "aria-expanded": true,
    "aria-autocomplete": "list", "aria-label": t("switcher_aria_label", lang), placeholder: t("switcher_search_placeholder", lang) });
  const resultsList = element("div", { role: "listbox", id: "app-results", "aria-label": t("switcher_menu_label", lang) });
  const search = element("div", { class: "app-search" });
  const dismiss = element("button", { type: "button", "aria-label": t("switcher_close", lang) }, "Esc");
  search.append(element("i", { "aria-hidden": true }), field, dismiss);
  dialog.append(search, resultsList);
  root.replaceChildren(trigger, menu, dialog);

  function close() {
    if (dialog.open) dialog.close();
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", false);
    trigger.focus();
  }

  function activate(app, event) {
    close();
    if (!app || app.id === "vibe") return;
    if (event.metaKey || event.ctrlKey || event.button === 1) {
      window.open(app.web_url, "_blank", "noopener,noreferrer");
    } else location.assign(app.web_url);
  }

  function row(app, option = false) {
    const current = app.id === "vibe";
    const node = element("button", { class: "app-item", type: "button", tabindex: -1,
      role: option ? "option" : "menuitemradio" });
    if (option) node.id = "jump-" + app.id;
    else node.setAttribute("aria-checked", current);
    label(node, app, lang);
    if (current) {
      node.setAttribute("aria-current", "page");
      node.append(element("b", { "aria-label": t("switcher_current_badge", lang) }, "✓"));
    }
    node.onclick = event => activate(app, event);
    node.onauxclick = event => { if (event.button === 1) activate(app, event); };
    return node;
  }

  const items = list.map(app => row(app));
  const footer = element("div", { class: "app-hint" }, t("switcher_shortcut_hint", lang));
  footer.append(element("kbd", {}, /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl+K"));
  menu.append(element("div", { class: "app-title" }, t("switcher_menu_label", lang)), ...items, footer);
  function openMenu(index) {
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", true);
    items[index].focus();
  }
  trigger.onclick = () => menu.hidden ? openMenu(0) : close();

  let results, selected;
  function select(index) {
    selected = index;
    field.removeAttribute("aria-activedescendant");
    if (!results.length) return;
    Array.from(resultsList.children).forEach((item, i) => item.setAttribute("aria-selected", i === index));
    const active = resultsList.children[index];
    field.setAttribute("aria-activedescendant", active.id);
    active.scrollIntoView({ block: "nearest" });
  }
  field.oninput = () => {
    results = matches(list, field.value);
    resultsList.replaceChildren(...results.map(app => row(app, true)));
    if (!results.length) resultsList.append(element("div", { role: "status" }, t("switcher_no_results", lang)));
    select(0);
  };
  dismiss.onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  dialog.onclick = event => { if (event.target === dialog) close(); };
  function keydown(event) {
    const { key } = event;
    const arrow = key === "ArrowDown" || key === "ArrowUp";
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "k") {
      if (!dialog.open && document.querySelector("dialog[open]")) return;
      close();
      dialog.showModal();
      field.value = "";
      field.oninput();
      field.focus();
    } else if (dialog.open) {
      if (key === "Escape") close();
      else if (key === "Tab") (document.activeElement === field ? dismiss : field).focus();
      else if (arrow) select(move(selected, key, results.length));
      else if (key === "Enter" && event.target === field) {
        if (results.length) activate(results[selected], event);
      } else return;
    } else if (!menu.hidden) {
      if (key === "Escape" || key === "Tab") close();
      else if (arrow || key === "Home" || key === "End") {
        items[move(items.indexOf(document.activeElement), key, items.length)].focus();
      } else if (key === "Enter" || key === " ") activate(list[items.indexOf(document.activeElement)], event);
      else return;
    } else if (event.target === trigger && arrow) openMenu(key === "ArrowUp" ? list.length - 1 : 0);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function outside(event) {
    if (!menu.hidden && !root.contains(event.target)) close();
  }
  document.addEventListener("keydown", keydown, true);
  document.addEventListener("click", outside, true);
  return () => {
    document.removeEventListener("keydown", keydown, true);
    document.removeEventListener("click", outside, true);
    if (dialog.open) dialog.close();
    root.replaceChildren(brand);
  };
}

export function mount(root) {
  const lang = browserLanguage();
  let reset = () => {}, generation = 0, last = 0, revision, signedOut = false;
  function show(apps) {
    reset();
    reset = render(root, resolveApps(apps), lang);
  }
  function clear() {
    generation++;
    reset();
    reset = () => {};
    revision = undefined;
    last = 0;
  }
  async function refresh() {
    if (signedOut) return;
    const request = ++generation;
    last = Date.now();
    try {
      const response = await fetch("/api/app-switcher", { cache: "no-store" });
      const data = await response.json().catch(() => null);
      if (request !== generation) return;
      if (response.status === 402) {
        clear();
        const notice = document.getElementById("error") || document.getElementById("notice") || element("p");
        if (showSuspension(notice, data, lang)) {
          notice.hidden = false;
          if (!notice.isConnected) root.parentElement.after(notice);
        }
        return;
      }
      const entitled = response.ok && Array.isArray(data?.switcher?.entitled_apps) ? data.switcher.entitled_apps : [];
      if (response.ok && revision === data.switcher.revision) return;
      revision = response.ok ? data.switcher.revision : undefined;
      show(entitled);
    } catch {
      if (request === generation) {
        revision = undefined;
        show([]);
      }
    }
  }
  function resume() {
    if (!document.hidden && Date.now() - last >= 60000) refresh();
  }
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("vibe-auth", () => { signedOut = false; clear(); refresh(); });
  function stop() { signedOut = true; clear(); }
  window.addEventListener("vibe-suspended", stop);
  const sessions = typeof BroadcastChannel === "function" ? new BroadcastChannel("vibe-session") : null;
  if (sessions) sessions.onmessage = stop;
  window.addEventListener("vibe-logout", () => { stop(); sessions?.postMessage("logout"); });
  window.addEventListener("pageshow", event => {
    if (event.persisted) { clear(); refresh(); }
  });
  window.addEventListener("entitlements-changed", refresh);
  refresh();
}

export async function mountSignOut() {
  const header = document.querySelector("header.app-bar") || document.querySelector("header.blasto-topbar");
  if (!header) return;
  const lang = browserLanguage();
  let button = document.getElementById("logout");
  if (button) {
    if (button.parentElement !== header) header.append(button);
    return;
  }
  button = element("button", { id: "logout", type: "button", hidden: "" }, t("auth.sign_out", lang));
  // Sign out stays in the far-right top bar slot when secondary actions move to the mobile sheet.
  header.append(button);
  const hide = () => { button.hidden = true; };
  async function signedIn() {
    try {
      const response = await fetch("/api/auth/me", { cache: "no-store" });
      const data = await response.json().catch(() => null);
      button.hidden = !response.ok || !data?.user;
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
  if (root) mount(root);
  mountSignOut();
}
