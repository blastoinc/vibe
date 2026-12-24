import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { allows, ask, catalog, holds } from "../blasto/facts.mjs";

export function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

// Reject duplicate keys and rounded decimal literals before reviewing a proposal.
export function read(path, limit = 8192) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw Error();
    const bytes = Buffer.alloc(stat.size + 1);
    if (readSync(fd, bytes) !== stat.size) throw Error();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, stat.size));
    // A colon outside a JSON string introduces one object member.
    let members = text.replace(/"(?:[^"\\]|\\.)*"/g, "").split(":").length - 1;
    const data = JSON.parse(text, (_, value, token) => {
      if (typeof value === "number" && !/^(0|[1-9][0-9]*)$/.test(token.source)) throw Error();
      if (value && typeof value === "object" && !Array.isArray(value)) members -= Object.keys(value).length;
      return value;
    });
    if (members !== 0) throw Error();
    return data;
  } catch {
    throw Error("Use a regular UTF-8 JSON file up to " + limit / 1024 +
      " KiB with unique keys and unsigned whole numbers.");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function exact(row, keys, message = "Unexpected fields. Use the example format and omit answers, examples and private data.") {
  requireThat(row && typeof row === "object" && !Array.isArray(row) &&
    Object.keys(row).length === keys.length && keys.every(k => Object.hasOwn(row, k)), message);
}

// blasto/context.blasto owns the operations, their teaching order and their questions.
export const operations = new Map(catalog("contextCatalog").map(([operation, signature]) => [operation, {
  ...signature,
  priority: inputs => Number(ask("contextPriority", { operation, ...inputs })),
  ask: inputs => ask("contextAsk", { operation, ...inputs }),
}]));

export function validateContext(context) {
  exact(context, ["version", "operation", "revision", "purpose", "inputs", "output"]);
  const signature = operations.get(context.operation);
  requireThat(signature && context.version === signature.version &&
    holds("withinRange", { value: context.revision, min: 1, max: 4294967295 }) &&
    isDeepStrictEqual(context.inputs, signature.inputs) &&
    isDeepStrictEqual(context.output, signature.output), "Use a supported operation and signature.");
  requireThat(context.purpose === signature.purpose, "Use the exact purpose from the matching sample context.");
}

export function checkId(id) {
  requireThat(allows("shortId", id), "Use a short scenario ID.");
}

export function checkInputs(context, inputs) {
  exact(inputs, Object.keys(context.inputs));
  for (const [key, { min, max }] of Object.entries(context.inputs)) {
    requireThat(holds("withinRange", { value: inputs[key], min, max }),
      key + " must be a whole number from " + min + " to " + max + ".");
  }
}
