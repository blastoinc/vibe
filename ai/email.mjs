const templates = {
  welcome_signup: ["Welcome to Blasto Vibe", "Your workspace is ready. Open settings to explore setup."],
  email_verification: ["Verify your email", "Confirm your Blasto Vibe address within 24 hours."],
  password_reset: ["Reset your password", "Choose a new password within 30 minutes. If you didn't request this, ignore this email."],
  security_alert: ["Security alert", "Your password changed and all sessions ended. Contact your workspace owner if this wasn't you."],
  invite: ["Join Blasto Vibe", "Create your workspace account within 24 hours."],
  notification: ["Workspace update", "Open Blasto Vibe to review this update."],
};

const escape = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function renderEmail(type, { message, url } = {}) {
  const [title, body] = templates[type];
  const lines = [body, message].filter(Boolean);
  if (url && !/^https?:\/\//.test(url)) throw new Error("Invalid email URL");
  return {
    subject: "Blasto Vibe · " + title,
    text: ["Blasto Vibe", title, ...lines, url].filter(Boolean).join("\n\n"),
    html: '<main style="font:16px system-ui;color:#172d36"><strong>Blasto Vibe</strong>' +
      '<h1>' + title + '</h1>' + lines.map(line => '<p>' + escape(line) + '</p>').join("") +
      (url ? '<a href="' + escape(url) + '">Continue to Blasto Vibe</a>' : "") + '</main>',
  };
}

export function createMailer(env = process.env, request = fetch, onPreview = () => {}) {
  const { EMAIL, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_EMAIL_API_TOKEN: token,
    EMAIL_FROM: address, EMAIL_FROM_NAME: name = "Blasto Vibe", EMAIL_REPLY_TO = address } = env;
  const mode = address && EMAIL?.send ? "binding" : address && account && token ? "rest" : "outbox";
  const outbox = [];
  async function send(to, type, options) {
    const mail = { to, ...renderEmail(type, options) };
    if (mode === "outbox") {
      outbox.push({ type, ...mail });
      if (outbox.length > 100) outbox.shift();
      onPreview(outbox.at(-1));
      return;
    }
    if (mode === "binding") {
      await EMAIL.send({ ...mail, from: { email: address, name }, replyTo: EMAIL_REPLY_TO });
      return;
    }
    const response = await request(
      'https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(account) + '/email/sending/send',
      {
        method: "POST", signal: AbortSignal.timeout(10000),
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ ...mail, from: { address, name }, reply_to: EMAIL_REPLY_TO }),
      });
    if (!response.ok || !(await response.json()).success) throw new Error("Cloudflare rejected email");
  }
  return { mode, outbox, send };
}
