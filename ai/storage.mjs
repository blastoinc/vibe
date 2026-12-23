// Fields ending in ? may be omitted. The workspace uses the same schema.
export const fields = {
  database: {
    hyperdrive: ["binding", "hyperdrive_id", "connection_env?"],
    d1: ["binding", "database_id"],
    mysql: ["connection_env"],
    local: ["path?"],
  },
  object_storage: {
    local: ["path?"],
    r2: ["binding", "bucket", "endpoint?", "prefix?"],
    s3: ["bucket", "region", "endpoint?", "prefix?", "access_key_env", "secret_key_env"],
    azure_blob: ["account", "container", "endpoint?", "prefix?", "credential_env"],
    gcs: ["bucket", "project_id", "endpoint?", "prefix?", "credential_env"],
  },
};

export const providers = Object.fromEntries(Object.entries(fields).map(([key, options]) =>
  [key, Object.keys(options)]));

export function localConfig() {
  return { database: { provider: "local" }, object_storage: { provider: "local" } };
}

function valid(key, value) {
  if (typeof value !== "string" || !value || value.trim() !== value) return false;
  if (key === "binding" || key.endsWith("_env")) return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
  if (key === "endpoint") {
    if (!/^https?:\/\/[^/?#\s]+/i.test(value) || /[?#@\s\\]/.test(value)) return false;
    return URL.canParse(value);
  }
  if (key === "path" || key === "prefix") return !/[?&#=\r\n]|:\/\//.test(value);
  return /^[\w.-]+$/.test(value);
}

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

// Only report schema names. Unknown keys and invalid values may contain credentials.
export function checkStorage(config) {
  const checks = [];
  function check(field, ok) {
    checks.push({ field, ok: Boolean(ok) });
  }
  check("config", record(config) && Object.keys(config).every(key => Object.hasOwn(fields, key)));
  for (const [group, options] of Object.entries(fields)) {
    const section = config?.[group];
    const provider = section?.provider;
    const supported = record(section) && providers[group].includes(provider);
    check(group + ".provider", supported);
    if (!supported) continue;
    const allowed = new Set(["provider"]);
    for (const spec of options[provider]) {
      const key = spec.replace(/\?$/, "");
      allowed.add(key);
      if (spec.endsWith("?") && !Object.hasOwn(section, key)) continue;
      check(group + "." + key, valid(key, section[key]));
    }
    check(group + ".fields", Object.keys(section).every(key => allowed.has(key)));
  }
  return checks;
}
