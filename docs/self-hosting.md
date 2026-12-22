# Deploy Blasto Vibe

The [commercial license](../LICENSE) applies to every deployment. The workspace
uses a single writable JSON state file. Keep one process per file, back up
the volume before upgrades and restore only while the process is stopped.

## License and check-in

Provision these values through the host's secret manager before starting Vibe.

| Variable | Value |
| --- | --- |
| `BLASTO_LICENSE_KEY` | Signed commercial key issued to this installation |
| `BLASTO_LICENSE_PUBLIC_KEY` | Trusted Ed25519 SPKI public PEM, with real newlines or literal `\n` |
| `BLASTO_ADMIN_URL` | Trusted HTTPS Admin base URL with no query or fragment |

Keep the signing key with the issuer. Vibe expects
`BLASTO-<base64url JSON>.<base64url Ed25519 signature>`, signed over the
encoded payload. Confirm this format with your issuer before rollout.
Replace legacy HMAC keys. Each request requires signature verification
and a successful `POST /api/licenses/verify` with `{"license_key":"…"}`.
Admin must return JSON with `valid: true` and an active or trial license.
Missing credentials, invalid signatures and outages block access.
There is no cached success or grace period.

On non-payment the server returns HTTP 402 Payment Required, for example

```json
{"ok":false,"valid":false,"status":"suspended_unpaid","code":"LICENSE_SUSPENDED","error":"Your license is suspended for non-payment. Your data is preserved.","renewUrl":"https://blasto.dev/"}
```

Follow the HTTPS renewal link supplied by Admin and retry. The next valid
check-in restores access. Do not delete data or reinstall. Clients should
preserve drafts and show the localized message and link.

For custom Node hosts, call `protect(server, { dataDir })` from
`ai/licensing.mjs` before listening on a single-handler server. Apply
`checkIn({ env })` before dispatching embedded Fetch handlers. Behind separate
administrator authentication, mount `handleLicenseRequest` before the gate for
`GET /api/license/status`, `POST /api/license/activate` (license_key) and
`POST /api/license/redeem` (code). Serve the optional settings page from
`website/public/vibe/settings.html` there. Keep dataDir private. An environment
key overrides saved activation and prevents replacement.

## Node, Docker and VPS

With Node 22 and the variables above, run `node ai/vibe-server.mjs` and open
`http://127.0.0.1:3000/vibe/`. Set VIBE_STATE to a private writable path.
On a VPS run under a dedicated service account. For a container, build from
the repository root and pass the variables from the environment.

```sh
docker build -t blasto-vibe .
docker run --name vibe -p 127.0.0.1:3000:3000 -v vibe-data:/data \
  -e BLASTO_LICENSE_KEY -e BLASTO_LICENSE_PUBLIC_KEY -e BLASTO_ADMIN_URL blasto-vibe
```

The image serves the project workspace. Setup, recovery and Core run separately.
The container listens on its private interface and the published port stays on
host loopback. Do not set local mode inside a bridged container because its
loopback is separate. Only the bundled server and allowlisted browser assets
ship with the runtime. Browser code remains visible.

**Do not expose the workspace directly.** It trusts identity headers. Require
an authenticated TLS gateway that overwrites X-Blasto-User-Id and
X-Blasto-Workspace-Id from verified membership, verifies bot claims and
blocks direct origin access. Disable response caching. Use the
[setup guide](SETUP.md) for account and Core integrations.

## AWS and Kubernetes

On AWS use the VPS procedure on EC2 with encrypted EBS and inject credentials
from Secrets Manager. Restrict ingress to the gateway. On Kubernetes use a
private image registry, one StatefulSet replica, a writable persistent volume
at /data for UID 1000, Secret references and a ClusterIP Service on port 3000.
Restrict callers to the gateway with NetworkPolicy. Allow outbound Admin and
Core connections. Use TCP liveness checks so a billing suspension cannot cause
restart loops.

## Cloudflare Workers

Deploy a private origin Worker implementing the workspace or forwarding
to the authenticated Node gateway. Bind it as VIBE_ORIGIN in
`wrangler.jsonc` (default service blasto-vibe-origin). Configure the three
license variables as Worker secrets, deploy ai/worker.mjs with the checked-in
configuration and route the public hostname only to that Worker. Source map
uploads are disabled. The gateway checks every request before forwarding.
Keep Node file storage on the origin. The Worker has no durable filesystem.

## One-Click Local Machine Install

The full Blasto installer supplies Core, Vibe and a default auto-registered
local Blasto worker. The standalone Vibe image does not include the installer.
Choose plain `http://localhost` or bundled Caddy with `tls internal` for
`https://*.localhost` (for example `https://vibe.localhost`). Trust the local
Caddy root only on the intended machine. Keep proxy listeners on loopback
and set the setup server's VIBE_URL to the exact browser origin.

Set `BLASTO_LOCAL_MODE=true` for native Node to force the workspace onto
127.0.0.1 and permit HTTP Admin check-in only on localhost, 127.0.0.1 or
[::1]. Ed25519 and live verification remain mandatory. In Core confirm the
local worker is registered and online. Configure Claude, Codex or Grok API
keys in the worker's private environment or use supported host CLI logins
under the worker's OS account. Keep CLI profiles and keys off the web server.
