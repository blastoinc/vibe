import { catalog, verdict } from "../blasto/facts.mjs";

// blasto/storage.blasto owns the settings and their checks. Fields ending in ? may be omitted.
// The workspace uses the same schema.
export const fields = catalog("storageCatalog");

export const providers = Object.fromEntries(Object.entries(fields).map(([key, options]) =>
  [key, Object.keys(options)]));

export function localConfig() {
  return { database: { provider: "local" }, object_storage: { provider: "local" } };
}

const record = value => !!value && typeof value === "object" && !Array.isArray(value);
const spaces = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const hasAny = (value, chars) => [...chars].some(char => value.includes(char));
const trimmed = value => {
  let start = 0;
  let end = value.length;
  while (start < end && spaces.includes(value[start])) start++;
  while (end > start && spaces.includes(value[end - 1])) end--;
  return start === 0 && end === value.length;
};

// Shape of one setting. The value itself, which may hold credentials, stays here.
function shape(value) {
  if (typeof value !== "string" || value.length > 70000) return { text: false };
  const small = value.toLowerCase();
  const host = small.startsWith("https://") ? small.slice(8) : small.startsWith("http://") ? small.slice(7) : "";
  return {
    text: true,
    filled: value !== "" && trimmed(value),
    ident: /^[A-Za-z_][A-Za-z0-9_]*$/.test(value),
    endpoint: host !== "" && !host.startsWith("/") && !hasAny(value, "?#@\\" + spaces),
    path: !hasAny(value, "?&#=" + "\n\r") && !value.includes("://"),
    wordy: /^[A-Za-z0-9_.-]+$/.test(value),
  };
}

// Only report schema names. Unknown keys and invalid values may contain credentials,
// so Blasto receives field counts, known provider names and the shape of known settings, never values or unknown names.
export function checkStorage(config) {
  const parses = Object.fromEntries(Object.keys(fields).map(group => {
    const endpoint = config?.[group]?.endpoint;
    return [group, typeof endpoint === "string" && URL.canParse(endpoint)];
  }));
  const evidence = { parses, config: {
    record: record(config),
    count: record(config) ? Object.keys(config).length : 0,
  } };
  for (const [group, options] of Object.entries(fields)) {
    if (!record(config) || config[group] === undefined) continue;
    const section = config[group];
    const known = typeof section?.provider === "string" && Object.hasOwn(options, section.provider) ? section.provider : "";
    const entry = { record: record(section), count: record(section) ? Object.keys(section).length : 0, provider: known, fields: {} };
    if (record(section) && known) {
      for (const spec of options[known]) {
        const key = spec.replace(/\?$/, "");
        if (section[key] !== undefined) entry.fields[key] = shape(section[key]);
      }
    }
    evidence.config[group] = entry;
  }
  return verdict("storageChecks", evidence);
}
