import { invoke } from "./blasto-runtime.mjs";
import { checkIn } from "../ai/check-in.mjs";
import { languagePreferences } from "../website/public/vibe/languages.mjs";
import { t } from "../website/public/vibe/i18n.mjs";

export const decide = (op, facts) => invoke(op, JSON.stringify(facts));
export const noStore = () => ({ "Cache-Control": invoke("cache") });

export function locale(request) {
  return decide("locale", [...languagePreferences(request.headers.get("accept-language"))]);
}

export async function licensed(request, env, gateway) {
  const result = await checkIn({ env, liveOnly: true });
  const action = decide("gate", {
    valid: result.valid === true, status: result.status ?? "", gateway, path: new URL(request.url).pathname,
  });
  if (action === "origin" || action === "switcher" || action === "durable") return { action, result };
  return { response: denied(request, action, result) };
}

export function denied(request, action, result = { ok: false }) {
  const { status, code, key } = JSON.parse(invoke("denial", action));
  const error = t(key, locale(request));
  return Response.json({ ...result, error, code: code || undefined }, { status, headers: noStore() });
}
