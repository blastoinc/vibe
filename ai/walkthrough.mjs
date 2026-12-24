import { coreRequest, coreUrl } from "./trust.mjs";

const done = new Set();
const inflight = new Map();

function personalTokens(env) {
  const tokens = new Set();
  try {
    for (const token of Object.values(JSON.parse(env.VIBE_CORE_USER_TOKENS || "{}"))) {
      if (typeof token === "string" && token.trim()) tokens.add(token);
    }
  } catch {}
  return tokens;
}

export function personalCoreToken(env, email) {
  try {
    const token = JSON.parse(env.VIBE_CORE_USER_TOKENS || "{}")[email];
    return typeof token === "string" && token.trim() ? token : "";
  } catch {
    return "";
  }
}

export function resetWalkthroughAcks() {
  done.clear();
  inflight.clear();
}

// Fire-and-forget. Callers must not await this on login or startup.
export function acknowledgeCoreWalkthrough({ env = process.env, send = fetch, token } = {}) {
  const base = coreUrl(env);
  if (!base || typeof token !== "string" || !token.trim()) return Promise.resolve();
  const key = base.replace(/\/+$/, "") + "\0" + token;
  if (done.has(key)) return Promise.resolve();
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    try {
      const state = await coreRequest({ env, send }, "/api/state?project=default", { token, timeout: 4000 });
      if (!state.ok) return;
      const progress = await coreRequest({ env, send }, "/api/setup/walkthrough/progress", {
        token, body: { client: "vibe" }, timeout: 4000,
      });
      if (progress.ok) done.add(key);
    } catch {}
    finally { inflight.delete(key); }
  })();
  inflight.set(key, job);
  return job;
}

export function acknowledgeSignedIn(options, email) {
  const token = personalCoreToken(options.env ?? process.env, email);
  return token ? acknowledgeCoreWalkthrough({ ...options, token }) : Promise.resolve();
}

export function acknowledgeStartup({ env = process.env, send = fetch, service = false } = {}) {
  const tokens = personalTokens(env);
  if (service) {
    const token = env.CORE_API_TOKEN || env.VIBE_CORE_TOKEN;
    if (typeof token === "string" && token.trim()) tokens.add(token);
  }
  return Promise.all([...tokens].map(token => acknowledgeCoreWalkthrough({ env, send, token })));
}
