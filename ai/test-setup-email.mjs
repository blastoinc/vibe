import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createVibe } from "./server.mjs";
import { createMailer, renderEmail } from "./email.mjs";
const minute = 60000;
const day = 1440 * minute;

const email = "owner@example.org";
const password = "correct horse battery";
const env = { VIBE_OWNER_KEY: "bootstrap", VIBE_WORKER_TOKEN: "worker-key",
  CORE_API_TOKEN: "core-key", VIBE_BOTS_TOKEN: "bots-key" };
const config = { EMAIL_FROM: "mail@example.org", EMAIL_FROM_NAME: "Blasto Vibe",
  EMAIL_REPLY_TO: "help@example.org", CLOUDFLARE_ACCOUNT_ID: "account", CLOUDFLARE_EMAIL_API_TOKEN: "test" };
let sent;
let accepted = true;
const rest = createMailer(config, async (url, options) => {
  assert.equal(url, "https://api.cloudflare.com/client/v4/accounts/account/email/sending/send");
  assert.equal(options.method, "POST");
  assert.equal(options.headers.Authorization, "Bearer test");
  sent = JSON.parse(options.body);
  return Response.json({ success: accepted });
});
await rest.send(email, "welcome_signup");
assert.deepEqual(sent.from, { address: config.EMAIL_FROM, name: config.EMAIL_FROM_NAME });
assert.equal(sent.reply_to, config.EMAIL_REPLY_TO);
assert.ok(sent.html && sent.text);
const worker = createMailer({ ...config, EMAIL: { send(payload) { sent = payload; } } });
await worker.send(email, "notification", { message: "<danger>" });
assert.deepEqual(sent.from, { email: config.EMAIL_FROM, name: config.EMAIL_FROM_NAME });
assert.equal(sent.replyTo, config.EMAIL_REPLY_TO);
assert.ok(sent.text.includes("<danger>") && sent.html.includes("&lt;danger&gt;"));
for (const type of ["welcome_signup", "email_verification", "password_reset", "security_alert", "invite", "notification"]) {
  const template = renderEmail(type);
  assert.ok(template.html.includes("Blasto Vibe") && template.text.includes("Blasto Vibe"));
}

const dir = mkdtempSync(tmpdir() + "/vibe-");
const file = dir + "/accounts.json";
let time = Date.now();
const options = { env, file, now: () => time };
let app = createVibe(options);
const outbox = app.mail.outbox;
const messages = type => outbox.filter(item => item.type === type);
const token = type => messages(type).at(-1).text.split("#" + type + "=")[1];
let cookie;
async function call(path, data, status = 200, bearer, method = data ? "POST" : "GET") {
  const req = Readable.from(data ? [JSON.stringify(data)] : []);
  req.method = method;
  req.url = "/api/" + path;
  req.headers = { cookie, "content-type": "application/json", authorization: bearer && "Bearer " + bearer };
  const res = {
    statusCode: 200,
    setHeader(key, value) {
      if (key === "Set-Cookie") cookie = value.split(";")[0];
    },
    end(data) { this.body = JSON.parse(data); },
  };
  await app.server.listeners("request")[0](req, res);
  assert.equal(res.statusCode, status, path + JSON.stringify(res.body));
  return res.body;
}
try {
  for (const url of ["/", "/settings.js", "/settings.css"]) {
    const response = { setHeader() {}, end(data) { this.text = data.toString(); } };
    await app.server.listeners("request")[0]({ method: "GET", url }, response);
    assert.ok(response.text.includes(url === "/" ? "Blasto Vibe" : "notice"));
  }
  await call("email/status", undefined, 401);
  const discovery = await call("capabilities");
  for (const flag of ["invite_codes", "invite_only_signup", "waitlist", "waitlist_enabled"]) {
    assert.equal(discovery[flag], false);
    assert.ok(!discovery.capabilities.includes(flag));
  }
  assert.equal(discovery.setup_code_required, true);
  await call("auth/signup", { email, password, token: "bootstrap" });
  assert.equal((await call("capabilities")).setup_code_required, false);
  assert.equal(messages("welcome_signup").length, 1);
  const ownerCookie = cookie;
  const walk = () => call("setup/walkthrough");
  const initial = await walk();
  assert.ok(initial.api_version && initial.capabilities.includes("setup_walkthrough"));
  assert.equal(initial.rule_example.spec.severity, "must");
  assert.match(initial.rule_example.test, /test\(valid\(1\) === true/);
  assert.deepEqual(initial.steps.map(s => s.status), ["complete", "complete", "optional", "pending", "optional", "optional"]);
  await call("setup/walkthrough/progress", { dismissed: true });
  assert.equal((await walk()).dismissed, true);
  assert.equal((await call("email/status")).mode, "outbox");
  assert.equal((await call("email/test", {})).tested, false);
  await call("auth/verify-email/request", {});
  const verify = { token: token("email_verification") };
  await call("auth/verify-email/confirm", verify);
  await call("auth/verify-email/confirm", verify, 400);
  assert.equal((await call("auth/me")).user.verified, true);
  for (const service of ["worker", "bots", "core"]) {
    await call("setup/heartbeat", { service }, 200, service + "-key");
  }
  assert.equal((await walk()).steps.find(step => step.id === "services").status, "complete");
  env.VIBE_CORE_TOKEN = "legacy-key";
  await call("setup/heartbeat", { service: "core" }, 403, "legacy-key");
  delete env.CORE_API_TOKEN;
  await call("setup/heartbeat", { service: "core" }, 200, "legacy-key");
  const mobile = await call("auth/login", { email, password, mobile: true });
  assert.ok((await walk()).steps.slice(3).every(step => step.status === "complete"));
  const prefs = "notifications/email/preferences";
  await call(prefs, { human_needed: false, security_alert: false, password_reset: false }, 200, null, "PUT");
  assert.deepEqual(await call(prefs), { human_needed: false, bot_activity: true, worker_health: true,
    security_alert: true, password_reset: true });
  const count = outbox.length;
  for (const event of ["human_needed", "bot_activity", "worker_health"]) {
    await call("notifications/email", { email, event }, 200, "worker-key");
  }
  assert.equal(outbox.length, count + 2);
  const member = "member@example.org";
  await call("invites", { email: member });
  await call("auth/signup", { email: member, password, token: token("invite") });
  assert.equal((await call(prefs)).human_needed, true);
  await call("email/status", undefined, 403);
  await call("email/test", {}, 403);
  cookie = ownerCookie;
  const forgot = async email => {
    const result = await call("auth/forgot-password", { email });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(result, { ok: true });
  };
  await forgot("absent@example.org");
  assert.equal(messages("password_reset").length, 0);
  for (let i = 0; i < 4; i++) await forgot(email);
  assert.equal(messages("password_reset").length, 3);
  const reset = () => call("auth/reset-password", { password, token: token("password_reset") }, 400);
  assert.ok(!readFileSync(file, "utf8").includes(token("password_reset")));
  time += 30 * minute;
  await reset();
  await forgot(email);
  await call("auth/reset-password", { password: password + "!", token: token("password_reset") });
  await reset();
  assert.equal(messages("security_alert").length, 1);
  await call(prefs, undefined, 401);
  await call(prefs, undefined, 401, mobile.token);
  await call("auth/login", { email, password }, 401);
  await call("auth/login", { email, password: password + "!" });
  await call("auth/verify-email/request", {});
  time += day;
  await call("auth/verify-email/confirm", { token: token("email_verification") }, 400);
  // Email links follow publicOrigin when the host supplies one, and VIBE_URL or localhost otherwise.
  assert.ok(messages("email_verification").at(-1).text.includes("http://localhost:8787/#email_verification="));
  app = createVibe({ ...options, publicOrigin: () => "https://vibe.example.org" });
  await call("auth/verify-email/request", {});
  assert.ok(app.mail.outbox.at(-1).text.includes("https://vibe.example.org/#email_verification="));
  app = createVibe({ ...options, env: { ...env, ...config }, mail: rest });
  assert.equal((await walk()).dismissed, true);
  assert.equal((await walk()).steps[2].status, "pending");
  assert.equal((await call("email/test", {})).tested, true);
  assert.equal((await walk()).steps[2].status, "complete");
  accepted = false;
  await call("email/test", {}, 502);
  assert.equal((await walk()).steps[2].status, "pending");
  assert.equal((await walk()).steps[3].status, "pending");
  assert.equal((await walk()).steps[5].status, "optional");
  await call("auth/logout", {});
  await call(prefs, undefined, 401);
  console.log("Blasto Vibe setup and email checks passed");
} finally {
  unlinkSync(file);
  rmdirSync(dir);
}
