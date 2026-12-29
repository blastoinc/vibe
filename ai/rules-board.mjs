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

/** Reads files of a public repository with anonymous requests through send. */
export const publicFiles = (send, repo) => {
  const signal = AbortSignal.timeout(8000);
  return rows => Promise.all(rows.map(async ({ path }) => {
    try {
      // File contents do not count against GitHub's small hourly limit for anonymous API requests.
      const response = await send(new URL("https://raw.githubusercontent.com/" + repo + "/HEAD/" + path.split("/").map(encodeURIComponent).join("/")),
        { signal, redirect: "error", headers: { "User-Agent": "Blasto-Vibe" } });
      return { status: response.status, text: await response.text() };
    } catch {
      return { status: 0 };
    }
  }));
};

/**
 * Reads the spec files among blobs, the file listing of repo. contents answers a list of its rows with
 * a status and a text for each.
 */
export async function readBoard(contents, repo, blobs, truncated) {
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
  const listed = new Map(blobs.map(row => [row.path, row]));
  const replies = paths.length ? await contents(paths.map(path => listed.get(path))) : [];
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
      examples, more_examples: all.length - read.length, questions, more_questions: row.more_questions,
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

// The input ranges of a spec, sorted by name as Blasto expects them.
const rangesOf = operation => Object.keys(record(operation?.inputs) ? operation.inputs : {}).sort()
  .map(name => ({ name, min: operation.inputs[name]?.min, max: operation.inputs[name]?.max }));

/** The task that adds the owner's answer to a spec of the board as an example, or the code of a refusal. */
export function exampleTask(bot, body, { board }) {
  const operation = list(board.operations).find(row => row.operation === body.operation);
  const given = record(body.inputs) ? canon(body.inputs) : undefined;
  const answer = verdict("exampleRequest", { bot: !!bot, found: !!operation, file: operation?.file, operation: operation?.operation,
    revision: operation?.revision, case: given, ranges: rangesOf(operation), inputs: body.inputs, expected: body.expected, rule: body.rule,
    output: record(operation?.output) ? operation.output : undefined, exists: list(operation?.examples).some(row => canon(row.inputs) === given),
    more_examples: operation?.more_examples });
  return answer.code ? { code: answer.code }
    : { task: { prompt: answer.prompt, repo: board.repo, title: answer.title } };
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
    /**
     * The board with the account's hidden examples under each operation, and the boundary cases that neither the
     * spec, the vault nor an open question covers. A bot gets the board alone.
     */
    shown(email, scope, bot, { board, answers }) {
      if (!holds("vaultOpen", { bot: !!bot }) || !board.operations) return board;
      const mine = entries(email, scope);
      let hidden = 0, asked = 0;
      const operations = board.operations.map(operation => {
        const rows = mine.filter(entry => entry.operation === operation.operation), given = answers.get(operation.operation);
        const graded = hiddenRows(rows.map(entry =>
          ({ id: entry.id, expected: canon(entry.expected), answers: given?.get(canon(entry.inputs)) ?? [] })));
        hidden += rows.length;
        // The rule asks nothing when the board left examples or open questions of the operation out, or
        // could not read every spec file. The same holds when the known cases are too many to read whole.
        const missing = fitting("missingCases", { ranges: rangesOf(operation), more_examples: operation.more_examples,
          more_questions: operation.more_questions, partial: !!board.partial,
          known: [...operation.examples, ...rows, ...operation.questions].map(row => canon(row.inputs)) })?.cases ?? [];
        asked += missing.length;
        return { ...operation, hidden: rows.map(entry => ({ ...entry, status: graded.find(row => row.id === entry.id)?.status })), missing };
      });
      return { ...board, operations, summary: { ...board.summary, questions: board.summary.questions + asked, hidden }, vault: true };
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

/**
 * The checked fixes of each account. A failed example becomes a task whose agent reports what the
 * changed code answers. Vibe keeps what it expects, the hidden answers included, with the account and
 * compares when the task ends. blasto/rules.blasto decides who may ask, what the task says and how it did.
 */
export function createFixes({ account, saveAccount, time, settled }) {
  const keyOf = (scope, id) => scope + "/" + id;
  // The answers of the last blasto-report block of a report, by canonical inputs.
  // Every answer is read: which of them count is for blasto/rules.blasto, which is sent only the inputs asked for.
  function reported(report) {
    const blocks = [...String(report ?? "").matchAll(/```blasto-report[ \t]*\r?\n([\s\S]*?)```/g)];
    try {
      const { results } = JSON.parse(blocks.at(-1)[1]);
      return Array.isArray(results) ? new Map(results.filter(record).map(result => [canon(result.inputs), result.actual])) : null;
    } catch { return null; }
  }
  // A path as git writes it in a patch. A name with unusual characters is in quotes, with its bytes as escapes.
  const marks = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 }, encoder = new TextEncoder();
  function named(text) {
    const raw = text.trim();
    if (!raw.startsWith('"')) return raw;
    const bytes = [];
    for (const [, escaped, plain] of raw.slice(1, raw.endsWith('"') && raw.length > 1 ? -1 : undefined).matchAll(/\\([0-7]{1,3}|.)|([^\\]+)/gsu)) {
      if (plain) bytes.push(...encoder.encode(plain));
      else if (/^[0-7]/.test(escaped)) bytes.push(parseInt(escaped, 8) & 255);
      else bytes.push(...(escaped in marks ? [marks[escaped]] : encoder.encode(escaped)));
    }
    return new TextDecoder().decode(Uint8Array.from(bytes));
  }
  // The file of a line that names one side of a change, such as "+++ b/src/app.py". /dev/null is no file.
  const side = text => /^[ab]\//.test(named(text)) ? named(text).slice(2) : "";
  // Every path that a patch changes. None is left out, however many there are. A change without
  // text lines, such as a binary file or a new empty one, is named by its "diff --git" line alone.
  function changed(patch) {
    const paths = new Set();
    // The lines of each side still to come in the hunk being read, as its "@@ -1,2 +1,3 @@" line counted them.
    let before = 0, after = 0;
    for (const line of String(patch ?? "").split("\n")) {
      if (before > 0 || after > 0) {
        // A line of a hunk is text of the file, never the name of one, even when it reads "--- a/spec/x".
        const mark = line === "" || line === "\r" ? " " : line[0];
        if (mark === "\\") continue;
        const taken = mark === " " ? [1, 1] : mark === "-" ? [1, 0] : mark === "+" ? [0, 1] : null;
        if (taken && before >= taken[0] && after >= taken[1]) { before -= taken[0]; after -= taken[1]; continue; }
        // A line the count does not allow ends the hunk, so that a file named after it is never missed.
        before = after = 0;
      }
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (hunk) { before = Number(hunk[1] ?? 1); after = Number(hunk[2] ?? 1); continue; }
      const whole = /^diff --git (?:a\/(.+) b\/\1|("a\/(?:[^"\\]|\\.)*") ("b\/(?:[^"\\]|\\.)*"))\r?$/.exec(line);
      const one = whole ? null : /^(\+\+\+ |--- |rename (?:from|to) |copy (?:from|to) )(.+)$/.exec(line);
      const found = whole ? (whole[1] !== undefined ? [whole[1]] : [side(whole[2]), side(whole[3])])
        : one ? [/^[+-]/.test(one[1]) ? side(one[2]) : named(one[2])] : [];
      for (const path of found) if (path) paths.add(path);
    }
    return [...paths];
  }
  // The changed paths that matter to a fix, asked about in parts small enough for the rule to read whole.
  function marked(paths) {
    const whole = paths.length <= 400 ? fitting("fixPaths", { paths }) : undefined;
    // One path too long to send is handed on as it is. The rule counts it as a spec file.
    const said = whole ?? (paths.length < 2 && verdict("fixPaths", { paths }));
    if (said) return { protected: said.protected.map(at => paths[at]), sensitive: said.sensitive.map(at => paths[at]) };
    const half = Math.ceil(paths.length / 2), first = marked(paths.slice(0, half)), rest = marked(paths.slice(half));
    return { protected: [...first.protected, ...rest.protected], sensitive: [...first.sensitive, ...rest.sensitive] };
  }
  const known = new Map();
  return {
    /** What a job answer says about its fix, or nothing for any other job. Never a value of a hidden example. */
    view(email, scope, job) {
      const key = keyOf(scope, job?.task_id), fix = account(email).fixes?.[key];
      if (!fix) return {};
      // A stream asks every second. The answer only changes with the job's status, report or patch.
      const ended = settled(job), name = email + "\n" + key, of = { fix, status: job.status, report: job.report, patch: job.patch };
      let last = known.get(name);
      if (!last || Object.keys(of).some(part => last.of[part] !== of[part])) {
        const answers = ended ? reported(job.report) : null, found = marked(changed(job.patch));
        // The verdict needs a few of each kind. A spec file comes first, so it is never among those left out.
        const paths = [...found.protected.slice(0, 10), ...found.sensitive.slice(0, 10)];
        const checks = fix.checks.map(check => {
          const answered = !!answers?.has(check.inputs);
          return { hidden: check.hidden, expected: check.expected, answered, actual: answered ? canon(answers.get(check.inputs)) : undefined };
        });
        // Answers too large to read whole count as no report.
        last = { of, result: fitting("fixVerdict", { settled: ended, report: !!answers, paths, checks })
          ?? verdict("fixVerdict", { settled: ended, report: false, paths, checks: [] }) };
        known.delete(name);
        if (known.size >= 20) known.delete(known.keys().next().value);
        known.set(name, last);
      }
      return { fix: { repo: fix.repo, operation: fix.operation, example: fix.example, created_at: fix.created_at, ...last.result } };
    },
    /** The task IDs of the account's fixes in a project, newest first. */
    ids(email, scope) {
      return Object.entries(account(email).fixes ?? {}).filter(([key]) => key.startsWith(scope + "/"))
        .sort(([, a], [, b]) => String(b.created_at).localeCompare(String(a.created_at))).map(([key]) => key.slice(scope.length + 1));
    },
    /** Asks an agent to fix one failed example of the board. submit sends the task and answers its ID. */
    async request(email, scope, bot, body, { board }, submit) {
      const operation = list(board.operations).find(row => row.operation === body.operation);
      const example = operation?.examples.find(row => row.id === body.example);
      const rest = list(operation?.examples).filter(row => row !== example && row.expected !== undefined);
      const hidden = list(account(email).vault?.[scope]).filter(entry => entry.operation === body.operation);
      // How long each input is, so the rule can keep the task within what one agent reads.
      const size = row => canon(row.inputs).length;
      const plan = verdict("fixRequest", { bot: !!bot, found: !!example, status: example?.status, hidden: hidden.length, others: rest.length,
        size: example ? size(example) : 0, hidden_size: hidden.reduce((sum, row) => sum + size(row), 0), sizes: rest.map(size) });
      if (plan.code) return { code: plan.code };
      const checks = [example, ...rest.slice(0, plan.others), ...hidden].map((row, index) =>
        ({ inputs: canon(row.inputs), expected: canon(row.expected), hidden: index > plan.others }));
      // The inputs in one sorted list, so nothing tells the hidden ones from those of the spec.
      const cases = [...new Set(checks.map(check => check.inputs))].sort();
      // The rule names the task and writes it in two parts. The inputs to work out go between them, one on a line.
      const brief = verdict("fixBrief", { operation: operation.operation, example: example.id, file: operation.file, revision: operation.revision, rule: example.rule,
        inputs: canon(example.inputs), expected: canon(example.expected),
        answers: example.targets.filter(target => target.status === "failed").map(target => ({ target: target.target, actual: canon(target.actual) })) });
      if (brief.code) return { code: brief.code };
      const prompt = [brief.head, ...cases, brief.tail].join("\n");
      const task_id = await submit({ prompt, repo: board.repo, title: brief.title });
      await saveAccount(email, previous => ({ fixes: { ...previous.fixes, [keyOf(scope, task_id)]:
        { repo: board.repo, operation: operation.operation, example: example.id, revision: operation.revision, checks, created_at: time() } } }));
      return { task_id };
    },
    /** Forgets the fix of a job that is deleted. */
    without(fixes, scope, id) {
      const { [keyOf(scope, id)]: gone, ...rest } = fixes ?? {};
      return rest;
    },
  };
}
