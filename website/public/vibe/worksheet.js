// Shared planning model for the Blasto Vibe API and file preview.
const planning = (() => {
  function choice(id, prompt, choices, multiple = false) {
    const options = [...new Set(choices.filter(Boolean))].map((value, index) =>
      ({ value, label: value, recommended: index === 0 }));
    return { id, prompt, input_type: multiple ? "multiselect" : "select", options,
      allow_custom: true, default_value: multiple ? [options[0].value] : options[0].value };
  }

  function create(id, topic, idea = {}, profile = {}, questions = []) {
    const sections = [
      { id: "direction", title: "Audience and outcome", questions: [
        choice("audience", "Who should try it first?", [idea.target_user || profile.target_users,
          "Five early adopters", "One pilot team", "Existing customers"]),
        choice("outcome", "What would count as success?", [profile.goals,
          "Three repeat users", "One paid pilot", "An hour saved each week"]),
      ] },
      { id: "scope", title: "First release", questions: [
        choice("features", "Which features belong in the first release?", [
          ...(idea.core_features ?? []), "Guided walkthrough", "Feedback form", "Progress summary"], true),
        choice("platform", "Where will it run?", [idea.platform, "Web", "Mobile", "Desktop"]),
      ] },
      { id: "validation", title: "Pilot and feedback", questions: [
        choice("timeline", "What limits should shape the pilot?", [profile.constraints,
          "Two weekends", "One month", "Free tools only"]),
        { id: "experiment", prompt: "What will you test first?", input_type: "text",
          default_value: "Watch one participant complete the main task without help." },
      ] },
    ];
    sections[1].questions.push(...questions);
    const answers = {};
    for (const section of sections) {
      for (const q of section.questions) answers[q.id] = { value: q.default_value };
    }
    return { id, kind: "worksheet", title: topic, summary: idea.pitch || "Plan the first release of " + topic + ".",
      sections, answers, status: "draft", updated_at: new Date().toISOString() };
  }

  function decision(q, answer = {}) {
    const values = [].concat(answer.value ?? []).map(value =>
      q.options?.find(option => option.value === value)?.label ?? value);
    return [...values, answer.custom].filter(Boolean).join(", ");
  }

  function decisions(sheet) {
    return sheet.sections.flatMap(section => section.questions.flatMap(q => {
      const value = decision(q, sheet.answers[q.id]);
      return value ? [q.prompt + " " + value] : [];
    }));
  }

  function markdown(sheet) {
    const clean = text => text.replace(/\s+/g, " ").replace(/[\\`*_[\]<>]/g, "\\$&");
    const lines = ["# " + clean(sheet.title), ""];
    if (sheet.summary) lines.push(clean(sheet.summary), "");
    for (const section of sheet.sections) {
      lines.push("## " + clean(section.title), "");
      if (section.summary) lines.push(clean(section.summary), "");
      for (const q of section.questions) {
        const answer = sheet.answers[q.id];
        lines.push("- **" + clean(q.prompt) + "** " + clean(decision(q, answer) || "Undecided"));
        for (const note of [q.note, answer?.note]) if (note) lines.push("  - Note: " + clean(note));
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  function learning(sheet) {
    return decisions(sheet).map(line => ({ category: "project_learning", content: sheet.title + " - " + line,
      source_service: "vibe", source_ref: "worksheet:" + sheet.id }));
  }

  return { create, decision, decisions, markdown, learning };
})();

if (typeof module !== "undefined") module.exports = planning;
