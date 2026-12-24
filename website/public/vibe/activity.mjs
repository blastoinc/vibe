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

const codeLine = /^(?:[{}[\]<]|\$ |\/\/|@@|diff --git|(?:---|\+\+\+) \S|at \S+ ?\(|(?:const|let|var) [\w${[, }\]]+=|(?:async )?function\b.*\(|import .*["']|def \w+\(|\[?\d{4}-\d\d-\d\d[T ]\d|(?:ERROR|WARN|INFO|DEBUG)\b|(?:\w+: )?\S+:\d+(?::\d+)?:)|[;{}]$|=>/;

// The AI's own progress note, trimmed for the feed. Empty when it is JSON, code or a log.
export function messageText(summary, limit = 300) {
  const text = String(summary ?? "").trim();
  if (/^[{[]/.test(text)) return "";
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, "").split("\n")
    .filter(line => !codeLine.test(line.trim().replace(/`[^`]*`/g, "code"))).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (prose.length * 2 < text.length) return "";
  const letters = [...prose];
  return letters.length > limit ? letters.slice(0, limit - 1).join("").trimEnd() + "…" : prose;
}

// The latest steps, oldest first. Readable messages keep their text, repeats share one line,
// and only a running task has a current step. Status codes and output never replace that step.
export function activitySteps(job, limit = 12) {
  const lines = [];
  let last = "working";
  for (const event of job.events ?? []) {
    if (["status", "stdout"].includes(event.type)) continue;
    const step = activityStep(event), text = step === "writing" ? messageText(event.summary) : "";
    last = text ? "working" : step;
    const line = text ? { text, current: false } : { step, current: false }, previous = lines.at(-1);
    if (step !== "working" && (previous?.step !== line.step || previous?.text !== line.text)) lines.push(line);
  }
  if (job.status === "running") {
    if (lines.at(-1)?.step === last) lines.pop();
    lines.push({ step: last, current: true });
  }
  return lines.slice(-limit);
}
