// Builds the rules board from the server's answer. The server decides every status. Text from a
// repository is always set as text, never as HTML. create(tag, text, className) makes one element.

const shown = value => typeof value === "string" ? value : JSON.stringify(value) ?? "";
// Inputs as "guests 3, guides 1".
export const inputsText = inputs => inputs && typeof inputs === "object"
  ? Object.entries(inputs).map(([name, value]) => name + " " + shown(value)).join(", ") : "";

const badge = (create, status, label) => {
  const item = create("span", label, "badge");
  item.dataset.status = status;
  return item;
};
// How a fix did, in the words of the Coding page.
export const fixText = (fix, copy) => copy("coding.fix." + fix.status, fix) + (fix.sensitive?.length ? " " + copy("coding.fix.sensitive") : "");

/** The account's fixes of the project as one card, or nothing when there is none. */
export function fixesView(fixes, copy, create, project) {
  if (!fixes?.length) return [];
  const card = create("section", undefined, "card"), list = create("ul", undefined, "rows");
  const mark = { checked: "passed", running: "unchecked" };
  list.append(...fixes.map(fix => {
    const item = create("li"), status = mark[fix.status] ?? "failed", open = create("a", copy("rules.fix.open"));
    open.href = "/vibe/?project=" + encodeURIComponent(project);
    item.append(badge(create, status, copy("rules.status." + status)), create("p", fix.operation + " · " + fix.example, "rule"),
      create("p", fixText(fix, copy), "small"), open);
    return item;
  }));
  card.append(create("h2", copy("rules.fix.title")), create("p", copy("rules.fix.help"), "small"), list);
  return [card];
}

/** canWrite adds the controls that ask for a fix and change the hidden vault. The server checks every change again. */
export function boardView(board, copy, create, canWrite = false) {
  const c = (key, values) => copy("rules." + key, values);
  function row(status, label, title, ...lines) {
    const item = create("li");
    item.append(badge(create, status, label), create("p", title, "rule"), ...lines.filter(Boolean).map(text => create("p", text, "small")));
    return item;
  }
  function exampleRow(example, operation) {
    const given = inputsText(example.inputs), expected = shown(example.expected);
    const item = row(example.status, c("status." + example.status), example.rule || example.id,
      given ? c("case", { inputs: given, expected }) : c("expected", { expected }),
      ...example.targets.map(target => target.status === "failed" ? c("answered", { target: target.target, actual: shown(target.actual) })
        : target.status !== example.status && target.target + ": " + c("status." + target.status)));
    if (!canWrite || example.status !== "failed") return item;
    const fix = Object.assign(create("button", c("fix.start"), "btn btn-secondary"), { type: "button" });
    Object.assign(fix.dataset, { fix: example.id, operation: operation.operation });
    item.append(fix);
    return item;
  }
  const questionRow = question => row("question", c("status.question"), question.question,
    inputsText(question.inputs) && c("for", { inputs: inputsText(question.inputs) }), !question.current && c("old_question"));
  function card(title, lines, rows, after = []) {
    const item = create("section", undefined, "card"), list = create("ul", undefined, "rows");
    list.append(...rows);
    item.append(create("h2", title), ...lines.filter(Boolean).map(text => create("p", text, "small")), list, ...after);
    return item;
  }
  // A whole number. key names an input of the spec, which may be called like another field of the form.
  function field(label, name, range, key) {
    const item = create("label", label), input = create("input");
    Object.assign(input, { type: "number", name, required: true, step: 1, min: range?.min ?? 0, ...(range?.max !== undefined && { max: range.max }) });
    if (key) input.dataset.input = key;
    item.append(input);
    return item;
  }
  // The account's private examples of one operation, and a form with one number for each input of the spec.
  function hiddenSection(operation) {
    const list = create("ul", undefined, "rows");
    list.append(...operation.hidden.map(entry => {
      const item = row(entry.status, c("status." + entry.status), c("case", { inputs: inputsText(entry.inputs), expected: shown(entry.expected) }), entry.note);
      if (!canWrite) return item;
      const remove = create("button", c("vault.remove"), "btn btn-ghost");
      Object.assign(remove, { type: "button" }).dataset.remove = entry.id;
      item.append(remove);
      return item;
    }));
    const parts = [create("h3", c("vault.title")), create("p", c(operation.hidden.length ? "vault.help" : "vault.none"), "small"), list];
    const names = Object.keys(operation.inputs && typeof operation.inputs === "object" ? operation.inputs : {});
    if (!canWrite || !names.length) return parts;
    const form = create("form", undefined, "vault"), note = create("label", c("vault.note")), text = create("input");
    form.dataset.operation = operation.operation;
    note.append(Object.assign(text, { type: "text", name: "note", maxLength: 240 }));
    form.append(...names.map(name => field(name, "in." + name, operation.inputs[name], name)), field(c("vault.expected"), "expected", operation.output), note,
      Object.assign(create("button", c("vault.add"), "btn btn-secondary"), { type: "submit" }), Object.assign(create("p", "", "form-status"), { role: "status" }));
    return [...parts, form];
  }
  // The owner's answer to a question: kept hidden, or added to the spec by a task.
  function answerForm(operation, inputs) {
    const form = create("form", undefined, "vault"), rule = create("label", c("answer.rule"));
    Object.assign(form.dataset, { answer: operation.operation, inputs: JSON.stringify(inputs) });
    rule.append(Object.assign(create("input"), { type: "text", name: "rule", maxLength: 200 }));
    form.append(field(c("answer.expected"), "expected", operation.output), rule,
      ...["hidden", "spec"].map(to => Object.assign(create("button", c("answer." + to), "btn btn-secondary"), { type: "submit", name: "to", value: to })),
      Object.assign(create("p", "", "form-status"), { role: "status" }));
    return form;
  }
  function operationCard(operation) {
    const after = [];
    if (operation.more_examples > 0) after.push(create("p", c("more", { count: operation.more_examples }), "small"));
    // Open questions of the repository, then boundary cases that nothing covers. Each can be answered here.
    const asked = [...operation.questions.map(question => [questionRow(question), question.inputs]), ...(operation.missing ?? []).map(found =>
      [row("question", c("status.question"), c("missing." + found.kind), c("for", { inputs: inputsText(found.inputs) })), found.inputs])];
    if (asked.length) {
      const list = create("ul", undefined, "rows");
      list.append(...asked.map(([item, inputs]) => {
        if (canWrite && board.vault && inputs && typeof inputs === "object") item.append(answerForm(operation, inputs));
        return item;
      }));
      after.push(create("h3", c("questions")), list);
    }
    if (board.vault) after.push(...hiddenSection(operation));
    return card(operation.operation, [operation.purpose, c("file", { file: operation.file, revision: operation.revision }),
      !operation.reports.length && c("no_report")], operation.examples.map(example => exampleRow(example, operation)), after);
  }
  const serviceCard = service => card(service.service, [c("written_help", { file: service.file })],
    service.invariants.map(rule => row(rule.severity, c("severity." + rule.severity), rule.rule, rule.id)),
    service.left_out > 0 ? [create("p", c("left_out", { count: service.left_out }), "small")] : []);

  const ready = board.status === "ready";
  return {
    // An empty board of a repository that could not be listed whole does not mean that it has no spec.
    status: ready ? "" : c(board.status === "empty" ? (board.partial ? "partial" : "empty") : board.repo ? "unknown" : "no_repo"),
    advice: board.language_advice ? copy("idea.advice." + board.language_advice.reason) : "",
    summary: (ready ? ["passed", "failed", "stale", "unchecked", "questions", "rules", ...(board.vault ? ["hidden"] : [])] : []).map(name => {
      const item = create("li");
      item.append(create("b", String(board.summary[name])), c(["questions", "rules", "hidden"].includes(name) ? name : "status." + name));
      return item;
    }),
    cards: [...(board.operations ?? []).map(operationCard), ...(board.services ?? []).map(serviceCard)],
    notes: [ready && board.partial && !(board.skipped > 0) && c("partial"), board.skipped > 0 && c("skipped", { count: board.skipped }),
      board.unreadable?.length && c("unreadable", { files: board.unreadable.join(", ") })].filter(Boolean).map(text => create("li", text)),
  };
}
