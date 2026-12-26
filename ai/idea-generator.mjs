import { serveSwitcher, switcherAssets, uiAssets } from "./app-switcher.mjs";
import { protect } from "./licensing.mjs";
import { handleWorksheets } from "./worksheets.mjs";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { translatedValue } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";
import interview from "../website/public/vibe/interview.js";
import { catalog, ask, plain, verdict } from "../blasto/facts.mjs";
import { selectContextPrompt } from "./context-prompt.mjs";
import { api_version, check, required, SystemContextStore, handleSystemContext } from "./system-context.mjs";

const capabilities = ["idea_generator", "system_context"];
const staticDirectory = () => fileURLToPath(new URL("../website/public/vibe/", import.meta.url));

export class IdeaGenerator {
  constructor(contextStore = new SystemContextStore()) {
    this.contextStore = contextStore;
    this.sessions = new Map();
  }

  start(query) {
    const context = selectContextPrompt(this.contextStore.list({ scope: "all" }).entries, query);
    const session = interview.start(randomUUID(), context.entries, context.text);
    this.sessions.set(session.id, session);
    return session;
  }

  run(id, action, body) {
    const session = this.sessions.get(id);
    check(session, "Interview not found.", 404, "not_found");
    if (!action) return { session };
    if (action === "answer") {
      const gate = ask("ideaGate", { action, question: !!session.next_question, question_id: body.question_id,
        same: body.question_id === session.next_question?.id });
      check(!gate, "Answer the current question.", 409, gate);
      const answer = required(interview.normalizeAnswer(body), "answer");
      check(/[^;\s]/.test(answer), "Provide an answer.");
      const { next_question, progress, ready_to_generate } = interview.answer(session, answer);
      return { session, next_question, progress, ready_to_generate };
    }
    const gate = ask("ideaGate", { action, ready: !!session.ready_to_generate });
    check(!gate, "Finish the interview first.", 409, gate);
    if (action === "generate") return { session, ideas: interview.generate(session) };
    const ideaId = action === "refine" ? required(body.idea_id, "idea_id") : body.idea_id ?? session.selected;
    const idea = session.ideas.find(item => item.id === ideaId);
    check(idea, "Idea not found.", 404, "not_found");
    if (action === "refine") return { session, idea: interview.refine(session, idea, required(body.feedback, "feedback")) };
    const name = body.project_name === undefined ? idea.title : required(body.project_name, "project name");
    const result = interview.project(session, idea, randomUUID(), name);
    const starter = verdict("starter", { starter_preset: body.starter_preset, brief: result.starter_brief });
    Object.assign(result.project, starter);
    Object.assign(result, starter);
    const { learned, revision } = this.contextStore.learn({ entries: interview.learning(session) });
    return { ...result, learned_entries: learned, revision };
  }
}

export function handleIdeaGenerator(generator, method, url, body) {
  const { kind, id } = verdict("ideaRoute", { method, path: url.pathname });
  if (kind === "start") return { session: generator.start(body?.query), starter_presets: catalog("starters"), capabilities };
  if (kind) return generator.run(id, kind === "read" ? undefined : kind, body);
}

async function readBody(req) {
  let text = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    text += chunk;
    check(text.length <= 1048576, "Request too large.", 413, "too_large");
  }
  let body;
  try { body = JSON.parse(text || "{}"); }
  catch { check(false, "Provide valid JSON.", 400, "invalid_json"); }
  check(body && typeof body === "object" && !Array.isArray(body), "Provide a JSON object.");
  return body;
}

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".jpg": "image/jpeg" };

export function createVibeServer({ contextStore, ideaGenerator, staticDir = staticDirectory() } = {}) {
  const store = contextStore ?? ideaGenerator?.contextStore ?? new SystemContextStore();
  const generator = ideaGenerator ?? new IdeaGenerator(store);
  const worksheets = new Map();
  return createServer(async (req, res) => {
    function send(status, data) {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: status === 200, api_version, ...data }));
    }
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      if (req.method === "GET" && path === "/api/app-switcher") return await serveSwitcher(req, res);
      const { method } = req;
      let result;
      if (path.startsWith("/api/")) {
        const body = await readBody(req);
        const area = plain("ideaArea", path);
        if (area === "capabilities" && method === "GET") result = { service: "vibe", capabilities };
        if (area === "context/system") result = await handleSystemContext(store, method, url, body, {
          authorization: req.headers?.authorization, remote: !!req.headers?.["x-blasto-surface"],
        });
        if (area === "idea-generator/sessions") result = handleIdeaGenerator(generator, method, url, body);
        if (area === "worksheets") result = handleWorksheets(worksheets, generator, store, method, url, body,
          resolveLanguage({ acceptLanguage: req.headers?.["accept-language"] }));
        if (result) return send(200, result);
      } else if (method === "GET" || method === "HEAD") {
        const file = path === "/" ? "idea-generator.html" : path.replace(/^\/(website\/public\/vibe\/|vibe\/)?/, "");
        const type = switcherAssets.get(file) || types[extname(file)] || ({ ".mjs": "text/javascript", ".json": "application/json" })[extname(file)];
        if (uiAssets.has(file) || switcherAssets.has(file) || (/^[\w.-]+$/.test(file) && types[extname(file)]) || ["languages.mjs", "i18n.mjs", "datetime.mjs", "locales/en.json", "locales/es.json"].includes(file)) {
          const data = await readFile(join(staticDir, file));
          res.writeHead(200, { "Content-Type": type, "Content-Security-Policy": "img-src 'self' data:" });
          return res.end(data);
        }
      }
      check(false, "Route not found.", 404, "not_found");
    } catch (error) {
      if (error.code === "ENOENT") return send(404, { error: { code: "not_found", message: "File not found." } });
      if (error instanceof URIError) return send(400, { error: { code: "invalid_request", message: "Invalid URL." } });
      const { status, code } = error;
      const message = req.url.startsWith("/api/context/system")
        ? translatedValue("memory." + code, resolveLanguage({ acceptLanguage: req.headers?.["accept-language"] }), error.message)
        : error.message;
      send(status || 500, { error: status ? { code, message } : { code: "internal_error", message: "Request failed." } });
    }
  });
}

// The workspace bundle contains this file too, so the name decides which program starts.
if (process.argv[1]?.endsWith("idea-generator.mjs") && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 3000);
  const contextStore = new SystemContextStore({ filePath: process.env.VIBE_CONTEXT_FILE });
  protect(createVibeServer({ contextStore })).listen(port, "127.0.0.1", () => console.log("Blasto Vibe http://127.0.0.1:" + port));
}
