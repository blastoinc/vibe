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

## Commercial deployments

Follow [self-hosting](docs/self-hosting.md). Keep source maps disabled and
runtime images free of server sources, tests and secrets. Gate every HTTP
launcher with Ed25519 verification and live check-in, including loopback
with BLASTO_LOCAL_MODE=true. Preserve data and propagate suspended_unpaid
as HTTP 402 with LICENSE_SUSPENDED and renewUrl. Never grant offline grace.
Use formal usted in Spanish and avoid em dashes in both languages.
