# Blasto Vibe

Blasto Vibe is a free AI coding workspace that you run yourself, on Cloudflare, in Docker or on your own computer.
It needs no license key and no Blasto account, and it sends nothing to Blasto. Your model
providers, Cloudflare or a MySQL host may still charge you for what you use with them.

## Install

People who install Vibe need to know their domain at most and should never have to
paste a key. Start with [Install Blasto Vibe](docs/SETUP.md#install-blasto-vibe).

- The [stack installer](https://github.com/blastoinc/stack-installer/releases/latest) handles the
  technical setup, with windows or on the command line. It is still in development.
- [Blasto Node](https://github.com/blastoinc/node-desktop/releases/latest) installs compute and the
  AI worker.
- [Blasto Vibe Desktop](https://github.com/blastoinc/vibe-desktop/releases/latest) opens
  your workspace in its own window.
- The installer chooses Hyperdrive with MySQL. App screens do not offer a database choice.

To try Vibe in Docker:

```sh
docker run -p 127.0.0.1:3000:3000 -v vibe-data:/data ghcr.io/blastoinc/vibe:latest
```

Then open [the workspace](http://127.0.0.1:3000/vibe/). The image has no sign-in of its own until you
[connect Blasto Core](#sign-in-with-blasto-core), so keep the port on `127.0.0.1`.
New versions are on [GitHub Releases](https://github.com/blastoinc/vibe/releases). Report a problem or ask
for a feature at [blastoinc/bugs](https://github.com/blastoinc/bugs).

The rest of this README is for developers and administrators.

See [self-hosting](docs/self-hosting.md), [data migrations](docs/data-migrations.md) and the [license terms](LICENSE) before running Vibe for others.

Marketing pages and site assets for Blasto Vibe (`blasto.dev/vibe/`) now live in the unified private website repository [`blastoinc/website`](https://github.com/blastoinc/website).

See the [end-to-end setup and architecture guide](docs/SETUP.md) for the web workspace, account recovery, Cloudflare email, and mobile pairing.
The Flutter clients live in [blastoinc/vibe-mobile](https://github.com/blastoinc/vibe-mobile) and [blastoinc/bots-mobile](https://github.com/blastoinc/bots-mobile).

## Build and run the Blasto Workers

The gateway (`wrangler.jsonc`) only forwards requests. The origin
(`worker/wrangler.jsonc`) and the Node servers take their business rules from the `blasto/*.blasto` modules, compiled
into one WebAssembly program. JavaScript is only the runtime bridge. With Node 22,
run the following from the repository root. CI and local development can use the
committed WebAssembly module without Rust.

```sh
npm ci
node scripts/build-blasto.mjs --check
node --test worker/test-policy.mjs worker/test-blasto.mjs
node worker/build.mjs
node worker/test-worker.mjs local
```

To change Worker or server logic, install the Blasto compiler with support for
`wasm32-wasip1`. Set `BLASTO_BIN` to the executable if `blasto` is outside
your PATH. Run `node scripts/build-blasto.mjs --test-only` and then
`node scripts/build-blasto.mjs` before repeating the checks above. Commit
`generated/blasto/program.wasm` and `generated/blasto/SHA256SUMS` with
the source. See the [Worker guide](worker/README.md#local-development)
for interactive runs and bindings.

## Seeded from blastoinc/blasto

These files were copied from [`blastoinc/blasto`](https://github.com/blastoinc/blasto) `main` (commit `706ec8e`). `ai/vibe.mjs` and `ai/test-vibe.mjs` have since added flow selection:

- `ai/vibe.mjs` - offline Vibe reviewer for the develop, build and deploy samples
- `ai/test-vibe.mjs` - checks for the Vibe reviewer
- `ai/context.mjs` - helper module imported by `vibe.mjs` and `test-vibe.mjs`
- `ai/vibe-shop.json`, `ai/vibe-shop-replies.json`
- `ai/vibe-steakhouse.json`, `ai/vibe-steakhouse-replies.json`
- `ai/vibe-steakhouse-2.json`, `ai/vibe-steakhouse-2-replies.json`
- `ai/vibe-steakhouse-3.json`, `ai/vibe-steakhouse-3-replies.json`
- `ai/vibe-steakhouse-4.json`, `ai/vibe-steakhouse-4-replies.json`

## Try the samples

```sh
node ai/vibe.mjs steakhouse   # Node 22+
node ai/vibe.mjs shop build
node ai/test-vibe.mjs
```

## Local recovery APIs

With Node 22 or later, run `node ai/vibe.mjs --serve`. The server listens on
loopback and answers operator recovery APIs such as `/api/health`. Users do
not get a System Health page.
For embedding, use `createRecoveryServer()` for the default directory or
`createVibeServer(dir)` with a directory string. Calling `createVibeServer()`
without arguments or with workspace options starts an unbound workspace server.
Set `PORT` to change the port and `VIBE_DATA_DIR` to select a private local
directory (default `~/.blasto/vibe`). Use one server per directory. Local
clients can modify state without authentication. Keep the listener private.

Only server mode manages `state.json`, `recovery.json` and `snapshots/`.
The offline CLI and its checked-in examples remain separate. An unversioned
object starts at schema 0. Schema 1 adds settings and reserves `schema_version`
and `_sha256`. Changes go through the migration engine. New steps must preserve
existing fields until an earlier release has explicitly retired them.
Snapshots contain the entire state and remain on disk until removed.
SHA-256 checks detect corruption but cannot authenticate a local writer.

Startup migrates automatically. A verified pre-migration snapshot is the
rollback target until startup has stayed healthy for one minute or the server
closes cleanly. Creating a snapshot in normal mode also promotes it. Three
early crashes or crash reports within one minute trigger recovery. After
a failed migration or a crash loop, call `POST /api/migrations/run` to retry.
`POST /api/recovery/rollback` restores the selected version exactly. Older
versions remain in safe mode until migrations run. If verification fails,
preserve the data directory and choose another verified snapshot.

API version `2026-12-22` accepts JSON objects for POST requests.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Inspect schema, safe mode, watchdog and recovery status |
| GET | `/api/migrations/status` | Compare installed and target versions |
| POST | `/api/migrations/run` | Apply migrations or validate with `{"dry_run":true}` |
| GET | `/api/recovery/snapshots` | List snapshots and verification results |
| POST | `/api/recovery/snapshots` | Save current state |
| POST | `/api/recovery/rollback` | Restore `snapshot_id` or the last known good snapshot |
| POST | `/api/recovery/crash-report` | Record one crash |

Run `node --test ai/test-migrations.mjs` and `node ai/test-vibe.mjs` to verify both modes.

## Localized Coding page

Run `node ai/server.mjs --viewer` on Node 22 and open http://127.0.0.1:3000/vibe/ to reach Coding.
The language selector saves your choice in this browser. The page and
`GET /vibe/api` accept optional `preferred_language` or `locale` query
parameters such as `es-MX`. Without a preference the browser uses device
languages and the server negotiates Accept-Language, falling back to English.
Each review includes the unchanged offline view alongside localized display
fields. The API returns the review time in milliseconds and in server local
time. Coding formats the timestamp in your own time zone.

Run `node ai/test-i18n.mjs` to check translations and date formatting.

For optional localized CLI display fields alongside the original output,
run `VIBE_LOCALE=es node ai/vibe.mjs steakhouse`.

## Blasto Vibe Idea Generator

Run `node ai/idea-generator.mjs` with Node 22+ and open <http://127.0.0.1:3000/>.
For a temporary offline preview, open `website/public/vibe/idea-generator.html` directly.

The interview uses active System Context entries and skips covered topics.
You can answer several topics together, for example `Gardening; skills: Python; goals: Sell workshops`.
Creating a project produces a downloadable JSON object with a starter brief and a Blasto inventory.
The inventory starts with no connections or secret references. The offline reviewer still accepts only its built-in samples.

Open **Planning Worksheet** to plan a topic or use **Plan this idea** on a generated idea.
Review the prefilled choices, add notes, and export Markdown at any time.
Submitting a linked plan adds decisions to future starter briefs for that idea. With automatic learning enabled,
Blasto Vibe saves decisions as project learnings. Worksheet notes stay out of System Context.

Create a plan with `POST /api/worksheets` using `topic`, `idea`, or `session_id` with an optional `idea_id`.
List plans with `GET /api/worksheets`. Send an `answers` map keyed by question ID to
`PATCH /api/worksheets/:id` or `POST /api/worksheets/:id/submit`.
Each answer has a `value` and optional `custom` and `note` strings.
`GET /api/worksheets/:id?format=markdown` returns the export in the JSON response’s `markdown` field.

Keep this standalone server on loopback. With accounts in `VIBE_DB` or the configured database,
or with Core sign-in enabled, use an existing Vibe session. Otherwise the server assumes one local owner.
Sessions and worksheets live in memory. To persist System Context, set `VIBE_CONTEXT_FILE` to a private
file outside the static directory. The local owner uses that file in single-user mode. Signed-in accounts
use separate files in `users/` beside it. Company context is shared in `org_context/default.json`.

Run `node --test ai/test-idea-context.mjs ai/test-context-*.mjs` for the context, interview and HTTP tests.

## System Context

The hosted workspace on Docker and Cloudflare Workers advertises `system_context` and `context_global`
at `GET /api/capabilities`. Open `/vibe/idea-generator.html` after signing in. Its memory drawer uses
the server even when interviews run in the browser. `GET /api/context/system` lists your personal entries across workspaces.
Add `?scope=global` for approved company entries or `?scope=all` for both. Only owners and admins
can change company entries, approve suggestions, clear company memory or configure peers.

Hosted Vibe keeps one personal store per account and one company store per organization in the
configured database. Local storage uses Durable Object storage on Workers and private files on Node
under the path formed by appending `.d` to `VIBE_CONTEXT_FILE` or, if unset, `VIBE_STATE`.

To sync with trusted peers, send `PUT /api/context/system/settings` with a `peers` object and
matching `peer_tokens`. For example, set `peers.core_url` to your Blasto Core HTTPS origin and
`peer_tokens.core_token` to its shared token. The same fields use the prefixes `bots`, `pulse`
and `command_center` for other peers. An empty token removes it. Responses show only the configured
token flags in `peer_auth`.

After a local write, Vibe syncs the changed scope automatically with authenticated peers.
Personal snapshots identify the user by `user_ref`, and company snapshots use `org_id`.
Snapshots include forgotten entries so peers apply deletions. Unavailable peers leave local writes intact.
To sync manually, send `POST /api/context/system/sync` with `{}` for personal context or
`{"scope":"all"}` as an admin for both scopes. Check `peer_status` for each result.

## Run the Blasto Vibe workspace

Use Node 22+ from the repository root.

```sh
node --test ai/workspaces.test.mjs
node ai/vibe-server.mjs
```

Open [your default workspace](http://127.0.0.1:3000/vibe/). To try sharing, create a project and share it with `alex` as a collaborator. Open [Alex’s workspace](http://127.0.0.1:3000/vibe/?user_id=alex&workspace_id=personal) in another tab. An email-only share uses that exact email as the user ID. Saving a share again updates its role.

The local server trusts caller-supplied identities and bot attribution. Keep it local or place it behind an authenticated gateway that sets both identity headers from verified credentials, overrides client values and verifies bot claims. The demo URL parameters let anyone switch identities. The server binds to loopback on `PORT` (default 3000) and saves state to `VIBE_STATE` (default `vibe-state.json`). Use one server process per file.

- `X-Blasto-User-Id` and `X-Blasto-Workspace-Id` take precedence over query parameters and then JSON fields named `user_id` and `workspace_id`. Both default to `default`. For shares, the body's `user_id` is the recipient. Use `actor_user_id` for the caller in the body.
- `GET /api/projects` lists owned and shared projects that are not archived. Pass `include_archived=1` to include archived projects. Create with `POST /api/projects` and `{"name":"Shop"}`. Editors and admins can rename with `PATCH /api/projects/:id`. Only admins can archive, unarchive or delete projects, or list and manage shares. Archive with `POST /api/projects/:id/archive` and restore with `POST /api/projects/:id/unarchive`. Delete with `DELETE /api/projects/:id`.
- `POST /api/projects/import` creates a project from a [Blasto Pulse](docs/SETUP.md#import-projects-from-blasto-pulse) bundle. It always needs a signed-in account or `VIBE_API_TOKEN`, also on this local server.
- `GET /api/context` and `GET /api/settings` return private workspace data. Use `PUT` to replace or `PATCH` to merge the corresponding object, for example `{"settings":{"theme":"dark"}}`. Sharing a project never grants access to these objects.
- To publish as a bot, grant its user ID collaborator access and send a request like the following with the project ID from the project list.

```sh
curl http://127.0.0.1:3000/api/projects/PROJECT_ID/activity \
  -H 'X-Blasto-User-Id: build' -H 'Content-Type: application/json' \
  -d '{"author":{"kind":"bot","bot_id":"build","name":"Build bot"},"kind":"review","message":"Preview ready","marked":true,"mark_label":"Review"}'
```

## Bots ↔ Vibe workspace

From the repository root, start a private local workspace with Node 22 and open
[the project view](http://127.0.0.1:8787/vibe/).

```sh
node --input-type=module -e 'import { createVibeServer } from "./ai/vibe.mjs"; createVibeServer({ file: "vibe.local.json" }).listen(8787, "127.0.0.1")'
```

Keep the snapshot outside version control. Omit `file` for in-memory use.
The server has no authentication. Keep it on loopback or put it behind authenticated access.
For embedding, pass a Fetch `Request` and a reusable `createVibeStore()` to
`await handleVibeRequest(request, store)` to get a Fetch `Response`.

- Discover features at `GET /api/capabilities` or `GET /api/vibe/capabilities`.
  Responses include `ok` and `api_version` (2026-12-22). Errors include
  `error.code`, `error.message` and a top-level `message`.
- List projects at `GET /api/vibe/projects` with optional `q` and `parent_id`.
  POST JSON to the same path with `name`, optional `description` and optional
  `parent_id`. Include `origin` (bots or vibe), `bot_id` and `thread_id` to link chat.
  PATCH `/api/vibe/projects/:id` with name, slug, description, status or context.
- Both clients POST to `/api/vibe/projects/:id/context` and GET the same timeline.
  Send a summary and reuse a stable `event_id` or `id` on retries. For example,
  `{"event_id":"m42","origin":"bots","thread_id":"t7","summary":"Menu approved"}`.
  Refresh the workspace to see remote changes.
- POST to `/api/vibe/projects/:id/actions` with chat identifiers and a `type`.
  Use `title` for create_task, create_artifact or create_subproject and `status`
  for update_status. Tasks and artifacts are queued in the project. Subprojects
  and status changes apply immediately.

## Workspace and appearance

On the combined account and workspace server, sign in at `/`. Completed or
dismissed setup opens `/vibe/`. Choose **Open Workspace** in the header or
walkthrough to enter earlier. A signed-in visit to `/?settings=1` opens
Settings Setup, where you can change email notifications. The setup checklist
itself lives in Blasto Core.

The coding page opens as a focused chat: sessions on the left, the transcript
in the middle and the composer at the bottom. Sessions slide over the chat on
phones and tablets. Press Command+Shift+O, or Ctrl+Shift+O on Windows and
Linux, for a new session. Command+N and Ctrl+N work too in Blasto Vibe Desktop
and in an installed browser app. **Settings** opens from your account at the bottom of the
session list. Settings holds projects and repos, members, setup
and appearance. Machines, AI keys and schedules open in Blasto
Core.

While the agent works, the transcript shows its notes and what each step reads,
searches, edits or runs. Private thoughts, file contents and output stay out.

Under **Appearance** in Settings, choose **System**, **Light** or **Dark**. System follows
the device. The site reads the shared `blasto_theme_preference` cookie and
`blasto.theme_preference` in local storage before drawing the page. Verified
accounts sync with Core through `GET` and `PUT /api/profile/theme`. Configure
`CORE_URL` and a personal mapping in `VIBE_CORE_USER_TOKENS`. With Core
sign-in, the server can also use `CORE_API_TOKEN` with the account's verified
Core subject. If no API URL is set, Vibe uses `CORE_SSO_URL` and the optional
Core service binding. When sync fails the local choice still applies.

To verify the vendored Blasto UI 2.4.1 files and brand fonts, run
`node scripts/sync-ui.mjs ../branding --check`. Omit `--check` to sync them.

## Database

Setup offers two standard choices. Hyperdrive with MySQL is recommended because it
is more reliable. D1 is supported and works well for many workspaces. The stack
installer applies the choice for the user. The settings below are for administrators
and installer developers.

| Choice | Runs on | `VIBE_DATABASE` | Also needs |
| --- | --- | --- | --- |
| Hyperdrive with MySQL (recommended) | Cloudflare | `hyperdrive` | Hyperdrive binding `HYPERDRIVE` |
| D1 | Cloudflare | `d1` | D1 binding `DB` |
| MySQL, connected directly | Your own server | `mysql` | `VIBE_DATABASE_URL` |
| Built-in storage (when unset) | Either | `local` | `VIBE_DB` and `VIBE_STATE` files on Node |

To set it by hand on Cloudflare run `node worker/setup.mjs` and follow [the Worker guide](worker/README.md).
On your own server follow [self-hosting](docs/self-hosting.md). Existing installs
keep their storage until `VIBE_DATABASE` or `BLASTO_DATABASE` is set.

Vibe also accepts Core's shared names. `BLASTO_DATABASE=hyperdrive_mysql` means
Hyperdrive on Cloudflare and direct MySQL through `MYSQL_URL` on your own server.
`BLASTO_DATABASE=d1` means D1 on Cloudflare. On your own server Vibe then keeps its
built-in storage. `VIBE_DATABASE` and `VIBE_DATABASE_URL` win when set.

## Independent Vibe storage

Setup / Storage edits Vibe's settings independently of core and Bots. GET
`/api/storage/config` for the saved config, providers and field schema.
PUT a complete configuration to that path, or POST it to `/api/storage/test`
for validation without saving. Omit the test body to check saved settings.

```json
{
  "database": { "provider": "d1", "binding": "DB", "database_id": "db-1" },
  "object_storage": { "provider": "r2", "binding": "VIBE_FILES", "bucket": "vibe" }
}
```

| Section | Provider | Required fields | Optional fields |
| --- | --- | --- | --- |
| Either | local (default) | - | path |
| database | hyperdrive (recommended) | binding, hyperdrive_id | connection_env |
| database | d1 | binding, database_id | - |
| database | mysql | connection_env | - |
| object_storage | r2 | binding, bucket | endpoint, prefix |
| object_storage | s3 | bucket, region, access_key_env, secret_key_env | endpoint, prefix |
| object_storage | azure_blob | account, container, credential_env | endpoint, prefix |
| object_storage | gcs | bucket, project_id, credential_env | endpoint, prefix |

These settings record names for embedding hosts. `VIBE_DATABASE` selects the
database that the running servers use.

Use environment variable names only for connection strings, keys, Azure SAS
or GCS credentials. Use HTTP(S) endpoints without credentials or query strings.
Checks validate structure and names offline. Provider settings are saved for
integration. The local server uses memory or its snapshot file and does not
connect to cloud services or migrate data.

## Flows and models

Put the optional flag after the sample and stage:

```sh
node ai/vibe.mjs shop build --flow code
```

In code, pass the flow last: `rehearse("shop", "build", undefined, undefined, { flow })`.

The flow is `chat` (default), `code` or `voice` (conversation mode). There are no model flags. In the Coding composer the model button opens a picker per session, with Automatic as the default, a short description of each model, its speed and, where the model has one, an effort level.
**Set as my default** in that picker saves the choice for the signed-in account, on every device. New sessions then start with it unless the session picks another model. It starts as Automatic. If no connected machine offers the default, Vibe says so and starts nothing on another model.
Blasto picks `claude/haiku` for chat and voice, `claude/sonnet` for code, and `openai/gpt-realtime-mini` as the voice model.
Every view shows the active `model` and `voice` with their selection, ID, family and speed, whatever the flow.

Chat and coding models follow the presets in `blastoinc/core`, where the speeds are the low, medium and high tiers.
Core currently has no voice model defaults, so the voice models are Vibe's own, kept in the `voiceModels` table in `blasto/models.blasto`.

## Sub-projects and assets

`ai/projects.mjs` organizes projects as plain JSON. Its functions never change their inputs, and each edit returns a new tree:

```js
import { addAsset, addSubproject, attachAsset, listAssets } from "./ai/projects.mjs";

const project = (id, name) => ({ id, name, subprojects: [], assets: [], references: [] });
let app = addSubproject(project("app", "Shop"), "app", project("site", "Shop site"));
app = addAsset(app, "app", {
  id: "logo", name: "Logo", type: "image", mime: "image/png", size: 2048, path: "brand/logo.png",
  metadata: { alt: "Shop logo" }, // optional
});
app = attachAsset(app, "site", "logo");
listAssets(app, "site"); // the logo, stored on app and referenced from site
```

- **Sub-projects:** `addSubproject`, `listSubprojects` (direct children), `findProject` and `removeSubproject`.
- **Assets:** `addAsset`, `listAssets` (stored, then referenced), `removeAsset`, `attachAsset` and `detachAsset`. The type is `image`, `audio`, `video` or `file`.

Project IDs and asset IDs are each unique across the tree. Removing an asset, or a sub-project that stores it, also drops every reference to it.
These are records only; nothing reads or writes the files they describe.

## Push notifications and badges

`ai/notifications.mjs` records push registrations, notifications and unread badges as plain JSON. Nothing is actually sent, and each edit returns a new state:

```js
import { badgeCount, createNotification, markProjectRead, register, totalBadge } from "./ai/notifications.mjs";

let state = { registrations: [], notifications: [] };
state = register(state, { id: "iphone", kind: "apns", token: "0a".repeat(32) });
state = createNotification(state, { id: "built", projectId: "site", title: "Build finished" }, app); // app is the tree above
badgeCount(state, app, "app"); // 1, because site is a sub-project of app
state = markProjectRead(state, app, "app");
totalBadge(state); // 0
```

- **Registrations:** `register`, `unregister` and `listRegistrations`, app-wide. The kind is `web` (an `endpoint` and its `p256dh` and `auth` `keys`), `apns` or `fcm` (a `token`). Registering the same ID, endpoint or token again replaces the old registration.
- **Notifications:** `createNotification` takes an optional `body` and `createdAt` (milliseconds). Pass the project tree to check that the project exists.
- **Badges:** `badgeCount` includes sub-projects, `badges` returns that count for every project, and `totalBadge` counts the whole app.
- **Reading:** `markRead`, `markProjectRead` (includes sub-projects) and `clear` (removes all notifications, keeps registrations).

Unknown registration, notification and project IDs are rejected. Notifications for a project since removed from the tree count only toward `totalBadge`.
State holds device tokens and `auth` keys, so store it privately.

## Help & Docs

Open Help & Docs from the signed-in setup page or workspace. Desktop clients can
open `#help/docs`, `#help/assistant`, `?help=docs` or `?help=assistant`.
The reader searches the six guides shipped with this release. The assistant
sends recent chat turns and matching guides to Blasto Core. When AI is
unavailable it displays local excerpts. Clear chat removes the current history.

Run the account server with `node ai/server.mjs`. If serving a separate
workspace, point both processes at the same private absolute `VIBE_DB` path
and serve them behind the same origin so the sign-in cookie reaches Help.
Only the account server writes this file. Mobile clients use their Vibe bearer
session. A workspace user ID alone does not authenticate a request.

Set `CORE_URL` to the trusted HTTPS base URL (HTTP for loopback development)
and supply `VIBE_CORE_USER_TOKENS` through the server secret store as a JSON
object mapping lowercase Vibe account emails to individual Core bearer tokens.
Verify the account email in Blasto Vibe before using AI. Provision each mapping only after confirming account ownership. Remove it when
access ends. The Core heartbeat token (`CORE_API_TOKEN`) cannot enable AI. Configure each
user's provider and model in Blasto Core. Leave the mapping unset for local excerpts.

Vibe uses `VIBE_CORE_URL` and `VIBE_CORE_TOKEN` as fallbacks when `CORE_URL`
and `CORE_API_TOKEN`, respectively, are unset or empty.

## Coding

Open Coding from the workspace for new work, jobs and review. Blasto
Core runs the jobs and manages the machines, which Blasto Bots uses too.
**Settings > Machines** opens that page in Core, and so does the older link
`/vibe/settings.html#machines`. Vibe forwards a fixed list of
Core routes under `/api/coding/` and keeps its own copy of the records. It needs
a verified account and one of these:

- **Core sign-in.** With `CORE_SSO_URL` and `CORE_SSO_CLIENT_SECRET` set, people
  who sign in through Core need nothing else. Vibe asks Core as that person, and
  their own Core role and projects decide what they can do. Update Core first,
  because an older Core refuses these requests with `core_sign_in_rejected`.
- **A personal token.** `CORE_URL` and an entry in `VIBE_CORE_USER_TOKENS`, as
  described above. It wins when a person has both. Bots need one.

`CORE_API_TOKEN` cannot open Coding.

The first coding request after a start copies the projects, jobs, review records,
schedules and shares of each account with a personal token from Core. For people
who use Core sign-in, Vibe copies what they open. Loading the screens keeps the
copy fresh, and it stays readable while Core is unreachable. The screens get
their answer first and the copy is saved right after it. The owner can copy
again with **Copy from Blasto Core now** or `POST /api/coding/migrate`. Repeated
runs are safe. Vibe marks records that Core no longer lists and never deletes them.

The copy lives in the selected database, with one row per account and session, so
a change saves only that session. The rows are in the table `vibe_document_rows`
under the names `coding` and `coding-details`. With local files on a server they
are `vibe-state-coding-rows.jsonl` and `vibe-state-coding-details-rows.jsonl`,
next to `VIBE_STATE`. Include both in backups, together with the
[uploaded files](#files). Earlier releases kept the copy in
`vibe-state-coding.json` and `vibe-state-coding-details.json`, or in the documents
`coding` and `coding-details`. Vibe [reads them once and leaves them as they
are](docs/data-migrations.md#one-row-per-session-in-the-coding-copy).
Activity, patches and reports of finished jobs are saved up to 1 MB per job and
8 MB in total. Larger ones stay in Core only.

Archive a session with `POST /api/coding/jobs/{id}/archive` and restore it with
`POST /api/coding/jobs/{id}/unarchive`. Both take `?project=` and an empty JSON
object. Archived sessions stay readable and leave the default list. Pass
`include_archived=1` on `GET /api/coding/state` or `GET /api/coding/copy` to
include them. Each job then has `archived_at`. Delete with
`POST /api/coding/jobs/{id}/delete` or `DELETE /api/coding/jobs/{id}`. Delete
asks Core to remove the job and then drops Vibe's copy. Only the signed-in
account that owns the session can archive or delete it.

### Files

Add files to a message with the plus button, by dropping them on the chat or by
pasting. A message takes up to 10 files and 50 MB, with a limit per type. The
types and limits match Blasto Bots, and `GET /api/attachments/policy` lists them.
Programs, scripts, web pages and Office files with macros are refused, also
inside archives.

- Upload each file with `POST /api/attachments`, then send its `id` in
  `attachment_ids` with a task, an answer or a message.
- The agent gets the extracted text of documents, spreadsheets, code and
  archives, up to about 60,000 characters per message. It gets only the name
  and type of images, audio and video.
- A file is private to the person who uploaded it. After it was sent, people who
  can open the session can download it.
- Records live in the document `attachments` and the content in the same
  database. With local files on a server they are `vibe-state-attachments.json`
  and the folder `vibe-state-files`, next to `VIBE_STATE`. On Cloudflare without
  a database they are in the Durable Object. Vibe does not delete files on its own.

### Steer and queue

While a task runs, a chat message can **Steer** (interrupt the reply and answer
now) or **Queue** (wait for the reply to end). Queue is the default. Each user can
change it in Blasto Core under **Settings > Messages in Blasto Vibe**. Queued
messages show above the composer in order. Remove one, or steer with it.

- Send with `POST /api/coding/jobs/{id}/messages` and `text`, plus an optional
  `mode` of `queue` or `steer`. Without a mode, Vibe uses `chat_send_mode`
  from Blasto Core's `GET /api/profile/chat`, and queues when Core has no answer.
  Remove with
  `DELETE .../messages/{message_id}` and steer with a queued message through
  `POST .../messages/{message_id}/steer`.
- Nothing in the session is removed. An interrupted reply stays in the chat with
  what it had shown. Output above the size limits keeps its text and drops
  raw tool data.
- When a turn ends, the first queued message starts the next turn as a new Core
  job with the same repositories and model and a short summary of the session. The
  page moves to it and shows the earlier turns above it.
- The queue waits while a turn is stopped, paused, blocked or asks a question.
  Vibe keeps checking, so it goes on when the turn ends in another client.
  Messages also go out about every 30 seconds without an open page.
- If Blasto Core does not confirm a steering message for a reply that ended, the
  message stays in the queue. Sending it again does not start a second job.

The queue is in the `coding` rows and the earlier turns in
`coding-details`.

## Trust & Guardrails

Use the same private `VIBE_DB`, `CORE_URL` and `VIBE_CORE_USER_TOKENS`
configuration described above on the account, workspace, bridge and source
control servers. Use a verified account. Prefer a personal Blasto Core bearer
with `fleet:manage`. When that mapping is missing, a verified owner or admin
may use `CORE_API_TOKEN` with the verified email. Members still need a personal
token. The exception is approving or denying an action: without a personal token,
Vibe first asks Core as the person signed in through Core, because Core keeps an
approval with the person who asked for it. Keep the bridge and provider credentials isolated per
installation. A project share grants no access to another user's controls.
In a guarded workspace, share with the verified email of the recipient.

For automation, set `VIBE_CORE_BOTS` in the server environment to a JSON
object mapping each dedicated Vibe account email to its bot ID. Authenticate
requests with that account's Vibe session. Core requires the owner role for
lease issuance. Supply a stable `task_id` and any applicable `store_id` or
`org_id`. Without a task ID, Vibe derives one from the operation. Each bot
commit uses a single action scope and a 60-second lease that Vibe revokes
after dispatch. Configure separate error and invariant rules for service
`vibe` in Core. Core counts occurrences and pauses the bot.

Open Trust & Guardrails in the page header. Preview an action by name and
JSON input, inspect pending approvals, check daily and monthly usage by bot,
or search and export the audit log. Undo appears only for reversible events
with an undo hook. Emergency Stop targets the signed-in user, a bot, a store
or an organization. Reset each open breaker with a reason before resuming
the affected bot. Resume leaves cancelled approvals and jobs inactive.

Older Core installations without `capabilities.trust_guardrails` retain
legacy behavior. Vibe uses the v1 flags individually and keeps credentials
server-side. For a pending action, approve or deny the redacted preview.
Approval alone does not dispatch. Resubmit the same operation with its
`approval_id` or choose Approve and run in the original dialog. Check the
audit log after an interrupted request before taking further action.

## Sign in with Blasto Core

One Blasto Core account can open Vibe and every other Blasto app. Register a
client for the app `vibe` in Core with these exact addresses.

| Client field | Value |
| --- | --- |
| `redirect_uris` | `https://VIBE_HOST/api/auth/sso/callback` |
| `post_logout_redirect_uris` | `https://VIBE_HOST/` |
| `backchannel_logout_uri` | `https://VIBE_HOST/api/auth/sso/backchannel-logout` |

Then configure the Vibe account server and workspace server.

| Setting | Value |
| --- | --- |
| `CORE_SSO_URL` | HTTPS address of Core, on the same origin as its token issuer. Setting it turns Core sign-in on. A valid session loads the app. Other visits first try a silent Core check. A check that finds no Core session pauses the next one for 90 seconds, and signing in ends the pause. After sign-out, an auth error, or a silent check that did not create a session, Vibe shows sign-in, with Forgot password opening Core recovery. |
| `CORE_SSO_CLIENT_ID` | Client ID in Core. Default `vibe`. |
| `CORE_SSO_CLIENT_SECRET` | Client secret. Required, because Core confirms sessions only for clients with a secret. |
| `CORE` | Optional Worker service binding to Core for server calls. |

Core owners become Vibe owners. `vibe:admin` gives the admin role, `vibe:chat`
or `vibe:code` the member role, and `vibe:read` alone a viewer who can read but
not change workspaces or Coding. A changed role or ended session applies within
15 seconds. While someone works, Vibe asks Core again after 10 seconds in the
background, so requests do not wait for that answer. While Core is unavailable,
requests return 503 once the last answer is 15 seconds old, and sessions resume
when it is back.

The first sign-in links an existing Vibe account with the same email, so its
projects stay. Give the Core owner the email of the Vibe owner before turning
this on. Everyone signs in again once. Accounts, invitations and passwords are
then managed in Core. Older apps can still post an email and password to
`/api/auth/login`, which Core checks. Vibe apps can also send a Core access
token as a bearer. Heartbeat and worker tokens do not change.

Without `CORE_SSO_URL` Vibe keeps its local accounts.

## Who can create an account

The first account is the owner. Creating it needs the setup code, which is the value of
`VIBE_OWNER_KEY`. Send it as `setup_code` to `POST /api/auth/signup`. The older names `token`,
`invite_code` and `inviteCode` still work.

| Situation | Answer |
| --- | --- |
| No setup code is configured | 503 `SETUP_CODE_NOT_CONFIGURED` |
| The code is wrong or missing | 403 `SETUP_CODE_INVALID` |

Everyone else needs an invitation that the owner sends by email. Existing accounts sign in
without a code. Discovery lists `setup_code_required` while no owner exists, and
`invite_codes`, `invite_only_signup`, `waitlist` and `waitlist_enabled` as false. There is no
waitlist: `POST /api/v1/waitlist` and `POST /api/waitlist` return 410 `WAITLIST_CLOSED`.

## Optional Turnstile

Browser login, signup and password reset can use Cloudflare Turnstile.
Leave `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` unset to keep those forms
working without a widget. Set both keys to enforce verification. Keep the secret
in the host secret manager. Do not commit Turnstile keys.
