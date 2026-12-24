import { catalog, verdict } from "../blasto/facts.mjs";

// blasto/storage.blasto owns the settings and their checks. Fields ending in ? may be omitted.
// The workspace uses the same schema.
export const fields = catalog("storageCatalog");

export const providers = Object.fromEntries(Object.entries(fields).map(([key, options]) =>
  [key, Object.keys(options)]));

export function localConfig() {
  return { database: { provider: "local" }, object_storage: { provider: "local" } };
}

// Only report schema names. Unknown keys and invalid values may contain credentials.
export function checkStorage(config) {
  const parses = Object.fromEntries(Object.keys(fields).map(group => {
    const endpoint = config?.[group]?.endpoint;
    return [group, typeof endpoint === "string" && URL.canParse(endpoint)];
  }));
  return verdict("storageChecks", { config, parses });
}
