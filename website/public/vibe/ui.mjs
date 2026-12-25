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

// Hides the controls marked data-extra. Nothing is removed, so the full UI stays one stored choice away.
export function minimalUi(root = document.documentElement) {
  let full = false;
  try { full = localStorage.getItem("vibe.full_ui") === "1"; } catch { /* Storage disabled */ }
  if (full && root.dataset) delete root.dataset.vibeMinimal;
  return root.dataset?.vibeMinimal !== undefined;
}

function navigation(header, copy) {
  const actions = header.querySelector(".app-actions");
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "icon-btn";
  trigger.setAttribute("aria-controls", "vibe-nav");
  trigger.setAttribute("aria-label", copy("ui.menu"));
  trigger.textContent = "☰";
  header.append(trigger);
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
  const appearance = document.createElement("h2");
  appearance.textContent = copy("ui.appearance");
  const theme = document.createElement("div");
  theme.dataset.blastoThemeControl = "";
  sheet.append(close, heading, appearance, theme);
  document.body.append(sheet);
  // Move the live controls, including late Help and Trust entries. Keep their listeners and IDs.
  const mobile = matchMedia("(max-width: 959px)");
  function place() {
    ui.closeNavSheet();
    trigger.hidden = !mobile.matches;
    if (mobile.matches) appearance.before(actions);
    else trigger.before(actions);
  }
  actions.addEventListener("click", event => {
    if (event.target.closest("button,a")) ui.closeNavSheet();
  }, true);
  ui.initNavSheet(sheet);
  mobile.addEventListener("change", place);
  place();
}

export function action(button, task, options = {}) {
  const primary = button.matches(".primary, form > button:not([type=button])");
  button.classList.add("btn", primary ? "btn-primary" : "btn-secondary");
  return ui.runAction(button, task, options);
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
  ui.setStrings(Object.fromEntries(keys.map(key => [key, copy("ui." + key)])));
  const minimal = minimalUi();
  const header = document.querySelector("header.app-bar");
  // Coding and Settings bring their own menu in the focused UI.
  if (header && !(minimal && header.hasAttribute("data-own-menu"))) navigation(header, copy);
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
