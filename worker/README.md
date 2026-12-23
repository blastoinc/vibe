# Vibe on Cloudflare Workers

`worker/` holds the Vibe origin that runs on Cloudflare Workers. It is what
https://vibe.blasto.dev and https://vibe.blastolabs.com serve.

- `entry.mjs` checks the license, then sends every request to one Durable Object (`VibeDO`).
- Inside the Durable Object, the Node workspace server (`ai/vibe-server.mjs`) and the Node
  account server (`ai/server.mjs`) run through `cloudflare:node`. Their files are kept in the
  Durable Object's SQLite storage by `fs-shim.mjs`.
- `vibe-bundle.mjs`, `account-bundle.mjs` and `assets.mjs` are generated. Rebuild them with
  `node worker/build.mjs` after changing `ai/` or `website/public/vibe`.

## Sign-in

The workspace server trusts `X-Blasto-User-Id`, `X-Blasto-Workspace-Id` and `user_id`. The
Durable Object does not trust them from visitors:

- The sign-in and setup pages, their scripts, and the account API (`/api/auth/*` and related
  setup routes) are public and handled by the account server.
- Every other request needs a valid Vibe session, from the `vibe` cookie or a Bearer token.
  Pages redirect to the sign-in page. API calls get 401.
- For a signed-in request, the Durable Object removes any client identity and sets
  `X-Blasto-User-Id` to the signed-in account email and `X-Blasto-Workspace-Id` to `default`.
- Writes from another site are rejected.
- The first time the owner signs in, projects saved earlier under the legacy name `chris` are
  moved to the owner's email.

The first account is the owner. Creating it needs the `VIBE_OWNER_KEY` secret and an invite
code. With `BLASTO_INVITE_CODES` set, the code is checked against that list. Otherwise it is
redeemed through Admin, which needs `BLASTO_INVITE_SERVICE_SECRET`.

Deploy with `npx wrangler deploy --config worker/wrangler.jsonc`.
