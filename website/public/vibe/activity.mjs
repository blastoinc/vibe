// Turns raw task events into plain-language steps. Each step names a coding.activity.* phrase.
const checks = /(?:^|[\s:._/-])(?:tests?|lint|build|check|typecheck|tsc|vet|clippy|pytest|spec|analyze|verify)(?![a-z])/i;
const programs = [
  ["changes", /^(?:git|gh)$/],
  ["searching", /^(?:[ef]?grep|rg|ag|ack|find|fd|glob|select-string)$/],
  ["reading", /^(?:cat|head|tail|less|more|nl|bat|ls|tree|wc|stat|sed|awk|jq|open|get-content)$/],
  ["editing", /^(?:apply_patch|patch|tee|touch|mkdir|mv|cp|rm)$/],
  ["checks", /^(?:tsc|eslint|prettier|biome|stylelint|jest|vitest|playwright|pytest|ruff|mypy|shellcheck|phpunit|rspec|ctest|make)$/],
  ["web", /^(?:curl|wget)$/],
];
// The order matters: WebSearch looks things up, and TodoWrite plans.
const tools = [
  ["planning", /\b(?:todo|plan)\b/],
  ["thinking", /\b(?:think|thinking|reasoning)\b/],
  ["changes", /\b(?:git|gh|github|diff|commit|pull)\b/],
  ["web", /\b(?:web|fetch|browser|http|url)\b/],
  ["searching", /\b(?:grep|glob|search|find|rg)\b/],
  ["editing", /\b(?:edit|write|patch|replace|create|delete)\b/],
  ["reading", /\b(?:read|cat|open|view|list|ls)\b/],
  ["checks", /\b(?:tests?|lint|build|check|tsc|verify)\b/],
];
const shell = /\b(?:bash|shell|terminal|exec|execute|command)\b/;
const match = (rules, text) => rules.find(([, pattern]) => pattern.test(text))?.[0];

function commandStep(value) {
  const command = (Array.isArray(value) ? value.join(" ") : String(value ?? "")).trim()
    .replace(/^(?:bash|shell|command|tool)\s*:\s*/i, "").replace(/^\S*sh\s+-\w*c\s+["']?/, "");
  for (const part of command.split(/&&|\|\||[;|\n]/)) {
    const [program = "", ...rest] = part.trim().replace(/^(?:(?:sudo|env|time|\w+=\S*)\s+)+/, "").split(/\s+/);
    const name = program.split("/").at(-1).toLowerCase(), args = rest.join(" ");
    if (/^(?:cat|echo|printf)$/.test(name) && /(?:^|[^\d&=-])>>?\s*(?!\/dev\/|&)\S/.test(args) ||
      /^(?:sed|perl)$/.test(name) && /(?:^|\s)-\w*i/.test(args)) return "editing";
    const step = match(programs, name);
    if (step) return step;
    if (/^(?:npm|pnpm|yarn|bun|npx|node|deno|python3?|uv|poetry|cargo|go|dotnet|mvn|gradlew?|flutter|dart|swift|php|composer|bundle|rake|just|turbo)$/.test(name) &&
      checks.test(args)) return "checks";
  }
  return "command";
}

function toolStep(event) {
  const data = event.data ?? {}, input = data.input ?? {};
  const name = [data.name, data.tool_name, data.tool].find(value => typeof value === "string") ??
    String(event.summary ?? "").replace(/^tool\s*:\s*/i, "").match(/^[\w-]+/)?.[0] ?? "";
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  if (shell.test(words)) return commandStep(input.command ?? input.cmd);
  const step = match(tools, words);
  if (step) return step;
  if (input.command) return commandStep(input.command);
  if (input.url) return "web";
  if (input.pattern || input.query) return "searching";
  if (input.file_path) return input.content || input.new_string ? "editing" : "reading";
  return "tool";
}

export function activityStep(event) {
  const type = String(event?.type ?? "");
  if (type === "thinking") return "thinking";
  if (type === "file_edit") return "editing";
  if (type === "command") return commandStep(event.data?.input?.command ?? event.data?.command ?? event.summary);
  if (type === "tool_call") return toolStep(event);
  return /^(?:assistant|message|text|reply|response)|_(?:message|text|reply)$/.test(type) ? "writing" : "working";
}

const cut = (text, limit) => {
  const letters = [...text];
  return letters.length > limit ? letters.slice(0, limit - 1).join("").trimEnd() + "…" : text;
};
const inRepo = text => text.replaceAll("\\", "/").replace(/[^\s"'=]*\/blasto-node-[^/\s]+\/worktree\/?/g, "");
const fileName = path => inRepo(path).replace(/^(?:\/|~|\w:).*?([^/]+\/[^/]+)$/, "$1");
// The program without its shell, folder change, settings, and the sign-in and query of an address, because those can hold a secret.
const program = command => inRepo([command].flat().at(-1).trim().replace(/^\S*sh\s+-\w*c\s+(["'])([^]*)\1$/, "$2"))
  .replace(/(:\/\/)(?:[^\s/@]*@)?([^\s?#"'`)]*)[^\s"'`)]*/g, "$1$2").replace(/^cd\b[^&;\n]*(?:&&|;|\n)\s*/, "").replace(/(^|\s)[A-Z_][A-Z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)/g, "$1");
// What a step works on: its file, command, search, page or current plan item, on one line. Never file contents, output or thoughts.
// Core masks known secrets before Vibe gets the event, and it cuts a large one to the start of its JSON.
export function stepDetail(event) {
  const { data } = event ?? {}, item = data?.item, input = data?.input ?? item?.arguments ?? item ?? data ?? {}, command = input.command ?? input.cmd;
  try {
    const path = input.file_path ?? JSON.parse(/"file_path": ?("(?:[^"\\]|\\.)*")/.exec(data.preview)?.[1] ?? null);
    const text = path ? fileName(path) : input.description ?? (command ? program(command) :
      input.url ? input.url.replace(/^\w+:\/+(?:[^/]*@)?|\/?(?:[?#].*)?$/g, "") : input.pattern ?? input.query ?? (input.path ? fileName(input.path) :
        input.changes?.map(change => fileName(change.path)).join(", ") ?? input.todos.find(todo => todo.status === "in_progress").content));
    return cut(text.trim().split("\n")[0].replace(/\s+/g, " "), 120);
  } catch {
    return "";
  }
}

const codeLine = /^(?:[{}\]<]|\[(?![^\]\n]+\]\()|\$ |\/\/|@@|diff --git|(?:---|\+\+\+) \S|at \S+ ?\(|(?:const|let|var) [\w${[, }\]]+=|(?:async )?function\b.*\(|import .*["']|def \w+\(|\[?\d{4}-\d\d-\d\d[T ]\d|(?:ERROR|WARN|INFO|DEBUG)\b|(?:\w+: )?\S+:\d+(?::\d+)?:)|[;{}]$|=>/;

const json = /^(?:\{|\[(?![^\]\n]+\]\())/;
// The AI's own progress note. Core sends at most 2,000 letters of it. Empty when it is JSON, code or a log.
export function messageText(summary, limit = 2000) {
  const text = String(summary ?? "").trim();
  if (json.test(text)) return "";
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, "").split("\n")
    .filter(line => !codeLine.test(line.trim().replace(/`[^`]*`/g, "code"))).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (prose.length * 2 < text.length) return "";
  return cut(prose, limit);
}

// Known reasons that a worker gives for a failed task, in both worker languages. They are matched by their
// opening words because the installed workers send no error code. Any other error stays out of the page.
const failures = [
  ["task_failed_time", /^timed out after (\d+(?:\.\d+)?)s$/, seconds => ({ minutes: Math.max(1, Math.round(seconds / 60)) })],
  ["task_failed_github", /^(?:Could not get|No se pudo obtener) ([\w.-]+\/[\w.-]+) (?:from|de) GitHub\b/, repo => ({ repo })],
  ["task_failed_sign_in", /^(?:The AI provider (?:session expired|isn't signed in)|La sesión del proveedor de IA caducó|El proveedor de IA no tiene la sesión iniciada)/],
];
export function taskFailure(error) {
  for (const [key, pattern, values] of failures) {
    const found = pattern.exec(String(error ?? ""));
    if (found) return { key, values: values?.(found[1]) ?? {} };
  }
  return { key: "task_failed", values: {} };
}

// The latest steps, oldest first. Readable messages keep their text, repeats share one line,
// and only a running task has a current step. Status codes and output never replace that step.
// The answer of a finished turn is its report, so the message that carried it is left out.
// written is what the page last showed of a message on its way. The finished message keeps that length until the next one starts.
export function activitySteps(job, limit = 40, written = "") {
  const lines = [], running = job.status === "running";
  const partial = running && typeof job.partial === "string" && !json.test(job.partial.trim()) ? job.partial.trim() : "";
  const newest = running && !partial && written && job.events?.findLast(event => activityStep(event) === "writing");
  const finished = String(newest?.summary ?? "").trim();
  const whole = finished.startsWith(written.trim().slice(0, 100)) && (finished.length < written.length ? written.trim() : finished);
  const report = String(job.report ?? "").trim();
  const answered = summary => report && report.startsWith(String(summary ?? "").replace(/\.\.\.\[truncated\]$/, "").trim() || "\n");
  let last = { step: "working" };
  for (const event of job.events ?? []) {
    if (["status", "stdout"].includes(event.type)) continue;
    const step = activityStep(event);
    if (!running && step === "writing" && answered(event.summary)) continue;
    const text = step === "writing" ? event === newest && whole || messageText(event.summary) : "";
    const detail = ["thinking", "writing", "working"].includes(step) ? "" : stepDetail(event), previous = lines.at(-1);
    const line = text ? { text, current: false } : { step, ...(detail && { detail }), current: false };
    last = text ? { step: "working" } : line;
    if (step === "working") continue;
    if (previous?.step !== line.step || previous?.text !== line.text || previous.detail && detail && previous.detail !== detail) lines.push(line);
    else if (detail) previous.detail = detail;
  }
  if (partial) {
    lines.push({ text: partial, current: false });
    last = { step: "writing" };
  }
  if (running) {
    const same = lines.at(-1)?.step === last.step && lines.pop();
    lines.push({ ...last, ...same, current: true });
  }
  return lines.slice(-limit);
}

// Splits a unified diff into files with counts and the line numbers of the new version.
export function patchFiles(patch) {
  const files = [];
  let file, before = 0, after = 0, number = 0;
  const start = name => { file = { name, added: 0, removed: 0, lines: [] }; files.push(file); before = after = 0; };
  const started = () => file.lines.some(line => line.kind !== "mode");
  const path = value => value.replace(/\t.*$/, "").replace(/^"(.*)"$/, "$1").replace(/^[ab]\//, "");
  const lines = String(patch ?? "").split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    const inside = (before > 0 || after > 0) && !line.startsWith("diff --git "), mark = line[0];
    if (inside && mark !== "\\") {
      const kind = mark === "+" ? "add" : mark === "-" ? "del" : "same";
      if (kind !== "add") before--;
      if (kind !== "del") after--;
      if (kind === "add") file.added++;
      if (kind === "del") file.removed++;
      file.lines.push({ kind, number: kind === "del" ? 0 : number++, text: line.slice(1) });
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/.exec(line);
    if (hunk) {
      if (!file) start("");
      if (started()) file.lines.push({ kind: "hunk", number: 0, text: hunk[4] });
      [before, number, after] = [Number(hunk[1] ?? 1), Number(hunk[2]), Number(hunk[3] ?? 1)];
    } else if (line.startsWith("diff --git ")) start(/ "?b\/(.+?)"?$/.exec(line)?.[1] ?? "");
    else if (line.startsWith("--- ")) {
      if (!file || started()) start("");
      if (!line.startsWith("--- /dev/null")) file.name ||= path(line.slice(4));
    } else if (line.startsWith("+++ ") && file) {
      if (!line.startsWith("+++ /dev/null")) file.name = path(line.slice(4));
    } else if (/^(?:(?:old|new) mode|(?:rename|copy) (?:from|to)) /.test(line) && file) {
      file.name = /^(?:rename|copy) to (.+)/.exec(line)?.[1] ?? file.name;
      file.lines.push({ kind: "mode", number: 0, text: line });
    } else if (line.startsWith("Binary files ") && file) file.lines.push({ kind: "hunk", number: 0, text: line });
    // "\ No newline at end of file" follows the line it describes, so a missing final newline stays visible.
    else if (line.startsWith("\\") && file) file.lines.push({ kind: "mode", number: 0, text: line });
    else if (mark !== "\\" && (!file || !file.name)) {
      // A fragment without headers still shows its changed lines.
      if (!file) start("");
      const kind = mark === "+" ? "add" : mark === "-" ? "del" : "same";
      if (kind === "add") file.added++;
      if (kind === "del") file.removed++;
      file.lines.push({ kind, number: 0, text: kind === "same" ? line : line.slice(1) });
    }
  }
  return files;
}
