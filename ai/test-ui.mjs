import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setupComplete, shouldOpenWorkspace } from "../website/public/vibe/onboarding.mjs";
import { minimalUi, profileTheme } from "../website/public/vibe/ui.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { activityStep, activitySteps, messageText, patchFiles } from "../website/public/vibe/activity.mjs";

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

test("the header and walkthrough both open the workspace and Settings returns explicitly", () => {
  const setup = read("setup.html");
  const header = html => html.match(/<header[\s\S]*?<\/header>/)[0];
  const primary = /<a class="btn btn-primary[^"]*"[^>]*href="\/vibe\/"[^>]*data-copy="ui.openWorkspace"/;
  assert.match(header(setup), primary);
  assert.match(setup.match(/<section id="guide"[\s\S]*?<\/section>/)[0], primary);
  assert.match(header(read("index.html")), /href="\/\?settings=1" data-copy="ui.settings"/);
  assert.match(read("coding.html"), /id="search"/);
  assert.match(read("coding.html"), /id="newTask"/);
  assert.match(read("coding.html"), /id="filters"/);
  assert.match(read("coding.html"), /id="submit"/);
  assert.match(read("coding.html"), /href="\/vibe\/settings.html"/);
  assert.match(read("coding.html"), /id="repo"[^>]*data-repo-picker/);
  assert.match(read("coding.html"), /name="repos"[^>]*data-repo-picker[^>]*data-multiple="true"/);
  assert.match(read("settings.html"), /name="repos"[^>]*data-repo-picker/);
  assert.match(read("settings.html"), /name="repo"[^>]*data-repo-picker/);
  assert.match(read("vcs.html"), /name="url"[^>]*data-repo-picker/);
  assert.match(read("repo-picker.mjs"), /github\/repos/);
  assert.match(read("repo-picker.mjs"), /repoPicker\./);
  assert.match(read("settings.html"), /data-section="projects"/);
  assert.match(read("settings.html"), /data-section="machines"/);
  assert.match(read("settings.html"), /data-section="schedules"/);
  assert.match(read("settings.html"), /data-section="trust"/);
  assert.match(read("settings.html"), /data-section="usage"/);
  assert.match(read("settings.html"), /data-section="keys"/);
  assert.match(read("settings.html"), /data-section="members"/);
  assert.match(read("settings.html"), /data-section="appearance"/);
  assert.match(read("settings.html"), /data-section="license"/);
  assert.match(read("settings.html"), /id="archiveProject"/);
  assert.match(read("settings.html"), /id="deleteProject"/);
  assert.match(read("settings.html"), /id="deleteWorkspace"/);
  assert.match(read("settings.js"), /guardedFetch/);
  assert.match(read("settings.js"), /workspaceApi\("\/" \+ encodeURIComponent\(workspace\.id\), "DELETE"\)/);
  assert.doesNotMatch(read("settings.js"), /workspaceProjects\[0\]/);
  assert.match(read("settings.js"), /record\.primary_repo/);
  assert.match(read("settings.js"), /health\(item\.status\)/);
  assert.equal(t("coding.online", "es"), "En línea");
  assert.equal(t("coding.offline", "es"), "Sin conexión");
  assert.equal(t("coding.stale", "es"), "Sin actualizar");
  assert.equal(t("settings.select_workspace_project", "es"), "Seleccione un proyecto del espacio de trabajo antes de eliminarlo.");
  assert.match(read("settings.html"), /data-blasto-theme-control/);
  assert.match(read("../../../ai/vibe-server.mjs"), /url.pathname = "\/vibe\/coding.html"/);
  assert.match(setup, /data-copy="ui.appearance"[\s\S]*data-blasto-theme-control/);
  assert.equal(t("ui.openWorkspace", "en"), "Open Workspace");
  assert.equal(t("ui.openWorkspace", "es"), "Abrir el espacio de trabajo");
  for (const file of ["index", "setup", "coding", "vcs", "idea-generator", "settings", "viewer"]) {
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
  const recovery = read("../../../ai/settings.html");
  assert.match(header(recovery), /id="app-switcher"/);
  assert.match(header(recovery), /class="blasto-app-switcher-btn" data-blasto-app-switcher /);
  assert.match(recovery, /src="\.\/repo-icons\/vibe\.svg"/);
  assert.match(header(recovery), /class="blasto-topbar-nav blasto-topbar-actions"/);
  assert.match(recovery, /app-switcher\.mjs/);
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

  const location = new URL("file:///settings.html?locale=es#machines");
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
  assert.deepEqual(visible(), ["machines"]);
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
  assert.equal(location.hash, "#machines");
  mobile.matches = true;
  events.change();
  assert.equal(detail, true);
  assert.deepEqual(visible(), ["machines"]);
});

test("every screen loads the synchronous theme script before styles, including recovery", () => {
  for (const file of [...readdirSync(web).filter(file => file.endsWith(".html")), "../../../ai/settings.html"]) {
    const html = read(file);
    assert.match(html, /<html data-module="vibe"/, file);
    assert.match(html, /<head>\s*<meta charset="utf-8">\s*<script src="[^"]*theme-head.js"><\/script>\s*<link rel="stylesheet" href="[^"]*blasto-ui.css">/, file);
    assert.match(html, /<script src="[^"]*blasto-ui.js">/, file);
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
    assert.equal(window.BlastoUI.version, "2.1.0");
    assert.equal(window.BlastoUI.setPreference("system"), "dark");
    assert.equal(window.BlastoUI.setPreference("light"), "light");
    assert.equal(root["data-theme"], "light");
    assert.equal(cache.get("blasto.theme_preference"), "light");
    assert.match(document.cookie, /^blasto_theme_preference=light; Path=\/; .*SameSite=Lax.*; Secure$/);
    assert.equal(document.cookie.includes("; Domain=.blasto.dev"), hostname === "vibe.blasto.dev");
  }
});

test("workspace projects can be archived, restored and deleted with confirmation", () => {
  const html = read("index.html");
  const js = read("workspace.js");
  assert.match(html, /id="showArchived"/);
  assert.match(html, /data-copy="workspace.showArchived"/);
  assert.match(html, /id="deleteDialog"/);
  assert.match(html, /id="confirmDelete"/);
  assert.match(js, /include_archived=1/);
  assert.match(js, /\/archive/);
  assert.match(js, /\/unarchive/);
  assert.match(js, /"DELETE"/);
  assert.match(js, /confirmDelete/);
  assert.match(js, /workspace.confirmDelete/);
  assert.match(js, /showModal/);
  assert.match(js, /const project = current/);
  assert.match(js, /A failed refresh must not offer to repeat a committed deletion/);
  assert.match(js, /await run\(\(\) => load\(\)\)/);
  assert.match(js, /archiveChanged/);
  assert.match(js, /Boolean\(current\?\.archived_at\) !== Boolean\(project\.archived_at\)/);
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

test("coding machines can pause and resume, and Bots chat jobs stay filtered", () => {
  const js = read("coding.js");
  assert.doesNotMatch(js, /coding-jobs\.mjs|botsChatJob|codingView\(/);
  assert.match(js, /state\?include_archived=1" : "state"/);
  assert.match(js, /copy\?include_archived=1" : "copy"/);
  assert.match(js, /item\.paused === true/);
  assert.match(js, /c\(paused \? "resume" : "pause"\)/);
  assert.match(js, /c\("status\.paused"\)/);
  assert.match(js, /nodes\/" \+ item\.node_id \+ "\/" \+ \(paused \? "resume" : "pause"\)/);
  assert.match(js, /item\.revoked === true \? button\(c\("delete"\)/);
  assert.match(js, /nodes\/" \+ item\.node_id \+ "\/delete"/);
  assert.match(js, /c\("confirm_delete_machine"/);
  assert.match(js, /"bad", c\("confirm_delete_machine"/);
  assert.match(js, /await refresh\(\)/);
  assert.equal(t("coding.pause", "en"), "Pause");
  assert.equal(t("coding.resume", "en"), "Resume");
  assert.equal(t("coding.status.paused", "en"), "Paused");
  assert.equal(t("coding.pause", "es"), "Pausar");
  assert.equal(t("coding.resume", "es"), "Reanudar");
  assert.equal(t("coding.status.paused", "es"), "En pausa");
  assert.equal(t("coding.delete", "en"), "Delete");
  assert.equal(t("coding.delete", "es"), "Eliminar");
  assert.equal(t("coding.confirm_delete_machine", "en"), "Delete revoked machine {{id}}?");
  assert.equal(t("coding.confirm_delete_machine", "es"), "¿Desea eliminar la máquina revocada {{id}}?");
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

test("coding messages show readable prose and hide JSON, code and logs", () => {
  for (const text of ["I'll update the login form and rerun the tests.", "Done.", "$5 plans now show up.", "Voy a actualizar el formulario.",
    "I'll call `save({ id });` next.", "Two fixes:\n- Import the helper\n- Let me check src/a.js", "Error handling is fixed; tests pass."])
    assert.equal(messageText(text), text);
  for (const text of ['{"ok":true}', " [1, 2]", "```js\nconst a = 1;\n```", "const a = 1;\nreturn a;", "", undefined,
    "2026-12-24T10:00:00Z start\n2026-12-24T10:00:01Z stop", "src/a.js:12:3: error TS1005", "diff --git a/a.js b/a.js\n@@ -1 +1 @@"])
    assert.equal(messageText(text), "", String(text));
  assert.equal(messageText("I updated the login form and its tests:\n```js\nlet a;\n```"), "I updated the login form and its tests:");
  assert.equal(messageText("[Docs](https://blasto.dev) are ready.\n[API](/api) too."), "[Docs](https://blasto.dev) are ready.\n[API](/api) too.");
  assert.equal(messageText("a".repeat(300)), "a".repeat(300));
  assert.equal(messageText("😀".repeat(400)), "😀".repeat(299) + "…");
});

test("Live activity keeps raw commands, payloads and errors in one closed toggle", () => {
  const source = read("coding.js").match(/function showActivity\(job\) \{[\s\S]*?\n\}\nfunction activityParts[\s\S]*?\n\}/)[0];
  const node = (tag, props, ...children) => ({ tag, ...props, children });
  const text = item => typeof item === "string" ? item : item.children.map(text).join("\n");
  for (const lang of ["en", "es"]) {
    let shown = [];
    const activity = { querySelector: tag => shown.find(item => item.tag === tag), replaceChildren(...items) { shown = items; } };
    const show = runInNewContext(source + "\nshowActivity", { activitySteps, node, markdown: text => text, $: () => activity, c: key => t("coding." + key, lang) });
    const job = { status: "running", error: "SECRET stack", events: [
      { type: "thinking", summary: "SECRET thought" },
      { type: "tool_call", summary: "SECRET", data: { name: "Read", input: { file_path: "/SECRET.js" } } },
      { type: "command", summary: "npm test SECRET", data: { input: { command: "npm test SECRET" } } },
      { type: "other", summary: "SECRET log" },
      { type: "message", summary: "I'll update the login form." },
      ...["stdout", "result", "error", "diff", "status"].map(type => ({ type, summary: "SECRET " + type })),
      { type: "message", summary: '{"SECRET":true}' },
      { type: "status", summary: "running" },
    ] };
    show(job);
    assert.equal(shown.filter(item => item.tag === "details").length, 1);
    const details = shown.at(-1);
    assert.equal(details.tag, "details");
    assert.equal(details.open, false);
    assert.equal(details.children.length, 14);
    const visible = [...shown.slice(0, -1), details.children[0]].map(text);
    const phrases = keys => keys.map(key => t("coding." + key, lang));
    assert.deepEqual(visible, [...phrases(["live_activity", "activity.thinking_done", "activity.reading_done", "activity.checks_done"]),
      "I'll update the login form.", ...phrases(["activity.writing", "task_failed", "technical_details"])]);
    assert.equal(visible.filter(line => line.endsWith("…")).length, 1);
    details.open = true;
    show(job);
    assert.equal(shown.at(-1).open, true, "a refresh keeps the user's choice");
    show({ status: "review", events: [{ type: "message", summary: "[1]" }] });
    assert.equal(text(shown[1]), t("coding.activity.writing", lang));
    show({ status: "waiting" });
    assert.equal(shown.length, 0);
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

const pages = ["index", "setup", "coding", "vcs", "idea-generator", "settings", "viewer"];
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

test("the focused UI hides the extra controls and one stored choice shows them again", () => {
  const css = read("ui.css");
  assert.match(css, /\[data-vibe-minimal\] \[data-extra\],\s*\[data-vibe-minimal\] :is\(#help-entry, #trust-entry\),[\s\S]{0,80}display: none !important/);
  assert.doesNotMatch(css, /\[data-vibe-minimal\][^{]*#app-switcher/);
  assert.match(read("blasto-ui.css"), /\.blasto-app-switcher-btn \{[^}]*width: 44px; height: 44px/);
  assert.equal(t("switcher_aria_label", "en"), "Switch Blasto app");
  assert.match(read("blasto-ui.js"), /APP_SWITCHER_ORDER = \["command-center", "core", "vibe", "pulse", "bots", "admin"\]/);
  assert.equal(t("switcher_desc_core", "en"), "Settings and connections");
  assert.equal(t("switcher_desc_core", "es"), "Configuración y conexiones");
  for (const file of pages) assert.match(read(file + ".html"), /<html data-module="vibe" data-vibe-minimal lang="en"[ >]/, file);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const using = getItem => Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem } });
  const root = () => ({ dataset: { vibeMinimal: "" } });
  try {
    using(() => null);
    assert.equal(minimalUi(root()), true);
    using(() => { throw Error("Storage disabled"); });
    assert.equal(minimalUi(root()), true);
    using(key => key === "vibe.full_ui" ? "1" : null);
    const full = root();
    assert.equal(minimalUi(full), false);
    assert.deepEqual(full.dataset, {});
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  }

  const html = read("coding.html");
  const tag = id => html.match(new RegExp(`<[^>]*\\sid="${id}"[^>]*>`))?.[0];
  for (const id of ["search", "filters", "counts", "tabs", "kind", "workType", "dependsOn", "repoStatus", "append", "meta", "queueStatus"])
    assert.match(tag(id), /\sdata-extra\b/, id);
  for (const id of ["railToggle", "projects", "newTask", "newSession", "archivedToggle", "sort", "jobs", "account", "spec", "repo", "workPick", "send", "stop", "changes", "prLink", "modelRoute"])
    assert.doesNotMatch(tag(id), /\sdata-extra\b/, id);
  assert.match(tag("pauseAll"), /\sdata-extra\b/);
  // Every element the script looks up is still on the page.
  const js = read("coding.js");
  for (const [, id] of js.matchAll(/(?:\$|click|openForm)\("([\w-]+)"/g)) assert.ok(tag(id), id);
  // Settings keeps the ways in that left the top bar.
  assert.match(html, /<a class="rail-row account" id="account" href="\/vibe\/settings\.html">/);
  for (const entry of ["help-entry", "trust-entry"]) assert.match(read("settings.html"), new RegExp(`data-opens="${entry}"`));
  assert.match(read("settings.html"), /href="\/\?settings=1" data-copy="setup\.title"/);
});

test("the focused UI always shows the resolved model of the selected task", async () => {
  const html = read("coding.html"), css = read("coding.css"), js = read("coding.js");
  // Neither the line nor the section around it is hidden with the extra controls.
  assert.match(html, /<section class="chat" data-on="work input review">\s*<small id="meta" class="cmeta" data-extra><\/small>\s*<small id="modelRoute" class="cmeta" data-minimal hidden><\/small>/);
  assert.match(css, /\n#modelRoute \{[^}]*overflow-wrap: anywhere/);
  assert.doesNotMatch(css, /#modelRoute[^{]*\{[^}]*(display:|nowrap|ellipsis)/);

  const nodes = {}, jobs = {};
  const $ = id => nodes[id] ??= { hidden: true, textContent: "", replaceChildren(...items) { if (!items.length) this.textContent = ""; }, reset() {} };
  const nothing = () => {}, label = lang => (key, values) => t("coding." + key, lang, values);
  const context = { $, state: { jobs: [] }, page: "work", selected: "", inspection: 0, inspected: undefined, shownJob: {}, offline: false,
    minimal: true, blocked: new Set(), taskActions: {}, api: async path => jobs[path.slice(5)], c: label("en"), node: nothing, statusText: job => job.status,
    titleOf: job => job.task_id, workTypes: [], pick: nothing, showPull: nothing, taskButton: nothing, button: nothing, showActivity: nothing, showOutput: nothing,
    showHistory: nothing, showQueue: nothing, updateComposer: nothing, selectionChanged: nothing };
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

test("the composer steers or queues while a task runs and follows the saved default", () => {
  const html = read("coding.html"), js = read("coding.js");
  assert.match(html, /<ol id="queued" data-aria-label="coding.message_queue" hidden>/);
  assert.match(html, /<select id="sendMode"[^>]*>\s*<option value="queue"[^>]*><\/option>\s*<option value="steer"/);
  const part = pattern => js.match(pattern)[0];
  const nodes = {}, $ = id => nodes[id] ??= { value: "", hidden: false, style: {} };
  const context = { $, minimal: true, selected: "a", inspected: undefined, sendMode: "queue", CSS: { supports: () => true }, c: key => key };
  runInNewContext(part(/function replyTo\(\)[\s\S]*?\n\}\nconst otherMode.*\n/) + part(/function updateComposer\(\)[\s\S]*?\n\}\n/), context);
  const shown = (status, text = "", extra = {}) => {
    context.inspected = { task_id: "a", status, ...extra };
    $("spec").value = text;
    context.updateComposer();
    return ["send", "stop", "sendMode", "sendOther"].filter(id => !nodes[id].hidden).join(" ");
  };
  assert.equal(shown("running"), "stop sendMode");
  assert.equal(shown("running", "Hi"), "send sendMode sendOther");
  assert.deepEqual([nodes.send.ariaLabel, nodes.sendOther.textContent, context.replyTo()], ["queue", "steer", "queue"]);
  context.sendMode = "steer";
  shown("running", "Hi");
  assert.deepEqual([nodes.send.ariaLabel, nodes.sendOther.textContent, context.replyTo()], ["steer", "queue", "steer"]);
  for (const [status, kind] of [["needs_human", "answer"], ["waiting", "append"], ["stopped", "steer"], ["paused", "steer"], ["review", undefined]]) {
    assert.equal(shown(status, "Hi"), "send", status);
    assert.equal(nodes.send.ariaLabel, "send");
    assert.equal(context.replyTo(), kind, status);
  }
  shown("running", "Hi", { archived_at: "2026-01-01" });
  assert.equal(context.replyTo(), undefined);
  assert.equal(nodes.sendMode.hidden, true);
});

test("a session shows earlier turns, what an interrupted turn had shown and its queue", async () => {
  const js = read("coding.js"), part = pattern => js.match(pattern)[0];
  const node = (tag, props, ...children) => ({ tag, ...props, children: children.filter(child => child !== null && child !== undefined && child !== "") });
  const text = item => typeof item === "string" ? [item] : item.children.flatMap(text);
  for (const lang of ["en", "es"]) {
    const nodes = {}, calls = [];
    const $ = id => nodes[id] ??= { replaceChildren(...items) { this.items = items; } };
    const c = key => t("coding." + key, lang);
    const context = { $, node, c, activitySteps, patchFiles, markdown: text => text, shownJob: {}, Infinity, badge: label => node("span", {}, label),
      diffCard: files => node("section", {}, ...files.map(file => file.name)), select() {}, refresh: async () => {},
      button: (label, task) => ({ ...node("button", {}, label), task }), steering: task => task(),
      api: async (path, body, method = "POST") => { calls.push(method + " " + path); } };
    runInNewContext(part(/function showHistory\(job\)[\s\S]*?\n\}\n/) + part(/function showQueue\(job\)[\s\S]*?\n\}\n/) +
      part(/function activityParts[\s\S]*?\n\}\n/) + part(/function reportParts[\s\S]*?\n\}\n/), context);
    const events = Array.from({ length: 20 }, (_, index) => ({ type: "message", summary: "Step " + index + " is done." }));
    context.showHistory({ chat_history: [
      { task_id: "a", status: "finished", messages: ["Build a shop"], report: "The shop is ready.", patch: "diff --git a/a.js b/a.js\n@@ -1 +1 @@\n-a\n+b" },
      { task_id: "b", status: "interrupted", messages: ["Add a cart"], events },
      { task_id: "b", status: "stopped", messages: ["Use blue"], events: [], question: "Which blue?" },
    ] });
    const [first, second, third] = nodes.history.items.map(text);
    assert.deepEqual(first, ["Build a shop", "The shop is ready.", "a.js"]);
    // Every message of the interrupted turn stays, not only the latest steps.
    for (const event of events) assert.ok(second.includes(event.summary));
    assert.equal(second.at(-1), t("coding.interrupted", lang));
    assert.deepEqual(third, ["Use blue", "Which blue?", t("coding.status.stopped", lang)]);
    const { items } = nodes.history;
    context.showHistory({});
    assert.notEqual(nodes.history.items, items);

    const queue = [{ id: "1", text: "One", failed: null }, { id: "2", text: "Two", failed: null }, { id: "3", text: "Three", failed: "safety_blocked" }];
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

test("the page follows a queued message into the next turn, and Settings changes the default", async () => {
  const js = read("coding.js");
  assert.match(js, /if \(!job\.chat_next\) shownJob\.latest = true;/);
  assert.match(js, /shownJob\.latest && state\.jobs\.some\(item => item\.task_id === job\.chat_next\)\) return select\(job\.chat_next\)/);
  const html = read("settings.html"), settings = read("settings.js");
  assert.match(html, /data-section="chat" data-copy="coding.chat"/);
  assert.match(html, /<label for="sendMode" data-copy="coding.send_mode"><\/label>\s*<select id="sendMode">/);
  const source = settings.match(/const sendMode = [\s\S]*?\nasync function loadSendMode\(\)[\s\S]*?\n\}/)[0];
  const nodes = {}, store = {}, calls = [];
  let answer = { chat_send_mode: "steer" };
  const context = { document: { querySelector: id => nodes[id] ??= {} }, errorBox: {}, copy: key => key,
    localStorage: { getItem: key => store[key] ?? null, setItem: (key, value) => { store[key] = value; } },
    coding: async (...args) => { calls.push(args); if (answer instanceof Error) throw answer; return answer; } };
  runInNewContext(source, context);
  const select = nodes["#sendMode"];
  await context.loadSendMode();
  assert.deepEqual([select.value, store["vibe.coding.chat_send_mode"]], ["steer", "steer"]);
  answer = { chat_send_mode: "queue" };
  select.value = "queue";
  await select.onchange();
  assert.equal(JSON.stringify(calls.at(-1)), '["preferences",{"chat_send_mode":"queue"},"PUT"]');
  assert.equal(nodes["#sendModeStatus"].textContent, "coding.saved");
  // A refused change shows the saved choice again. A failed load falls back to the browser copy.
  answer = new Error("offline");
  select.value = "steer";
  await select.onchange();
  assert.deepEqual([select.value, context.errorBox.textContent, store["vibe.coding.chat_send_mode"]], ["queue", "offline", "queue"]);
  store["vibe.coding.chat_send_mode"] = "steer";
  await assert.rejects(context.loadSendMode());
  assert.equal(select.value, "steer");
});

test("one responsive layout: a rail on wide screens, a drawer on phones and tablets", () => {
  const html = read("coding.html"), css = read("coding.css");
  assert.match(html, /name="viewport" content="[^"]*viewport-fit=cover/);
  assert.match(css, /--column: 800px;\s*--rail: 264px;/);
  assert.match(css, /height: 100dvh; min-height: 0; padding: 0; overflow: hidden;/);
  assert.match(css, /\n\.rail \{\s*position: fixed;[^}]*width: min\(304px, 84vw\)[^}]*visibility: hidden;/);
  assert.match(css, /@media \(min-width: 1024px\) \{\s*\.rail \{[^}]*position: static; width: var\(--rail\)[^}]*visibility: visible/);
  assert.match(css, /\.compwrap \{[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(css, /#spec \{[^}]*font-size: 16px;[^}]*field-sizing: content/);
  for (const selector of ["\\.rail-row", "\\.job button", "\\.repo-pill", "\\.comp \\.send"])
    assert.match(css, new RegExp(`\\n${selector} \\{[^}]*min-height: 44px`), selector);

  const source = read("coding.js").match(/const wide = matchMedia[\s\S]*?\nshowRail\(.*\n/)[0];
  for (const [matches, saved, open] of [[true, null, true], [true, "closed", false], [false, null, false], [false, "open", false]]) {
    const names = new Set(), store = { rail: saved }, focused = [], nodes = {};
    const $ = id => nodes[id] ??= { setAttribute(key, value) { this[key] = value; }, focus() { focused.push(id); } };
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

test("New session leaves a filtered view so the accepted task stays selected", async () => {
  const js = read("coding.js"), part = pattern => js.match(pattern)[0];
  const source = [/const activeStatus = .*\n/, /const doneStatus = .*\n/, /function renderJobs\(\) \{[\s\S]*?\n\}\n/, /function select\(id\) \{[\s\S]*?\n\}\n/,
    /function open\(name\) \{[\s\S]*?\n\}\n/, /\$\("newTask"\)\.onclick = [\s\S]*?\n\};\n/, /\$\("newSession"\)\.onclick = .*\n/].map(part).join("");
  const nothing = () => {}, job = (task_id, status) => ({ task_id, status, prompt: task_id });
  for (const [page, filter] of [["input", "input"], ["review", "review"], ["work", "done"], ["machines", "all"], ["work", "all"]]) {
    const nodes = {}, focused = [];
    const $ = id => nodes[id] ??= { value: "", children: [], replaceChildren: nothing, querySelector: () => null,
      setAttribute() {}, focus() { focused.push(id); }, click() { this.onclick(); } };
    const old = [job("question", "needs_human"), { ...job("result", "review"), review: {} }, job("finished", "completed")];
    const context = { $, page, filter, view: "ready", selected: "question", drafting: false, listed: "", shown: old, shownJob: {}, minimal: true,
      showArchived: false, blocked: new Set(),
      state: { jobs: old }, chatPages: ["work", "input", "review"], checked: new Map(), document: { body: { dataset: {} } }, all: () => [],
      CSS: { escape: String }, matches: () => true, reviewList: () => context.state.jobs.filter(item => item.review), titleOf: item => item.task_id,
      sortJobs: jobs => jobs, sort: "recent", node: nothing, copy: nothing, number: String, option: nothing, c: String, join: nothing, statusText: nothing,
      routeText: nothing, kindText: nothing, jobRow: nothing, inspect: nothing, selectionChanged: nothing, closeDrawer: nothing,
      refresh: nothing, run: (control, task) => task() };
    runInNewContext(source, context);
    nodes.newSession.click();
    assert.deepEqual([context.page, context.filter, context.selected, context.drafting], ["work", "all", "", true], page);
    assert.deepEqual(focused, ["spec"]);
    context.renderJobs();
    assert.equal(context.selected, "", "a refresh keeps the draft open");
    // The task is accepted and selected, then the next refresh arrives.
    context.state = { jobs: [...old, job("queued", "waiting")] };
    context.select("queued");
    context.renderJobs();
    assert.equal(context.selected, "queued", page + " " + filter);
    assert.ok(context.shown.some(item => item.task_id === "queued"));
  }
});

test("sessions sort four ways, start with the latest activity and keep the choice", () => {
  const js = read("coding.js"), html = read("coding.html");
  const source = js.match(/const sorts = [\s\S]*?\nfunction sortJobs[\s\S]*?\n\}\n/)[0] +
    js.match(/const titleOf = .*\n/)[0] + js.match(/const stored = .*\nconst remember = .*\n/)[0];
  const jobs = [
    { task_id: "1", title: "banana", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-09T00:00:00Z" },
    { task_id: "2", title: "Cherry", created_at: "2026-01-03T00:00:00Z", updated_at: null },
    { task_id: "3", prompt: "Apple\nsecond line", created_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-04T00:00:00Z" },
    // Without dates, the later job in the list is the newer one.
    { task_id: "4", title: "date 10" },
    { task_id: "5", title: "Date 9" },
  ];
  const store = {};
  const page = (localStorage = { getItem: key => store[key] ?? null, setItem: (key, value) => { store[key] = value; } }) => {
    const select = {}, context = { $: id => { assert.equal(id, "sort"); return select; }, lang: "es", localStorage, renderJobs() { context.draws++; }, draws: 0,
      run: (control, task) => task() };
    // One script, so that the page's constants are ready before its functions run.
    runInNewContext(source.replace(/^([\s\S]*?)(const titleOf[\s\S]*)$/, "$2$1") + "\nglobalThis.order = () => sort; globalThis.sorted = sortJobs;", context);
    return { select, context, ids: order => context.sorted(jobs, order ?? context.order()).map(job => job.task_id).join("") };
  };
  const first = page();
  assert.equal(first.select.value, "recent");
  assert.equal(first.ids(), "13254");
  assert.equal(first.ids("created"), "23154");
  assert.equal(first.ids("oldest"), "45132");
  assert.equal(first.ids("name"), "31254");
  assert.equal(jobs.map(job => job.task_id).join(""), "12345", "sorting leaves the loaded list alone");
  for (const order of ["created", "oldest", "name", "recent"]) {
    const opened = page();
    opened.select.onchange({ target: { value: order } });
    assert.equal(opened.context.draws, 1);
    assert.equal(store["vibe.coding.sort"], order);
    const next = page();
    assert.deepEqual([next.select.value, next.context.order()], [order, order]);
  }
  store["vibe.coding.sort"] = "other";
  assert.equal(page().select.value, "recent");
  const blocked = () => { throw Error("Storage disabled"); };
  const offline = page({ getItem: blocked, setItem: blocked });
  offline.select.onchange({ target: { value: "name" } });
  assert.equal(offline.context.order(), "name");

  assert.match(js, /shown = sortJobs\(shown, sort\);/);
  const options = [...html.match(/<select id="sort"[\s\S]*?<\/select>/)[0].matchAll(/<option value="(\w+)" data-copy="([\w.]+)">/g)];
  assert.deepEqual(options.map(([, value]) => value), ["recent", "created", "oldest", "name"]);
  assert.deepEqual(options.map(([, , key]) => t(key, "en")), ["Recently active", "Newest created", "Oldest first", "A-Z"]);
  assert.deepEqual(options.map(([, , key]) => t(key, "es")), ["Actividad reciente", "Creadas más recientemente", "Más antiguas primero", "A-Z"]);
});

test("every place that shows assistant text formats it, and typed text stays as typed", () => {
  const js = read("coding.js"), help = read("help.mjs"), css = read("help.css");
  assert.match(js, /import \{ markdown \} from "\.\/markdown\.mjs";/);
  for (const call of ["markdown(text)", "markdown(turn.question)", "markdown(job.report)", "markdown([question.question, question.context]"])
    assert.ok(js.includes(call), call);
  assert.match(js, /node\("p", \{ className: "you" \}, message\)/);
  assert.match(help, /message\.role === "assistant" \? markdown\(message\.content\) : element\("p", message\.content\)/);
  assert.match(read("schedules.mjs"), /markdown\(run\.findings\)/);
  assert.match(css, /\.blasto-md \.scroll \{[^}]*overflow-x: auto/);
  for (const page of ["index.html", "settings.html", "setup.html", "coding.html"]) assert.match(read(page), /help\.css/, page);
  assert.doesNotMatch(read("markdown.mjs"), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test("Vibe pages, styles and copy contain no long dashes", () => {
  for (const file of [...readdirSync(web).filter(file => /\.(html|css|m?js)$/.test(file) && !/^(blasto-ui|theme-head)\./.test(file)), "locales/en.json", "locales/es.json"])
    assert.doesNotMatch(read(file), /\u2014|&mdash;|\\u2014/i, file);
});
