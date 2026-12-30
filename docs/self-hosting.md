# Deploy Blasto Vibe

This guide is for administrators and installer developers. To install Vibe without
technical steps, start with [Install Blasto Vibe](SETUP.md#install-blasto-vibe).

Blasto Vibe is free. It needs no license key, no activation and no Blasto account, and
it sends nothing to Blasto. Your model providers, Cloudflare or a MySQL host may still
charge you for what you use with them. The [license terms](../LICENSE) are in the repository.

By default the workspace uses a single writable JSON state file. Keep one process per
file, back up the volume before upgrades and restore only while the process is stopped.

## Upgrade from an earlier version

Earlier versions asked for a license, a Blasto invite code and the address of a license
service. Vibe ignores those settings now, so you can remove them whenever you like:
`BLASTO_LICENSE_KEY`, `LICENSE_ED25519_PUBLIC_KEY`, `BLASTO_LICENSE_PUBLIC_KEY`,
`LICENSE_TENANT_ID`, `BLASTO_ADMIN_URL`, `ADMIN_API_URL`, `ADMIN_PUBLIC_URL`,
`BLASTO_INVITE_SERVICE_SECRET` and `BLASTO_INVITE_CODES`. A saved activation file stays
where it is and is never read. No data changes.

`GET /api/license/status`, `POST /api/license/activate` and `POST /api/license/redeem`
still answer for older apps, always with the same free `community` plan. They never read
or keep a key. The waitlist is closed: `POST /api/v1/waitlist` and `POST /api/waitlist`
return HTTP 410 with `WAITLIST_CLOSED`.

## What an installer supplies

The user gives a domain at most. The installer chooses Hyperdrive with MySQL.
An installer obtains or generates everything else, stores it in the host's
secret manager and never shows it.

| Setting | Where it comes from |
| --- | --- |
| Domain | The user. Set `VIBE_URL` to its HTTPS origin on the Node setup server. The Worker uses the address it is served on, or [`VIBE_URL`](../worker/README.md#domain) when set. |
| Database | The installer chooses Hyperdrive with MySQL. On Cloudflare run `node worker/setup.mjs --database hyperdrive`. On other hosts set `VIBE_DATABASE=mysql` and `VIBE_DATABASE_URL`. |
| `VIBE_OWNER_KEY` | Generated. This is the setup code that claims the owner account. Open `<Vibe address>/#invite=<owner key>` for the user, which fills the code into the signup form. Treat that link as a secret. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Optional. Create a Cloudflare Turnstile widget for the Vibe hostname. Leave both unset to keep browser forms unchanged. |
| `CORE_API_TOKEN`, `VIBE_BOTS_TOKEN`, `VIBE_WORKER_TOKEN` | Generated, one for each connected service |
| `VIBE_API_TOKEN` | Optional. Generated and shared with Blasto Pulse for [project imports](SETUP.md#import-projects-from-blasto-pulse) |
| `CORE_SSO_URL`, `CORE_SSO_CLIENT_SECRET` | Optional. From Blasto Core, for [one sign-in across all apps](../README.md#sign-in-with-blasto-core) |
| Email settings | The Cloudflare account, as described in [email setup](SETUP.md#3-enable-cloudflare-email-sending) |

The user still types an email and a password to create the owner account. Blasto Node sets up compute and the AI worker separately.

## Node, Docker and VPS

With Node 22, run `node ai/vibe-server.mjs` and open
`http://127.0.0.1:3000/vibe/`. Set VIBE_STATE to a private writable path.
On a VPS run under a dedicated service account.

For a container, use the public image. It starts with no settings at all.

```sh
docker run --name vibe -p 127.0.0.1:3000:3000 -v vibe-data:/data \
  ghcr.io/blastoinc/vibe:latest
```

The same with Docker Compose:

```yaml
services:
  vibe:
    image: ghcr.io/blastoinc/vibe:latest
    restart: unless-stopped
    ports:
      - "127.0.0.1:3000:3000"
    volumes:
      - vibe-data:/data
volumes:
  vibe-data:
```

Each release also has its own tag, such as `ghcr.io/blastoinc/vibe:1.2.3`. Use that tag
to stay on one version. New versions are listed on
[GitHub Releases](https://github.com/blastoinc/vibe/releases). To upgrade, pull the new
image and start the container again with the same volume.

To build the image yourself, run this from a checkout of the repository:

```sh
docker build -t blasto-vibe .
docker run --name vibe -p 127.0.0.1:3000:3000 -v vibe-data:/data blasto-vibe
```

Without `CORE_SSO_URL` the image has no sign-in of its own and says so when it starts.
Keep the port on `127.0.0.1` as shown, or put your own sign-in in front of it.

### Compression

The Node and Docker servers send pages, scripts, styles and the session list
with brotli or gzip. There is nothing to set. If your reverse proxy compresses
too, turn that off for `/api/`. Vibe leaves sign-in, settings and other private
answers uncompressed on purpose, because their compressed size could tell an
attacker something about their content.

### MySQL

Hyperdrive and D1 are Cloudflare bindings, so the recommended MySQL choice uses a
direct connection outside Cloudflare. On your own server connect to MySQL
8 or later directly. Create an empty database and a user with CREATE, SELECT,
INSERT, UPDATE and DELETE on it. Keep the URL in the secret manager.

| Variable | Value |
| --- | --- |
| `VIBE_DATABASE` | `mysql` |
| `VIBE_DATABASE_URL` | `mysql://user:password@host:3306/vibe`. For TLS add `?ssl=%7B%22rejectUnauthorized%22%3Atrue%7D`. |

Set both for `ai/vibe-server.mjs` and `ai/server.mjs`. Run `npm ci --omit=dev`
once in a source checkout. The image already contains the driver. Pass
`-e VIBE_DATABASE -e VIBE_DATABASE_URL` to `docker run`.

Vibe also accepts the names Core uses, `BLASTO_DATABASE=hyperdrive_mysql` and
`MYSQL_URL`. On a server `hyperdrive_mysql` means a direct MySQL connection. A
`VIBE_` name wins over the matching shared name when both are set. Give Vibe its
own database and write TLS options as shown above, not in Core's `ssl_ca` form.
`BLASTO_DATABASE=d1` needs a Cloudflare binding. On a server Vibe logs a warning
and keeps its files under `VIBE_STATE` and `VIBE_DB` unless `VIBE_DATABASE`
selects another database.

MySQL 8 can refuse a sign-in without TLS unless the URL ends with
`?allowPublicKeyRetrieval=true`. Use that option only on a private network. Vibe
adds it itself for the bundled server of Core's Compose file, whose URL has the
form `mysql://user:password@mysql:3306/vibe` with no options.

The first start copies the existing `VIBE_STATE` and `VIBE_DB` files into the
database. The files stay as they were and receive no more changes. Keep one
workspace process and one setup process per database. If two overlap during
a restart, Vibe refuses the stale save with HTTP 503 and
`DATABASE_UNAVAILABLE` instead of losing data.

The image serves the project workspace. Setup, recovery and Core run separately. When `CORE_SSO_URL` is set, the same image also serves sign-in, the OAuth callback and logout on the published port.
The container listens on its private interface and the published port stays on
host loopback. Do not set local mode inside a bridged container because its
loopback is separate. Only the bundled server and allowlisted browser assets
ship with the runtime, minified and without source maps. Browsers can still
download the minified browser code.

**Do not expose the workspace directly.** It trusts identity headers. Require
an authenticated TLS gateway that overwrites X-Blasto-User-Id and
X-Blasto-Workspace-Id from verified membership, verifies bot claims and
blocks direct origin access. Disable response caching. Use the
[setup guide](SETUP.md) for account and Core integrations.

## AWS and Kubernetes

On AWS use the VPS procedure on EC2 with encrypted EBS and inject credentials
from Secrets Manager. Restrict ingress to the gateway. On Kubernetes use a
the image above, one StatefulSet replica, a writable persistent volume
at /data for UID 1000, Secret references and a ClusterIP Service on port 3000.
Restrict callers to the gateway with NetworkPolicy. Allow outbound connections to
your own Core. Use TCP liveness checks.

## Cloudflare Workers

To run Vibe entirely on Cloudflare, follow [the Worker guide](../worker/README.md).
It covers the choice between Hyperdrive with MySQL (recommended) and D1. To put
a Worker in front of your own origin, use the gateway below.

Deploy a private origin Worker implementing the workspace or forwarding
to the authenticated Node gateway. Bind it as VIBE_ORIGIN in
`wrangler.jsonc` (default service blasto-vibe-origin). Deploy ai/worker.mjs with the
checked-in configuration and route the public hostname only to that Worker. Source map
uploads are disabled. The gateway only forwards requests, so your origin must check who is signed in.
Keep the database or file storage on the origin. The Worker has no durable filesystem.

## Local machine install

The stack installer sets up the Blasto services. Blasto Node installs compute and
the AI worker on the same machine or another one. The standalone Vibe image
includes neither. The settings below are what a local installation needs.

Choose plain `http://localhost` or bundled Caddy with `tls internal` for
`https://*.localhost` (for example `https://vibe.localhost`). Trust the local
Caddy root only on the intended machine. Keep proxy listeners on loopback
and set the setup server's VIBE_URL to the exact browser origin.

Set `BLASTO_LOCAL_MODE=true` for native Node to force the workspace onto
127.0.0.1. In Core confirm the
local worker is registered and online. Configure Claude, Codex or Grok API
keys in the worker's private environment or use supported host CLI logins
under the worker's OS account. Keep CLI profiles and keys off the web server.

## Cross-app switcher

Set the public addresses of your own apps in the Vibe server or origin Worker
environment. Use
`COMMAND_CENTER_PUBLIC_URL`, `CORE_PUBLIC_URL`, `VIBE_PUBLIC_URL`,
`PULSE_PUBLIC_URL` and `BOTS_PUBLIC_URL`. If unset,
Core and Vibe also accept `CORE_SSO_URL` and `VIBE_URL` respectively.
Every app with an address appears. An app without one is left out.
Use HTTPS origins without credentials, paths, queries or fragments.
Only `BLASTO_LOCAL_MODE=true` permits HTTP on localhost or 127.0.0.1.

`GET /api/app-switcher` needs a verified Vibe account. Optional server-side `product_scopes` arrays on the account, session
and session's `core_sso` record each restrict product access. An empty
array grants no apps.

Every Vibe page, including coding, uses the sticky 56px top bar from Blasto
UI. On a computer it starts with the 9-dot button, named Switch Blasto app,
followed by the Blasto Vibe logo and name, the page title, the page actions
and Sign out on the far right. The button opens a 280px menu with the apps in
this order: Command Center, Blasto Core, Blasto Vibe, Blasto Pulse and Blasto
Bots. Each app has a short description and Blasto Vibe has a
checkmark. On a phone, the menu button on the far left opens a sheet with the
same apps. The coding page also keeps Sign out in that sheet.

Signed-in people see the apps they can use. When someone is signed out, or
the app list is empty or cannot be loaded, an installation on your own domain
shows only Blasto Vibe itself. Only pages on `blasto.dev` hosts link to the
other Blasto-hosted apps by default. Configured public URLs win over these addresses.

Press Cmd+K or Ctrl+K to search the apps. Press Escape or click outside to
close. Press Enter to open an app, or Cmd+Enter or Ctrl+Enter for a new tab.
The list refreshes on sign-in, foreground resume and the
`entitlements-changed` window event. An account with a single app sees no switcher.
