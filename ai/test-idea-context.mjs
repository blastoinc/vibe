import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { checkId, exact } from "./context.mjs";
import { createVibeServer, IdeaGenerator } from "./idea-generator.mjs";
import { SystemContextStore } from "./system-context.mjs";

const context = "/api/context/system";
const sessions = "/api/idea-generator/sessions";
const interest = { category: "interest", content: "Urban gardening" };

function api(store = new SystemContextStore()) {
  const server = createVibeServer({ contextStore: store });
  return (method, url, body, expected = 200) => new Promise((resolve, reject) => {
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), { method, url });
    server.emit("request", req, {
      writeHead(status) { this.status = status; },
      end(text) {
        try {
          const data = JSON.parse(text);
          assert.equal(this.status, expected, text);
          assert.equal(data.ok, expected === 200);
          assert.equal(data.api_version, "2026-12-22");
          if (!data.ok) {
            assert.match(data.error.code, /^[a-z_]+$/);
            assert.ok(data.error.message);
          }
          resolve(data);
        } catch (error) { reject(error); }
      },
    });
  });
}

test("context settings, atomic batches, deduplication, edits and durable forgets", async t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const filePath = join(dir, "context.json");
  const call = api(new SystemContextStore({ filePath }));
  const initial = await call("GET", context);
  assert.equal(initial.service, "vibe");
  assert.equal(initial.revision, 0);
  assert.ok(initial.capabilities.includes("system_context"));
  const settings = await call("PUT", context + "/settings", { auto_learn: false,
    peers: { core_url: "https://core.example" }, bots_url: "https://bots.example" });
  assert.equal(settings.peers.bots_url, "https://bots.example");
  assert.equal(settings.peers.core_url, "https://core.example");
  const learn = context + "/learn";
  const skipped = await call("POST", learn, { entry: interest });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.revision, settings.revision);
  assert.deepEqual(skipped.learned, []);
  await call("POST", learn, { explicit: true, entries: [interest, { ...interest, confidence: 2 }] }, 400);
  assert.deepEqual((await call("GET", context)).entries, []);
  const first = await call("POST", learn, { explicit: true, entry: interest });
  const { id } = first.learned[0];
  assert.equal(first.learned[0].version, 1);
  const second = await call("POST", learn, { explicit: true, entry: { ...interest, content: " URBAN   gardening " } });
  assert.equal(second.entries.length, 1);
  assert.equal(second.learned[0].id, id);
  assert.equal(second.learned[0].version, 2);
  const path = context + "/" + id;
  const edit = await call("PATCH", path, { pinned: true, category: "goal", content: "Grow beans", confidence: 0.8 });
  assert.equal(edit.entry.version, 3);
  assert.equal(edit.entry.pinned, true);
  assert.deepEqual((await call("GET", context + "?category=goal&q=BEAN")).entries, [edit.entry]);
  assert.deepEqual((await call("GET", context + "?category=interest")).entries, []);
  const removed = await call("DELETE", path);
  assert.equal(removed.forgotten, true);
  assert.equal(removed.entry.version, 4);
  assert.equal(removed.entry.active, false);
  assert.equal(removed.entry.pinned, false);
  assert.ok(removed.entry.updated_at > edit.entry.updated_at);
  const restored = api(new SystemContextStore({ filePath }));
  assert.deepEqual((await restored("GET", context)).entries, []);
  assert.deepEqual((await restored("GET", context + "?include_forgotten=true")).entries, [removed.entry]);
  await restored("PUT", context + "/settings", { auto_learn: true });
  assert.deepEqual((await restored("POST", learn, { entry: edit.entry })).learned, []);
  await restored("PATCH", context + "/missing", { pinned: true }, 404);
});

test("learning and sync preserve current and legacy mobile service IDs", () => {
  const sources = ["vibe-mobile", "bots-mobile", "vibe-app", "bots-app"];
  const entries = sources.map(source_service => ({ ...interest, content: source_service, source_service }));
  const { learned } = new SystemContextStore().learn({ entries });
  const { delta } = new SystemContextStore().sync({ entries: learned });
  assert.deepEqual(delta.map(row => row.source_service), sources);
});

test("peer exchange matches normalized entries and propagates pins and tombstones", async () => {
  const local = new SystemContextStore();
  const remote = api();
  local.settings({ core_url: "https://core.example", bots_url: "https://bots.example" });
  const [row] = local.learn({ entry: interest }).learned;
  const other = await remote("POST", context + "/learn", { entry: { category: "goal", content: "Ship" } });
  const pinned = await remote("POST", context + "/sync", { entries: [{ ...row, pinned: true, version: 2 }] });
  assert.equal(pinned.merged_count, 1);
  assert.equal(pinned.delta.length, 2);
  const calls = [];
  const exchange = async (url, options) => {
    calls.push(url);
    const body = JSON.parse(options.body);
    assert.equal(body.source_service, "vibe");
    const response = await remote(options.method, new URL(url).pathname, body);
    return { ok: true, json: async () => response };
  };
  await local.syncWithPeers(exchange);
  assert.deepEqual(calls, ["https://core.example" + context + "/sync", "https://bots.example" + context + "/sync"]);
  assert.equal(local.list().entries[0].pinned, true);
  assert.deepEqual(local.list().entries[1], other.learned[0]);
  const forgotten = local.update(row.id, {}, true).entry;
  await local.syncWithPeers(exchange);
  const stale = await remote("POST", context + "/sync", { entries: [{ ...row, id: "duplicate" }] });
  assert.equal(stale.merged_count, 0);
  assert.deepEqual(stale.entries.find(entry => entry.id === row.id), forgotten);
  assert.equal((await local.syncWithPeers(exchange)).merged_count, 0);
});

test("adaptive interview, refinement, project inventory and learning", async () => {
  const call = api();
  await call("POST", context + "/learn", { entries: [interest, { category: "preference", content: "Two weekends" }] });
  const { session } = await call("POST", sessions);
  const path = sessions + "/" + session.id;
  assert.deepEqual((await call("GET", path)).session, session);
  assert.equal(session.next_question.id, "background");
  assert.equal(session.known_context.length, 2);
  await call("POST", path + "/generate", {}, 409);
  const answer = (answer, question_id, status) => call("POST", path + "/answer", { answer, question_id }, status);
  await answer("x", "interests", 409);
  assert.equal((await answer("Horticulture; skills: Python", "background")).next_question.id, "target_users");
  assert.equal((await answer("Apartment renters")).next_question.id, "goals");
  const final = await answer("Sell workshops");
  assert.equal(final.ready_to_generate, true);
  assert.equal(final.progress.completed, final.progress.total);
  const { ideas } = await call("POST", path + "/generate");
  assert.ok(ideas.length >= 3 && ideas.length <= 5);
  for (const idea of ideas) {
    assert.match(idea.pitch, /Urban gardening/);
    assert.equal(idea.target_user, "Apartment renters");
    assert.ok(idea.recommended_stack.includes("Python"));
    // The person named Python, so Vibe keeps it and suggests the guardrail.
    assert.deepEqual(idea.language_advice, { recommended: "guardrail", reason: "your_stack" });
    assert.match(idea.mvp_scope, /Two weekends/);
    assert.match(idea.why_it_fits, /Sell workshops/);
  }
  const feedback = "Use Flutter and add watering reminders";
  const refined = await call("POST", path + "/refine", { idea_id: ideas[1].id, feedback });
  assert.equal(refined.session.refinements[0].feedback, feedback);
  assert.ok(refined.idea.recommended_stack.includes("Flutter"));
  assert.equal(refined.idea.language_advice.recommended, "guardrail");
  assert.match(refined.idea.mvp_scope, /watering reminders/);
  assert.match(refined.idea.pitch, /watering reminders/);
  assert.ok(refined.idea.core_features.some(x => x.includes("watering reminders")));
  const project = await call("POST", path + "/create-project", { project_name: "Bean Club" });
  assert.equal(project.project.name, "Bean Club");
  assert.match(project.starter_brief, /watering reminders/);
  exact(project.blasto_spec, ["app", "revision", "buildService", "buildStatus", "connections", "secretReferences"]);
  checkId(project.blasto_spec.app);
  assert.equal(project.blasto_spec.app, "bean-club");
  assert.deepEqual(project.learned_entries.map(x => x.content), ["Horticulture", "Skills: Python", "Sell workshops"]);
  for (const entry of project.learned_entries) {
    assert.equal(entry.source_service, "vibe");
    assert.equal(entry.source_ref, "idea-generator:" + session.id);
  }
  assert.equal((await call("GET", context)).revision, project.revision);
  assert.equal((await call("POST", sessions)).session.next_question.id, "target_users");
  await call("PUT", context + "/settings", { auto_learn: false });
  for (const starter_preset of ["guardrail", "blasto"]) {
    const result = await call("POST", path + "/create-project", { starter_preset, idea_id: ideas[0].id });
    assert.equal(result.project.starter_preset, starter_preset);
    assert.equal(result.project.starter_brief, result.starter_brief);
    assert.match(result.starter_brief, /blastospec-coverage/);
    assert.equal(result.starter_brief.includes("blasto/main.blasto"), starter_preset === "blasto");
  }
  const disabled = await call("POST", path + "/create-project", { idea_id: ideas[0].id });
  assert.deepEqual(disabled.learned_entries, []);
});

test("a platform limit is not a stack the person named", () => {
  const ideas = new IdeaGenerator();
  const made = profile => {
    const session = ideas.start();
    Object.assign(session, { ready_to_generate: true, next_question: null, profile: { interests: "Urban gardening", background: "Horticulture",
      skills: "UX research", target_users: "Renters", goals: "Learn", constraints: "Two weekends", ...profile } });
    return { id: session.id, ideas: ideas.run(session.id, "generate", {}).ideas };
  };
  const advice = profile => [...new Set(made(profile).ideas.map(idea => idea.stack_source + " " + idea.language_advice.reason))];
  assert.deepEqual(advice({}), ["default new_project"]);
  // "Web only" and "Offline first" choose a platform. Vibe picks the tools, so the stack stays Vibe's default.
  assert.deepEqual(advice({ constraints: "Web only" }), ["default new_project"]);
  assert.deepEqual(advice({ constraints: "Offline first" }), ["default new_project"]);
  assert.deepEqual(advice({ constraints: "Mobile first" }), ["default native_screens"]);
  assert.ok(made({ constraints: "Offline first" }).ideas[0].recommended_stack.includes("Service worker"));
  // A tool named in the answer that picks the stack is the person's choice.
  assert.deepEqual(advice({ constraints: "Web only, in Vue" }), ["stated your_stack"]);
  assert.deepEqual(advice({ skills: "Python" }), ["stated your_stack"]);
  // The limit comes first: it picks the stack, and the tool named elsewhere did not.
  assert.deepEqual(advice({ constraints: "Web only", skills: "Python" }), ["default new_project"]);
  // Feedback that names a tool makes the stack the person's. Feedback that names a platform does not,
  // and feedback that picks no stack changes nothing.
  const { id, ideas: [idea] } = made({});
  const refined = feedback => ideas.run(id, "refine", { idea_id: idea.id, feedback }).idea.stack_source;
  assert.equal(refined("Use Svelte"), "stated");
  assert.equal(refined("Add reminders"), "stated");
  assert.equal(refined("Make it work offline"), "default");
});

test("live Blasto Vibe server serves static files, capabilities and both APIs", async t => {
  const server = createVibeServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  const get = async (path, options) => (await fetch(base + path, options)).json();
  assert.match(await (await fetch(base)).text(), /Blasto Vibe/);
  assert.equal((await fetch(base + "/idea-generator.js")).status, 200);
  assert.deepEqual((await get("/api/capabilities")).capabilities, ["idea_generator", "system_context", "memory_import"]);
  const post = body => ({ method: "POST", body: JSON.stringify(body) });
  await get(context + "/learn", post({ entry: interest }));
  const { session } = await get(sessions, post({}));
  assert.equal(session.profile.interests, interest.content);
  assert.equal((await get(sessions + "/" + session.id + "/answer", post({ answer: "Teaching" }))).next_question.id, "skills");
  assert.equal((await get(context + "/learn", { method: "POST", body: "{" })).error.code, "invalid_json");
});

test("static assets and API errors", async () => {
  const server = createVibeServer();
  async function read(url, body) {
    return new Promise(resolve => {
      const req = Object.assign(Readable.from(body ? [body] : []), { method: body ? "POST" : "GET", url });
      server.emit("request", req, {
        writeHead(status) { this.status = status; },
        end(data) { resolve({ status: this.status, text: data.toString() }); },
      });
    });
  }
  assert.match((await read("/")).text, /Blasto Vibe/);
  for (const file of ["idea-generator.js", "idea-generator.css", "interview.js", "worksheet.js", "app-switcher.css",
    "blasto-ui.js", "blasto-ui.css", "theme-head.js", "ui.css", "ui.mjs", "datetime.mjs", "fonts/geist.woff2"]) {
    assert.equal((await read("/" + file)).status, 200);
  }
  assert.equal((await read("/../ai/vibe.mjs")).status, 404);
  assert.equal(JSON.parse((await read(context + "/learn", "{")).text).error.code, "invalid_json");
  await api()("GET", "/api/missing", undefined, 404);
  assert.deepEqual((await api()("GET", "/api/capabilities")).capabilities, ["idea_generator", "system_context", "memory_import"]);
});

test("a fresh profile learns all four topics and reuses them on the next interview", async () => {
  const call = api();
  const { session } = await call("POST", sessions);
  const path = sessions + "/" + session.id;
  const answers = ["Music", "Education", "Swift", "Students", "Paid lessons", "iOS"];
  for (const answer of answers) await call("POST", path + "/answer", { answer });
  await call("POST", path + "/generate");
  const { learned_entries } = await call("POST", path + "/create-project");
  assert.deepEqual(learned_entries.map(row => row.content), ["Music", "Education", "Skills: Swift", "Paid lessons"]);
  const next = (await call("POST", sessions)).session;
  assert.equal(next.next_question.id, "target_users");
  assert.equal(next.profile.skills, "Swift");
  assert.equal(next.profile.goals, "Paid lessons");
});

test("structured interview preserves legacy prompts and combines choices with custom answers", async () => {
  const call = api();
  const { session } = await call("POST", sessions);
  const path = sessions + "/" + session.id + "/answer";
  await call("POST", path, { answer: ["Music", 3] }, 400);
  await call("POST", path, { selected: [], custom: " " }, 400);
  let current = session;
  for (const id of ["interests", "background", "skills", "target_users", "goals", "constraints"]) {
    const q = current.next_question;
    assert.equal(q.id, id);
    assert.equal(q.question, q.text);
    assert.equal(q.allow_custom, true);
    const multi = ["interests", "background", "skills"].includes(id);
    assert.equal(q.input_type, multi ? "multiselect" : "select");
    assert.ok(q.options.length >= 2 && q.options.every(option => option.value && option.label));
    const [a, b] = q.options.map(option => option.value);
    const body = multi ? { answer: [a, " " + b], selected: [a], custom: " Extra " } : { selected: a };
    const result = await call("POST", path, { ...body, question_id: id });
    current = result.session;
    assert.deepEqual(result.next_question, current.next_question);
    assert.equal(current.profile[id], multi ? [a, b, "Extra"].join("; ") : a);
  }
  assert.ok(current.ready_to_generate);
});

test("worksheet defaults, partial updates, submission, durable learning and Markdown", async t => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-plan-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const filePath = join(dir, "context.json");
  const call = api(new SystemContextStore({ filePath }));
  const base = "/api/worksheets";
  await call("POST", base, {}, 400);
  const { worksheet } = await call("POST", base, { topic: "Garden club" });
  const path = base + "/" + worksheet.id;
  assert.equal(worksheet.kind, "worksheet");
  assert.equal(worksheet.status, "draft");
  assert.deepEqual((await call("GET", base)).worksheets, [worksheet]);
  for (const section of worksheet.sections) {
    for (const q of section.questions) {
      assert.deepEqual(worksheet.answers[q.id].value, q.default_value);
      if (q.options) assert.ok(q.options.some(o => o.recommended && q.default_value.includes(o.value)));
    }
  }
  await call("PATCH", path, { answers: { audience: "Changed", unknown: "bad" } }, 400);
  assert.deepEqual((await call("GET", path)).worksheet, worksheet);
  const { worksheet: draft } = await call("PATCH", path, { answers: {
    features: { value: ["Feedback form", "Feedback form"], custom: "Seed exchange", note: "Check dates" },
  } });
  assert.equal(draft.status, "in_progress");
  assert.deepEqual(draft.answers.features.value, ["Feedback form"]);
  assert.deepEqual((await call("GET", context)).entries, []);
  const result = await call("POST", path + "/submit", { answers: { platform: { value: "Mobile" } } });
  assert.equal(result.worksheet.status, "submitted");
  assert.deepEqual((await call("GET", path)).worksheet, result.worksheet);
  assert.ok(result.applied_decisions.some(line => line.includes("Mobile")));
  const saved = new SystemContextStore({ filePath }).list().entries;
  assert.deepEqual(saved, result.learned_entries);
  assert.ok(saved.some(row => row.source_ref === "worksheet:" + worksheet.id && row.content.includes("Seed exchange")));
  assert.ok(saved.every(row => !row.content.includes("Check dates")));
  const { markdown } = await call("GET", path + "?format=markdown");
  assert.match(markdown, /^# Garden club/);
  assert.match(markdown, /## First release/);
  assert.match(markdown, /Feedback form, Seed exchange/);
  assert.match(markdown, /Note: Check dates/);
});

test("worksheet applies to the selected idea even with automatic learning disabled", async () => {
  const call = api();
  await call("PUT", context + "/settings", { auto_learn: false });
  const { session } = await call("POST", sessions);
  const path = sessions + "/" + session.id;
  for (const custom of ["Art", "Teaching", "Swift", "Students", "Practice", "iOS"]) {
    await call("POST", path + "/answer", { custom });
  }
  const { ideas } = await call("POST", path + "/generate");
  const idea = ideas[1];
  const base = "/api/worksheets";
  assert.equal((await call("POST", base, { idea })).worksheet.title, idea.title);
  const { worksheet } = await call("POST", base, { session_id: session.id, idea_id: idea.id });
  assert.equal(worksheet.answers.audience.value, "Students");
  assert.deepEqual(worksheet.answers.features.value, [idea.core_features[0]]);
  const result = await call("POST", base + "/" + worksheet.id + "/submit",
    { answers: { experiment: { value: "Try a blind drawing challenge" } } });
  assert.deepEqual(result.learned_entries, []);
  const project = await call("POST", path + "/create-project", { idea_id: idea.id });
  assert.match(project.starter_brief, /blind drawing challenge/);
  assert.deepEqual((await call("GET", context)).entries, []);
});

test("worksheets recommend Blasto for new rule-driven work and the guardrail elsewhere", async () => {
  const call = api();
  const create = body => call("POST", "/api/worksheets", { topic: "Garden Club", ...body });
  const fresh = await create({});
  assert.deepEqual(fresh.language_advice, { recommended: "blasto", reason: "new_project" });
  const path = "/api/worksheets/" + fresh.worksheet.id;
  const ruled = await call("PATCH", path, { answers: { rules: "Orders need one item" } });
  assert.deepEqual(ruled.language_advice, { recommended: "blasto", reason: "business_rules" });
  // The advice follows the answers. A phone app keeps its own tools.
  const marked = sheet => sheet.sections.flatMap(section => section.questions).find(q => q.id === "language").options
    .filter(option => option.recommended).map(option => option.value);
  assert.deepEqual(marked(ruled.worksheet), ["blasto"]);
  const phone = await call("PATCH", path, { answers: { platform: "Mobile" } });
  assert.deepEqual(phone.language_advice, { recommended: "guardrail", reason: "native_screens" });
  // The choice marked as recommended follows the advice, and the answer already given stays.
  assert.deepEqual(marked(phone.worksheet), ["guardrail"]);
  assert.equal(phone.worksheet.answers.language.value, "blasto");
  assert.deepEqual(marked((await call("GET", path)).worksheet), ["guardrail"]);
  assert.deepEqual(marked((await call("PATCH", path, { answers: { platform: "Web" } })).worksheet), ["blasto"]);
  await call("PATCH", path, { answers: { platform: "Mobile" } });
  assert.deepEqual((await call("GET", path)).language_advice, phone.language_advice);
  assert.equal((await call("POST", path + "/submit", {})).language_advice.reason, "native_screens");
  assert.deepEqual((await create({ existing_repo: true })).language_advice, { recommended: "guardrail", reason: "existing_stack" });
  const mobile = await create({ idea: { title: "Garden Club", platform: "iOS only" } });
  assert.equal(mobile.worksheet.answers.language.value, "guardrail");
  assert.equal(mobile.language_advice.reason, "native_screens");
  // Tools the person named in the interview stay the advice, also after later answers.
  const named = await create({ idea: { title: "Garden Club", platform: "Web", stack_source: "stated" } });
  assert.equal(named.worksheet.answers.language.value, "guardrail");
  assert.deepEqual(named.language_advice, { recommended: "guardrail", reason: "your_stack" });
  const later = await call("PATCH", "/api/worksheets/" + named.worksheet.id, { answers: { rules: "Members only" } });
  assert.deepEqual(later.language_advice, named.language_advice);
  assert.equal((await create({ idea: { title: "Garden Club", platform: "Web", stack_source: "default" } })).language_advice.recommended, "blasto");
});

test("worksheet examples export as decision files and open questions", async () => {
  const call = api();
  const { worksheet } = await call("POST", "/api/worksheets", { topic: "Garden Club" });
  assert.equal(worksheet.answers.examples.value, "");
  const path = "/api/worksheets/" + worksheet.id;
  const examples = ["seats: guests=3 guides=1 -> 4 # Everyone who rides needs a seat", "seats: guests=0 guides=1 -> 1",
    "seats: guests=12 guides=2 -> ? # Does a full bus need a second guide seat?", "refund: days three -> 100"].join("\n");
  // An unsaved preview and the saved worksheet give the same files.
  const preview = await call("POST", path + "/export", { answers: { examples } });
  await call("PATCH", path, { answers: { examples, purpose: "Book tours" } });
  const saved = await call("GET", path + "?format=blastospec");
  assert.equal(saved.blastospec.version, 5);
  assert.deepEqual(saved.decisions.map(row => [row.file, row.examples]), [["spec/seats.blastospec", 2]]);
  assert.deepEqual(preview.decisions[0].spec.examples, saved.decisions[0].spec.examples);
  const { spec } = saved.decisions[0];
  assert.equal(spec.operation, "garden-club.seats.v1");
  assert.deepEqual(spec.inputs, { guests: { min: 0, max: 12 }, guides: { min: 0, max: 2 } });
  assert.deepEqual(spec.output, { min: 0, max: 4 });
  assert.deepEqual(spec.examples[0], { id: "case-1", rule: "Everyone who rides needs a seat", inputs: { guests: 3, guides: 1 }, expected: 4 });
  // The undecided line stays a question. It never becomes an example with a guessed answer.
  assert.deepEqual(saved.questions, [{ file: "spec/seats-open-1.json", proposal: { version: 1, operation: "garden-club.seats.v1",
    revision: 1, scenario: "open-1", inputs: { guests: 12, guides: 2 }, question: "Does a full bus need a second guide seat?" } }]);
  assert.equal(JSON.stringify(spec).includes("12,\"guides\":2},\"expected\""), false);
  assert.deepEqual(saved.problems, [{ line: 4, code: "syntax" }]);
  const empty = await call("POST", path + "/export", { answers: { examples: "" } });
  assert.deepEqual([empty.decisions, empty.questions, empty.problems], [[], [], []]);
  // The inputs of one decision may come in any order.
  const mixed = await call("POST", path + "/export", { answers: { examples: "seats: guests=3 guides=1 -> 4\nseats: guides=2 guests=12 -> 14" } });
  assert.deepEqual(mixed.problems, []);
  assert.deepEqual(mixed.decisions[0].spec.examples.map(row => [row.inputs, row.expected]), [[{ guests: 3, guides: 1 }, 4], [{ guests: 12, guides: 2 }, 14]]);
  // Past the size limit no number is cut short: the line that crosses it is reported and left out.
  const long = "seats: guests=1 -> 1 # " + "n".repeat(7964) + "\na: x=2 -> 12345";
  assert.equal(long.length, 8003);
  const cut = await call("POST", path + "/export", { answers: { examples: long } });
  assert.deepEqual(cut.decisions.map(row => row.file), ["spec/seats.blastospec"]);
  assert.deepEqual(cut.problems, [{ line: 2, code: "too_long" }]);
  // An answer too long to check at all says so. It is never taken for an empty one.
  const vast = await call("POST", path + "/export", { answers: { examples: "seats: guests=3 -> 4\n" + "#".repeat(70001) } });
  assert.deepEqual([vast.decisions, vast.problems], [[], [{ line: 1, code: "too_long" }]]);
  // The name service is kept for the service spec, which is exported as spec/service.blastospec.
  const kept = await call("POST", path + "/export", { answers: { examples: "service: users=1 -> 1\nseats: guests=1 -> 1" } });
  assert.deepEqual([kept.decisions.map(row => row.file), kept.problems], [["spec/seats.blastospec"], [{ line: 1, code: "reserved" }]]);
});

test("worksheet export follows the project stack and preserves rules and routes", async () => {
  const call = api();
  for (const existing_repo of [true, false]) {
    const { worksheet } = await call("POST", "/api/worksheets", { topic: "Garden Club", existing_repo });
    assert.equal(worksheet.answers.language.value, existing_repo ? "guardrail" : "blasto");
    const path = "/api/worksheets/" + worksheet.id;
    await call("PATCH", path, { answers: { purpose: "Exchange seeds", rules: 'Keep "orders" private\nRequire a member',
      routes: "GET /orders\nOrder screen\nGET /orders", features: ["Exchange"] } });
    const { blastospec: spec } = await call("GET", path + "?format=blastospec");
    const preview = await call("POST", path + "/export", { answers: { purpose: "Unsaved purpose" } });
    assert.equal(preview.blastospec.purpose, "Unsaved purpose");
    assert.equal((await call("GET", path)).worksheet.answers.purpose.value, "Exchange seeds");
    assert.equal(spec.version, 5);
    assert.equal(spec.kind, "service");
    assert.equal(spec.service, "garden-club");
    assert.equal(spec.runtime[0], existing_repo ? "existing" : "blasto");
    assert.equal(spec.purpose, "Exchange seeds");
    assert.equal(spec.compatibility.policy, "additive-only");
    assert.deepEqual(spec.invariants.map(row => row.rule), ['Keep "orders" private', "Require a member"]);
    assert.deepEqual(spec.provides[0].capabilities, ["Exchange", "GET /orders", "Order screen"]);
    assert.deepEqual(spec.provides[0].endpoints.map(row => row.path), ["/orders"]);
    assert.deepEqual(spec.consumes, []);
  }
});

test("starting over asks every question again while saved context stays", async () => {
  const request = api();
  await request("POST", context + "/learn", { entries: [
    { category: "interest", content: "Urban gardening" }, { category: "goal", content: "Validate demand" }] });
  const resumed = (await request("POST", sessions, {})).session;
  assert.equal(resumed.progress.completed, 2);
  const fresh = (await request("POST", sessions, { fresh: true })).session;
  assert.deepEqual(fresh.progress, { completed: 0, total: 6 });
  assert.equal(fresh.next_question.id, "interests");
  assert.equal(fresh.known_context.length, 2);
});
