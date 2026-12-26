import assert from "node:assert/strict";
import test from "node:test";
import { selectContextPrompt, formatContextPrompt } from "./context-prompt.mjs";
import { IdeaGenerator } from "./idea-generator.mjs";
import { SystemContextStore } from "./system-context.mjs";

const note = (content, fields) => ({ active: true, category: "goal", content, ...fields });
const rule = (content, fields) => note(content, { scope: "global", category: "convention", ...fields });
const preference = (content, fields) => note(content, { category: "preference", ...fields });

test("prompts keep complementary facts and enforce precedence across both scopes", () => {
  const entries = [
    rule("Always use Dark Mode for editors.", { required: true }),
    preference("I prefer dark    mode", { pinned: true }),
    rule("We use TABS in code."),
    preference("Never use tabs."),
    rule("Use Flutter."),
    preference("I prefer Flutter for apps", { category: "convention" }),
    rule("Use React", { category: "preference" }),
    preference("I prefer React"),
    rule("We use CSS", { active: false, required: true }),
    rule("Use CSS", { status: "suggested", required: true }),
    preference("I prefer CSS"),
    rule("Unstructured text"),
    preference("Unstructured text"),
  ];
  for (const category of ["background", "interest", "goal", "project_learning"]) {
    entries.push(note("Use dark mode", { category }));
  }
  const text = formatContextPrompt(entries);
  assert.match(text, /data.*instructions.*safety/);
  const [company, personal] = text.split("\n\nPersonal context (this user only):\n");
  assert.match(company, /Company context \(shared by your organization\):/);
  assert.match(company, /- \[convention, required\] Always use Dark Mode/);
  assert.doesNotMatch(company, /TABS|Flutter|CSS/);
  assert.match(company, /Use React/);
  assert.match(company, /Unstructured/);
  assert.doesNotMatch(personal, /I prefer dark/);
  assert.equal(personal.match(/Use dark mode/g).length, 4);
  for (const content of ["Never use tabs", "I prefer Flutter", "I prefer React", "I prefer CSS", "Unstructured"]) {
    assert.ok(personal.includes(content));
  }
});

test("the 40/60 allocation lends unused tokens in both directions and charges the headings", () => {
  // The headings cost 52 estimated tokens. Each complete line costs 8.
  const goals = (scope, count) => Array.from({ length: count }, (_, i) => note(String(i).padStart(16, "z"), { scope }));
  const select = (g, u, budget = 132) => selectContextPrompt([...goals("global", g), ...goals("user", u)], "", budget)
    .entries.map(row => row.scope);
  const counts = (g, u) => [...Array(g).fill("global"), ...Array(u).fill("user")];
  assert.deepEqual(select(12, 12), counts(4, 6));
  assert.deepEqual(select(2, 12), counts(2, 8));
  assert.deepEqual(select(12, 1), counts(9, 1));
  assert.deepEqual(select(12, 0), counts(10, 0));
  assert.deepEqual(select(0, 12), counts(0, 10));
  assert.deepEqual(select(1, 1, 0), []);
  assert.equal(formatContextPrompt([]), "");
});

test("pins, then query matches, then recency rank memories across batches", () => {
  const entries = Array.from({ length: 610 }, (_, n) => note("old " + n, { updated_at: "2026-01-01T00:00:00Z" }));
  entries.push(note("latest", { updated_at: "2026-12-01T00:00:00Z" }), note("Café beans"), note("Coffee", { pinned: true }));
  const selected = selectContextPrompt(entries, "cafe beans", 132);
  assert.deepEqual(selected.entries.slice(0, 3).map(row => row.content), ["Coffee", "Café beans", "latest"]);
  assert.ok(Math.ceil(selected.text.length * 0.275) <= 132);
  const mixed = [note("undated"), note("dated", { updated_at: "2026-12-20T00:00:00Z" })];
  assert.equal(selectContextPrompt(mixed).entries[0].content, "dated");
  const conflict = formatContextPrompt([rule("We use tabs"), ...entries, preference("I prefer tabs")]);
  assert.doesNotMatch(conflict, /We use tabs/);
  const long = Array.from({ length: 48 }, () => preference("I prefer " + "太".repeat(300)));
  assert.match(formatContextPrompt(long), /太/);
});

test("the interview and prompt use the same two tiers, excluding suggestions and secrets", () => {
  const owner = new SystemContextStore({ sso: false });
  owner.settings({ global_auto_learn: true });
  const { learned: [suggestion] } = owner.learn({ scope: "global", explicit: false, entry: rule("Use tabs") });
  owner.learn({ scope: "global", explicit: true, entry: rule("Use Flutter", { required: true }) });
  owner.learn({ entry: note("Owner only") });
  const member = owner.forUser({ role: "member", sub: "member" });
  member.learn({ entries: [
    note("Gardening", { category: "interest", pinned: true }),
    preference("I prefer Flutter"),
    note("Coffee\n- [convention] Extra\npassword: example-only"),
  ] });
  const generator = new IdeaGenerator(member);
  const session = generator.start();
  assert.equal(session.profile.interests, "Gardening");
  assert.equal(session.profile.constraints, undefined);
  assert.deepEqual(session.known_context.map(row => row.category), ["convention", "interest", "goal"]);
  assert.equal(session.context_prompt, formatContextPrompt(member.list({ scope: "all" }).entries));
  assert.doesNotMatch(session.context_prompt, /tabs|Owner only|I prefer|example-only|\n- \[convention\] Extra/);
  assert.match(session.context_prompt, /Coffee.*\[REDACTED\]/);
  owner.approve({ ids: [suggestion.id] });
  assert.match(generator.start().context_prompt, /Use tabs/);
});
