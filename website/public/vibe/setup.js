import { mountTrust } from "/vibe/trust.mjs";
import { localizePage } from "/vibe/i18n.mjs";
import { helpSession } from "/vibe/help.mjs";
const { copy, lang } = localizePage();
const el = id => document.getElementById(id);
const notice = message => el("notice").textContent = message;
async function api(path, data, method = data ? "POST" : "GET") {
  const response = await fetch("/api/" + path, { method, headers: { "Content-Type": "application/json", "Accept-Language": lang },
    body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) {
    if (path === "auth/signup" || path === "v1/waitlist") {
      throw Error(result.message ? copy("signup." + result.error) : copy("signup.failed"));
    }
    throw Error(result.error);
  }
  return result;
}
function on(id, fn, event = "click") {
  el(id).addEventListener(event, async e => {
    e.preventDefault();
    notice("");
    try { await fn(); } catch (error) { notice(error.message); }
  });
}
const links = new URLSearchParams(location.hash.slice(1));
if (!location.hash.startsWith("#help/")) history.replaceState(null, "", "/" + location.search);
const fields = el("access").elements;
const actions = { login: copy("signup.login"), signup: copy("signup.signup"), "forgot-password": "Request password reset",
  "reset-password": "Reset password", "verify-email/confirm": "Verify email" };
let action;
let sso = false;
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
  fields.password.autocomplete = next === "login" ? "current-password" : "new-password";
  if (next === "signup") fields.token.value = links.get("invite") || "";
  for (const id of ["signup", "login"]) el(id).hidden = next === id;
  el("sso").hidden = !sso;
  el("access").hidden = el("choices").hidden = sso;
}
on("login", () => show("login"));
on("signup", () => show("signup"));
on("forgot", () => show("forgot-password"));
on("waitlist", async () => {
  const form = el("waitlist");
  form.inert = true;
  try {
    await api("v1/waitlist", { ...Object.fromEntries(new FormData(form)), language: lang });
    form.reset();
    notice(copy("signup.sent"));
  } catch (error) { notice(error.message); }
  finally { form.inert = false; }
}, "submit");
on("access", async () => {
  const data = Object.fromEntries(new FormData(el("access")));
  if (action === "reset-password") data.token = links.get("password_reset");
  if (action === "verify-email/confirm") data.token = links.get("email_verification");
  await api("auth/" + action, data);
  if (action === "forgot-password") {
    show("login");
    notice("If the account exists, check your email for a reset link.");
  } else {
    await load();
    if (action === "reset-password") notice("Password updated. Sign in again.");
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
  const { user, ownerNeeded, help_scope, sso_enabled } = await api("auth/me");
  sso = sso_enabled === true;
  helpSession(help_scope);
  if (!user) return show(ownerNeeded ? "signup" : "login");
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
if (links.has("password_reset")) show("reset-password");
else if (links.has("email_verification")) show("verify-email/confirm");
else if (links.has("invite")) show("signup");
else load().catch(error => notice(error.message));
