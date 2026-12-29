// The models a session may ask for. ids match blasto/models.blasto, which validates them on the server.
// speed is the family tier from Blasto Core. effort is only offered where the model supports it.
export const efforts = ["", "low", "medium", "high"];
export const models = [
  { id: "claude/haiku", name: "Claude Haiku", speed: "fast" },
  { id: "claude/sonnet", name: "Claude Sonnet", speed: "standard", effort: true },
  { id: "claude/opus", name: "Claude Opus", speed: "deep", effort: true },
  { id: "codex/gpt-6-luna", name: "Codex GPT-6 Luna", speed: "fast", effort: true },
  { id: "codex/gpt-6.2-sol", name: "Codex GPT-6.2 Sol", speed: "deep", effort: true },
  { id: "gemini/flash-lite", name: "Gemini Flash Lite", speed: "fast" },
  { id: "gemini/flash", name: "Gemini Flash", speed: "standard" },
  { id: "gemini/pro", name: "Gemini Pro", speed: "deep" },
];

// A saved choice as { model, effort }. Anything unknown becomes Automatic.
export function readChoice(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { return { model: "auto", effort: "" }; }
  const row = models.find(item => item.id === value?.model);
  return row ? { model: row.id, effort: row.effort && efforts.includes(value.effort) ? value.effort : "" } : { model: "auto", effort: "" };
}

// The body fields for tasks/submit. Without a choice nothing is sent, and the server takes the user's default.
export const choiceFields = choice => choice ? { model_choice: choice.model, ...(choice.effort && { effort: choice.effort }) } : {};

export const choiceName = ({ model }) => models.find(item => item.id === model)?.name;
export const modelSlug = id => id.replace(/[^a-z0-9]+/g, "_");
