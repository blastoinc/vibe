// The rules board of one repository. blasto/rules.blasto decides which files are read, what each
// one is, how they belong together and how every example did. This file only fetches and assembles.
import { ask, verdict } from "../blasto/facts.mjs";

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

  return { status: ask("boardStatus", { files: paths }), repo, summary, operations, services,
    skipped, unreadable: unreadable.sort(), partial: truncated !== false || skipped > 0 };
}
