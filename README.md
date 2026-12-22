# Blasto Vibe

Blasto Vibe is the commercial AI coding workspace. This repository is private.

## Seeded from blastoinc/blasto

These files were copied unchanged from [`blastoinc/blasto`](https://github.com/blastoinc/blasto) `main` (commit `706ec8e`):

- `ai/vibe.mjs` — offline Vibe reviewer for the develop, build and deploy samples
- `ai/test-vibe.mjs` — checks for the Vibe reviewer
- `ai/context.mjs` — helper module imported by `vibe.mjs` and `test-vibe.mjs`
- `ai/vibe-shop.json`, `ai/vibe-shop-replies.json`
- `ai/vibe-steakhouse.json`, `ai/vibe-steakhouse-replies.json`
- `ai/vibe-steakhouse-2.json`, `ai/vibe-steakhouse-2-replies.json`
- `ai/vibe-steakhouse-3.json`, `ai/vibe-steakhouse-3-replies.json`
- `ai/vibe-steakhouse-4.json`, `ai/vibe-steakhouse-4-replies.json`
- `website/public/vibe/` — `blog.css`, `dining.css`, `dinner.jpg`, `post.css`

## Try the samples

```sh
node ai/vibe.mjs steakhouse   # Node 22+
node ai/vibe.mjs shop build
node ai/test-vibe.mjs
```

## Optional License & Trial settings

Serve `website/public` at the site root and open [/vibe/settings.html](website/public/vibe/settings.html).
The static page leaves credential forms disabled until it receives a license status.
The offline reviewer remains independent of these hooks.

In a Node 22+ host, call the handler after administrator authentication and
CSRF checks, before consuming the request body. It returns false for unrelated routes.

```js
import { handleLicenseRequest } from "./ai/licensing.mjs";

// Inside the authenticated async request handler
if (await handleLicenseRequest(req, res, { dataDir: "/var/lib/vibe" })) return;
```

Without configuration or an activated key, `getLicenseStatus()` returns the
active self-hosted plan. With a verifier configured and no key, it reports
`missing_key`. The hooks report status and entitlements without enforcing limits.

- `BLASTO_ADMIN_URL` selects online verification. Use an HTTPS base URL.
  Admin receives JSON `{ "license_key": "…" }` at `POST /api/licenses/verify`
  and should return a flat status object with boolean `valid`, plan, trial
  fields, ISO `expires_at` and entitlements. `POST /api/licenses/redeem`
  accepts `{ "code": "…" }` and returns `license_key` for verification.
- `BLASTO_LICENSE_SIGNING_SECRET` enables offline verification when no Admin URL
  is set. For `BLASTO-<payload>.<sig>`, payload is base64url JSON and sig is
  HMAC-SHA256 over the encoded payload, in base64url or hex. Keep the secret server-side.
- `BLASTO_LICENSE_KEY` takes precedence over saved keys and disables replacements.
- `BLASTO_LICENSE_GRACE_HOURS` defaults to 168. Set 0 to disable grace.
  Network failures and Admin 5xx responses can reuse a successful verification
  until grace or license expiry, whichever comes first. Explicit denials invalidate it.

Local routes are `GET /api/license/status`, `POST /api/license/activate`
(JSON field `license_key`) and `POST /api/license/redeem` (JSON field `code`).
Keep the data directory (default `.blasto` in the working directory) private,
writable and outside the web root. It stores the activated key in plaintext
and the last online verification in separate owner-only files.

Run all tests with `node --test ai/test-*.mjs` on Node 22+.
