import { serveSwitcher, switcherAssets, uiAssets } from "./app-switcher.mjs";
import { accounts } from "./accounts.mjs";
import { ssoEnabled, ssoFailure } from "./core-sso.mjs";
import { openDatabase } from "./database.mjs";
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
import { api_version, check, contextCaller, readContextBody, required, SystemContextStore, handleSystemContext, withDocuments } from "./system-context.mjs";

const capabilities = ["idea_generator", "system_context", "memory_import"];
const staticDirectory = () => fileURLToPath(new URL("../website/public/vibe/", import.meta.url));

// blasto/adoption.blasto decides whether the person named the tools of an idea's stack, and which
// stack suits the idea. text is the answer that picked the stack. The idea keeps both answers.
function advise(idea, text) {
  if (text !== undefined) idea.stack_source = ask("stackSource", { text });
  idea.language_advice = verdict("languageAdvice", { platform: idea.platform, stated_stack: idea.stack_source === "stated" });
  return idea;
}

export class IdeaGenerator {
  constructor(contextStore = new SystemContextStore(), sessions = new Map()) {
    this.contextStore = contextStore;
    this.sessions = sessions;
  }

  start(query, fresh = false) {
    const context = selectContextPrompt(this.contextStore.list({ scope: "all" }).entries, query);
    const session = interview.start(randomUUID(), context.entries, context.text, fresh === true);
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
    if (action === "generate") {
      const text = interview.stackText(session);
      return { session, ideas: interview.generate(session).map(idea => advise(idea, text)) };
    }
    const ideaId = action === "refine" ? required(body.idea_id, "idea_id") : body.idea_id ?? session.selected;
    const idea = session.ideas.find(item => item.id === ideaId);
    check(idea, "Idea not found.", 404, "not_found");
    if (action === "refine") {
      const feedback = required(body.feedback, "feedback");
      // Feedback that picks another stack also says whose choice that stack is.
      return { session, idea: advise(interview.refine(session, idea, feedback), interview.stackFor(feedback) ? feedback : undefined) };
    }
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
  if (kind === "start") return { session: generator.start(body?.query, body?.fresh), starter_presets: catalog("starters"), capabilities };
  if (kind) return generator.run(id, kind === "read" ? undefined : kind, body);
}

// Interviews and worksheets can contain memory. Keep them private to the same subject.
export function ideaService(ideaGenerator) {
  const plans = new Map();
  return (store, key, area, method, url, body, language) => {
    if (!plans.has(key)) plans.set(key, { sessions: new Map(), worksheets: new Map() });
    const { sessions, worksheets } = plans.get(key);
    const generator = ideaGenerator?.contextStore === store ? ideaGenerator : new IdeaGenerator(store, sessions);
    return withDocuments(store, store.actor.sub, () => area === "worksheets"
      ? handleWorksheets(worksheets, generator, store, method, url, body, language)
      : handleIdeaGenerator(generator, method, url, body));
  };
}

async function readBody(req) {
  let text = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    text += chunk;
    check(text.length <= catalog("contextPolicy").limit, "Request too large.", 413, "too_large");
  }
  let body;
  try { body = JSON.parse(text || "{}"); }
  catch { check(false, "Provide valid JSON.", 400, "invalid_json"); }
  check(body && typeof body === "object" && !Array.isArray(body), "Provide a JSON object.");
  return body;
}

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".jpg": "image/jpeg" };

export function createVibeServer({ contextStore, ideaGenerator, staticDir = staticDirectory(),
  env = process.env, database, send: sendCore } = {}) {
  const store = contextStore ?? ideaGenerator?.contextStore ?? new SystemContextStore({
    filePath: env.VIBE_CONTEXT_FILE, sso: ssoEnabled(env),
  });
  const caller = contextCaller(store, { env, database, send: sendCore, standalone: true });
  const ideas = ideaService(ideaGenerator);
  return createServer(async (req, res) => {
    function send(status, data) {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: status === 200, api_version, ...data }));
    }
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      if (req.method === "GET" && path === "/api/app-switcher") {
        return await serveSwitcher(req, res, { database, env, send: sendCore });
      }
      const { method } = req;
      let result;
      if (path.startsWith("/api/")) {
        const area = plain("ideaArea", path);
        if (area === "capabilities" && method === "GET") {
          return send(200, { service: "vibe", capabilities, system_context: true, context_global: true, memory_import: true });
        }
        const { scoped, key, authorization } = await caller(req, area, ["http://" + (req.headers?.host || "localhost")]);
        const body = area === "context/system" ? await readContextBody(req, url) : await readBody(req);
        if (area === "context/system") {
          result = await handleSystemContext(scoped, method, url, body, { authorization, remote: !!req.headers?.["x-blasto-surface"] });
        } else if (area === "idea-generator/sessions" || area === "worksheets") {
          result = await ideas(scoped, key, area, method, url, body,
            resolveLanguage({ acceptLanguage: req.headers?.["accept-language"] }));
        }
        if (result) return send(200, result);
      } else if (method === "GET" || method === "HEAD") {
        const file = path === "/" ? "idea-generator.html" : path.replace(/^\/(website\/public\/vibe\/|vibe\/)?/, "");
        const type = switcherAssets.get(file) || uiAssets.get(file) || types[extname(file)] || ({ ".mjs": "text/javascript", ".json": "application/json" })[extname(file)];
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
      const memory = req.url.startsWith("/api/context/system") || code === "unauthorized" || code === "forbidden";
      const message = error.ssoError ? ssoFailure(error, req.headers).error : memory
        ? translatedValue("memory." + code, resolveLanguage({ acceptLanguage: req.headers?.["accept-language"] }), error.message)
        : error.message;
      send(status || 500, { error: status ? { code, message } : { code: "internal_error", message: "Request failed." } });
    }
  });
}

if (process.argv[1]?.endsWith("idea-generator.mjs") && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  const db = await openDatabase();
  const database = db && (async () => accounts({ text: await db.read("accounts") }, Date.now, true));
  protect(createVibeServer({ database })).listen(port, "127.0.0.1", () => console.log("Blasto Vibe http://127.0.0.1:" + port));
}
