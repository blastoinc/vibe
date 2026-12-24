// Runtime bridge for Blasto workspace project archive policy. Policy lives in main.blasto.
import { invoke } from "./blasto-runtime.mjs";

const text = value => typeof value === "string" ? value : "";

function facts({ role, method, section, archived, includeArchived } = {}) {
  return {
    role: text(role),
    method: text(method),
    section: text(section),
    archived: archived === true,
    includeArchived: includeArchived === true,
  };
}

export function projectLifecycle(input) {
  return JSON.parse(invoke("projectLifecycle", JSON.stringify(facts(input))));
}

export function projectListed(archived, includeArchived = false) {
  return invoke("projectListed", JSON.stringify(facts({ archived, includeArchived }))) === "true";
}
