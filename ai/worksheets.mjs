import { randomUUID } from "node:crypto";
import planning from "../website/public/vibe/worksheet.js";
import { check, required } from "./system-context.mjs";

export const exportWorksheetMarkdown = planning.markdown;

function create(generator, body) {
  const sessionId = body.session_id ?? body.session?.id ?? body.session;
  const session = sessionId === undefined ? undefined : generator.run(sessionId).session;
  const ideaId = body.idea_id ?? (session && body.idea?.id) ?? (body.idea === undefined ? session?.selected : undefined);
  const linked = session?.ideas.find(row => row.id === ideaId);
  if (ideaId !== undefined) check(linked, "Idea not found.", 404, "not_found");
  const idea = linked ?? (typeof body.idea === "string" ? { title: body.idea } : body.idea ?? {});
  check(typeof idea === "object" && !Array.isArray(idea), "Provide an idea.");
  for (const key of ["title", "pitch", "target_user", "platform"]) {
    if (idea[key] !== undefined) required(idea[key], key);
  }
  if (idea.core_features !== undefined) {
    check(Array.isArray(idea.core_features), "Provide a feature list.");
    idea.core_features.forEach(feature => required(feature, "feature"));
  }
  const topic = required(body.topic ?? idea.title ?? session?.profile.interests ??
    (session && "New project"), "topic, idea or session");
  return { worksheet: planning.create(randomUUID(), topic, idea, session?.profile), linked };
}

function update(sheet, changes = {}, submit) {
  check(changes && typeof changes === "object" && !Array.isArray(changes), "Provide an answers object.");
  const answers = { ...sheet.answers };
  const questions = sheet.sections.flatMap(section => section.questions);
  for (const [id, input] of Object.entries(changes)) {
    const q = questions.find(item => item.id === id);
    check(q, "Unknown worksheet question.");
    const patch = typeof input === "string" || Array.isArray(input) ? { value: input } : input;
    check(patch && typeof patch === "object", "Provide a worksheet answer.");
    const previous = answers[id];
    const value = patch.value === undefined ? previous.value : patch.value;
    const multiple = q.input_type === "multiselect";
    const values = multiple && Array.isArray(value) ? value : [value];
    check(values.every(item => typeof item === "string"), "Invalid answer type.");
    const trimmed = [...new Set(values.map(item => item.trim()).filter(Boolean))];
    const answer = { value: multiple ? trimmed : trimmed[0] ?? "" };
    for (const key of ["custom", "note"]) {
      const text = patch[key] === undefined ? previous[key] : patch[key];
      if (text === undefined) continue;
      check(typeof text === "string" && (key !== "custom" || q.allow_custom), "Invalid " + key + ".");
      if (text.trim()) answer[key] = text.trim();
    }
    answers[id] = answer;
  }
  return { ...sheet, answers, status: submit ? "submitted" : "in_progress",
    updated_at: new Date(Math.max(Date.now(), Date.parse(sheet.updated_at) + 1)).toISOString() };
}

export function handleWorksheets(records, generator, store, method, url, body) {
  const path = url.pathname.slice("/api/worksheets".length);
  if (!path && method === "POST") {
    const record = create(generator, body);
    records.set(record.worksheet.id, record);
    return { worksheet: record.worksheet };
  }
  if (!path && method === "GET") return { worksheets: Array.from(records.values(), row => row.worksheet) };
  const match = path.match(/^\/([^/]+)(\/submit)?$/);
  if (!match) return;
  const record = records.get(match[1]);
  check(record, "Worksheet not found.", 404, "not_found");
  const submit = Boolean(match[2]);
  if (!submit && method === "GET") {
    const { worksheet } = record;
    return url.searchParams.get("format") === "markdown" ? { markdown: exportWorksheetMarkdown(worksheet) } : { worksheet };
  }
  if (method !== (submit ? "POST" : "PATCH")) return;
  const worksheet = update(record.worksheet, body.answers === undefined ? body.decisions : body.answers, submit);
  if (!submit) {
    record.worksheet = worksheet;
    return { worksheet };
  }
  const applied_decisions = planning.decisions(worksheet);
  const { learned, revision } = store.learn({ entries: planning.learning(worksheet) });
  if (record.linked) record.linked.planning_decisions = applied_decisions;
  record.worksheet = worksheet;
  return { worksheet, applied_decisions, learned_entries: learned, revision };
}
