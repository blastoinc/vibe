import { t, localizePage, showSuspension } from "./i18n.mjs";
import { formatTime } from "./datetime.mjs";

const ui = globalThis.BlastoUI;
const themes = ["system", "light", "dark"];

// Apply immediately. Serialize writes so a slow response cannot undo a later selection.
export function profileTheme(ui, copy, request = fetch) {
  let revision = 0, pending = Promise.resolve(), warning;
  async function profile(value) {
    const response = await request("/api/profile/theme", {
      cache: "no-store", redirect: "error",
      ...(value && { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ theme_preference: value }) }),
    });
    const data = await response.json();
    if (response.status === 402) {
      const notice = document.getElementById("notice") || document.getElementById("error");
      if (notice && showSuspension(notice, data, document.documentElement.lang)) notice.hidden = false;
    }
    if (!response.ok || !themes.includes(data.theme_preference)) throw Error();
    return data.theme_preference;
  }
  function save(value) {
    warning?.dismiss();
    const current = ++revision;
    pending = pending.then(async () => {
      if (current !== revision) return;
      try {
        if (await profile(value) !== value) throw Error();
        if (current === revision) ui.toast(copy("ui.themeSaved"), { kind: "success" });
      } catch {
        if (current === revision) warning = ui.toast(copy("ui.themeLocal"), { kind: "warning",
          action: { label: copy("ui.retry"), onClick: () => save(value) } });
      }
    });
    return pending;
  }
  return {
    async load() {
      const current = ++revision;
      ui.initTheme({ onChange: save });
      try {
        const value = await profile();
        if (current === revision) ui.setPreference(value, { notify: false });
      } catch { /* Keep the shared cookie or device choice when Core is unavailable. */ }
    },
    stop() {
      revision++;
      warning?.dismiss();
      ui.initTheme({ onChange() {} });
    },
  };
}

// The focused UI is the only UI. Hidden leftover controls are gone from the pages.
export function minimalUi(root = document.documentElement) {
  return root.dataset?.vibeMinimal !== undefined;
}

function navigation(header, copy) {
  const moved = [header.querySelector(".app-actions")];
  // The coding page needs its whole bar for the session on a phone.
  if (header.hasAttribute("data-account-in-menu")) moved.push(header.querySelector(".blasto-topbar-account"));
  const places = moved.map(node => {
    const place = document.createComment("");
    node.before(place);
    return place;
  });
  const sheet = document.createElement("div");
  sheet.className = "blasto-nav-sheet";
  sheet.id = "vibe-nav";
  sheet.setAttribute("aria-label", copy("ui.menu"));
  const close = document.createElement("button");
  close.type = "button";
  close.className = "icon-btn";
  close.dataset.blastoNavClose = "";
  close.setAttribute("aria-label", copy("ui.close"));
  close.textContent = "✕";
  const heading = document.createElement("strong");
  heading.textContent = copy("ui.menu");
  // app-switcher.mjs fills this with the same apps as the 9-dot menu.
  const apps = document.createElement("div");
  apps.dataset.blastoAppList = "";
  const appearance = document.createElement("h2");
  appearance.textContent = copy("ui.appearance");
  const theme = document.createElement("div");
  theme.dataset.blastoThemeControl = "";
  sheet.append(close, heading, apps, appearance, theme);
  document.body.append(sheet);
  // Move the live controls, including late Help and Trust entries. Keep their listeners and IDs.
  // The shared top bar shows the menu button below the same width.
  const mobile = matchMedia("(max-width: 767px)");
  function place() {
    ui.closeNavSheet();
    if (mobile.matches) appearance.before(...moved);
    else moved.forEach((node, index) => places[index].after(node));
  }
  // The shared sheet closes itself around links, because iPhone Safari drops a link that hides during its tap.
  for (const node of moved) node.addEventListener("click", event => {
    if (event.target.closest("button")) ui.closeNavSheet();
  }, true);
  ui.initNavSheet(sheet);
  mobile.addEventListener("change", place);
  place();
}

export function action(button, task, options = {}) {
  const primary = button.matches(".primary, form > button:not([type=button])");
  button.classList.add("btn", primary ? "btn-primary" : "btn-secondary");
  const running = ui.runAction(button, task, { stillWorkingMs: 4500, ...options });
  // The shared button waits longer before it shows that it is working.
  const early = setTimeout(() => {
    if (button.getAttribute("aria-busy") !== "true") return;
    button.querySelector(".btn-spinner").hidden = false;
    button.querySelector(".btn-label").textContent = options.pendingLabel || t("ui.working", document.documentElement.lang);
  }, 45);
  return running.finally(() => clearTimeout(early));
}

// Assistant text. The shared renderer escapes everything it does not write itself, so its result is safe as HTML.
export function markdown(text) {
  const box = document.createElement("div");
  // ui.css shows the line breaks of a reply, so a written break must not count twice.
  box.innerHTML = ui.renderMarkdown(text).replaceAll("<br>\n", "<br>");
  return box.firstElementChild;
}

// A new edit made during an in-flight save is still dirty after the response.
export function trackForm(form) {
  form.addEventListener("input", () => ui.setFormDirty(form, "dirty"));
  form.addEventListener("reset", () => ui.setFormDirty(form, "clean"));
  return async function save(task) {
    ui.setFormDirty(form, "saving");
    try {
      const result = await task();
      if (form.dataset.formState !== "dirty") {
        const lang = document.documentElement.lang;
        ui.setFormDirty(form, "saved", t("ui.savedAt", lang, { time: formatTime(new Date(), lang) }));
      }
      return result;
    } catch (error) {
      ui.setFormDirty(form, "error");
      throw error;
    }
  };
}

if (ui) {
  const { copy } = localizePage();
  const keys = ["working", "done", "stillWorking", "failed", "retry", "dismiss", "details", "status", "requestId",
    "more", "close", "dirty", "saving", "savedNow", "savedAt", "saveFailed", "theme", ...themes];
  ui.setStrings({ ...Object.fromEntries(keys.map(key => [key, copy("ui." + key)])),
    switchApp: copy("switcher_aria_label"), yourApps: copy("switcher_menu_label"), currentApp: copy("switcher_current_badge") });
  minimalUi();
  const header = document.querySelector("header.app-bar");
  if (header) navigation(header, copy);
  ui.initTheme();
  const profile = profileTheme(ui, copy);
  window.addEventListener("vibe-signed-in", profile.load);
  window.addEventListener("vibe-logout", profile.stop);
  window.addEventListener("vibe-suspended", profile.stop);
  // A sibling app can change the domain cookie without firing a storage event here.
  window.addEventListener("focus", () => ui.applyTheme());
}

export function starterChoices(form, presets = [], language) {
  form.querySelector("[data-starters]")?.remove();
  if (!presets.length) return;
  const group = document.createElement("fieldset");
  group.dataset.starters = "";
  const title = document.createElement("legend");
  title.textContent = t("idea.starters", language);
  group.append(title);
  for (const preset of presets) {
    const label = document.createElement("label");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "starter_preset";
    radio.value = preset;
    label.append(radio, t("idea.starter." + preset, language));
    group.append(label);
  }
  form.querySelector("button").before(group);
}
