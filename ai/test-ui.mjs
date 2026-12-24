import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setupComplete, shouldOpenWorkspace } from "../website/public/vibe/onboarding.mjs";
import { profileTheme } from "../website/public/vibe/ui.mjs";
import { t } from "../website/public/vibe/i18n.mjs";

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
  assert.match(read("coding.js"), /if \(!\["work", "input", "review"\]\.includes\(page\)\)/);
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
    assert.match(bar, /Blasto Vibe/);
    assert.match(bar, /▾/);
    assert.match(bar, /class="blasto-topbar-nav"/);
    assert.match(bar, /class="app-actions"/);
    assert.match(html, /app-switcher\.mjs/);
    assert.match(html, /app-switcher\.css/);
    assert.match(html, /src="\/vibe\/repo-icons\/vibe\.svg"/);
    assert.doesNotMatch(html, /src="\.\/repo-icons\//);
  }
  const recovery = read("../../../ai/settings.html");
  assert.match(header(recovery), /id="app-switcher"/);
  assert.match(recovery, /src="\.\/repo-icons\/vibe\.svg"/);
  assert.match(header(recovery), /class="blasto-topbar-nav"/);
  assert.match(recovery, /app-switcher\.mjs/);
  assert.match(read("ui.css"), /--blasto-topbar-h: 56px/);
  assert.match(read("coding.html"), /id="app-switcher"/);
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
    assert.equal(window.BlastoUI.version, "2.0.0");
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

test("coding machines can pause and resume, and Bots chat jobs stay filtered", () => {
  const js = read("coding.js");
  assert.doesNotMatch(js, /coding-jobs\.mjs|botsChatJob|codingView\(/);
  assert.match(js, /api\("state"\)/);
  assert.match(js, /api\("copy"\)/);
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
