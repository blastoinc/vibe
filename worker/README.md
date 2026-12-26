# Vibe on Cloudflare Workers

`worker/` holds the Vibe origin that runs on Cloudflare Workers. It is what
https://vibe.blasto.dev and https://vibe.blastolabs.com serve.

- Both Workers use the same Blasto program for license decisions and routing.
  The ESM WASI bridge connects `ai/worker.mjs` to `VIBE_ORIGIN` and
  `worker/entry.mjs` to one Durable Object (`VibeDO`). Both check in
  with Blasto Admin through `ADMIN` or HTTPS, reuse successful checks for
  up to 60 seconds and enforce signed grace and expiry during outages.
- Inside the Durable Object, the Node workspace server (`ai/vibe-server.mjs`) and the Node
  account server (`ai/server.mjs`) run through `cloudflare:node`. Their files are kept in the
  Durable Object's SQLite storage by `fs-shim.mjs`.
- Public scripts, styles, icons and copy are answered by the Worker itself after the license check,
  without the Durable Object. `blasto/delivery.blasto` lists them and decides how long browsers keep them.
- `GET /api/coding/jobs/{id}/stream` stays open for up to 50 seconds and the browser then opens the next one.
- `vibe-bundle.mjs`, `account-bundle.mjs` and `assets.mjs` are generated and not committed.
  Run `npm ci && node worker/build.mjs` before every deploy.

This guide is for administrators and installer developers. To install Vibe without technical
steps, start with [Install Blasto Vibe](../docs/SETUP.md#install-blasto-vibe).

## Local development

Run these commands from the repository root with Node 22. The local test
starts Wrangler with a temporary Admin fixture and checks persistence
across a restart.

```sh
npm ci
node scripts/build-blasto.mjs --check
node --test worker/test-policy.mjs worker/test-blasto.mjs
node worker/build.mjs
node worker/test-worker.mjs local
```

Edit rules in the matching `blasto/*.blasto` module. `blasto/main.blasto` lists the
operations and holds their tests. With the Blasto compiler on PATH or
`BLASTO_BIN` pointing to it, test both native and WASI targets and rebuild
the committed module before rerunning the checks.

```sh
node scripts/build-blasto.mjs --test-only
node scripts/build-blasto.mjs
```

Commit `generated/blasto/program.wasm` and its sibling `SHA256SUMS`.
The check verifies source and binary hashes and runs the module without
invoking the compiler. Wrangler imports the module directly.

For an interactive session, run `npx wrangler dev --config worker/wrangler.jsonc`
for the origin or `npx wrangler dev --config wrangler.jsonc` for the gateway.
The gateway needs a running service matching its `VIBE_ORIGIN` binding.
Supply local license and Admin settings through a private environment file
with `--env-file`. Keep credentials out of version control.

## Database

Choose the database before deploying. An installer passes `--database` and `--id`. Without
them the command asks for the choice and recommends Hyperdrive with MySQL. It writes the private file `worker/wrangler.local.jsonc`.

```sh
node worker/setup.mjs
# Or without questions
node worker/setup.mjs --database hyperdrive --id <hyperdrive-configuration-id>
node worker/setup.mjs --database d1 --id <d1-database-id>
```

| Choice | `VIBE_DATABASE` | Binding | Create it with |
| --- | --- | --- | --- |
| Hyperdrive with MySQL (recommended) | `hyperdrive` | `HYPERDRIVE` | `npx wrangler hyperdrive create blasto-vibe --connection-string="mysql://user:password@host:3306/vibe" --caching-disabled` |
| D1 | `d1` | `DB` | `npx wrangler d1 create blasto-vibe` |
| Durable Object storage (when unset) | `local` | none | nothing to create |

When `VIBE_DATABASE` is unset, the Worker also accepts Core's `BLASTO_DATABASE`:
`hyperdrive_mysql` uses the `HYPERDRIVE` binding and `d1` uses the `DB` binding.

Keep Hyperdrive caching disabled. A cached read could load old state. The MySQL user needs
CREATE, SELECT, INSERT, UPDATE and DELETE on its database. Vibe creates its two tables,
`vibe_documents` and `vibe_document_parts`, on first use.

The first start with a new database copies the state from Durable Object storage. The old copy
stays there but receives no more changes, so switching back shows the state from before the
switch. Back up the database before changing the setting.

## Sign-in

The workspace server trusts `X-Blasto-User-Id`, `X-Blasto-Workspace-Id` and `user_id`. The
Durable Object does not trust them from visitors:

- The sign-in and setup pages, their scripts, and the account API (`/api/auth/*` and related
  setup routes) are public and handled by the account server.
- Every other request needs a valid Vibe session, from the `vibe` cookie or a Bearer token.
  Pages redirect to the sign-in page, which returns to the requested `/vibe/` page afterwards.
  Blasto checks that address, so it never leads to another site. API calls get 401.
- For a signed-in request, the Durable Object removes any client identity and sets
  `X-Blasto-User-Id` to the signed-in account email and `X-Blasto-Workspace-Id` to `default`.
- `POST /api/projects/import` also accepts `VIBE_API_TOKEN` as the Bearer token. The workspace
  server checks it again and finds the account named in `X-Blasto-User-Id` or `X-Blasto-User-Email`.
- Writes from another site are rejected.
- On the owner's first request, also after a service import, projects saved earlier under the legacy name `chris` are
  moved to the owner's email.

The first account is the owner. Creating it needs the `VIBE_OWNER_KEY` secret and an invite
code. With `BLASTO_INVITE_CODES` set, the code is checked against that list. Otherwise it is
redeemed through Admin, which needs `BLASTO_INVITE_SERVICE_SECRET`.

Turnstile is optional. Set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` together to protect
browser login, signup, password reset and waitlist. Leave both unset to disable the widget.
A partial configuration fails closed.

With `CORE_SSO_URL` set, people [sign in with Blasto Core](../README.md#sign-in-with-blasto-core)
instead. Add it under `vars` in the configuration you deploy and store the client secret with
`npx wrangler secret put CORE_SSO_CLIENT_SECRET --config worker/wrangler.local.jsonc`. If Core runs
in the same Cloudflare account, bind it so that server calls skip the public network:

```json
"services": [{ "binding": "CORE", "service": "<Core Worker name>" }]
```

When the Worker answers on several domains, set `VIBE_URL` to the one registered in Core. Sign-in
then always starts and ends there.

## Domain

Links in account emails point to the customer's own Vibe address:

1. `VIBE_URL`, when it is set to an HTTP or HTTPS address such as `https://vibe.example.com`.
   Only its origin is used.
2. Otherwise the address of the request that caused the email. It always uses HTTPS, except on
   `localhost` and `127.0.0.1`.

`VIBE_URL` is optional without Core sign-in. Set it when the Worker answers on more than one domain and emails should
always use the same one. Add it under `vars` in the configuration you deploy. It changes email
links and the Core sign-in address. Local sign-in works on every domain that serves the Worker.

`CANONICAL` in `entry.mjs` is a fixed internal origin. The Worker replaces a same-origin `Origin`
header with it so that the account server's origin check passes on any domain. Requests from
other sites are still rejected.

## Deploy

Open-source [core-safety](https://github.com/blastoinc/core-safety) is always on in front of every Blasto Core deployment. It runs in enforce mode, blocks serious public safety harms and fails closed on content requests. It screens coding prompts and agent outputs. Dual-use coding and defensive security work remain allowed.

Deploy with `npx wrangler deploy --config worker/wrangler.local.jsonc` after choosing a database.
An install that keeps Durable Object storage uses `--config worker/wrangler.jsonc`.
