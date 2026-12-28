// The rules board of one repository. blasto/rules.blasto decides which files are read, what each
// one is, how they belong together and how every example did. This file only fetches and assembles.
import { randomUUID } from "node:crypto";
import { ask, holds, verdict } from "../blasto/facts.mjs";

const record = value => !!value && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
// The same text for the same value, whatever the order of its keys.
const canon = value => JSON.stringify(value, (key, item) => record(item)
  ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]])) : item);
// The top-level fields of a file with each list as its length, so a large file fits in one question.
const outline = doc => Object.fromEntries(Object.entries(doc).map(([key, item]) =>
  [key, Array.isArray(item) ? item.length : record(item) ? {} : item]));

export const unknownBoard = repo => ({ status: ask("boardStatus", {}), repo });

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
  await Promise.all(paths.map(async path => {
    try {
      // File contents do not count against GitHub's small hourly limit for anonymous API requests.
      const response = await send(new URL("https://raw.githubusercontent.com/" + repo + "/HEAD/" + path.split("/").map(encodeURIComponent).join("/")),
        { signal, redirect: "error", headers: { "User-Agent": "Blasto-Vibe" } });
      const doc = response.ok ? JSON.parse(await response.text()) : undefined;
      if (!record(doc)) throw Error("Not a spec file");
      docs.set(path, doc);
    } catch {
      unreadable.push(path);
    }
  }));
  const files = paths.filter(path => docs.has(path)).map(path => ({ path, ...verdict("ruleFile", outline(docs.get(path))) }));
  const plan = verdict("ruleBoard", { files });
  const summary = { passed: 0, failed: 0, stale: 0, unchecked: 0, questions: 0, rules: 0 };
  const answers = new Map();

  const operations = plan.operations.map(row => {
    const spec = docs.get(row.spec);
    const reports = row.reports.map(report => ({ ...report, doc: docs.get(report.path) }));
    const all = list(spec.examples).filter(record), read = all.slice(0, plan.examples), examples = [];
    for (let index = 0; index < read.length; index += plan.batch) {
      const part = read.slice(index, index + plan.batch), ids = new Set(part.map(example => example.id));
      const results = report => list(report.doc.results).filter(result => record(result) && ids.has(result.id));
      const graded = verdict("ruleGrades", { revision: row.revision,
        examples: part.map(example => ({ id: example.id, inputs: canon(example.inputs), expected: canon(example.expected) })),
        reports: reports.map(report => ({ target: report.target, revision: report.doc.revision,
          results: results(report).map(result => ({ id: result.id, inputs: canon(result.inputs), actual: canon(result.actual) })) })) });
      for (const name of Object.keys(graded.counts)) summary[name] += graded.counts[name];
      for (const grade of graded.rows) {
        const example = part.find(item => item.id === grade.id);
        examples.push({ id: grade.id, rule: String(example.rule ?? ""), inputs: example.inputs, expected: example.expected, status: grade.status,
          targets: grade.targets.map((target, at) => ({ ...target, actual: results(reports[at]).find(result => result.id === grade.id)?.actual })) });
      }
    }
    // What each report of the present revision answered, by its inputs. It grades the hidden examples.
    answers.set(row.operation, new Map(reports.filter(report => report.current).flatMap(report => list(report.doc.results))
      .filter(record).map(result => [canon(result.inputs), result.actual])));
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
        const graded = verdict("hiddenGrades", { examples: rows.map(entry => {
          const key = canon(entry.inputs), answered = !!given?.has(key);
          return { id: entry.id, expected: canon(entry.expected), answered, actual: answered ? canon(given.get(key)) : undefined };
        }) });
        hidden += rows.length;
        return { ...operation, hidden: rows.map(entry => ({ ...entry, status: graded.rows.find(row => row.id === entry.id)?.status })) };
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
        if (kept.length === list(previous.vault?.[scope]).length) code = "not_found";
        if (code) return {};
        const { [scope]: gone, ...rest } = previous.vault;
        return { vault: kept.length ? { ...rest, [scope]: kept } : rest };
      });
      return code ? { code } : { examples: entries(email, scope) };
    },
  };
}
