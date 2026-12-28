// Runtime bridge for typed evidence. blasto/facts.blasto documents the format and owns every rule.
import { invoke } from "./blasto-runtime.mjs";

// A compiled program reads at most 1,024 map entries and 1 MB of input.
const MAX_FACTS = 1000;
const MAX_ENTRIES = 512;
const MAX_TEXT = 70000;
const MAX_TOTAL = 150000;

const escaped = key => key.replaceAll("~", "~0").replaceAll("/", "~1").toWellFormed();

// Flattens one JSON value. What does not fit is marked as too large, so the rules refuse it.
// cut says whether anything was marked that way.
function flatten(value) {
  const map = {};
  let left = MAX_FACTS;
  let room = MAX_TOTAL;
  let cut = false;
  const large = (key, fact) => { cut = true; return put(key, fact); };
  function put(key, fact) {
    left--;
    room -= key.length;
    map[key] = fact;
  }
  function add(key, item) {
    if (item === null) return put(key, "z");
    if (typeof item === "boolean") return put(key, item ? "t" : "f");
    if (typeof item === "number") {
      return put(key, Number.isSafeInteger(item) ? "i" + item : Number.isFinite(item) ? "n" + item : "x");
    }
    if (typeof item === "string") {
      if (item.length > MAX_TEXT || item.length > room) return large(key, "l" + item.length + ":");
      room -= item.length;
      return put(key, "s" + item.length + ":" + item.toWellFormed());
    }
    if (typeof item !== "object") return put(key, "x");
    const list = Array.isArray(item);
    const names = Object.keys(item);
    const size = list ? item.length : names.length;
    const keys = names.reduce((sum, name) => sum + key.length + name.length + 1, 0);
    if (size > MAX_ENTRIES || size >= left || keys > room) return large(key, list ? "A" : "O");
    put(key, (list ? "a" : "o") + size);
    for (const name of names) if (item[name] !== undefined) add(key + "/" + escaped(name), item[name]);
  }
  for (const [name, item] of Object.entries(value)) if (item !== undefined) add("/" + escaped(name), item);
  return { text: JSON.stringify(map), cut };
}
export const facts = value => flatten(value).text;

const answers = new Map();
/** The answer of an operation without input. It never changes, so it is read once. */
export function catalog(op) {
  if (!answers.has(op)) answers.set(op, JSON.parse(invoke(op)));
  return answers.get(op);
}

export const ask = (op, value) => invoke(op, facts(value));
export const holds = (op, value) => ask(op, value) === "true";
export const verdict = (op, value) => JSON.parse(ask(op, value));
/** The verdict on a value that fits in one question whole. Without an answer the caller asks about less at a time. */
export function fitting(op, value) {
  const { text, cut } = flatten(value);
  return cut ? undefined : JSON.parse(invoke(op, text));
}

// The answers of one learned context rule for many rows. Runs of the program start fresh and block
// the event loop, so rows share a run up to the size that a program reads.
const MAX_ROWS = 250;
export function each(op, rows) {
  const answers = [];
  let batch = [], room = MAX_TOTAL;
  function run() {
    if (batch.length === 1) answers.push(invoke(op, batch[0]));
    else if (batch.length) answers.push(...JSON.parse(invoke("contextEach", JSON.stringify([op, ...batch]))));
    batch = [];
    room = MAX_TOTAL;
  }
  for (const row of rows) {
    const text = facts(row);
    if (batch.length === MAX_ROWS || text.length > room) run();
    batch.push(text);
    room -= text.length;
  }
  run();
  return answers;
}

// Operations that take one text. No rule accepts a NUL, which an argument cannot carry.
export const plain = (op, text) => invoke(op, text.replaceAll("\0", "\ufffd").toWellFormed());
export const allows = (op, text) => typeof text === "string" && text.length <= MAX_TEXT && plain(op, text) === "true";
