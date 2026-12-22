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
