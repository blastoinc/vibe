// The rules board of one repository. blasto/rules.blasto decides which files are read, what each
// one is, how they belong together and how every example did. This file only fetches and assembles.
import { randomUUID } from "node:crypto";
import { ask, fitting, holds, verdict } from "../blasto/facts.mjs";

const record = value => !!value && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
// The same text for the same value, whatever the order of its keys.
const canon = value => JSON.stringify(value, (key, item) => record(item)
  ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]])) : item);
// The top-level fields of a file with each list as its length, so a large file fits in one question.
const outline = doc => Object.fromEntries(Object.entries(doc).map(([key, item]) =>
  [key, Array.isArray(item) ? item.length : record(item) ? {} : item]));

export const unknownBoard = repo => ({ status: ask("boardStatus", {}), repo });

// The grades of some hidden examples, asked in parts small enough for the rule to read whole.
function hiddenRows(examples) {
  const whole = fitting("hiddenGrades", { examples });
  if (whole) return whole.rows;
  if (examples.length > 1) {
    const half = Math.ceil(examples.length / 2);
    return [...hiddenRows(examples.slice(0, half)), ...hiddenRows(examples.slice(half))];
  }
  // One example with more answers than a question holds is asked about in parts. The status of the
  // parts before goes along, so the rule counts every answer.
  const [example] = examples, half = Math.ceil(example.answers.length / 2);
  // One answer that still does not fit is sent as it is: the rule calls what it cannot read unchecked.
  if (half < 1 || example.answers.length < 2) return verdict("hiddenGrades", { examples }).rows;
  const [first] = hiddenRows([{ ...example, answers: example.answers.slice(0, half) }]);
  return hiddenRows([{ ...example, answers: example.answers.slice(half), seen: [example.seen, first?.status].filter(Boolean).join(" ") }]);
}

// The grades of some examples of one spec against its reports. A question that is too large for a
// rule to read whole is split: first into fewer examples, then into one report at a time, with the
// statuses found so far sent along. No report is ever left out of a question unseen.
function grades(revision, examples, reports, seen) {
  const ids = new Set(examples.map(example => example.id));
  // The rule reads the first result that a report has for an example, so only that one is sent.
  const firsts = report => {
    const found = new Map();
    for (const result of list(report.doc.results)) if (record(result) && ids.has(result.id) && !found.has(result.id)) found.set(result.id, result);
    return [...found.values()];
  };
  const question = { revision,
    examples: examples.map(example => ({ id: example.id, inputs: canon(example.inputs), expected: canon(example.expected), seen })),
    reports: reports.map(report => ({ target: report.target, revision: report.doc.revision,
      results: firsts(report).map(result => ({ id: result.id, inputs: canon(result.inputs), actual: canon(result.actual) })) })) };
  const whole = fitting("ruleGrades", question);
  if (whole) return whole;
  if (examples.length > 1) {
    const half = Math.ceil(examples.length / 2), first = grades(revision, examples.slice(0, half), reports);
    const rest = grades(revision, examples.slice(half), reports);
    for (const name of Object.keys(rest.counts)) rest.counts[name] += first.counts[name];
    return { rows: [...first.rows, ...rest.rows], counts: rest.counts };
  }
  // One example against one report that still does not fit is answered as it is: the rule calls what it cannot read unchecked.
  if (reports.length < 2) return verdict("ruleGrades", question);
  let last, targets = [];
  for (const report of reports) {
    last = grades(revision, examples, [report], targets.map(target => target.status).join(" ") || undefined);
    targets.push(...last.rows.flatMap(row => row.targets));
  }
  return { rows: last.rows.map(row => ({ ...row, targets })), counts: last.counts };
}

/** Reads the spec files among blobs, the file listing of repo, with anonymous requests through send. */
export async function readBoard(send, repo, blobs, truncated) {
  const signal = AbortSignal.timeout(8000);
  const paths = [];
  let skipped = 0;
  // Keep each batch within what a rule reads.
  for (let index = 0; index < blobs.length; index += 256) {
    const page = blobs.slice(index, index + 256);
    const picked = verdict("ruleFiles", { files: page.map(row => row.path), sizes: page.map(row => row.size), taken: paths.length });
    paths.push(...picked.read);
    skipped += picked.skipped;
  }
  const docs = new Map(), unreadable = [];
  const replies = await Promise.all(paths.map(async path => {
    try {
      // File contents do not count against GitHub's small hourly limit for anonymous API requests.
      const response = await send(new URL("https://raw.githubusercontent.com/" + repo + "/HEAD/" + path.split("/").map(encodeURIComponent).join("/")),
        { signal, redirect: "error", headers: { "User-Agent": "Blasto-Vibe" } });
      return { status: response.status, text: await response.text() };
    } catch {
      return { status: 0 };
    }
  }));
  // A file that is not there or is no spec is listed as unreadable. A request that failed says nothing
  // about its file, so the board fails as a whole and is read again next time.
  const said = verdict("fileAnswers", { statuses: replies.map(answer => answer.status) });
  if (said.includes("retry")) throw Error("A spec file could not be requested");
  paths.forEach((path, at) => {
    let doc;
    try { if (said[at] === "read") doc = JSON.parse(replies[at].text); } catch {}
    if (record(doc)) docs.set(path, doc);
    else unreadable.push(path);
  });
  const files = paths.filter(path => docs.has(path)).map(path => ({ path, ...verdict("ruleFile", outline(docs.get(path))) }));
  const plan = verdict("ruleBoard", { files });
  const summary = { passed: 0, failed: 0, stale: 0, unchecked: 0, questions: 0, rules: 0 };
  const answers = new Map();

  const operations = plan.operations.map(row => {
    const spec = docs.get(row.spec);
    const reports = row.reports.map(report => ({ ...report, doc: docs.get(report.path) }));
    const all = list(spec.examples).filter(record), read = all.slice(0, plan.examples), examples = [];
    for (let index = 0; index < read.length; index += plan.batch) {
      const part = read.slice(index, index + plan.batch);
      const graded = grades(row.revision, part, reports);
      for (const name of Object.keys(graded.counts)) summary[name] += graded.counts[name];
      for (const grade of graded.rows) {
        const example = part.find(item => item.id === grade.id);
        examples.push({ id: grade.id, rule: String(example.rule ?? ""), inputs: example.inputs, expected: example.expected, status: grade.status,
          targets: grade.targets.map((target, at) => ({ ...target,
            actual: list(reports[at].doc.results).find(result => record(result) && result.id === grade.id)?.actual })) });
      }
    }
    // Every answer that a report of the present revision gave, by its inputs. They grade the hidden examples.
    const given = new Map();
    for (const result of reports.filter(report => report.current).flatMap(report => list(report.doc.results)).filter(record)) {
      const key = canon(result.inputs);
      given.set(key, [...given.get(key) ?? [], { actual: canon(result.actual) }]);
    }
    answers.set(row.operation, given);
    const questions = row.questions.map(question => {
      const doc = docs.get(question.path);
      return { file: question.path, current: question.current, scenario: doc.scenario, inputs: doc.inputs, question: doc.question };
    });
    summary.questions += questions.length;
    return { operation: row.operation, file: row.spec, revision: row.revision, purpose: String(spec.purpose ?? ""),
      inputs: record(spec.inputs) ? spec.inputs : {}, output: record(spec.output) ? spec.output : {},
      examples, more_examples: all.length - read.length, questions,
      reports: reports.map(({ path, target, current }) => ({ file: path, target, current })) };
  });

  const services = plan.services.map(path => {
    const doc = docs.get(path), source = list(doc.invariants).filter(record), invariants = [];
    let left_out = 0;
    for (let index = 0; index < source.length; index += 40) {
      const shown = verdict("ruleInvariants", { taken: invariants.length,
        invariants: source.slice(index, index + 40).map(({ id, severity, rule }) => ({ id, severity, rule })) });
      invariants.push(...shown.rows);
      left_out += shown.left_out;
    }
    summary.rules += invariants.length;
    return { file: path, service: String(doc.service), invariants, left_out };
  });

  return { answers, board: { status: ask("boardStatus", { files: paths }), repo, summary, operations, services,
    skipped, unreadable: unreadable.sort(), partial: truncated !== false || skipped > 0 } };
}

/**
 * The hidden vault of each account: private examples for a project. Their expected answers stay in
 * Vibe's own records. blasto/rules.blasto decides what may be stored and how each example did.
 */
export function createVault({ account, saveAccount, time }) {
  const entries = (email, scope) => list(account(email).vault?.[scope]);
  const same = (entry, operation, inputs) => entry.operation === operation && canon(entry.inputs) === canon(inputs);
  return {
    entries,
    /** The board with the account's hidden examples under each operation. A bot gets the board alone. */
    shown(email, scope, bot, { board, answers }) {
      if (!holds("vaultOpen", { bot: !!bot }) || !board.operations) return board;
      const mine = entries(email, scope);
      let hidden = 0;
      const operations = board.operations.map(operation => {
        const rows = mine.filter(entry => entry.operation === operation.operation), given = answers.get(operation.operation);
        const graded = hiddenRows(rows.map(entry =>
          ({ id: entry.id, expected: canon(entry.expected), answers: given?.get(canon(entry.inputs)) ?? [] })));
        hidden += rows.length;
        return { ...operation, hidden: rows.map(entry => ({ ...entry, status: graded.find(row => row.id === entry.id)?.status })) };
      });
      return { ...board, operations, summary: { ...board.summary, hidden }, vault: true };
    },
    /** Adds or removes one hidden example. Answers a refusal as { code }. */
    async change(email, scope, bot, path, body, project) {
      let code = "";
      if (path === "vault") {
        const { operation, inputs, expected, note } = body;
        await saveAccount(email, previous => {
          const others = list(previous.vault?.[scope]).filter(entry => !same(entry, operation, inputs));
          ({ code } = verdict("vaultEntry", { bot: !!bot, project, operation, inputs, expected, note, count: others.length,
            operation_count: others.filter(entry => entry.operation === operation).length }));
          if (code) return {};
          const entry = { id: randomUUID(), operation, inputs, expected, ...(note ? { note } : {}), created_at: time() };
          return { vault: { ...previous.vault, [scope]: [...others, entry] } };
        });
        return code ? { code } : { examples: entries(email, scope) };
      }
      const id = path.split("/")[1];
      await saveAccount(email, previous => {
        const kept = list(previous.vault?.[scope]).filter(entry => entry.id !== id);
        ({ code } = verdict("vaultRemoval", { bot: !!bot, project, found: kept.length < list(previous.vault?.[scope]).length }));
        if (code) return {};
        const { [scope]: gone, ...rest } = previous.vault;
        return { vault: kept.length ? { ...rest, [scope]: kept } : rest };
      });
      return code ? { code } : { examples: entries(email, scope) };
    },
  };
}
