import { invoke } from "./blasto-runtime.mjs";
import { languagePreferences } from "../website/public/vibe/languages.mjs";
import { t } from "../website/public/vibe/i18n.mjs";

export const decide = (op, facts) => invoke(op, JSON.stringify(facts));
export const noStore = () => ({ "Cache-Control": invoke("cache") });

// The compiled locale op traps above 1,024 list entries, and each tag's
// primary subtag is all it compares. Bound both before calling Blasto.
const MAX_LOCALE_ENTRIES = 1024;
const MAX_PRIMARY_SUBTAG = 64;

function boundedTag(tag) {
  const value = tag.trim();
  const dash = value.indexOf("-");
  return (dash < 0 ? value : value.slice(0, dash)).slice(0, MAX_PRIMARY_SUBTAG);
}

export function locale(request) {
  const entries = [];
  try {
    for (const { tag, weight } of languagePreferences(request.headers.get("accept-language"))) {
      if (entries.length >= MAX_LOCALE_ENTRIES) break;
      entries.push({ tag: boundedTag(tag), weight });
    }
    return decide("locale", entries);
  } catch {
    // Match the Node server, which falls back to English for unusable headers.
    return "en";
  }
}

export function denied(request, action) {
  const { status, code, key } = JSON.parse(invoke("denial", action));
  const error = t(key, locale(request));
  return Response.json({ ok: false, error, code: code || undefined }, { status, headers: noStore() });
}
