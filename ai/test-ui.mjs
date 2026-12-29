import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setupComplete, shouldOpenWorkspace } from "../website/public/vibe/onboarding.mjs";
import { minimalUi, profileTheme } from "../website/public/vibe/ui.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { activityStep, activitySteps, messageText, stepDetail, patchFiles, taskFailure } from "../website/public/vibe/activity.mjs";

const web = new URL("../website/public/vibe/", import.meta.url);
const read = file => readFileSync(new URL(file, web), "utf8");
const user = { email: "member@example.org" };
const url = path => new URL(path, "https://vibe.blasto.dev");
const ready = { steps: [{ status: "complete" }, { status: "optional" }] };

test("workspace entry requires a session and positive walkthrough evidence", () => {
  for (const walk of [null, {}, { steps: [] }, { steps: [{ status: "optional" }] },
    { steps: [...ready.steps, { status: "pending" }] }, { steps: [{ status: "unknown" }] }]) {
    assert.equal(setupComplete(walk), false);
    assert.equal(shouldOpenWorkspace(user, walk, url("/")), false);
  }
  for (const walk of [ready, { dismissed: true, steps: [{ status: "pending" }] }]) {
    assert.equal(shouldOpenWorkspace(null, walk, url("/")), false);
    assert.equal(shouldOpenWorkspace(user, walk, url("/")), true);
    for (const path of ["/?settings=1", "/?locale=es&settings=1", "/vibe/setup.html", "/vibe/", "/settings",
      "/#help/docs", "/?help=assistant", "/?sso_error=ACCESS_DENIED", "/#password_reset=token", "/#invite=token"]) {
      assert.equal(shouldOpenWorkspace(user, walk, url(path)), false, path);
    }
  }
});

test("every page shows the Vibe icon in the browser tab", () => {
  for (const name of ["coding.html", "idea-generator.html", "index.html", "settings.html", "setup.html"])
    assert.match(read(name), /<link rel="icon" type="image\/svg\+xml" href="\/vibe\/repo-icons\/vibe\.svg">/, name);
});

test("the sign-in page uses the shared card and keeps every form and link", () => {
  const html = read("setup.html"), card = html.match(/<div class="blasto-signin">\n<section id="auth" class="blasto-signin-card" hidden>[\s\S]*?<\/section>\n<\/div>/)[0];
  const order = ["heading", "authAlert", "sso", "ssoLogin", "ssoOther", "access", "submit", "forgotRow", "forgot", "choices", "login", "signup", "requestInvite", "waitlist"];
  assert.deepEqual([...card.matchAll(/ id="(\w+)"/g)].map(([, id]) => id).filter(id => order.includes(id)), order);
  assert.doesNotMatch(card, /<img|Blasto Vibe/);
  // A signed-in page must not keep the empty space of the hidden card.
  assert.match(read("setup.css"), /\.blasto-signin:has\(> #auth\[hidden\]\) \{ display: none \}/);
});

test("the sign-in page names the current form in the browser tab, in both languages", () => {
  // Until the session is known the tab shows only the app name. test-turnstile-ui.mjs checks the title in the running page.
  assert.match(read("setup.html"), /<title>Blasto Vibe<\/title>/);
  assert.equal(t("setup.page_title", "en", { page: t("signup.login", "en") }), "Sign in · Blasto Vibe");
  assert.equal(t("setup.page_title", "es", { page: t("signup.login", "es") }), "Iniciar sesión · Blasto Vibe");
});

test("the header and walkthrough both open the workspace and Settings returns explicitly", () => {
  const setup = read("setup.html");
  const header = html => html.match(/<header[\s\S]*?<\/header>/)[0];
  const primary = /<a class="btn btn-primary[^"]*"[^>]*href="\/vibe\/"[^>]*data-copy="ui.openWorkspace"/;
  assert.match(header(setup), primary);
  assert.match(setup.match(/<section id="guide"[\s\S]*?<\/section>/)[0], primary);
  assert.match(header(read("index.html")), /href="\/vibe\/settings.html#projects" data-copy="ui.settings"/);
  assert.match(read("coding.html"), /id="newTask"/);
  assert.match(read("coding.html"), /id="submit"/);
  assert.match(read("coding.html"), /href="\/vibe\/settings.html"/);
  assert.match(read("coding.html"), /<button type="button" id="repo"[^>]*aria-haspopup="dialog"/);
  assert.match(read("coding.html"), /name="repos"[^>]*data-repo-picker[^>]*data-multiple="true"/);
  assert.match(read("settings.html"), /name="repos"[^>]*data-repo-picker/);
  assert.match(read("settings.html"), /name="repo"[^>]*data-repo-picker/);
  assert.match(read("repo-picker.mjs"), /github\/repos/);
  assert.match(read("repo-picker.mjs"), /repoPicker\./);
  assert.match(read("settings.html"), /data-section="projects"/);
  assert.match(read("settings.html"), /data-section="members"/);
  assert.match(read("settings.html"), /data-section="setup"/);
  assert.match(read("settings.html"), /data-section="appearance"/);
  assert.match(read("settings.html"), /data-section="license"/);
  assert.doesNotMatch(read("settings.html"), /data-section="machines"|data-section="schedules"|data-section="trust"|data-section="usage"|data-section="keys"|data-section="chat"/);
  assert.match(read("settings.html"), /id="coreMachines"/);
  assert.doesNotMatch(read("settings.html") + read("settings.js"), /coreUsage|coreTrust/);
  assert.doesNotMatch(read("settings.html") + read("settings.js") + read("coding.js"), /archiveProject|vibe\.coding\.archived/);
  assert.match(read("settings.html"), /id="deleteProject"/);
  assert.match(read("settings.html"), /id="deleteWorkspace"/);
  assert.match(read("settings.js"), /guardedFetch/);
  assert.match(read("settings.js"), /workspaceApi\("\/" \+ encodeURIComponent\(workspace\.id\), "DELETE"\)/);
  assert.doesNotMatch(read("settings.js"), /workspaceProjects\[0\]/);
  assert.match(read("settings.js"), /record\.primary_repo/);
  assert.match(read("settings.js"), /linkCore/);
  assert.match(read("settings.html"), /id="projectActivity"/);
  assert.match(read("settings.html"), /id="markedActivity"/);
  assert.match(read("settings.html"), /id="postActivity"/);
  assert.match(read("settings.js"), /\/activity/);
  assert.match(read("settings.js"), /marked=true/);
  assert.match(read("settings.js"), /inviteMember"\)\.hidden = me\.sso_enabled === true/);
  assert.match(read("settings.js"), /defaultCoreHome/);
  assert.doesNotMatch(read("settings.js"), /https:\/\/core\.blasto\.dev/);
  assert.doesNotMatch(read("trust.mjs"), /https:\/\/core\.blasto\.dev/);
  assert.match(readFileSync(new URL("./server.mjs", import.meta.url), "utf8"), /--viewer[\s\S]*createVibeServer/);
  assert.equal(t("settings.select_workspace_project", "es"), "Seleccione un proyecto del espacio de trabajo antes de eliminarlo.");
  assert.match(read("settings.html"), /data-blasto-theme-control/);
  assert.match(read("../../../ai/vibe-server.mjs"), /url.pathname = "\/vibe\/coding.html"/);
  assert.match(setup, /data-copy="ui.appearance"[\s\S]*data-blasto-theme-control/);
  assert.equal(t("ui.openWorkspace", "en"), "Open Workspace");
  assert.equal(t("ui.openWorkspace", "es"), "Abrir el espacio de trabajo");
  for (const file of ["index", "setup", "coding", "idea-generator", "settings"]) {
    const html = read(file + ".html");
    const bar = header(html);
    assert.match(bar, /blasto-topbar/);
    assert.match(bar, /id="app-switcher"/);
    assert.match(bar, /class="blasto-app-switcher-btn" data-blasto-app-switcher /);
    assert.match(bar, /data-aria-label="switcher_aria_label"/);
    assert.match(bar, /Blasto Vibe/);
    assert.match(bar, /class="blasto-topbar-nav blasto-topbar-actions"/);
    assert.match(bar, /class="app-actions"/);
    assert.match(html, /app-switcher\.mjs/);
    assert.match(html, /app-switcher\.css/);
    assert.match(html, /src="\/vibe\/repo-icons\/vibe\.svg"/);
    assert.doesNotMatch(html, /src="\.\/repo-icons\//);
  }
  assert.match(read("ui.css"), /--blasto-topbar-h: 56px/);
  assert.match(read("coding.html"), /id="app-switcher"/);
});

test("mobile Settings switches between the list and a single linked panel", () => {
  const html = read("settings.html");
  assert.match(html, /class="scontent">\s*<button type="button"[^>]*data-copy="settings.back_to_settings"/);
  assert.equal(t("settings.back_to_settings", "en"), "Back to Settings");
  assert.equal(t("settings.back_to_settings", "es"), "Volver a Configuración");
  const css = read("settings.css");
  assert.match(css, /\.settings-back \{ display: none;/);
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*\.has-detail \.snav,\s*\.settings-shell:not\(\.has-detail\) \.scontent \{ display: none;/);

  const location = new URL("file:///settings.html?locale=es#setup");
  const events = {};
  const addEventListener = (name, handler) => { events[name] = handler; };
  const mobile = { matches: true, addEventListener };
  let focused, detail;
  const items = [...html.matchAll(/data-section="(\w+)"/g)].map(([, section]) => ({
    dataset: { section }, setAttribute(name, value) { this[name] = value; }, focus() { focused = this; }
  }));
  const panels = [...html.matchAll(/data-panel="(\w+)"/g)].map(([, panel]) => ({ dataset: { panel } }));
  const visible = () => panels.filter(panel => !panel.hidden).map(panel => panel.dataset.panel);
  const back = { focus() { focused = this; } };
  const content = {};
  const nodes = { ".settings-back": back, ".scontent": content,
    ".settings-shell": { classList: { toggle(name, value) { detail = value; } } },
    "[data-section]": items, "[data-panel]": panels };
  const document = { querySelector: key => nodes[key] || {}, querySelectorAll: key => nodes[key] || [] };
  const history = {
    replaceState(state, title, path) { this.state = state; location.href = new URL(path, location); },
    pushState(state, title, path) { this.previous = location.href; this.replaceState(state, title, path); },
    back() {
      this.next = location.href;
      this.replaceState(null, "", this.previous);
      events.popstate();
    }
  };
  runInNewContext(read("settings.js").replace(/^import .*$/gm, ""), {
    window: { matchMedia: () => mobile, addEventListener }, document, history, location, browserLanguage: () => "es"
  });
  assert.deepEqual(visible(), ["setup"]);
  back.onclick();
  assert.equal(location.href, "file:///settings.html?locale=es");
  assert.equal(detail, false);
  for (const item of items) {
    content.scrollTop = 300;
    item.onclick();
    assert.equal(detail, true);
    assert.equal(item["aria-current"], true);
    assert.equal(location.hash, "#" + item.dataset.section);
    assert.deepEqual(visible(), [item.dataset.section]);
    assert.equal(content.scrollTop, 0);
    assert.equal(focused, back);
    back.onclick();
    assert.equal(detail, false);
    assert.equal(location.hash, "");
    assert.equal(focused, item);
  }
  location.href = history.next;
  events.popstate();
  assert.deepEqual(visible(), ["license"]);
  location.hash = "#unknown";
  events.hashchange();
  assert.equal(detail, false);
  mobile.matches = false;
  events.change();
  assert.deepEqual(visible(), ["projects"]);
  history.previous = null;
  items[1].onclick();
  assert.equal(history.previous, null);
  assert.equal(location.hash, "#members");
  mobile.matches = true;
  events.change();
  assert.equal(detail, true);
  assert.deepEqual(visible(), ["members"]);
});

test("every screen loads the synchronous theme script before styles, including recovery", () => {
  for (const file of readdirSync(web).filter(file => file.endsWith(".html"))) {
    const html = read(file);
    assert.match(html, /<html data-module="vibe"/, file);
    assert.match(html, /<head>\s*<meta charset="utf-8">\s*<script src="[^"]*theme-head.js"><\/script>\s*<link rel="stylesheet" href="[^"]*blasto-ui.css">/, file);
    // Coding does not wait for it. The other pages start scripts of the old kind that need it at once.
    assert.match(html, file === "coding.html" ? /<script defer src="[^"]*blasto-ui.js">/ : /<script src="[^"]*blasto-ui.js">/, file);
    assert.match(html, /<script type="module" src="[^"]*ui.mjs">/, file);
    assert.equal(html.match(/<main\b/g).length, 1, file);
  }
  assert.equal(read("../../../vendor/branding/ui/theme-head-snippet.html"), "<script>\n" + read("theme-head.js") + "</script>\n");
  assert.ok(read("blasto-ui.css").includes(read("../../../vendor/branding/tokens/brand-tokens.css").trim()));
});

test("theme bootstrap prefers the domain cookie, then storage, then system", () => {
  for (const [cookie, cached, expected] of [["dark", "light", "dark"], ["system", "dark", "system"],
    ["", "light", "light"], ["", "bad", "system"], ["", null, "system"]]) {
    const root = { setAttribute(key, value) { this[key] = value; } };
    runInNewContext(read("theme-head.js"), {
      document: { cookie: "other=1; blasto_theme_preference=" + cookie, documentElement: root },
      localStorage: { getItem(key) { assert.equal(key, "blasto.theme_preference"); return cached; } },
    });
    assert.equal(root["data-theme"], expected);
  }
});

test("Blasto UI caches a choice on Blasto hosts, with a host-only cookie elsewhere", () => {
  for (const hostname of ["vibe.blasto.dev", "vibe.example.org"]) {
    const root = { setAttribute(key, value) { this[key] = value; }, getAttribute(key) { return this[key]; } };
    const document = { documentElement: root, cookie: "", querySelectorAll: () => [], dispatchEvent() {} };
    const window = { matchMedia: () => ({ matches: true }) };
    const cache = new Map();
    runInNewContext(read("blasto-ui.js"), { window, document, CustomEvent,
      localStorage: { setItem: (key, value) => cache.set(key, value) }, location: { hostname, protocol: "https:" } });
    assert.equal(window.BlastoUI.version, "2.4.1");
    assert.equal(window.BlastoUI.setPreference("system"), "dark");
    assert.equal(window.BlastoUI.setPreference("light"), "light");
    assert.equal(root["data-theme"], "light");
    assert.equal(cache.get("blasto.theme_preference"), "light");
    assert.match(document.cookie, /^blasto_theme_preference=light; Path=\/; .*SameSite=Lax.*; Secure$/);
    assert.equal(document.cookie.includes("; Domain=.blasto.dev"), hostname === "vibe.blasto.dev");
  }
});

test("workspace projects can be archived, restored and deleted with confirmation", () => {
  const html = read("settings.html");
  const js = read("settings.js");
  assert.match(html, /id="showArchived"/);
  assert.match(html, /data-copy="workspace.showArchived"/);
  assert.match(html, /id="deleteProject"/);
  assert.match(js, /include_archived=1/);
  assert.match(js, /\/archive/);
  assert.match(js, /\/unarchive/);
  assert.match(js, /"DELETE"/);
  assert.match(js, /await BlastoUI\.confirmDialog\(copy\("settings.confirm_delete"[^;]*danger: true, confirmLabel: copy\("settings\.delete_action"\)/);
  assert.equal(t("workspace.archive", "en"), "Archive");
  assert.equal(t("workspace.unarchive", "en"), "Unarchive");
  assert.equal(t("workspace.delete", "en"), "Delete");
  assert.equal(t("workspace.confirmDelete", "en"), "Delete {{name}} permanently? This cannot be undone.");
  assert.equal(t("workspace.archive", "es"), "Archivar");
  assert.equal(t("workspace.unarchive", "es"), "Desarchivar");
  assert.equal(t("workspace.delete", "es"), "Eliminar");
  assert.equal(t("workspace.confirmDelete", "es"), "¿Desea eliminar {{name}} de forma permanente? Esta acción no se puede deshacer.");
  assert.equal(t("workspace.archivedBlocked", "en"), "This project is archived.");
  assert.equal(t("workspace.archivedBlocked", "es"), "Este proyecto está archivado.");
  const server = readFileSync(new URL("./vibe-server.mjs", import.meta.url), "utf8");
  const policy = readFileSync(new URL("../blasto/workspaces.blasto", import.meta.url), "utf8");
  assert.match(policy, /function projectLifecycle/);
  assert.match(server, /from "\.\.\/blasto\/projects\.mjs"/);
  assert.doesNotMatch(server, /Project is archived/);
  assert.match(server, /workspace\.archivedBlocked/);
});

test("coding sessions can be archived, restored and deleted with confirmation", () => {
  const html = read("coding.html");
  const js = read("coding.js");
  const css = read("coding.css");
  assert.match(html, /id="archivedToggle"/);
  assert.match(html, /data-copy="coding.archived"/);
  assert.match(html, /id="deleteDialog"/);
  assert.match(html, /id="confirmDelete"/);
  assert.match(html, /id="cancelDelete"/);
  assert.match(html, /id="deleteMessage"/);
  assert.match(js, /include_archived=1/);
  assert.match(js, /"archive"/);
  assert.match(js, /"unarchive"/);
  assert.match(js, /jobs\/" \+ id \+ "\/delete"/);
  assert.match(js, /confirmDelete/);
  assert.match(js, /showModal/);
  assert.match(js, /job-menu/);
  assert.match(js, /showArchived/);
  assert.match(js, /A new session belongs in the active list/);
  assert.match(js, /no_archived/);
  assert.match(js, /confirm_delete_session/);
  assert.match(css, /\.job-menu/);
  assert.match(css, /#archivedToggle\[aria-pressed="true"\]/);
  assert.equal(t("coding.archive", "en"), "Archive");
  assert.equal(t("coding.unarchive", "en"), "Unarchive");
  assert.equal(t("coding.archived", "en"), "Archived");
  assert.equal(t("coding.confirm_delete_session", "en"), "Delete {{name}} permanently? This cannot be undone.");
  assert.equal(t("coding.archive", "es"), "Archivar");
  assert.equal(t("coding.unarchive", "es"), "Desarchivar");
  assert.equal(t("coding.archived", "es"), "Archivadas");
  assert.equal(t("coding.confirm_delete_session", "es"), "¿Desea eliminar {{name}} de forma permanente? Esta acción no se puede deshacer.");
  assert.equal(t("coding.error.archived", "en"), "This session is archived.");
  assert.equal(t("coding.error.archived", "es"), "Esta sesión está archivada.");
  const server = readFileSync(new URL("./coding.mjs", import.meta.url), "utf8");
  const policy = readFileSync(new URL("../blasto/coding.blasto", import.meta.url), "utf8");
  assert.match(policy, /function jobLifecycle/);
  assert.match(server, /from "\.\.\/blasto\/coding-jobs\.mjs"/);
  assert.match(server, /includeArchived/);
});

test("coding keeps one session list and leaves machines to Blasto Core", () => {
  const js = read("coding.js"), html = read("coding.html");
  assert.doesNotMatch(js, /coding-jobs\.mjs|botsChatJob|codingView\(/);
  assert.match(js, /state\?include_archived=1" : "state"/);
  assert.match(js, /copy\?include_archived=1" : "copy"/);
  assert.doesNotMatch(html, /id="tabs"|id="filters"|id="search"|id="sort"|id="pauseAll"|class="project-tools"/);
  assert.doesNotMatch(js, /nodes\/" \+ item\.node_id/);
  assert.equal(t("coding.pause", "en"), "Pause");
  assert.equal(t("coding.pause_task", "en"), "Pause task");
  assert.equal(t("coding.resume_task", "en"), "Resume task");
  assert.equal(t("coding.status.paused", "en"), "Paused");
  assert.equal(t("coding.pause", "es"), "Pausar");
  assert.equal(t("coding.pause_task", "es"), "Pausar tarea");
  assert.equal(t("coding.resume_task", "es"), "Reanudar tarea");
  assert.equal(t("coding.status.paused", "es"), "En pausa");
  assert.equal(t("coding.delete", "en"), "Delete");
  assert.equal(t("coding.delete", "es"), "Eliminar");
});

test("coding events map to plain-language steps", () => {
  const command = (command, type = "command") => activityStep({ type, data: { name: "Bash", input: { command } } });
  const tool = (name, input) => activityStep({ type: "tool_call", data: { name, input } });
  for (const [step, commands] of Object.entries({
    reading: ["cat test/build.js", "sed -n 1,20p a.js", "cat a.js 2>/dev/null", "ls -la"],
    searching: ["rg 'a|b' src", "cd /repo && grep -rn test .", "find . -name '*.js'", ["bash", "-lc", "rg foo"]],
    editing: ["apply_patch <<EOF", "sed -i s/a/b/ a.js", "cat > a.js <<EOF\nnpm test", "mkdir -p src"],
    checks: ["npm test", "CI=1 npm run lint", "cargo test", "npx tsc --noEmit", "bash -lc 'cd app && npm run build'", "node ai/test-ui.mjs"],
    changes: ["git diff", "gh pr view 12"],
    web: ["curl https://example.org"],
    command: ["npm ci", "docker ps", "", undefined],
  })) for (const value of commands) {
    assert.equal(command(value), step, String(value));
    assert.equal(command(value, "tool_call"), step, String(value));
  }
  for (const [name, step] of Object.entries({ Read: "reading", Grep: "searching", Glob: "searching", Edit: "editing", MultiEdit: "editing",
    Write: "editing", apply_patch: "editing", WebSearch: "web", WebFetch: "web", TodoWrite: "planning", run_tests: "checks",
    mcp__github__get_file: "changes", Mystery: "tool" })) assert.equal(tool(name), step, name);
  assert.equal(activityStep({ type: "command", summary: "npm test" }), "checks");
  assert.equal(activityStep({ type: "tool_call", summary: "Read src/a.js" }), "reading");
  assert.equal(activityStep({ type: "tool_call", data: { input: { file_path: "/a.js" } } }), "reading");
  assert.equal(activityStep({ type: "thinking" }), "thinking");
  assert.equal(activityStep({ type: "file_edit" }), "editing");
  assert.equal(activityStep({ type: "message" }), "writing");
  assert.equal(activityStep({ type: "tool_result" }), "working");

  const events = ["thinking", "thinking", "file_edit", "tool_result", "file_edit"].map(type => ({ type }));
  assert.deepEqual(activitySteps({ status: "running", events }), [{ step: "thinking", current: false }, { step: "editing", current: true }]);
  assert.deepEqual(activitySteps({ status: "review", events }), [{ step: "thinking", current: false }, { step: "editing", current: false }]);
  assert.deepEqual(activitySteps({ status: "running" }), [{ step: "working", current: true }]);
  assert.deepEqual(activitySteps({ status: "waiting" }), []);
  const status = { type: "status", summary: "running" }, message = { type: "message", summary: "I'll run the tests." };
  const note = { text: message.summary, current: false }, working = { step: "working", current: true };
  assert.deepEqual(activitySteps({ status: "running", events: [status] }), [working]);
  assert.deepEqual(activitySteps({ status: "review", events: [status] }), []);
  assert.deepEqual(activitySteps({ status: "running", events: [{ type: "file_edit" }, status, { type: "stdout", summary: "log" }] }),
    [{ step: "editing", current: true }]);
  assert.deepEqual(activitySteps({ status: "running", events: [message, message, status] }), [note, working]);
  assert.deepEqual(activitySteps({ status: "review", events: [message, { type: "result", summary: "raw" }] }), [note]);
});

test("each step names what it works on, without contents, settings or folders of the computer", () => {
  const tree = "/private/var/folders/x/T/blasto-node-ab12/worktree/";
  const tool = (name, input) => ({ type: "tool_call", summary: name, data: { type: "tool_use", name, input } });
  const large = JSON.stringify({ type: "tool_use", name: "Write", input: { file_path: tree + "src/large.js", content: "SECRET" } });
  for (const [event, detail] of [
    [tool("Read", { file_path: tree + "src/a.js" }), "src/a.js"],
    [tool("Edit", { file_path: "C:\\Temp\\blasto-node-x1\\worktree\\src\\a.js", old_string: "SECRET", new_string: "SECRET" }), "src/a.js"],
    [tool("Read", { file_path: "/Users/SECRET/work/notes/plan.md" }), "notes/plan.md"],
    [{ type: "tool_call", summary: "Write", data: { truncated: true, preview: large.replaceAll('":"', '": "') } }, "src/large.js"],
    [{ type: "tool_call", summary: "Write", data: { truncated: true, preview: large.slice(0, 60) } }, ""],
    [tool("Bash", { command: "npm test", description: "Run the tests" }), "Run the tests"],
    [tool("Bash", { command: "cd " + tree + "app && TOKEN=SECRET API_KEY='SECRET two' npm run lint" }), "npm run lint"],
    [tool("Bash", { command: "git clone https://me:SECRET@example.org/a.git\ncat SECRET" }), "git clone https://example.org/a.git"],
    [{ type: "command", summary: "SECRET", data: { type: "item.started", item: { command: "/bin/bash -lc 'rg cart src'" } } }, "rg cart src"],
    [{ type: "command", summary: "SECRET", data: { command: "npm test" } }, "npm test"],
    [tool("shell", { cmd: ["bash", "-lc", "npm run lint"] }), "npm run lint"],
    [tool("Bash", { command: 'curl "https://me:SECRET@example.org/file?token=SECRET&b=SECRET#SECRET" -o a.zip' }), 'curl "https://example.org/file" -o a.zip'],
    [tool("Bash", { command: "curl https://example.org?key=SECRET | jq .name" }), "curl https://example.org | jq .name"],
    [{ type: "file_edit", summary: "SECRET", data: { item: { changes: [{ path: tree + "a.js", kind: "update" }, { path: "b.js" }] } } }, "a.js, b.js"],
    [tool("Grep", { pattern: "addToCart", path: tree + "src" }), "addToCart"],
    [tool("LS", { path: tree + "src" }), "src"],
    [tool("WebFetch", { url: "https://me:SECRET@example.org/docs/?key=SECRET", prompt: "SECRET" }), "example.org/docs"],
    [tool("WebSearch", { query: "cart totals" }), "cart totals"],
    [tool("TodoWrite", { todos: [{ content: "Read it", status: "completed" }, { content: "Add tests", status: "in_progress" }] }), "Add tests"],
    [tool("Bash", { command: "a".repeat(400) }), "a".repeat(119) + "…"],
    [tool("Mystery", { value: "SECRET" }), ""], [{ type: "tool_call" }, ""], [undefined, ""],
  ]) assert.equal(stepDetail(event), detail);

  const read = path => tool("Read", { file_path: path }), step = (path, current = false) => ({ step: "reading", detail: path, current });
  assert.deepEqual(activitySteps({ status: "running", events: [read("a.js"), read("a.js"), read("b.js"), { type: "tool_result" }] }),
    [step("a.js"), step("b.js"), { step: "working", current: true }]);
  assert.deepEqual(activitySteps({ status: "running", events: [read("a.js"), read("b.js")] }), [step("a.js"), step("b.js", true)]);
  // Codex names a step once more when it ends, and sometimes without its details.
  assert.deepEqual(activitySteps({ status: "running", events: [read("a.js"), tool("Read")] }), [step("a.js", true)]);
  assert.equal(activitySteps({ status: "running", events: Array.from({ length: 60 }, (_, index) => read(index + ".js")) }).length, 40);
});

test("a finished turn shows its answer once", () => {
  const note = { type: "message", summary: "I'll add the cart." }, shown = { text: note.summary, current: false };
  const answer = "The cart works. " + "It has tests. ".repeat(200), end = { type: "message", summary: answer.slice(0, 1986) + "...[truncated]" };
  assert.deepEqual(activitySteps({ status: "review", report: answer, events: [note, end] }), [shown]);
  assert.equal(activitySteps({ status: "stopped", events: [note, end] }).length, 2);
  assert.equal(activitySteps({ status: "running", report: note.summary, events: [note] })[0].text, note.summary);
  assert.deepEqual(activitySteps({ status: "review", report: "Done.", events: [{ type: "message", summary: "" }] }), [{ step: "writing", current: false }]);
});

test("coding messages show readable prose and hide JSON, code and logs", () => {
  for (const text of ["I'll update the login form and rerun the tests.", "Done.", "$5 plans now show up.", "Voy a actualizar el formulario.",
    "I'll call `save({ id });` next.", "Two fixes:\n- Import the helper\n- Let me check src/a.js", "Error handling is fixed; tests pass."])
    assert.equal(messageText(text), text);
  for (const text of ['{"ok":true}', " [1, 2]", "```js\nconst a = 1;\n```", "const a = 1;\nreturn a;", "", undefined,
    "2026-12-24T10:00:00Z start\n2026-12-24T10:00:01Z stop", "src/a.js:12:3: error TS1005", "diff --git a/a.js b/a.js\n@@ -1 +1 @@"])
    assert.equal(messageText(text), "", String(text));
  assert.equal(messageText("I updated the login form and its tests:\n```js\nlet a;\n```"), "I updated the login form and its tests:");
  assert.equal(messageText("[Docs](https://blasto.dev) are ready.\n[API](/api) too."), "[Docs](https://blasto.dev) are ready.\n[API](/api) too.");
  assert.equal(messageText("a".repeat(2000)), "a".repeat(2000));
  assert.equal(messageText("😀".repeat(400), 300), "😀".repeat(299) + "…");
});

// Draws a whole list. The page itself keeps what did not change, which test-coding-live.mjs covers.
const drawAll = $ => (id, items, draw) => $(id).replaceChildren(...items.map(draw));

test("Live activity names each step and never shows thoughts, output or errors", () => {
  const source = read("coding.js").match(/function showActivity\(job\) \{[\s\S]*?\n\}\nfunction activityItems[\s\S]*?\n\}\nfunction activityPart\([\s\S]*?\n\}/)[0];
  const node = (tag, props, ...children) => ({ tag, ...props, children: children.filter(Boolean) });
  const text = item => typeof item === "string" ? item : item.children.map(text).join("\n");
  for (const lang of ["en", "es"]) {
    let shown = [];
    const activity = { querySelector: tag => shown.find(item => item.tag === tag), replaceChildren(...items) { shown = items; } };
    const show = runInNewContext(source + "\nshowActivity", { renew: drawAll(() => activity), shownJob: {}, holdsPlace: true, endTime() {}, activitySteps, taskFailure, node, markdown: text => text, $: () => activity,
      c: (key, values) => t("coding." + key, lang, values) });
    const job = { status: "running", error: "SECRET stack", events: [
      { type: "thinking", summary: "SECRET thought" },
      { type: "tool_call", summary: "SECRET", data: { name: "Read", input: { file_path: "src/cart.js" } } },
      { type: "command", summary: "npm test SECRET", data: { input: { command: "npm test" } } },
      { type: "other", summary: "SECRET log" },
      { type: "message", summary: "I'll update the login form." },
      ...["stdout", "result", "error", "diff", "status"].map(type => ({ type, summary: "SECRET " + type })),
      { type: "message", summary: '{"SECRET":true}' },
      { type: "status", summary: "running" },
    ] };
    show(job);
    assert.equal(shown.filter(item => item.tag === "details").length, 0);
    const visible = shown.map(text);
    const phrases = keys => keys.map(key => t("coding." + key, lang));
    assert.deepEqual(visible, [...phrases(["live_activity", "activity.thinking_done"]),
      ...phrases(["activity.reading_done"]).map(line => line + "\nsrc/cart.js"), ...phrases(["activity.checks_done"]).map(line => line + "\nnpm test"),
      "I'll update the login form.", ...phrases(["activity.writing", "task_failed"])]);
    assert.equal(visible.filter(line => line.endsWith("…")).length, 1);
    assert.doesNotMatch(visible.join("\n"), /SECRET|technical_details/);
    show({ status: "review", events: [{ type: "message", summary: "[1]" }] });
    assert.equal(text(shown[1]), t("coding.activity.writing", lang));
    show({ status: "waiting" });
    assert.equal(shown.length, 0);
    for (const [error, key] of [
      ["Could not get team/demo from GitHub for this task: SECRET (exit 128).", "task_failed_github"],
      ["No se pudo obtener team/demo de GitHub para esta tarea: SECRET.", "task_failed_github"],
      ["The AI provider isn't signed in on this worker. SECRET", "task_failed_sign_in"],
      ["The AI provider session expired on this worker. SECRET", "task_failed_sign_in"],
      ["La sesión del proveedor de IA caducó en este worker. SECRET", "task_failed_sign_in"],
      ["El proveedor de IA no tiene la sesión iniciada en este worker. SECRET", "task_failed_sign_in"],
      ["SECRET: Could not get team/demo from GitHub", "task_failed"],
      ["Could not get SECRET from GitHub", "task_failed"],
    ]) {
      show({ status: "blocked", error });
      assert.deepEqual(shown.map(text), [t("coding." + key, lang, { repo: "team/demo" })], error);
    }
  }
});

test("profile reads never echo a write or overwrite a newer choice, failures offer retry", async () => {
  const applied = [], notices = [], writes = [];
  let choose, fail = false;
  const ui = {
    initTheme({ onChange }) { choose = onChange; },
    setPreference(value, opts) { assert.equal(opts.notify, false); applied.push(value); },
    toast(message, options) { notices.push(options); return { dismiss() {} }; },
  };
  const profile = profileTheme(ui, key => t(key, "es"), async (path, opts) => {
    assert.equal(path, "/api/profile/theme");
    if (!opts.method) return Response.json({ theme_preference: "dark" });
    assert.equal(opts.method, "PUT");
    writes.push(JSON.parse(opts.body));
    if (fail) throw Error();
    return Response.json(writes.at(-1));
  });
  await profile.load();
  assert.deepEqual(applied, ["dark"]);
  assert.deepEqual(writes, []);
  const loading = profile.load();
  await Promise.all([loading, choose("light")]);
  assert.deepEqual(applied, ["dark"]);
  assert.deepEqual(writes, [{ theme_preference: "light" }]);
  fail = true;
  await choose("system");
  assert.equal(notices.at(-1).kind, "warning");
  fail = false;
  await notices.at(-1).action.onClick();
  assert.equal(notices.at(-1).kind, "success");
  profile.stop();
  await choose("dark");
  assert.equal(writes.length, 3);
});

const pages = ["index", "setup", "coding", "idea-generator", "settings"];
const palette = Object.fromEntries([...read("ui.css").matchAll(/--blasto-([\w-]+): light-dark\((#\w{6}), (#\w{6})\)/g)]
  .map(([, name, light, dark]) => [name, { light, dark }]));

test("Warm Light and Focused Dark set one palette with readable contrast", () => {
  const css = read("ui.css");
  assert.match(css, /@supports \(color: light-dark\(#000, #fff\)\) \{\s*:root:root:root\[data-module="vibe"\]/);
  assert.deepEqual(["bg", "bg-sunken", "surface", "surface-raised", "ink", "accent"].map(name => palette[name]), [
    { light: "#faf8f5", dark: "#1a1b1e" }, { light: "#f3f0ea", dark: "#222427" }, { light: "#ffffff", dark: "#222427" },
    { light: "#ffffff", dark: "#2a2d32" }, { light: "#1f1e1b", dark: "#e8e8e6" }, { light: "#c96442", dark: "#f29a75" }]);
  const luminance = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
  const contrast = (one, two) => {
    const [high, low] = [luminance(one), luminance(two)].sort((a, b) => b - a);
    return (high + .05) / (low + .05);
  };
  const surfaces = ["bg", "bg-sunken", "surface", "surface-raised", "surface-alt", "surface-hover"];
  for (const theme of ["light", "dark"]) {
    for (const [text, backs] of [["ink", surfaces], ["muted", surfaces], ["accent-text", ["bg", "bg-sunken", "surface", "accent-soft"]],
      ["on-accent", ["accent-strong", "accent-hover"]], ["on-danger", ["danger-solid"]],
      ...["success", "warning", "danger", "info"].map(kind => [kind + "-text", ["bg", "surface", kind + "-bg"]])]) {
      for (const back of backs) {
        const ratio = contrast(palette[text][theme], palette[back][theme]);
        assert.ok(ratio >= 4.5, `${theme}: ${text} on ${back} is ${ratio.toFixed(2)}`);
      }
    }
  }
  // Pages share the palette instead of keeping their own colors.
  for (const file of ["coding.css", "settings.css"]) assert.doesNotMatch(read(file).replace(/url\("[^"]*"\)/g, ""), /#[\da-f]{3,8}\b(?=[;, )])/i, file);
  for (const file of pages) assert.ok(read(file + ".html").indexOf("/ui.css") > read(file + ".html").indexOf("blasto-ui.css"), file);
  assert.match(read("settings.html"), /data-panel="appearance"[\s\S]*data-blasto-theme-control/);
  for (const theme of ["system", "light", "dark"]) for (const lang of ["en", "es"]) assert.ok(t("ui." + theme, lang));
});

test("the focused UI is the only UI and removed controls stay gone", () => {
  const css = read("ui.css");
  assert.match(css, /#help-entry \{ display: none !important \}/);
  assert.doesNotMatch(css, /#trust-entry/);
  assert.doesNotMatch(css, /data-extra|vibe\.full_ui/);
  assert.doesNotMatch(read("ui.mjs"), /vibe\.full_ui/);
  assert.doesNotMatch(css, /\[data-vibe-minimal\][^{]*#app-switcher/);
  assert.match(read("blasto-ui.css"), /\.blasto-app-switcher-btn \{[^}]*width: 44px; height: 44px/);
  assert.equal(t("switcher_aria_label", "en"), "Switch Blasto app");
  assert.match(read("blasto-ui.js"), /APP_SWITCHER_ORDER = \["command-center", "core", "vibe", "pulse", "bots", "admin"\]/);
  assert.equal(t("switcher_desc_core", "en"), "Settings and connections");
  assert.equal(t("switcher_desc_core", "es"), "Configuración y conexiones");
  for (const file of pages) assert.match(read(file + ".html"), /<html data-module="vibe" data-vibe-minimal lang="en"[ >]/, file);
  assert.equal(minimalUi({ dataset: { vibeMinimal: "" } }), true);
  assert.equal(minimalUi({ dataset: {} }), false);

  const html = read("coding.html");
  const tag = id => html.match(new RegExp(`<[^>]*\\sid="${id}"[^>]*>`))?.[0];
  for (const id of ["search", "filters", "counts", "tabs", "kind", "workType", "dependsOn", "serial", "sendMode", "sort", "pauseAll", "workPick"])
    assert.equal(tag(id), undefined, id);
  for (const id of ["railToggle", "projects", "newTask", "newSession", "archivedToggle", "ideas", "rules", "jobs", "account", "spec", "repo", "send", "stop", "changes", "prLink", "modelRoute"])
    assert.ok(tag(id), id);
  const js = read("coding.js");
  for (const [, id] of js.matchAll(/(?:\$|click|openForm)\("([\w-]+)"/g)) assert.ok(tag(id), id);
  assert.match(html, /<a class="rail-row account" id="account" href="\/vibe\/settings\.html">/);
  assert.match(read("settings.html"), /data-opens="help-entry"/);
  assert.match(read("settings.html"), /data-section="setup"/);
  assert.match(read("settings.html"), /id="coreSetup"/);
  assert.doesNotMatch(read("coding.html"), /data-extra/);
  assert.doesNotMatch(read("settings.html"), /id="sendMode"|license key|redemption/i);
});

test("the focused UI always shows the resolved model of the selected task", async () => {
  const html = read("coding.html"), css = read("coding.css"), js = read("coding.js");
  // Neither the line nor the section around it is hidden with the extra controls.
  assert.match(html, /<section class="chat">\s*<small id="modelRoute" class="cmeta" hidden><\/small>/);
  assert.match(css, /\n#modelRoute \{[^}]*overflow-wrap: anywhere/);
  assert.doesNotMatch(css, /#modelRoute[^{]*\{[^}]*(display:|nowrap|ellipsis)/);

  const nodes = {}, jobs = {};
  const $ = id => nodes[id] ??= { hidden: true, textContent: "", children: [], replaceChildren(...items) { if (!items.length) this.textContent = ""; }, reset() {} };
  const nothing = () => {}, label = lang => (key, values) => t("coding." + key, lang, values);
  const context = { $, state: { jobs: [] }, page: "work", selected: "", inspection: 0, inspected: undefined, shownJob: {}, offline: false, opening: undefined, isCopy: () => false,
    minimal: true, blocked: new Set(), taskActions: {}, api: async path => jobs[path.slice(5)], c: label("en"), node: nothing, statusText: job => job.status,
    titleOf: job => job.task_id, workTypes: [], pick: nothing, showPull: nothing, taskButton: nothing, button: nothing, showActivity: nothing, showOutput: nothing,
    showHistory: nothing, showQueue: nothing, updateComposer: nothing, selectionChanged: nothing, changed: () => true, uploads: undefined, places: new Map(), endTime: nothing };
  const part = pattern => js.match(pattern)[0];
  runInNewContext([part(/const join = .*\n/), part(/const routeText = .*\n/), part(/function modelText[\s\S]*?\n\}\n/), part(/function clearJob[\s\S]*?\n\}\n/),
    part(/async function inspect\(\)[\s\S]*?\n\}\n/)].join(""), context);
  const show = async (job, lang = "en") => {
    context.c = label(lang);
    context.selected = job ? "job" : "";
    context.shownJob = job ? context.shownJob : {};
    jobs.job = { task_id: "job", status: "running", ...job };
    await context.inspect();
    return nodes.modelRoute.hidden ? null : nodes.modelRoute.textContent;
  };
  const resolved = { model: "sonnet", family: "claude", speed: "standard" };
  assert.equal(await show({ resolved }), "Model: sonnet · claude · standard");
  assert.equal(await show({ provider: "anthropic", model: "auto", resolved }), "Model: anthropic / sonnet · claude · standard");
  assert.equal(await show({ result_provider: "anthropic", result_model: "sonnet", resolved }, "es"), "Modelo: anthropic / sonnet · claude · standard");
  // A fallback shows both the model that ran and the route.
  assert.equal(await show({ provider: "anthropic", result_provider: "local", result_model: "qwen", resolved }), "Model: local / qwen · sonnet · claude · standard");
  assert.equal(await show({ provider: "anthropic", model: "opus" }), "Model: anthropic / opus");
  assert.equal(await show({}), null);
  await show({ resolved });
  assert.equal(await show(null), null);
  assert.equal(nodes.modelRoute.textContent, "");
});

test("the composer sends a message while a task runs and Core's setting decides how", () => {
  const html = read("coding.html"), js = read("coding.js");
  assert.match(html, /<ol id="queued" data-aria-label="coding.message_queue" hidden>/);
  assert.doesNotMatch(html, /id="sendMode"/);
  const part = pattern => js.match(pattern)[0];
  const nodes = {}, $ = id => nodes[id] ??= { value: "", hidden: false, style: {} };
  const context = { $, selected: "a", inspected: undefined, attachments: [], CSS: { supports: () => true }, c: key => key, showRepos() {}, showModel() {} };
  runInNewContext(part(/function replyTo\(\)[\s\S]*?\n\}\n/) + part(/function updateComposer\(\)[\s\S]*?\n\}\n/), context);
  const shown = (status, text = "", extra = {}) => {
    context.inspected = { task_id: "a", status, ...extra };
    $("spec").value = text;
    context.updateComposer();
    return ["send", "stop"].filter(id => !nodes[id].hidden).join(" ");
  };
  assert.equal(shown("running"), "stop");
  assert.equal(shown("running", "Hi"), "send");
  assert.deepEqual([nodes.send.ariaLabel, context.replyTo()], ["send", "message"]);
  for (const [status, kind] of [["needs_human", "answer"], ["waiting", "append"], ["stopped", "message"], ["paused", "message"], ["review", undefined]]) {
    assert.equal(shown(status, "Hi"), "send", status);
    assert.equal(nodes.send.ariaLabel, "send");
    assert.equal(context.replyTo(), kind, status);
  }
  context.attachments = [{}];
  assert.equal(shown("running"), "send", "a file alone can be sent");
  shown("running", "Hi", { archived_at: "2026-01-01" });
  assert.equal(context.replyTo(), undefined);
});

test("a session shows earlier turns, what an interrupted turn had shown and its queue", async () => {
  const js = read("coding.js"), part = pattern => js.match(pattern)[0];
  const node = (tag, props, ...children) => ({ tag, ...props, children: children.filter(child => child !== null && child !== undefined && child !== "") });
  const text = item => typeof item === "string" ? [item] : item.children.flatMap(text);
  for (const lang of ["en", "es"]) {
    const nodes = {}, calls = [];
    const $ = id => nodes[id] ??= { replaceChildren(...items) { this.items = items; } };
    const c = (key, values) => t("coding." + key, lang, values);
    const context = { $, renew: drawAll($), node, c, lang, localeFor: () => lang, uploads: { inline_content_types: ["image/png"] },
      activitySteps, patchFiles, taskFailure, markdown: text => text, shownJob: {}, Infinity, badge: label => node("span", {}, label),
      number: String, diffCard: files => node("section", {}, ...files.map(file => file.name)), select() {}, refresh: async () => {},
      button: (label, task) => ({ ...node("button", {}, label), task }), isCopy: () => false, steering: task => task(),
      api: async (path, body, method = "POST") => { calls.push(method + " " + path); } };
    runInNewContext(part(/const fileSize = [\s\S]*?;\n/) + part(/function fileLinks[\s\S]*?\n\}\n/) + part(/const messageParts = .*\n/) + part(/function showHistory\(job\)[\s\S]*?\n\}\n/) + part(/function showQueue\(job\)[\s\S]*?\n\}\n/) +
      part(/function activityItems[\s\S]*?\n\}\n/) + part(/function activityPart\([\s\S]*?\n\}\n/) + part(/function changeList[\s\S]*?\n\}\n/) +
      part(/function resultParts[\s\S]*?\n\}\n/) + part(/const total = .*\n/) + part(/function reportParts[\s\S]*?\n\}\n/), context);
    const events = Array.from({ length: 20 }, (_, index) => ({ type: "message", summary: "Step " + index + " is done." }));
    context.showHistory({ chat_history: [
      { task_id: "a", status: "finished", messages: ["Build a shop"], report: "The shop is ready.", patch: "diff --git a/a.js b/a.js\n@@ -1 +1 @@\n-a\n+b" },
      { task_id: "b", status: "interrupted", messages: ["Add a cart"], events },
      { task_id: "b", status: "stopped", messages: ["Use blue"], events: [], question: "Which blue?" },
    ] });
    const [first, second, third] = nodes.history.items.map(text);
    assert.deepEqual(first, ["Build a shop", "The shop is ready.", t("coding.show_changes", lang, { added: "1", removed: "1" }), "a.js"]);
    // Every message of the interrupted turn stays, not only the latest steps.
    for (const event of events) assert.ok(second.includes(event.summary));
    assert.equal(second.at(-1), t("coding.interrupted", lang));
    assert.deepEqual(third, ["Use blue", "Which blue?", t("coding.status.stopped", lang)]);
    context.showHistory({ chat_history: [{ task_id: "a", status: "finished", messages: ["See this", "Thanks"], attachments: [[
      { name: "plan.png", content_type: "image/png", size_bytes: 2048, download_url: "/api/attachments/1" }], []] }] });
    const links = nodes.history.items[0].children.filter(item => item.className === "files").flatMap(item => item.children);
    assert.deepEqual(links.map(link => [link.href, link.download, link.children[0].src]), [["/api/attachments/1", "plan.png", "/api/attachments/1?inline=1"]]);
    const { items } = nodes.history;
    context.showHistory({});
    assert.notEqual(nodes.history.items, items);

    const queue = [{ id: "1", text: "One", failed: null }, { id: "2", text: "Two", failed: null }, { id: "3", text: "Three", failed: "forbidden" }];
    context.showQueue({ task_id: "b", status: "running", chat_queue: queue });
    assert.equal(nodes.queued.hidden, false);
    assert.deepEqual(nodes.queued.items.map(item => text(item)), [["next_up", "One"], ["queued", "Two"], ["not_sent", "Three"]]
      .map(([label, message]) => [c(label), message, c("steer"), c("remove")]));
    const [, , steer, remove] = nodes.queued.items[0].children;
    assert.equal(steer.ariaLabel, c("steer") + ": One");
    await steer.task();
    await remove.task();
    assert.deepEqual(calls, ["POST jobs/b/messages/1/steer", "DELETE jobs/b/messages/1"]);
    context.showQueue({ task_id: "b", status: "stopped", chat_queue: queue.slice(0, 1) });
    assert.equal(text(nodes.queued.items[0])[2], c("send_now"));
    context.showQueue({ task_id: "b", status: "running", archived_at: "2026-01-01", chat_queue: queue.slice(0, 1) });
    assert.deepEqual(text(nodes.queued.items[0]), [c("next_up"), "One"]);
    context.showQueue({ task_id: "b", status: "running" });
    assert.equal(nodes.queued.hidden, true);
  }
});

test("the page follows a queued message into the next turn", () => {
  const js = read("coding.js");
  assert.match(js, /if \(!job\.chat_next\) shownJob\.latest = true;/);
  assert.match(js, /shownJob\.latest && state\.jobs\.some\(item => item\.task_id === job\.chat_next\)\) return carry\(job\.chat_next\), select\(job\.chat_next\);/);
  assert.doesNotMatch(read("settings.html"), /id="sendMode"/);
  assert.doesNotMatch(read("settings.js"), /chat_send_mode|loadSendMode/);
  assert.match(js, /kind: "code", work_type: "auto"/);
  assert.match(js, /strategy: "squash"/);
  assert.match(js, /c\("open_pr"\)/);
  assert.doesNotMatch(js, /pr_link|technical_details/);
});

test("questions open the shared dialog, not the browser's own", () => {
  for (const file of readdirSync(new URL("../website/public/vibe/", import.meta.url)).filter(name => /\.m?js$/.test(name) && name !== "blasto-ui.js"))
    assert.doesNotMatch(read(file), /(?<![\w.])(?:window\.)?(?:confirm|prompt|alert)\(/, file);
  // The pages' own dialog size and button colors must not apply to the shared dialog, or its red button turns gray.
  assert.match(read("settings.css"), /body\.settings-app :where\(button:not\(\.blasto-dialog \*\)/);
  assert.match(read("coding.css"), /dialog:not\([^)]*\.blasto-dialog/);
});

test("Settings sends machines to Blasto Core, also from older links", async () => {
  const settings = read("settings.js"), html = read("settings.html");
  assert.match(html, /<a class="sitem" id="coreMachines" href="https:\/\/core\.blasto\.dev\/#machines"/);
  assert.doesNotMatch(settings + html, /nodes\/|machineDialog|machineList|Blasto-Node-/);
  const code = settings.match(/async function coreAddress[\s\S]*?(?=\nasync function workspaceApi)/)[0];
  const core = web_url => ({ switcher: { entitled_apps: [{ id: "vibe", web_url: "https://vibe.example.org" }, { id: "core", web_url }] } });
  for (const [answer, home] of [[core("https://core.example.org/"), "https://core.example.org"],
    [core("javascript:alert(1)"), "https://core.blasto.dev"], [{ error: "UNAUTHORIZED" }, "https://core.blasto.dev"], [null, "https://core.blasto.dev"]]) {
    for (const hash of ["#machines", "#members", ""]) {
      const link = {}, visited = [];
      const context = { document: { querySelector: id => id === "#coreMachines" ? link : null },
        location: { hash, replace: url => visited.push(url) }, defaultCoreHome: () => "https://core.blasto.dev",
        fetch: async () => ({ json: async () => answer }) };
      runInNewContext(code, context);
      await context.linkCore();
      await context.openMachines();
      assert.equal(link.href, home + "/#machines");
      assert.deepEqual(visited, hash === "#machines" ? [home + "/#machines"] : []);
    }
  }
});

test("one responsive layout: a rail on wide screens, a drawer on phones and tablets", () => {
  const html = read("coding.html"), css = read("coding.css");
  assert.match(html, /name="viewport" content="[^"]*viewport-fit=cover/);
  assert.match(css, /--column: 800px;\s*--rail: 264px;/);
  assert.match(css, /height: 100dvh; min-height: 0; padding: 0; overflow: hidden;/);
  assert.match(css, /\n\.rail \{\s*position: fixed;[^}]*width: min\(304px, 84vw\)[^}]*visibility: hidden;/);
  assert.match(css, /@media \(min-width: 1024px\) \{\s*\.rail \{[^}]*position: relative; width: var\(--rail\)[^}]*z-index: auto;[^}]*visibility: visible/);
  assert.match(css, /\.comp \.send \{[^}]*place-content: center;[^}]*margin-left: auto;/);
  assert.match(css, /\.compwrap \{[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(css, /#spec \{[^}]*font-size: 16px;[^}]*field-sizing: content/);
  for (const selector of ["\\.rail-row", "\\.job button", "\\.repo-pill", "\\.comp \\.send"])
    assert.match(css, new RegExp(`\\n${selector} \\{[^}]*min-height: 44px`), selector);

  const source = read("coding.js").match(/const wide = matchMedia[\s\S]*?\nshowRail\(.*\n/)[0];
  for (const [matches, saved, open] of [[true, null, true], [true, "closed", false], [false, null, false], [false, "open", false]]) {
    const names = new Set(), store = { rail: saved }, focused = [], nodes = {};
    const $ = id => nodes[id] ??= { setAttribute(key, value) { this[key] = value; }, focus() { focused.push(id); }, addEventListener() {} };
    const main = {}, pill = {}, wide = { matches, addEventListener(name, change) { this.change = change; } };
    const classList = { contains: name => names.has(name), toggle(name, on) { names[on ? "add" : "delete"](name); } };
    runInNewContext(source, { $, matchMedia: query => { assert.equal(query, "(min-width: 1024px)"); return wide; },
      document: { body: { classList }, querySelector: () => main }, all: () => [pill],
      stored: key => store[key], remember: (key, value) => { store[key] = value; } });
    assert.equal(nodes.railToggle["aria-expanded"], open);
    assert.equal(Boolean(main.inert), false);
    nodes.railToggle.onclick();
    assert.equal(nodes.railToggle["aria-expanded"], !open);
    if (matches) {
      assert.equal(names.has("rail-closed"), open);
      assert.equal(store.rail, open ? "closed" : "open");
      assert.equal(main.inert, false);
      // Rotating a tablet to portrait never leaves the drawer open.
      wide.matches = false;
      wide.change();
      assert.equal(nodes.railToggle["aria-expanded"], false);
    } else {
      assert.ok(names.has("rail-open") && main.inert && pill.inert);
      assert.deepEqual(focused, ["newTask"]);
      assert.equal(store.rail, saved);
      nodes.scrim.onclick();
      assert.ok(!names.has("rail-open") && !main.inert && !pill.inert);
      assert.deepEqual(focused, ["newTask", "railToggle"]);
    }
  }
});

test("changes split into files with counts and new line numbers", () => {
  const patch = ["diff --git a/src/a.js b/src/a.js", "index 1..2 100644", "--- a/src/a.js", "+++ b/src/a.js", "@@ -4,3 +4,4 @@ function a() {",
    " one", "-two", "+2", "+--- not a header", " three", "@@ -20 +21 @@", "-x", "+y", "\\ No newline at end of file",
    "diff --git a/old.md b/old.md", "deleted file mode 100644", "--- a/old.md", "+++ /dev/null", "@@ -1 +0,0 @@", "-gone",
    "diff --git a/b.txt b/c.txt", "similarity index 100%", "rename from b.txt", "rename to c.txt", ""].join("\n");
  const files = patchFiles(patch);
  assert.deepEqual(files.map(({ name, added, removed }) => [name, added, removed]), [["src/a.js", 3, 2], ["old.md", 0, 1], ["c.txt", 0, 0]]);
  assert.deepEqual(files[0].lines, [
    { kind: "same", number: 4, text: "one" }, { kind: "del", number: 0, text: "two" }, { kind: "add", number: 5, text: "2" },
    { kind: "add", number: 6, text: "--- not a header" }, { kind: "same", number: 7, text: "three" },
    { kind: "hunk", number: 0, text: "" }, { kind: "del", number: 0, text: "x" }, { kind: "add", number: 21, text: "y" },
    { kind: "mode", number: 0, text: "\\ No newline at end of file" }]);
  assert.deepEqual(patchFiles("+a\n-b").map(({ added, removed }) => [added, removed]), [[1, 1]]);
  for (const empty of [undefined, null, ""]) assert.deepEqual(patchFiles(empty), []);
});

test("changes keep file mode lines, alone or next to an edit", () => {
  const modes = ["old mode 100644", "new mode 100755"], kept = modes.map(text => ({ kind: "mode", number: 0, text }));
  const only = ["diff --git a/run.sh b/run.sh", ...modes];
  assert.deepEqual(patchFiles(only.join("\n")), [{ name: "run.sh", added: 0, removed: 0, lines: kept }]);
  const edited = [...only, "index 1..2", "--- a/run.sh", "+++ b/run.sh", "@@ -1 +1 @@", "-a", "+b"];
  assert.deepEqual(patchFiles([...edited, ...only].join("\n")), [
    { name: "run.sh", added: 1, removed: 1, lines: [...kept, { kind: "del", number: 0, text: "a" }, { kind: "add", number: 1, text: "b" }] },
    { name: "run.sh", added: 0, removed: 0, lines: kept }]);
});

test("changes keep the source path of renamed and copied files, alone or next to an edit", () => {
  const moved = verb => [`${verb} from src/old name.js`, `${verb} to lib/new name.js`];
  const kept = verb => moved(verb).map(text => ({ kind: "mode", number: 0, text }));
  const only = (verb, score = 100) => ["diff --git a/src/old name.js b/lib/new name.js", `similarity index ${score}%`, ...moved(verb)];
  for (const verb of ["rename", "copy"]) {
    const alone = { name: "lib/new name.js", added: 0, removed: 0, lines: kept(verb) };
    assert.deepEqual(patchFiles(only(verb).join("\n")), [alone]);
    const edited = [...only(verb, 80), "index 1..2 100644", "--- a/src/old name.js", "+++ b/lib/new name.js", "@@ -1,2 +1,3 @@", " same", "-a", "+b", "+c"];
    assert.deepEqual(patchFiles([...edited, ...only(verb)].join("\n")), [
      { name: "lib/new name.js", added: 2, removed: 1, lines: [...kept(verb), { kind: "same", number: 1, text: "same" },
        { kind: "del", number: 0, text: "a" }, { kind: "add", number: 2, text: "b" }, { kind: "add", number: 3, text: "c" }] },
      alone]);
  }
});

test("changes keep end-of-file newline markers so adding and removing a final newline differ", () => {
  const marker = { kind: "mode", number: 0, text: "\\ No newline at end of file" };
  const head = ["diff --git a/note.txt b/note.txt", "index 1..2 100644", "--- a/note.txt", "+++ b/note.txt", "@@ -1 +1 @@"];
  const removed = patchFiles([...head, "-hello", marker.text, "+hello", ""].join("\n"));
  const added = patchFiles([...head, "-hello", "+hello", marker.text, ""].join("\n"));
  assert.deepEqual(removed[0].lines, [{ kind: "del", number: 0, text: "hello" }, marker, { kind: "add", number: 1, text: "hello" }]);
  assert.deepEqual(added[0].lines, [{ kind: "del", number: 0, text: "hello" }, { kind: "add", number: 1, text: "hello" }, marker]);
  assert.notDeepEqual(removed, added);
  assert.deepEqual([added[0].added, added[0].removed], [1, 1]);
  // A marker with no file header still belongs to the fragment it follows.
  assert.deepEqual(patchFiles("+a\n" + marker.text)[0].lines, [{ kind: "add", number: 0, text: "a" }, marker]);
});

test("New session keeps the accepted task selected", async () => {
  const js = read("coding.js"), part = pattern => js.match(pattern)[0];
  const source = [/function renderJobs\(\) \{[\s\S]*?\n\}\n/, /function select\(id\) \{[\s\S]*?\n\}\n/,
    /\$\("newTask"\)\.onclick = [\s\S]*?\n\};\n/, /\$\("newSession"\)\.onclick = .*\n/].map(part).join("");
  const nothing = () => {}, job = (task_id, status) => ({ task_id, status, prompt: task_id });
  const nodes = {}, focused = [];
  const $ = id => nodes[id] ??= { value: "", children: [], replaceChildren: nothing, querySelector: () => null,
    setAttribute() {}, focus() { focused.push(id); }, click() { this.onclick(); } };
  const old = [job("question", "needs_human"), { ...job("result", "review"), review: {} }, job("finished", "completed")];
  const context = { $, page: "work", selected: "question", drafting: false, listed: "", shown: old, shownJob: {}, isArchived: item => Boolean(item.archived_at),
    showArchived: false, blocked: new Set(),
    state: { jobs: old }, chatPages: ["work"], document: { body: { dataset: {} } },
    CSS: { escape: String }, titleOf: item => item.task_id,
    sortJobs: jobs => jobs, node: nothing, c: String, statusText: nothing,
    jobRow: nothing, dotOf: nothing, inspect: nothing, selectionChanged: nothing, closeDrawer: nothing, began: {}, startTime: nothing,
    performance: { getEntriesByName: () => [], measure: nothing },
    refresh: nothing, run: (control, task) => task() };
  runInNewContext(source, context);
  nodes.newSession.click();
  assert.deepEqual([context.selected, context.drafting], ["", true]);
  assert.deepEqual(focused, ["spec"]);
  context.renderJobs();
  assert.equal(context.selected, "", "a refresh keeps the draft open");
  context.state = { jobs: [...old, job("queued", "waiting")] };
  context.select("queued");
  context.renderJobs();
  assert.equal(context.selected, "queued");
  assert.ok(context.shown.some(item => item.task_id === "queued"));
});

test("Command+N, Ctrl+N and the keys that also work in a tab start a new session", () => {
  const source = read("coding.js").match(/const mac = \/Mac[\s\S]*?window\.addEventListener\("hashchange", openNew\);\n/)[0];
  const page = ({ platform, installed = false, desktop = false, lang = "en", hash = "" }) => {
    const nodes = {}, listeners = {}, replaced = [], seen = { started: 0, dialog: null };
    const $ = id => nodes[id] ??= { setAttribute(name, value) { this[name] = value; }, click: () => seen.started++ };
    const location = { hash, pathname: "/vibe/", search: "?project=demo" };
    const context = { $, c: key => t("coding." + key, lang), navigator: { platform }, location,
      matchMedia: query => { assert.match(query, /display-mode: standalone/); return { matches: installed }; },
      history: { replaceState: (state, title, url) => { replaced.push(url); location.hash = ""; } },
      window: { ...desktop && { blastoDesktop: {} }, addEventListener: (name, listen) => { listeners[name] = listen; } },
      document: { querySelector: () => seen.dialog, addEventListener: (name, listen) => { listeners[name] = listen; } } };
    runInNewContext(source, context);
    const press = (key, more) => {
      const event = { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, prevented: false, preventDefault() { this.prevented = true; }, ...more };
      const before = seen.started;
      listeners.keydown(event);
      return [event.prevented, seen.started - before];
    };
    return { nodes, listeners, location, replaced, seen, press, openNew: context.openNew };
  };
  const taken = [true, 1], left = [false, 0];
  const apple = page({ platform: "MacIntel" }), pc = page({ platform: "Win32" });
  assert.deepEqual([apple.press("n", { metaKey: true }), apple.press("O", { metaKey: true, shiftKey: true })], [taken, taken]);
  assert.deepEqual([pc.press("n", { ctrlKey: true }), pc.press("N", { ctrlKey: true }), pc.press("O", { ctrlKey: true, shiftKey: true })], [taken, taken, taken]);
  // Control+N moves the cursor on a Mac. Typing, a private window and other keys stay with the browser.
  for (const keys of [{ ctrlKey: true }, {}, { metaKey: true, altKey: true }, { metaKey: true, ctrlKey: true }, { metaKey: true, shiftKey: true }]) assert.deepEqual(apple.press("n", keys), left);
  for (const keys of [{ metaKey: true }, { ctrlKey: true, altKey: true }, { ctrlKey: true, shiftKey: true }]) assert.deepEqual(pc.press("n", keys), left);
  assert.deepEqual(pc.press("o", { ctrlKey: true }), left);
  assert.deepEqual(pc.press("n", { ctrlKey: true, repeat: true }), [true, 0], "A held key starts one session");
  pc.seen.dialog = {};
  assert.deepEqual(pc.press("n", { ctrlKey: true }), left, "An open dialog keeps its answers");

  // The page shows the keys that reach it in this window.
  for (const [options, keys] of [[{ platform: "MacIntel" }, "⇧⌘O"], [{ platform: "MacIntel", installed: true }, "⌘N"], [{ platform: "MacIntel", desktop: true }, "⌘N"],
    [{ platform: "Win32" }, "Ctrl+Shift+O"], [{ platform: "Win32", lang: "es" }, "Ctrl+Mayús+O"], [{ platform: "Linux x86_64", installed: true }, "Ctrl+N"]]) {
    const { nodes } = page(options);
    assert.equal(nodes.newKeys.textContent, keys);
    assert.equal(nodes.newSession.title, t("coding.new_session", options.lang ?? "en") + " (" + keys + ")");
    assert.match(nodes.newTask["aria-keyshortcuts"], options.platform === "MacIntel" ? /^Meta\+N / : /^Control\+N /);
  }
  assert.match(read("coding.html"), /id="newTask"[^>]*>.*<kbd id="newKeys" aria-hidden="true"><\/kbd><\/button>/);

  // The desktop app opens #new. The address loses it, so a reload does not start another session.
  const linked = page({ platform: "MacIntel", hash: "#new" });
  linked.openNew();
  assert.deepEqual([linked.seen.started, linked.replaced], [1, ["/vibe/?project=demo"]]);
  linked.location.hash = "#help/docs";
  linked.listeners.hashchange();
  assert.equal(linked.seen.started, 1);
  linked.location.hash = "#new";
  linked.listeners.hashchange();
  assert.equal(linked.seen.started, 2);
  linked.seen.dialog = {};
  linked.location.hash = "#new";
  linked.listeners.hashchange();
  assert.deepEqual([linked.seen.started, linked.location.hash], [2, ""]);
});

test("sessions sort by recently active", () => {
  const js = read("coding.js"), html = read("coding.html");
  const source = js.match(/function sortJobs\(jobs\) \{[\s\S]*?\n\}\n/)[0];
  const jobs = [
    { task_id: "1", title: "banana", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-09T00:00:00Z" },
    { task_id: "2", title: "Cherry", created_at: "2026-01-03T00:00:00Z", updated_at: null },
    { task_id: "3", prompt: "Apple\nsecond line", created_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-04T00:00:00Z" },
    { task_id: "4", title: "date 10" },
    { task_id: "5", title: "Date 9" },
  ];
  const context = {};
  runInNewContext(source + "\nglobalThis.sorted = sortJobs;", context);
  assert.equal(context.sorted(jobs).map(job => job.task_id).join(""), "13254");
  assert.equal(jobs.map(job => job.task_id).join(""), "12345", "sorting leaves the loaded list alone");
  assert.match(js, /shown = sortJobs\(state\.jobs\.filter/);
  assert.doesNotMatch(html, /id="sort"/);
});

test("every place that shows assistant text formats it, and typed text stays as typed", () => {
  const js = read("coding.js"), help = read("help.mjs"), css = read("help.css");
  for (const source of [js, help]) assert.match(source, /import \{ [^}]*\bmarkdown\b[^}]*\} from "\.\/ui\.mjs";/);
  for (const call of ["markdown(text)", "markdown(turn.question)", "markdown(job.report)", "markdown([question.question, question.context]"])
    assert.ok(js.includes(call), call);
  assert.match(js, /node\("p", \{ className: "you" \}, text\)/);
  assert.match(help, /message\.role === "assistant" \? markdown\(message\.content\) : element\("p", message\.content\)/);
  assert.match(read("ui.css"), /\.blasto-md :is\(p, li\) \{ white-space: pre-line \}/);
  assert.doesNotMatch(css, /\n\.blasto-md/);
  for (const page of ["index.html", "settings.html", "setup.html", "coding.html"]) assert.match(read(page), /help\.css/, page);
  // On these pages only the shared renderer's result is ever read as HTML.
  const writes = /.*(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write).*/g;
  for (const file of ["coding.js", "help.mjs", "ui.mjs"])
    for (const [line] of read(file).matchAll(writes)) assert.match(line, /^  box\.innerHTML = ui\.renderMarkdown\(text\)/, file);
});

test("Idea Generator and Planning Worksheet stay reachable from Coding", () => {
  const rail = read("coding.html").match(/<aside class="rail"[\s\S]*?<\/aside>/)[0];
  assert.match(rail, /id="ideas" href="\/vibe\/idea-generator\.html"[\s\S]*?data-copy="idea\.nav"/);
  for (const page of ["coding.html", "settings.html", "index.html"])
    assert.match(read(page).match(/<div class="app-actions">[\s\S]*?<\/div>/)[0], /href="\/vibe\/idea-generator\.html" data-copy="idea\.nav"/, page);
  assert.match(read("idea-generator.html").match(/<header[\s\S]*?<\/header>/)[0], /href="\/vibe\/" data-copy="coding\.title"/);
  assert.equal(t("idea.nav", "en"), "Idea Generator & Planning Worksheet");
  assert.equal(t("idea.nav", "es"), "Generador de ideas y hoja de planificación");
  assert.match(read("../../../ai/vibe-server.mjs"), /\["\/vibe\/idea-generator\.html", "text\/html"\]/);
  assert.match(read("../../../ai/vibe-server.mjs"), /plain\("ideaArea"/);
  assert.match(read("../../../Dockerfile"), /ai\/idea-generator\.mjs ai\/worksheets\.mjs/);
  for (const file of ["ai/idea-generator.mjs", "ai/worksheets.mjs", "website/public/vibe/idea-generator.html",
    "website/public/vibe/idea-generator.js", "website/public/vibe/interview.js", "website/public/vibe/worksheet.js"])
    assert.match(read("../../../.dockerignore"), new RegExp("!" + file.replaceAll(".", "\\.") + "$", "m"), file);
  assert.match(read("../../../ai/idea-generator.mjs"), /staticDir = staticDirectory\(\)/);
  assert.match(read("../../../ai/idea-generator.mjs"), /endsWith\("idea-generator\.mjs"\)/);
  assert.match(read("idea-generator.js"), /has\("idea_generator"\)/);
  // After a save the recommended mark of the stack choice follows the advice, and the selection is left alone.
  assert.match(read("idea-generator.js"), /for \(const item of form\.querySelectorAll\("#field-language option"\)\) \{[\s\S]{0,160}item\.textContent = choiceText\(option\);/);
  const preview = JSON.parse(read("idea-preview.js").match(/const catalogs = (\{[\s\S]*?\n\});/)[1]);
  assert.equal(preview.en["coding.title"], "Coding");
  assert.equal(preview.es["coding.title"], "Programación");
});

test("the rules board opens from the coding rail and shows only what the server decided", async () => {
  const rail = read("coding.html").match(/<aside class="rail"[\s\S]*?<\/aside>/)[0];
  assert.match(rail, /id="rules" href="\/vibe\/rules\.html"[\s\S]*?data-copy="rules\.title"/);
  const page = read("rules.html");
  assert.match(page, /<html data-module="vibe" data-vibe-minimal lang="en"[ >]/);
  assert.match(page, /rel="icon" type="image\/svg\+xml" href="\/vibe\/repo-icons\/vibe\.svg"/);
  assert.match(page.match(/<header[\s\S]*?<\/header>/)[0], /href="\/vibe\/" data-copy="coding\.title"/);
  // Both pages hand the project of the page to each other, so the board never falls back to a stored one.
  assert.match(read("coding.js"), /\$\("rules"\)\.href \+= "\?project=" \+ encodeURIComponent\(project\);/);
  assert.match(page, /<a id="back"[^>]*href="\/vibe\/"/);
  assert.match(read("rules.js"), /\$\("back"\)\.href \+= "\?project=" \+ encodeURIComponent\(project\);/);
  assert.match(read("rules.js"), /const project = params\.get\("project"\) \|\| stored\(\) \|\| "default";/);
  for (const file of ["rules.html", "rules.css", "rules.js", "rules-view.mjs"])
    assert.match(read("../../../ai/vibe-server.mjs"), new RegExp('"/vibe/' + file.replace(".", "\\.") + '"'), file);
  // An answer for a repository that is no longer the chosen one is dropped, and so is its error.
  assert.match(read("rules.js"), /const turn = \+\+asked;[\s\S]*?await read\("rules"[^\n]*\n\s*if \(turn !== asked\) return;/);
  // The board of one repository never stays under the name of another. It goes when another
  // repository is chosen and when the chosen one cannot be read.
  assert.match(read("rules.js"), /const turn = \+\+asked;\s*if \(repo !== shown\) show\(blank\(""\)\);/);
  assert.match(read("rules.js"), /catch \(error\) \{\s*if \(turn !== asked\) return;\s*show\(blank\(error\.message\)\);\s*shown = undefined;/);
  // Repository text reaches the page as text only.
  for (const file of ["rules.js", "rules-view.mjs"]) assert.doesNotMatch(read(file), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, file);
  // The page never compares an expected answer with an actual one. The server decides each status.
  assert.doesNotMatch(read("rules-view.mjs"), /expected\)? [!=]==|actual\)? [!=]==|[!=]== (?:shown\()?(?:example\.expected|target\.actual)/);

  const { boardView, inputsText } = await import("../website/public/vibe/rules-view.mjs");
  assert.equal(inputsText({ guests: 3, note: "vip" }), "guests 3, note vip");
  const create = (tag, text, className) => ({ tag, text, className, dataset: {}, children: [], append(...items) { this.children.push(...items); } });
  const words = item => typeof item === "string" ? item : [item.text, ...item.children.map(words)].filter(Boolean).join(" | ");
  const board = { status: "ready", repo: "team/sample", language_advice: { recommended: "blasto", reason: "already_blasto" },
    summary: { passed: 1, failed: 1, stale: 0, unchecked: 0, questions: 1, rules: 1 }, skipped: 2, unreadable: ["spec/broken.blastospec"],
    operations: [{ operation: "room.seats.v1", file: "spec/room.blastospec", revision: 1, purpose: "Seats left.", more_examples: 3,
      reports: [{ file: "spec/room-python.json", target: "python", current: true }],
      examples: [{ id: "start", rule: "<b>All five seats are free.</b>", inputs: { guests: 0 }, expected: 5, status: "passed", targets: [{ target: "python", status: "passed", actual: 5 }] },
        { id: "two", rule: "", inputs: { guests: 2 }, expected: 3, status: "failed", targets: [{ target: "python", status: "failed", actual: 2 }, { target: "swift", status: "stale" }] }],
      questions: [{ file: "spec/room-full.json", current: false, scenario: "full", inputs: { guests: 5 }, question: "What when it is full?" }] }],
    services: [{ file: "spec/service.blastospec", service: "class-api", left_out: 4, invariants: [{ id: "private", severity: "should", rule: "Keep orders private." }] }] };
  for (const language of ["en", "es"]) {
    const copy = (key, values) => t(key, language, values);
    const view = boardView(board, copy, create);
    assert.equal(view.status, "");
    assert.equal(view.advice, t("idea.advice.already_blasto", language));
    assert.deepEqual(view.summary.map(words), ["passed", "failed", "stale", "unchecked"].map(name => board.summary[name] + " | " + t("rules.status." + name, language))
      .concat(["1 | " + t("rules.questions", language), "1 | " + t("rules.rules", language)]));
    const [operation, service] = view.cards.map(words);
    // Markup in a rule stays plain text.
    assert.ok(operation.includes(t("rules.status.passed", language) + " | <b>All five seats are free.</b>"), operation);
    assert.ok(operation.includes(t("rules.case", language, { inputs: "guests 0", expected: "5" })));
    // An example without rule text shows its ID. A failed target shows the answer it gave.
    assert.ok(operation.includes(t("rules.status.failed", language) + " | two | "));
    assert.ok(operation.includes(t("rules.answered", language, { target: "python", actual: "2" })));
    assert.ok(operation.includes("swift: " + t("rules.status.stale", language)));
    assert.ok(operation.includes(t("rules.more", language, { count: 3 })));
    assert.ok(operation.includes(t("rules.status.question", language) + " | What when it is full? | " + t("rules.for", language, { inputs: "guests 5" }) + " | " + t("rules.old_question", language)));
    assert.equal(operation.includes(t("rules.no_report", language)), false);
    assert.ok(service.includes(t("rules.severity.should", language) + " | Keep orders private. | private"));
    assert.ok(service.includes(t("rules.left_out", language, { count: 4 })));
    assert.deepEqual(view.notes.map(words), [t("rules.skipped", language, { count: 2 }), t("rules.unreadable", language, { files: "spec/broken.blastospec" })]);
    // The three states without a board say what to do next.
    assert.equal(boardView({ status: "unknown", repo: "team/sample" }, copy, create).status, t("rules.unknown", language));
    assert.equal(boardView({ status: "unknown", repo: "" }, copy, create).status, t("rules.no_repo", language));
    // A repository that could not be listed whole is never said to have no spec, and a board of it says that rules may be missing.
    const cut = boardView({ status: "empty", repo: "team/sample", operations: [], services: [], partial: true }, copy, create);
    assert.equal(cut.status, t("rules.partial", language));
    assert.deepEqual(boardView({ ...board, partial: true, skipped: 0, unreadable: [] }, copy, create).notes.map(note => note.text), [t("rules.partial", language)]);
    assert.deepEqual(boardView({ ...board, partial: false, skipped: 0, unreadable: [] }, copy, create).notes, []);
    assert.equal(boardView({ ...board, partial: true, skipped: 2, unreadable: [] }, copy, create).notes.length, 1);
    const empty = boardView({ status: "empty", repo: "team/sample", operations: [], services: [] }, copy, create);
    assert.deepEqual([empty.status, empty.summary, empty.cards], [t("rules.empty", language), [], []]);

    // The hidden vault shows only when the server opened it. Its controls show only to an account that may write.
    assert.equal(operation.includes(t("rules.vault.title", language)), false);
    const all = item => typeof item === "string" ? [] : [item, ...item.children.flatMap(all)];
    const withVault = { ...board, vault: true, summary: { ...board.summary, hidden: 2 }, operations: [{ ...board.operations[0],
      inputs: { guests: { min: 0, max: 5 }, note: { min: 1, max: 9 } }, output: { min: 0, max: 5 },
      hidden: [{ id: "h1", operation: "room.seats.v1", inputs: { guests: 3, note: 1 }, expected: 2, note: "<i>A guide takes a seat.</i>", status: "failed" },
        { id: "h2", operation: "room.seats.v1", inputs: { guests: 4, note: 1 }, expected: 1, status: "unchecked" }] }] };
    const reader = boardView(withVault, copy, create);
    assert.equal(words(reader.summary.at(-1)), "2 | " + t("rules.hidden", language));
    const read = words(reader.cards[0]);
    assert.ok(read.includes(t("rules.vault.title", language) + " | " + t("rules.vault.help", language)));
    assert.ok(read.includes(t("rules.status.failed", language) + " | " + t("rules.case", language, { inputs: "guests 3, note 1", expected: "2" }) + " | <i>A guide takes a seat.</i>"));
    assert.deepEqual(all(reader.cards[0]).filter(item => ["form", "button", "input"].includes(item.tag)), []);
    const parts = all(boardView(withVault, copy, create, true).cards[0]);
    assert.deepEqual(parts.filter(item => item.dataset.remove).map(item => [item.tag, item.type, item.text, item.dataset.remove]),
      [["button", "button", t("rules.vault.remove", language), "h1"], ["button", "button", t("rules.vault.remove", language), "h2"]]);
    const [form] = parts.filter(item => item.tag === "form" && item.dataset.operation);
    assert.equal(form.dataset.operation, "room.seats.v1");
    // One whole number for each input of the spec, within its range. An input may be named like another field.
    assert.deepEqual(all(form).filter(item => item.tag === "input").map(item => [item.name, item.type, item.dataset.input, item.min, item.max, item.required]),
      [["in.guests", "number", "guests", 0, 5, true], ["in.note", "number", "note", 1, 9, true], ["expected", "number", undefined, 0, 5, true],
        ["note", "text", undefined, undefined, undefined, undefined]]);
    assert.deepEqual(all(form).filter(item => item.tag === "button").map(item => [item.type, item.text]), [["submit", t("rules.vault.add", language)]]);
    // Without hidden examples the section says so. An operation without named inputs has no form.
    const bare = all(boardView({ ...withVault, operations: [{ ...withVault.operations[0], hidden: [], inputs: undefined }] }, copy, create, true).cards[0]);
    assert.ok(bare.some(item => item.text === t("rules.vault.none", language)));
    assert.deepEqual(bare.filter(item => item.tag === "form" && item.dataset.operation), []);
  }
  // The page asks the server for every change and for whether this account may write.
  assert.match(read("rules.js"), /read\("status"\)/);
  assert.match(read("rules.js"), /read\("vault", \{ operation: form\.dataset\.operation, inputs, expected, /);
  assert.match(read("rules.js"), /read\("vault\/" \+ remove \+ "\/delete", \{\}\)/);
});

test("the board asks about cases without an example and takes the answer", async () => {
  const { boardView } = await import("../website/public/vibe/rules-view.mjs");
  const create = (tag, text, className) => ({ tag, text, className, dataset: {}, children: [], append(...items) { this.children.push(...items); } });
  const all = item => typeof item === "string" ? [] : [item, ...item.children.flatMap(all)];
  const board = { status: "ready", repo: "team/sample", vault: true, services: [],
    summary: { passed: 0, failed: 0, stale: 0, unchecked: 1, questions: 4, rules: 0, hidden: 0 },
    operations: [{ operation: "room.seats.v1", file: "spec/room.blastospec", revision: 1, more_examples: 0, reports: [{}], examples: [], hidden: [],
      inputs: { guests: { min: 0, max: 5 } }, output: { min: 0, max: 5 },
      questions: [{ file: "spec/room-open.json", current: true, scenario: "full", inputs: { guests: 5 }, question: "What when it is full?" },
        { file: "spec/room-odd.json", current: true, scenario: "odd", inputs: "many", question: "What about a crowd?" }],
      missing: [{ kind: "lowest", inputs: { guests: 0 } }, { kind: "edge", inputs: { guests: 3 } }] }] };
  for (const language of ["en", "es"]) {
    const copy = (key, values) => t(key, language, values);
    const reader = all(boardView(board, copy, create).cards[0]);
    // Everybody sees the questions. Only an account that may write can answer them.
    for (const kind of ["lowest", "edge"]) assert.ok(reader.some(item => item.text === t("rules.missing." + kind, language)), kind);
    assert.ok(reader.some(item => item.text === t("rules.for", language, { inputs: "guests 0" })));
    assert.deepEqual(reader.filter(item => item.tag === "form"), []);
    const forms = all(boardView(board, copy, create, true).cards[0]).filter(item => item.dataset.answer);
    // A question of the repository whose inputs are not a record cannot be answered here.
    assert.deepEqual(forms.map(form => [form.tag, form.dataset.answer, form.dataset.inputs]),
      [["form", "room.seats.v1", '{"guests":5}'], ["form", "room.seats.v1", '{"guests":0}'], ["form", "room.seats.v1", '{"guests":3}']]);
    assert.deepEqual(all(forms[0]).filter(item => item.tag === "input").map(item => [item.name, item.type, item.min, item.max, item.required, item.maxLength]),
      [["expected", "number", 0, 5, true, undefined], ["rule", "text", undefined, undefined, undefined, 200]]);
    assert.deepEqual(all(forms[0]).filter(item => item.tag === "button").map(item => [item.type, item.name, item.value, item.text]),
      [["submit", "to", "hidden", t("rules.answer.hidden", language)], ["submit", "to", "spec", t("rules.answer.spec", language)]]);
    // A bot's board has no vault, so it has no answer forms either.
    assert.deepEqual(all(boardView({ ...board, vault: undefined }, copy, create, true).cards[0]).filter(item => item.dataset.answer), []);
  }
  // The page sends the answer where the button says. The server decides whether it is valid.
  assert.match(read("rules.js"), /event\.submitter\?\.value === "spec"/);
  assert.match(read("rules.js"), /read\("examples", \{ repo: \$\("repo"\)\.value, \.\.\.answer, /);
  assert.match(read("rules.js"), /read\("vault", \{ \.\.\.answer, /);
  // One answer is sent once: the form takes no second request while one is under way, and the spec
  // button stays off after a task has started.
  assert.match(read("rules.js"), /if \(form\.dataset\.busy\) return;\s*form\.dataset\.busy = "1";/);
  assert.match(read("rules.js"), /for \(const button of buttons\) button\.disabled = true;/);
  assert.match(read("rules.js"), /finally \{\s*delete form\.dataset\.busy;[^}]*button\.disabled = started && button\.value === "spec";\s*\}/);
});

test("a failed rule can be sent to an agent, and the board and the session say how the fix did", async () => {
  const { boardView, fixesView, fixText } = await import("../website/public/vibe/rules-view.mjs");
  const create = (tag, text, className) => ({ tag, text, className, dataset: {}, children: [], append(...items) { this.children.push(...items); } });
  const all = item => typeof item === "string" ? [] : [item, ...item.children.flatMap(all)];
  const example = (id, status) => ({ id, rule: id, inputs: { guests: 1 }, expected: 1, status, targets: [] });
  const board = { status: "ready", repo: "team/sample", summary: { passed: 1, failed: 1, stale: 1, unchecked: 1, questions: 0, rules: 0 }, services: [],
    operations: [{ operation: "room.seats.v1", file: "spec/room.blastospec", revision: 1, more_examples: 0, reports: [{}], questions: [],
      examples: [example("a", "passed"), example("b", "failed"), example("c", "stale"), example("d", "unchecked")] }] };
  const counts = { visible_passed: 3, visible_failed: 1, hidden_passed: 2, hidden_failed: 4, missing: 5, protected: [], sensitive: [] };
  for (const language of ["en", "es"]) {
    const copy = (key, values) => t(key, language, values);
    // Only a failed example gets the button, and only for an account that may write.
    const buttons = view => all(view.cards[0]).filter(item => item.dataset.fix);
    assert.deepEqual(buttons(boardView(board, copy, create)), []);
    assert.deepEqual(buttons(boardView(board, copy, create, true)).map(item => [item.tag, item.type, item.text, item.dataset.fix, item.dataset.operation]),
      [["button", "button", t("rules.fix.start", language), "b", "room.seats.v1"]]);

    assert.deepEqual(fixesView([], copy, create, "default"), []);
    assert.deepEqual(fixesView(undefined, copy, create, "default"), []);
    const fix = status => ({ task_id: "t-" + status, repo: "team/sample", operation: "room.seats.v1", example: "b", status, ...counts });
    const statuses = ["running", "checked", "hidden_regression", "visible_failed", "protected_changed", "no_report"];
    const [card] = fixesView(statuses.map(fix), copy, create, "my project");
    assert.deepEqual(card.children.slice(0, 2).map(item => item.text), [t("rules.fix.title", language), t("rules.fix.help", language)]);
    const rows = card.children[2].children;
    assert.deepEqual(rows.map(item => item.children[0].dataset.status), ["unchecked", "passed", "failed", "failed", "failed", "failed"]);
    assert.deepEqual(rows.map(item => item.children[2].text), statuses.map(status => t("coding.fix." + status, language, { operation: "room.seats.v1", ...counts })));
    assert.deepEqual(rows.map(item => [item.children[1].text, item.children[3].tag, item.children[3].href, item.children[3].text])[0],
      ["room.seats.v1 · b", "a", "/vibe/?project=my%20project", t("rules.fix.open", language)]);
    // Every count that a sentence names is in it. A change near sign-in or payments adds a warning.
    assert.match(fixText(fix("checked"), copy), /3\D+2\./);
    assert.match(fixText(fix("hidden_regression"), copy), /4\.$/);
    assert.match(fixText(fix("visible_failed"), copy), /1\.$/);
    assert.match(fixText(fix("no_report"), copy), /5\.$/);
    assert.equal(fixText({ ...fix("checked"), sensitive: ["src/auth/login.py"] }, copy),
      t("coding.fix.checked", language, counts) + " " + t("coding.fix.sensitive", language));
  }
  // The pages ask the server. Coding shows the server's verdict on the session and never works one out.
  assert.match(read("rules.js"), /read\("fixes", \{ repo: \$\("repo"\)\.value, operation, example: fix \}\)/);
  assert.match(read("rules.js"), /read\("fixes"\)\.catch/);
  assert.match(read("coding.html"), /<small id="fixCheck" class="cmeta" role="status" hidden><\/small>/);
  assert.match(read("coding.js"), /\$\("fixCheck"\)\.textContent = fix \? c\("fix\." \+ fix\.status, fix\)/);
  assert.doesNotMatch(read("coding.js") + read("rules-view.mjs") + read("rules.js"), /blasto-report|hidden_failed [><=]|_failed >/);
  // Check again reads the fixes again too, so a task that ended shows its verdict without a reload.
  assert.match(read("rules.js"), /\$\("pick"\)\.onsubmit = event => \{\s*event\.preventDefault\(\);\s*open\(\$\("repo"\)\.value\);[^}]*showFixes\(\);\s*\};/);
});

test("the image build can read every module and Idea Generator file that it needs", () => {
  const allowed = new Set(read("../../../.dockerignore").split("\n"));
  const modules = read("../../../Dockerfile").match(/\b(?:ai|blasto)\/[\w-]+\.mjs/g);
  const pages = read("../../../ai/vibe-server.mjs").match(/\/vibe\/(?:idea-|interview|worksheet|rules)[\w.-]+/g).map(path => "website/public" + path);
  for (const path of [...modules, ...pages]) assert.ok(allowed.has("!" + path), path);
});

test("Vibe pages, styles and copy contain no long dashes", () => {
  for (const file of [...readdirSync(web).filter(file => /\.(html|css|m?js)$/.test(file) && !/^(blasto-ui|theme-head)\./.test(file)), "locales/en.json", "locales/es.json"])
    assert.doesNotMatch(read(file), /\u2014|&mdash;|\\u2014/i, file);
});

test("a session dot spins only while a worker can do the work", () => {
  const source = read("coding.js").match(/function canWork\(job\) \{[\s\S]*?\n\}\n[\s\S]*?function dotOf\(job\) \{[\s\S]*?\n\}\n/)[0];
  const context = { Date, state: { nodes: [{ revoked: true, status: "online" }, { status: "offline" }] }, sessionPulls: () => [] };
  runInNewContext(source, context);
  const past = new Date(0).toISOString(), future = new Date(Date.now() + 60000).toISOString();
  assert.equal(context.dotOf({ status: "running", lease_expires_at: past }), "yellow");
  assert.equal(context.dotOf({ status: "running", lease_expires_at: future }), "blue");
  assert.equal(context.dotOf({ status: "waiting" }), "yellow");
  context.state.nodes.push({ status: "online" });
  assert.equal(context.dotOf({ status: "waiting" }), "blue");
});
