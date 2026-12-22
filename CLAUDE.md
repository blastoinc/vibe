# Blasto Vibe

@AGENTS.md

Read `spec/service.json` before making any change.

For tenancy, project sharing, bot activity and marking, guided setup or email work, follow the Collaboration rules in `AGENTS.md`.

## Localization

Every PR must follow spec/i18n.json. Localize all user-facing copy through
website/public/vibe/i18n.mjs and both en/es catalogs with identical keys and
placeholders and no empty values. Use datetime.mjs for English and Spanish
dates and times. Never hardcode English formats or show raw timestamps.
Keep locale fields additive and preserve offline schemas and machine prompts.
Run node ai/test-i18n.mjs and node ai/test-vibe.mjs on Node 22 before submitting.

## Help & Docs

Keep the frozen help articles in both catalogs with matching stable IDs and
update the release in `ai/help.mjs` when shipping a new version. Preserve the
desktop shortcuts and authenticated routes. Use only the signed-in account's
Core token and server-selected Vibe guides. Keep chat history scoped to the
account in sessionStorage. CI runs the help coverage through `ai/test-vibe.mjs`.

## Trust & Guardrails

Follow Blasto Core's `spec/trust-guardrails.blasto.json` v1. Discover each flag
before use. Keep personal credentials and task leases server-side. Use the
verified account, never a project grant or caller-supplied identity. Gate
downstream effects with one allowed commit. Use existing Core routes directly.
Send one signal per bot failure and let Core count and pause. Reset and resume
are separate, explicit actions. Keep previews and audit data redacted.
