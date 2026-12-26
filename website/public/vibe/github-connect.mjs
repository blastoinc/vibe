// Connects GitHub with a short code that the user types on GitHub's own page. Vibe never sees a password or a key.
import { t } from "./i18n.mjs";
import { browserLanguage } from "./languages.mjs";

const label = (key, values) => t("github." + key, browserLanguage(), values);

export function node(tag, props = {}, ...children) {
  const item = document.createElement(tag);
  Object.assign(item, props);
  item.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return item;
}

async function request(path) {
  const project = new URLSearchParams(location.search).get("project");
  const url = new URL("/api/coding/connections/device/github" + path, location.origin);
  if (project) url.searchParams.set("project", project);
  const { guardedFetch } = await import("./trust.mjs");
  const response = await guardedFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || label("lost")), { status: response.status, code: data.code });
  return data;
}

// Only GitHub's own page may ask for the code.
export function githubPage(value) {
  const url = URL.parse(value ?? "");
  return url?.protocol === "https:" && url.hostname === "github.com" && !url.username && !url.port ? url.href : "";
}

/** Opens the steps and answers with the connected account, or with nothing when the user closes them. */
export function connectGithub({ signup = "https://github.com/signup" } = {}) {
  const dialog = node("dialog", { className: "github-connect" });
  const title = node("h2", { id: "github-connect-title" }, label("title"));
  dialog.setAttribute("aria-labelledby", title.id);
  const code = node("output", { className: "github-code", tabIndex: 0 });
  code.setAttribute("aria-label", label("code"));
  const open = node("a", { className: "btn btn-primary", target: "_blank", rel: "noopener noreferrer" }, label("open"));
  const again = node("button", { type: "button", className: "primary", hidden: true }, label("again"));
  const status = node("p", { className: "github-status" });
  status.setAttribute("role", "status");
  const steps = node("div", { hidden: true },
    node("ol", {}, node("li", {}, label("step_copy"), code), node("li", {}, label("step_open")), node("li", {}, label("step_wait"))),
    node("div", { className: "row" }, open));
  const close = node("button", { type: "button" }, label("cancel"));
  dialog.append(title, node("p", {}, label("about")),
    node("p", {}, label("no_account"), " ", node("a", { href: signup, target: "_blank", rel: "noopener noreferrer" }, label("signup"))),
    steps, status, node("p", { className: "github-access" }, label("access")), node("div", { className: "row" }, again, close));

  let account, timer, round = 0;
  const say = (text, bad = false) => {
    status.textContent = text;
    status.classList.toggle("bad", bad);
  };
  function stop(text) {
    clearTimeout(timer);
    steps.hidden = true;
    again.hidden = false;
    say(text, true);
  }
  // A lost connection changes nothing on GitHub, so the page keeps asking until the code ends.
  async function wait(turn, seconds, ends) {
    timer = setTimeout(async () => {
      let answer;
      try { answer = await request("/poll"); }
      catch (error) {
        if (turn !== round) return;
        if (error.status && error.status < 500 && error.status !== 429) return stop(error.message);
        say(label("lost"), true);
      }
      if (turn !== round) return;
      if (answer?.status === "connected") {
        account = answer.account;
        return dialog.close();
      }
      if (answer?.status === "declined") return stop(label("declined"));
      if (answer?.status === "expired" || Date.now() > ends) return stop(label("expired"));
      if (answer) say(label("waiting"));
      wait(turn, seconds, ends);
    }, seconds * 1000);
  }
  async function start() {
    const turn = ++round;
    again.hidden = true;
    say(label("starting"));
    try {
      const { user_code, verification_uri, expires_in, interval } = await request("");
      if (turn !== round) return;
      const page = githubPage(verification_uri);
      if (!page || !user_code) throw Error(label("lost"));
      code.textContent = user_code;
      open.href = page;
      steps.hidden = false;
      say(label("waiting"));
      wait(turn, Math.max(5, Number(interval) || 5), Date.now() + (Number(expires_in) || 900) * 1000);
      open.focus();
    } catch (error) {
      if (turn === round) stop(error.message || label("lost"));
    }
  }
  // Copying can be refused, as in the desktop app. The code stays on screen to type or select.
  open.onclick = () => { navigator.clipboard?.writeText(code.textContent).catch(() => {}); };
  code.onclick = () => getSelection()?.selectAllChildren(code);
  again.onclick = start;
  close.onclick = () => dialog.close();
  document.body.append(dialog);
  dialog.showModal();
  start();
  return new Promise(resolve => {
    dialog.addEventListener("close", () => {
      round++;
      clearTimeout(timer);
      dialog.remove();
      if (account) globalThis.dispatchEvent?.(new Event("vibe-github"));
      resolve(account);
    });
  });
}
