// Builds the rules board from the server's answer. The server decides every status. Text from a
// repository is always set as text, never as HTML. create(tag, text, className) makes one element.

const shown = value => typeof value === "string" ? value : JSON.stringify(value) ?? "";
// Inputs as "guests 3, guides 1".
export const inputsText = inputs => inputs && typeof inputs === "object"
  ? Object.entries(inputs).map(([name, value]) => name + " " + shown(value)).join(", ") : "";

export function boardView(board, copy, create) {
  const c = (key, values) => copy("rules." + key, values);
  function row(status, label, title, ...lines) {
    const item = create("li"), badge = create("span", label, "badge");
    badge.dataset.status = status;
    item.append(badge, create("p", title, "rule"), ...lines.filter(Boolean).map(text => create("p", text, "small")));
    return item;
  }
  function exampleRow(example) {
    const given = inputsText(example.inputs), expected = shown(example.expected);
    return row(example.status, c("status." + example.status), example.rule || example.id,
      given ? c("case", { inputs: given, expected }) : c("expected", { expected }),
      ...example.targets.map(target => target.status === "failed" ? c("answered", { target: target.target, actual: shown(target.actual) })
        : target.status !== example.status && target.target + ": " + c("status." + target.status)));
  }
  const questionRow = question => row("question", c("status.question"), question.question,
    inputsText(question.inputs) && c("for", { inputs: inputsText(question.inputs) }), !question.current && c("old_question"));
  function card(title, lines, rows, after = []) {
    const item = create("section", undefined, "card"), list = create("ul", undefined, "rows");
    list.append(...rows);
    item.append(create("h2", title), ...lines.filter(Boolean).map(text => create("p", text, "small")), list, ...after);
    return item;
  }
  function operationCard(operation) {
    const after = [];
    if (operation.more_examples > 0) after.push(create("p", c("more", { count: operation.more_examples }), "small"));
    if (operation.questions.length) {
      const list = create("ul", undefined, "rows");
      list.append(...operation.questions.map(questionRow));
      after.push(create("h3", c("questions")), list);
    }
    return card(operation.operation, [operation.purpose, c("file", { file: operation.file, revision: operation.revision }),
      !operation.reports.length && c("no_report")], operation.examples.map(exampleRow), after);
  }
  const serviceCard = service => card(service.service, [c("written_help", { file: service.file })],
    service.invariants.map(rule => row(rule.severity, c("severity." + rule.severity), rule.rule, rule.id)),
    service.left_out > 0 ? [create("p", c("left_out", { count: service.left_out }), "small")] : []);

  const ready = board.status === "ready";
  return {
    // An empty board of a repository that could not be listed whole does not mean that it has no spec.
    status: ready ? "" : c(board.status === "empty" ? (board.partial ? "partial" : "empty") : board.repo ? "unknown" : "no_repo"),
    advice: board.language_advice ? copy("idea.advice." + board.language_advice.reason) : "",
    summary: (ready ? ["passed", "failed", "stale", "unchecked", "questions", "rules"] : []).map(name => {
      const item = create("li");
      item.append(create("b", String(board.summary[name])), c(name === "questions" || name === "rules" ? name : "status." + name));
      return item;
    }),
    cards: [...(board.operations ?? []).map(operationCard), ...(board.services ?? []).map(serviceCard)],
    notes: [ready && board.partial && !(board.skipped > 0) && c("partial"), board.skipped > 0 && c("skipped", { count: board.skipped }),
      board.unreadable?.length && c("unreadable", { files: board.unreadable.join(", ") })].filter(Boolean).map(text => create("li", text)),
  };
}
