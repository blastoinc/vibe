import { randomUUID } from "node:crypto";
import { t } from "../website/public/vibe/i18n.mjs";
import planning from "../website/public/vibe/worksheet.js";
import { check, required } from "./system-context.mjs";
import { verdict } from "../blasto/facts.mjs";

export const exportWorksheetMarkdown = planning.markdown;

function create(generator, body, language) {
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
  // Tools the person named in the interview stay the advice in planning.
  const stated = idea.stack_source === "stated";
  const questions = verdict("worksheetOptions", { existing_repo: body.existing_repo, stated_stack: stated, platform: idea.platform });
  for (const q of questions) {
    q.prompt = t("idea.question." + q.id, language);
    for (const option of q.options ?? []) option.label = t("idea.choice." + option.value, language);
  }
  return { worksheet: planning.create(randomUUID(), topic, idea, session?.profile, questions), linked,
    existing: body.existing_repo === true, stated };
}

// blasto/adoption.blasto decides which stack suits the answers so far.
function advised({ worksheet, existing, stated }) {
  const { platform, rules } = worksheet.answers;
  const language_advice = verdict("languageAdvice", { existing_repo: existing, stated_stack: stated,
    platform: [platform?.value, platform?.custom].filter(Boolean).join(" "), rules: rules?.value });
  // The choice marked as recommended follows the advice. The answer already given stays as it is.
  for (const q of worksheet.sections.flatMap(section => section.questions)) {
    if (q.id === "language") for (const option of q.options) option.recommended = option.value === language_advice.recommended;
  }
  return { worksheet, language_advice };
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

export function handleWorksheets(records, generator, store, method, url, body, language = "en") {
  const { kind, id } = verdict("worksheetRoute", { method, path: url.pathname, format: url.searchParams.get("format") });
  if (!kind) return;
  if (kind === "create") {
    const record = create(generator, body, language);
    records.set(record.worksheet.id, record);
    return advised(record);
  }
  if (kind === "list") return { worksheets: Array.from(records.values(), row => row.worksheet) };
  const record = records.get(id);
  check(record, "Worksheet not found.", 404, "not_found");
  if (kind === "export" || kind === "preview") {
    const { title, summary, answers } = kind === "preview" ? update(record.worksheet, body.answers, false) : record.worksheet;
    // The examples become decision files and open questions next to the service spec.
    return { blastospec: verdict("worksheetSpec", { title, summary, answers }),
      ...verdict("worksheetDecisions", { title, answers }) };
  }
  if (kind === "read") {
    const { worksheet } = record;
    return url.searchParams.get("format") === "markdown" ? { markdown: exportWorksheetMarkdown(worksheet) } : advised(record);
  }
  if (kind === "other") return;
  const submit = kind === "submit";
  const worksheet = update(record.worksheet, body.answers === undefined ? body.decisions : body.answers, submit);
  if (!submit) {
    record.worksheet = worksheet;
    return advised(record);
  }
  const applied_decisions = planning.decisions(worksheet);
  const { learned, revision } = store.learn({ entries: planning.learning(worksheet) });
  if (record.linked) record.linked.planning_decisions = applied_decisions;
  record.worksheet = worksheet;
  return { ...advised(record), applied_decisions, learned_entries: learned, revision };
}
