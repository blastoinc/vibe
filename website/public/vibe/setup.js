import { action as runAction, trackForm } from "/vibe/ui.mjs";
import { setupComplete, shouldOpenWorkspace } from "/vibe/onboarding.mjs";
import { mountTrust } from "/vibe/trust.mjs";
import { localizePage, translatedValue } from "/vibe/i18n.mjs";
import { helpSession } from "/vibe/help.mjs";
import { authFailureMessage, clearAuthAlert, showAuthAlert } from "/vibe/auth-alert.mjs";
const { copy, lang } = localizePage();
const el = id => document.getElementById(id);
const notice = message => el("notice").textContent = message;
const authAlert = () => el("authAlert");
function showAuthFailure(message) {
  notice("");
  showAuthAlert(authAlert(), message);
}
async function api(path, data, method = data ? "POST" : "GET") {
  let response;
  try {
    response = await fetch("/api/" + path, { method, headers: { "Content-Type": "application/json", "Accept-Language": lang },
      body: JSON.stringify(data) });
  } catch {
    throw Error(authFailureMessage({ network: true, path, action }, copy));
  }
  let result = {};
  try { result = await response.json(); } catch { result = {}; }
  if (!response.ok) {
    if (response.status === 402 && result.code === "LICENSE_SUSPENDED") window.dispatchEvent?.(new Event("vibe-suspended"));
    throw Error(authFailureMessage({
      status: response.status, code: result.code, error: result.error, message: result.message, path, action,
    }, copy));
  }
  return result;
}
let turnstileKey = "";
const turnstileWidgets = new Map();
function turnstileAction(next) {
  return ["login", "signup", "forgot-password", "reset-password"].includes(next) ? next : "login";
}
function resetTurnstile(form) {
  const id = turnstileWidgets.get(form.id);
  if (id && window.turnstile) turnstile.reset(id);
}
function renderTurnstile(form, actionName) {
  const box = form.querySelector(".cf-turnstile");
  if (!box || !window.turnstile || !turnstileKey) return;
  try {
    const previousAction = box.dataset.action;
    box.dataset.sitekey = turnstileKey;
    box.dataset.action = actionName;
    const previous = turnstileWidgets.get(form.id);
    if (previous) window.turnstile.remove(previous);
    else if (box.querySelector("iframe") && previousAction === actionName) return;
    else box.replaceChildren();
    turnstileWidgets.set(form.id, window.turnstile.render(box, { sitekey: turnstileKey, action: actionName }));
  } catch {
    turnstileKey = "";
    turnstileWidgets.delete(form.id);
  }
}
async function mountTurnstile(siteKey) {
  if (!siteKey || turnstileKey || sso) return;
  turnstileKey = siteKey;
  try {
    for (const [form, actionName] of [[el("access"), turnstileAction(action)], [el("waitlist"), "waitlist"]]) {
      if (form.querySelector(".cf-turnstile")) continue;
      const box = document.createElement("div");
      box.className = "cf-turnstile";
      box.dataset.sitekey = siteKey;
      box.dataset.action = actionName;
      form.insertBefore(box, form.querySelector("button"));
    }
    if (!window.turnstile) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.onload = resolve;
        script.onerror = reject;
        document.head.append(script);
      });
    }
    if (!window.turnstile) throw Error("Turnstile unavailable");
    renderTurnstile(el("access"), turnstileAction(action));
    renderTurnstile(el("waitlist"), "waitlist");
    if (!turnstileKey) throw Error("Turnstile render failed");
  } catch {
    turnstileKey = "";
  }
}
function on(id, fn, event = "click") {
  el(id).addEventListener(event, async e => {
    e.preventDefault();
    notice("");
    clearAuthAlert(authAlert());
    if (["login", "signup", "forgot"].includes(id)) return fn();
    const button = event === "submit" ? e.submitter || el(id).querySelector("button") : el(id);
    return runAction(button, fn, {
      // Authentication uses the existing assertive alert and its own recovery flow.
      errorBox: el("auth").hidden ? undefined : document.createElement("div"),
      onError(error) {
        if (!el("auth").hidden) showAuthFailure(error.message);
        else notice(error.message);
        resetTurnstile(el(id));
      },
    });
  });
}
const links = new URLSearchParams(location.hash.slice(1));
const query = new URLSearchParams(location.search);
const ssoError = query.get("sso_error");
// The page a signed-out visitor asked for. Never follow it directly: only return_path, the server's checked answer.
const next = query.has("next") ? "?next=" + encodeURIComponent(query.get("next")) : "";
if (!location.hash.startsWith("#help/")) history.replaceState(null, "", location.pathname + location.search);
const fields = el("access").elements;
const actions = { login: copy("signup.login"), signup: copy("signup.signup"), "forgot-password": copy("signup.forgotRequest"),
  "reset-password": copy("signup.reset"), "verify-email/confirm": copy("setup.confirm") };
let action, signedInUser;
let sso = false;
let passwordResetUrl = "";
function show(next) {
  el("loading").hidden = true;
  el("retry").hidden = true;
  action = next;
  el("workspace").hidden = el("openWorkspace").hidden = el("logout").hidden = true;
  el("auth").hidden = false;
  el("pageTitle").textContent = "";
  el("heading").textContent = el("submit").textContent = actions[next];
  el("access").reset();
  for (const [field, visible] of [
    [fields.email, ["login", "signup", "forgot-password"].includes(next)],
    [fields.password, ["login", "signup", "reset-password"].includes(next)],
    [fields.invite_code, next === "signup"],
    [fields.token, next === "signup"],
  ]) field.disabled = field.parentElement.hidden = !visible;
  el("requestInvite").hidden = next !== "signup";
  clearAuthAlert(authAlert());
  renderTurnstile(el("access"), turnstileAction(next));
  fields.password.autocomplete = next === "login" ? "current-password" : "new-password";
  if (next === "signup") fields.token.value = links.get("invite") || "";
  for (const id of ["signup", "login"]) el(id).hidden = next === id;
  el("sso").hidden = !sso;
  el("ssoOther").hidden = !(sso && ssoError === "ACCESS_DENIED");
  el("access").hidden = el("choices").hidden = sso;
  el("forgotRow").hidden = !(sso || next === "login");
}
on("login", () => show("login"));
on("signup", () => show("signup"));
on("forgot", () => {
  if (sso) {
    if (passwordResetUrl) location.assign(passwordResetUrl);
    else showAuthFailure(copy("sso.MANAGED_BY_CORE"));
    return;
  }
  show("forgot-password");
});
on("waitlist", async () => {
  const form = el("waitlist");
  form.inert = true;
  try {
    await api("v1/waitlist", { ...Object.fromEntries(new FormData(form)), language: lang });
    form.reset();
    resetTurnstile(form);
    notice(copy("signup.sent"));
  } finally { form.inert = false; }
}, "submit");
on("access", async () => {
  const data = Object.fromEntries(new FormData(el("access")));
  if (action === "reset-password") data.token = links.get("password_reset");
  if (action === "verify-email/confirm") data.token = links.get("email_verification");
  await api("auth/" + action, data);
  if (action === "forgot-password") {
    show("login");
    notice(copy("signup.resetSent"));
  } else {
    await load();
    if (action === "reset-password") notice(copy("signup.resetDone"));
    if (action === "verify-email/confirm") notice(copy("setup.emailVerified"));
  }
}, "submit");

function showDatabase({ provider, recommended, choices }) {
  el("databaseCurrent").textContent = copy("database.current", { name: copy("database." + provider) });
  el("databaseChoices").replaceChildren(...choices.map(choice => {
    const item = document.createElement("li");
    item.append(copy("database." + choice.provider));
    if (choice.provider === recommended) {
      const badge = document.createElement("b");
      badge.className = "complete";
      badge.textContent = copy("database.recommended");
      item.append(badge);
    }
    for (const text of [copy("database." + choice.provider + ".detail"),
      copy("database.settings", { settings: choice.settings.join(", ") })]) {
      const line = document.createElement("small");
      line.textContent = text;
      item.append(line);
    }
    return item;
  }));
}
async function refresh(dismissed) {
  const walk = await (dismissed === undefined ? api("setup/walkthrough") :
    api("setup/walkthrough/progress", { dismissed }));
  if (shouldOpenWorkspace(signedInUser, walk, location) && !BlastoUI.hasUnsavedChanges()) {
    location.replace("/vibe/");
    return true;
  }
  el("guide").hidden = walk.dismissed;
  el("open").hidden = !walk.dismissed;
  const ready = setupComplete(walk);
  const required = walk.steps.filter(step => step.status !== "optional");
  const done = required.filter(step => step.status === "complete").length;
  BlastoUI.statusStrip.update(el("progress"), {
    kind: ready ? "success" : "info", label: copy(ready ? "setup.ready" : "setup.pending"),
    summary: copy("setup.progress", { done, total: required.length }),
    progress: required.length ? { value: done, max: required.length } : null,
  });
  el("steps").replaceChildren(...walk.steps.map(step => {
    const item = document.createElement("li");
    const badge = document.createElement("b");
    const kind = { complete: "success", optional: "neutral" }[step.status] || "warning";
    badge.className = "pill pill-" + kind;
    badge.textContent = translatedValue("setup." + step.status, lang, step.status);
    item.append(translatedValue("setup.step." + step.id, lang, step.label), badge);
    if (step.status !== "complete") {
      const hint = document.createElement("small");
      hint.textContent = step.id === "storage" ? copy("database.hint") : translatedValue("setup.hint." + step.id, lang, "");
      item.append(hint);
    }
    return item;
  }));
  el("ruleExample")?.remove();
  if (walk.rule_example) {
    const example = document.createElement("details");
    example.id = "ruleExample";
    const title = document.createElement("summary");
    title.textContent = copy("help.example");
    const code = document.createElement("pre");
    code.textContent = JSON.stringify(walk.rule_example.spec, null, 2) + "\n\n" + walk.rule_example.test;
    example.append(title, copy("help.rule"), code);
    el("steps").after(example);
  }
  el("database").hidden = el("admin").hidden || !walk.database;
  if (!el("database").hidden) showDatabase(walk.database);
}
async function deliveryStatus() {
  if (!el("admin").hidden) {
    const status = await api("email/status");
    el("delivery").textContent = status.configured ?
      status.mode + " · " + copy(status.tested ? "setup.accepted" : "setup.testPending") : copy("setup.outbox");
  }
}
async function load() {
  el("retry").hidden = true;
  const { user, ownerNeeded, help_scope, turnstile_site_key, sso_enabled, sso_logout_url, password_reset_url,
    return_path } = await api("auth/me" + next);
  sso = sso_enabled === true;
  passwordResetUrl = typeof password_reset_url === "string" ? password_reset_url : "";
  signedInUser = user;
  helpSession(help_scope);
  window.dispatchEvent?.(new Event("vibe-auth"));
  if (!user) {
    try { await mountTurnstile(turnstile_site_key); } catch { turnstileKey = ""; }
    if (return_path) el("ssoLogin").href = "/api/auth/sso/login?next=" + encodeURIComponent(return_path);
    show(ownerNeeded ? "signup" : "login");
    if (sso && ssoError) {
      if (sso_logout_url) el("ssoOtherLink").href = sso_logout_url;
      try { showAuthFailure(copy("sso." + ssoError)); }
      catch { showAuthFailure(copy("signup.sso")); }
    }
    return;
  }
  if (return_path && !ssoError) return location.replace(return_path);
  el("auth").hidden = true;
  el("identity").textContent = [user.email, translatedValue("setup.role." + user.role, lang, user.role),
    copy(user.verified ? "setup.verified" : "setup.unverified")].join(" · ");
  el("verify").hidden = user.verified;
  el("admin").hidden = !["owner", "admin"].includes(user.role);
  el("invite").hidden = sso;
  // A failed optional check must leave both Settings and Open Workspace accessible.
  try {
    if (await refresh()) return;
  } catch (error) { notice(error.message); }
  el("loading").hidden = true;
  el("pageTitle").textContent = copy("setup.title");
  el("workspace").hidden = el("openWorkspace").hidden = el("logout").hidden = false;
  window.dispatchEvent?.(new Event("vibe-signed-in"));
  if (user.verified) mountTrust();
  deliveryStatus().catch(error => notice(error.message));
  const prefs = await api("notifications/email/preferences");
  for (const box of el("preferences").querySelectorAll("input")) box.checked = prefs[box.name];
  el("preferences").hidden = false;
}
on("retry", async () => {
  el("retry").hidden = true;
  el("loading").hidden = false;
  notice("");
  try { await load(); }
  catch (error) {
    el("loading").hidden = true;
    el("retry").hidden = false;
    throw error;
  }
});
on("dismiss", () => refresh(true));
on("open", () => refresh(false));
on("refresh", async () => { if (!await refresh()) await deliveryStatus(); });
on("logout", async () => {
  const { logout_url } = await api("auth/logout", {});
  window.dispatchEvent?.(new Event("vibe-logout"));
  helpSession(false);
  if (logout_url) location.assign(logout_url);
  else location.reload();
});
on("test", async () => {
  const status = await api("email/test", {});
  BlastoUI.toast(copy(status.tested ? "setup.testSent" : "setup.localTest"), { kind: "success" });
  if (!await refresh()) await deliveryStatus();
});
on("verify", async () => { await api("auth/verify-email/request", {}); BlastoUI.toast(copy("setup.checkEmail"), { kind: "success" }); });
on("invite", async () => {
  await api("invites", Object.fromEntries(new FormData(el("invite"))));
  el("invite").reset();
  BlastoUI.toast(copy("setup.invited"), { kind: "success" });
}, "submit");
const savePreferences = trackForm(el("preferences"));
on("preferences", () => savePreferences(async () => {
  const data = {};
  for (const box of el("preferences").querySelectorAll("input")) data[box.name] = box.checked;
  await api("notifications/email/preferences", data, "PUT");
  BlastoUI.toast(copy("setup.saved"), { kind: "success" });
}), "submit");
if (links.has("password_reset") || links.has("email_verification") || links.has("invite")) {
  api("auth/me").then(me => { sso = me.sso_enabled === true; return mountTurnstile(me.turnstile_site_key); }).catch(() => {});
}
if (links.has("password_reset")) show("reset-password");
else if (links.has("email_verification")) show("verify-email/confirm");
else if (links.has("invite")) show("signup");
else load().catch(error => {
  if (!el("workspace").hidden) return notice(error.message);
  // Keep the sign-in card hidden until /api/auth/me confirms there is no session.
  el("loading").hidden = true;
  notice(error.message);
  el("retry").hidden = false;
});
