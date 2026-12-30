import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createVibe } from "./server.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { authFailureMessage, clearAuthAlert, showAuthAlert } from "../website/public/vibe/auth-alert.mjs";

const web = new URL("../website/public/vibe/", import.meta.url);
const html = readFileSync(new URL("setup.html", web), "utf8");
const css = readFileSync(new URL("setup.css", web), "utf8");
const setup = readFileSync(new URL("setup.js", web), "utf8");
const copy = (key, lang = "en") => t(key, lang);

assert.match(html, /<section id="auth"[\s\S]*id="authAlert"[^>]*class="auth-alert"[^>]*role="alert"[^>]*aria-live="assertive"/);
assert.match(html, /class="auth-alert-icon"/);
assert.match(html, /data-auth-alert-text/);
assert.match(css, /\.auth-alert \{[^}]*background:#b42318[^}]*color:#fff[^}]*font-size:1\.2rem[^}]*font-weight:700/);
assert.match(css, /\.auth-alert-icon \{[^}]*font-weight:900/);
assert.match(setup, /showAuthAlert/);
assert.match(setup, /authFailureMessage/);
assert.match(setup, /if \(!el\("auth"\)\.hidden\) showAuthFailure/);
assert.match(html, /id="retry"[^>]*data-copy="ui.retry"/);
assert.match(setup, /el\("retry"\)\.hidden = false/);
assert.doesNotMatch(setup, /load\(\)\.catch\([\s\S]*show\("login"\)/);
assert.doesNotMatch(setup, /throw Error\(result\.error\)/);

function banner() {
  const text = { textContent: "" };
  const attrs = { role: "alert", "aria-live": "assertive" };
  return {
    hidden: true,
    querySelector: selector => selector === "[data-auth-alert-text]" ? text : null,
    setAttribute(name, value) { attrs[name] = value; },
    getAttribute(name) { return attrs[name]; },
    scrollIntoView() { this.scrolled = true; },
    focus() { this.focused = true; },
    text,
  };
}

function renderFailure(input, lang = "en") {
  const node = banner();
  const message = authFailureMessage(input, key => copy(key, lang));
  showAuthAlert(node, message);
  assert.equal(node.hidden, false);
  assert.equal(node.getAttribute("role"), "alert");
  assert.equal(node.getAttribute("aria-live"), "assertive");
  assert.equal(node.scrolled, true);
  assert.equal(node.focused, true);
  assert.equal(node.text.textContent, message);
  assert.ok(message.trim());
  assert.doesNotMatch(message, /Invalid login|stack|secret|token|SQL|ECONN/i);
  return message;
}

assert.equal(renderFailure({ status: 401, error: "Invalid login", action: "login", path: "auth/login" }),
  copy("signup.invalid"));
assert.equal(renderFailure({ status: 401, error: "Invalid login", action: "login" }, "es"),
  copy("signup.invalid", "es"));
assert.equal(renderFailure({ status: 403, code: "TURNSTILE_FAILED", error: "TURNSTILE_FAILED", path: "auth/login" }),
  copy("signup.TURNSTILE_FAILED"));
assert.equal(renderFailure({ status: 400, code: "TURNSTILE_REQUIRED", path: "auth/login" }),
  copy("signup.TURNSTILE_REQUIRED"));
assert.equal(renderFailure({ status: 403, code: "MFA_FAILED", error: "invalid_totp", action: "login" }),
  copy("signup.mfa"));
assert.equal(renderFailure({ status: 401, code: "OAUTH_FAILED", error: "sso_failed", action: "login" }),
  copy("signup.sso"));
assert.equal(renderFailure({ status: 403, code: "ACCESS_DENIED", path: "auth/sso/callback" }),
  copy("sso.ACCESS_DENIED"));
assert.equal(renderFailure({ status: 400, code: "SIGN_IN_FAILED", path: "auth/sso/callback" }),
  copy("sso.SIGN_IN_FAILED"));
assert.equal(renderFailure({ network: true, path: "auth/login" }), copy("signup.network"));
assert.equal(renderFailure({ status: 500, error: "Server error", path: "auth/login" }), copy("signup.server"));
assert.equal(renderFailure({ status: 429, error: "Try again in 15 minutes", path: "auth/login" }),
  copy("signup.RATE_LIMITED"));
assert.equal(renderFailure({ status: 400, error: "SQLSTATE secret token stack", path: "auth/login" }),
  copy("signup.failed"));
assert.equal(authFailureMessage({ status: 400, error: "SETUP_CODE_INVALID", path: "auth/signup" }, copy),
  copy("signup.SETUP_CODE_INVALID"));
assert.equal(authFailureMessage({ status: 503, error: "SETUP_CODE_NOT_CONFIGURED", path: "auth/signup" }, copy),
  copy("signup.SETUP_CODE_NOT_CONFIGURED"));

const cleared = banner();
showAuthAlert(cleared, copy("signup.invalid"));
clearAuthAlert(cleared);
assert.equal(cleared.hidden, true);
assert.equal(cleared.text.textContent, "");

const dir = mkdtempSync(tmpdir() + "/vibe-login-errors-");
const file = dir + "/accounts.json";
const app = createVibe({
  env: { VIBE_OWNER_KEY: "bootstrap", VIBE_URL: "http://localhost:8787" },
  file,
});
async function call(path, data, status = 200) {
  const req = Readable.from(data ? [JSON.stringify(data)] : []);
  req.method = data ? "POST" : "GET";
  req.url = path.startsWith("/api/") || path === "/" || path.startsWith("/vibe/") || path.startsWith("/settings")
    ? path : "/api/" + path;
  req.headers = { host: "localhost", "content-type": "application/json" };
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    end(body) { this.raw = body; try { this.body = body ? JSON.parse(body) : undefined; } catch { this.body = body; } },
  };
  await app.server.listeners("request")[0](req, res);
  assert.equal(res.statusCode, status, path + " " + JSON.stringify(res.body ?? res.raw));
  return res;
}

try {
  const page = await call("/");
  assert.match(String(page.raw), /id="authAlert"/);
  assert.match(String(page.raw), /role="alert"/);
  assert.match(String(page.raw), /aria-live="assertive"/);
  const servedCss = await call("/settings.css");
  assert.match(String(servedCss.raw), /background:#b42318/);
  const module = await call("/vibe/auth-alert.mjs");
  assert.match(String(module.raw), /showAuthAlert/);
  await call("auth/signup", { email: "owner@example.org", password: "correct horse battery",
    token: "bootstrap" });
  const failed = await call("auth/login", { email: "owner@example.org", password: "wrong password!!" }, 401);
  assert.equal(failed.body.error, "Invalid login");
  const shown = renderFailure({
    status: 401, error: failed.body.error, action: "login", path: "auth/login",
  });
  assert.equal(shown, copy("signup.invalid"));
} finally {
  try { unlinkSync(file); } catch {}
  rmdirSync(dir);
}

console.log("Login error banner checks passed.");
