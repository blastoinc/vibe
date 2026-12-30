# Set up Blasto Vibe

## Install Blasto Vibe

You do not need technical knowledge to install Vibe. The most you need to know is the domain you want to use, such as `vibe.example.com`. You should never have to paste a key.

| App | What it does |
| --- | --- |
| [Stack installer](https://github.com/blastoinc/stack-installer) | Handles the technical setup of Vibe and the other Blasto services. Use its windows or its command line. |
| [Blasto Node](https://github.com/blastoinc/node-desktop) | Installs compute and the AI worker on the computer that will do the work. |

The installer chooses Hyperdrive with MySQL for accounts and projects. App screens do not offer a database choice.

When the installation finishes, open your Vibe address, create the owner account with your email, a password and your Blasto invite code, then follow the setup walkthrough. Settings Setup holds email notices and invites. The setup checklist lives in Blasto Core.

> **Status:** the stack installer is still in development. Until it is released, an administrator completes the technical setup below. Everything after this point is for administrators and installer developers.

## Technical setup

Before starting a server, configure [licensing and deployment](self-hosting.md). The Node listener checks the signed license with Admin before dispatching each request.

Start with the local workspace, try a reset, then connect Cloudflare and your other services. You need Node.js 22 or later. Local storage needs no package install step. A MySQL or D1 database does.

## How the pieces fit together

```text
Blasto Core  ↔  Blasto Bots  ↔  Blasto Vibe  ↔  Flutter vibe-mobile
                     ↕               ↕
           Flutter bots-mobile   Node HTTP server
                                     ├── workspace account file
                                     └── Cloudflare Email Sending
```

Blasto Core (core.blasto.dev) coordinates the wider workspace. Blasto Bots (bots.blasto.dev) handles bot work. Blasto Vibe (vibe.blasto.dev) is the coding workspace where people review activity and respond to requests such as a Planning Worksheet. The diagram shows the intended service relationships. This repository provides the Vibe settings site, API, and integration endpoints. Core, Bots, providers, and Flutter clients run separately and need compatible integrations. Vibe keeps its own accounts. No shared sign-in or automatic provisioning is assumed.

The offline reviewer is independent. Try `node ai/vibe.mjs steakhouse` without any accounts, network, or email configuration.

## 1. Start a private workspace

From the repository root, run the following in a terminal only you can see.

```sh
node --version
VIBE_DEV_OUTBOX=1 node ai/server.mjs
```

1. Open [the local workspace](http://localhost:8787) using the exact hostname shown. Choose **Create account**. Enter your email, a password of at least 12 characters, the initial owner key printed at startup, and a Blasto invite code. Request a code in the signup form or at [the waitlist](https://blasto.dev/#waitlist).
2. Open the verification link printed in the terminal. Click **Verify email** to confirm. A link opens a form so loading it alone cannot consume the token.
3. Walk through the setup list. Use **Refresh checks** after making changes. **Dismiss** saves your choice. **Open setup walkthrough** brings the list back.
4. Under **Cloudflare Email Sending**, choose **Send test email**. Locally the message appears in the terminal. Only an accepted Cloudflare send completes this check. Confirm inbox delivery separately.
5. Use **Invite a member** to send a 24-hour invitation. Open it in another browser profile, enter the exact invited address and a Blasto invite code, then choose a password. The invitation proves control of that address. Members can change their own preferences. Only the owner can invite people, inspect delivery status, or send a test to their own address.
6. Sign out and try **Forgot password?**. Follow the newest link and choose a new password. Both unknown and known addresses get the same API response. Up to three reset requests per address are processed per 15 minutes. Tokens expire after 30 minutes and work once. A reset ends all that account's sessions and sends a security alert. Verification links last 24 hours.

Without sending credentials, messages go to the last 100 entries in `createVibe().mail.outbox` in memory. The development flag also prints message text including private links. Disable it before sharing logs or deploying. Restarting clears previews. Never use the preview mode for real recovery.

## 2. Plan storage and tenant boundaries

The installer chooses Hyperdrive with MySQL. App screens do not offer a database choice. To do it by hand on Cloudflare, use Hyperdrive with MySQL or D1 as described in [the Worker guide](../worker/README.md). On your own server set `VIBE_DATABASE=mysql` and `VIBE_DATABASE_URL`, as described in [self-hosting](self-hosting.md). Without `VIBE_DATABASE` or `BLASTO_DATABASE`, or with only `BLASTO_DATABASE=d1` on your own server, Vibe uses the local files below.

Run **one Node process per workspace**. The default `.vibe.json` stores scrypt password hashes, SHA-256 token and session digests, preferences, and setup progress. Vibe replaces the file on updates. Choose a private persistent directory with write access and back it up securely. Use separate files, hosts, owner keys and integration credentials for different tenants. There is no tenant selector or cross-workspace access. Stop the process before restoring a backup. Multiple replicas sharing the file are unsupported.

Set `BLASTO_INVITE_SERVICE_SECRET` in the Worker or server secret manager
to the same value as in Blasto Admin. Only the backend sends it in
`X-Blasto-Service-Secret` during redemption. Never expose it to browsers
or forward browser `Origin` or `Sec-Fetch-Mode` headers. Without the secret
or offline override, signup returns 503 `INVITE_SERVICE_UNAVAILABLE`.
Existing accounts can still sign in.

For offline fixtures and CI only, set `BLASTO_INVITE_CODES` to a comma-separated list of reusable codes. This bypasses redemption and logs one warning per isolate.

Set `VIBE_OWNER_KEY` to a long random secret via your host's secret manager before first public startup. Otherwise a temporary signup key is printed locally. Only the first account can claim ownership. Web sessions use HTTP-only cookies. HTTPS enables Secure cookies. Browser and mobile sessions expire after seven days.

Cloudflare Turnstile is optional. Leave `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` unset to keep login, signup, password reset and waitlist working without a widget. To enable it, set both values from a Turnstile widget for this hostname. The site key is public. Keep the secret key in the Worker or server secret manager and never commit either value. If only one key is set, or `TURNSTILE_REQUIRED=true` without both keys, those browser forms fail closed. Native apps that sign in with `mobile: true` and bearer API calls do not use the widget.

## 3. Enable Cloudflare Email Sending

Use a Cloudflare account that controls blasto.dev or substitute your own domain throughout. From a terminal authenticated to that account run

```sh
npx wrangler login
npx wrangler email sending enable blasto.dev
```

Complete the domain and DNS checks in Cloudflare. Create a scoped API token for Email Sending on that account. Supply these variables to the Node process, keeping the token in your secret manager.

| Variable | Value |
| --- | --- |
| CLOUDFLARE_ACCOUNT_ID | Account ID from the Cloudflare dashboard |
| CLOUDFLARE_EMAIL_API_TOKEN | Sending token |
| EMAIL_FROM | A sender on the enabled domain, such as mail@blasto.dev |
| EMAIL_FROM_NAME | Blasto Vibe |
| EMAIL_REPLY_TO | A monitored address such as support@blasto.dev |

Restart the service. The REST adapter posts HTML and plain text to `https://api.cloudflare.com/client/v4/accounts/{account_id}/email/sending/send` using Bearer authentication, `from.address`, `from.name`, and `reply_to`. Missing account, token, or sender selects the outbox. A rejected send stays a failure. Run the owner test again after changes.

For an optional Worker caller, copy the commented fragment in [wrangler.jsonc](../wrangler.jsonc) into its [Worker configuration](https://developers.cloudflare.com/workers/wrangler/configuration/#email-bindings) and uncomment it after onboarding. Set the sender, display name and reply address as Worker variables. Import `createMailer` from `ai/email.mjs` and await `createMailer(env).send(recipient, "notification", { message })` in the handler. The EMAIL binding takes priority and uses `from.email`, `from.name`, `replyTo`, HTML and text. The configuration fragment alone does not deploy a Worker.

## 4. Publish the Node server through Cloudflare

1. Put the checkout on a host with Node 22+, persistent storage, and a process supervisor. Set the email variables, owner key, and a writable file path. Keep the development outbox flag off.
2. Start the service under the supervisor. Example settings for a host with a prepared private directory are shown below.

   ```sh
   export VIBE_URL=https://vibe.blasto.dev
   export VIBE_DB=/var/lib/vibe/accounts.json
   export PORT=8787
   node ai/server.mjs
   ```

3. Follow [Cloudflare's tunnel setup](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/). Install the connector on the same host. Publish vibe.blasto.dev to `http://127.0.0.1:8787`. Keep the origin private. Enforce HTTPS, bypass API caching and apply edge rate limits to public authentication routes.
4. Visit the public URL. Check `/api/capabilities` for `api_version` and `capabilities`. Confirm owner access and run the test with a real inbox. The public origin supplies all email links. Static hosting alone cannot run the account API.

## 5. Connect services and notifications

Set `CORE_URL` to the trusted Blasto Core HTTPS origin for Coding, Help and Trust. Vibe falls back to `VIBE_CORE_URL` if `CORE_URL` is unset or empty. Supply personal credentials through [`VIBE_CORE_USER_TOKENS`](../README.md#help--docs). People who sign in through Core do not need one for [Coding](../README.md#coding).

After a successful Core link, the Vibe backend verifies the workspace with GET `/api/state?project=default` and posts `{"client":"vibe"}` to Core `/api/setup/walkthrough/progress`. That acknowledgment is sent once per Core token, on startup and after sign-in. A missing Core walkthrough, a 404 or a network error is ignored and never blocks startup or login.

On the project workspace server, enable [scheduled tasks](../spec/schedules.blasto.json)
with the same private `VIBE_DB`, trusted Core URL and personal tokens used by Trust.
Set `CORE_API_TOKEN` on that server to a Core service bearer authorized to delegate
the verified account email. Keep this secret separate from the account server's
heartbeat secret. Serve both Vibe processes on the same origin so the sign-in cookie
reaches the workspace. Core must advertise schedules v1 and allow the repository
in its default project.

Open a project and choose **Schedules**. **Daily bug review** schedules a report
at 09:00 in your browser's time zone. If the project has no repository, enter
`owner/repository` and save. Use **Edit** to change the time, zone or interval.
**Run now** submits an extra job even while paused. Choose **Refresh** or
**Run history** to see the latest findings. Core keeps running schedules while
Vibe is closed. Delete unwanted schedules before removing a project.

Generate distinct heartbeat secrets for `CORE_API_TOKEN`, `VIBE_BOTS_TOKEN`, and `VIBE_WORKER_TOKEN` on the Vibe host. Vibe falls back to `VIBE_CORE_TOKEN` if `CORE_API_TOKEN` is unset or empty. Give each caller only its own secret. Restart Vibe. Configure each service to send a heartbeat every minute while healthy. For example, from the worker environment run

```sh
curl -fsS "$VIBE_URL/api/setup/heartbeat" \
  -H "Authorization: Bearer $VIBE_WORKER_TOKEN" \
  -H 'Content-Type: application/json' -d '{"service":"worker"}'
```

Use `core` and `bots` with their respective tokens for the other two callers. Checks expire after five minutes. Linked means Vibe recently heard from both services. It does not validate their mutual connection.

Have the worker or a trusted monitoring process post events when a worksheet needs input, a bot reaches a milestone, or a worker becomes unhealthy. Example for a verified workspace member

```sh
curl -fsS "$VIBE_URL/api/notifications/email" \
  -H "Authorization: Bearer $VIBE_WORKER_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"email":"member@example.org","event":"human_needed","message":"Review the deployment plan."}'
```

Use `bot_activity` or `worker_health` for the other events. The recipient can disable each category under **Email notifications**. Security alerts and password resets always remain enabled. The endpoint skips unverified or opted-out recipients. Heartbeat expiry alone does not generate mail.

### Import projects from Blasto Pulse

Blasto Pulse sends an opportunity to `POST /api/projects/import`. Generate a long random
secret and set it as `VIBE_API_TOKEN` in both Vibe and Pulse. On the Worker, store it with
`npx wrangler secret put VIBE_API_TOKEN` and the configuration you deploy. Keep it out of
browsers and apps. Without it only signed-in accounts can import.

```sh
curl -fsS "$VIBE_URL/api/projects/import" \
  -H "Authorization: Bearer $VIBE_API_TOKEN" \
  -H 'X-Blasto-User-Id: USER_ID' -H 'X-Blasto-User-Email: member@example.org' \
  -H 'Content-Type: application/json' \
  -d '{"api_version":"1","project":{"title":"Shop"},"markdown":"# Shop"}'
```

The caller must send a user ID, an email or both. Vibe looks for the ID first and then for the
email. The person needs a Vibe account. An unknown user gets 404 and nothing is created. The
token can import for any account, so give it only to Pulse. It opens no other route.

Vibe replies with 201, `project_id` and a `url`. That page asks the person to pick a repository or
create one, then opens the plan in the message box of a coding project with that repository. Nothing
runs until they send it. The Markdown is the project's starter brief. `GET /api/projects/:id` returns worksheets and research under
`handoff`. A bundle can hold up to 256 KB. Each call creates a new project, so check Vibe before
sending a bundle again. When Core offers Trust & Guardrails, the named account must be verified
and needs its own Core access, as for other changes.

## 6. Pair a mobile client

In a compatible Flutter client from `vibe-mobile`, select the Vibe HTTPS origin and sign in. For `bots-mobile`, use the Bots origin and configure its Vibe integration separately if supported. Check discovery for `mobile_sessions` before using this flow. Existing client builds without this capability need no change to keep using their existing service.

The client posts JSON to `/api/auth/login` with `email`, `password` and `mobile: true`. Store the returned `token` in platform secure storage and send it as a Bearer token. Confirm the account with `GET /api/auth/me`. Refresh the walkthrough in the browser for the same account. Pairing reflects a live mobile session. To disconnect, post an empty JSON object to `/api/auth/logout` with that token and erase it locally. Never put service secrets in the app.

With [Core sign-in](../README.md#sign-in-with-blasto-core) the same request takes a Core password. Accounts that need two-factor authentication must also send `mfa_code` or sign in from a browser.

## Troubleshooting and checks

- **403 on forms** - Match the browser scheme, hostname and port to VIBE_URL. The default uses localhost. Admin controls require owner access.
- **Missing messages** - Check the displayed mode, sender verification, token scope, spam folder and preferences. Request a fresh link after fixing delivery. Background account mail failures emit a warning and have no automatic retry.
- **Lost settings** - Check the working directory, file permissions and persistent volume. Avoid running a second process against the same file.
- **Pending connections** - Check caller tokens and heartbeat timestamps. Older clients without mobile sessions cannot complete the pairing check.
- **Slow pages** - See [Check the speed](#check-the-speed).
- **Run tests** - Use `node ai/test-vibe.mjs` and `node ai/test-setup-email.mjs` from the checkout. The tests use local fixtures and simulated email transports.

### Check the speed

Open the developer tools of the browser while you are signed in. The times stay there. Blasto Vibe never sends them anywhere.

- **Performance panel.** `blasto first screen` lasts from opening the Coding page to the list of sessions, which first comes from the saved copy, `blasto session opened` from choosing a session to its messages, and `blasto first word` from sending a new task to the first words of the reply.
- **Network panel, Timing tab of an `/api/` request, only on Cloudflare.** `vibe` is the time in the Durable Object, mostly waiting for Blasto Core. `worker` is the same request seen from the data center near the browser. If `worker` is often far above `vibe`, the installation is far from its users. Cloudflare creates the Durable Object near the first request and does not move it later, so make the first visit from where most people work.
