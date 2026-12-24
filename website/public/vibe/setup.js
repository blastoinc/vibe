import { mountTrust } from "/vibe/trust.mjs";
import { localizePage } from "/vibe/i18n.mjs";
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
    try { await fn(); } catch (error) {
      if (!el("auth").hidden) showAuthFailure(error.message);
      else notice(error.message);
      resetTurnstile(e.target.closest("form") || el("access"));
    }
  });
}
const links = new URLSearchParams(location.hash.slice(1));
const ssoError = new URLSearchParams(location.search).get("sso_error");
if (!location.hash.startsWith("#help/")) history.replaceState(null, "", "/" + location.search);
const fields = el("access").elements;
const actions = { login: copy("signup.login"), signup: copy("signup.signup"), "forgot-password": copy("signup.forgotRequest"),
  "reset-password": copy("signup.reset"), "verify-email/confirm": "Verify email" };
let action;
let sso = false;
let passwordResetUrl = "";
function show(next) {
  action = next;
  el("workspace").hidden = el("logout").hidden = true;
  el("auth").hidden = false;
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
  } catch (error) {
    showAuthFailure(error.message);
    resetTurnstile(form);
  }
  finally { form.inert = false; }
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
    if (action === "verify-email/confirm") notice("Email verified.");
  }
}, "submit");

const hints = {
  owner: "Sign in with your workspace account.",
  storage: copy("database.hint"),
  email: "The owner can configure sending and run the test below.",
  worker: "Have your worker post a heartbeat every minute.",
  services: "Connect both services using their heartbeat tokens.",
  mobile: "Sign in from a compatible mobile client.",
};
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
  el("guide").hidden = walk.dismissed;
  el("open").hidden = !walk.dismissed;
  el("steps").replaceChildren(...walk.steps.map(step => {
    const item = document.createElement("li");
    const badge = document.createElement("b");
    badge.className = badge.textContent = step.status;
    item.append(step.label, badge);
    if (step.status !== "complete") {
      const hint = document.createElement("small");
      hint.textContent = hints[step.id];
      item.append(hint);
    }
    return item;
  }));
  el("database").hidden = el("admin").hidden || !walk.database;
  if (!el("database").hidden) showDatabase(walk.database);
  if (!el("admin").hidden) {
    const status = await api("email/status");
    el("delivery").textContent = status.configured ?
      status.mode + (status.tested ? " · Test accepted" : " · Test pending") : "Local outbox only";
  }
}
async function load() {
  const { user, ownerNeeded, help_scope, turnstile_site_key, sso_enabled, sso_logout_url, password_reset_url } = await api("auth/me");
  sso = sso_enabled === true;
  passwordResetUrl = typeof password_reset_url === "string" ? password_reset_url : "";
  try { await mountTurnstile(turnstile_site_key); } catch { turnstileKey = ""; }
  helpSession(help_scope);
  window.dispatchEvent?.(new Event("vibe-auth"));
  if (!user) {
    show(ownerNeeded ? "signup" : "login");
    if (sso && ssoError) {
      if (sso_logout_url) el("ssoOtherLink").href = sso_logout_url;
      try { showAuthFailure(copy("sso." + ssoError)); }
      catch { showAuthFailure(copy("signup.sso")); }
    }
    return;
  }
  el("auth").hidden = true;
  if (user.verified) mountTrust();
  el("workspace").hidden = el("logout").hidden = false;
  el("identity").textContent = user.email + " · " + user.role + (user.verified ? " · Verified" : " · Unverified");
  el("verify").hidden = user.verified;
  el("admin").hidden = !["owner", "admin"].includes(user.role);
  el("invite").hidden = sso;
  const prefs = await api("notifications/email/preferences");
  for (const box of el("preferences").querySelectorAll("input")) box.checked = prefs[box.name];
  await refresh();
}
on("dismiss", () => refresh(true));
on("open", () => refresh(false));
on("refresh", () => refresh());
on("logout", async () => {
  window.dispatchEvent?.(new Event("vibe-logout"));
  const { logout_url } = await api("auth/logout", {});
  helpSession(false);
  if (logout_url) location.assign(logout_url);
  else location.reload();
});
on("test", async () => {
  const status = await api("email/test", {});
  notice(status.tested ? "Test accepted. Check your inbox." : "Test saved in local outbox.");
  await refresh();
});
on("verify", async () => { await api("auth/verify-email/request", {}); notice("Check your email or development outbox."); });
on("invite", async () => {
  await api("invites", Object.fromEntries(new FormData(el("invite"))));
  el("invite").reset();
  notice("Invitation created.");
}, "submit");
on("preferences", async () => {
  const data = {};
  for (const box of el("preferences").querySelectorAll("input")) data[box.name] = box.checked;
  await api("notifications/email/preferences", data, "PUT");
  notice("Preferences saved.");
}, "submit");
if (links.has("password_reset") || links.has("email_verification") || links.has("invite")) {
  api("auth/me").then(me => { sso = me.sso_enabled === true; return mountTurnstile(me.turnstile_site_key); }).catch(() => {});
}
if (links.has("password_reset")) show("reset-password");
else if (links.has("email_verification")) show("verify-email/confirm");
else if (links.has("invite")) show("signup");
else load().catch(error => {
  if (!el("workspace").hidden) return notice(error.message);
  show(action || "login");
  showAuthFailure(error.message);
});
