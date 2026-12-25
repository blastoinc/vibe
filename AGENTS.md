# Blasto Vibe: agent guide

For Claude Code, Codex and every other coding agent.

## Before any change

Read [`spec/service.blastospec`](spec/service.blastospec). It defines what Vibe provides, what it consumes from Blasto Core, and the invariants. Endpoints noted "Planned" are the target contract, not working code.

## Contracts

- Preserve every `provides` and `consumes` contract. Changes are additive, with sensible defaults for missing fields.
- Never remove or rename an endpoint, field or capability, or change a response shape or type. Un-updated Flutter apps must keep working.
- Responses the app already reads are flat JSON. Do not wrap them in an envelope.
- Change the spec in the **same PR** as any change to an API, contract, capability, storage rule or invariant.

Validate from the repo root, with `BLASTO` and `CORE` pointing at checkouts of `blastoinc/blasto` and `blastoinc/core`:

```sh
node "$BLASTO/spec/contracts.mjs" check spec/service.blastospec

# Cross-repo contracts
node "$BLASTO/spec/contracts.mjs" check spec/service.blastospec "$CORE/spec/service.blastospec" --strict-all

# Breaking changes against main (skip only while main has no spec)
base=$(mktemp) && git show origin/main:spec/service.json > "$base" &&
  node "$BLASTO/spec/contracts.mjs" check spec/service.blastospec --against "$base"
```

## Collaboration

- **Tenancy:** each user's tenant is isolated by default. Share projects only explicitly, with RBAC checked on the server.
- **Bots:** activity updates and item or milestone marks stay within the bot's granted scopes, are attributed server-side, and show in web, `vibe-mobile` and `bots-mobile`.
- **Setup:** keep the guided setup wizard and architecture walkthrough current with the architecture.
- **Email:** send through Core (Cloudflare Email Sending). Optional notifications honor preferences; verification and security/2FA email is always sent.

## App parity

When a feature or API changes, keep the Flutter app in step with its web counterpart: `blastoinc/vibe-mobile` with `blastoinc/vibe`, and `blastoinc/bots-mobile` with `blastoinc/bots`.

## Branding

Use only: Blasto, Blasto Core, Blasto Vibe, Blasto Bots, Blasto Inc, blastoinc, blasto.dev. Never use personal GitHub handles or legacy branding in UIs, docs, specs, agent guides or anything else users see.

## Worker language rule

All Worker and server business logic MUST stay in the Blasto language: routing,
validation, access rules, limits, statuses and plans. Write it in the
`blasto/*.blasto` modules, dispatch it from `blasto/main.blasto` and compile it
to `generated/blasto/program.wasm`. It MUST NOT move back to TypeScript or
JavaScript, and new rules MUST NOT start there.

TypeScript and JavaScript are only the runtime bridge: requests and responses,
Cloudflare and Node bindings, databases, HTTP calls, cryptography, static files
and the browser UI. `ai/*.mjs` and `worker/entry.mjs` pass plain facts through
`blasto/facts.mjs` or `blasto/policy.mjs` and act on the answer. Never pass
passwords, tokens or keys into the program.

Add each operation with its bridge call and Blasto tests in the same PR. Run
`node scripts/build-blasto.mjs --test-only`, `node scripts/build-blasto.mjs` and
`node --test worker/test-blasto.mjs`, then commit the program and `SHA256SUMS`.

## Standing rules

- Write clean, minimal code. No bloat and no unrequested refactoring.
- Never commit secrets.
- Never run Playwright or browser smoke tests locally; GitHub Actions CI runs them.
- Work on a separate branch and open a ready-for-review PR. Never push directly to `main`.

## Scheduled tasks

Follow [spec/schedules.blasto.json](spec/schedules.blasto.json) for project schedules and findings. Blasto Core owns timing and submission.

## Localization

Every PR must follow spec/i18n.blastospec. Localize all user-facing copy through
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
launcher with Ed25519 verification and check-in, including loopback
with BLASTO_LOCAL_MODE=true. Preserve data and propagate suspended_unpaid
as HTTP 402 with LICENSE_SUSPENDED and renewUrl.

Reuse a verified approval for up to 60 seconds. During transient Admin
failures (network errors, timeouts, redirects or other 3xx responses, 408,
429 or 5xx), reuse a previously verified signed manifest only until its
signed offline-grace deadline and never past expiry. If verification is
unavailable and no usable grace remains, return retryable HTTP 503
LICENSE_UNAVAILABLE. Authoritative denials (401, 402, 403, suspended,
revoked or expired) clear the cache immediately and return HTTP 402
LICENSE_SUSPENDED.

Use formal usted in Spanish and avoid em dashes in both languages.

## Compiled-only distribution

Customer packages (the Docker image and Cloudflare Worker bundles) contain only
minified production output. Never ship Vibe's raw server or browser source,
source maps, tests or specs. Build the Worker with `worker/build.mjs` and the
image with the multi-stage `Dockerfile`. CI checks both with
`scripts/verify-compiled.mjs`. This applies only to Vibe's own shipped code,
never to code customers write in Vibe.

## Trust & Guardrails

Follow Blasto Core's `spec/trust-guardrails.blasto.blastospec` v1. Discover each flag
before use. Keep personal credentials and task leases server-side. Use the
verified account, never a project grant or caller-supplied identity. Gate
downstream effects with one allowed commit. Use existing Core routes directly.
Send one signal per bot failure and let Core count and pause. Reset and resume
are separate, explicit actions. Keep previews and audit data redacted.

## Invite-only signup

New owners and members need a Blasto invite code in addition to the owner
key or member invitation. Send `invite_code` or `inviteCode` to
`POST /api/auth/signup`. Existing accounts sign in without a code.
Request access at [the waitlist](https://blasto.dev/#waitlist) or send
`name` and `email` to `POST /api/v1/waitlist` (alias `/api/waitlist`).

Keep BlastoSpec v5 in `spec/service.blastospec` aligned with Blasto Admin.
Redeem once on the server before creating the account. Reserve
`BLASTO_INVITE_CODES` for offline fixtures and CI. Keep English and formal
Spanish copy aligned and avoid long dashes in both languages.

Set `BLASTO_INVITE_SERVICE_SECRET` in the Worker or server secret manager
to the same value as in Blasto Admin. Only the backend sends it in
`X-Blasto-Service-Secret` during redemption. Never expose it to browsers
or forward browser `Origin` or `Sec-Fetch-Mode` headers. Without the secret
or offline override, signup returns 503 `INVITE_SERVICE_UNAVAILABLE`.
Existing accounts can still sign in.

## Core safety

Open-source [core-safety](https://github.com/blastoinc/core-safety) is always on in front of every Blasto Core deployment. It runs in enforce mode, blocks serious public safety harms and fails closed on content requests. It screens coding prompts and agent outputs. Dual-use coding and defensive security work remain allowed.

## Core sign-in

`ai/core-sso.mjs` replaces local passwords only when `CORE_SSO_URL` is set.
Leave local accounts unchanged without it. A valid session never shows the
sign-in card. Unauthenticated browser visits first try a silent Core check.
After sign-out, an auth error, or a silent check that did not create a session,
Vibe shows sign-in with Core sign-in and Forgot password. The Docker image
serves that sign-in with the workspace while `CORE_SSO_URL` is set. Match the contract in Blasto Core's
`cloudflare/src/idp.ts`. Confirm access with Core introspection at sign-in and
at most every 15 seconds. Refuse requests with 503 while Core is unavailable
and never fall back to local passwords. Check `readOnly` on the server before
any change to a workspace, Coding or Trust. Keep heartbeat and worker tokens
independent of Core sign-in. Never log passwords, tokens or
`CORE_SSO_CLIENT_SECRET`. CI runs `node --test ai/test-core-sso.mjs`.
